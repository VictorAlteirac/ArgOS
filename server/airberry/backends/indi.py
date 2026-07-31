"""Backend INDI : pilotage direct des drivers via indiserver + INDI Web Manager.

C'est le chemin de prod validé (v0.1). Logique déplacée telle quelle depuis
l'ancien main.py, derrière l'interface CameraBackend.
"""

import asyncio
import logging
import os

import httpx

from ..camera import Camera
from ..filterwheel import FilterWheel
from ..indi_client import INDIClient
from ..mount import Mount
from ..sequence import SequenceRunner
from .base import (
    CameraBackend,
    BusyError,
    DeviceNotFoundError,
    HardwareError,
    NoCameraError,
    NotConnectedError,
)

log = logging.getLogger("airberry.backend.indi")

INDI_HOST = os.environ.get("AIRBERRY_INDI_HOST", "localhost")
INDI_PORT = int(os.environ.get("AIRBERRY_INDI_PORT", "7624"))
WEBMANAGER_URL = os.environ.get("AIRBERRY_WEBMANAGER", "http://localhost:8624")
PROFILE_NAME = "AirBerry"
# ZWO CCD (ASI) + EQMod (monture HEQ5 via EQDIR) ajoutés le 2026-07-09 quand le
# vrai matériel a été branché. Les drivers sans device présent sont inoffensifs.
PROFILE_DRIVERS = ["CCD Simulator", "GPhoto CCD", "ZWO CCD", "ASI EFW", "EQMod Mount"]
PREFERRED_DEVICES = ["ZWO CCD", "GPhoto CCD", "Canon DSLR", "CCD Simulator"]


class IndiBackend(CameraBackend):
    def __init__(self, hub_broadcast, store):
        self.broadcast = hub_broadcast
        self.store = store
        self.indi = INDIClient(INDI_HOST, INDI_PORT)
        self.sequence = SequenceRunner(store, hub_broadcast)
        self.camera: Camera | None = None
        self.mount: Mount | None = None
        self.filterwheel: FilterWheel | None = None

    # ---- lifecycle -----------------------------------------------------

    async def start(self):
        await self._ensure_indiserver()
        await self.indi.start()
        self.indi.on_connection(
            lambda ok: self.broadcast({"type": "indi", "connected": ok})
        )
        self.indi.on_update(self._on_update)

    async def stop(self):
        await self.indi.stop()

    def _on_update(self, prop):
        if (self.camera and prop.device == self.camera.device
                and prop.name == "CCD_EXPOSURE"):
            return self.broadcast({
                "type": "exposure",
                "remaining": float(prop.elements.get("CCD_EXPOSURE_VALUE", 0.0)),
                "state": prop.state,
            })

    async def _ensure_indiserver(self):
        try:
            _, writer = await asyncio.wait_for(
                asyncio.open_connection(INDI_HOST, INDI_PORT), timeout=2
            )
            writer.close()
            await writer.wait_closed()
            log.info("indiserver déjà actif sur %s:%d", INDI_HOST, INDI_PORT)
            return
        except Exception:
            pass

        log.info("indiserver absent, démarrage via INDI Web Manager…")
        try:
            async with httpx.AsyncClient(base_url=WEBMANAGER_URL, timeout=15) as http:
                profiles = (await http.get("/api/profiles")).json()
                if not any(p.get("name") == PROFILE_NAME for p in profiles):
                    await http.post(f"/api/profiles/{PROFILE_NAME}")
                    await http.post(
                        f"/api/profiles/{PROFILE_NAME}/drivers",
                        json=[{"label": d} for d in PROFILE_DRIVERS],
                    )
                    log.info("profil %s créé (%s)", PROFILE_NAME, PROFILE_DRIVERS)
                await http.post(f"/api/server/start/{PROFILE_NAME}")
                log.info("profil %s démarré", PROFILE_NAME)
        except Exception:
            log.exception("échec du démarrage via le web manager")

    # ---- état ----------------------------------------------------------

    def status_fragment(self) -> dict:
        return {
            "indi": self.indi.connected,
            "devices": self.indi.ccd_devices(),
            "camera": {
                "device": self.camera.device if self.camera else None,
                "connected": self.camera.connected if self.camera else False,
                "exposing": self.camera.exposing if self.camera else False,
                "sensor": self.camera.sensor() if self.camera else None,
            },
            "sequence": self.sequence.to_json(),
            "mount": self._mount_status_fragment(),
            "filter": self._filter_status_fragment(),
        }

    def sequence_running(self) -> bool:
        return self.sequence.running

    def _pick_default_device(self):
        devices = self.indi.ccd_devices()
        for name in PREFERRED_DEVICES:
            if name in devices:
                return name
        return devices[0] if devices else None

    # ---- opérations ----------------------------------------------------

    async def select(self, device: str):
        if self.sequence.running:
            raise BusyError("séquence en cours")
        if device not in self.indi.ccd_devices():
            raise DeviceNotFoundError(f"device {device} introuvable")
        if self.camera is not None:
            self.camera.detach()
        self.camera = Camera(self.indi, device)

    async def connect(self):
        if self.camera is None:
            device = self._pick_default_device()
            if device is None:
                raise DeviceNotFoundError("aucune caméra vue sur le bus INDI")
            self.camera = Camera(self.indi, device)
        try:
            await self.camera.connect()
        except (RuntimeError, TimeoutError) as exc:
            raise HardwareError(str(exc))

    async def disconnect(self):
        if self.camera is None:
            raise NoCameraError("aucune caméra sélectionnée")
        if self.sequence.running:
            raise BusyError("séquence en cours")
        await self.camera.disconnect()

    def options(self) -> list:
        if self.camera is None:
            return []
        return self.camera.options()

    async def set_option(self, prop: str, element: str):
        if self.camera is None or not self.camera.connected:
            raise NotConnectedError("caméra non connectée")
        try:
            await self.camera.set_option(prop, element)
        except (KeyError, TimeoutError) as exc:
            raise HardwareError(str(exc))

    async def start_sequence(self, plan: dict):
        if self.camera is None or not self.camera.connected:
            raise NotConnectedError("caméra non connectée")
        try:
            await self.sequence.start(
                plan, self.camera, self._ensure_mount(), self._ensure_filterwheel()
            )
        except RuntimeError as exc:
            raise BusyError(str(exc))

    async def stop_sequence(self):
        if self.camera is None:
            raise NoCameraError("aucune caméra sélectionnée")
        await self.sequence.stop(self.camera)

    # ---- monture -------------------------------------------------------

    def _pick_mount_device(self):
        devices = self.indi.telescope_devices()
        if "EQMod Mount" in devices:
            return "EQMod Mount"
        return devices[0] if devices else None

    def _ensure_mount(self):
        if self.mount is None:
            dev = self._pick_mount_device()
            if dev:
                self.mount = Mount(self.indi, dev)
        return self.mount

    def _mount_status_fragment(self) -> dict:
        m = self._ensure_mount()
        return m.status() if m else {"present": False, "connected": False}

    def _require_mount(self) -> Mount:
        m = self._ensure_mount()
        if m is None:
            raise DeviceNotFoundError("aucune monture vue sur le bus INDI")
        if not m.connected:
            raise NotConnectedError("monture non connectée")
        return m

    def mount_status(self) -> dict:
        return self._mount_status_fragment()

    async def mount_connect(self):
        m = self._ensure_mount()
        if m is None:
            raise DeviceNotFoundError("aucune monture vue sur le bus INDI")
        try:
            await m.connect()
        except (RuntimeError, TimeoutError) as exc:
            raise HardwareError(str(exc))

    async def mount_disconnect(self):
        m = self._ensure_mount()
        if m and m.connected:
            await m.disconnect()

    async def mount_move(self, direction: str, active: bool):
        try:
            await self._require_mount().move(direction, active)
        except KeyError as exc:
            raise HardwareError(str(exc))

    async def mount_goto(self, ra: float, dec: float):
        m = self._require_mount()
        if m.status().get("parked"):
            raise BusyError("monture parquée — déparque-la d'abord")
        await m.goto(ra, dec)

    async def mount_sync(self, ra: float, dec: float):
        await self._require_mount().sync(ra, dec)

    async def mount_set_rate(self, rate: str):
        try:
            await self._require_mount().set_rate(rate)
        except KeyError as exc:
            raise HardwareError(str(exc))

    async def mount_set_tracking(self, on: bool):
        await self._require_mount().set_tracking(on)

    async def mount_set_park(self, parked: bool):
        await self._require_mount().set_park(parked)

    async def mount_abort(self):
        await self._require_mount().abort()

    # ---- roue à filtres ------------------------------------------------

    def _pick_filter_device(self):
        devices = self.indi.filterwheel_devices()
        if "ASI EFW" in devices:
            return "ASI EFW"
        return devices[0] if devices else None

    def _ensure_filterwheel(self):
        if self.filterwheel is None:
            dev = self._pick_filter_device()
            if dev:
                self.filterwheel = FilterWheel(self.indi, dev)
        return self.filterwheel

    def _filter_status_fragment(self) -> dict:
        fw = self._ensure_filterwheel()
        return fw.status() if fw else {"present": False, "connected": False}

    def filter_status(self) -> dict:
        return self._filter_status_fragment()

    async def filter_connect(self):
        fw = self._ensure_filterwheel()
        if fw is None:
            raise DeviceNotFoundError("aucune roue à filtres vue sur le bus INDI")
        try:
            await fw.connect()
        except (RuntimeError, TimeoutError) as exc:
            raise HardwareError(str(exc))

    async def filter_disconnect(self):
        fw = self._ensure_filterwheel()
        if fw and fw.connected:
            await fw.disconnect()

    async def filter_set(self, slot: int):
        fw = self._ensure_filterwheel()
        if fw is None or not fw.connected:
            raise NotConnectedError("roue à filtres non connectée")
        await fw.set_filter(slot)

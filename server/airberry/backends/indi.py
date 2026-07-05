"""Backend INDI : pilotage direct des drivers via indiserver + INDI Web Manager.

C'est le chemin de prod validé (v0.1). Logique déplacée telle quelle depuis
l'ancien main.py, derrière l'interface CameraBackend.
"""

import asyncio
import logging
import os

import httpx

from ..camera import Camera
from ..indi_client import INDIClient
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
PROFILE_DRIVERS = ["CCD Simulator", "GPhoto CCD"]
PREFERRED_DEVICES = ["GPhoto CCD", "Canon DSLR", "CCD Simulator"]


class IndiBackend(CameraBackend):
    def __init__(self, hub_broadcast, store):
        self.broadcast = hub_broadcast
        self.store = store
        self.indi = INDIClient(INDI_HOST, INDI_PORT)
        self.sequence = SequenceRunner(store, hub_broadcast)
        self.camera: Camera | None = None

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
            },
            "sequence": self.sequence.to_json(),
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

    async def start_sequence(self, exposure: float, count: int, interval: float):
        if self.camera is None or not self.camera.connected:
            raise NotConnectedError("caméra non connectée")
        try:
            await self.sequence.start(self.camera, exposure, count, interval)
        except RuntimeError as exc:
            raise BusyError(str(exc))

    async def stop_sequence(self):
        if self.camera is None:
            raise NoCameraError("aucune caméra sélectionnée")
        await self.sequence.stop(self.camera)

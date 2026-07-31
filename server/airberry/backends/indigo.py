"""Backend INDIGO : pilotage au-dessus de l'agent Imager (cible du projet).

Principes (cf. CLAUDE.md §2 et spike du 05/07) :
- C'est l'agent qui connecte le CCD (via FILTER_CCD_LIST), jamais nous en direct.
- Les images sont écrites sur le disque du Pi par le CCD (CCD_UPLOAD_MODE=LOCAL,
  CCD_LOCAL_MODE.DIR) ; AirBerry les lit en local (même machine) — pas de BLOB.
- Les séquences sont déléguées à AGENT_IMAGER_BATCH → dithering/flip offerts plus tard.

INDIGO parle le protocole INDI : on réutilise INDIClient tel quel, port 7625.
"""

import asyncio
import logging
import os
import time
from pathlib import Path

from ..indi_client import INDIClient
from .base import (
    CameraBackend,
    BusyError,
    DeviceNotFoundError,
    HardwareError,
    NoCameraError,
    NotConnectedError,
)

log = logging.getLogger("airberry.backend.indigo")

INDIGO_HOST = os.environ.get("AIRBERRY_INDIGO_HOST", "localhost")
INDIGO_PORT = int(os.environ.get("AIRBERRY_INDIGO_PORT", "7625"))
IMAGER_AGENT = "Imager Agent"
PREFERRED_DEVICES = ["Canon EOS 1200D", "DSLR Simulator", "CCD Imager Simulator"]
FRAME_EXTS = (".fits", ".fit", ".fts", ".raw", ".cr2", ".nef", ".jpeg", ".jpg")
# Réglages DSLR exposés à l'UI (ceux réellement présents sur le device sont montrés).
OPTION_PROPS = ["DSLR_ISO", "CCD_IMAGE_FORMAT", "DSLR_PROGRAM"]


class IndigoBackend(CameraBackend):
    def __init__(self, hub_broadcast, store):
        self.broadcast = hub_broadcast
        self.store = store
        self.indi = INDIClient(INDIGO_HOST, INDIGO_PORT)
        self._device: str | None = None
        self._connected = False
        self._watch_task: asyncio.Task | None = None
        self._reset_seq()

    def _reset_seq(self):
        self._seq = {
            "status": "idle",       # idle | running | stopping
            "total": 0,
            "done": 0,
            "exposure": 0.0,
            "frame_started_at": 0.0,
            "session": None,
            "error": None,
        }

    # ---- lifecycle -----------------------------------------------------

    async def start(self):
        await self.indi.start()
        self.indi.on_connection(
            lambda ok: self.broadcast({"type": "indi", "connected": ok})
        )

    async def stop(self):
        if self._watch_task:
            self._watch_task.cancel()
        await self.indi.stop()

    # ---- état ----------------------------------------------------------

    def _cameras(self) -> list[str]:
        # CCD-capables, en excluant les agents (qui exposent aussi une interface).
        return [d for d in self.indi.ccd_devices() if "Agent" not in d]

    def status_fragment(self) -> dict:
        return {
            "indi": self.indi.connected,
            "devices": self._cameras(),
            "camera": {
                "device": self._device,
                "connected": self._connected,
                "exposing": self._seq["status"] == "running",
            },
            "sequence": dict(self._seq),
        }

    def sequence_running(self) -> bool:
        return self._seq["status"] in ("running", "stopping")

    def _pick_default_device(self):
        cams = self._cameras()
        for name in PREFERRED_DEVICES:
            if name in cams:
                return name
        return cams[0] if cams else None

    # ---- sélection / connexion via l'agent -----------------------------

    async def select(self, device: str):
        if self.sequence_running():
            raise BusyError("séquence en cours")
        if device not in self._cameras():
            raise DeviceNotFoundError(f"device {device} introuvable")
        self._device = device
        self._connected = False

    async def connect(self):
        if self._device is None:
            self._device = self._pick_default_device()
            if self._device is None:
                raise DeviceNotFoundError("aucune caméra vue par INDIGO")
        device = self._device

        await self.indi.wait_for(IMAGER_AGENT, "FILTER_CCD_LIST", timeout=10)
        # L'agent exige un CCD déconnecté avant sélection : on repart de NONE.
        await self.indi.set_switch(IMAGER_AGENT, "FILTER_CCD_LIST", {"NONE": "On"})
        await asyncio.sleep(1.5)
        await self.indi.set_switch(IMAGER_AGENT, "FILTER_CCD_LIST", {device: "On"})

        # L'agent connecte le CCD lui-même : on attend son CONNECTION.CONNECT.
        deadline = asyncio.get_event_loop().time() + 25
        while asyncio.get_event_loop().time() < deadline:
            conn = self.indi.get(device, "CONNECTION")
            if conn and conn.elements.get("CONNECT") == "On":
                break
            await asyncio.sleep(0.4)
        else:
            raise HardwareError(
                f"l'agent n'a pas connecté {device} (branché et allumé ?)"
            )

        await self._set_upload_both(device)
        self._connected = True

    def _upload_scheme(self, device: str):
        """INDIGO expose l'upload sous DEUX jeux de noms selon le device :
        - CCD moderne (ex. CCD Imager Simulator) : CCD_UPLOAD_MODE / CCD_LOCAL_MODE.
        - DSLR & legacy (ex. DSLR Simulator, indigo_ccd_ptp = Canon) : UPLOAD_MODE /
          UPLOAD_SETTINGS, avec éléments préfixés UPLOAD_.
        Retourne (mode_prop, valeurs_BOTH, dir_prop, dir_elem, prefix_elem, object_elem).
        """
        if self.indi.get(device, "CCD_UPLOAD_MODE") is not None:
            return ("CCD_UPLOAD_MODE",
                    {"BOTH": "On", "CLIENT": "Off", "LOCAL": "Off"},
                    "CCD_LOCAL_MODE", "DIR", "PREFIX", "OBJECT")
        return ("UPLOAD_MODE",
                {"UPLOAD_BOTH": "On", "UPLOAD_CLIENT": "Off",
                 "UPLOAD_LOCAL": "Off", "NONE": "Off"},
                "UPLOAD_SETTINGS", "UPLOAD_DIR", "UPLOAD_PREFIX", "OBJECT")

    async def _set_upload_both(self, device: str):
        """Mode BOTH : l'agent reçoit sa copie (indispensable, sinon il rebascule
        en CLIENT et n'écrit rien) ET le CCD écrit l'image sur le disque du Pi.
        Notre client n'active pas les BLOB → la copie client ne transite pas."""
        mode_prop, both_values, *_ = self._upload_scheme(device)
        try:
            await self.indi.wait_for(device, mode_prop, timeout=5)
            await self.indi.set_switch(device, mode_prop, both_values)
        except TimeoutError:
            log.warning("%s: pas de propriété %s, upload par défaut", device, mode_prop)

    async def disconnect(self):
        if self._device is None:
            raise NoCameraError("aucune caméra sélectionnée")
        if self.sequence_running():
            raise BusyError("séquence en cours")
        await self.indi.set_switch(IMAGER_AGENT, "FILTER_CCD_LIST", {"NONE": "On"})
        self._connected = False

    def options(self) -> list:
        """Réglages DSLR utiles exposés à l'UI (mêmes menus que le backend INDI).
        On ne montre que ceux réellement présents sur le device connecté."""
        if not self._connected or self._device is None:
            return []
        out = []
        for name in OPTION_PROPS:
            prop = self.indi.get(self._device, name)
            if prop is not None and prop.ptype == "switch":
                out.append(prop.to_json())
        return out

    async def set_option(self, prop: str, element: str):
        if not self._connected or self._device is None:
            raise NotConnectedError("caméra non connectée")
        current = self.indi.get(self._device, prop)
        if current is None:
            raise HardwareError(f"réglage {prop} indisponible sur {self._device}")
        # Sélection exclusive (OneOfMany) : l'élément demandé On, les autres Off.
        values = {e: ("On" if e == element else "Off") for e in current.elements}
        await self.indi.set_switch(self._device, prop, values)
        await self.indi.wait_state(self._device, prop, timeout=8)

    # ---- séquence via AGENT_IMAGER_BATCH -------------------------------

    async def start_sequence(self, plan: dict):
        if not self._connected or self._device is None:
            raise NotConnectedError("caméra non connectée")
        if self.sequence_running():
            raise BusyError("une séquence est déjà en cours")

        # INDIGO (non-prod) : exécute le 1er lot de la 1re cible via l'agent Imager.
        # Le plan multi-cible/multi-filtre reste géré par le backend INDI.
        try:
            batch = plan["targets"][0]["batches"][0]
            exposure = float(batch["exposure"])
            count = int(batch["count"])
            interval = 0.0
        except (KeyError, IndexError, TypeError):
            raise BusyError("plan vide")

        device = self._device
        session_dir = self.store.new_session_dir(device.replace(" ", "_"))

        # Le CCD écrira frame_001.*, frame_002.*… directement dans la session.
        _, _, dir_prop, dir_e, prefix_e, obj_e = self._upload_scheme(device)
        await self.indi.set_text(device, dir_prop, {
            dir_e: str(session_dir) + "/",
            prefix_e: "frame_XXX",
            obj_e: "",
        })
        await self._set_upload_both(device)  # défensif : réaffirme juste avant le batch
        await self.indi.set_number(IMAGER_AGENT, "AGENT_IMAGER_BATCH", {
            "COUNT": count,
            "EXPOSURE": exposure,
            "DELAY": interval,
        })

        self._reset_seq()
        self._seq.update({
            "status": "running",
            "total": count,
            "exposure": exposure,
            "session": session_dir.name,
        })
        await self._publish_seq()

        await self.indi.set_switch(
            IMAGER_AGENT, "AGENT_START_PROCESS", {"EXPOSURE": "On"}
        )
        self._watch_task = asyncio.create_task(
            self._watch(session_dir, exposure, count, interval),
            name="indigo-sequence",
        )

    async def stop_sequence(self):
        if not self.sequence_running():
            return
        self._seq["status"] = "stopping"
        await self._publish_seq()
        try:
            await self.indi.set_switch(
                IMAGER_AGENT, "AGENT_ABORT_PROCESS", {"ABORT": "On"}
            )
        except Exception:
            log.exception("échec de l'abort de l'agent")
        if self._watch_task:
            self._watch_task.cancel()
            try:
                await self._watch_task
            except asyncio.CancelledError:
                pass
        self._seq["status"] = "idle"
        await self._publish_seq()

    async def _watch(self, session_dir: Path, exposure, count, interval):
        """Surveille le dossier de session : ingère chaque FITS écrit par le CCD."""
        seen: dict[str, int] = {}         # nom -> taille au dernier passage
        ingested: set[str] = set()
        started_seen = False
        deadline = time.time() + count * (exposure + interval) + 60 * count + 120
        try:
            while True:
                agent = self.indi.get(IMAGER_AGENT, "AGENT_START_PROCESS")
                if agent and agent.elements.get("EXPOSURE") == "On":
                    started_seen = True

                stats = self.indi.get(IMAGER_AGENT, "AGENT_IMAGER_STATS")
                if stats and self._seq["status"] == "running":
                    await self.broadcast({
                        "type": "exposure",
                        "remaining": float(stats.elements.get("EXPOSURE", 0.0)),
                        "state": "Busy",
                    })

                # Fichiers stables (taille inchangée depuis le dernier passage) et neufs.
                for path in sorted(session_dir.iterdir()):
                    name = path.name
                    if (path.suffix.lower() not in FRAME_EXTS
                            or name.endswith((".preview.jpg", ".thumb.jpg"))
                            or name in ingested):
                        continue
                    size = path.stat().st_size
                    if size > 0 and seen.get(name) == size:
                        info = await asyncio.to_thread(self.store.ingest_existing, path)
                        ingested.add(name)
                        self._seq["done"] = len(ingested)
                        self._seq["frame_started_at"] = time.time()
                        await self._publish_seq()
                        await self.broadcast({"type": "image", "image": info})
                    seen[name] = size

                if len(ingested) >= count:
                    break
                # L'agent a fini (process repassé Off) après avoir démarré : dernier scan.
                if started_seen and agent and agent.elements.get("EXPOSURE") != "On":
                    await asyncio.sleep(1.0)
                    for path in sorted(session_dir.iterdir()):
                        name = path.name
                        if (path.suffix.lower() in FRAME_EXTS
                                and not name.endswith((".preview.jpg", ".thumb.jpg"))
                                and name not in ingested and path.stat().st_size > 0):
                            info = await asyncio.to_thread(
                                self.store.ingest_existing, path
                            )
                            ingested.add(name)
                            self._seq["done"] = len(ingested)
                            await self.broadcast({"type": "image", "image": info})
                    break
                if time.time() > deadline:
                    self._seq["error"] = "délai dépassé (agent muet ?)"
                    break
                await asyncio.sleep(0.6)

            self._seq["status"] = "idle"
            await self._publish_seq()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.exception("séquence INDIGO en erreur")
            self._seq["status"] = "idle"
            self._seq["error"] = str(exc)
            await self._publish_seq()

    async def _publish_seq(self):
        await self.broadcast({"type": "sequence", "sequence": dict(self._seq)})

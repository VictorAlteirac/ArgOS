"""Abstraction caméra au-dessus du client INDI (GPhoto CCD, CCD Simulator, ASI…)."""

import asyncio
import logging

from .indi_client import INDIClient, Blob

log = logging.getLogger("airberry.camera")

# Propriétés switch utiles à exposer dans l'UI quand le driver les fournit.
OPTION_PROPS = ["CCD_ISO", "CAPTURE_FORMAT", "CCD_TRANSFER_FORMAT"]


class Camera:
    def __init__(self, client: INDIClient, device: str):
        self.client = client
        self.device = device
        self._blob_queue: asyncio.Queue[Blob] = asyncio.Queue()
        self._detached = False
        client.on_blob(self._on_blob)
        # Si le client INDI se reconnecte (restart d'indiserver…), enableBLOB
        # doit être renvoyé sur la nouvelle connexion, sinon plus d'images.
        client.on_connection(self._on_client_connection)

    def _on_client_connection(self, ok: bool):
        if ok and not self._detached:
            return self._resetup()

    async def _resetup(self):
        await asyncio.sleep(3)  # laisser arriver les définitions de propriétés
        if not self._detached and self.connected:
            await self._after_connect()

    def detach(self):
        """À appeler quand on remplace cette caméra par une autre."""
        self._detached = True

    def _on_blob(self, blob: Blob):
        if not self._detached and blob.device == self.device:
            self._blob_queue.put_nowait(blob)

    # ---- état ----------------------------------------------------------

    @property
    def connected(self) -> bool:
        prop = self.client.get(self.device, "CONNECTION")
        return bool(prop and prop.elements.get("CONNECT") == "On")

    @property
    def exposing(self) -> bool:
        prop = self.client.get(self.device, "CCD_EXPOSURE")
        return bool(prop and prop.state == "Busy")

    def sensor(self) -> dict | None:
        """Dimensions du capteur (CCD_INFO) pour calculer le champ : résolution
        (px) + taille de pixel (µm). None si la caméra ne les fournit pas."""
        info = self.client.get(self.device, "CCD_INFO")
        if not info:
            return None

        def _f(k):
            try:
                return float(info.elements.get(k))
            except (TypeError, ValueError):
                return None

        w, h, px = _f("CCD_MAX_X"), _f("CCD_MAX_Y"), _f("CCD_PIXEL_SIZE")
        if not (w and h and px):
            return None
        return {"w_px": int(w), "h_px": int(h), "pixel_um": px}

    def exposure_remaining(self) -> float:
        prop = self.client.get(self.device, "CCD_EXPOSURE")
        if prop and prop.state == "Busy":
            return float(prop.elements.get("CCD_EXPOSURE_VALUE", 0.0))
        return 0.0

    # ---- connexion -----------------------------------------------------

    async def connect(self, timeout: float = 30.0):
        await self.client.wait_for(self.device, "CONNECTION", timeout=10)
        if self.connected:
            # Déjà connecté (l'état driver survit à un restart d'AirBerry),
            # mais enableBLOB doit être renvoyé pour CETTE connexion client.
            await self._after_connect()
            return
        await self.client.set_switch(self.device, "CONNECTION", {"CONNECT": "On"})
        deadline = asyncio.get_event_loop().time() + timeout
        while asyncio.get_event_loop().time() < deadline:
            if self.connected:
                await self._after_connect()
                return
            prop = self.client.get(self.device, "CONNECTION")
            if prop and prop.state == "Alert":
                raise RuntimeError(
                    f"connexion refusée par le driver {self.device} "
                    "(appareil branché et allumé ?)"
                )
            await asyncio.sleep(0.3)
        raise TimeoutError(f"connexion à {self.device} sans réponse après {timeout}s")

    async def disconnect(self):
        await self.client.set_switch(self.device, "CONNECTION", {"DISCONNECT": "On"})

    async def _after_connect(self):
        # Les BLOBs doivent arriver chez nous, pas rester sur le Pi côté driver.
        await self.client.enable_blob(self.device)
        # Recharger la config sauvegardée du driver : indispensable après un crash
        # du driver (indi_gphoto perd CCD_INFO au restart et refuse alors d'exposer).
        try:
            await self.client.wait_for(self.device, "CONFIG_PROCESS", timeout=5)
            await self.client.set_switch(
                self.device, "CONFIG_PROCESS", {"CONFIG_LOAD": "On"}
            )
        except TimeoutError:
            pass
        try:
            await self.client.wait_for(self.device, "UPLOAD_MODE", timeout=5)
            await self.client.set_switch(
                self.device, "UPLOAD_MODE", {"UPLOAD_CLIENT": "On"}
            )
        except TimeoutError:
            log.info("%s: pas de propriété UPLOAD_MODE, on continue", self.device)

    # ---- options (ISO, format…) -----------------------------------------

    def options(self) -> list[dict]:
        result = []
        for name in OPTION_PROPS:
            prop = self.client.get(self.device, name)
            if prop is None or prop.ptype != "switch":
                continue
            result.append(prop.to_json())
        return result

    async def set_option(self, prop_name: str, element: str):
        prop = self.client.get(self.device, prop_name)
        if prop is None:
            raise KeyError(f"propriété {prop_name} inconnue sur {self.device}")
        # Sélection exclusive : l'élément demandé On, les autres Off.
        values = {e: ("On" if e == element else "Off") for e in prop.elements}
        await self.client.set_switch(self.device, prop_name, values)
        await self.client.wait_state(self.device, prop_name, timeout=10)

    # ---- capture ---------------------------------------------------------

    def _drain_blobs(self):
        while not self._blob_queue.empty():
            self._blob_queue.get_nowait()

    async def expose(self, seconds: float, timeout_margin: float = 45.0) -> Blob:
        """Lance une pose et attend le BLOB. Échoue vite si le driver passe en
        Alert (ex. USB coupé / sous-tension) au lieu d'attendre tout le timeout."""
        # enableBLOB est PAR CONNEXION client : si la caméra a été seulement
        # re-sélectionnée (driver déjà CONNECT=On) sans passer par connect(),
        # il n'a jamais été renvoyé → aucune image n'arrive. On le garantit ici.
        await self.client.enable_blob(self.device)
        self._drain_blobs()
        await self.client.set_number(
            self.device, "CCD_EXPOSURE", {"CCD_EXPOSURE_VALUE": seconds}
        )
        loop = asyncio.get_event_loop()
        deadline = loop.time() + seconds + timeout_margin
        while loop.time() < deadline:
            try:
                return await asyncio.wait_for(self._blob_queue.get(), timeout=0.5)
            except asyncio.TimeoutError:
                prop = self.client.get(self.device, "CCD_EXPOSURE")
                if prop and prop.state == "Alert":
                    raise RuntimeError(
                        "l'exposition a échoué côté driver (état Alert) — "
                        "vérifie l'alimentation et l'USB de la caméra"
                    )
        raise RuntimeError(
            f"aucune image reçue après {seconds + timeout_margin:.0f}s "
            "(caméra occupée, déconnectée, ou sous-tension ?)"
        )

    async def abort(self):
        prop = self.client.get(self.device, "CCD_ABORT_EXPOSURE")
        if prop is not None:
            await self.client.set_switch(
                self.device, "CCD_ABORT_EXPOSURE", {"ABORT": "On"}
            )

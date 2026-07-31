"""Pilotage de la monture (télescope) au-dessus du client INDI (EQMod HEQ5…).

Comme pour la caméra : on ne code aucune astronomie, on manipule les propriétés
INDI standard du télescope (mouvement manuel, vitesse, suivi, park, coordonnées).
"""

import asyncio
import logging

from .indi_client import INDIClient

log = logging.getLogger("airberry.mount")

# direction -> (propriété, élément à activer, élément opposé à couper)
_MOTION = {
    "n": ("TELESCOPE_MOTION_NS", "MOTION_NORTH", "MOTION_SOUTH"),
    "s": ("TELESCOPE_MOTION_NS", "MOTION_SOUTH", "MOTION_NORTH"),
    "e": ("TELESCOPE_MOTION_WE", "MOTION_EAST", "MOTION_WEST"),
    "w": ("TELESCOPE_MOTION_WE", "MOTION_WEST", "MOTION_EAST"),
}


class Mount:
    def __init__(self, client: INDIClient, device: str):
        self.client = client
        self.device = device

    @property
    def connected(self) -> bool:
        p = self.client.get(self.device, "CONNECTION")
        return bool(p and p.elements.get("CONNECT") == "On")

    async def connect(self, timeout: float = 20.0):
        await self.client.wait_for(self.device, "CONNECTION", timeout=10)
        if self.connected:
            return
        await self.client.set_switch(self.device, "CONNECTION", {"CONNECT": "On"})
        deadline = asyncio.get_event_loop().time() + timeout
        while asyncio.get_event_loop().time() < deadline:
            if self.connected:
                return
            p = self.client.get(self.device, "CONNECTION")
            if p and p.state == "Alert":
                raise RuntimeError(
                    f"connexion refusée par {self.device} "
                    "(câble EQDIR sur /dev/ttyUSB0, monture allumée ?)"
                )
            await asyncio.sleep(0.3)
        raise TimeoutError(f"connexion à {self.device} sans réponse après {timeout:.0f}s")

    async def disconnect(self):
        await self.client.set_switch(self.device, "CONNECTION", {"DISCONNECT": "On"})

    # ---- état ----------------------------------------------------------

    def _current_rate(self) -> str | None:
        p = self.client.get(self.device, "TELESCOPE_SLEW_RATE")
        if not p:
            return None
        for k, v in p.elements.items():
            if v == "On":
                return k
        return None

    def status(self) -> dict:
        coord = self.client.get(self.device, "EQUATORIAL_EOD_COORD")
        track = self.client.get(self.device, "TELESCOPE_TRACK_STATE")
        park = self.client.get(self.device, "TELESCOPE_PARK")
        ns = self.client.get(self.device, "TELESCOPE_MOTION_NS")
        we = self.client.get(self.device, "TELESCOPE_MOTION_WE")
        rate = self.client.get(self.device, "TELESCOPE_SLEW_RATE")
        slewing = any(p and p.state == "Busy" for p in (ns, we, coord))

        def _f(prop, key):
            try:
                return float(prop.elements.get(key)) if prop else None
            except (TypeError, ValueError):
                return None

        return {
            "present": True,
            "device": self.device,
            "connected": self.connected,
            "ra": _f(coord, "RA"),
            "dec": _f(coord, "DEC"),
            "tracking": bool(track and track.elements.get("TRACK_ON") == "On"),
            "parked": bool(park and park.elements.get("PARK") == "On"),
            "slewing": slewing,
            "rate": self._current_rate(),
            "rates": list(rate.elements.keys()) if rate else [],
        }

    # ---- commandes -----------------------------------------------------

    async def move(self, direction: str, active: bool):
        if direction not in _MOTION:
            raise KeyError(f"direction invalide: {direction}")
        prop, elem, opp = _MOTION[direction]
        if active:
            await self.client.set_switch(self.device, prop, {elem: "On", opp: "Off"})
        else:
            await self.client.set_switch(self.device, prop, {elem: "Off"})

    async def set_rate(self, rate: str):
        p = self.client.get(self.device, "TELESCOPE_SLEW_RATE")
        if not p or rate not in p.elements:
            raise KeyError(f"vitesse {rate} inconnue")
        await self.client.set_switch(
            self.device,
            "TELESCOPE_SLEW_RATE",
            {e: ("On" if e == rate else "Off") for e in p.elements},
        )

    async def set_tracking(self, on: bool):
        await self.client.set_switch(
            self.device,
            "TELESCOPE_TRACK_STATE",
            {"TRACK_ON": "On" if on else "Off", "TRACK_OFF": "Off" if on else "On"},
        )

    async def set_park(self, parked: bool):
        await self.client.set_switch(
            self.device,
            "TELESCOPE_PARK",
            {"PARK": "On" if parked else "Off", "UNPARK": "Off" if parked else "On"},
        )

    async def _set_coord_mode(self, mode: str):
        # mode: TRACK | SLEW | SYNC (exclusif)
        await self.client.set_switch(
            self.device,
            "ON_COORD_SET",
            {m: ("On" if m == mode else "Off") for m in ("TRACK", "SLEW", "SYNC")},
        )

    async def goto(self, ra_hours: float, dec_deg: float, track: bool = True):
        """Vise une cible : règle le mode (TRACK pour imager, sinon SLEW) puis
        envoie RA/DEC → la monture slew. RA en heures, DEC en degrés (INDI)."""
        await self._set_coord_mode("TRACK" if track else "SLEW")
        await self.client.set_number(
            self.device, "EQUATORIAL_EOD_COORD", {"RA": ra_hours, "DEC": dec_deg}
        )

    async def sync(self, ra_hours: float, dec_deg: float):
        """Recale la monture : lui dit « tu pointes réellement ici » (après plate
        solve). Puis on repasse en mode TRACK pour les goto suivants."""
        await self._set_coord_mode("SYNC")
        await self.client.set_number(
            self.device, "EQUATORIAL_EOD_COORD", {"RA": ra_hours, "DEC": dec_deg}
        )
        await self._set_coord_mode("TRACK")

    async def abort(self):
        p = self.client.get(self.device, "TELESCOPE_ABORT_MOTION")
        if p is not None:
            await self.client.set_switch(
                self.device, "TELESCOPE_ABORT_MOTION", {"ABORT": "On"}
            )
        # coupe aussi tout mouvement manuel resté actif
        await self.client.set_switch(
            self.device, "TELESCOPE_MOTION_NS", {"MOTION_NORTH": "Off", "MOTION_SOUTH": "Off"}
        )
        await self.client.set_switch(
            self.device, "TELESCOPE_MOTION_WE", {"MOTION_WEST": "Off", "MOTION_EAST": "Off"}
        )

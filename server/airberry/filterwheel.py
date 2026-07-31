"""Roue à filtres (ZWO EFW…) au-dessus du client INDI. Propriétés standard
FILTER_SLOT (position) + FILTER_NAME (noms des filtres)."""

import asyncio
import logging

from .indi_client import INDIClient

log = logging.getLogger("airberry.filterwheel")


def _slot_index(name: str) -> int:
    try:
        return int(name.rsplit("_", 1)[-1])
    except ValueError:
        return 0


class FilterWheel:
    def __init__(self, client: INDIClient, device: str):
        self.client = client
        self.device = device

    @property
    def connected(self) -> bool:
        p = self.client.get(self.device, "CONNECTION")
        return bool(p and p.elements.get("CONNECT") == "On")

    async def connect(self, timeout: float = 15.0):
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
                raise RuntimeError(f"connexion refusée par {self.device} (branchée ?)")
            await asyncio.sleep(0.3)
        raise TimeoutError(f"connexion à {self.device} sans réponse après {timeout:.0f}s")

    async def disconnect(self):
        await self.client.set_switch(self.device, "CONNECTION", {"DISCONNECT": "On"})

    def names(self) -> list[str]:
        p = self.client.get(self.device, "FILTER_NAME")
        if not p:
            return []
        items = sorted(p.elements.items(), key=lambda kv: _slot_index(kv[0]))
        return [v for _, v in items]

    def status(self) -> dict:
        slot = self.client.get(self.device, "FILTER_SLOT")
        names = self.names()
        cur = None
        moving = False
        if slot:
            try:
                cur = int(float(slot.elements.get("FILTER_SLOT_VALUE")))
            except (TypeError, ValueError):
                cur = None
            moving = slot.state == "Busy"
        current = names[cur - 1] if (cur and 1 <= cur <= len(names)) else None
        return {
            "present": True,
            "device": self.device,
            "connected": self.connected,
            "slot": cur,
            "names": names,
            "count": len(names),
            "current": current,
            "moving": moving,
        }

    async def set_filter(self, slot: int):
        await self.client.set_number(
            self.device, "FILTER_SLOT", {"FILTER_SLOT_VALUE": int(slot)}
        )

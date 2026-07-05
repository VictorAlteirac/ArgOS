"""Backends matériel d'AirBerry.

Deux implémentations derrière une interface commune :
- `indi` : pilotage direct des drivers via indiserver (L2 court-circuité, cf. §10).
- `indigo` : pilotage au-dessus des agents INDIGO (cible, cf. CLAUDE.md §2).

Sélection par la variable d'env AIRBERRY_BACKEND (défaut : indi).
"""

from .base import (
    CameraBackend,
    BackendError,
    NoCameraError,
    NotConnectedError,
    BusyError,
    DeviceNotFoundError,
    HardwareError,
)


def make_backend(name: str, hub_broadcast, store):
    if name == "indigo":
        from .indigo import IndigoBackend
        return IndigoBackend(hub_broadcast, store)
    from .indi import IndiBackend
    return IndiBackend(hub_broadcast, store)


__all__ = [
    "CameraBackend",
    "BackendError",
    "NoCameraError",
    "NotConnectedError",
    "BusyError",
    "DeviceNotFoundError",
    "HardwareError",
    "make_backend",
]

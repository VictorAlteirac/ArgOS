"""Interface commune aux backends matériel + exceptions traduites en codes HTTP."""

import abc


class BackendError(Exception):
    """Erreur générique d'un backend."""


class NoCameraError(BackendError):
    """Aucune caméra sélectionnée."""


class NotConnectedError(BackendError):
    """Caméra non connectée."""


class BusyError(BackendError):
    """Opération refusée : une séquence est en cours."""


class DeviceNotFoundError(BackendError):
    """Device demandé introuvable."""


class HardwareError(BackendError):
    """Le matériel/driver a refusé l'opération."""


class CameraBackend(abc.ABC):
    """Contrat que main.py utilise, indépendant d'INDI vs INDIGO.

    Toute la logique matériel vit dans les implémentations ; main.py ne fait que
    router les endpoints et traduire les exceptions ci-dessus en codes HTTP.
    """

    @abc.abstractmethod
    async def start(self) -> None:
        """Démarre la connexion à la couche matériel (appelé au lifespan)."""

    @abc.abstractmethod
    async def stop(self) -> None:
        """Arrêt propre (appelé à l'extinction de l'app)."""

    @abc.abstractmethod
    def status_fragment(self) -> dict:
        """Fragment d'état fusionné dans /api/status et poussé en WebSocket.

        Doit contenir les clés : indi (bool, couche matériel jointe), devices
        (list[str]), camera ({device, connected, exposing}), sequence (dict).
        """

    @abc.abstractmethod
    def sequence_running(self) -> bool:
        ...

    @abc.abstractmethod
    async def select(self, device: str) -> None:
        ...

    @abc.abstractmethod
    async def connect(self) -> None:
        ...

    @abc.abstractmethod
    async def disconnect(self) -> None:
        ...

    @abc.abstractmethod
    def options(self) -> list:
        ...

    @abc.abstractmethod
    async def set_option(self, prop: str, element: str) -> None:
        ...

    @abc.abstractmethod
    async def start_sequence(self, exposure: float, count: int, interval: float) -> None:
        ...

    @abc.abstractmethod
    async def stop_sequence(self) -> None:
        ...

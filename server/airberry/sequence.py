"""Exécution d'une séquence de poses : N images, exposition et intervalle fixes."""

import asyncio
import logging
import time

from .camera import Camera
from .images import ImageStore

log = logging.getLogger("airberry.sequence")


class SequenceRunner:
    def __init__(self, store: ImageStore, broadcast):
        self.store = store
        self.broadcast = broadcast  # coroutine (dict) -> None, push WebSocket
        self._task: asyncio.Task | None = None
        self.reset()

    def reset(self):
        self.status = "idle"          # idle | running | stopping
        self.total = 0
        self.done = 0
        self.exposure = 0.0
        self.frame_started_at = 0.0
        self.session = None
        self.error = None

    def to_json(self) -> dict:
        return {
            "status": self.status,
            "total": self.total,
            "done": self.done,
            "exposure": self.exposure,
            "frame_started_at": self.frame_started_at,
            "session": self.session,
            "error": self.error,
        }

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    async def start(self, camera: Camera, exposure: float, count: int,
                    interval: float = 0.0):
        if self.running:
            raise RuntimeError("une séquence est déjà en cours")
        self.reset()
        self.status = "running"
        self.total = count
        self.exposure = exposure
        self.error = None
        self._task = asyncio.create_task(
            self._run(camera, exposure, count, interval), name="sequence"
        )

    async def stop(self, camera: Camera):
        if not self.running:
            return
        self.status = "stopping"
        await self._publish()
        self._task.cancel()
        try:
            await self._task
        except asyncio.CancelledError:
            pass
        await camera.abort()
        self.status = "idle"
        await self._publish()

    async def _run(self, camera: Camera, exposure: float, count: int, interval: float):
        session_dir = self.store.new_session_dir(camera.device.replace(" ", "_"))
        self.session = session_dir.name
        try:
            for i in range(1, count + 1):
                self.frame_started_at = time.time()
                await self._publish()
                blob = await camera.expose(exposure)
                info = await asyncio.to_thread(
                    self.store.save_frame, session_dir, i, blob.data, blob.fmt
                )
                self.done = i
                await self._publish()
                await self.broadcast({"type": "image", "image": info})
                if i < count and interval > 0:
                    await asyncio.sleep(interval)
            self.status = "idle"
            await self._publish()
        except asyncio.CancelledError:
            # stop() remet le statut à idle et publie l'état final.
            log.info("séquence interrompue à %d/%d", self.done, count)
            raise
        except Exception as exc:
            log.exception("séquence en erreur")
            self.status = "idle"
            self.error = str(exc)
            await self._publish()

    async def _publish(self):
        await self.broadcast({"type": "sequence", "sequence": self.to_json()})

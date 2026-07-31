"""Exécution d'un PLAN de séquence : plusieurs cibles, chacune avec un GoTo
optionnel et une liste de lots (filtre + pose + nombre). Orchestration pure
au-dessus des devices (caméra/monture/roue) — aucune astronomie recodée.

Forme du plan (envoyé par l'UI) :
    {
      "targets": [
        {
          "name": "M31",
          "goto": {"ra": 0.712, "dec": 41.27} | null,   # ra heures, dec degrés
          "batches": [
            {"filter": 4, "exposure": 300, "count": 20},  # filter = slot EFW | null
            ...
          ]
        },
        ...
      ]
    }
"""

import asyncio
import logging
import time

log = logging.getLogger("airberry.sequence")


def plan_totals(plan: dict) -> tuple[int, float]:
    """Nombre total de poses + durée capture estimée (s, hors slew/téléchargement)."""
    frames = 0
    seconds = 0.0
    for t in plan.get("targets", []):
        for b in t.get("batches", []):
            n = int(b.get("count", 0))
            frames += n
            seconds += n * float(b.get("exposure", 0))
    return frames, seconds


class SequenceRunner:
    def __init__(self, store, broadcast):
        self.store = store
        self.broadcast = broadcast  # coroutine (dict) -> None, push WebSocket
        self._task: asyncio.Task | None = None
        self.reset()

    def reset(self):
        self.status = "idle"          # idle | running | stopping
        self.phase = "idle"           # idle | slew | filter | capture
        self.plan = None
        self.total = 0                # poses totales du plan
        self.total_seconds = 0.0      # durée capture estimée
        self.done = 0                 # poses faites (tout le plan)
        self.targets_total = 0
        self.target_idx = 0
        self.target_name = None
        self.batches_total = 0
        self.batch_idx = 0
        self.filter = None            # nom/slot du filtre courant
        self.exposure = 0.0
        self.frame = 0                # pose courante dans le lot
        self.frame_count = 0
        self.started_at = 0.0
        self.session = None
        self.error = None

    def to_json(self) -> dict:
        return {
            "status": self.status,
            "phase": self.phase,
            "total": self.total,
            "total_seconds": self.total_seconds,
            "done": self.done,
            "targets_total": self.targets_total,
            "target_idx": self.target_idx,
            "target_name": self.target_name,
            "batches_total": self.batches_total,
            "batch_idx": self.batch_idx,
            "filter": self.filter,
            "exposure": self.exposure,
            "frame": self.frame,
            "frame_count": self.frame_count,
            "started_at": self.started_at,
            "session": self.session,
            "error": self.error,
        }

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    async def start(self, plan: dict, camera, mount=None, filterwheel=None):
        if self.running:
            raise RuntimeError("une séquence est déjà en cours")
        if not plan.get("targets"):
            raise RuntimeError("plan vide")
        self.reset()
        self.status = "running"
        self.plan = plan
        self.total, self.total_seconds = plan_totals(plan)
        self.targets_total = len(plan["targets"])
        self.started_at = time.time()
        self._task = asyncio.create_task(
            self._run(plan, camera, mount, filterwheel), name="sequence"
        )

    async def stop(self, camera):
        if not self.running:
            return
        self.status = "stopping"
        await self._publish()
        self._task.cancel()
        try:
            await self._task
        except asyncio.CancelledError:
            pass
        try:
            await camera.abort()
        except Exception:
            pass
        self.status = "idle"
        self.phase = "idle"
        await self._publish()

    async def _wait_until(self, check, timeout: float, poll: float = 0.5):
        """Attend que check() renvoie False (ex. slewing/moving), borné."""
        deadline = asyncio.get_event_loop().time() + timeout
        while asyncio.get_event_loop().time() < deadline:
            try:
                if not check():
                    return
            except Exception:
                return
            await asyncio.sleep(poll)

    async def _run(self, plan, camera, mount, filterwheel):
        try:
            for ti, target in enumerate(plan["targets"]):
                self.target_idx = ti
                self.target_name = target.get("name") or f"Cible {ti + 1}"

                # 1) GoTo (si défini) puis attente de fin de slew
                goto = target.get("goto")
                if goto and mount is not None:
                    self.phase = "slew"
                    await self._publish()
                    await mount.goto(float(goto["ra"]), float(goto["dec"]))
                    await asyncio.sleep(1.5)  # laisser le slew démarrer
                    await self._wait_until(lambda: mount.status().get("slewing"), timeout=180)

                session_dir = self.store.new_session_dir(
                    (self.target_name or camera.device).replace(" ", "_")
                )
                self.session = session_dir.name
                batches = target.get("batches", [])
                self.batches_total = len(batches)

                for bi, batch in enumerate(batches):
                    self.batch_idx = bi
                    self.exposure = float(batch.get("exposure", 1))
                    self.frame_count = int(batch.get("count", 1))

                    # 2) Filtre (si défini) puis attente de fin de rotation
                    slot = batch.get("filter")
                    if slot and filterwheel is not None:
                        self.phase = "filter"
                        await self._publish()
                        await filterwheel.set_filter(int(slot))
                        await asyncio.sleep(0.8)
                        await self._wait_until(
                            lambda: filterwheel.status().get("moving"), timeout=30
                        )
                        st = filterwheel.status()
                        self.filter = st.get("current") or slot

                    # 3) Capture des N poses du lot
                    self.phase = "capture"
                    for k in range(1, self.frame_count + 1):
                        self.frame = k
                        await self._publish()
                        blob = await camera.expose(self.exposure)
                        prefix = f"{self.target_name}"
                        if slot:
                            prefix += f"_{self.filter}"
                        info = await asyncio.to_thread(
                            self.store.save_frame, session_dir, self.done + 1,
                            blob.data, blob.fmt,
                        )
                        self.done += 1
                        await self._publish()
                        await self.broadcast({"type": "image", "image": info})

            self.status = "idle"
            self.phase = "idle"
            await self._publish()
        except asyncio.CancelledError:
            log.info("séquence interrompue à %d/%d", self.done, self.total)
            raise
        except Exception as exc:
            log.exception("séquence en erreur")
            self.status = "idle"
            self.phase = "idle"
            self.error = str(exc)
            await self._publish()

    async def _publish(self):
        await self.broadcast({"type": "sequence", "sequence": self.to_json()})

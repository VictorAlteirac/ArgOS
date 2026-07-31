"""AirBerry L3 — API REST + WebSocket, sert aussi la PWA (L4).

Le pilotage matériel est délégué à un backend (INDI direct ou agents INDIGO),
choisi par la variable d'env AIRBERRY_BACKEND (défaut : indi).

Démarrage : uvicorn airberry.main:app --host 0.0.0.0 --port 8080
"""

import asyncio
import contextlib
import json
import logging
import os
import re
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .backends import (
    BackendError,
    BusyError,
    DeviceNotFoundError,
    HardwareError,
    NoCameraError,
    NotConnectedError,
    make_backend,
)
from .images import ImageStore

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s %(name)s %(levelname)s %(message)s")
log = logging.getLogger("airberry.main")

BACKEND_NAME = os.environ.get("AIRBERRY_BACKEND", "indi")
WEBAPP_DIST = Path(__file__).resolve().parent.parent.parent / "webapp" / "dist"

_HTTP_CODES = {
    DeviceNotFoundError: 404,
    HardwareError: 502,
    NotConnectedError: 409,
    BusyError: 409,
    NoCameraError: 409,
}


def _raise_http(exc: BackendError):
    for klass, code in _HTTP_CODES.items():
        if isinstance(exc, klass):
            raise HTTPException(code, str(exc))
    raise HTTPException(400, str(exc))


class Hub:
    """Diffusion des événements JSON vers tous les WebSockets connectés."""

    def __init__(self):
        self.sockets: set[WebSocket] = set()

    async def broadcast(self, message: dict):
        dead = []
        for ws in self.sockets:
            try:
                await ws.send_text(json.dumps(message))
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.sockets.discard(ws)


hub = Hub()
store = ImageStore()
backend = make_backend(BACKEND_NAME, hub.broadcast, store)


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("backend matériel : %s", BACKEND_NAME)
    await backend.start()
    yield
    await backend.stop()


app = FastAPI(title="AirBerry", lifespan=lifespan)


# ---- modèles -------------------------------------------------------------------

class SelectBody(BaseModel):
    device: str


class OptionBody(BaseModel):
    property: str
    element: str


class Batch(BaseModel):
    filter: int | None = None            # slot EFW (1..N) ou None
    exposure: float = Field(gt=0, le=3600)
    count: int = Field(gt=0, le=1000)


class GotoCoord(BaseModel):
    ra: float = Field(ge=0, le=24)       # heures
    dec: float = Field(ge=-90, le=90)    # degrés


class Target(BaseModel):
    name: str = ""
    goto: GotoCoord | None = None
    batches: list[Batch] = Field(min_length=1)


class PlanBody(BaseModel):
    targets: list[Target] = Field(min_length=1)


class MountMoveBody(BaseModel):
    direction: str = Field(pattern="^[nsew]$")
    active: bool


class MountRateBody(BaseModel):
    rate: str


class MountFlagBody(BaseModel):
    value: bool


class FilterSetBody(BaseModel):
    slot: int = Field(ge=1, le=32)


class MountGotoBody(BaseModel):
    ra: float = Field(ge=0, le=24)      # ascension droite en heures
    dec: float = Field(ge=-90, le=90)   # déclinaison en degrés


# ---- API -----------------------------------------------------------------------

def _status() -> dict:
    return {"type": "status", **backend.status_fragment()}


@app.get("/api/status")
async def get_status():
    return _status()


@app.post("/api/camera/select")
async def select_camera(body: SelectBody):
    try:
        await backend.select(body.device)
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return _status()


@app.post("/api/camera/connect")
async def connect_camera():
    try:
        await backend.connect()
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return _status()


@app.post("/api/camera/disconnect")
async def disconnect_camera():
    try:
        await backend.disconnect()
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return _status()


@app.get("/api/camera/options")
async def camera_options():
    return backend.options()


@app.post("/api/camera/options")
async def set_camera_option(body: OptionBody):
    try:
        await backend.set_option(body.property, body.element)
    except BackendError as exc:
        _raise_http(exc)
    return backend.options()


@app.post("/api/sequence/start")
async def start_sequence(body: PlanBody):
    try:
        await backend.start_sequence(body.model_dump())
    except BackendError as exc:
        _raise_http(exc)
    return backend.status_fragment()["sequence"]


@app.post("/api/sequence/stop")
async def stop_sequence():
    try:
        await backend.stop_sequence()
    except BackendError as exc:
        _raise_http(exc)
    return backend.status_fragment()["sequence"]


@app.get("/api/images")
async def list_images():
    return await asyncio.to_thread(store.list_images)


@app.get("/api/images/file")
async def get_image(id: str, kind: str = "preview"):
    if kind not in ("raw", "preview", "thumb"):
        raise HTTPException(400, "kind doit être raw|preview|thumb")
    try:
        path = store.resolve(id, kind)
    except FileNotFoundError:
        raise HTTPException(404, "image introuvable")
    except PermissionError:
        raise HTTPException(403, "chemin invalide")
    return FileResponse(path)


# ---- Monture --------------------------------------------------------------

@app.get("/api/mount/status")
async def mount_status():
    return backend.mount_status()


@app.post("/api/mount/connect")
async def mount_connect():
    try:
        await backend.mount_connect()
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return backend.mount_status()


@app.post("/api/mount/disconnect")
async def mount_disconnect():
    try:
        await backend.mount_disconnect()
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return backend.mount_status()


@app.post("/api/mount/goto")
async def mount_goto(body: MountGotoBody):
    try:
        await backend.mount_goto(body.ra, body.dec)
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return {"ok": True}


@app.post("/api/mount/sync")
async def mount_sync(body: MountGotoBody):
    try:
        await backend.mount_sync(body.ra, body.dec)
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return {"ok": True}


@app.post("/api/mount/move")
async def mount_move(body: MountMoveBody):
    try:
        await backend.mount_move(body.direction, body.active)
    except BackendError as exc:
        _raise_http(exc)
    return {"ok": True}


@app.post("/api/mount/rate")
async def mount_rate(body: MountRateBody):
    try:
        await backend.mount_set_rate(body.rate)
    except BackendError as exc:
        _raise_http(exc)
    return {"ok": True}


@app.post("/api/mount/track")
async def mount_track(body: MountFlagBody):
    try:
        await backend.mount_set_tracking(body.value)
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return {"ok": True}


@app.post("/api/mount/park")
async def mount_park(body: MountFlagBody):
    try:
        await backend.mount_set_park(body.value)
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return {"ok": True}


@app.post("/api/mount/abort")
async def mount_abort():
    try:
        await backend.mount_abort()
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return {"ok": True}


# ---- Roue à filtres -------------------------------------------------------

@app.get("/api/filter/status")
async def filter_status():
    return backend.filter_status()


@app.post("/api/filter/connect")
async def filter_connect():
    try:
        await backend.filter_connect()
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return backend.filter_status()


@app.post("/api/filter/disconnect")
async def filter_disconnect():
    try:
        await backend.filter_disconnect()
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return backend.filter_status()


@app.post("/api/filter/set")
async def filter_set(body: FilterSetBody):
    try:
        await backend.filter_set(body.slot)
    except BackendError as exc:
        _raise_http(exc)
    await hub.broadcast(_status())
    return backend.filter_status()


@app.post("/api/system/poweroff")
async def system_poweroff():
    """Arrêt propre du Pi — indispensable avant de couper l'alim (corruption SD)."""
    if backend.sequence_running():
        raise HTTPException(409, "séquence en cours — l'arrêter d'abord")
    log.warning("extinction du Pi demandée depuis l'UI")
    asyncio.get_event_loop().call_later(
        1.0, lambda: asyncio.ensure_future(
            asyncio.create_subprocess_exec("sudo", "-n", "poweroff")
        )
    )
    return {"ok": True, "message": "Extinction dans 1 s — attendre que la LED verte s'éteigne"}


@app.post("/api/system/reboot")
async def system_reboot():
    if backend.sequence_running():
        raise HTTPException(409, "séquence en cours — l'arrêter d'abord")
    log.warning("redémarrage du Pi demandé depuis l'UI")
    asyncio.get_event_loop().call_later(
        1.0, lambda: asyncio.ensure_future(
            asyncio.create_subprocess_exec("sudo", "-n", "reboot")
        )
    )
    return {"ok": True, "message": "Redémarrage dans 1 s"}


async def _vcgen(*args: str) -> str:
    """Lit une valeur vcgencmd (Pi). Chaîne vide si indisponible (ex. PC de dev)."""
    try:
        proc = await asyncio.create_subprocess_exec(
            "vcgencmd", *args,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=3)
        return out.decode(errors="ignore").strip()
    except Exception:
        return ""


@app.get("/api/system/health")
async def system_health():
    """État matériel du Pi : température + throttle/sous-tension (piège alim §9).

    Bits de `get_throttled` : 0=sous-tension now, 2=throttled now,
    16=sous-tension déjà survenue, 18=throttle déjà survenu."""
    thr_raw = await _vcgen("get_throttled")   # ex. "throttled=0x50000"
    tmp_raw = await _vcgen("measure_temp")     # ex. "temp=61.0'C"
    available = bool(thr_raw)
    bits = 0
    m = re.search(r"0x[0-9a-fA-F]+", thr_raw)
    if m:
        bits = int(m.group(0), 16)
    temp = None
    mt = re.search(r"[-\d.]+", tmp_raw)
    if mt:
        try:
            temp = float(mt.group(0))
        except ValueError:
            temp = None
    return {
        "available": available,
        "temp": temp,
        "undervoltage_now": bool(bits & 0x1),
        "throttled_now": bool(bits & 0x4),
        "undervoltage_past": bool(bits & 0x10000),
        "throttled_past": bool(bits & 0x40000),
        "ok": available and bits == 0,
    }


# ---- Proxy des données Stellarium (skydata) --------------------------------
# Même origine que l'app → pas de CORS pour le moteur WASM. Cache disque sur le
# Pi = base de l'hors-ligne : chaque tuile consultée reste dispo sans internet.

# CDN DigitalOcean = vraie source des données Stellarium (stellarium-web.org/skydata
# renvoie le SPA, pas les données). Le proxy fetch server-side → pas de CORS.
SKYDATA_UPSTREAM = "https://stellarium.sfo2.cdn.digitaloceanspaces.com"
SKYDATA_CACHE = (
    Path(os.environ.get("AIRBERRY_DATA", "~/airberry-data")).expanduser()
    / "skydata-cache"
)
_skydata_client: httpx.AsyncClient | None = None


@app.get("/skydata/{path:path}")
async def skydata_proxy(path: str, request: Request):
    global _skydata_client
    cache_root = SKYDATA_CACHE.resolve()
    cache_file = (SKYDATA_CACHE / path).resolve()
    if not str(cache_file).startswith(str(cache_root)):
        raise HTTPException(400, "chemin invalide")

    if not request.url.query and cache_file.is_file():
        return FileResponse(cache_file)

    if _skydata_client is None:
        _skydata_client = httpx.AsyncClient(
            base_url=SKYDATA_UPSTREAM, timeout=30, follow_redirects=True
        )
    url = f"/{path}" + (f"?{request.url.query}" if request.url.query else "")
    try:
        r = await _skydata_client.get(url)
    except Exception:
        raise HTTPException(502, "skydata upstream indisponible")

    if r.status_code == 200 and not request.url.query:
        try:
            cache_file.parent.mkdir(parents=True, exist_ok=True)
            cache_file.write_bytes(r.content)
        except Exception:
            log.debug("cache skydata échoué pour %s", path)

    return Response(
        content=r.content,
        status_code=r.status_code,
        media_type=r.headers.get("content-type", "application/octet-stream"),
    )


@app.websocket("/api/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    hub.sockets.add(ws)
    try:
        await ws.send_text(json.dumps(_status()))
        while True:
            # On n'attend rien du client ; ce read détecte la déconnexion.
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        hub.sockets.discard(ws)


# ---- PWA (fichiers statiques) — monté en dernier pour ne pas masquer /api ------

if WEBAPP_DIST.exists():
    app.mount("/", StaticFiles(directory=WEBAPP_DIST, html=True), name="webapp")

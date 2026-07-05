"""Sauvegarde des BLOBs et génération des previews JPEG.

Lecteur FITS minimal intégré : les FITS émis par les drivers INDI sont des
fichiers simples (un HDU, données non compressées) ; astropy serait surdimensionné
ici. Si un FITS exotique apparaît un jour, on branchera astropy à ce moment-là.
"""

import io
import logging
import os
import re
import time
from pathlib import Path

import numpy as np
from PIL import Image

log = logging.getLogger("airberry.images")

DATA_DIR = Path(os.environ.get("AIRBERRY_DATA", "~/airberry-data")).expanduser()
IMAGES_DIR = DATA_DIR / "images"

PREVIEW_MAX = 1600
THUMB_MAX = 400


# ---- lecture FITS minimale --------------------------------------------------

def _read_fits(data: bytes) -> np.ndarray:
    """Retourne un tableau 2D (mono) ou 3D (couleur, HxWx3) en float32."""
    header = {}
    pos = 0
    end_found = False
    while not end_found:
        block = data[pos:pos + 2880]
        if len(block) < 2880:
            raise ValueError("FITS tronqué (header)")
        for i in range(0, 2880, 80):
            card = block[i:i + 80].decode("ascii", errors="replace")
            key = card[:8].strip()
            if key == "END":
                end_found = True
                break
            if "=" in card:
                value = card[10:].split("/")[0].strip().strip("'").strip()
                header[key] = value
        pos += 2880

    bitpix = int(header["BITPIX"])
    naxis = int(header["NAXIS"])
    axes = [int(header[f"NAXIS{i}"]) for i in range(1, naxis + 1)]
    bzero = float(header.get("BZERO", 0.0))
    bscale = float(header.get("BSCALE", 1.0))

    dtype = {8: ">u1", 16: ">i2", 32: ">i4", -32: ">f4", -64: ">f8"}[bitpix]
    count = int(np.prod(axes))
    arr = np.frombuffer(data, dtype=dtype, count=count, offset=pos).astype(np.float32)
    arr = arr * bscale + bzero

    if naxis == 2:
        return arr.reshape(axes[1], axes[0])
    if naxis == 3:
        # FITS: NAXIS3 = plans couleur -> on transpose en HxWx3
        cube = arr.reshape(axes[2], axes[1], axes[0])
        return np.moveaxis(cube, 0, -1)
    raise ValueError(f"NAXIS={naxis} non géré")


def _autostretch(arr: np.ndarray) -> np.ndarray:
    """Stretch asinh simple, borné par percentiles — suffisant pour une preview."""
    sample = arr[::4, ::4] if arr.ndim == 2 else arr[::4, ::4, :]
    lo = np.percentile(sample, 0.25)
    hi = np.percentile(sample, 99.8)
    if hi <= lo:
        hi = lo + 1.0
    x = np.clip((arr - lo) / (hi - lo), 0.0, 1.0)
    k = 10.0
    y = np.arcsinh(k * x) / np.arcsinh(k)
    return (y * 255.0).astype(np.uint8)


def _fits_to_pil(data: bytes) -> Image.Image:
    arr = _autostretch(_read_fits(data))
    if arr.ndim == 3:
        return Image.fromarray(arr, mode="RGB")
    return Image.fromarray(arr, mode="L")


# ---- extraction de la preview d'un RAW Canon --------------------------------

def _cr2_to_pil(data: bytes) -> Image.Image | None:
    """Un CR2 embarque plusieurs JPEG. Le plus gros est le RAW lossless
    (indécodable par Pillow) : on essaie les segments par taille décroissante
    et on garde le premier qui se décode (= la preview plein format)."""
    segments = []
    for match in re.finditer(b"\xff\xd8\xff", data):
        start = match.start()
        end = data.find(b"\xff\xd9", start)
        if end != -1:
            segments.append(data[start:end + 2])
    segments.sort(key=len, reverse=True)
    for segment in segments:
        try:
            img = Image.open(io.BytesIO(segment))
            img.load()
            return img.convert("RGB")
        except Exception:
            continue
    return None


# ---- store -------------------------------------------------------------------

class ImageStore:
    def __init__(self):
        IMAGES_DIR.mkdir(parents=True, exist_ok=True)

    def new_session_dir(self, label: str = "seq") -> Path:
        day = time.strftime("%Y-%m-%d")
        stamp = time.strftime("%H%M%S")
        path = IMAGES_DIR / day / f"{stamp}-{label}"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def ingest_existing(self, path: Path) -> dict:
        """Fabrique les previews d'un fichier déjà écrit sur disque (mode INDIGO
        LOCAL : c'est le CCD qui a écrit le FITS, on le prend en charge en place)."""
        ext = path.suffix.lower().lstrip(".")
        self._make_previews(path, path.read_bytes(), ext)
        return self.describe(path)

    def save_frame(self, session_dir: Path, index: int, data: bytes, fmt: str) -> dict:
        ext = (fmt or ".bin").lower().lstrip(".")
        if ext in ("jpeg",):
            ext = "jpg"
        name = f"frame_{index:04d}.{ext}"
        path = session_dir / name
        path.write_bytes(data)
        self._make_previews(path, data, ext)
        return self.describe(path)

    def _make_previews(self, path: Path, data: bytes, ext: str):
        img = None
        try:
            if ext in ("fits", "fit", "fts"):
                img = _fits_to_pil(data)
            elif ext in ("jpg", "png", "tif", "tiff"):
                img = Image.open(io.BytesIO(data)).convert("RGB")
            elif ext in ("cr2", "nef", "raw"):
                img = _cr2_to_pil(data)
        except Exception:
            log.exception("preview impossible pour %s", path.name)
        if img is None:
            return
        for suffix, size in ((".preview.jpg", PREVIEW_MAX), (".thumb.jpg", THUMB_MAX)):
            copy = img.copy()
            copy.thumbnail((size, size))
            copy.save(path.with_name(path.stem + suffix), "JPEG", quality=85)

    # ---- lecture -------------------------------------------------------

    def describe(self, path: Path) -> dict:
        rel = path.relative_to(IMAGES_DIR).as_posix()
        stat = path.stat()
        return {
            "id": rel,
            "name": path.name,
            "session": path.parent.relative_to(IMAGES_DIR).as_posix(),
            "size": stat.st_size,
            "mtime": stat.st_mtime,
            "has_preview": path.with_name(path.stem + ".preview.jpg").exists(),
        }

    def list_images(self, limit: int = 200) -> list[dict]:
        frames = [
            p for p in IMAGES_DIR.rglob("frame_*.*")
            if not p.name.endswith((".preview.jpg", ".thumb.jpg"))
        ]
        frames.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        return [self.describe(p) for p in frames[:limit]]

    def resolve(self, image_id: str, kind: str = "raw") -> Path:
        path = (IMAGES_DIR / image_id).resolve()
        if not path.is_relative_to(IMAGES_DIR.resolve()):
            raise PermissionError("chemin hors du répertoire images")
        if kind == "preview":
            path = path.with_name(path.stem + ".preview.jpg")
        elif kind == "thumb":
            path = path.with_name(path.stem + ".thumb.jpg")
        if not path.exists():
            raise FileNotFoundError(image_id)
        return path

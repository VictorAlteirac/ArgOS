#!/usr/bin/env python3
"""Miroir des données Stellarium (CDN DigitalOcean) → cache disque du Pi = ciel offline.

Pourquoi ce script existe
-------------------------
Le proxy /skydata (server/airberry/main.py) est cache-first : toute tuile déjà sur
le disque du Pi est servie en ~10 ms sans réseau. Ce script *pré-remplit* ce cache
avec TOUT le ciel (étoiles, objets, Voie lactée, paysage, planètes + imagerie DSS
tout-le-ciel jusqu'à l'ordre 6) → la carte marche sur le terrain sans internet.

⚠️ À exécuter SUR LE PC, pas sur le Pi.
Le Pi met ~5,15 s par requête vers ce CDN (chemin câble-NAT), le PC ~0,05 s
(mesuré le 2026-07-08). Aspirer 85 000 tuiles depuis le Pi = des heures ; depuis le
PC = ~15 min. On télécharge donc en local puis on transfère par le câble gigabit.

Usage
-----
  # 1. Télécharger sur le PC (~2,9 Go, ~15 min) :
  LOCAL_CACHE=/chemin/local/skydata-cache python tools/mirror-skydata.py

  # 2. Transférer au Pi (tar streamé par SSH, merge dans le cache existant) :
  tar -C /chemin/local/skydata-cache -cf - . \
    | ssh astro@192.168.137.50 "tar -xf - -C /home/astro/airberry-data/skydata-cache"

Notes
-----
- Structure HiPS : {survey}/Norder{k}/Dir{(Npix//10000)*10000}/Npix{n}.{ext}
  ext = eph (catalogues étoiles/objets) ou webp (imagerie). 403 = tuile inexistante
  (couverture éparse) → ignorée.
- Reprend là où il s'est arrêté (saute les fichiers déjà présents).
- Pour plus de détail DSS : passer l'ordre du survey "surveys/dss/v1" de 6 à 7
  (~2 Go de plus, plus long). L'ordre 6 = résolution moyenne tout-le-ciel.
"""
import os, threading, concurrent.futures, time, urllib.request

CDN = "https://stellarium.sfo2.cdn.digitaloceanspaces.com"
LOCAL = os.environ["LOCAL_CACHE"]
THREADS = 32

BASE = "swe-data-packs/base/2020-09-01/base_2020-09-01_1aa210df"
MINI = "swe-data-packs/minimal/2020-09-01/minimal_2020-09-01_186e7ee2"
EXT  = "swe-data-packs/extended/2020-03-11/extended_2020-03-11_26aa5ab8"

# (chemin, ordre_max, extension, imagerie?)
SURVEYS = [
    (f"{MINI}/stars", 4, "eph", False),
    (f"{BASE}/stars", 4, "eph", False),
    (f"{EXT}/stars",  4, "eph", False),
    (f"{BASE}/dso",   4, "eph", False),
    (f"{EXT}/dso",    4, "eph", False),
    ("surveys/milkyway/v1", 3, "webp", True),
    ("landscapes/v1/guereins", 3, "webp", True),
    ("surveys/dss/v1", 6, "webp", True),
]
for p in ["sun", "mercury", "venus", "moon", "mars", "jupiter", "saturn", "uranus", "neptune"]:
    SURVEYS.append((f"surveys/sso/{p}/v1", 3, "webp", True))
FLAT = ["mpc/v1/mpcorb.dat", "mpc/v1/CometEls.txt",
        "skysources/v1/tle_satellite.jsonl.gz",
        "skycultures/v3/western/index.json", "skycultures/v3/western/description.md"]

lock = threading.Lock()
st = {"ok": 0, "skip": 0, "miss": 0, "bytes": 0}


def fetch(path):
    dst = os.path.join(LOCAL, path.replace("/", os.sep))
    try:
        if os.path.exists(dst) and os.path.getsize(dst) > 0:
            with lock: st["skip"] += 1
            return
    except OSError:
        pass
    try:
        req = urllib.request.Request(CDN + "/" + path, headers={"User-Agent": "argos"})
        with urllib.request.urlopen(req, timeout=25) as r:
            data = r.read()
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        tmp = dst + ".tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, dst)
        with lock:
            st["ok"] += 1
            st["bytes"] += len(data)
    except Exception:
        with lock:
            st["miss"] += 1


def gen():
    for path, maxo, ext, img in SURVEYS:
        for m in ("properties", "metadata.json", "moc.fits"):
            yield f"{path}/{m}"
        for order in range(maxo + 1):
            if img:
                yield f"{path}/Norder{order}/Allsky.{ext}"
            for npix in range(12 * (4 ** order)):
                d = (npix // 10000) * 10000
                yield f"{path}/Norder{order}/Dir{d}/Npix{npix}.{ext}"
    for f in FLAT:
        yield f


def main():
    done = threading.Event()

    def prog():
        while not done.wait(15):
            with lock:
                print(f"[{time.strftime('%H:%M:%S')}] ok={st['ok']} skip={st['skip']} "
                      f"miss={st['miss']} {st['bytes'] // 1048576} Mo", flush=True)

    threading.Thread(target=prog, daemon=True).start()
    t0 = time.time()
    with concurrent.futures.ThreadPoolExecutor(max_workers=THREADS) as ex:
        list(ex.map(fetch, gen()))
    done.set()
    print(f"FINI en {int(time.time() - t0)}s — ok={st['ok']} skip={st['skip']} "
          f"miss={st['miss']} total={st['bytes'] // 1048576} Mo", flush=True)


if __name__ == "__main__":
    main()

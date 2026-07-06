#!/usr/bin/env bash
# Construit le moteur Stellarium Web Engine (stellarium-web-engine.js + .wasm)
# via Docker + l'image officielle emscripten/emsdk, puis le vendorise dans la PWA.
#
# Reproductible : aucune dépendance locale hormis Docker. Sortie officielle du
# dépôt Stellarium (make js → emscons scons mode=release → build/).
#
# Usage : bash tools/build-stellarium-engine.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/webapp/public/stellarium"
mkdir -p "$OUT"
# Chemin Windows (forward slash) pour docker cp depuis Git Bash.
OUT_WIN="$(cygpath -m "$OUT" 2>/dev/null || echo "$OUT")"

echo "== Build du moteur Stellarium dans emscripten/emsdk (pull image + compile, quelques minutes) =="
docker rm -f swe-build >/dev/null 2>&1 || true

# Version emscripten pinnée = celle de Stellarium (apps/web-frontend/Dockerfile.jsbuild).
# Les versions récentes cassent (EXTRA_EXPORTED_RUNTIME_METHODS retiré).
# Pas de -v (les chemins Windows/Git Bash cassent le mount) : on build puis docker cp.
# scons via pip (l'image buster est EOL → apt cassé ; git+make sont déjà présents).
MSYS_NO_PATHCONV=1 docker run --name swe-build emscripten/emsdk:1.39.17 bash -c '
  set -e
  pip3 install --no-cache-dir "scons==4.4.0"
  git clone --depth 1 https://github.com/Stellarium/stellarium-web-engine /swe
  cd /swe && make js
  mkdir -p /out && cp build/stellarium-web-engine.js build/stellarium-web-engine.wasm /out/
  echo "-- produits :" && ls -la /out
'

echo "== Extraction des artefacts =="
MSYS_NO_PATHCONV=1 docker cp "swe-build:/out/stellarium-web-engine.js"   "$OUT_WIN/stellarium-web-engine.js"
MSYS_NO_PATHCONV=1 docker cp "swe-build:/out/stellarium-web-engine.wasm" "$OUT_WIN/stellarium-web-engine.wasm"
docker rm -f swe-build >/dev/null

echo "== OK — moteur vendorisé dans webapp/public/stellarium/ =="
ls -la "$OUT"

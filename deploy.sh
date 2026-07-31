#!/usr/bin/env bash
# Déploiement AirBerry : build de la PWA, push sur le Pi, restart du service.
set -euo pipefail

PI="${AIRBERRY_PI:-astro@raspberrypi.local}"
ROOT="$(cd "$(dirname "$0")" && pwd)"

echo "== Build PWA =="
npm --prefix "$ROOT/webapp" run build

echo "== Archive + push =="
TAR="$ROOT/.airberry-deploy.tgz"
tar czf "$TAR" -C "$ROOT" server webapp/dist
scp -q "$TAR" "$PI:/tmp/airberry.tgz"
rm "$TAR"

echo "== Install sur le Pi =="
ssh "$PI" bash -s <<'EOF'
set -euo pipefail
mkdir -p ~/airberry
tar xzf /tmp/airberry.tgz -C ~/airberry
rm /tmp/airberry.tgz
cd ~/airberry
[ -d venv ] || python3 -m venv --system-site-packages venv
./venv/bin/pip install -q -r server/requirements.txt
sudo cp server/airberry.service /etc/systemd/system/airberry.service
# Cible de dev INDIGO (port 7625) — installée/activée, PAS redémarrée au déploiement
# (indépendante du code Python ; la redémarrer casserait une session de dev en cours).
sudo cp server/airberry-indigo.service /etc/systemd/system/airberry-indigo.service
sudo systemctl daemon-reload
sudo systemctl enable airberry airberry-indigo 2>/dev/null
sudo systemctl restart airberry
EOF

echo "== OK — http://${PI#*@}:8080 =="

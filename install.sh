#!/usr/bin/env bash
# ============================================================================
#  ArgOS — installation sur un Raspberry Pi (Raspberry Pi OS Lite 64 bits).
#
#  À lancer SUR LE PI, depuis le dépôt cloné :
#      git clone https://github.com/VictorAlteirac/ArgOS.git
#      cd ArgOS
#      bash install.sh
#
#  Installe : dépendances système, INDI + Web Manager (best effort), Node,
#  le venv Python, build de la PWA, et un service systemd `airberry`
#  (nom interne historique ; l'app s'affiche « ArgOS »).
# ============================================================================
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
USER_NAME="$(id -un)"
PORT="${ARGOS_PORT:-8080}"
SERVICE="airberry"

say() { printf "\n\033[1;33m== %s ==\033[0m\n" "$*"; }

say "ArgOS — installation dans $REPO_DIR (utilisateur $USER_NAME, port $PORT)"

# --- 1. Dépendances système ------------------------------------------------
say "Dépendances système (apt)"
sudo apt-get update
sudo apt-get install -y python3-venv python3-numpy python3-pil git curl pipx

# --- 2. INDI + INDI Web Manager (best effort) ------------------------------
if ! command -v indiserver >/dev/null 2>&1; then
  say "INDI absent — tentative d'installation"
  sudo apt-get install -y indi-full 2>/dev/null \
    || sudo apt-get install -y indi-bin indi-asi indi-eqmod indi-gphoto 2>/dev/null \
    || echo "!! INDI introuvable dans apt — installe-le à la main (voir README) puis relance."
fi
if ! command -v indi-web >/dev/null 2>&1; then
  say "INDI Web Manager (indiweb)"
  pipx install indiweb || echo "!! indiweb non installé — voir README."
  pipx ensurepath >/dev/null 2>&1 || true
fi

# --- 3. Node.js (pour builder la PWA) --------------------------------------
if ! command -v npm >/dev/null 2>&1; then
  say "Node.js (NodeSource 20.x)"
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

# --- 4. Backend : venv Python (réutilise numpy/Pillow système) -------------
say "Backend Python (venv --system-site-packages)"
cd "$REPO_DIR/server"
[ -d venv ] || python3 -m venv venv --system-site-packages
venv/bin/pip install --upgrade pip
venv/bin/pip install -r requirements.txt

# --- 5. Frontend : build de la PWA -----------------------------------------
say "Build de la PWA (npm ci + build)"
cd "$REPO_DIR/webapp"
npm ci
npm run build

# --- 6. Service systemd -----------------------------------------------------
say "Service systemd ($SERVICE)"
sudo tee "/etc/systemd/system/$SERVICE.service" >/dev/null <<UNIT
[Unit]
Description=ArgOS — console d'astrophoto
After=network-online.target
Wants=network-online.target

[Service]
User=$USER_NAME
WorkingDirectory=$REPO_DIR/server
Environment=AIRBERRY_BACKEND=indi
ExecStart=$REPO_DIR/server/venv/bin/uvicorn airberry.main:app --host 0.0.0.0 --port $PORT
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now "$SERVICE"

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
say "ArgOS installé"
echo "   → http://${IP:-<ip-du-pi>}:$PORT"
echo "   Logs   : journalctl -u $SERVICE -f"
echo "   Statut : systemctl status $SERVICE"
echo ""
echo "   Pense à démarrer un profil de drivers dans INDI Web Manager (port 8624)"
echo "   avec ta caméra / monture / roue à filtres."

# ArgOS

**Un équivalent libre de la ZWO ASIAIR.** Un Raspberry Pi pilote tout le matériel
d'astrophotographie (caméra, monture, roue à filtres, focuser…) et se contrôle
depuis un **smartphone** via une PWA — pilotage + live view, sans câble, sans app store.

> ArgOS — « l'œil d'Argos », le géant aux cent yeux : un système d'astrophoto qui voit tout.

Le principe : **on ne réécrit aucun algorithme d'astronomie.** Plate solve, mise en
station, autofocus, séquençage existent déjà dans les drivers/agents INDI. ArgOS est de
l'**intégration + du frontend** : on déclenche, on lit l'état, on affiche.

---

## Fonctionnalités

- **Caméra** — connexion, pose unique, séquences ; lecture FITS + autostretch, galerie, histogramme (ZWO ASI, Canon DSLR, simulateur).
- **Monture** — pilotage manuel (D-pad), suivi, park, vitesses ; **GoTo** depuis la carte du ciel.
- **Roue à filtres** — connexion + changement de filtre (ZWO EFW).
- **Ciel** — planétarium **Stellarium** intégré (moteur WASM), immersif, **hors-ligne** (données pré-cachées sur le Pi), position/heure réglables, cadre de champ caméra.
- **Séquenceur multi-cible** — cibles multiples, lots par filtre (L-RGB / SHO), GoTo par cible, estimation de fin + lever du soleil.
- **HUD instrument** — mode nuit rouge (vision nocturne), fenêtres flottantes, plein écran, télémétrie (température/alimentation du Pi).

## Architecture (4 couches)

```
L4  Interface mobile (PWA React)      ← ce dépôt (webapp/)
L3  API REST + WebSocket (FastAPI)    ← ce dépôt (server/)
──────────────────────────────────────────────────────────
L2  Agents Ekos / INDIGO              ← réutilisé
L1  Drivers INDI / INDIGO             ← réutilisé (matériel)
```

On pilote **au-dessus** des drivers INDI, jamais l'inverse. Backend enfichable
(`AIRBERRY_BACKEND=indi|indigo`).

## Matériel cible

| Élément | Exemple | Driver |
|---|---|---|
| Cerveau | Raspberry Pi 4 (OS Lite 64 bits) | — |
| Caméra | ZWO ASI (585MC…), Canon DSLR | `indi-asi`, `indi-gphoto` |
| Monture | Skywatcher HEQ5 (EQDIR) | `indi-eqmod` |
| Roue à filtres | ZWO EFW | `indi-asi` |
| Focuser | ZWO EAF *(à venir)* | `indi-asi-focuser` |
| Plate solver | ASTAP (local) | — |

## Stack

- **Backend** : Python / FastAPI + WebSocket, client INDI maison (asyncio, protocole XML/TCP).
- **Frontend** : React 19 + Vite, PWA (offline, mode nuit, wake lock).
- **Carte du ciel** : Stellarium Web Engine (WASM) servi et mis en cache par le Pi.

## Démarrer

**Backend (sur le Pi, avec INDI installé)**
```bash
cd server
python3 -m venv venv --system-site-packages && . venv/bin/activate
pip install -r requirements.txt
uvicorn airberry.main:app --host 0.0.0.0 --port 8080
```

**Frontend (dev)**
```bash
cd webapp
npm install
npm run dev        # proxie vers le Pi (voir vite.config.js)
```

**Déploiement sur le Pi**
```bash
AIRBERRY_PI=astro@raspberrypi.local bash deploy.sh
```

L'app est alors servie par le Pi sur `http://<pi>:8080` (ou via son point d'accès WiFi
sur le terrain). Voir [`CLAUDE.md`](CLAUDE.md) pour les décisions d'architecture et la roadmap.

## État

En développement actif. Validé end-to-end : caméra (capture réelle ASI + Canon),
monture (GoTo/pilotage), roue à filtres, carte du ciel offline, séquenceur multi-cible.
À venir : plate solve + centrage automatique, autofocus (EAF), guidage (PHD2), dithering.

## Licence

[MIT](LICENSE).

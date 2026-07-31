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

## Installation (Raspberry Pi)

Sur un **Raspberry Pi OS Lite 64 bits** :

```bash
git clone https://github.com/VictorAlteirac/ArgOS.git
cd ArgOS
bash install.sh
```

Le script installe les dépendances (INDI + INDI Web Manager, Node, Python), build la PWA
et crée un service systemd. L'app est ensuite servie sur **`http://<pi>:8080`** (et
démarre au boot). Logs : `journalctl -u airberry -f`.

Ensuite, dans **INDI Web Manager** (`http://<pi>:8624`), démarre un profil de drivers
avec ton matériel (caméra / monture / roue à filtres), puis connecte-le depuis ArgOS.

> INDI n'est pas dans tous les dépôts apt selon l'OS. Si son installation échoue, suis le
> [guide officiel INDI](https://indilib.org/get-indi.html) puis relance `bash install.sh`.

## Développement

**Frontend en hot-reload** (proxie les requêtes API vers le Pi, voir `webapp/vite.config.js`) :
```bash
cd webapp && npm install && npm run dev
```

**Déployer une mise à jour vers le Pi** (build + push + restart du service) :
```bash
AIRBERRY_PI=astro@raspberrypi.local bash deploy.sh
```

Voir [`CLAUDE.md`](CLAUDE.md) pour les décisions d'architecture et la roadmap.

## État

En développement actif. Validé end-to-end : caméra (capture réelle ASI + Canon),
monture (GoTo/pilotage), roue à filtres, carte du ciel offline, séquenceur multi-cible.
À venir : plate solve + centrage automatique, autofocus (EAF), guidage (PHD2), dithering.

## Licence

[MIT](LICENSE).

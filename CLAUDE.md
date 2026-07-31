# CLAUDE.md — Remplacement ASIAIR open source

> Contexte projet pour Claude Code. À lire en entier avant toute action sur le repo.
> Langue de travail : **français**. Termes techniques en anglais, comme d'habitude.

---

## 1. Objectif

Construire un équivalent libre de la ZWO ASIAIR : un Raspberry Pi qui pilote tout le
matériel d'astrophoto, contrôlé depuis un **smartphone** via une app (pilotage + live view).

**Principe directeur — à ne jamais perdre de vue :**
On **n'écrit aucun algorithme d'astronomie**. Plate solve, mise en station, autofocus,
séquençage : tout existe déjà dans les agents Ekos/INDIGO. Le projet est de
**l'intégration + du frontend**. On déclenche les agents, on lit leur état, on affiche.

> Si une tâche commence à ressembler à « réimplémenter le plate solving / la V-curve /
> la correction de pôle », c'est un signal d'alarme : la fonctionnalité existe déjà en
> amont, il faut l'appeler, pas la recoder.

---

## 2. Architecture — 4 couches

L'ASIAIR n'expose jamais l'UI d'Ekos : ZWO a écrit son propre backend par-dessus INDI.
Même principe ici. **Les couches 1 et 2 sont réutilisées telles quelles. On ne construit
que L3 et L4.**

```
L4  Interface mobile (PWA)        ← À CONSTRUIRE
L3  API REST + WebSocket          ← À CONSTRUIRE
─────────────────────────────────────────────
L2  Agents Ekos / INDIGO          ← réutilisé (Align, Focus, Guide, Capture, Scheduler)
L1  Drivers INDI/INDIGO           ← réutilisé (matériel)
```

**Décision d'archi clé : on pilote AU-DESSUS des agents, jamais INDI en direct.**
Raison : les deux fonctions les plus dures (polar align, autofocus) sont précisément
celles que l'agent offre gratuitement. Piloter INDI à la main reviendrait à les recoder.

INDIGO est préféré à INDI brut pour son **architecture agent** : la logique tourne côté
serveur et **survit à la déconnexion du client** (le smartphone se met en veille → la
session de capture continue). Comportement « fire and forget » indispensable pour un
pilotage mobile.

---

## 3. Mapping fonctionnel — 6 besoins → agent → ce qu'on code

| Besoin | Agent qui le fait déjà | Ce qu'on code |
|---|---|---|
| Plate solve | Align (ASTAP intégré) | appel API + lecture résultat |
| Polar align | Polar Alignment Assistant (méthode 3 points, sans viseur polaire) | déclenchement + affichage des vecteurs de correction |
| Autofocus | Focus (courbe HFR / V-curve) | déclenchement + affichage — **nécessite un moteur de focus** |
| Autorun | Scheduler (slew→solve→focus→guide→capture, meridian flip auto) | saisie cible + lecture d'état |
| Gestion de séquence | Capture (fichiers `.esq`, lots multi-filtres, dithering) | éditeur de séquence dans l'UI |
| EFW (roue à filtres) | driver `indi-asi`, intégré à Capture | rien au niveau pilotage |

**Plate solver : ASTAP** (local, <1 s sur Pi 4), pas astrometry.net (index trop lourds).

---

## 4. Matériel cible

| Élément | Modèle | Driver |
|---|---|---|
| Monture | Skywatcher HEQ5 Pro | `indi-eqmod` |
| Caméra | ZWO ASI 533MM Pro (mono) | `indi-asi` |
| Roue à filtres | ZWO EFW | `indi-asi` |
| Appareil photo | Canon DSLR | `indi-gphoto` |
| Cerveau | Raspberry Pi 4 Model B, 4 Go RAM | — |
| Moteur de focus | **à acquérir** — ZWO EAF (~150 €) ou DIY Moonlite-compatible | `indi-asi-focuser` |

> Le moteur de focus est le **seul trou matériel** de la liste. Sans lui, pas
> d'autofocus, quelle que soit la stack. Tout le reste est déjà possédé.

Caméra **monochrome** : pas de debayer côté live view (contrairement à une couleur).
Flux narrowband **SHO** → le séquençage multi-filtres automatique est central.

---

## 5. Stack logicielle

- **OS** : Raspberry Pi OS Lite **64 bits** (headless, sans bureau). 64 bits requis pour
  ASTAP et les perfs.
- **Couche matériel** : `indi-full` + drivers ci-dessus, OU INDIGO (préféré, cf. §2).
- **Gestion drivers headless** : INDI Web Manager (port 8624, UI web pour démarrer/arrêter
  les profils sans bureau).
- **Plate solve** : ASTAP + index catalogue local.
- **L3 (à construire)** : service Python exposant REST (commandes) + WebSocket (état temps
  réel). Client INDI/INDIGO côté hardware (`pyindi-client` ou équivalent INDIGO).
- **L4 (à construire)** : PWA (React) servie par le Pi. Accès navigateur smartphone, pas
  d'app store.

### Live view — le morceau dur (≈80 % de l'effort réel)

Pipeline à implémenter en L3/L4 :

```
Caméra → BLOB FITS (INDI) → autostretch STF → encode JPEG → WebSocket → <canvas> du tel
```

Trois modes distincts, contraintes opposées :
- **Framing** : pose courte, stretch agressif, latence faible.
- **Focus** : crop autour d'une étoile + courbe HFR/FWHM live.
- **Live preview** : image stretchée à l'arrivée de chaque sub.

C'est ici que se joue la qualité du projet, pas dans l'astro. Le plate solve, c'est une
après-midi ; le live view + l'UX mobile, c'est l'essentiel du travail.

### Frontière L3/L4 (décision du 05/07/2026)

**Le téléphone rend, le Pi acquiert.** Tout le rendu et les calculs d'affichage
(carte du ciel, zoom, courbes) tournent dans le navigateur du téléphone ; le Pi
sert les assets statiques une fois (coût ≈ 0) et ne garde que : matériel,
acquisition, traitement d'images (les FITS de 30 Mo ne transitent JAMAIS vers le
téléphone — seulement des JPEG), stockage, agents. Toute proposition « décharger
le Pi de l'UI » est déjà satisfaite par ce modèle + le precache PWA (ci-dessous).

**PWA niveau 2 (backlog, sprint après le portage INDIGO)** :
- Service worker avec precache complet (vite-plugin-pwa/Workbox) : UI + catalogues
  carte stockés sur le téléphone à l'installation, démarrage instantané.
- **Mode nuit rouge** (préservation de la vision nocturne — standard astro).
- Refonte onglets : Pilotage / Ciel / Galerie / Système ; wake lock pendant les
  séquences ; gros contrôles « gantables ».
- Natif App Store : toujours écarté (décision verrouillée).

### Mode terrain (réseau)

Par défaut le Pi n'émet pas de WiFi (mode client uniquement). Pour le terrain, le
configurer en **point d'accès** (NetworkManager hotspot, ou `hostapd`+`dnsmasq`).
Cible : **mode hybride** — se connecte au WiFi maison quand il le voit (atelier, avec
internet), bascule en AP automatiquement sinon (terrain). Le smartphone se connecte
directement au réseau du Pi. C'est ce modèle que la PWA utilisera, pas le câble USB.

---

## 6. Conventions de code

- **Python-first.** C++ uniquement si une contrainte de perf l'impose (ex. traitement
  d'image temps réel si Python ne tient pas la cadence) — et seulement après mesure.
- Réponses et code **directs et structurés**. Pas de hedging, pas de disclaimers inutiles.
- Privilégier les outils existants à toute réimplémentation (cf. principe directeur §1).
- Documenter les décisions d'archi non triviales dans ce fichier au fur et à mesure.

---

## 7. État actuel (2026-07-02)

- Pi validé (alim OK ; prévoir dissipateur+ventilo, throttle thermique à 83 °C),
  accessible en SSH par clé : `astro@raspberrypi.local`, sudo NOPASSWD configuré.
- INDI 1.9.9 + drivers + INDI Web Manager (port 8624, service systemd) installés.
- **AirBerry v0.1 déployé et fonctionnel** : `http://raspberrypi.local:8080`
  - L3 : FastAPI + WebSocket (`server/`), service systemd `airberry`.
  - L4 : PWA React (`webapp/`), servie par le Pi (connexion caméra, séquence
    exposition/nombre/intervalle, progression temps réel, galerie + viewer).
  - Validé end-to-end sur **CCD Simulator** (FITS → preview stretchée → galerie).
- **Canon 1200D validé (2026-07-05)** : capture réelle via `GPhoto CCD` (bulb piloté
  par le driver, molette sur M), séquences multi-poses OK, CR2 20 Mo + preview
  extraite du JPEG embarqué dans la galerie. ISO pilotable depuis l'app.
- **À faire ensuite** : première séquence « vraie » sur cible éclairée/ciel, puis
  monture HEQ5 + EFW + ASI 533MM (roadmap §8.1). Bouton ⏻ dans l'app pour l'arrêt
  propre (obligatoire avant de débrancher).

---

## 8. Roadmap (révisée le 2026-07-05)

**Cap fonctionnel : parité ASIAIR + séquenceur de qualité NINA.** Pas « tout NINA »
(irréaliste et inutile) : les 6 fonctions du §3, bien faites, couvrent une nuit complète.

1. ✅ **v0.1 — baseline Canon** : L3 (FastAPI+WS) + L4 (PWA) + séquences + galerie,
   validée en réel le 05/07/2026 (voir §7).
2. **Migration INDIGO** *(en cours — validé le 05/07/2026)* — INDIGO installé sur le
   Pi (apt), **Canon validé via l'agent Imager** (`indigo_ccd_ptp` natif, batch OK)
   sur le port 7625 en parallèle d'indiserver. Leçon clé : **c'est l'agent qui
   connecte les devices** (sélection via `FILTER_CCD_LIST`, jamais de CONNECT
   manuel).
   → **Backend enfichable écrit et validé (05/07)** : `server/airberry/backends/`
   (`base.py` interface, `indi.py` = prod encapsulée, `indigo.py` = agents). Choix
   par env `AIRBERRY_BACKEND=indi|indigo` (défaut `indi`). Le backend INDIGO est
   **validé end-to-end sur simulateur** (connexion via `FILTER_CCD_LIST`, séquence
   via `AGENT_IMAGER_BATCH`, images sur disque via `CCD_UPLOAD_MODE=BOTH` +
   `CCD_LOCAL_MODE.DIR`, ingestion par surveillance de dossier, abort via
   `AGENT_ABORT_PROCESS`). Service dev `airberry-indigo` (7625, simulateur) permanent.
   → **Récupération image = mode FICHIER en `BOTH`** (pas `LOCAL` seul : l'agent
   rebascule en CLIENT et n'écrit rien). Le CCD écrit les FITS sur le disque du Pi,
   AirBerry les lit localement — pas de streaming BLOB de 30 Mo, fire-and-forget natif.
   → **Options DSLR faites (05/07)** : ISO/format/mode exposés (`DSLR_ISO`,
   `CCD_IMAGE_FORMAT`, `DSLR_PROGRAM`), validés sur le simulateur DSLR. Piège corrigé :
   l'upload a un DOUBLE nommage selon le device (CCD moderne = `CCD_UPLOAD_MODE`/
   `CCD_LOCAL_MODE` ; DSLR & Canon ptp = `UPLOAD_MODE`/`UPLOAD_SETTINGS`) → géré par
   `_upload_scheme()`. Détails en mémoire.
   → **Reste à faire** : test sur le **Canon réel** via `indigo_ccd_ptp` (bloqué par
   la batterie → adaptateur ACK-E10), puis basculer le défaut sur `indigo` et retirer
   indiserver. **INDI reste la prod tant que ce n'est pas fait.**
2bis. **PWA niveau 2** (après le portage INDIGO — cf. §5 « Frontière L3/L4 ») :
   precache complet, mode nuit rouge, refonte onglets, wake lock.
3. **Monture HEQ5** (câble EQDIR possédé) — panneau monture (goto, suivi, park),
   plate solve ASTAP + sync. **Skymap v1 livrée le 05/07** (d3-celestial offline,
   onglet « Ciel ») — ce chantier y ajoute la position monture en live et le
   tap sur cible → goto.
4. **ASI 533MM + EFW** — live view (stretch temps réel, base déjà posée dans
   `images.py`), filtres dans les séquences.
5. **EAF** (~150 € — **seul achat restant**) — autofocus via l'agent, jamais à la main.
6. **Guidage** — PHD2 sur le Pi (API JSON-RPC, NINA fait pareil) + dithering.
7. **Séquenceur avancé** type NINA — cibles multiples, plans par filtre, flip
   méridien, reprise sur erreur. C'est notre valeur ajoutée principale.

Références UX à disséquer en route : AstroPhoto Plus, web UI Astroberry, app ASIAIR.

---

## 9. Pièges connus (à ne pas réintroduire)

- **Alim Pi 4** : exige du 5V/3A propre. Sous-alimentation = corruption de carte SD +
  bugs fantômes impossibles à debugger. Sur le terrain, l'alim 12V→5V (depuis LiFePO4)
  doit être carrée. Envisager un **SSD USB** plutôt qu'une microSD (plus robuste).
- **Meridian flip** : géré par le Scheduler, mais c'est le point qui casse une nuit s'il
  est mal configuré. À tester explicitement.
- **Ne pas piloter INDI en direct** (cf. §2). Toute tentation de descendre sous la couche
  agent doit être justifiée par une limite réelle de l'agent, documentée ici.
- **Réseau `.local`** sous Windows : nécessite Bonjour pour résoudre les noms mDNS.
- **`enableBLOB` est par connexion client** : à renvoyer à chaque (re)connexion à
  indiserver, même si le driver est déjà `CONNECT=On` (l'état driver survit à un
  restart d'AirBerry — c'est voulu, mais sans re-enableBLOB aucun BLOB n'arrive).
- **`CCD_EXPOSURE` n'existe qu'après connexion au driver.** Pour détecter les caméras
  dès le démarrage, utiliser `DRIVER_INFO.DRIVER_INTERFACE` (bit 2 = CCD).
- **gvfs confisque le DSLR** : `gvfsd-gphoto2` monte le boîtier automatiquement →
  « Could not claim the USB device » côté driver INDI. Réglé sur le Pi :
  `systemctl --user mask gvfs-gphoto2-volume-monitor.service`. Y penser après un
  reflash.
- **Le driver gphoto refuse d'exposer tant que `CCD_INFO` est vide** (message
  « Please update the CCD Information » puis Alert silencieux). Renseigné pour le
  1200D (5184×3456, 4,3 µm) et sauvegardé via `CONFIG_PROCESS.CONFIG_SAVE`. À refaire
  pour tout nouveau boîtier.
- **Après un restart d'indiserver, la caméra doit être reconnectée dans l'app**
  (le backend re-émet `enableBLOB` automatiquement à la reconnexion depuis v0.1.1).
- **Sous-tension transitoire au boot observée le 05/07** avec le Canon sur l'USB
  (`Undervoltage detected!` dans dmesg, revenu à la normale ensuite). À surveiller
  (`vcgencmd get_throttled`) — c'est le piège alim connu, le hub USB alimenté sera
  peut-être nécessaire avec monture + caméra + EFW.

---

## 10. Décisions d'implémentation (v0.1)

- **Client INDI** : mini-client asyncio maison (`server/airberry/indi_client.py`,
  protocole XML sur TCP 7624). `pyindi-client` écarté : compilation SWIG contre
  libindi fragile sur le Pi. C'est de l'intégration protocolaire, pas de l'astro.
- **Capture simple = driver direct, exception assumée au §2** : avec INDI seul, il
  n'existe pas d'agent de capture headless (Ekos exige KStars entier). Une séquence
  fixe (N poses) est triviale côté L3. Les fonctions dures (align/focus/guide/
  scheduler) restent du ressort des agents — à réévaluer lors du passage à INDIGO.
- **indiserver démarré via l'API du Web Manager** (port 8624) : au boot, L3 crée/
  démarre le profil `AirBerry` (CCD Simulator + GPhoto CCD) s'il n'est pas actif.
- **Lecteur FITS minimal + autostretch asinh** dans `images.py` (numpy/Pillow système,
  pas d'astropy) : base du futur pipeline live view. Preview CR2 = extraction du plus
  gros JPEG embarqué.
- **Venv `--system-site-packages`** sur le Pi (réutilise numpy/Pillow d'apt) ;
  service systemd `airberry`, port 8080. Déploiement : `bash deploy.sh` depuis le PC.
- **API v0.1** : REST `/api/status|camera/*|sequence/*|images*` + WS `/api/ws`
  (événements `status`, `sequence`, `image`, `exposure`, `indi`).

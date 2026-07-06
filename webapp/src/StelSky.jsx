import { useEffect, useRef, useState } from "react";

/** Planétarium Stellarium Web Engine (WASM) : ciel local immersif selon la
 *  position/heure (horizon, paysage, atmosphère) + relevés d'images (DSS).
 *  Moteur vendorisé (public/stellarium/, buildé via emscripten 1.39.17) ;
 *  données via le proxy /skydata du Pi (même origine + cache offline). */

const LOC_KEY = "airberry-geopos";
const OPTS_KEY = "airberry-stel-opts";

const DEFAULT_OPTS = {
  constellations: true,
  cst_labels: false,
  grid_eq: false,
  grid_az: false,
  milkyway: true,
  dss: true,
  atmosphere: true,
  ground: true,
  bortle: 5,
};

const TOGGLES = [
  ["constellations", "Constellations"],
  ["cst_labels", "Noms constellations"],
  ["grid_eq", "Grille équatoriale (AD/Déc)"],
  ["grid_az", "Grille azimutale (Az/Alt)"],
  ["milkyway", "Voie lactée"],
  ["dss", "Images ciel profond (DSS)"],
  ["atmosphere", "Atmosphère"],
  ["ground", "Sol / paysage"],
];

function loadJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    if (v && typeof v === "object") return { ...fallback, ...v };
  } catch {
    /* rien de stocké */
  }
  return fallback;
}
function loadLoc() {
  try {
    const s = JSON.parse(localStorage.getItem(LOC_KEY));
    if (Array.isArray(s) && s.length === 2) return s;
  } catch {
    /* rien */
  }
  return [46.5, 2.5]; // centre France
}

function applyOpts(core, o) {
  try {
    if (core.constellations) {
      core.constellations.lines_visible = o.constellations;
      core.constellations.labels_visible = o.cst_labels;
    }
    if (core.lines) {
      if (core.lines.equatorial) core.lines.equatorial.visible = o.grid_eq;
      if (core.lines.azimuthal) core.lines.azimuthal.visible = o.grid_az;
    }
    if (core.milkyway) core.milkyway.visible = o.milkyway;
    if (core.dss) core.dss.visible = o.dss;
    if (core.atmosphere) core.atmosphere.visible = o.atmosphere;
    if (core.landscapes) core.landscapes.visible = o.ground;
    core.bortle_index = o.bortle;
  } catch (e) {
    console.error("applyOpts:", e);
  }
}
function applyLoc(core, lat, lon) {
  try {
    core.observer.latitude = (lat * Math.PI) / 180;
    core.observer.longitude = (lon * Math.PI) / 180;
  } catch (e) {
    console.error("applyLoc:", e);
  }
}

function loadEngine() {
  return new Promise((resolve, reject) => {
    if (window.StelWebEngine) return resolve();
    let s = document.getElementById("swe-script");
    if (s) {
      s.addEventListener("load", () => resolve());
      s.addEventListener("error", reject);
      return;
    }
    s = document.createElement("script");
    s.id = "swe-script";
    s.src = "/stellarium/stellarium-web-engine.js";
    s.onload = () => resolve();
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

export default function StelSky({ visible }) {
  const canvasRef = useRef(null);
  const stelRef = useRef(null);
  const started = useRef(false);
  const [ready, setReady] = useState(false);
  const [panel, setPanel] = useState(false);
  const [loc, setLoc] = useState(loadLoc);
  const [opts, setOpts] = useState(() => loadJson(OPTS_KEY, DEFAULT_OPTS));

  useEffect(() => {
    if (!visible || started.current) return;
    started.current = true;
    let cancelled = false;

    loadEngine()
      .then(() => {
        if (cancelled || !window.StelWebEngine) return;
        const canvas = canvasRef.current;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = canvas.clientWidth * dpr;
        canvas.height = canvas.clientHeight * dpr;

        window.StelWebEngine({
          wasmFile: "/stellarium/stellarium-web-engine.wasm",
          canvas,
          translateFn: (domain, str) => str,
          onReady: (stel) => {
            window.__stel = stel;
            stelRef.current = stel;
            try {
              const core = stel.core;
              const b = "/skydata/";
              const PBASE = b + "swe-data-packs/base/2020-09-01/base_2020-09-01_1aa210df/";
              const PMIN = b + "swe-data-packs/minimal/2020-09-01/minimal_2020-09-01_186e7ee2/";
              const PEXT = b + "swe-data-packs/extended/2020-03-11/extended_2020-03-11_26aa5ab8/";
              core.stars.addDataSource({ url: PMIN + "stars", key: "minimal" });
              core.stars.addDataSource({ url: PBASE + "stars", key: "base" });
              core.stars.addDataSource({ url: PEXT + "stars", key: "extended" });
              core.stars.addDataSource({ url: b + "surveys/gaia/v1", key: "gaia" });
              core.skycultures.addDataSource({ url: b + "skycultures/v3/western", key: "western" });
              core.dsos.addDataSource({ url: PBASE + "dso" });
              core.dsos.addDataSource({ url: PEXT + "dso" });
              core.landscapes.addDataSource({ url: b + "landscapes/v1/guereins", key: "guereins" });
              core.milkyway.addDataSource({ url: b + "surveys/milkyway/v1" });
              core.dss.addDataSource({ url: b + "surveys/dss/v1" });
              core.minor_planets.addDataSource({ url: b + "mpc/v1/mpcorb.dat", key: "mpc_asteroids" });
              core.comets.addDataSource({ url: b + "mpc/v1/CometEls.txt?v=2019-12-17", key: "mpc_comets" });
              core.satellites.addDataSource({ url: b + "skysources/v1/tle_satellite.jsonl.gz?v=2019-09-16", key: "jsonl/sat" });
              ["sun", "mercury", "venus", "moon", "mars", "jupiter", "saturn", "uranus", "neptune"].forEach(
                (pl) => core.planets.addDataSource({ url: b + "surveys/sso/" + pl + "/v1", key: pl })
              );
              core.planets.addDataSource({ url: b + "surveys/sso/moon/v1", key: "default" });

              applyLoc(core, loc[0], loc[1]);
              applyOpts(core, opts);

              // Démarre sur la nuit (ce soir ~23h locale).
              const night = new Date();
              night.setHours(23, 0, 0, 0);
              core.observer.utc = night.getTime() / 86400000 + 40587;

              setTimeout(() => {
                try {
                  core.fov = (80 * Math.PI) / 180;
                  stel.lookAt([0, -0.3, 0.8], 1.0);
                } catch (e) {
                  /* pas prêt */
                }
              }, 700);
              setReady(true);
            } catch (e) {
              console.error("StelSky onReady:", e);
            }
          },
        });
      })
      .catch((e) => console.error("chargement moteur Stellarium:", e));

    return () => {
      cancelled = true;
    };
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!visible) return;
    const resize = () => {
      const c = canvasRef.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1;
      c.width = c.clientWidth * dpr;
      c.height = c.clientHeight * dpr;
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [visible]);

  // Applique les réglages en direct.
  useEffect(() => {
    if (ready && stelRef.current) applyOpts(stelRef.current.core, opts);
    localStorage.setItem(OPTS_KEY, JSON.stringify(opts));
  }, [ready, opts]);

  useEffect(() => {
    if (ready && stelRef.current) applyLoc(stelRef.current.core, loc[0], loc[1]);
    localStorage.setItem(LOC_KEY, JSON.stringify(loc));
  }, [ready, loc]);

  return (
    <>
      <canvas ref={canvasRef} className="atlas stel-canvas" />
      {ready && (
        <button
          className="icon-btn stel-gear"
          title="Réglages du ciel"
          onClick={() => setPanel((v) => !v)}
        >
          ⚙
        </button>
      )}
      {ready && panel && (
        <div className="stel-settings card">
          <div className="flyout-head">
            <h2>Ciel</h2>
            <button className="flyout-close" onClick={() => setPanel(false)}>✕</button>
          </div>

          <div className="fields" style={{ gridTemplateColumns: "1fr 1fr", marginBottom: 14 }}>
            <label className="field">
              Latitude
              <input
                type="number"
                step="0.1"
                value={loc[0]}
                onChange={(e) => setLoc([Number(e.target.value), loc[1]])}
              />
            </label>
            <label className="field">
              Longitude
              <input
                type="number"
                step="0.1"
                value={loc[1]}
                onChange={(e) => setLoc([loc[0], Number(e.target.value)])}
              />
            </label>
          </div>

          <div className="stel-toggles">
            {TOGGLES.map(([k, label]) => (
              <label key={k} className="stel-toggle">
                <input
                  type="checkbox"
                  checked={!!opts[k]}
                  onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <label className="field" style={{ marginTop: 12 }}>
            Pollution lumineuse — Bortle {opts.bortle}
            <input
              type="range"
              min="1"
              max="9"
              step="1"
              value={opts.bortle}
              onChange={(e) => setOpts({ ...opts, bortle: Number(e.target.value) })}
            />
          </label>
          <p className="muted" style={{ fontSize: "0.72rem", marginTop: 4 }}>
            1 = ciel noir · 9 = centre-ville
          </p>
        </div>
      )}
    </>
  );
}

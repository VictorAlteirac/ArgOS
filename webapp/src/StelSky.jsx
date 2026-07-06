import { useEffect, useRef } from "react";

/** Planétarium Stellarium Web Engine (WASM) : ciel local immersif selon la
 *  position/heure (horizon, paysage, atmosphère) + relevés d'images.
 *  Moteur vendorisé (public/stellarium/, buildé via emscripten 1.39.17) ;
 *  données via le proxy /skydata du Pi (même origine + cache offline). */

const LOC_KEY = "airberry-geopos";

function loadLoc() {
  try {
    const s = JSON.parse(localStorage.getItem(LOC_KEY));
    if (Array.isArray(s) && s.length === 2) return s;
  } catch {
    /* pas de position mémorisée */
  }
  return [46.5, 2.5]; // centre France par défaut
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
  const started = useRef(false);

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
            try {
              const core = stel.core;
              // Vrais chemins du CDN (extraits du bundle stellarium-web.org),
              // servis en local via le proxy /skydata du Pi.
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
              core.dss.addDataSource({ url: b + "surveys/dss/v1" }); // images ciel profond
              core.minor_planets.addDataSource({ url: b + "mpc/v1/mpcorb.dat", key: "mpc_asteroids" });
              core.comets.addDataSource({ url: b + "mpc/v1/CometEls.txt?v=2019-12-17", key: "mpc_comets" });
              core.satellites.addDataSource({ url: b + "skysources/v1/tle_satellite.jsonl.gz?v=2019-09-16", key: "jsonl/sat" });
              ["sun", "mercury", "venus", "moon", "mars", "jupiter", "saturn", "uranus", "neptune"].forEach(
                (pl) => core.planets.addDataSource({ url: b + "surveys/sso/" + pl + "/v1", key: pl })
              );
              core.planets.addDataSource({ url: b + "surveys/sso/moon/v1", key: "default" });

              const [lat, lon] = loadLoc();
              core.observer.latitude = (lat * Math.PI) / 180;
              core.observer.longitude = (lon * Math.PI) / 180;
              core.observer.elevation = 100;

              // Démarre sur la nuit (ce soir ~23h locale) pour voir le ciel profond.
              // utc = temps de simulation en MJD (jours). MJD = epoch_unix_jours + 40587.
              const night = new Date();
              night.setHours(23, 0, 0, 0);
              core.observer.utc = night.getTime() / 86400000 + 40587;

              // Vue par défaut : large et orientée vers le ciel (pas l'horizon).
              setTimeout(() => {
                try {
                  core.fov = (80 * Math.PI) / 180;
                  stel.lookAt([0, -0.3, 0.8], 1.0);
                } catch (e) {
                  /* moteur pas encore prêt pour la vue */
                }
              }, 700);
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
  }, [visible]);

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

  return <canvas ref={canvasRef} className="atlas stel-canvas" />;
}

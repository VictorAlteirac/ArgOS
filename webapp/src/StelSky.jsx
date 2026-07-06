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
              const b = "/skydata/";
              core.stars.addDataSource({ url: b + "stars" });
              core.skycultures.addDataSource({ url: b + "skycultures/western", key: "western" });
              core.dsos.addDataSource({ url: b + "dso" });
              core.landscapes.addDataSource({ url: b + "landscapes/guereins", key: "guereins" });
              core.milkyway.addDataSource({ url: b + "surveys/milkyway" });
              core.minor_planets.addDataSource({ url: b + "mpcorb.dat", key: "mpc_asteroids" });
              core.planets.addDataSource({ url: b + "surveys/sso/moon", key: "moon" });
              core.planets.addDataSource({ url: b + "surveys/sso/sun", key: "sun" });
              core.planets.addDataSource({ url: b + "surveys/sso/moon", key: "default" });
              core.comets.addDataSource({ url: b + "CometEls.txt", key: "mpc_comets" });
              core.satellites.addDataSource({ url: b + "tle_satellite.jsonl.gz", key: "jsonl/sat" });

              const [lat, lon] = loadLoc();
              core.observer.latitude = (lat * Math.PI) / 180;
              core.observer.longitude = (lon * Math.PI) / 180;
              core.observer.elevation = 100;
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

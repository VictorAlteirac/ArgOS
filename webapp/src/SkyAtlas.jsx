import { useEffect, useRef } from "react";

/** Atlas photographique du ciel (Aladin Lite v3, relevés DSS réels).
 *  Chargé à la demande. Les tuiles viennent des serveurs CDS (internet) pour
 *  l'instant ; le pack hors-ligne sur le Pi remplacera la source ensuite. */
export default function SkyAtlas({ visible }) {
  const ready = useRef(false);

  useEffect(() => {
    if (!visible || ready.current) return;
    ready.current = true;
    let cancelled = false;

    import("aladin-lite").then((mod) => {
      const A = mod.default;
      A.init.then(() => {
        if (cancelled) return;
        const aladin = A.aladin("#aladin-atlas", {
          // Miroir CDS avec CORS (évite le miroir irsa qui bloque). En offline,
          // ce sera remplacé par l'URL locale du pack HiPS sur le Pi.
          survey: "https://alasky.cds.unistra.fr/DSS/DSSColor",
          fov: 2,
          target: "M 31",
          cooFrame: "equatorial",
          showReticle: true,
          reticleColor: "rgb(255,90,69)",
          showZoomControl: true,
          showFullscreenControl: false,
          showLayersControl: false, // retire le bouton "stack" en haut à gauche
          showGotoControl: true,
          showProjectionControl: false,
          showSimbadPointerControl: false,
          showContextMenu: true,
          showCooGrid: true, // quadrillage RA/Dec
          showFrame: false, // masque le sélecteur ICRS, barre plus épurée
        });
        // Quadrillage discret (le magenta plein d'origine est trop agressif).
        try {
          aladin.setCooGrid({
            color: { r: 0.6, g: 0.69, b: 0.85 },
            opacity: 0.3,
            thickness: 1,
            labelSize: 11,
            showLabels: true,
          });
        } catch {
          /* API grille absente */
        }

        // Grosse ligne = équateur céleste (Dec = 0° sur tout le tour du ciel).
        try {
          const eq = A.graphicOverlay({
            color: "rgb(255,140,64)",
            lineWidth: 3,
            name: "Équateur céleste",
          });
          aladin.addOverlay(eq);
          const pts = [];
          for (let ra = 0; ra <= 360; ra += 2) pts.push([ra, 0]);
          eq.add(A.polyline(pts));
        } catch {
          /* API overlay absente */
        }

        window.__airberryAladin = aladin;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [visible]);

  return <div id="aladin-atlas" className="atlas" />;
}

import { useEffect, useRef, useState } from "react";
import { api, imageUrl } from "./api";
import { useAirberry } from "./useAirberry";
import StelSky from "./StelSky";

/* ---- hooks "app native" ------------------------------------------- */

function useNightMode() {
  const [night, setNight] = useState(
    () => localStorage.getItem("airberry-night") === "1"
  );
  useEffect(() => {
    document.documentElement.dataset.theme = night ? "night" : "";
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", night ? "#000000" : "#06080d");
    localStorage.setItem("airberry-night", night ? "1" : "0");
  }, [night]);
  return [night, setNight];
}

function useWakeLock(active) {
  const ref = useRef(null);
  useEffect(() => {
    async function acquire() {
      try {
        if (active && "wakeLock" in navigator)
          ref.current = await navigator.wakeLock.request("screen");
      } catch {
        /* non supporté */
      }
    }
    async function release() {
      try {
        await ref.current?.release();
      } catch {
        /* ignore */
      }
      ref.current = null;
    }
    if (active) {
      acquire();
      const onVis = () =>
        document.visibilityState === "visible" && active && acquire();
      document.addEventListener("visibilitychange", onVis);
      return () => {
        document.removeEventListener("visibilitychange", onVis);
        release();
      };
    }
    release();
  }, [active]);
}

/** Plein écran via l'API Fullscreen — marche en HTTP (contrairement au mode PWA
    "standalone" qui exige HTTPS sur Android). Nécessite un geste utilisateur. */
function useFullscreen() {
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const on = () =>
      setFs(!!(document.fullscreenElement || document.webkitFullscreenElement));
    document.addEventListener("fullscreenchange", on);
    document.addEventListener("webkitfullscreenchange", on);
    return () => {
      document.removeEventListener("fullscreenchange", on);
      document.removeEventListener("webkitfullscreenchange", on);
    };
  }, []);
  const toggle = async () => {
    try {
      const el = document.documentElement;
      if (!(document.fullscreenElement || document.webkitFullscreenElement)) {
        await (el.requestFullscreen?.() ?? el.webkitRequestFullscreen?.());
      } else {
        await (document.exitFullscreen?.() ?? document.webkitExitFullscreen?.());
      }
    } catch {
      /* non supporté (iOS Safari) */
    }
  };
  return [fs, toggle];
}

function useInstallPrompt() {
  const [evt, setEvt] = useState(null);
  useEffect(() => {
    const h = (e) => {
      e.preventDefault();
      setEvt(e);
    };
    window.addEventListener("beforeinstallprompt", h);
    return () => window.removeEventListener("beforeinstallprompt", h);
  }, []);
  const install = async () => {
    if (!evt) return;
    evt.prompt();
    await evt.userChoice;
    setEvt(null);
  };
  return [evt, install];
}

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/* ---- Fenêtre flottante (déplaçable + redimensionnable, tactile) ---- */

function usePersistentRect(key, initial) {
  const [rect, setRect] = useState(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      if (v && typeof v === "object") return { ...initial, ...v };
    } catch {
      /* rien de stocké */
    }
    return initial;
  });
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(rect));
  }, [key, rect]);
  return [rect, setRect];
}

// Position persistée d'un rail (null = ancrage par défaut).
function usePersistentPoint(key) {
  const [pt, setPt] = useState(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      if (v && typeof v.x === "number") return v;
    } catch {
      /* rien */
    }
    return null;
  });
  useEffect(() => {
    if (pt) localStorage.setItem(key, JSON.stringify(pt));
    else localStorage.removeItem(key);
  }, [key, pt]);
  return [pt, setPt];
}

function clampRect(r) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(220, Math.min(r.w, vw - 12));
  const h = Math.max(150, Math.min(r.h, vh - 12));
  return {
    w,
    h,
    x: Math.min(Math.max(r.x, 4), Math.max(4, vw - 52)),
    y: Math.min(Math.max(r.y, 6), Math.max(6, vh - 46)),
  };
}

function FloatingPanel({ title, onClose, storageKey, initial, resizable = true, children }) {
  const [rect, setRect] = usePersistentRect(storageKey, initial);

  const startDrag = (mode) => (e) => {
    e.preventDefault();
    if (mode === "resize") e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const base = { ...rect };
    const move = (ev) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      setRect(
        clampRect(
          mode === "move"
            ? { ...base, x: base.x + dx, y: base.y + dy }
            : { ...base, w: base.w + dx, h: base.h + dy }
        )
      );
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const r = clampRect(rect);
  return (
    <div className="fwin card" style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
      <div className="fwin-head" onPointerDown={startDrag("move")}>
        <h2>{title}</h2>
        <button
          className="flyout-close"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="fwin-body">{children}</div>
      {resizable && <div className="fwin-resize" onPointerDown={startDrag("resize")} />}
    </div>
  );
}

/* ---- petits éléments ---------------------------------------------- */

function MiniDots({ wsOk, status }) {
  const items = [
    { ok: wsOk, label: "Serveur" },
    { ok: status?.indi, label: "INDI" },
    { ok: status?.camera?.connected, label: "Caméra" },
  ];
  return (
    <span className="dots-mini">
      {items.map((it) => (
        <span
          key={it.label}
          className={`dot ${it.ok ? "ok" : it.label === "Serveur" ? "ko" : ""}`}
          title={it.label}
        />
      ))}
    </span>
  );
}

function CameraPanel({ status, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const cam = status?.camera;
  const devices = status?.devices ?? [];
  const connected = cam?.connected;

  async function run(action) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {devices.length === 0 ? (
        <p className="muted">Aucune caméra détectée.</p>
      ) : (
        <>
          <select
            value={cam?.device ?? ""}
            disabled={connected || busy}
            onChange={(e) => run(() => api.selectCamera(e.target.value))}
            style={{ marginBottom: 10 }}
          >
            {!cam?.device && <option value="">— choisir —</option>}
            {devices.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <button
            className={`btn block ${connected ? "ghost" : "primary"}`}
            disabled={busy}
            onClick={() => run(connected ? api.disconnectCamera : api.connectCamera)}
          >
            {busy ? "…" : connected ? "Déconnecter" : "Connecter"}
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );
}

function OptionSelects({ options, disabled, onChanged }) {
  return options.map((opt) => {
    const current = Object.keys(opt.elements).find((k) => opt.elements[k] === "On");
    return (
      <label key={opt.name} className="field wide">
        {opt.label}
        <select
          value={current ?? ""}
          disabled={disabled}
          onChange={(e) => api.setOption(opt.name, e.target.value).then(onChanged)}
        >
          {Object.keys(opt.elements).map((k) => (
            <option key={k} value={k}>{opt.labels[k] ?? k}</option>
          ))}
        </select>
      </label>
    );
  });
}

function SequencePanel({ form, setForm, options, camReady, running, onChanged, onStartSequence }) {
  const set = (k) => (e) => setForm({ ...form, [k]: Number(e.target.value) });
  return (
    <>
      {!camReady && <p className="muted" style={{ marginBottom: 12 }}>Connecte la caméra.</p>}
      <div className="fields" style={{ marginBottom: 14 }}>
        <label className="field">
          Pose (s)
          <input type="number" min="0.001" step="any" value={form.exposure} onChange={set("exposure")} />
        </label>
        <label className="field">
          Nombre
          <input type="number" min="1" step="1" value={form.count} onChange={set("count")} />
        </label>
        <label className="field">
          Pause (s)
          <input type="number" min="0" step="any" value={form.interval} onChange={set("interval")} />
        </label>
        <OptionSelects options={options} disabled={!camReady} onChanged={onChanged} />
      </div>
      <button
        className="btn block primary"
        disabled={!camReady || running}
        onClick={onStartSequence}
      >
        {running ? "Séquence en cours…" : `▶ Lancer la séquence · ×${form.count}`}
      </button>
      <p className="muted" style={{ fontSize: "0.72rem", marginTop: 8 }}>
        Réglages de la <b>séquence</b> uniquement. La photo unique (l'œil) a sa
        propre pose, réglée sous le bouton.
      </p>
    </>
  );
}

/* ---- Éléments HUD ------------------------------------------------- */

const shortDev = (d) => (d ? d.replace(/\s*(Simulator|CCD|Camera)\s*/gi, " ").trim() || d : "");

const pad2 = (n) => String(n).padStart(2, "0");
function fmtRA(rad) {
  let h = ((rad * 12) / Math.PI) % 24;
  if (h < 0) h += 24;
  const H = Math.floor(h);
  const M = Math.floor((h - H) * 60);
  const S = Math.round(((h - H) * 60 - M) * 60);
  return `${pad2(H)}ʰ${pad2(M)}ᵐ${pad2(S)}ˢ`;
}
function fmtDec(rad) {
  let d = (rad * 180) / Math.PI;
  const sign = d < 0 ? "−" : "+";
  d = Math.abs(d);
  const D = Math.floor(d);
  const M = Math.round((d - D) * 60);
  return `${sign}${D}° ${pad2(M)}′`;
}

/** Barre matérielle (haut) : une puce + LED d'état par appareil.
 *  Caméra = réel ; monture/filtres/focus = placeholders tant que le
 *  matériel n'est pas branché (roadmap CLAUDE.md §8). */
function HardwareChips({ status }) {
  const cam = status?.camera;
  const chips = [
    { label: "Caméra", value: cam?.connected ? shortDev(cam.device) : "hors ligne", state: cam?.connected ? "ok" : "off" },
    { label: "Monture", value: "HEQ5", state: "off" },
    { label: "Filtres", value: "EFW", state: "off" },
    { label: "Focus", value: "EAF", state: "off" },
  ];
  return (
    <div className="hw-chips">
      {chips.map((c) => (
        <span key={c.label} className={`chip ${c.state === "off" ? "off" : ""}`}>
          <span className={`led ${c.state}`} />
          <span className="chip-label">{c.label}</span>
          <span className="chip-val">{c.value}</span>
        </span>
      ))}
    </div>
  );
}

/** Barre coordonnées (haut-centre) : cible + AD/Déc. Placeholder jusqu'à
 *  la monture + plate solve (roadmap §8.3). */
function CoordsBar({ target }) {
  const now = useClock();
  const loc = now.toLocaleTimeString("fr-FR", { hour12: false });
  const utc = now.toLocaleTimeString("fr-FR", { hour12: false, timeZone: "UTC" });
  const hasRaDec = target && target.ra != null && target.dec != null;
  return (
    <div className="coordbar">
      <span className="cb-pair">LOC <b>{loc}</b></span>
      <span className="cb-pair">TU <b>{utc}</b></span>
      <span className="cb-target">CIBLE <b>{target?.name || "—"}</b></span>
      <span className="cb-pair">AD <b>{hasRaDec ? fmtRA(target.ra) : "--ʰ--ᵐ--ˢ"}</b></span>
      <span className="cb-pair">DÉC <b>{hasRaDec ? fmtDec(target.dec) : "+--° --′"}</b></span>
    </div>
  );
}

/** Télémétrie (bas-gauche) : guidage/HFR (placeholders) + température et
 *  état d'alimentation RÉELS du Pi (vcgencmd — piège alim CLAUDE.md §9). */
function Telemetry({ health }) {
  const temp = health?.temp;
  const tempState = temp == null ? "" : temp >= 80 ? "ko" : temp >= 70 ? "warn" : "ok";
  const alimWarn =
    health?.undervoltage_now || health?.undervoltage_past || health?.throttled_now;
  const alimState = !health?.available ? "" : alimWarn ? "warn" : "ok";
  const alimLabel = !health?.available ? "—" : alimWarn ? "⚠" : "OK";
  return (
    <div className="telemetry">
      <div className="tele">
        <span className="tele-val">—<i>″</i></span>
        <span className="tele-label">Guidage</span>
      </div>
      <div className="tele">
        <span className="tele-val">—<i>px</i></span>
        <span className="tele-label">HFR</span>
      </div>
      <div className="tele">
        <span className={`tele-val ${tempState}`}>
          {temp != null ? temp.toFixed(0) : "—"}<i>°C</i>
        </span>
        <span className="tele-label">Temp Pi</span>
      </div>
      <div className="tele">
        <span className={`tele-val alim ${alimState}`}>{alimLabel}</span>
        <span className="tele-label">Alim</span>
      </div>
    </div>
  );
}

/** Réglages capture (bas-droite) : Expo réel, Gain/Bin à venir. Ouvre le plan. */
function CaptureBar({ plan, onOpen }) {
  const est = planEstimate(plan);
  const items = [
    { label: "Cibles", value: plan.targets.length },
    { label: "Poses", value: est.frames },
    { label: "Durée", value: fmtDur(est.seconds) },
  ];
  return (
    <button className="capbar" onClick={onOpen} title="Séquenceur">
      {items.map((it) => (
        <span key={it.label} className="cap-item">
          <span className="cap-val">{it.value}</span>
          <span className="cap-label">{it.label}</span>
        </span>
      ))}
    </button>
  );
}

/** Rail latéral (modules à gauche, session à droite). Déplaçable par la poignée
 *  du haut (position mémorisée, double-tap = replacer) et défilable si besoin. */
function Rail({ side, items, isOpen, onToggle }) {
  const [pos, setPos] = usePersistentPoint(`argos-rail-${side}`);
  const railRef = useRef(null);

  const startDrag = (e) => {
    e.preventDefault();
    const el = railRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const sx = e.clientX;
    const sy = e.clientY;
    const base = { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
    const move = (ev) => {
      const x = Math.min(Math.max(base.x + ev.clientX - sx, 2), window.innerWidth - base.w - 2);
      const maxY = Math.max(2, window.innerHeight - base.h - 2);
      const y = Math.min(Math.max(base.y + ev.clientY - sy, 2), maxY);
      setPos({ x, y });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const style = pos
    ? { left: pos.x, top: pos.y, right: "auto", bottom: "auto", transform: "none" }
    : undefined;

  return (
    <nav ref={railRef} className={`rail ${side} ${pos ? "floating" : ""}`} style={style}>
      <button
        className="rail-grip"
        onPointerDown={startDrag}
        onDoubleClick={() => setPos(null)}
        title="Glisser pour déplacer · double-tap pour replacer"
      >
        ⠿
      </button>
      {items.map((it) => {
        const active = it.id && isOpen(it.id);
        return (
          <button
            key={it.label}
            className={`rail-btn ${active ? "active" : ""} ${it.locked ? "locked" : ""}`}
            disabled={!!it.locked}
            title={it.locked || it.label}
            onClick={() => it.id && onToggle(it.id)}
          >
            <span className="i">{it.ico}</span>
            {it.label}
            {it.locked && <span className="lock">🔒</span>}
          </button>
        );
      })}
    </nav>
  );
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// Échelle de poses pour le pas −/+ sous l'œil (framing court → subs longues).
const EXPO_STEPS = [
  0.001, 0.01, 0.1, 0.5, 1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 600,
];
function stepExpo(cur, dir) {
  if (dir > 0) return EXPO_STEPS.find((v) => v > cur) ?? cur;
  return [...EXPO_STEPS].reverse().find((v) => v < cur) ?? cur;
}

function Dock({ camReady, seq, exposure, expo, onExpo, onStart, onStop }) {
  const now = useClock();
  const running = seq?.status === "running" || seq?.status === "stopping";
  const deg = seq?.total ? Math.max((seq.done / seq.total) * 360, 5) : 5;
  const frameRemaining = exposure?.state === "Busy" ? Math.ceil(exposure.remaining) : null;

  let elapsed = null;
  let eta = null;
  if (running && seq?.started_at) {
    elapsed = Math.max(0, Math.floor(now.getTime() / 1000 - seq.started_at));
    const totalSec = seq.total_seconds || 0;
    eta = new Date((seq.started_at + totalSec) * 1000).toLocaleTimeString("fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  return (
    <div className="dock">
      {!running && (
        <div className="dock-expo">
          <button className="expo-step" onClick={() => onExpo(stepExpo(expo, -1))} aria-label="moins">−</button>
          <span className="expo-val">{expo}s</span>
          <button className="expo-step" onClick={() => onExpo(stepExpo(expo, 1))} aria-label="plus">+</button>
        </div>
      )}
      {running ? (
        <div className="capture-ring" style={{ "--p": deg }}>
          <button className="capture-btn running" onClick={onStop} title="Arrêter">
            <span className="core" />
          </button>
        </div>
      ) : (
        <button
          className="capture-btn"
          disabled={!camReady}
          onClick={onStart}
          title={`Photo unique · ${expo}s`}
        >
          <span className="core" />
        </button>
      )}
      <div className="dock-info">
        {running ? (
          <>
            Pose <b>{Math.min(seq.done + 1, seq.total)}/{seq.total}</b>
            {frameRemaining != null && ` · ${frameRemaining}s`}
            {elapsed != null && (
              <span className="dock-sub">{mmss(elapsed)} · fin ~{eta}</span>
            )}
          </>
        ) : camReady ? (
          `Photo unique · ${expo}s`
        ) : (
          "Caméra hors ligne"
        )}
      </div>
    </div>
  );
}

function Viewer({ image, onClose }) {
  if (!image) return null;
  return (
    <div className="viewer" onClick={onClose}>
      <img src={imageUrl(image.id, "preview")} alt={image.name} onClick={(e) => e.stopPropagation()} />
      <div className="viewer-bar" onClick={(e) => e.stopPropagation()}>
        <span>{image.name}</span>
        <a href={imageUrl(image.id, "raw")} download={image.name}>↓ Télécharger</a>
        <button className="btn ghost" style={{ padding: "8px 14px" }} onClick={onClose}>Fermer</button>
      </div>
    </div>
  );
}

function Gallery({ images, onOpen }) {
  return (
    <>
      <h2 style={{ marginBottom: 12 }}>Photos ({images.length})</h2>
      {images.length === 0 ? (
        <div className="empty"><span className="big">🌌</span>Aucune photo pour l'instant.</div>
      ) : (
        <div className="grid">
          {images.map((img) => (
            <button key={img.id} className="thumb" onClick={() => onOpen(img)}>
              {img.has_preview ? (
                <img src={imageUrl(img.id, "thumb")} alt={img.name} loading="lazy" />
              ) : (
                <span className="thumb-fallback">{img.name}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** Histogramme du dernier sub, calculé côté téléphone depuis le JPEG preview
 *  (même origine → canvas non "tainted"). Le tracé se redessine quand la
 *  fenêtre est redimensionnée (ResizeObserver). Outil d'exposition. */
function HistoPanel({ image }) {
  const canvasRef = useRef(null);
  const [bins, setBins] = useState(null);
  const [stats, setStats] = useState(null);
  const [err, setErr] = useState(null);

  // 1) Calcul de l'histogramme depuis l'image (une fois).
  useEffect(() => {
    setBins(null);
    setStats(null);
    setErr(null);
    if (!image?.has_preview) return;
    const img = new Image();
    img.onload = () => {
      const w = 340;
      const h = Math.max(1, Math.round((340 * img.height) / img.width));
      const off = document.createElement("canvas");
      off.width = w;
      off.height = h;
      const octx = off.getContext("2d", { willReadFrequently: true });
      octx.drawImage(img, 0, 0, w, h);
      let data;
      try {
        data = octx.getImageData(0, 0, w, h).data;
      } catch {
        setErr("Lecture de l'image impossible.");
        return;
      }
      const b = new Array(256).fill(0);
      let sum = 0;
      const n = data.length / 4;
      for (let i = 0; i < data.length; i += 4) {
        const lum = (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) | 0;
        b[lum]++;
        sum += lum;
      }
      let acc = 0;
      let median = 0;
      for (let k = 0; k < 256; k++) {
        acc += b[k];
        if (acc >= n / 2) {
          median = k;
          break;
        }
      }
      setBins(b);
      setStats({ mean: Math.round(sum / n), median, clip: Math.round((b[255] / n) * 1000) / 10 });
    };
    img.onerror = () => setErr("Chargement de l'image échoué.");
    img.src = imageUrl(image.id, "preview");
  }, [image]);

  // 2) Tracé, redessiné à chaque changement de taille du canvas.
  useEffect(() => {
    if (!bins) return;
    const c = canvasRef.current;
    if (!c) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth || 1;
      const h = c.clientHeight || 1;
      c.width = w * dpr;
      c.height = h * dpr;
      const ctx = c.getContext("2d");
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      const peak = Math.max(...bins) || 1;
      ctx.fillStyle =
        getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() ||
        "#ff8a1e";
      for (let b = 0; b < 256; b++) {
        const barH = Math.round((Math.sqrt(bins[b]) / Math.sqrt(peak)) * (h - 2));
        ctx.fillRect((b / 256) * w, h - barH, w / 256 + 0.6, barH);
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [bins]);

  if (!image?.has_preview)
    return <p className="muted">Aucune image à analyser pour l'instant.</p>;
  if (err) return <p className="error">{err}</p>;
  return (
    <div className="histo-wrap">
      <canvas ref={canvasRef} className="histo-canvas" />
      <div className="histo-stats">
        <span>Médiane <b>{stats ? stats.median : "…"}</b></span>
        <span>Moyenne <b>{stats ? stats.mean : "…"}</b></span>
        <span>Écrêté <b>{stats ? `${stats.clip}%` : "…"}</b></span>
      </div>
      <p className="muted" style={{ fontSize: "0.72rem", marginTop: 6 }}>
        {image.name} · 0–255 (aperçu 8 bits)
      </p>
    </div>
  );
}

/** Bouton directionnel press-hold : bouge tant qu'on appuie, stoppe au relâché.
 *  Écoute pointerup sur window → le relâché marche même si le doigt glisse. */
function DirBtn({ dir, label, className, disabled }) {
  const press = (e) => {
    if (disabled) return;
    e.preventDefault();
    api.mountMove(dir, true).catch(() => {});
    const release = () => {
      api.mountMove(dir, false).catch(() => {});
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  };
  return (
    <button className={`dpad-btn ${className}`} disabled={disabled} onPointerDown={press}>
      {label}
    </button>
  );
}

/** Pilotage monture : D-pad manuel, vitesse, suivi, park. Coordonnées live. */
function MountPanel({ mount, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const run = async (fn) => {
    setError(null);
    try {
      await fn();
      onChanged?.();
    } catch (e) {
      setError(e.message);
    }
  };

  if (!mount?.present)
    return <p className="muted">Aucune monture détectée sur le bus INDI.</p>;

  if (!mount.connected) {
    return (
      <>
        <p className="muted" style={{ marginBottom: 12 }}>
          Monture détectée : <b>{mount.device || "EQMod"}</b>.
        </p>
        <button
          className="btn block primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            run(api.mountConnect).finally(() => setBusy(false));
          }}
        >
          {busy ? "Connexion…" : "Connecter la monture"}
        </button>
        {error && <p className="error">{error}</p>}
      </>
    );
  }

  return (
    <div className="mount-wrap">
      <div className="mount-coords">
        <span>AD <b>{mount.ra != null ? fmtRA((mount.ra * Math.PI) / 12) : "—"}</b></span>
        <span>DÉC <b>{mount.dec != null ? fmtDec((mount.dec * Math.PI) / 180) : "—"}</b></span>
      </div>
      {mount.parked && (
        <div className="mount-warn">
          Monture <b>parquée</b> — déparque-la pour la bouger.
        </div>
      )}
      <div className="dpad">
        <DirBtn dir="n" label="▲" className="dp-n" disabled={mount.parked} />
        <DirBtn dir="w" label="◀" className="dp-w" disabled={mount.parked} />
        <button className="dpad-btn dp-c" onClick={() => run(api.mountAbort)} title="Stop">
          ⏹
        </button>
        <DirBtn dir="e" label="▶" className="dp-e" disabled={mount.parked} />
        <DirBtn dir="s" label="▼" className="dp-s" disabled={mount.parked} />
      </div>
      <label className="field" style={{ marginTop: 4 }}>
        Vitesse
        <select value={mount.rate || ""} onChange={(e) => run(() => api.mountRate(e.target.value))}>
          {(mount.rates || []).map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
      </label>
      <div className="row" style={{ marginTop: 12, gap: 8 }}>
        <button
          className={`btn ${mount.tracking ? "primary" : "ghost"}`}
          style={{ flex: 1 }}
          onClick={() => run(() => api.mountTrack(!mount.tracking))}
        >
          Suivi {mount.tracking ? "ON" : "OFF"}
        </button>
        <button
          className={`btn ${mount.parked ? "primary" : "ghost"}`}
          style={{ flex: 1 }}
          onClick={() => run(() => api.mountPark(!mount.parked))}
        >
          {mount.parked ? "Déparquer" : "Parquer"}
        </button>
      </div>
      {mount.slewing && <p className="muted" style={{ marginTop: 8 }}>Déplacement en cours…</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Sélection du filtre (roue EFW) : un bouton par position, actif surligné.
 *  Sélection optimiste : le filtre tapé se surligne aussitôt (la roue met ~2-3s). */
function FilterPanel({ filter, onChanged }) {
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(null);

  useEffect(() => {
    if (pending != null && filter?.slot === pending && !filter?.moving) setPending(null);
  }, [filter?.slot, filter?.moving, pending]);

  const pick = async (slot) => {
    setError(null);
    setPending(slot);
    try {
      await api.filterSet(slot);
      onChanged?.();
    } catch (e) {
      setError(e.message);
      setPending(null);
    }
  };

  if (!filter?.present) return <p className="muted">Aucune roue à filtres détectée.</p>;
  if (!filter.connected)
    return (
      <>
        <p className="muted" style={{ marginBottom: 12 }}>
          Roue détectée : <b>{filter.device || "EFW"}</b>.
        </p>
        <button
          className="btn block primary"
          onClick={() =>
            api.filterConnect().then(onChanged).catch((e) => setError(e.message))
          }
        >
          Connecter
        </button>
        {error && <p className="error">{error}</p>}
      </>
    );

  const activeSlot = pending ?? filter.slot;
  const moving = filter.moving || (pending != null && pending !== filter.slot);
  return (
    <div className="filter-list">
      {(filter.names || []).map((name, i) => {
        const slot = i + 1;
        const active = activeSlot === slot;
        return (
          <button
            key={slot}
            className={`filter-btn ${active ? "active" : ""}`}
            disabled={moving}
            onClick={() => pick(slot)}
          >
            <span className="filter-slot">{slot}</span>
            <span className="filter-name">{name}</span>
            {active && <span className="filter-cur">●</span>}
          </button>
        );
      })}
      {moving && <p className="muted" style={{ marginTop: 6 }}>Rotation…</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Réglages avancés : affichage, système (santé Pi, redémarrage), interface. */
const fovDeg = (px, um, focal) =>
  (2 * Math.atan((px * um / 1000) / (2 * focal)) * 180) / Math.PI;
const fmtDeg = (d) => (d >= 1 ? `${d.toFixed(2)}°` : `${(d * 60).toFixed(1)}′`);

function SettingsPanel({ fs, toggleFs, health }) {
  const temp = health?.temp;
  const alimWarn =
    health?.undervoltage_now || health?.undervoltage_past || health?.throttled_now;
  const resetLayout = () => {
    if (!confirm("Remettre fenêtres et rails à leur place par défaut ?")) return;
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith("argos-win-") || k.startsWith("argos-rail-")) localStorage.removeItem(k);
    });
    location.reload();
  };
  return (
    <div className="settings-panel">
      <h3 className="set-h">Affichage</h3>
      <button className="btn block ghost" onClick={toggleFs}>
        {fs ? "Quitter le plein écran" : "Plein écran"}
      </button>

      <h3 className="set-h">Système</h3>
      <div className="set-info">
        <span>Température Pi</span>
        <b className={temp >= 80 ? "bad" : temp >= 70 ? "warn" : ""}>
          {temp != null ? `${temp.toFixed(0)} °C` : "—"}
        </b>
      </div>
      <div className="set-info">
        <span>Alimentation</span>
        <b className={alimWarn ? "warn" : ""}>
          {!health?.available ? "—" : alimWarn ? "⚠ sous-tension" : "OK"}
        </b>
      </div>
      <button
        className="btn block ghost"
        onClick={() => {
          if (confirm("Redémarrer le Pi ?"))
            api.reboot().then((r) => alert(r.message)).catch((e) => alert(e.message));
        }}
      >
        Redémarrer le Pi
      </button>

      <h3 className="set-h">Interface</h3>
      <button className="btn block ghost" onClick={resetLayout}>
        Réinitialiser les positions des fenêtres et rails
      </button>

      <p className="muted" style={{ marginTop: 14, fontSize: "0.72rem" }}>
        ArgOS · http://10.42.0.1:8080
      </p>
    </div>
  );
}

/** Hub de connexion : choisir + connecter chaque appareil au même endroit,
 *  + la config optique (focale, capteur auto, cadre de champ). */
function ConnectionsPanel({ status, onChanged, optics, setOptics, sensor }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const devices = status?.devices ?? [];
  const cam = status?.camera;
  const mount = status?.mount;
  const fw = status?.filter;
  const fov =
    sensor && optics?.focal
      ? {
          w: fovDeg(sensor.w_px, sensor.pixel_um, optics.focal),
          h: fovDeg(sensor.h_px, sensor.pixel_um, optics.focal),
        }
      : null;

  const run = async (key, fn) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="conn-list">
      {/* Caméra */}
      <div className="conn-row">
        <span className={`led ${cam?.connected ? "ok" : "off"}`} />
        <span className="conn-ico">📷</span>
        <div className="conn-info">
          <div className="conn-name">Caméra</div>
          <select
            className="conn-select"
            value={cam?.device ?? ""}
            disabled={cam?.connected || busy === "cam"}
            onChange={(e) => run("cam", () => api.selectCamera(e.target.value))}
          >
            {!cam?.device && <option value="">— choisir —</option>}
            {devices.map((d) => (
              <option key={d} value={d}>{shortDev(d)}</option>
            ))}
          </select>
        </div>
        <button
          className={`btn ${cam?.connected ? "ghost" : "primary"} conn-act`}
          disabled={busy === "cam" || !cam?.device}
          onClick={() => run("cam", cam?.connected ? api.disconnectCamera : api.connectCamera)}
        >
          {busy === "cam" ? "…" : cam?.connected ? "Déco." : "Connecter"}
        </button>
      </div>

      {/* Monture */}
      <div className="conn-row">
        <span className={`led ${mount?.connected ? "ok" : mount?.present ? "off" : ""}`} />
        <span className="conn-ico">🕹️</span>
        <div className="conn-info">
          <div className="conn-name">Monture</div>
          <div className="conn-sub">{mount?.present ? mount.device || "EQMod" : "non détectée"}</div>
        </div>
        {mount?.present ? (
          <button
            className={`btn ${mount.connected ? "ghost" : "primary"} conn-act`}
            disabled={busy === "mount"}
            onClick={() =>
              run("mount", mount.connected ? api.mountDisconnect : api.mountConnect)
            }
          >
            {busy === "mount" ? "…" : mount.connected ? "Déco." : "Connecter"}
          </button>
        ) : (
          <span className="conn-tag">absente</span>
        )}
      </div>

      {/* Roue à filtres */}
      <div className="conn-row">
        <span className={`led ${fw?.connected ? "ok" : fw?.present ? "off" : ""}`} />
        <span className="conn-ico">🎚</span>
        <div className="conn-info">
          <div className="conn-name">Roue à filtres</div>
          <div className="conn-sub">
            {fw?.present
              ? fw.connected && fw.current
                ? `${fw.device} · ${fw.current}`
                : fw.device || "EFW"
              : "non détectée"}
          </div>
        </div>
        {fw?.present ? (
          <button
            className={`btn ${fw.connected ? "ghost" : "primary"} conn-act`}
            disabled={busy === "filter"}
            onClick={() =>
              run("filter", fw.connected ? api.filterDisconnect : api.filterConnect)
            }
          >
            {busy === "filter" ? "…" : fw.connected ? "Déco." : "Connecter"}
          </button>
        ) : (
          <span className="conn-tag">absente</span>
        )}
      </div>

      {/* À venir */}
      {[
        ["🔭", "Focuser", "ZWO EAF"],
        ["📡", "Guidage", "PHD2"],
      ].map(([ico, name, sub]) => (
        <div className="conn-row off-row" key={name}>
          <span className="led" />
          <span className="conn-ico">{ico}</span>
          <div className="conn-info">
            <div className="conn-name">{name}</div>
            <div className="conn-sub">{sub}</div>
          </div>
          <span className="conn-tag">à venir</span>
        </div>
      ))}

      {optics && setOptics && (
        <>
          <h3 className="set-h">Optique · cadre de champ</h3>
          <label className="field">
            Focale du télescope (mm)
            <input
              type="number"
              min="10"
              step="1"
              value={optics.focal}
              onChange={(e) => setOptics({ ...optics, focal: Number(e.target.value) || optics.focal })}
            />
          </label>
          <div className="set-info">
            <span>Capteur (auto driver)</span>
            <b>{sensor ? `${sensor.w_px}×${sensor.h_px} · ${sensor.pixel_um.toFixed(1)} µm` : "connecte la caméra"}</b>
          </div>
          <div className="set-info">
            <span>Champ capturé</span>
            <b>{fov ? `${fmtDeg(fov.w)} × ${fmtDeg(fov.h)}` : "—"}</b>
          </div>
          <label className="stel-toggle" style={{ marginTop: 4 }}>
            <input
              type="checkbox"
              checked={optics.show}
              onChange={(e) => setOptics({ ...optics, show: e.target.checked })}
            />
            <span>Afficher le cadre dans le Ciel</span>
          </label>
        </>
      )}

      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Barre GoTo (vue Ciel) : GoTo sur l'astre sélectionné ET/OU sur le centre du
 *  cadre (utile pour cadrer une zone sans étoile au centre). */
function GotoBar({ target, mount, onGoto, onGotoCenter }) {
  const connected = mount?.connected;
  const parked = mount?.parked;
  const slewing = mount?.slewing;
  const ready = connected && !parked;
  return (
    <div className="goto-bar">
      {target && (
        <div className="goto-row">
          <div className="goto-info">
            <b className="goto-name">{target.name}</b>
            <span className="goto-coords">
              {fmtRA(target.ra)} · {fmtDec(target.dec)}
            </span>
          </div>
          <button className="btn primary goto-btn" disabled={!ready || slewing} onClick={onGoto}>
            {slewing ? "Slew…" : "GoTo"}
          </button>
        </div>
      )}
      <button
        className="btn ghost goto-center"
        disabled={!ready || slewing}
        onClick={onGotoCenter}
      >
        🎯 GoTo centre du cadre
      </button>
      {!ready && (
        <div className="goto-note">
          {!connected ? "Monture non connectée" : "Monture parquée — déparque-la (module Monture)"}
        </div>
      )}
    </div>
  );
}

/* ---- Séquenceur (page plein écran) -------------------------------- */

const PLAN_KEY = "argos-plan";
const uid = () => Math.random().toString(36).slice(2, 9);
const emptyBatch = () => ({ id: uid(), filter: null, exposure: 60, count: 10 });
const emptyTarget = () => ({ id: uid(), name: "Cible", goto: null, batches: [emptyBatch()] });

function loadPlan() {
  try {
    const v = JSON.parse(localStorage.getItem(PLAN_KEY));
    if (v?.targets?.length) return v;
  } catch {
    /* rien */
  }
  return { targets: [emptyTarget()], refocusPerFilter: false, dither: 0 };
}

function planEstimate(plan) {
  let frames = 0;
  let secs = 0;
  let gotos = 0;
  let filterChanges = 0;
  for (const t of plan.targets) {
    if (t.goto) gotos += 1;
    let last = "init";
    for (const b of t.batches) {
      const n = Number(b.count) || 0;
      frames += n;
      secs += n * ((Number(b.exposure) || 0) + 3); // +lecture
      if (b.filter !== last) {
        filterChanges += 1;
        last = b.filter;
      }
    }
  }
  return { frames, seconds: secs + gotos * 12 + filterChanges * 3 };
}

// Prochain lever du soleil après `from` (équation du lever, standard almanach).
function nextSunrise(lat, lng, from = new Date()) {
  const rad = Math.PI / 180;
  const calc = (dayOffset) => {
    const d = new Date(from.getTime() + dayOffset * 86400000);
    const jdate = d.valueOf() / 86400000 + 2440587.5;
    const n = Math.ceil(jdate - 2451545.0 + 0.0008);
    const Jstar = n - lng / 360;
    const M = (357.5291 + 0.98560028 * Jstar) % 360;
    const Mr = M * rad;
    const Cc = 1.9148 * Math.sin(Mr) + 0.02 * Math.sin(2 * Mr) + 0.0003 * Math.sin(3 * Mr);
    const lambda = ((M + Cc + 180 + 102.9372) % 360) * rad;
    const Jtransit = 2451545.0 + Jstar + 0.0053 * Math.sin(Mr) - 0.0069 * Math.sin(2 * lambda);
    const delta = Math.asin(Math.sin(lambda) * Math.sin(23.44 * rad));
    const cosH =
      (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(delta)) /
      (Math.cos(lat * rad) * Math.cos(delta));
    if (cosH > 1 || cosH < -1) return null;
    const H = (Math.acos(cosH) * 180) / Math.PI;
    const Jrise = Jtransit - H / 360;
    return new Date((Jrise - 2440587.5) * 86400000);
  };
  for (let i = 0; i < 2; i++) {
    const r = calc(i);
    if (r && r > from) return r;
  }
  return null;
}

function fmtDur(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}` : `${m} min`;
}
const fmtClock = (d) =>
  d ? d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "—";

function loadGeo() {
  try {
    const s = JSON.parse(localStorage.getItem("airberry-geopos"));
    if (Array.isArray(s) && s.length === 2) return s;
  } catch {
    /* rien */
  }
  return [46.5, 2.5];
}

/** Page séquenceur plein écran : cibles → lots (filtre/pose/nombre), GoTo par
 *  cible, infos fin + lever du soleil. Refocus/dither = hooks (EAF/guidage). */
function SequencerPage({ plan, setPlan, filters, camReady, seq, running, target, onLaunch, onClose }) {
  const now = useClock();
  const est = planEstimate(plan);
  const [lat, lng] = loadGeo();
  const endAt = new Date(now.getTime() + est.seconds * 1000);
  const sunrise = nextSunrise(lat, lng, now);
  const filterNames = filters?.connected ? filters.names || [] : [];

  const updTarget = (ti, fn) =>
    setPlan({ ...plan, targets: plan.targets.map((t, i) => (i === ti ? fn(t) : t)) });
  const updBatch = (ti, bi, patch) =>
    updTarget(ti, (t) => ({
      ...t,
      batches: t.batches.map((b, j) => (j === bi ? { ...b, ...patch } : b)),
    }));

  return (
    <div className="overlay seq-page">
      <div className="seq-head">
        <h2>Séquenceur</h2>
        <button className="btn ghost" onClick={onClose}>✕ Fermer</button>
      </div>

      <div className="seq-info">
        <div><span>Poses</span><b>{est.frames}</b></div>
        <div><span>Durée</span><b>{fmtDur(est.seconds)}</b></div>
        <div><span>Fin ~</span><b>{fmtClock(endAt)}</b></div>
        <div>
          <span>Lever soleil</span>
          <b className={sunrise && endAt > sunrise ? "warn" : ""}>{fmtClock(sunrise)}</b>
        </div>
      </div>
      {sunrise && endAt > sunrise && (
        <div className="seq-warn">⚠ La séquence finit après le lever du soleil.</div>
      )}

      <div className="seq-targets">
        {plan.targets.map((t, ti) => (
          <div className="seq-target" key={t.id}>
            <div className="seq-target-head">
              <input
                className="seq-name"
                value={t.name}
                onChange={(e) => updTarget(ti, (x) => ({ ...x, name: e.target.value }))}
              />
              {plan.targets.length > 1 && (
                <button
                  className="seq-del"
                  title="Supprimer la cible"
                  onClick={() =>
                    setPlan({ ...plan, targets: plan.targets.filter((_, i) => i !== ti) })
                  }
                >
                  🗑
                </button>
              )}
            </div>

            <div className="seq-goto">
              {t.goto ? (
                <span className="seq-goto-on">
                  GoTo → <b>{t.goto.label}</b>
                  <button className="seq-linkbtn" onClick={() => updTarget(ti, (x) => ({ ...x, goto: null }))}>retirer</button>
                </span>
              ) : (
                <span className="muted">Pas de GoTo (reste en place)</span>
              )}
              {target && (
                <button
                  className="seq-linkbtn"
                  onClick={() =>
                    updTarget(ti, (x) => ({
                      ...x,
                      name: x.name === "Cible" ? target.name : x.name,
                      goto: {
                        ra: (target.ra * 12) / Math.PI,
                        dec: (target.dec * 180) / Math.PI,
                        label: target.name,
                      },
                    }))
                  }
                >
                  ⟵ cible du Ciel
                </button>
              )}
            </div>

            <div className="seq-batches">
              <div className="seq-batch seq-batch-head">
                <span>Filtre</span><span>Pose (s)</span><span>Nb</span><span />
              </div>
              {t.batches.map((b, bi) => (
                <div className="seq-batch" key={b.id}>
                  <select
                    value={b.filter ?? ""}
                    onChange={(e) => updBatch(ti, bi, { filter: e.target.value ? Number(e.target.value) : null })}
                  >
                    <option value="">— aucun —</option>
                    {filterNames.map((name, i) => (
                      <option key={i} value={i + 1}>{name}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="0.1"
                    step="any"
                    value={b.exposure}
                    onChange={(e) => updBatch(ti, bi, { exposure: Number(e.target.value) })}
                  />
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={b.count}
                    onChange={(e) => updBatch(ti, bi, { count: Number(e.target.value) })}
                  />
                  {t.batches.length > 1 ? (
                    <button
                      className="seq-del"
                      onClick={() => updTarget(ti, (x) => ({ ...x, batches: x.batches.filter((_, j) => j !== bi) }))}
                    >
                      ✕
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
              ))}
              <button
                className="seq-add"
                onClick={() => updTarget(ti, (x) => ({ ...x, batches: [...x.batches, emptyBatch()] }))}
              >
                + lot
              </button>
            </div>
          </div>
        ))}

        <button
          className="btn ghost seq-add-target"
          onClick={() => setPlan({ ...plan, targets: [...plan.targets, emptyTarget()] })}
        >
          + Ajouter une cible
        </button>

        <div className="seq-options">
          <label className="stel-toggle disabled">
            <input type="checkbox" disabled checked={false} readOnly />
            <span>Refocus après chaque filtre <i>(focuser EAF requis)</i></span>
          </label>
          <label className="stel-toggle disabled">
            <input type="checkbox" disabled checked={false} readOnly />
            <span>Dithering entre poses <i>(guidage requis)</i></span>
          </label>
        </div>
      </div>

      <div className="seq-footer">
        {running ? (
          <div className="seq-running">
            <b>{seq.target_name}</b> · lot {seq.batch_idx + 1}/{seq.batches_total}
            {seq.filter ? ` · ${seq.filter}` : ""} · pose {seq.frame}/{seq.frame_count}
            <span className="muted"> — {seq.done}/{seq.total} au total</span>
          </div>
        ) : (
          <button className="btn primary lg" disabled={!camReady} onClick={onLaunch}>
            ▶ Lancer la séquence
          </button>
        )}
      </div>
    </div>
  );
}

/* ---- App ---------------------------------------------------------- */

export default function App() {
  const { status, images, options, exposure, wsOk, refresh, refreshOptions } =
    useAirberry();
  const [view, setView] = useState(null); // ciel | galerie | null (plein écran, exclusif)
  const [windows, setWindows] = useState(() => new Set()); // fenêtres flottantes (multiples)
  const [viewed, setViewed] = useState(null);
  const [night, setNight] = useNightMode();
  const [fs, toggleFs] = useFullscreen();
  const [installEvt, install] = useInstallPrompt();
  const [form, setForm] = useState({ exposure: 30, count: 20, interval: 2 });
  const [shotExpo, setShotExpo] = useState(2); // pose unitaire (œil) — INDÉPENDANTE de la séquence
  const [seqError, setSeqError] = useState(null);
  const [immersive, setImmersive] = useState(false);
  const [health, setHealth] = useState(null);
  const [target, setTarget] = useState(null);
  const viewCenterRef = useRef(null); // StelSky y pose une fonction → coords du centre de la vue
  // Optique : focale (saisie) + affichage du cadre. Specs capteur = du driver.
  const [optics, setOptics] = useState(() => {
    try {
      const v = JSON.parse(localStorage.getItem("argos-optics"));
      if (v) return { focal: 400, show: false, ...v };
    } catch {
      /* rien */
    }
    return { focal: 400, show: false };
  });
  const [sensor, setSensor] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("argos-sensor"));
    } catch {
      return null;
    }
  });
  const [plan, setPlan] = useState(loadPlan);
  const liveSensor = status?.camera?.sensor;
  useEffect(() => {
    localStorage.setItem(PLAN_KEY, JSON.stringify(plan));
  }, [plan]);
  useEffect(() => {
    localStorage.setItem("argos-optics", JSON.stringify(optics));
  }, [optics]);
  useEffect(() => {
    if (liveSensor && liveSensor.w_px) {
      setSensor(liveSensor);
      localStorage.setItem("argos-sensor", JSON.stringify(liveSensor));
    }
  }, [liveSensor?.w_px, liveSensor?.h_px, liveSensor?.pixel_um]);

  // Santé du Pi (température + alim) : sondée toutes les 10 s.
  useEffect(() => {
    let alive = true;
    const tick = () => api.health().then((h) => alive && setHealth(h)).catch(() => {});
    tick();
    const id = setInterval(tick, 10000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const seq = status?.sequence;
  const camReady = status?.camera?.connected;
  useWakeLock(seq?.status === "running");

  const last = images[0];

  // Vues plein écran (Ciel/Galerie) = exclusives ; le reste = fenêtres flottantes
  // qu'on peut ouvrir à plusieurs en même temps.
  const isView = (id) => id === "ciel" || id === "galerie" || id === "sequence";
  const isOpen = (id) => (isView(id) ? view === id : windows.has(id));
  const toggle = (id) => {
    if (isView(id)) {
      setView((v) => (v === id ? null : id));
    } else {
      setWindows((w) => {
        const n = new Set(w);
        n.has(id) ? n.delete(id) : n.add(id);
        return n;
      });
    }
  };
  const openWin = (id) => setWindows((w) => (w.has(id) ? w : new Set(w).add(id)));
  const closeWin = (id) =>
    setWindows((w) => {
      const n = new Set(w);
      n.delete(id);
      return n;
    });

  async function startSeq() {
    setSeqError(null);
    try {
      await api.startSequence(plan);
    } catch (e) {
      setSeqError(e.message);
      alert(e.message);
    }
  }

  async function singleShot() {
    setSeqError(null);
    try {
      await api.startSequence({ exposure: shotExpo, count: 1, interval: 0 });
    } catch (e) {
      setSeqError(e.message);
    }
  }

  function gotoTarget() {
    if (!target) return;
    // target.ra/dec sont en radians → INDI attend RA en heures, DEC en degrés.
    api
      .mountGoto((target.ra * 12) / Math.PI, (target.dec * 180) / Math.PI)
      .catch((e) => alert(e.message));
  }

  function gotoCenter() {
    const c = viewCenterRef.current?.();
    if (!c) {
      alert("Centre de la vue indisponible");
      return;
    }
    api
      .mountGoto((c.ra * 12) / Math.PI, (c.dec * 180) / Math.PI)
      .catch((e) => alert(e.message));
  }

  // Rail gauche = modules/agents ; rail droit = session. Les entrées sans
  // `id` sont verrouillées (matériel/fonction pas encore dispo — roadmap §8).
  const leftModules = [
    { id: "ciel", ico: "✨", label: "Pointage" },
    { id: "monture", ico: "🕹️", label: "Monture" },
    { id: "filtres", ico: "🎚", label: "Filtres" },
    { ico: "🧭", label: "Polaire", locked: "Alignement polaire à venir" },
    { ico: "🔭", label: "Focus", locked: "Focuser (EAF) requis" },
    { ico: "📡", label: "Guidage", locked: "Caméra de guidage requise" },
  ];
  const rightSession = [
    { id: "sequence", ico: "🎞", label: "Plan" },
    { id: "galerie", ico: "🖼", label: "Galerie" },
    { id: "histo", ico: "📊", label: "Histo" },
  ];

  return (
    <div className={`app ${immersive ? "immersive" : ""}`}>
      <div
        className={`stage ${last?.has_preview ? "has-img" : ""}`}
        style={last?.has_preview ? { backgroundImage: `url(${imageUrl(last.id, "preview")})` } : undefined}
        onClick={() => last?.has_preview && setViewed(last)}
      />

      {/* Réticule central sur la live view */}
      <div className="reticle" aria-hidden="true" />

      {immersive && (
        <button
          className="immersive-exit"
          title="Afficher l'interface"
          onClick={() => setImmersive(false)}
        >
          ⤡
        </button>
      )}

      <header className="topbar">
        <span className="brand">
          <img src="/icon.svg" alt="" />
          Arg<b>OS</b>
        </span>
        <HardwareChips status={status} />
        <div className="topbar-ctrl">
          <MiniDots wsOk={wsOk} status={status} />
          <button
            className={`icon-btn ${windows.has("connexions") ? "on" : ""}`}
            title="Matériel"
            onClick={() => toggle("connexions")}
          >
            🔌
          </button>
          <button className="icon-btn" title="Vue immersive" onClick={() => setImmersive(true)}>
            ⤢
          </button>
          <button className="icon-btn" title="Mode nuit" onClick={() => setNight((n) => !n)}>
            {night ? "🌙" : "☾"}
          </button>
          <button
            className={`icon-btn ${windows.has("reglages") ? "on" : ""}`}
            title="Réglages"
            onClick={() => toggle("reglages")}
          >
            ⚙
          </button>
          <button
            className="icon-btn power"
            title="Éteindre le Pi"
            onClick={() => {
              if (confirm("Éteindre le Pi proprement ?\n(Attends que la LED verte s'éteigne avant de débrancher.)"))
                api.poweroff().then((r) => alert(r.message)).catch((e) => alert(e.message));
            }}
          >
            ⏻
          </button>
        </div>
      </header>

      <CoordsBar target={target} />

      <Rail side="left" items={leftModules} isOpen={isOpen} onToggle={toggle} />
      <Rail side="right" items={rightSession} isOpen={isOpen} onToggle={toggle} />

      <Telemetry health={health} />

      <Dock
        camReady={camReady}
        seq={seq}
        exposure={exposure}
        expo={shotExpo}
        onExpo={setShotExpo}
        onStart={singleShot}
        onStop={() => api.stopSequence()}
      />

      <CaptureBar plan={plan} onOpen={() => toggle("sequence")} />

      {(seqError || seq?.error) && <div className="hud-error">{seqError || seq?.error}</div>}

      {windows.has("reglages") && (
        <FloatingPanel
          title="Réglages"
          storageKey="argos-win-reglages"
          initial={{ x: Math.max(84, window.innerWidth - 400), y: 56, w: 300, h: 420 }}
          onClose={() => closeWin("reglages")}
        >
          <SettingsPanel fs={fs} toggleFs={toggleFs} health={health} />
        </FloatingPanel>
      )}
      {windows.has("histo") && (
        <FloatingPanel
          title="Histogramme"
          storageKey="argos-win-histo"
          initial={{ x: Math.max(84, window.innerWidth - 404), y: 96, w: 340, h: 300 }}
          onClose={() => closeWin("histo")}
        >
          <HistoPanel image={last} />
        </FloatingPanel>
      )}
      {windows.has("monture") && (
        <FloatingPanel
          title="Monture"
          storageKey="argos-win-monture"
          initial={{ x: 84, y: 96, w: 280, h: 380 }}
          onClose={() => closeWin("monture")}
        >
          <MountPanel mount={status?.mount} onChanged={refresh} />
        </FloatingPanel>
      )}
      {windows.has("connexions") && (
        <FloatingPanel
          title="Matériel"
          storageKey="argos-win-connexions-tl"
          initial={{ x: 82, y: 56, w: 320, h: 420 }}
          onClose={() => closeWin("connexions")}
        >
          <ConnectionsPanel
            status={status}
            onChanged={refresh}
            optics={optics}
            setOptics={setOptics}
            sensor={sensor}
          />
        </FloatingPanel>
      )}
      {windows.has("filtres") && (
        <FloatingPanel
          title="Filtres"
          storageKey="argos-win-filtres-l"
          initial={{ x: 372, y: 96, w: 260, h: 340 }}
          onClose={() => closeWin("filtres")}
        >
          <FilterPanel filter={status?.filter} onChanged={refresh} />
        </FloatingPanel>
      )}

      {/* Ciel : planétarium Stellarium plein écran, monté une seule fois */}
      <div className="overlay overlay-atlas" style={{ display: view === "ciel" ? "block" : "none" }}>
        <button className="btn ghost overlay-close" onClick={() => setView(null)}>✕ Fermer</button>
        <StelSky visible={view === "ciel"} onSelect={setTarget} optics={optics} sensor={sensor} getCenterRef={viewCenterRef} />
        <GotoBar target={target} mount={status?.mount} onGoto={gotoTarget} onGotoCenter={gotoCenter} />
      </div>

      {view === "galerie" && (
        <div className="overlay">
          <button className="btn ghost overlay-close" onClick={() => setView(null)}>✕ Fermer</button>
          <Gallery images={images} onOpen={setViewed} />
        </div>
      )}

      {view === "sequence" && (
        <SequencerPage
          plan={plan}
          setPlan={setPlan}
          filters={status?.filter}
          camReady={camReady}
          seq={seq}
          running={seq?.status === "running" || seq?.status === "stopping"}
          target={target}
          onLaunch={startSeq}
          onClose={() => setView(null)}
        />
      )}

      <Viewer image={viewed} onClose={() => setViewed(null)} />

      {installEvt && (
        <div className="toast-install">
          <span>Installer ArgOS sur l'écran d'accueil</span>
          <button onClick={install}>Installer</button>
        </div>
      )}
    </div>
  );
}

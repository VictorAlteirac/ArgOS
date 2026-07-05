import { useEffect, useRef, useState } from "react";
import { api, imageUrl } from "./api";
import { useAirberry } from "./useAirberry";
import SkyAtlas from "./SkyAtlas";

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

function CameraPanel({ status, onChanged, onClose }) {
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
    <div className="card">
      <div className="flyout-head">
        <h2>Caméra</h2>
        <button className="flyout-close" onClick={onClose}>✕</button>
      </div>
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
    </div>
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

function SequencePanel({ form, setForm, options, camReady, onChanged, onClose }) {
  const set = (k) => (e) => setForm({ ...form, [k]: Number(e.target.value) });
  return (
    <div className="card">
      <div className="flyout-head">
        <h2>Séquence</h2>
        <button className="flyout-close" onClick={onClose}>✕</button>
      </div>
      {!camReady && <p className="muted" style={{ marginBottom: 12 }}>Connecte la caméra.</p>}
      <div className="fields" style={{ marginBottom: 0 }}>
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
    </div>
  );
}

function Dock({ camReady, seq, form, exposure, onStart, onStop, onOpenSeq }) {
  const running = seq?.status === "running" || seq?.status === "stopping";
  const deg = seq?.total ? Math.max((seq.done / seq.total) * 360, 5) : 5;
  const remaining = exposure?.state === "Busy" ? Math.ceil(exposure.remaining) : null;

  if (running) {
    return (
      <div className="dock">
        <div className="capture-ring" style={{ "--p": deg }}>
          <button className="capture-btn running" onClick={onStop} title="Arrêter">
            <span className="core" />
          </button>
        </div>
        <div className="dock-info">
          {Math.min(seq.done + 1, seq.total)}/{seq.total}
          {remaining != null && ` · ${remaining}s`}
        </div>
      </div>
    );
  }
  return (
    <div className="dock">
      <button className="capture-btn" disabled={!camReady} onClick={onStart} title="Démarrer">
        <span className="core" />
      </button>
      <button className="dock-exp" onClick={onOpenSeq}>
        {form.exposure}s<small>×{form.count}</small>
      </button>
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

/* ---- App ---------------------------------------------------------- */

export default function App() {
  const { status, images, options, exposure, wsOk, refresh, refreshOptions } =
    useAirberry();
  const [panel, setPanel] = useState(null); // camera | sequence | ciel | galerie
  const [viewed, setViewed] = useState(null);
  const [night, setNight] = useNightMode();
  const [fs, toggleFs] = useFullscreen();
  const [installEvt, install] = useInstallPrompt();
  const [form, setForm] = useState({ exposure: 30, count: 20, interval: 2 });
  const [seqError, setSeqError] = useState(null);

  const seq = status?.sequence;
  const camReady = status?.camera?.connected;
  const running = seq?.status === "running" || seq?.status === "stopping";
  useWakeLock(seq?.status === "running");

  const last = images[0];
  const toggle = (p) => setPanel((cur) => (cur === p ? null : p));

  async function startSeq() {
    setSeqError(null);
    try {
      await api.startSequence(form);
      setPanel(null);
    } catch (e) {
      setSeqError(e.message);
    }
  }

  const tools = [
    ["camera", "📷", "Caméra"],
    ["sequence", "🎞", "Séquence"],
    ["ciel", "✨", "Ciel"],
    ["galerie", "🖼", "Galerie"],
  ];

  const remaining = exposure?.state === "Busy" ? Math.ceil(exposure.remaining) : null;

  return (
    <div className="app">
      <div
        className={`stage ${last?.has_preview ? "has-img" : ""}`}
        style={last?.has_preview ? { backgroundImage: `url(${imageUrl(last.id, "preview")})` } : undefined}
        onClick={() => last?.has_preview && setViewed(last)}
      />

      <header className="topbar">
        <span className="brand">
          <img src="/icon.svg" alt="" />
          Air<b>Berry</b>
        </span>
        <MiniDots wsOk={wsOk} status={status} />
        <button className="icon-btn" title="Plein écran" onClick={toggleFs}>
          {fs ? "🡖" : "⛶"}
        </button>
        <button className="icon-btn" title="Mode nuit" onClick={() => setNight((n) => !n)}>
          {night ? "🌙" : "☾"}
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
      </header>

      <nav className="rail left">
        {tools.map(([id, ico, label]) => (
          <button
            key={id}
            className={`rail-btn ${panel === id ? "active" : ""}`}
            onClick={() => toggle(id)}
          >
            <span className="i">{ico}</span>
            {label}
          </button>
        ))}
      </nav>

      <Dock
        camReady={camReady}
        seq={seq}
        form={form}
        exposure={exposure}
        onStart={startSeq}
        onStop={() => api.stopSequence()}
        onOpenSeq={() => setPanel("sequence")}
      />

      <div className="hud-stats">
        {running ? (
          <span><b>Pose {Math.min(seq.done + 1, seq.total)}/{seq.total}</b>{remaining != null && ` · ${remaining}s`}</span>
        ) : camReady ? (
          <span><b>{status.camera.device}</b> · {images.length} photos</span>
        ) : (
          <span>Aucune caméra connectée</span>
        )}
        {seqError && <span className="error" style={{ margin: 0 }}>{seqError}</span>}
        {seq?.error && <span className="error" style={{ margin: 0 }}>{seq.error}</span>}
      </div>

      {panel === "camera" && (
        <div className="flyout">
          <CameraPanel status={status} onChanged={refresh} onClose={() => setPanel(null)} />
        </div>
      )}
      {panel === "sequence" && (
        <div className="flyout">
          <SequencePanel
            form={form}
            setForm={setForm}
            options={options}
            camReady={camReady}
            onChanged={refreshOptions}
            onClose={() => setPanel(null)}
          />
        </div>
      )}

      {/* Ciel : overlay plein écran, toujours monté (Aladin init une seule fois) */}
      <div className="overlay overlay-atlas" style={{ display: panel === "ciel" ? "block" : "none" }}>
        <button className="btn ghost overlay-close" onClick={() => setPanel(null)}>✕ Fermer</button>
        <SkyAtlas visible={panel === "ciel"} />
      </div>

      {panel === "galerie" && (
        <div className="overlay">
          <button className="btn ghost overlay-close" onClick={() => setPanel(null)}>✕ Fermer</button>
          <Gallery images={images} onOpen={setViewed} />
        </div>
      )}

      <Viewer image={viewed} onClose={() => setViewed(null)} />

      {installEvt && (
        <div className="toast-install">
          <span>Installer AirBerry sur l'écran d'accueil</span>
          <button onClick={install}>Installer</button>
        </div>
      )}
    </div>
  );
}

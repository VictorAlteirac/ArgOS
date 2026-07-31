import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

/** État global de l'app : statut REST au chargement, puis mises à jour WebSocket. */
export function useAirberry() {
  const [status, setStatus] = useState(null);
  const [images, setImages] = useState([]);
  const [options, setOptions] = useState([]);
  const [exposure, setExposure] = useState(null); // {remaining, state}
  const [wsOk, setWsOk] = useState(false);
  const wsRef = useRef(null);

  const refreshOptions = useCallback(() => {
    api.options().then(setOptions).catch(() => setOptions([]));
  }, []);

  const refresh = useCallback(() => {
    api.status().then(setStatus).catch(() => setStatus(null));
    api.images().then(setImages).catch(() => {});
    refreshOptions();
  }, [refreshOptions]);

  useEffect(() => {
    refresh();
    let closed = false;
    let retry;

    function open() {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/api/ws`);
      wsRef.current = ws;
      ws.onopen = () => setWsOk(true);
      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === "status") {
          setStatus(msg);
        } else if (msg.type === "sequence") {
          setStatus((s) => (s ? { ...s, sequence: msg.sequence } : s));
        } else if (msg.type === "image") {
          setImages((list) => [msg.image, ...list]);
        } else if (msg.type === "exposure") {
          setExposure(msg);
        } else if (msg.type === "indi") {
          setStatus((s) => (s ? { ...s, indi: msg.connected } : s));
        }
      };
      ws.onclose = () => {
        setWsOk(false);
        if (!closed) retry = setTimeout(open, 2000);
      };
    }
    open();

    // Filet de sécurité : resynchro l'état toutes les 5 s au cas où un événement
    // WebSocket serait raté (sinon le dock peut rester bloqué sur "en cours").
    const poll = setInterval(() => {
      api.status().then(setStatus).catch(() => {});
    }, 5000);

    return () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(poll);
      wsRef.current?.close();
    };
  }, [refresh]);

  return { status, images, options, exposure, wsOk, refresh, refreshOptions, setStatus };
}

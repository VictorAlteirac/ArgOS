async function call(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      detail = (await res.json()).detail || detail;
    } catch {
      /* réponse non-JSON */
    }
    throw new Error(detail);
  }
  return res.json();
}

export const api = {
  status: () => call("/status"),
  selectCamera: (device) =>
    call("/camera/select", { method: "POST", body: JSON.stringify({ device }) }),
  connectCamera: () => call("/camera/connect", { method: "POST" }),
  disconnectCamera: () => call("/camera/disconnect", { method: "POST" }),
  options: () => call("/camera/options"),
  setOption: (property, element) =>
    call("/camera/options", {
      method: "POST",
      body: JSON.stringify({ property, element }),
    }),
  startSequence: (params) =>
    call("/sequence/start", { method: "POST", body: JSON.stringify(params) }),
  stopSequence: () => call("/sequence/stop", { method: "POST" }),
  images: () => call("/images"),
  poweroff: () => call("/system/poweroff", { method: "POST" }),
  reboot: () => call("/system/reboot", { method: "POST" }),
  health: () => call("/system/health"),
  // Monture
  mountConnect: () => call("/mount/connect", { method: "POST" }),
  mountDisconnect: () => call("/mount/disconnect", { method: "POST" }),
  mountMove: (direction, active) =>
    call("/mount/move", { method: "POST", body: JSON.stringify({ direction, active }) }),
  mountRate: (rate) =>
    call("/mount/rate", { method: "POST", body: JSON.stringify({ rate }) }),
  mountTrack: (value) =>
    call("/mount/track", { method: "POST", body: JSON.stringify({ value }) }),
  mountPark: (value) =>
    call("/mount/park", { method: "POST", body: JSON.stringify({ value }) }),
  mountAbort: () => call("/mount/abort", { method: "POST" }),
  mountGoto: (ra, dec) =>
    call("/mount/goto", { method: "POST", body: JSON.stringify({ ra, dec }) }),
  mountSync: (ra, dec) =>
    call("/mount/sync", { method: "POST", body: JSON.stringify({ ra, dec }) }),
  // Roue à filtres
  filterConnect: () => call("/filter/connect", { method: "POST" }),
  filterDisconnect: () => call("/filter/disconnect", { method: "POST" }),
  filterSet: (slot) =>
    call("/filter/set", { method: "POST", body: JSON.stringify({ slot }) }),
};

export const imageUrl = (id, kind) =>
  `/api/images/file?id=${encodeURIComponent(id)}&kind=${kind}`;

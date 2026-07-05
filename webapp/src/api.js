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
};

export const imageUrl = (id, kind) =>
  `/api/images/file?id=${encodeURIComponent(id)}&kind=${kind}`;

// Service worker minimal : réseau d'abord, aucune mise en cache agressive.
// (Le Pi est le serveur ; hors de portée du Pi, l'app n'a de toute façon rien à montrer.)
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  e.respondWith(fetch(e.request));
});

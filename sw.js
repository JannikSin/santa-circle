// Santa Circle is retired (David, 12/5/2026). This kill switch replaces the old worker:
// it deletes only Santa Circle's own caches (never a sibling app's on this shared origin),
// unregisters itself, and reloads open pages so they fetch the plain retired notice.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("santa-circle-")).map((k) => caches.delete(k)));
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: "window" });
    clients.forEach((c) => c.navigate(c.url));
  })());
});

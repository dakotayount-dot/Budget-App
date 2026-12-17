// Service worker: lets the app install to the home screen and receive push notifications.
// It doesn't cache app files, so every open gets the latest version.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});

self.addEventListener("push", (e) => {
  const d = (() => { try { return e.data.json(); } catch { return { title: "Budget", body: e.data?.text() || "" }; } })();
  e.waitUntil(self.registration.showNotification(d.title || "Budget", { body: d.body, icon: "icon-192.png", badge: "icon-192.png", data: { url: d.url || "./" } }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow(e.notification.data.url))));
});

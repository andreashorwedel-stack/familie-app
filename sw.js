// Service Worker: Die App startet auch ohne Netz.
// Erst das Netz fragen (damit Updates sofort ankommen) – aber höchstens 3 Sekunden, sonst die gespeicherte Version.
const CACHE = "familie-v12";
const FILES = ["./", "index.html", "style.css", "app.js", "config.js", "rules.js", "google.js", "demo.js", "data.js", "manifest.webmanifest", "icon-192.png", "icon-180.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return; // Google-Anfragen nie zwischenspeichern
  // cache: "no-cache" = beim Server nachfragen statt die 10-Minuten-Kopie des Browsers zu nehmen
  const net = fetch(e.request, { cache: "no-cache" }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  });
  const slow = new Promise(res => setTimeout(res, 3000)).then(() => caches.match(e.request, { ignoreSearch: true }));
  e.respondWith(
    Promise.race([net.catch(() => caches.match(e.request, { ignoreSearch: true })), slow])
      .then(r => r || net)
      .catch(() => caches.match("./"))
  );
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(cs => cs.length ? cs[0].focus() : self.clients.openWindow("./")));
});

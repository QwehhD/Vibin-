/* Spicefy service worker — offline shell cache. */
const CACHE = "spicefy-v1";
const SHELL = [
  "./", "./index.html", "./manifest.webmanifest", "./icon.svg",
  "./css/base.css", "./css/app.css",
  "./js/app.js", "./js/util.js", "./js/store.js", "./js/api.js", "./js/demo.js",
  "./js/player.js", "./js/spicetify.js", "./js/extensions.js", "./js/theme.js",
  "./js/marketplace.js", "./js/ui.js", "./js/icons.js", "./js/bundled.js"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match("./index.html")))
  );
});

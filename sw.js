/* Spicefy service worker — offline shell cache. */
const CACHE = "spicefy-v2";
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
  // stale-while-revalidate: jawab dari cache supaya buka aplikasi tetap instan, lalu
  // segarkan entri itu di latar belakang. Tanpa ini, cache-first membuat deploy baru
  // tidak pernah sampai ke perangkat sampai nama CACHE diubah manual.
  const fresh = fetch(e.request).then((res) => {
    if (res && res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
    }
    return res;
  });
  e.waitUntil(fresh.catch(() => {})); // dipanggil sinkron: menunda ke dalam .then() bisa melempar InvalidStateError
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fresh.catch(() => caches.match("./index.html")))
  );
});

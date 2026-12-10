/* Marlon Inventory offline: the app's files are kept on the phone, so it opens and works with no signal.
   /api/ always goes to the network (changes are saved in the app's own storage and sent by sync.js). */
const VERSION = "f64d9059eaa5";
const CACHE = `marlon-inv-${VERSION}`;
const PRECACHE = [
  "/",
  "/manifest.webmanifest",
  "/css/inv.css",
  "/js/app.js",
  "/js/db.js",
  "/js/sync.js",
  "/js/scan.js",
  "/js/ui.js",
  "/js/screens.js",
  "/js/files.js",
  "/js/pdf.js",
  "/vendor/zxing.min.js",
  "/vendor/zxing-wasm-reader.js",
  "/vendor/zxing_reader.wasm",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/apple-touch-icon.png",
];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("marlon-inv-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // The Power Dashboard (/power) is online only (live numbers from every store): left to the network, never kept as "/".
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/console") || url.pathname.startsWith("/power")) return;
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).then((r) => { if (r.ok && url.pathname === "/") { const copy = r.clone(); caches.open(CACHE).then((c) => c.put("/", copy)); } return r; }).catch(() => caches.match("/")));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});

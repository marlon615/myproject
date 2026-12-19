// Offline support: the app's own files are kept on the device. Pages and files come from the network when it is
// there and from the saved copy when it isn't. Station records are kept by the app itself (public/sync.js), so this
// file never stores anyone's data, keys or photos.
const CACHE = 'fuel-v1';
const SHELL = ['/station', '/public/ui.css', '/public/app.js', '/public/common.js', '/public/shell.js', '/public/sync.js', '/public/views.js', '/public/station.js',
  '/public/delivery.js', '/public/owner.js', '/public/fleet.js', '/public/admin.js', '/public/guide.js', '/public/track.js',
  '/public/shared/core.js', '/public/shared/brand.js', '/public/shared/faq.js', '/public/shared/qr.js', '/public/shared/sample.js',
  '/public/vendor/qrcode.js', '/public/vendor/jsqr.js', '/public/icons/icon.svg', '/public/icons/icon-192.png', '/public/manifest.webmanifest'];
const APP_PAGES = /^\/(station|owner|fleet|driver|admin)\/?$/;

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate' && APP_PAGES.test(url.pathname)) { e.respondWith(networkFirst(req, '/station')); return; }
  if (url.pathname.startsWith('/public/')) e.respondWith(networkFirst(req, url.pathname));
});
async function networkFirst(req, key) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch {
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    throw new Error('offline');
  }
}

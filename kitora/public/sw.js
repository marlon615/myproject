// Offline support: the app's own files are kept on the device, pages and menus come from the network when it
// is there and from the saved copy when it isn't. Orders, codes and dashboards are never served from cache.
const CACHE = 'kitora-v1';
const SHELL = ['/ui.css', '/diner.js', '/owner.js', '/kitchen.js', '/shared/common.js', '/shared/menu-ai.js', '/shared/brand.js', '/shared/qr.js', '/vendor/qrcode.js', '/icon.svg', '/manifest.webmanifest', '/diner.html', '/owner.html', '/kitchen.html'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) {
    // Only the public menu is kept for offline use.
    if (/^\/api\/r\/[^/]+\/menu$/.test(url.pathname)) e.respondWith(networkFirst(req, req));
    return;
  }
  let key = req;
  if (req.mode === 'navigate') {
    if (url.pathname.startsWith('/r/')) key = '/diner.html';
    else if (url.pathname.startsWith('/owner')) key = '/owner.html';
    else if (url.pathname.startsWith('/kitchen')) key = '/kitchen.html';
  }
  e.respondWith(networkFirst(req, key));
});
async function networkFirst(req, key) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok && (typeof key === 'string' || res.type === 'basic')) cache.put(key, res.clone());
    return res;
  } catch {
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    throw new Error('offline');
  }
}

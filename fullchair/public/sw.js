// FullChair service worker: makes the app open fast and install on the home screen.
// Pages load from the network first (so they are always current) and fall back to the cache when offline.
// Data from /api is never cached.
const VERSION = 'fullchair-v9';
const SHELL = ['/ui.css', '/common.js', '/countries.js', '/app.js', '/home.js', '/book.js', '/owner.js', '/paypal-buttons.js', '/trades.js', '/setup-guide.js', '/visit.js', '/qr.js', '/vendor/qrcode.js', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/webhooks/') || url.pathname.startsWith('/connect/')) return;
  // The demo video is asked for in pieces; let the browser fetch it directly, never from this cache.
  if (url.pathname.startsWith('/media/')) return;
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match('/app'))));
    return;
  }
  event.respondWith(caches.match(req).then((hit) => {
    const net = fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => hit);
    return hit || net;
  }));
});

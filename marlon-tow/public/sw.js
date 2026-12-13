// Keeps the app shell on the phone so the driver app opens with no signal. Never caches /api answers.
const VERSION = 'mt-v1';
const SHELL = [
  '/app', '/ui.css', '/app.js', '/common.js', '/offline.js',
  '/app/state.js', '/app/jobs.js', '/app/boss.js', '/app/settings.js',
  '/shared/core.js', '/shared/countries.js', '/vendor/qrcode.js',
  '/icons/icon-192.png', '/manifest.webmanifest?app=app',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || /^\/v\//.test(url.pathname)) return;
  // Pages: try the network first (fresh), fall back to the saved app page when offline.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(async () => (await caches.match(req)) || (url.pathname.startsWith('/app') || url.pathname.startsWith('/join') ? caches.match('/app') : Response.error())));
    return;
  }
  // Files: network first so updates show, saved copy when offline.
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && SHELL.includes(url.pathname + url.search)) {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(req, copy));
    }
    return res;
  }).catch(async () => (await caches.match(req)) || Response.error()));
});

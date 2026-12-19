// Keeps the app on the phone so it opens fast on weak signal and with no signal at all. Never keeps /api answers.
// Deployed, the app page loads one bundled file (/b/app.<hash>.js); the hash changes with every update, so that file
// is kept for good. SHELL lists the separate script files, kept only when the page loads them (not bundled).
const VERSION = 'mt-v5';
const BASE = ['/app', '/ui.css', '/icons/icon-192.png', '/manifest.webmanifest?app=app', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css'];
const SHELL = [
  '/app.js', '/common.js', '/offline.js',
  '/app/state.js', '/app/jobs.js', '/app/boss.js', '/app/settings.js', '/app/setup.js',
  '/app/share.js', '/app/proof.js', '/app/track.js', '/app/voice.js', '/shared/speech.js',
  '/shared/core.js', '/shared/countries.js', '/vendor/qrcode.js',
];
const NAV_WAIT_MS = 3500; // weak signal: after this, open the phone's copy of the page instead of waiting

const scriptsIn = (html) => [...html.matchAll(/<script type="module" src="([^"]+)"/g)].map((m) => m[1]);
const keyOf = (req) => { const u = new URL(typeof req === 'string' ? req : req.url, location.origin); return u.pathname + u.search; };

/** The app page as kept on the phone: without the signed-in details the server writes into it. */
async function pageCopy(res) {
  const html = (await res.text()).replace(/<script type="application\/json" id="boot">[\s\S]*?<\/script>\n?/, '');
  return { html, res: new Response(html, { status: res.status, headers: res.headers }) };
}

/** Keep one bundle per page: the newest. */
async function keepBundle(cache, req, res) {
  const path = keyOf(req);
  const name = /^\/b\/([a-z]+)\./.exec(path)?.[1];
  await cache.put(req, res);
  if (!name || !cache.keys) return;
  for (const k of await cache.keys()) {
    const p = keyOf(k);
    if (p !== path && p.startsWith(`/b/${name}.`)) await cache.delete(k);
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll(BASE.filter((p) => p !== '/app'));
    const page = await pageCopy(await fetch('/app'));
    await cache.put('/app', page.res);
    const scripts = scriptsIn(page.html);
    const bundled = scripts.some((s) => s.startsWith('/b/'));
    await cache.addAll(bundled ? scripts : SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

/** The network, but give up after `ms` when the phone has a copy to show instead. */
function networkOr(req, ms, copy) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = copy ? setTimeout(() => { if (!done) { done = true; resolve(copy); } }, ms) : null;
    fetch(req).then((res) => {
      if (timer) clearTimeout(timer);
      if (!done) { done = true; resolve(res); }
    }, (err) => {
      if (timer) clearTimeout(timer);
      if (!done) { done = true; copy ? resolve(copy) : reject(err); }
    });
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || /^\/v\//.test(url.pathname)) return;
  const appPage = url.pathname.startsWith('/app') || url.pathname.startsWith('/join');

  // Pages: fresh from the network, but on weak signal open the phone's copy of the app after a few seconds.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const copy = (await cache.match(req)) || (appPage ? await cache.match('/app') : undefined);
      const res = await networkOr(req, NAV_WAIT_MS, copy).catch(() => Response.error());
      // A fresh app page: keep it, and the bundle it loads, for next time.
      if (res && res !== copy && res.ok && url.pathname === '/app') {
        const { html, res: copy } = await pageCopy(res.clone());
        cache.put('/app', copy);
        for (const s of scriptsIn(html)) if (s.startsWith('/b/') && !(await cache.match(s))) fetch(s).then((r) => r.ok && keepBundle(cache, s, r)).catch(() => {});
      }
      return res;
    })());
    return;
  }

  // Bundles never change (the hash is in the name): the phone's copy first, the network only the first time.
  if (url.pathname.startsWith('/b/')) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const copy = await cache.match(req);
      if (copy) return copy;
      const res = await fetch(req);
      if (res.ok) keepBundle(cache, req, res.clone());
      return res;
    })());
    return;
  }

  // Other app files: the phone's copy at once when there is one, refreshed in the background for next time.
  const kept = BASE.includes(url.pathname + url.search) || SHELL.includes(url.pathname);
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const copy = await cache.match(req);
    const fresh = fetch(req).then((res) => {
      if (res.ok && kept) {
        if (url.pathname === '/app') pageCopy(res.clone()).then((p) => cache.put(req, p.res)).catch(() => {});
        else cache.put(req, res.clone());
      }
      return res;
    });
    if (copy) { fresh.catch(() => {}); return copy; }
    return fresh.catch(() => Response.error());
  })());
});

// Keeps the counting app on the phone, so it opens and counts with no signal. Never keeps /api answers.
// Bundles have a hash in their name and never change, so they are kept for good. The camera's model files
// (about 14 MB) are kept after the first time, so the camera works offline from then on.
const VERSION = 'tally-v1';
const BASE = ['/ui.css', '/icons/icon-192.png', '/manifest.webmanifest?app=count'];
const PAGES = ['/count', '/app'];
const NAV_WAIT_MS = 3500;

const scriptsIn = (html) => [...html.matchAll(/(?:src|content)="(\/b\/[^"]+)"/g)].map((m) => m[1]);
const keyOf = (req) => { const u = new URL(typeof req === 'string' ? req : req.url, location.origin); return u.pathname + u.search; };

async function keepBundle(cache, req, res) {
  const path = keyOf(req);
  const name = /^\/b\/([a-z]+)\./.exec(path)?.[1];
  await cache.put(req, res);
  if (!name || !cache.keys) return;
  for (const k of await cache.keys()) { const p = keyOf(k); if (p !== path && p.startsWith(`/b/${name}.`)) await cache.delete(k); }
}
async function keepPage(cache, path, res) {
  const html = await res.text();
  await cache.put(path, new Response(html, { status: res.status, headers: res.headers }));
  for (const s of scriptsIn(html)) if (!(await cache.match(s))) fetch(s).then((r) => r.ok && keepBundle(cache, s, r)).catch(() => {});
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll(BASE).catch(() => {});
    for (const p of PAGES) { const r = await fetch(p).catch(() => null); if (r?.ok) await keepPage(cache, p, r); }
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== 'tally-model').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

function networkOr(req, ms, copy) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = copy ? setTimeout(() => { if (!done) { done = true; resolve(copy); } }, ms) : null;
    fetch(req).then((res) => { if (timer) clearTimeout(timer); if (!done) { done = true; resolve(res); } },
      (err) => { if (timer) clearTimeout(timer); if (!done) { done = true; copy ? resolve(copy) : reject(err); } });
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/files/') || url.pathname.startsWith('/r/')) return;

  if (req.mode === 'navigate') {
    const kept = url.pathname.startsWith('/count') || url.pathname.startsWith('/c/') ? '/count' : url.pathname.startsWith('/app') ? '/app' : null;
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const copy = kept ? await cache.match(kept) : undefined;
      const res = await networkOr(req, NAV_WAIT_MS, copy).catch(() => Response.error());
      if (kept && res && res !== copy && res.ok && url.pathname === kept) keepPage(cache, kept, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }

  // The camera's model: kept for good once fetched (its files never change).
  if (url.pathname.startsWith('/m/')) {
    e.respondWith((async () => {
      const cache = await caches.open('tally-model');
      const copy = await cache.match(req);
      if (copy) return copy;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }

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

  if (BASE.includes(url.pathname + url.search)) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const copy = await cache.match(req);
      const fresh = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; });
      if (copy) { fresh.catch(() => {}); return copy; }
      return fresh;
    })());
  }
});

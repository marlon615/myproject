// The service worker, run in a sandbox: it saves the app shell, opens the app with no signal, and never
// keeps money or job answers from /api.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { handleFetch } from '../src/index.js';
import { makeEnv } from './helpers.js';

function makeWorker(env) {
  const store = new Map();
  const cache = {
    async addAll(list) { for (const p of list) { const r = await handleFetch(new Request('https://tow.test' + p), env, {}); if (!r.ok) throw new Error('shell file missing ' + p); store.set(p, r); } },
    async put(req, res) { const u = new URL(typeof req === 'string' ? 'https://tow.test' + req : req.url); store.set(u.pathname + u.search, res); },
    async match(req) { const u = new URL(typeof req === 'string' ? 'https://tow.test' + req : req.url); const r = store.get(u.pathname + u.search); return r ? r.clone() : undefined; },
    async keys() { return [...store.keys()].map((k) => new Request('https://tow.test' + k)); },
    async delete(req) { const u = new URL(req.url); return store.delete(u.pathname + u.search); },
  };
  const listeners = {};
  const state = { online: true };
  const sandbox = {
    self: { addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} } },
    location: new URL('https://tow.test/'),
    caches: { open: async () => cache, keys: async () => ['old-v0', 'mt-v3'], delete: async () => true, match: (r) => cache.match(r) },
    fetch: async (req) => { if (!state.online) throw new TypeError('offline'); return handleFetch(typeof req === 'string' ? new Request('https://tow.test' + req) : req, env, {}); },
    URL, Response, Request, Promise, setTimeout, clearTimeout, console,
  };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), sandbox);
  async function dispatch(type, extra = {}) {
    let waited, responded;
    listeners[type]({ ...extra, waitUntil: (p) => { waited = p; }, respondWith: (p) => { responded = p; } });
    if (waited) await waited;
    return responded;
  }
  return { dispatch, state, store };
}

test('service worker: saves the shell, opens the app offline, leaves /api alone', async () => {
  const env = makeEnv();
  const w = makeWorker(env);
  await w.dispatch('install');
  assert.ok(w.store.has('/app') && w.store.has('/app.js') && w.store.has('/offline.js'));
  await w.dispatch('activate');

  w.state.online = false;
  const page = await w.dispatch('fetch', { request: Object.defineProperty(new Request('https://tow.test/app'), 'mode', { value: 'navigate' }) });
  const res = await page;
  assert.equal(res.status, 200);
  assert.match(await res.text(), /app\.js/);

  const js = await (await w.dispatch('fetch', { request: new Request('https://tow.test/offline.js') }));
  assert.equal(js.status, 200);

  // /api and receipt checks are never answered from the phone's copy.
  assert.equal(await w.dispatch('fetch', { request: new Request('https://tow.test/api/me') }), undefined);
  assert.equal(await w.dispatch('fetch', { request: new Request('https://tow.test/v/abc') }), undefined);
  assert.equal(await w.dispatch('fetch', { request: new Request('https://tow.test/api/sync', { method: 'POST', body: '{}' }) }), undefined);
});

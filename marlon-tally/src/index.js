// Marlon Tally: stock taking with the phone camera, and everything after the count. M. D. Williams Enterprise.
// Cloudflare Worker + D1, with the web files packed into the Worker.
import { Router } from './router.js';
import { readSession } from './lib/auth.js';
import { access, getPrices } from './lib/store.js';
import { HttpError, json, nowMs, escapeHtml } from './lib/util.js';
import { APP_NAME, COMPANY, formatMoney } from '../public/shared/core.js';
import { reportPdf, reportCsv, chainCsv, chainPdf } from './lib/reportfile.js';
import * as A from './api/auth.js';
import * as S from './api/store.js';
import * as C from './api/counts.js';
import * as O from './api/owner.js';
import * as P from './api/chain.js';
import * as PP from './api/paypal.js';

const api = new Router();
export { api as routes };

// Public
api.post('/api/auth/signup', A.signup);
api.post('/api/auth/login', A.login);
api.post('/api/auth/link', A.link);
api.post('/api/auth/logout', A.logout);

// Signed in (store boss and counting links). "open" routes still work before the store is paid.
const open = new Set();
const u = (method, path, handler, { allowLocked = false } = {}) => {
  api[method](path, { user: true, handler });
  if (allowLocked) open.add(handler);
};
u('get', '/api/me', A.me, { allowLocked: true });
u('post', '/api/billing/paypal/order', PP.order, { allowLocked: true });
u('post', '/api/billing/paypal/capture', PP.capture, { allowLocked: true });
u('post', '/api/me/password', A.changePassword, { allowLocked: true });
u('get', '/api/store', S.getStore, { allowLocked: true });
u('patch', '/api/store', S.updateStore, { allowLocked: true });
u('get', '/api/team', S.team, { allowLocked: true });
u('post', '/api/team', S.addCounter);
u('patch', '/api/team/:id', S.updateCounter);
u('post', '/api/team/:id/link', S.counterLink);
u('get', '/api/products', S.listProducts, { allowLocked: true });
u('post', '/api/products', S.addProduct, { allowLocked: true });
u('post', '/api/products/import', S.importProducts, { allowLocked: true });
u('patch', '/api/products/:id', S.updateProduct, { allowLocked: true });
u('delete', '/api/products/:id', S.removeProduct, { allowLocked: true });
u('post', '/api/products/:id/faces', S.addFace, { allowLocked: true });
u('get', '/api/counts', C.list);
u('get', '/api/counts/current', C.current);
u('post', '/api/counts', C.start);
u('post', '/api/counts/:id/lines', C.addLines);
u('delete', '/api/counts/:id/lines/:line', C.removeLine);
u('post', '/api/counts/:id/done', C.done);
u('get', '/api/counts/:id/report', C.report);
u('get', '/api/counts/:id/lines', C.lines);
u('get', '/api/counts/:id/photos/:photo', C.photo);
u('post', '/api/counts/:id/finish', C.finish);
u('post', '/api/counts/:id/reopen', C.reopen);
u('post', '/api/counts/:id/decide', C.decide);
u('post', '/api/counts/:id/approve', C.approve);
u('post', '/api/counts/:id/share', C.share);

// Power Dashboard (chain boss)
const ch = (method, path, handler) => api[method](path, { chain: true, handler });
ch('get', '/api/chain', P.overview);
ch('get', '/api/chain/stores/:store/counts', P.storeCounts);
ch('get', '/api/chain/stores/:store/counts/:id/report', P.storeReport);
ch('get', '/api/chain/stores/:store/counts/:id/lines', P.storeLines);
ch('get', '/api/chain/stores/:store/photos/:photo', P.storePhoto);

// Owner (Marlon's private dashboard)
api.post('/api/owner/login', O.ownerLogin);
api.post('/api/owner/logout', O.ownerLogout);
const ow = (method, path, handler) => api[method](path, { owner: true, handler });
ow('get', '/api/owner/overview', O.overview);
ow('get', '/api/owner/paypal', PP.ownerGet);
ow('post', '/api/owner/paypal', PP.ownerConnect);
ow('delete', '/api/owner/paypal', PP.ownerDisconnect);
ow('patch', '/api/owner/stores/:id', O.updateStore);
ow('get', '/api/owner/stores/:id/payments', O.payments);
ow('post', '/api/owner/stores/:id/reset', O.resetBoss);
ow('put', '/api/owner/prices', O.setPrices);
ow('post', '/api/owner/chains', O.createChain);
ow('post', '/api/owner/chains/:id/stores', O.linkStore);

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

export function baseUrl(env, url) {
  return (env.APP_URL || url.origin).replace(/\/+$/, '');
}

async function signedIn(ctx) {
  const { env, request } = ctx;
  const s = await readSession(env, request, 'user');
  const user = s && (await env.DB.prepare('SELECT * FROM users WHERE id = ? AND active = 1').bind(s.user_id).first());
  if (!user) throw new HttpError(401, 'Please log in', 'login');
  return user;
}

async function userContext(ctx) {
  const user = await signedIn(ctx);
  if (user.role === 'chain') {
    ctx.user = user;
    ctx.chain = await ctx.env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(user.chain_id).first();
    if (ctx.handler !== A.me && ctx.handler !== A.changePassword) throw new HttpError(403, 'Open your Power Dashboard', 'chain');
    return;
  }
  const store = await ctx.env.DB.prepare('SELECT * FROM stores WHERE id = ?').bind(user.store_id).first();
  if (!store) throw new HttpError(401, 'Please log in', 'login');
  const a = access(store, ctx.env);
  if (!a.usable && !open.has(ctx.handler)) {
    throw new HttpError(402, a.state === 'off' ? `This store is switched off. Please contact ${APP_NAME}.`
      : user.role === 'boss' ? `Your ${APP_NAME} subscription is not paid yet, so counting is paused.` : 'Counting is paused for now. Please ask your boss.', 'account_locked');
  }
  ctx.user = user;
  ctx.store = store;
}

async function handleApi(request, env, exec, url) {
  const m = api.match(request.method, url.pathname);
  if (!m) throw new HttpError(404, 'Not found', 'not_found');
  if (m.methodNotAllowed) throw new HttpError(405, 'Method not allowed', 'method');
  if (!['GET', 'HEAD'].includes(request.method)) {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && origin !== baseUrl(env, url)) throw new HttpError(403, 'Cross-site request refused', 'origin');
  }
  const ctx = { request, env, exec, url, params: m.params, baseUrl: baseUrl(env, url) };
  let handler = m.handler;
  if (typeof handler === 'object') {
    const spec = handler;
    handler = spec.handler;
    ctx.handler = handler;
    if (spec.user) await userContext(ctx);
    if (spec.chain) {
      ctx.user = await signedIn(ctx);
      P.chainOnly(ctx.user);
      ctx.chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(ctx.user.chain_id).first();
    }
    if (spec.owner && !(await readSession(env, request, 'owner'))) throw new HttpError(401, 'Owner login needed', 'owner_login');
  }
  return handler(ctx);
}

// ---------- report files (PDF, spreadsheet) ----------
function fileName(rep, ext) {
  return `${rep.store.name} ${rep.count.name}`.replace(/[^A-Za-z0-9 _-]+/g, '').replace(/\s+/g, '-').slice(0, 80) + '.' + ext;
}
function sendFile(rep, kind) {
  const pdf = kind === 'pdf';
  const body = pdf ? reportPdf(rep) : reportCsv(rep);
  return new Response(body, { headers: {
    'content-type': pdf ? 'application/pdf' : 'text/csv; charset=utf-8',
    'content-disposition': `${pdf ? 'inline' : 'attachment'}; filename="${fileName(rep, pdf ? 'pdf' : 'csv')}"`,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex',
  } });
}

async function reportFile(request, env, exec, url, m) {
  const [, id, kind] = m;
  const ctx = { request, env, exec, url, params: { id }, handler: C.report };
  await userContext(ctx);
  if (ctx.user.role !== 'boss') throw new HttpError(403, 'Only the boss can see this', 'forbidden');
  const c = await env.DB.prepare('SELECT * FROM counts WHERE id = ? AND store_id = ?').bind(id, ctx.store.id).first();
  if (!c) throw new HttpError(404, 'Stock take not found', 'not_found');
  return sendFile(await C.buildReport(env, ctx.store, c), kind);
}

async function chainFile(request, env, exec, url, kind, storeId, countId) {
  const ctx = { request, env, url, params: {} };
  ctx.user = await signedIn(ctx);
  P.chainOnly(ctx.user);
  const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(ctx.user.chain_id).first();
  if (storeId) {
    const s = await P.storeFor(env, ctx.user, storeId);
    const c = await env.DB.prepare('SELECT * FROM counts WHERE id = ? AND store_id = ?').bind(countId, s.id).first();
    if (!c) throw new HttpError(404, 'Stock take not found', 'not_found');
    return sendFile(await C.buildReport(env, s, c), kind);
  }
  const ov = await (await P.overview({ env, user: ctx.user, chain })).json();
  if (!ov.power.on) throw new HttpError(403, `The Power Dashboard turns on when ${ov.power.min} stores are linked`, 'power_off');
  const name = chain.name.replace(/[^A-Za-z0-9 _-]+/g, '').replace(/\s+/g, '-') || 'chain';
  const pdf = kind === 'pdf';
  return new Response(pdf ? chainPdf(chain.name, ov.stores, ov.combined) : chainCsv(chain.name, ov.stores), { headers: {
    'content-type': pdf ? 'application/pdf' : 'text/csv; charset=utf-8',
    'content-disposition': `${pdf ? 'inline' : 'attachment'}; filename="${name}-all-stores.${pdf ? 'pdf' : 'csv'}"`, 'cache-control': 'no-store',
  } });
}

// ---------- the camera's model files ----------
// The product finder runs on the phone. Its weights (about 14 MB, loaded once and then kept on the phone) come from
// Google's public TensorFlow.js model store through this Worker, so the page only ever talks to its own address.
const MODEL_BASE = 'https://storage.googleapis.com/tfjs-models/savedmodel/mobilenet_v2_1.0_224/';
async function modelShard(request, env, exec, name) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(new URL(`/m/${name}`, request.url).toString());
  if (cache) { const hit = await cache.match(key); if (hit) return hit; }
  const up = await fetch(MODEL_BASE + name, { cf: { cacheTtl: 31536000, cacheEverything: true } });
  if (!up.ok) return new Response('Model file not available', { status: 502 });
  const res = new Response(up.body, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable' } });
  if (cache) { const put = cache.put(key, res.clone()); if (exec?.waitUntil) exec.waitUntil(put); }
  return res;
}

// ---------- pages ----------
const PAGES = [
  [/^\/$/, '/index.html'],
  [/^\/app(\/.*)?$/, '/app.html'],
  [/^\/count\/?$/, '/count.html'],
  [/^\/c\/[a-f0-9]{40}\/?$/, '/count.html'],
  [/^\/power\/?$/, '/power.html'],
  [/^\/demo\/?$/, '/demo.html'],
  [/^\/owner\/?$/, '/owner.html'],
  [/^\/r\/[a-f0-9]{40}\/?$/, '/report.html'],
];

async function page(request, env, url, file) {
  const res = await env.ASSETS.fetch(new Request(new URL(file, url.origin), { method: 'GET' }));
  if (!res.ok) return res;
  let html = await res.text();
  for (const [src, bundled] of Object.entries(env.ASSETS.bundles || {})) {
    html = html.replaceAll(`"${src}"`, `"${bundled}"`); // page scripts, and the engine the counting page loads later
  }
  html = html.replaceAll('__APP_NAME__', APP_NAME).replaceAll('__COMPANY__', COMPANY)
    .replaceAll('__YEAR__', String(new Date(nowMs(env)).getUTCFullYear()))
    .replaceAll('__SUPPORT_EMAIL__', escapeHtml(env.SUPPORT_EMAIL || ''));
  if (html.includes('__STORE_PRICE__')) { // the sales site shows the prices set on the owner dashboard
    const pr = await getPrices(env).catch(() => null);
    const whole = (c) => formatMoney(c, 'USD').replace(/\.00$/, '');
    if (pr) html = html.replaceAll('__STORE_PRICE__', whole(pr.store_monthly)).replaceAll('__EXTRA_LINK__', whole(pr.extra_link_monthly)).replaceAll('__LINKS__', String(pr.links_included));
  }
  const privatePage = !/^\/$/.test(url.pathname);
  return new Response(html, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CSP,
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    // The camera is used on our own pages only.
    'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
    ...(privatePage ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
  } });
}

function manifest(url) {
  const kind = url.searchParams.get('app') || 'count';
  const names = { count: APP_NAME, app: `${APP_NAME} Boss`, power: `${APP_NAME} Power`, owner: `${APP_NAME} Owner` };
  const starts = { count: '/count', app: '/app', power: '/power', owner: '/owner' };
  return json({
    name: names[kind] || APP_NAME, short_name: names[kind] || APP_NAME,
    description: 'Stock taking with the phone camera, and the whole report after the count.',
    start_url: starts[kind] || '/count', scope: '/', display: 'standalone', orientation: 'portrait',
    background_color: '#0B1220', theme_color: '#0B1220',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }, 200, { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=3600' });
}

export async function handleFetch(request, env, exec) {
  const url = new URL(request.url);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(request, env, exec, url);
    if (url.pathname === '/manifest.webmanifest') return manifest(url);
    const shard = /^\/m\/(group1-shard[1-4]of4)$/.exec(url.pathname);
    if (shard && request.method === 'GET') return await modelShard(request, env, exec, shard[1]);
    let m = /^\/files\/counts\/([A-Za-z0-9]+)\.(pdf|csv)$/.exec(url.pathname);
    if (m && request.method === 'GET') return await reportFile(request, env, exec, url, m);
    m = /^\/files\/chain(?:\/([A-Za-z0-9]+)\/([A-Za-z0-9]+))?\.(pdf|csv)$/.exec(url.pathname);
    if (m && request.method === 'GET') return await chainFile(request, env, exec, url, m[3], m[1], m[2]);
    m = /^\/r\/([a-f0-9]{40})\/(data|pdf|csv)$/.exec(url.pathname);
    if (m && request.method === 'GET') {
      const found = await C.byShare(env, m[1]);
      if (!found) throw new HttpError(404, 'This report link was replaced or does not exist. Ask the store for a new one.', 'not_found');
      const rep = await C.buildReport(env, found.store, found.c);
      if (m[2] === 'data') return json(rep, 200, { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
      return sendFile(rep, m[2]);
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      for (const [re, file] of PAGES) if (re.test(url.pathname)) return await page(request, env, url, file);
      const res = await env.ASSETS.fetch(request);
      if (res.status !== 404) {
        const h = new Headers(res.headers);
        h.set('x-content-type-options', 'nosniff');
        if (url.pathname === '/sw.js') { h.set('cache-control', 'no-cache'); h.set('service-worker-allowed', '/'); }
        return new Response(res.body, { status: res.status, headers: h });
      }
    }
    return new Response(`<!doctype html><meta name=viewport content="width=device-width"><title>Not found</title><body style="font-family:system-ui;padding:40px;background:#0B1220;color:#eee"><h1>Page not found</h1><p><a style="color:#34D399" href="/">${escapeHtml(APP_NAME)}</a></p>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error(e?.stack || e);
    return json({ error: 'Something went wrong. Please try again.', code: 'server' }, 500);
  }
}

/** Once a day: remove expired sign-ins and old rate-limit counters. Never touches counts or reports. */
export async function tidy(env) {
  const now = nowMs(env);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - 86400000),
  ]);
}

export default {
  fetch: handleFetch,
  scheduled: (event, env, exec) => exec.waitUntil(tidy(env)),
};

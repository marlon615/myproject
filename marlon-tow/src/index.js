// Marlon Tow: jobs, billing, receipts, pound checks and dashboards for tow truck and wrecker companies.
// M. D. Williams Enterprise. Cloudflare Worker + D1 (data) + R2 (photos) + static assets (the phone app).
import { Router } from './router.js';
import { accessState } from './lib/access.js';
import { readSession } from './lib/auth.js';
import { parseCompany } from './lib/jobs.js';
import { HttpError, json, nowMs, escapeHtml } from './lib/util.js';
import { APP_NAME, COMPANY, localParts } from '../public/shared/core.js';
import * as A from './api/auth.js';
import * as S from './api/settings.js';
import * as J from './api/jobs.js';
import * as P from './api/pound.js';
import * as V from './api/verify.js';
import * as O from './api/owner.js';
import * as Vision from './api/vision.js';
import * as Share from './api/share.js';
import * as Track from './api/track.js';
import * as PP from './api/paypal.js';

const api = new Router();
/** The route table, exported so tests can check that every call the pages make has a route. */
export { api as routes };

// Public
api.post('/api/auth/signup', A.signup);
api.post('/api/auth/login', A.login);
api.post('/api/auth/join', A.join);
api.post('/api/auth/logout', A.logout);
api.get('/api/countries', A.countries);
api.get('/api/v/:token', V.verify);

// Signed-in company users. "open" routes still work when the account is paused for non-payment.
const open = new Set();
const bossOnly = new Set();
const u = (method, path, handler, { allowLocked = false, boss = false } = {}) => {
  api[method](path, { user: true, handler });
  if (allowLocked) open.add(handler);
  if (boss) bossOnly.add(handler);
};
u('get', '/api/me', A.me, { allowLocked: true });
u('post', '/api/me/password', A.changePassword, { allowLocked: true });
u('get', '/api/billing', S.billing, { allowLocked: true, boss: true });
u('post', '/api/billing/paypal/order', PP.order, { allowLocked: true, boss: true });
u('post', '/api/billing/paypal/capture', PP.capture, { allowLocked: true, boss: true });
u('get', '/api/company', S.getCompany);
u('patch', '/api/company', S.updateCompany, { boss: true });
u('put', '/api/company/prices', S.updatePrices, { boss: true });
u('get', '/api/team', S.team);
u('post', '/api/users', S.addUser, { boss: true });
u('patch', '/api/users/:id', S.updateUser, { boss: true });
u('post', '/api/users/:id/link', S.userLink, { boss: true });
u('post', '/api/trucks', S.addTruck, { boss: true });
u('patch', '/api/trucks/:id', S.updateTruck, { boss: true });
u('post', '/api/places', S.addPlace, { boss: true });
u('patch', '/api/places/:id', S.updatePlace, { boss: true });
u('post', '/api/places/:id/link', S.placeLink, { boss: true });
u('post', '/api/sync', J.sync);
u('get', '/api/jobs', J.list);
u('get', '/api/jobs/:id', J.get);
u('put', '/api/jobs/:id/photos/:photoId', J.putPhoto);
u('get', '/api/photos/:id', J.getPhoto);
u('post', '/api/jobs/:id/release', J.release, { boss: true });
u('post', '/api/jobs/:id/approve-release', J.approveRelease, { boss: true });
u('post', '/api/jobs/:id/cancel', J.cancel, { boss: true });
u('delete', '/api/jobs/:id', J.remove, { boss: true });
u('post', '/api/vision/car', Vision.readCar);
u('post', '/api/payments/:id/void', J.voidPay, { boss: true });
u('get', '/api/payments/:id/pdf', J.paymentPdf);
u('get', '/api/jobs/:id/proof.pdf', J.proofPack);
u('post', '/api/location', Track.send);
u('get', '/api/tracking', Track.map, { boss: true });
u('get', '/api/dashboard', J.dashboard, { boss: true });
u('get', '/api/yard', J.yard);
u('get', '/api/money', J.money, { boss: true });
u('get', '/api/share/near', Share.near, { boss: true });
u('get', '/api/share/offers', Share.offers, { boss: true });
u('get', '/api/share/tally', Share.tally, { boss: true });
u('patch', '/api/share/settings', Share.settings, { boss: true });

// Pound link
api.post('/api/pound/open', P.open);
const pd = (method, path, handler) => api[method](path, { pound: true, handler });
pd('get', '/api/pound/me', P.me);
pd('get', '/api/pound/find', P.find);
pd('get', '/api/pound/jobs/:id', P.job);
pd('post', '/api/pound/jobs/:id/fee', P.fee);
pd('post', '/api/pound/jobs/:id/release', P.release);
pd('post', '/api/pound/logout', P.logout);

// Owner (Marlon's private dashboard)
api.post('/api/owner/login', O.login);
api.post('/api/owner/logout', O.logout);
const ow = (method, path, handler) => api[method](path, { owner: true, handler });
ow('get', '/api/owner/overview', O.overview);
ow('get', '/api/owner/companies/:id', O.detail);
ow('post', '/api/owner/companies/:id/paid', O.markPaid);
ow('post', '/api/owner/companies/:id/plan', O.setPlan);
ow('post', '/api/owner/companies/:id/status', O.setStatus);
ow('post', '/api/owner/companies/:id/trial', O.extendTrial);
ow('post', '/api/owner/companies/:id/reset-password', O.resetPassword);
ow('delete', '/api/owner/payments/:id', O.undoPaid);
ow('patch', '/api/owner/plans/:id', O.updatePlan);
ow('get', '/api/owner/paypal', PP.ownerGet);
ow('post', '/api/owner/paypal', PP.ownerConnect);
ow('delete', '/api/owner/paypal', PP.ownerDisconnect);

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tile.openstreetmap.org", // the free OpenStreetMap map tiles for live tracking
  "connect-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

export function baseUrl(env, url) {
  return (env.APP_URL || url.origin).replace(/\/+$/, '');
}

async function userContext(ctx) {
  const { env, request } = ctx;
  const s = await readSession(env, request, 'user');
  const user = s && (await env.DB.prepare('SELECT * FROM users WHERE id = ? AND active = 1').bind(s.user_id).first());
  if (!user) throw new HttpError(401, 'Please log in', 'login');
  const row = await env.DB.prepare('SELECT * FROM companies WHERE id = ?').bind(user.company_id).first();
  const company = parseCompany(row);
  const now = nowMs(env);
  const access = accessState(company, localParts(company.timezone, now).date, env);
  if (!access.usable && !open.has(ctx.handler)) {
    throw new HttpError(402, access.state === 'off' ? 'This account is switched off. Please contact Marlon Tow.' : 'Your Marlon Tow plan payment is overdue, so the app is paused until it is paid.', 'account_locked');
  }
  if (bossOnly.has(ctx.handler) && user.role !== 'boss') throw new HttpError(403, 'Only the boss can do that', 'forbidden');
  ctx.user = user;
  ctx.company = company;
  ctx.access = access;
  // Note activity at most every 5 minutes.
  if (!user.last_seen_at || now - user.last_seen_at > 300000) {
    const t = env.DB.batch([
      env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(now, user.id),
      env.DB.prepare('UPDATE companies SET last_active_at = ? WHERE id = ?').bind(now, company.id),
    ]).catch(() => {});
    if (ctx.exec?.waitUntil) ctx.exec.waitUntil(t); else await t;
  }
}

async function handleApi(request, env, exec, url) {
  const m = api.match(request.method, url.pathname);
  if (!m) throw new HttpError(404, 'Not found', 'not_found');
  if (m.methodNotAllowed) throw new HttpError(405, 'Method not allowed', 'method');
  // Requests that change data must come from our own pages.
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
    if (spec.pound) await P.poundContext(ctx);
    if (spec.owner) {
      if (!(await readSession(env, request, 'owner'))) throw new HttpError(401, 'Owner login needed', 'owner_login');
    }
  }
  return handler(ctx);
}

// ---------- pages ----------
const PAGES = [
  [/^\/$/, '/index.html'],
  [/^\/app(\/.*)?$/, '/app.html'],
  [/^\/join\/[a-f0-9]{32,64}\/?$/, '/app.html'],
  [/^\/pound(\/[a-f0-9]{32,64})?\/?$/, '/pound.html'],
  [/^\/v\/[a-f0-9]{24}\/?$/, '/verify.html'],
  [/^\/owner\/?$/, '/owner.html'],
];

/**
 * The signed-in person's details (and the boss's dashboard) written into the app page, so a phone on weak signal
 * draws the app straight away instead of waiting for two more answers from the server. The page is never stored by
 * the browser (no-store), and the app's offline helper strips this out before keeping a copy.
 */
async function bootData(request, env, exec, url) {
  const get = async (path) => {
    const u = new URL(path, url.origin);
    const res = await handleApi(new Request(u, { headers: request.headers }), env, exec, u);
    return res.ok ? res.json() : null;
  };
  try {
    const me = await get('/api/me');
    if (!me) return null;
    const boot = { at: Date.now(), me };
    if (me.user.role === 'boss' && me.access?.usable) boot.dashboard = await get('/api/dashboard').catch(() => null);
    return boot;
  } catch {
    return null; // not signed in, or anything else: the app asks the server itself
  }
}

async function page(request, env, url, file, exec) {
  const res = await env.ASSETS.fetch(new Request(new URL(file, url.origin), { method: 'GET' }));
  if (!res.ok) return res;
  let html = await res.text();
  // Deployed: each page loads its one bundled, minified script instead of the script and its imports.
  for (const [src, bundled] of Object.entries(env.ASSETS.bundles || {})) {
    html = html.replace(`<script type="module" src="${src}"></script>`, `<script type="module" src="${bundled}"></script>`);
  }
  html = html.replaceAll('__APP_NAME__', APP_NAME).replaceAll('__COMPANY__', COMPANY)
    .replaceAll('__YEAR__', String(new Date(nowMs(env)).getUTCFullYear()));
  const bundles = env.ASSETS.bundles || {};
  if (file === '/index.html' && bundles['/app.js']) {
    // The front page fetches the app file quietly while the person types, so the app opens at once after log-in.
    html = html.replace('</head>', () => `<meta name="mt-app-bundle" content="${bundles['/app.js']}">\n</head>`);
  }
  if (file === '/app.html' && request.method === 'GET' && /^\/app\/?$/.test(url.pathname)) {
    const boot = await bootData(request, env, exec, url);
    if (boot) {
      const data = JSON.stringify(boot).replace(/</g, '\\u003c');
      html = html.replace('<script type="module"', () => `<script type="application/json" id="boot">${data}</script>\n<script type="module"`);
    }
  }
  const privatePage = /^\/(owner|pound|join|v)\b/.test(url.pathname);
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CSP,
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      ...(privatePage ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
    },
  });
}

function manifest(url) {
  const kind = url.searchParams.get('app') || 'app';
  const names = { app: APP_NAME, pound: `${APP_NAME} Pound`, owner: `${APP_NAME} Owner` };
  const starts = { app: '/app', pound: '/pound', owner: '/owner' };
  return json({
    name: names[kind] || APP_NAME,
    short_name: kind === 'app' ? APP_NAME : names[kind],
    description: 'Tow jobs, bills, receipts and pound checks on your phone.',
    start_url: starts[kind] || '/app',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0E1116',
    theme_color: '#0E1116',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [{ name: 'New tow', url: '/app#/new' }, { name: 'Yard', url: '/app#/yard' }],
  }, 200, { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=3600' });
}

export async function handleFetch(request, env, exec) {
  const url = new URL(request.url);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(request, env, exec, url);
    if (url.pathname === '/manifest.webmanifest') return manifest(url);
    const pdf = /^\/v\/([a-f0-9]{24})\/pdf$/.exec(url.pathname);
    if (pdf && request.method === 'GET') return await V.pdf({ request, env, url, params: { token: pdf[1] }, baseUrl: baseUrl(env, url) });
    if (request.method === 'GET' || request.method === 'HEAD') {
      for (const [re, file] of PAGES) if (re.test(url.pathname)) return await page(request, env, url, file, exec);
      const res = await env.ASSETS.fetch(request);
      if (res.status !== 404) {
        const h = new Headers(res.headers);
        h.set('x-content-type-options', 'nosniff');
        if (url.pathname === '/sw.js') { h.set('cache-control', 'no-cache'); h.set('service-worker-allowed', '/'); }
        return new Response(res.body, { status: res.status, headers: h });
      }
    }
    return new Response(`<!doctype html><meta name=viewport content="width=device-width"><title>Not found</title><body style="font-family:system-ui;padding:40px;background:#0E1116;color:#eee"><h1>Page not found</h1><p><a style="color:#F5A524" href="/">${escapeHtml(APP_NAME)}</a></p>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error(e?.stack || e);
    return json({ error: 'Something went wrong. Please try again.', code: 'server' }, 500);
  }
}

/** Once a day: remove expired sign-ins, old rate-limit counters and very old sync answers. Never touches jobs or receipts. */
export async function tidy(env) {
  const now = nowMs(env);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - 86400000),
    env.DB.prepare('DELETE FROM sync_ops WHERE created_at < ?').bind(now - 180 * 86400000),
  ]);
}

export default {
  fetch: handleFetch,
  scheduled: (event, env, exec) => exec.waitUntil(tidy(env)),
};

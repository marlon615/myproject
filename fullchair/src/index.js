// FullChair: booking app for anyone who works by appointment.
// M. D. Williams Enterprise. Cloudflare Worker + D1 + static assets.
import { Router } from './router.js';
import { accessState } from './lib/access.js';
import { readSession } from './lib/auth.js';
import { sendDueReminders } from './lib/reminders.js';
import { sendDueReceipts } from './lib/receipt.js';
import { localNow } from './lib/time.js';
import { APP_NAME, COMPANY, HttpError, escapeHtml, json, nowMs } from './lib/util.js';
import * as W from './api/worker.js';
import * as P from './api/public.js';
import * as O from './api/owner.js';
import { recordVisit } from './lib/visits.js';
import * as C from './api/connect.js';
import * as H from './api/webhooks.js';
import { billingWebhook } from './lib/checkout.js';
import { syncDueSubscriptions } from './lib/paypal.js';
import { aiFeatureHtml, demoVideoHtml, onTheWayHtml, planPriceText } from './lib/landing.js';

const api = new Router();
/** The route table, exported so tests can check that every call the pages make has a route. */
export { api as routes };
// Public
api.get('/api/public/:slug', P.profile);
api.get('/api/public/:slug/photo', P.photo);
api.get('/api/public/:slug/days', P.days);
api.get('/api/public/:slug/slots', P.slots);
api.post('/api/public/:slug/book', P.book);
api.get('/api/manage/:token', P.manage);
api.post('/api/manage/:token/cancel', P.cancel);
api.get('/api/manage/:token/ics', P.ics);
// Worker sign up / log in
api.post('/api/auth/signup', W.signup);
api.post('/api/visit', recordVisit);
api.post('/api/auth/login', W.login);
api.post('/api/auth/logout', W.logout);
// Worker (signed in). "open" routes still work when the account is switched off for non-payment.
const open = new Set();
const wr = (method, path, handler, { allowLocked = false } = {}) => {
  api[method](path, { worker: true, handler });
  if (allowLocked) open.add(handler);
};
wr('get', '/api/me', W.me, { allowLocked: true });
wr('patch', '/api/me', W.updateMe);
wr('put', '/api/me/photo', W.putPhoto);
wr('delete', '/api/me/photo', W.deletePhoto);
wr('post', '/api/me/password', W.changePassword, { allowLocked: true });
wr('get', '/api/billing', W.billing, { allowLocked: true });
wr('post', '/api/billing/checkout', W.checkout, { allowLocked: true });
wr('post', '/api/billing/paypal/stop', W.stopPaypal, { allowLocked: true });
wr('get', '/api/billing/paypal/buttons', W.paypalButtons, { allowLocked: true });
wr('post', '/api/billing/paypal/approved', W.paypalApproved, { allowLocked: true });
wr('get', '/api/notices', W.notices, { allowLocked: true });
wr('post', '/api/notices/:id/read', W.readNotice, { allowLocked: true });
wr('get', '/api/services', W.listServices);
wr('post', '/api/services', W.createService);
wr('post', '/api/services/order', W.reorderServices);
wr('patch', '/api/services/:id', W.updateService);
wr('delete', '/api/services/:id', W.deleteService);
wr('get', '/api/hours', W.getHours);
wr('put', '/api/hours', W.putHours);
wr('get', '/api/time-off', W.listTimeOff);
wr('post', '/api/time-off', W.addTimeOff);
wr('delete', '/api/time-off/:id', W.deleteTimeOff);
wr('get', '/api/today', W.todayView);
wr('get', '/api/pulse', W.pulse);
wr('post', '/api/appointments/seen', W.markSeen);
wr('get', '/api/slots', W.workerSlots);
wr('get', '/api/appointments', W.listAppts);
wr('post', '/api/appointments', W.createAppt);
wr('get', '/api/appointments/:id', W.getAppt);
wr('patch', '/api/appointments/:id', W.updateAppt);
wr('post', '/api/appointments/:id/status', W.setStatus);
wr('post', '/api/appointments/:id/pay', W.payAppt);
wr('post', '/api/appointments/:id/reminded', W.markReminded);
wr('get', '/api/appointments/:id/receipt', W.receipt);
wr('post', '/api/appointments/:id/receipt/send', W.sendReceipt);
wr('post', '/api/appointments/:id/receipt/opened', W.receiptOpened);
wr('delete', '/api/payments/:id', W.deletePayment);
wr('get', '/api/money', W.money);
wr('get', '/api/clients', W.listClients);
wr('post', '/api/clients', W.createClient);
wr('get', '/api/clients/:id', W.getClient);
wr('patch', '/api/clients/:id', W.updateClient);
wr('get', '/api/rebook', W.rebookList);
wr('post', '/api/rebook/:clientId/sent', W.rebookSent);
wr('get', '/api/stats', W.stats);
wr('get', '/api/channels', C.listChannels);
wr('post', '/api/channels/whatsapp', C.connectWhatsApp);
wr('post', '/api/channels/instagram/start', C.instagramStart);
wr('delete', '/api/channels/:kind', C.disconnect);
wr('get', '/api/ai/conversations', C.conversations);
wr('get', '/api/ai/conversations/:id/messages', C.messages);
wr('patch', '/api/ai/conversations/:id', C.updateConversation);
wr('post', '/api/ai/personal', C.addPersonal);
// Owner
api.post('/api/owner/login', O.login);
api.post('/api/owner/logout', O.logout);
const ow = (method, path, handler) => api[method](path, { owner: true, handler });
ow('get', '/api/owner/overview', O.overview);
ow('get', '/api/owner/workers/:id', O.workerDetail);
ow('post', '/api/owner/workers/:id/status', O.setStatus);
ow('post', '/api/owner/workers/:id/paid', O.markPaid);
ow('post', '/api/owner/workers/:id/plan', O.setPlan);
ow('post', '/api/owner/workers/:id/notice', O.sendNotice);
ow('post', '/api/owner/workers/:id/reset-password', O.resetPassword);
ow('delete', '/api/owner/payments/:id', O.undoPaid);
ow('patch', '/api/owner/plans/:id', O.updatePlan);
ow('get', '/api/owner/paypal', O.paypalGet);
ow('post', '/api/owner/paypal', O.paypalConnect);
ow('delete', '/api/owner/paypal', O.paypalDisconnect);
// Meta
api.get('/webhooks/meta', H.verify);
api.post('/webhooks/meta', H.receive);
api.get('/connect/instagram/callback', C.instagramCallback);
api.get('/connect/paypal/return', W.paypalReturn);
// Plan payments from the payment provider (switched on once a provider is connected).
api.post('/webhooks/billing/:provider', billingWebhook);

// PayPal's buttons (PayPal and Debit or Credit Card) on My plan and the owner's card check: PayPal's own script and
// windows are allowed on the barber app and the owner page only, with a fresh nonce for each page load, as PayPal
// asks in its CSP guide. Every other page keeps the strict policy.
const PAYPAL_HOSTS = 'https://*.paypal.com https://*.paypalobjects.com https://*.venmo.com';
const PAYPAL_PAGES = /^\/(app|owner)(\/|$|\.html$)/;
export function cspFor(pathname, nonce) {
  const pp = !!nonce && PAYPAL_PAGES.test(pathname);
  return [
    "default-src 'self'",
    `script-src 'self' https://connect.facebook.net${pp ? ` ${PAYPAL_HOSTS} 'nonce-${nonce}'` : ''}`,
    `style-src 'self' 'unsafe-inline'${pp ? ` ${PAYPAL_HOSTS}` : ''}`,
    "img-src 'self' data: https:",
    "media-src 'self' https:",
    `connect-src 'self' https://graph.facebook.com https://www.facebook.com${pp ? ` ${PAYPAL_HOSTS}` : ''}`,
    `frame-src https://www.facebook.com https://web.facebook.com https://business.facebook.com https://www.youtube-nocookie.com https://player.vimeo.com${pp ? ` ${PAYPAL_HOSTS}` : ''}`,
    ...(pp ? [`child-src ${PAYPAL_HOSTS}`] : []),
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}
const CSP = cspFor('/');

function baseUrl(env, url) {
  return (env.APP_URL || url.origin).replace(/\/+$/, '');
}

async function handleApi(request, env, exec, url) {
  const m = api.match(request.method, url.pathname);
  if (!m) throw new HttpError(404, 'Not found', 'not_found');
  if (m.methodNotAllowed) throw new HttpError(405, 'Method not allowed', 'method');
  // Requests that change data must come from our own pages (the webhook is signed instead).
  if (!['GET', 'HEAD'].includes(request.method) && url.pathname.startsWith('/api/')) {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && origin !== baseUrl(env, url)) throw new HttpError(403, 'Cross-site request refused', 'origin');
  }
  const ctx = { request, env, exec, url, params: m.params, baseUrl: baseUrl(env, url) };
  let handler = m.handler;
  if (typeof handler === 'object') {
    const spec = handler;
    handler = spec.handler;
    if (spec.worker) {
      const s = await readSession(env, request, 'worker');
      const worker = s && (await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(s.worker_id).first());
      if (!worker) throw new HttpError(401, 'Please log in', 'login');
      const today = localNow(worker.timezone, nowMs(env)).date;
      const access = accessState(worker, today, env);
      if (!access.usable && !open.has(handler)) throw new HttpError(402, access.state === 'off' ? 'This account is switched off.' : 'Your monthly payment is overdue, so the app is paused until it is paid.', 'account_locked');
      ctx.worker = worker;
      const t = W.touchActivity(env, worker).catch(() => {});
      if (exec?.waitUntil) exec.waitUntil(t); else await t;
    }
    if (spec.owner) {
      const s = await readSession(env, request, 'owner');
      if (!s) throw new HttpError(401, 'Owner login needed', 'owner_login');
    }
  }
  return handler(ctx);
}

// ---------- pages ----------
const PAGES = [
  [/^\/$/, '/index.html'],
  [/^\/app(\/.*)?$/, '/app.html'],
  [/^\/b\/[a-z0-9-]+\/?$/, '/book.html'],
  [/^\/c\/[a-f0-9]{32}\/?$/, '/book.html'],
  [/^\/owner\/?$/, '/owner.html'],
  [/^\/terms\/?$/, '/terms.html'],
  [/^\/privacy\/?$/, '/privacy.html'],
  // Search pages (scripts/seo-pages.cjs).
  [/^\/(barber-booking-app|hair-stylist-booking-app|nail-tech-booking-app|instagram-booking-link|appointment-booking-app)\/?$/, (m) => `/${m[1]}.html`],
];

async function page(request, env, url, file) {
  const res = await env.ASSETS.fetch(new Request(new URL(file, url.origin), { method: 'GET' }));
  if (!res.ok) return res;
  let html = await res.text();
  let title = APP_NAME;
  let desc = 'Book your next appointment in seconds.';
  const slug = /^\/b\/([a-z0-9-]+)/.exec(url.pathname)?.[1];
  if (slug) {
    const w = await env.DB.prepare('SELECT business_name, bio FROM workers WHERE slug = ?').bind(slug).first();
    if (w) { title = `Book with ${w.business_name}`; desc = w.bio || `Pick a time with ${w.business_name}. Only free times are shown.`; }
  }
  if (html.includes('__PLAN_PRICE__')) html = html.replaceAll('__PLAN_PRICE__', escapeHtml(await planPriceText(env)));
  if (html.includes('__DEMO_VIDEO__')) html = html.replaceAll('__DEMO_VIDEO__', demoVideoHtml(env.DEMO_VIDEO_URL));
  if (html.includes('__AI_FEATURE__')) html = html.replaceAll('__AI_FEATURE__', aiFeatureHtml(env));
  if (html.includes('__ON_THE_WAY__')) html = html.replaceAll('__ON_THE_WAY__', onTheWayHtml(env));
  html = html.replaceAll('__APP_NAME__', APP_NAME).replaceAll('__COMPANY__', COMPANY)
    .replaceAll('__PAGE_TITLE__', escapeHtml(title)).replaceAll('__PAGE_DESC__', escapeHtml(desc))
    .replaceAll('__YEAR__', String(new Date(nowMs(env)).getUTCFullYear()));
  const nonce = html.includes('__CSP_NONCE__') ? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))) : null;
  if (nonce) html = html.replaceAll('__CSP_NONCE__', nonce);
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': nonce ? cspFor(url.pathname, nonce) : CSP,
      'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin',
      ...(url.pathname.startsWith('/owner') ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
    },
  });
}

function manifest(url) {
  const app = url.searchParams.get('owner') ? false : true;
  return json({
    name: app ? APP_NAME : `${APP_NAME} Owner`,
    short_name: APP_NAME,
    description: `${APP_NAME}: your bookings, clients and money in one place.`,
    start_url: app ? '/app' : '/owner',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0B0B0D',
    theme_color: '#0B0B0D',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [{ name: 'Today', url: '/app#/today' }, { name: 'New booking', url: '/app#/new' }],
  }, 200, { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=3600' });
}

/**
 * Once FullChair has its own web address (APP_URL), pages opened on the old workers.dev address move there,
 * so clients never see it. API calls and webhooks keep working on both.
 */
function ownAddressRedirect(request, env, url) {
  if (!env.APP_URL || !['GET', 'HEAD'].includes(request.method)) return null;
  if (!url.hostname.endsWith('.workers.dev')) return null;
  let target;
  try { target = new URL(env.APP_URL); } catch { return null; }
  if (target.hostname === url.hostname || target.hostname.endsWith('.workers.dev')) return null;
  if (/^\/(api|webhooks|connect)\//.test(url.pathname) || url.pathname === '/health') return null;
  return Response.redirect(`${target.origin}${url.pathname}${url.search}`, 301);
}

export async function handleFetch(request, env, exec) {
  const url = new URL(request.url);
  try {
    const moved = ownAddressRedirect(request, env, url);
    if (moved) return moved;
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/webhooks/') || url.pathname.startsWith('/connect/')) {
      return await handleApi(request, env, exec, url);
    }
    if (url.pathname === '/manifest.webmanifest') return manifest(url);
    if (url.pathname === '/health') return json({ ok: true, app: APP_NAME });
    for (const [re, file] of PAGES) {
      const m = re.exec(url.pathname);
      if (m) return await page(request, env, url, typeof file === 'function' ? file(m) : file);
    }
    if (/\.html$/.test(url.pathname)) return Response.redirect(new URL('/', url.origin).toString(), 302);
    return env.ASSETS.fetch(request);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error('Unhandled error', url.pathname, e && e.stack);
    return json({ error: 'Something went wrong. Please try again.', code: 'server_error' }, 500);
  }
}

export async function handleScheduled(env) {
  const now = nowMs(env);
  const reminders = await sendDueReminders(env);
  const receipts = await sendDueReceipts(env).catch((e) => ({ error: e.message }));
  const paypal = await syncDueSubscriptions(env).catch((e) => ({ error: e.message }));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - 86400000),
    env.DB.prepare('DELETE FROM message_log WHERE created_at < ?').bind(now - 90 * 86400000),
  ]);
  return { reminders, receipts, paypal };
}

export default {
  fetch: (request, env, exec) => handleFetch(request, env, exec),
  scheduled: (event, env, exec) => exec.waitUntil(handleScheduled(env)),
};

// Kitora (working name): QR table menu with an AI chat menu, free-treat codes, bring-a-friend links,
// birthday texts, the owner dashboard and the kitchen screen. The Marlon Team, M. D. Williams Enterprise.
// Cloudflare Worker + D1 + static assets.
import { Router } from './router.js';
import { HttpError, json } from './lib/util.js';
import { dailyJobs } from './lib/loyalty.js';
import * as D from './api/diner.js';
import * as O from './api/owner.js';
import * as K from './api/kitchen.js';
import * as A from './api/admin.js';

const api = new Router();
export { api as routes };
// Diner (the table QR code)
api.get('/api/r/:slug/menu', D.menu);
api.post('/api/r/:slug/start', D.start);
api.post('/api/r/:slug/signup', D.signup);
api.post('/api/r/:slug/chat', D.chat);
api.post('/api/r/:slug/order', D.order);
api.get('/api/r/:slug/visit/:visit', D.visitState);
api.post('/api/r/:slug/bill', D.bill);
api.post('/api/r/:slug/rating', D.rating);
// Owner dashboard
api.get('/api/owner/overview', O.overview);
api.patch('/api/owner/restaurant', O.updateRestaurant);
api.get('/api/owner/menu', O.getMenu);
api.post('/api/owner/sections', O.addSection);
api.patch('/api/owner/sections/:id', O.updateSection);
api.delete('/api/owner/sections/:id', O.deleteSection);
api.post('/api/owner/dishes', O.addDish);
api.patch('/api/owner/dishes/:id', O.updateDish);
api.delete('/api/owner/dishes/:id', O.deleteDish);
api.post('/api/owner/offers', O.addOffer);
api.patch('/api/owner/offers/:id', O.updateOffer);
api.get('/api/owner/codes', O.listCodes);
api.post('/api/owner/codes/check', O.checkCode);
api.post('/api/owner/codes/:id/use', O.useCode);
api.get('/api/owner/customers', O.customers);
api.get('/api/owner/customers.csv', O.customersCsv);
api.get('/api/owner/ratings', O.ratings);
api.get('/api/owner/texts', O.texts);
api.get('/api/owner/bills', O.bills);
api.post('/api/owner/bills/:id/done', O.billDone);
api.get('/api/owner/orders', O.todaysOrders);
api.get('/api/owner/chats', O.chats);
// Kitchen screen
api.get('/api/kitchen/orders', K.orders);
api.post('/api/kitchen/orders/:id/status', K.setStatus);
// Marlon's own dashboard
api.get('/api/admin/restaurants', A.list);
api.post('/api/admin/restaurants', A.create);
api.post('/api/admin/restaurants/:id/keys', A.resetKeys);
api.post('/api/admin/restaurants/:id/status', A.setStatus);

const PAGES = [
  [/^\/$/, '/index.html'],
  [/^\/r\/[a-z0-9-]+(\/i\/[A-Za-z0-9_-]+)?\/?$/, '/diner.html'],
  [/^\/owner\/?$/, '/owner.html'],
  [/^\/kitchen\/?$/, '/kitchen.html'],
  [/^\/admin\/?$/, '/admin.html'],
];
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
function withHeaders(res, extra = {}) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries({ ...SECURITY, ...extra })) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

export async function handleFetch(req, env, ctx) {
  const url = new URL(req.url);
  const path = url.pathname;
  try {
    if (path.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const origin = req.headers.get('origin');
        if (origin && origin !== url.origin) throw new HttpError(403, 'Not allowed from another site.');
      }
      const m = api.match(req.method, path);
      if (!m) throw new HttpError(404, 'Not found.');
      if (m.methodNotAllowed) throw new HttpError(405, 'Not allowed.');
      return withHeaders(await m.handler(req, env, m.params, ctx));
    }
    for (const [re, file] of PAGES) {
      if (re.test(path)) {
        const res = await env.ASSETS.fetch(new Request(new URL(file, url.origin), req));
        return withHeaders(res, { 'cache-control': 'no-cache', 'content-type': 'text/html; charset=utf-8' });
      }
    }
    const res = await env.ASSETS.fetch(req);
    return withHeaders(res, path === '/sw.js' ? { 'cache-control': 'no-cache', 'service-worker-allowed': '/' } : {});
  } catch (e) {
    if (e instanceof HttpError) return withHeaders(json({ error: e.message, ...e.extra }, e.status));
    console.error(e);
    return withHeaders(json({ error: 'Something went wrong on our side. Please try again.' }, 500));
  }
}

export async function handleScheduled(env) {
  return dailyJobs(env);
}

export default {
  fetch: (req, env, ctx) => handleFetch(req, env, ctx),
  scheduled: (event, env, ctx) => ctx.waitUntil(handleScheduled(env)),
};

// Fuel (working name): fuel deliveries from the truck to the tank, with proof. The Marlon Team, M. D. Williams Enterprise.
// Cloudflare Worker + D1 + static files. The same handlers also run inside a web page for the demo (see public/demo.js).
import { Router } from './router.js';
import { HttpError, json, APP_NAME } from './lib/util.js';
import { d1Store } from './lib/store-d1.js';
import * as S from './api/station.js';
import * as O from './api/owner.js';
import * as R from './api/report.js';
import * as F from './api/fleet.js';
import * as A from './api/admin.js';
import * as G from './api/atg.js';
import { faqHtml } from './lib/site.js';

const api = new Router();
export { api as routes };
// Station manager
api.get('/api/station/state', S.state);
api.post('/api/station/sync', S.sync);
api.post('/api/station/photos', S.putPhoto);
api.post('/api/station/read', S.read);
api.patch('/api/station/profile', S.profile);
api.post('/api/station/atg-key', S.atgKey);
api.get('/api/photos/:id', S.getPhoto);
// Owner dashboard
api.get('/api/owner/data', O.data);
api.patch('/api/owner/account', O.update);
api.post('/api/owner/stations', O.addStation);
api.patch('/api/owner/stations/:id', O.updateStation);
api.post('/api/owner/stations/:id/link', O.stationLink);
api.post('/api/owner/alerts/:id/seen', O.alertSeen);
api.post('/api/owner/test-email', O.testEmail);
// Shareable delivery report
api.get('/api/report/:token', R.get);
api.get('/api/report/:token/photo/:id', R.photo);
// Fuel company and drivers (switched off per account until turned on)
api.get('/api/fleet/data', F.data);
api.post('/api/fleet/drivers', F.addDriver);
api.patch('/api/fleet/drivers/:id', F.updateDriver);
api.post('/api/fleet/drivers/:id/link', F.driverLink);
api.post('/api/fleet/orders/:id/assign', F.assign);
api.get('/api/driver/state', F.driverState);
api.post('/api/driver/trips', F.newTrip);
api.patch('/api/driver/trips/:id', F.updateTrip);
api.post('/api/driver/trips/:id/location', F.location);
api.post('/api/driver/photos', F.driverPhoto);
api.post('/api/driver/read', F.driverRead);
// Tank gauges
api.post('/api/atg/readings', G.readings);
// Website
api.post('/api/leads', A.addLead);
// Marlon's own dashboard
api.get('/api/admin/accounts', A.list);
api.post('/api/admin/accounts', A.create);
api.patch('/api/admin/accounts/:id', A.update);
api.post('/api/admin/accounts/:id/link', A.newLink);
api.get('/api/admin/accounts/:id/stations', A.stations);
api.post('/api/admin/link-supplier', A.linkSupplier);
api.get('/api/admin/leads', A.leads);

const PAGES = [
  [/^\/$/, '/public/index.html'],
  [/^\/(station|owner|fleet|driver|admin|demo)\/?$/, '/public/app.html'],
  [/^\/report\/[A-Za-z0-9_-]+\/?$/, '/public/report.html'],
];
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=(self)',
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob: https://*.tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
function withHeaders(res, extra = {}) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries({ ...SECURITY, ...extra })) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

export function envWithStore(env) {
  if (!env.STORE) env.STORE = d1Store(env.DB);
  return env;
}

export async function handleApi(req, env, ctx) {
  const url = new URL(req.url);
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.get('origin');
      if (origin && origin !== url.origin && !url.pathname.startsWith('/api/atg/')) throw new HttpError(403, 'Not allowed from another site.');
    }
    const m = api.match(req.method, url.pathname);
    if (!m) throw new HttpError(404, 'Not found.');
    if (m.methodNotAllowed) throw new HttpError(405, 'Not allowed.');
    return await m.handler(req, env, m.params, ctx);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on our side. Please try again.' }, 500);
  }
}

export async function handleFetch(req, env, ctx) {
  envWithStore(env);
  const url = new URL(req.url);
  const path = url.pathname;
  if (path.startsWith('/api/')) return withHeaders(await handleApi(req, env, ctx));
  for (const [re, file] of PAGES) {
    if (re.test(path)) {
      const res = await env.ASSETS.fetch(new Request(new URL(file, url.origin), req));
      const html = (await res.text()).replace('{{FAQ}}', () => faqHtml()).replaceAll('{{APP}}', APP_NAME);
      return withHeaders(new Response(html, { status: res.status }), { 'cache-control': 'no-cache', 'content-type': 'text/html; charset=utf-8' });
    }
  }
  const res = await env.ASSETS.fetch(req);
  return withHeaders(res, path === '/public/sw.js' ? { 'cache-control': 'no-cache', 'service-worker-allowed': '/' } : {});
}

export default { fetch: (req, env, ctx) => handleFetch(req, env, ctx) };

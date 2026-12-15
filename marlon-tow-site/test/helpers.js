// Test helpers: D1 on node:sqlite, the packed files, a stand-in Marlon Tow app (service binding) and a stand-in PayPal.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { handleFetch } from '../src/index.js';
import { ASSETS } from '../src/packed.js';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(join(root, 'migrations', f), 'utf8'));

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) {
    for (const a of args) if (a === undefined) throw new Error('D1_TYPE_ERROR: Type undefined is not supported');
    return new Stmt(this.db, this.sql, args.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v)));
  }
  _run() {
    const s = this.db.prepare(this.sql);
    if (/^\s*(select|with)\b/i.test(this.sql)) return { results: s.all(...this.args), success: true, meta: {} };
    const r = s.run(...this.args);
    return { results: [], success: true, meta: { changes: Number(r.changes) } };
  }
  async first(col) { const r = this.db.prepare(this.sql).get(...this.args) ?? null; return col ? (r ? r[col] : null) : r; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args), success: true }; }
  async run() { return this._run(); }
}

export function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const m of MIGRATIONS) db.exec(m);
  return {
    raw: db,
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => s._run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

const J = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

/** A stand-in for the Marlon Tow app's routes the site uses. Records every call. */
export function makeApp({ ownerKey = 'app-owner-key-0123456789', down = false } = {}) {
  const app = { calls: [], companies: new Map(), emails: new Set(), sessions: new Set() };
  app.fetch = async (req) => {
    if (down) throw new Error('connection refused');
    const url = new URL(req.url);
    const body = req.method === 'GET' ? null : await req.json().catch(() => null);
    const ownerOk = app.sessions.has((req.headers.get('cookie') || '').replace('mt_owner=', ''));
    app.calls.push({ method: req.method, path: url.pathname, body, ip: req.headers.get('cf-connecting-ip'), origin: req.headers.get('origin'), owner: ownerOk });
    if (url.pathname === '/api/countries') return J({ countries: [{ code: 'US', name: 'United States' }, { code: 'CA', name: 'Canada' }, { code: 'JM', name: 'Jamaica' }], default: 'US' });
    if (url.pathname === '/api/auth/signup') {
      if (!body?.password || body.password.length < 8) return J({ error: 'Password must be at least 8 characters', code: 'error' }, 400);
      if (app.emails.has(body.email)) return J({ error: 'That email already has an account. Log in instead.', code: 'email_taken' }, 409);
      app.emails.add(body.email);
      const id = 'co' + (app.companies.size + 1);
      app.companies.set(id, { id, ...body, plan_id: 'fleet', paid: [] });
      return J({ ok: true, company_id: id }, 201, { 'set-cookie': 'mt_session=user; Path=/' });
    }
    if (url.pathname === '/api/owner/login') {
      if (body?.key !== ownerKey) return J({ error: 'Wrong key', code: 'bad_key' }, 401);
      const t = 'sess' + app.sessions.size;
      app.sessions.add(t);
      return J({ ok: true }, 200, { 'set-cookie': `mt_owner=${t}; Path=/; HttpOnly; Secure; SameSite=Lax` });
    }
    if (url.pathname.startsWith('/api/owner/')) {
      if (!ownerOk) return J({ error: 'Owner login needed' }, 401);
      const m = /^\/api\/owner\/companies\/([^/]+)\/(plan|paid)$/.exec(url.pathname);
      if (m) {
        const c = app.companies.get(m[1]);
        if (!c) return J({ error: 'Company not found' }, 404);
        if (m[2] === 'plan') c.plan_id = body.plan_id; else c.paid.push(body);
        return J({ ok: true });
      }
      if (url.pathname === '/api/owner/overview') {
        return J({ companies: [...app.companies.values()].map((c) => ({ id: c.id, access: c.paid.length ? 'paid' : 'trial', trucks: 1, people: 1, jobs_30d: 3, last_active_at: 1 })) });
      }
    }
    return J({ error: 'Not found' }, 404);
  };
  return app;
}

/** A stand-in PayPal REST API. Swap globalThis.fetch while a test runs. */
export function makePaypal({ clientId = 'CLIENT_ID_live_0123456789abcdef', secret = 'SECRET_live_0123456789abcdef' } = {}) {
  const pp = { calls: [], subs: new Map(), sales: new Map(), plans: new Map(), webhooks: [], n: 0 };
  pp.fetch = async (input, init = {}) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (!/^api-m\.(sandbox\.)?paypal\.com$/.test(url.hostname)) throw new Error('unexpected fetch to ' + url.href);
    const text = await req.text();
    const body = text && req.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
    pp.calls.push({ method: req.method, path: url.pathname, body });
    if (url.pathname === '/v1/oauth2/token') {
      return req.headers.get('authorization') === 'Basic ' + btoa(`${clientId}:${secret}`) ? J({ access_token: 'tok', expires_in: 32400 }) : J({ error: 'invalid_client' }, 401);
    }
    if (req.headers.get('authorization') !== 'Bearer tok') return J({ name: 'AUTHENTICATION_FAILURE' }, 401);
    if (url.pathname === '/v1/catalogs/products') return J({ id: 'PROD-1' }, 201);
    if (url.pathname === '/v1/billing/plans') { const id = 'P-' + (++pp.n) + 'PLAN'; pp.plans.set(id, body); return J({ id }, 201); }
    if (url.pathname === '/v1/notifications/webhooks' && req.method === 'POST') { pp.webhooks.push(body); return J({ id: 'WH-1' }, 201); }
    if (url.pathname === '/v1/billing/subscriptions' && req.method === 'POST') {
      const id = 'I-SUB' + (++pp.n) + 'ABCDEF';
      pp.subs.set(id, { id, plan_id: body.plan_id, custom_id: body.custom_id, status: 'APPROVAL_PENDING', start_time: body.start_time });
      return J({ id, status: 'APPROVAL_PENDING', links: [{ rel: 'approve', href: `https://www.paypal.com/webapps/billing/subscriptions?ba_token=BA-${id}` }] }, 201);
    }
    let m = /^\/v1\/billing\/subscriptions\/([^/]+)$/.exec(url.pathname);
    if (m) { const s = pp.subs.get(m[1]); return s ? J({ ...s, billing_info: { next_billing_time: '2026-12-28T12:00:00Z' } }) : J({ name: 'RESOURCE_NOT_FOUND' }, 404); }
    m = /^\/v1\/payments\/sale\/([^/]+)$/.exec(url.pathname);
    if (m) { const s = pp.sales.get(m[1]); return s ? J(s) : J({ name: 'RESOURCE_NOT_FOUND' }, 404); }
    return J({ name: 'NOT_FOUND' }, 404);
  };
  return pp;
}

// Monday 14 December 2026, 10:00 in New York.
export const NOW = Date.UTC(2026, 11, 14, 15, 0);

export function makeEnv(extra = {}) {
  return {
    DB: makeDb(), ASSETS, APP: makeApp(), __now: NOW, APP_URL: 'https://marlon-tow.marlon615.workers.dev', SITE_URL: 'https://site.test',
    TRIAL_DAYS: '14', OWNER_TIMEZONE: 'America/Jamaica', OWNER_KEY: 'site-owner-key-0123456789', APP_OWNER_KEY: 'app-owner-key-0123456789',
    ...extra,
  };
}

/** Call the site like a browser would. Keeps cookies per client object. */
export async function call(env, method, path, { body, client, headers = {} } = {}) {
  const h = new Headers(headers);
  if (body !== undefined && !h.has('content-type')) h.set('content-type', 'application/json');
  if (client?.cookie) h.set('cookie', client.cookie);
  h.set('cf-connecting-ip', client?.ip || '10.0.0.1');
  const req = new Request('https://site.test' + path, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)), redirect: 'manual' });
  const res = await handleFetch(req, env, { waitUntil() {} });
  const sc = res.headers.get('set-cookie');
  if (client && sc) {
    const [pair] = sc.split(';');
    const i = pair.indexOf('=');
    client.cookie = pair.slice(i + 1) ? pair : '';
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

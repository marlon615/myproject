// Test helpers: a D1 database on node:sqlite, a fake static-assets binding, and a request helper.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { handleFetch, handleScheduled } from '../src/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(join(root, 'migrations', f), 'utf8'));

function toArg(v) {
  if (v === undefined) throw new Error('D1_TYPE_ERROR: Type undefined is not supported');
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}
const plain = (r) => (r ? { ...r } : r);

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args.map(toArg)); }
  _first() { return plain(this.db.prepare(this.sql).get(...this.args)) ?? null; }
  _all() { return { results: this.db.prepare(this.sql).all(...this.args).map(plain), success: true, meta: {} }; }
  _run() {
    const s = this.db.prepare(this.sql);
    if (/^\s*(select|with)\b/i.test(this.sql) || /\breturning\b/i.test(this.sql)) return { results: s.all(...this.args).map(plain), success: true, meta: { changes: 0 } };
    const r = s.run(...this.args);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async first(col) { const r = this._first(); return col ? (r ? r[col] : null) : r; }
  async all() { return this._all(); }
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
      try {
        const out = stmts.map((s) => s._run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    async exec(sql) { db.exec(sql); return { count: 1 }; },
  };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
const ASSETS = {
  async fetch(req) {
    const p = new URL(req.url).pathname;
    const file = join(root, 'public', p);
    if (!file.startsWith(join(root, 'public')) || !existsSync(file) || p.endsWith('/')) return new Response('Not found', { status: 404 });
    return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream' } });
  },
};

// Monday 14 December 2026, 08:00 in New York (UTC-5).
export const MONDAY_8AM = Date.UTC(2026, 11, 14, 13, 0);
export const HOUR = 3600000;
export const DAY = 86400000;

export function makeEnv(extra = {}) {
  return {
    DB: makeDb(), ASSETS, __now: MONDAY_8AM, APP_URL: 'https://fullchair.test',
    OWNER_KEY: 'owner-key-for-tests-0123456789', TRIAL_DAYS: '14', GRACE_DAYS: '3', OWNER_TIMEZONE: 'America/New_York',
    ...extra,
  };
}

/** Call the worker like a browser would. Keeps cookies per "client" object. */
export async function call(env, method, path, { body, client, headers = {} } = {}) {
  const h = new Headers(headers);
  if (body !== undefined && !h.has('content-type')) h.set('content-type', 'application/json');
  if (client?.cookie) h.set('cookie', client.cookie);
  h.set('cf-connecting-ip', client?.ip || '10.0.0.1');
  const req = new Request('https://fullchair.test' + path, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const pending = [];
  const res = await handleFetch(req, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  const setCookie = res.headers.get('set-cookie');
  if (client && setCookie) {
    const [pair] = setCookie.split(';');
    const [name, value] = pair.split('=');
    const jar = new Map((client.cookie || '').split('; ').filter(Boolean).map((c) => c.split('=')));
    if (value) jar.set(name, value); else jar.delete(name);
    client.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

/** The services typed on the sign-up screen in most tests (amounts kept from the first version of the tests). */
export const SIGNUP_SERVICES = [
  { name: 'Haircut', duration_min: 45, price_cents: 200000 },
  { name: 'Haircut and beard', duration_min: 60, price_cents: 280000 },
  { name: 'Beard trim', duration_min: 20, price_cents: 100000 },
  { name: 'Kids cut', duration_min: 30, price_cents: 150000 },
  { name: 'Lineup', duration_min: 15, price_cents: 80000 },
];

let n = 0;
/** Sign up a worker and return { client, worker }. New York is UTC-5 in December, like the times in these tests. */
export async function signup(env, over = {}) {
  n++;
  const client = { ip: `10.1.${n}.1` };
  const r = await call(env, 'POST', '/api/auth/signup', {
    client,
    body: {
      business_name: over.business_name || `Sharp Cuts ${n}`, email: over.email || `shop${n}@example.com`, phone: over.phone || `212555${String(1000 + n)}`,
      password: 'correct-horse-9', country: 'US', timezone: 'America/New_York', location: '12 Main Street, Brooklyn, NY', services: SIGNUP_SERVICES, ...over,
    },
  });
  if (r.status !== 201) throw new Error('signup failed ' + JSON.stringify(r.data));
  return { client, worker: r.data.worker };
}

export async function services(env, client) {
  return (await call(env, 'GET', '/api/services', { client })).data.services;
}

export function scheduled(env) {
  return handleScheduled(env);
}

/** Set a worker's fields directly in the database (for setting up a scene). */
export function setWorker(env, id, fields) {
  const keys = Object.keys(fields);
  env.DB.raw.prepare(`UPDATE workers SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
}

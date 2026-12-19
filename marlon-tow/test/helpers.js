// Test helpers: a D1 database on node:sqlite, fake R2 and static-assets bindings, and a request helper.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { handleFetch } from '../src/index.js';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(join(root, 'migrations', f), 'utf8'));

function toArg(v) {
  if (v === undefined) throw new Error('D1_TYPE_ERROR: Type undefined is not supported');
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return new Uint8Array(v); // D1 stores an ArrayBuffer as a BLOB
  return v;
}
// D1 hands a BLOB back as an array of numbers.
const plain = (r) => (r ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? Array.from(v) : v])) : r);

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

export function makeR2() {
  const store = new Map();
  return {
    store,
    async put(key, body, opts) { store.set(key, { body: new Uint8Array(body), type: opts?.httpMetadata?.contentType }); return {}; },
    async get(key) { const o = store.get(key); return o ? { body: o.body, httpMetadata: { contentType: o.type }, arrayBuffer: async () => o.body.slice().buffer } : null; }, // like R2: body, metadata, arrayBuffer()
    async delete(key) { store.delete(key); },
  };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
export const ASSETS = {
  async fetch(req) {
    const p = new URL(req.url).pathname;
    const file = join(root, 'public', p);
    if (!file.startsWith(join(root, 'public')) || !existsSync(file) || p.endsWith('/')) return new Response('Not found', { status: 404 });
    return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream' } });
  },
};

// Monday 14 December 2026, 10:00 in New York (UTC-5).
export const MONDAY_10AM = Date.UTC(2026, 11, 14, 15, 0);
export const HOUR = 3600000;
export const DAY = 86400000;

export function makeEnv(extra = {}) {
  return {
    DB: makeDb(), ASSETS, PHOTOS: makeR2(), __now: MONDAY_10AM, APP_URL: 'https://tow.test',
    OWNER_KEY: 'owner-key-for-tests-0123456789', TRIAL_DAYS: '14', GRACE_DAYS: '3', OWNER_TIMEZONE: 'America/Jamaica',
    ...extra,
  };
}

/** Call the worker like a browser would. Keeps cookies per "client" object. */
export async function call(env, method, path, { body, client, headers = {}, raw = false } = {}) {
  const h = new Headers(headers);
  if (body !== undefined && !h.has('content-type')) h.set('content-type', 'application/json');
  if (client?.cookie) h.set('cookie', client.cookie);
  h.set('cf-connecting-ip', client?.ip || '10.0.0.1');
  const payload = body === undefined ? undefined : (typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body));
  const req = new Request('https://tow.test' + path, { method, headers: h, body: payload });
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
  const data = raw ? new Uint8Array(await res.arrayBuffer()) : type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

let n = 0;
/** Sign up a wrecker company and return { client, me }. */
export async function signup(env, over = {}) {
  n++;
  const client = { ip: `10.1.${n}.1` };
  const r = await call(env, 'POST', '/api/auth/signup', {
    client,
    body: { company_name: `Ace Towing ${n}`, name: 'Pat Boss', email: `boss${n}@example.com`, password: 'correct-horse-9', country: 'US', timezone: 'America/New_York', ...over },
  });
  if (r.status !== 201) throw new Error('signup failed ' + JSON.stringify(r.data));
  const me = (await call(env, 'GET', '/api/me', { client })).data;
  return { client, me };
}

let opN = 0;
export const newId = (p = 'id') => `${p}${Date.now().toString(36)}${(++opN).toString(36)}xxxxxxxx`.slice(0, 32);

/** Send changes the way the phone does. Returns the results array. */
export async function sync(env, client, ...ops) {
  const r = await call(env, 'POST', '/api/sync', { client, body: { ops: ops.map((o) => ({ op_id: o.op_id || newId('op'), ...o })) } });
  if (r.status !== 200) throw new Error('sync failed ' + r.status + ' ' + JSON.stringify(r.data));
  return r.data.results;
}

/** Make a job and return it. */
export async function makeJob(env, client, data = {}) {
  const [r] = await sync(env, client, { kind: 'job.create', data: { id: newId('job'), type: 'impound', plate: 'ABC 123', pickup_location: '5th Ave and Main St', ...data } });
  if (!r.ok) throw new Error('job failed ' + r.error);
  return r.job;
}

export async function addPeople(env, client, body) {
  const r = await call(env, 'POST', '/api/users', { client, body });
  if (r.status !== 201) throw new Error('add user failed ' + JSON.stringify(r.data));
  const token = r.data.link.split('/join/')[1];
  const phone = { ip: '10.9.9.' + (++n % 250) };
  const j = await call(env, 'POST', '/api/auth/join', { client: phone, body: { token } });
  if (j.status !== 200) throw new Error('join failed ' + JSON.stringify(j.data));
  return { client: phone, id: r.data.id, token };
}

export function setRow(env, table, id, fields) {
  const keys = Object.keys(fields);
  env.DB.raw.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
}

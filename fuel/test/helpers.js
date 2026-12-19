// Test helpers: a D1 database on node:sqlite (or the in-memory store the demo uses), a static-files stand-in,
// and a request helper that calls the Worker like a phone would.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { handleFetch } from '../src/index.js';
import { memStore } from '../src/lib/store-mem.js';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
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
  async first(col) { const r = plain(this.db.prepare(this.sql).get(...this.args)) ?? null; return col ? (r ? r[col] : null) : r; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args).map(plain), success: true, meta: {} }; }
  async run() { const r = this.db.prepare(this.sql).run(...this.args); return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
}
export function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const m of MIGRATIONS) db.exec(m);
  return { raw: db, prepare: (sql) => new Stmt(db, sql), async exec(sql) { db.exec(sql); return { count: 1 }; } };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
// Only public/ and src/ are served (dev/build.mjs copies just those two into dist/).
const ignored = (p) => !/^\/(public|src)\//.test(p);
export const ASSETS = {
  async fetch(req) {
    const p = decodeURIComponent(new URL(req.url).pathname);
    const file = join(root, p);
    if (!file.startsWith(root) || ignored(p) || !existsSync(file) || statSync(file).isDirectory()) return new Response('Not found', { status: 404 });
    return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream' } });
  },
};

// Saturday 19 December 2026, 10:00 in New York.
export const NOW = Date.UTC(2026, 11, 19, 15, 0);
export const HOUR = 3600000, DAY = 86400000;

export function makeEnv({ store = 'd1', ...extra } = {}) {
  const env = { ASSETS, __now: NOW, APP_URL: 'https://fuel.test', ADMIN_KEY: 'admin-key-for-tests-0123456789', ...extra };
  if (store === 'mem') env.STORE = memStore(); else env.DB = makeDb();
  return env;
}

export async function call(env, method, path, { body, key, headers = {}, raw } = {}) {
  const h = new Headers(headers);
  if (body !== undefined && !h.has('content-type')) h.set('content-type', 'application/json');
  if (key) h.set('x-key', key);
  if (!h.has('cf-connecting-ip')) h.set('cf-connecting-ip', '10.0.0.1');
  const req = new Request('https://fuel.test' + path, { method, headers: h, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  const res = await handleFetch(req, env, { waitUntil() {} });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

// Small server helpers: errors, JSON replies, ids, hashing, input checks, rate limits and dates.

export class HttpError extends Error {
  constructor(status, message, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const bad = (msg, code = 'bad_request') => new HttpError(400, msg, code);

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

/** Tests pin the clock with env.__now. Never set in production. */
export const nowMs = (env) => (env && typeof env.__now === 'number' ? env.__now : Date.now());

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export function randomId(len = 20) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}
export const toHex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const randomToken = (bytes = 32) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));
export const sha256Hex = async (text) => toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function readJson(request) {
  if (!(request.headers.get('content-type') || '').includes('application/json')) throw bad('Expected JSON');
  const text = await request.text();
  if (text.length > 20000) throw bad('Too much data');
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    throw bad('Expected JSON');
  }
}

export function str(v, { field, required = false, max = 200 } = {}) {
  const s = v === undefined || v === null ? '' : String(v).trim();
  if (!s) {
    if (required) throw bad(`${field} is needed`);
    return null;
  }
  if (s.length > max) throw bad(`${field} is too long`);
  return s;
}

export function emailParam(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) || s.length > 200) throw bad('Enter a real email address', 'bad_email');
  return s;
}

export const clientIp = (request) => request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';

/** At most `limit` hits per key in each window. Returns false when over. */
export async function rateLimit(env, key, limit, windowMs) {
  const now = nowMs(env);
  const row = await env.DB.prepare('SELECT n, reset_at FROM rate WHERE key = ?').bind(key).first();
  if (!row || row.reset_at <= now) {
    await env.DB.prepare('INSERT OR REPLACE INTO rate (key, n, reset_at) VALUES (?, 1, ?)').bind(key, now + windowMs).run();
    return true;
  }
  if (row.n >= limit) return false;
  await env.DB.prepare('UPDATE rate SET n = n + 1 WHERE key = ?').bind(key).run();
  return true;
}

/** YYYY-MM-DD in a time zone. */
export function dateIn(tz, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const PLANS = [
  { id: 'solo', name: 'Solo', price_cents: 3900, trucks: '1 truck', max_trucks: 1 },
  { id: 'fleet', name: 'Fleet', price_cents: 9900, trucks: 'Up to 10 trucks', max_trucks: 10 },
  { id: 'enterprise', name: 'Enterprise', price_cents: 24900, trucks: 'Any number of trucks', max_trucks: null },
];
export const planById = (id) => PLANS.find((p) => p.id === id) || null;

export async function getSetting(env, key) {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r ? r.value : null;
}
export async function setSetting(env, key, value) {
  if (value === null || value === undefined) {
    await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
    return;
  }
  await env.DB.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').bind(key, String(value), nowMs(env)).run();
}

/** The website's own address, for PayPal's return links and the webhook. */
export function siteUrl(env, request) {
  if (env.SITE_URL) return env.SITE_URL.replace(/\/+$/, '');
  return new URL(request.url).origin;
}

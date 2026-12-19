// Server helpers: errors, responses, ids, hashing and input checks.

export class HttpError extends Error {
  constructor(status, message, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const bad = (msg, code = 'bad_request') => new HttpError(400, msg, code);
export const notFound = (msg = 'Not found') => new HttpError(404, msg, 'not_found');
export const forbidden = (msg = 'Only the boss can do that') => new HttpError(403, msg, 'forbidden');

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function nowMs(env) {
  // Tests pin the clock with env.__now. Never set in production.
  return env && typeof env.__now === 'number' ? env.__now : Date.now();
}

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export function randomId(len = 16) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export function randomToken(bytes = 32) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return toHex(b);
}

export function toHex(buf) {
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function readJson(request) {
  const type = request.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw bad('Expected JSON');
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw bad('Invalid JSON');
  }
}

/** Optional text: trimmed, empty becomes null, too long is refused. */
export function str(v, { field = 'Field', max = 200, required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${field} is required`);
    return null;
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw bad(`${field} must be text`);
  const s = String(v).trim();
  if (!s) {
    if (required) throw bad(`${field} is required`);
    return null;
  }
  if (s.length > max) throw bad(`${field} is too long`);
  return s;
}

export function int(v, { field = 'Number', min = -Infinity, max = Infinity, required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${field} is required`);
    return null;
  }
  const n = typeof v === 'string' ? Number(v) : v;
  if (!Number.isInteger(n)) throw bad(`${field} must be a whole number`);
  if (n < min || n > max) throw bad(`${field} is out of range`);
  return n;
}

export function num(v, { field = 'Number', min = -Infinity, max = Infinity } = {}) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw bad(`${field} must be a number`);
  if (n < min || n > max) throw bad(`${field} is out of range`);
  return n;
}

export function bool(v) {
  return v === true || v === 1 || v === '1' || v === 'true';
}

export function emailParam(v) {
  const s = str(v, { field: 'Email', required: true, max: 160 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) throw bad('Enter a valid email');
  return s;
}

/** A time in ms sent by a phone. Phones can be a little off, so allow up to a day ahead and 60 days back. */
export function timeParam(v, now, field = 'Time') {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad(`${field} is not a time`);
  if (n > now + 86400000) throw bad(`${field} is in the future`);
  if (n < now - 60 * 86400000) throw bad(`${field} is more than 60 days ago`);
  return Math.round(n);
}

export function idParam(v, field = 'Id') {
  const s = String(v || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(s)) throw bad(`${field} is not valid`);
  return s;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

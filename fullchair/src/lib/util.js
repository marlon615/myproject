// Shared helpers: ids, responses, validation, phone numbers, money.

export const APP_NAME = 'FullChair';
export const COMPANY = 'M. D. Williams Enterprise';

export class HttpError extends Error {
  constructor(status, message, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const bad = (msg, code = 'bad_request') => new HttpError(400, msg, code);
export const notFound = (msg = 'Not found') => new HttpError(404, msg, 'not_found');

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

// ---- validation ----
export function str(v, { field, min = 0, max = 200, required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${field} is required`);
    return null;
  }
  if (typeof v !== 'string') throw bad(`${field} must be text`);
  const s = v.trim();
  if (required && !s) throw bad(`${field} is required`);
  if (s.length < min) throw bad(`${field} is too short`);
  if (s.length > max) throw bad(`${field} is too long`);
  return s;
}

export function int(v, { field, min = -Infinity, max = Infinity, required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${field} is required`);
    return null;
  }
  const n = typeof v === 'string' ? Number(v) : v;
  if (!Number.isInteger(n)) throw bad(`${field} must be a whole number`);
  if (n < min || n > max) throw bad(`${field} is out of range`);
  return n;
}

export function bool(v) {
  return v === true || v === 1 || v === '1' || v === 'true';
}

export function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function dateParam(v, field = 'date') {
  if (!isDate(v)) throw bad(`${field} must be a date like 2026-12-31`);
  return v;
}

export function emailParam(v) {
  const s = str(v, { field: 'Email', required: true, max: 160 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) throw bad('Enter a valid email');
  return s;
}

// Phone numbers are stored as digits with country code, no plus sign (E.164 without "+").
// Jamaica: 7-digit local numbers get 1876; 10-digit NANP numbers get a leading 1.
export function normalizePhone(v, defaultArea = '876') {
  if (v === undefined || v === null) return null;
  let d = String(v).replace(/[^\d]/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 7) d = '1' + defaultArea + d;
  else if (d.length === 10) d = '1' + d;
  if (d.length < 8 || d.length > 15) return null;
  return d;
}

export function phoneParam(v, field = 'Phone') {
  const p = normalizePhone(v);
  if (!p) throw bad(`Enter a valid ${field.toLowerCase()} number`);
  return p;
}

export function formatPhone(p) {
  if (!p) return '';
  if (p.length === 11 && p.startsWith('1')) return `+1 (${p.slice(1, 4)}) ${p.slice(4, 7)}-${p.slice(7)}`;
  return '+' + p;
}

export function waLink(phone, text) {
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

export function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

const MONEY_SYMBOL = { JMD: 'J$', USD: 'US$', CAD: 'C$', GBP: '£', EUR: '€', TTD: 'TT$', BBD: 'Bds$', XCD: 'EC$' };
export function formatMoney(cents, currency = 'JMD') {
  const v = (cents || 0) / 100;
  const symbol = MONEY_SYMBOL[currency] || currency + ' ';
  return symbol + v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Shared helpers: ids, responses, validation, phone numbers, money.
import { CURRENCY_SYMBOL, DEFAULT_COUNTRY, country, normalizePhone } from '../../public/countries.js';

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
// The rules for each country live in public/countries.js, shared with the pages.
export { normalizePhone };

export function phoneParam(v, field = 'Phone', countryCode = DEFAULT_COUNTRY) {
  const p = normalizePhone(v, countryCode);
  if (!p) {
    const c = country(countryCode);
    const hint = c.dial === '1' ? 'a 10-digit number' : 'the full number';
    throw bad(`Enter a valid ${field.toLowerCase()} number: ${hint}, or start with + and the country code`);
  }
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

export function formatMoney(cents, currency = 'USD') {
  const v = (cents || 0) / 100;
  const symbol = CURRENCY_SYMBOL[currency] || currency + ' ';
  return symbol + v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** The FullChair plan price, always written with US$ so it is clear in every country. */
export function planPrice(cents, currency = 'USD') {
  const v = (cents || 0) / 100;
  const n = v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  return currency === 'USD' ? `US$${n}` : formatMoney(cents, currency);
}

/** A text-message link that opens the phone's own Messages app with the text ready (works on iPhone and Android). */
export function smsLink(phone, text) {
  return `sms:+${phone}?&body=${encodeURIComponent(text)}`;
}

/** The cancel rule in words, the same everywhere the client sees it. */
export function cancelRuleText(hours) {
  const h = Number(hours) || 0;
  if (h <= 0) return 'You can cancel online any time before your appointment.';
  return `You can cancel online up to ${h} hour${h === 1 ? '' : 's'} before your appointment.`;
}

/** A map link for the shop address (opens Google Maps, or the phone's maps app). */
export function mapsLink(address) {
  const a = String(address || '').trim();
  return a ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}` : null;
}

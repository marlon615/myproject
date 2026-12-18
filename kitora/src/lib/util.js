// Small helpers shared by the whole worker.
export const APP_NAME = 'Kitora'; // working name, change here (and in public/shared/brand.js)
export const COMPANY = 'The Marlon Team, M. D. Williams Enterprise';
export const DAY = 86400000;

export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

export const nowMs = (env) => (env && env.__now) || Date.now();

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}

export async function readJson(req) {
  if (!req.body) return {};
  try { return (await req.json()) || {}; } catch { throw new HttpError(400, 'That request could not be read.'); }
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Trimmed text, cut to a maximum length. Missing values become ''. */
export function clean(v, max = 200) {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
export function cleanLong(v, max = 1000) {
  return String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

export function randomToken(bytes = 24) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// No 0/O, 1/I/L, so a code read out loud or typed from a screen can't be mixed up.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function randomCode(len = 6) {
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  const s = [...a].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return s.slice(0, 3) + '-' + s.slice(3);
}
export const prettyCode = (c) => { const n = String(c).replace(/-/g, ''); return n.slice(0, 3) + '-' + n.slice(3); };

export async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Equal-time string compare for keys. */
export function sameKey(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

export function slugify(s) {
  return clean(s, 60).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'restaurant';
}

/** Phone numbers: digits only, 10 to 15 long. A 10-digit number gets the +1 country code. */
export function cleanPhone(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length >= 11 && d.length <= 15) return '+' + d;
  return null;
}
export const cleanEmail = (v) => { const e = clean(v, 120).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : null; };

/** The restaurant's local calendar date for a moment, as { y, m, d } plus 'YYYY-MM-DD'. */
export function localDate(ms, tz = 'America/New_York') {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const y = get('year'), m = get('month'), d = get('day');
  return { y, m, d, iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
}

/** Whole days from local date a to local date b (both 'YYYY-MM-DD'). */
export function daysBetween(aIso, bIso) {
  return Math.round((Date.parse(bIso + 'T00:00:00Z') - Date.parse(aIso + 'T00:00:00Z')) / DAY);
}

/** Days from today (local) until the next birthday (0 = today). Feb 29 counts as Feb 28 in other years. */
export function daysToBirthday(todayIso, month, day) {
  const y = Number(todayIso.slice(0, 4));
  const iso = (yy) => {
    let dd = day;
    const leap = (yy % 4 === 0 && yy % 100 !== 0) || yy % 400 === 0;
    if (month === 2 && day === 29 && !leap) dd = 28;
    return `${yy}-${String(month).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  };
  let n = daysBetween(todayIso, iso(y));
  if (n < 0) n = daysBetween(todayIso, iso(y + 1));
  return n;
}

export const money = (cents) => '$' + (Number(cents || 0) / 100).toFixed(2);

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function fmtDate(ms, tz) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz || 'America/New_York', month: 'long', day: 'numeric' }).format(new Date(ms));
}

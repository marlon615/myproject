// Small shared helpers for the Greetwell Desk Worker: ids, hashing, passwords, signatures, text cleaning and time zones.

export const enc = new TextEncoder();
export const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
export const randomHex = (bytes = 16) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
export const newId = (prefix) => `${prefix}_${randomHex(10)}`;
export const sha256 = async (text) => hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
export const nowISO = () => new Date().toISOString();
export const b64ToBytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const bytesToB64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };

/** Plain text, one line or many, trimmed and capped (strips control characters). */
export function clean(v, max = 500, { multiline = false } = {}) {
  let s = String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  s = multiline ? s.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n") : s.replace(/\s+/g, " ");
  return s.trim().slice(0, max);
}
export const cleanEmail = (v) => { const s = clean(v, 200).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? s : ""; };
/** A US phone number in E.164 (+1XXXXXXXXXX), or "" if it isn't one. */
export function usPhone(v) {
  const d = String(v ?? "").replace(/\D/g, "");
  const ten = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? `+1${ten}` : "";
}
export const prettyPhone = (e164) => { const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164 || ""); return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164 || ""; };
export const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ── Passwords (PBKDF2-SHA-256; Workers allow up to 100,000 iterations) ───────────────────────────────────────────
const PBKDF2_ITER = 100000;
export async function hashPassword(password, saltHex = randomHex(16)) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(saltHex), iterations: PBKDF2_ITER }, key, 256);
  return { salt: saltHex, hash: hex(bits) };
}
export async function checkPassword(password, saltHex, hashHex) {
  const { hash } = await hashPassword(password, saltHex);
  return timingSafeEqual(hash, hashHex);
}
export function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ── Webhook signatures ─────────────────────────────────────────────────────────────────────────────────────────
/** Telnyx: Ed25519 over `${timestamp}|${rawBody}` (headers telnyx-signature-ed25519, telnyx-timestamp; 5 min). */
export async function verifyTelnyx(rawBody, headers, publicKeyB64, nowSec = Math.floor(Date.now() / 1000)) {
  const sig = headers.get("telnyx-signature-ed25519"), ts = headers.get("telnyx-timestamp");
  if (!publicKeyB64 || !sig || !ts || !/^\d+$/.test(ts) || Math.abs(nowSec - Number(ts)) > 300) return false;
  try {
    const key = await crypto.subtle.importKey("raw", b64ToBytes(publicKeyB64), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, b64ToBytes(sig), enc.encode(`${ts}|${rawBody}`));
  } catch { return false; }
}
/** Stripe: header `t=…,v1=…`, HMAC-SHA256 over `${t}.${rawBody}` with the endpoint secret (5 min tolerance). */
export async function verifyStripe(rawBody, header, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")).filter((p) => p.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const sigs = header.split(",").map((p) => p.trim()).filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!parts.t || !sigs.length || Math.abs(nowSec - Number(parts.t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${parts.t}.${rawBody}`)));
  return sigs.some((s) => timingSafeEqual(s, expected));
}

// ── Time zones (the church's own, for service hours and meeting times) ─────────────────────────────────────────
export const US_TIME_ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "America/Puerto_Rico"];
export const validZone = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };
/** The zone's offset from UTC at `ms`, in ms (e.g. New York in winter → −5 h). */
export function zoneOffset(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(ms)).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
/** "2026-11-24" + "10:30" in the church's zone → UTC ms (correct across daylight-saving changes). */
export function wallToUtc(dateStr, hhmm, tz) {
  const [y, m, d] = dateStr.split("-").map(Number), [hh, mm] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - zoneOffset(guess, tz);
  return guess - zoneOffset(first, tz);
}
/** The church's local date ("YYYY-MM-DD") and weekday (0 = Sunday) at `ms`. */
export function localDate(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" })
    .formatToParts(new Date(ms)).filter((x) => x.type !== "literal").map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}
export const sayTime = (ms, tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
export const shortTime = (ms, tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
export const monthKey = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 7);

// ── Plans ───────────────────────────────────────────────────────────────────────────────────────────────────────
export const PLANS = {
  solo: { id: "solo", name: "Solo Pastor", priceCents: 4900, minutes: 200, envPrice: "STRIPE_PRICE_SOLO" },
  church: { id: "church", name: "Church", priceCents: 14900, minutes: 1000, envPrice: "STRIPE_PRICE_CHURCH" },
  large: { id: "large", name: "Large Church", priceCents: 34900, minutes: 3000, envPrice: "STRIPE_PRICE_LARGE" },
};
export const TRIAL_DAYS = 14;
export const TERMS_VERSION = "2026-11-22";

/** A church's settings, with every field present (defaults for anything not set yet). */
export function withDefaults(s = {}) {
  return {
    name: s.name || "", pastorName: s.pastorName || "", pastorTitle: s.pastorTitle || "Pastor", denomination: s.denomination || "",
    address: s.address || "", parking: s.parking || "", officePhone: s.officePhone || "", website: s.website || "", email: s.email || "",
    serviceTimes: Array.isArray(s.serviceTimes) ? s.serviceTimes : [], events: Array.isArray(s.events) ? s.events : [],
    firstVisit: s.firstVisit || "", kids: s.kids || "", accessibility: s.accessibility || "", giving: s.giving || "",
    faqs: Array.isArray(s.faqs) ? s.faqs : [], extraInfo: s.extraInfo || "",
    greeting: s.greeting || "", timezone: validZone(s.timezone || "") ? s.timezone : "America/New_York",
    notify: { emails: s.notify?.emails || [], sms: s.notify?.sms || [], urgentSms: s.notify?.urgentSms || [] },
    booking: { enabled: s.booking?.enabled ?? true, lengthMin: s.booking?.lengthMin || 30, leadHours: s.booking?.leadHours ?? 24, daysAhead: s.booking?.daysAhead || 14,
      location: s.booking?.location || "", hours: Array.isArray(s.booking?.hours) ? s.booking.hours : [{ day: 2, start: "10:00", end: "15:00" }, { day: 4, start: "10:00", end: "15:00" }] },
    voice: s.voice || "AWS.Polly.Joanna-Neural", retentionDays: s.retentionDays || 365, areaCode: s.areaCode || "",
  };
}

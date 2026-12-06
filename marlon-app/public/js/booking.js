/**
 * Marlon Rentals booking link: the rules and words with no screen code. The Worker, the public booking page (/book) and
 * the owner dashboard all use this one file, so they can never disagree.
 *
 *   A booking: { id, ref, day: "YYYY-MM-DD", dayTo: last day (same as day for one day), status: "new" | "accepted" | "cancelled", name, phone, email,
 *                lines: [{ item, name, qty, priceCents }], created, decidedAt }
 *   "new" and "accepted" bookings hold their items for that day; a cancelled one frees them.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const KEY = /^[0-9a-f]{32}$/;
export const MAX_LINES = 50, MAX_QTY = 1000, MAX_ITEM_QTY = 10000, MAX_DAYS = 31; // a booking runs 1 to 31 days
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[A-Za-z]{2,}$/;

const realDay = (d) => { if (!DAY.test(d || "")) return false; const t = new Date(`${d}T12:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };
/** "Saturday 12 Dec 2026" */
export function bookingDayText(d) {
  if (!realDay(d)) return "";
  const t = new Date(`${d}T12:00:00Z`);
  return `${DAYS[t.getUTCDay()]} ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()}`;
}
/** The days a booking runs: "Saturday 12 Dec 2026", or "Sat 12 Dec – Mon 14 Dec 2026" for more than one day. */
export function bookingWhenText(k) {
  const from = k?.day, to = k?.dayTo && k.dayTo > from ? k.dayTo : null;
  if (!to) return bookingDayText(from);
  const a = bookingDayText(from).split(" "), b = bookingDayText(to).split(" ");
  if (a.length < 4 || b.length < 4) return bookingDayText(from);
  return `${a[0].slice(0, 3)} ${a[1]} ${a[2]}${a[3] !== b[3] ? ` ${a[3]}` : ""} – ${b[0].slice(0, 3)} ${b[1]} ${b[2]} ${b[3]}`;
}
/** The days from `from` to `to` (both included), at most MAX_DAYS. */
export function daysOf(from, to = from) {
  const out = [];
  if (!realDay(from)) return out;
  const end = realDay(to) && to >= from ? to : from;
  for (let t = new Date(`${from}T12:00:00Z`); out.length < MAX_DAYS; t.setUTCDate(t.getUTCDate() + 1)) {
    const d = t.toISOString().slice(0, 10);
    if (d > end) break;
    out.push(d);
  }
  return out;
}
export const linesText = (lines) => (lines || []).map((l) => `${l.qty} × ${l.name}`).join(", ");
export const STATUS_TEXT = Object.freeze({ new: "Waiting for the company to accept", accepted: "Accepted", cancelled: "Cancelled" });

/** What a customer sends from the booking page, checked. → { booking } | { error, field } */
export function cleanBooking(raw) {
  const b = raw && typeof raw === "object" ? raw : {};
  const name = String(b.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const phone = String(b.phone ?? "").replace(/\s+/g, " ").trim();
  const email = String(b.email ?? "").trim();
  const day = String(b.day ?? "");
  if (!realDay(day)) return { error: "Choose the date.", field: "day" };
  const dayTo = b.dayTo === undefined || b.dayTo === null || b.dayTo === "" ? day : String(b.dayTo);
  if (!realDay(dayTo) || dayTo < day) return { error: "The last day can't be before the first day.", field: "dayTo" };
  if (daysOf(day, dayTo).slice(-1)[0] !== dayTo) return { error: `A booking can be up to ${MAX_DAYS} days.`, field: "dayTo" };
  const lines = [];
  for (const l of Array.isArray(b.lines) ? b.lines.slice(0, MAX_LINES) : []) {
    const item = typeof l?.item === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(l.item) ? l.item : null;
    const qty = Number(l?.qty);
    if (!item || !Number.isInteger(qty) || qty < 0 || qty > MAX_QTY) return { error: "Check how many of each item.", field: "items" };
    if (qty > 0) lines.push({ item, qty });
  }
  if (!lines.length) return { error: "Choose at least one item and how many.", field: "items" };
  if (!name) return { error: "Type your name.", field: "name" };
  const digits = phone.replace(/^00/, "").replace(/\D/g, "");
  if (!phone || /[^\d\s+().-]/.test(phone) || digits.length < 7 || digits.length > 15) return { error: "Type your phone number (digits only, at least 7).", field: "phone" };
  if (!email || email.length > 120 || !EMAIL.test(email)) return { error: "Type your email, e.g. name@example.com.", field: "email" };
  return { booking: { day, dayTo, lines, name, phone: phone.slice(0, 40), email } };
}

/** An item the owner can be booked for: name, price per day (optional) and how many they have. → { item } | { error } */
export function cleanBookItem(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const name = String(r.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return { error: "Type the item's name." };
  const qty = Number(r.qty);
  if (!Number.isInteger(qty) || qty < 0 || qty > MAX_ITEM_QTY) return { error: "Type how many you have (a whole number)." };
  let priceCents = null;
  const p = String(r.price ?? "").replace(/[$,\s]/g, "");
  if (p !== "") {
    if (!/^\d+(\.\d{1,2})?$/.test(p) || Number(p) > 1e7) return { error: "Type the price per day as a number, e.g. 25 or 25.00 (or leave it empty)." };
    priceCents = Math.round(Number(p) * 100);
  }
  const id = typeof r.id === "string" && /^bi_[0-9a-f]{16}$/.test(r.id) ? r.id : null;
  return { item: { id, name, qty, priceCents } };
}

/** The confirmation the customer gets when the owner accepts or cancels: a text or email, the same words either way. */
export function bookingMessage(company, k, origin = "") {
  const when = bookingWhenText(k), what = linesText(k.lines);
  const look = origin && k.ref ? `\n\nYour booking: ${origin.replace(/\/$/, "")}/book?r=${k.ref}` : "";
  if (k.status === "accepted") {
    return { subject: `${company}: your booking for ${when} is confirmed`,
      text: `Hello ${k.name}, your booking with ${company} for ${when} is confirmed: ${what}. Thank you!${look}` };
  }
  return { subject: `${company}: your booking for ${when} is cancelled`,
    text: `Hello ${k.name}, sorry, ${company} can't take your booking for ${when} (${what}), so it has been cancelled. Please contact ${company} if you have any questions.${look}` };
}

/** The phone number as digits for WhatsApp and text links ("+1 876…" → "1876…"). */
export const phoneDigits = (phone) => String(phone || "").trim().replace(/^00/, "").replace(/\D/g, "");
/** For WhatsApp (it needs the country code): typed with + or 00 → as given; a 10-digit local number (Jamaica and the rest
 *  of the +1 area, e.g. 876 555 0123) → 1 in front; anything else as typed. */
export const waNumber = (phone) => { const t = String(phone || "").trim(), d = phoneDigits(t); return /^(\+|00)/.test(t) ? d : d.length === 10 ? `1${d}` : d; };
/** For a text message: the number as the customer typed it (the phone's Messages app understands local numbers). */
export const smsNumber = (phone) => String(phone || "").trim().replace(/^00/, "+").replace(/[^\d+]/g, "");

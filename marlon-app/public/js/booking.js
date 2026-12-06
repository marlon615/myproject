/**
 * Marlon Rentals booking link: the rules and words with no screen code. The Worker, the public booking page (/book) and
 * the owner dashboard all use this one file, so they can never disagree.
 *
 *   A booking: { id, ref, day: "YYYY-MM-DD", status: "new" | "accepted" | "cancelled", name, phone, email,
 *                lines: [{ item, name, qty, priceCents }], created, decidedAt }
 *   "new" and "accepted" bookings hold their items for that day; a cancelled one frees them.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const KEY = /^[0-9a-f]{32}$/;
export const MAX_LINES = 50, MAX_QTY = 1000, MAX_ITEM_QTY = 10000;
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[A-Za-z]{2,}$/;

const realDay = (d) => { if (!DAY.test(d || "")) return false; const t = new Date(`${d}T12:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };
/** "Saturday 12 Dec 2026" */
export function bookingDayText(d) {
  if (!realDay(d)) return "";
  const t = new Date(`${d}T12:00:00Z`);
  return `${DAYS[t.getUTCDay()]} ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()}`;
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
  return { booking: { day, lines, name, phone: phone.slice(0, 40), email } };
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
  const when = bookingDayText(k.day), what = linesText(k.lines);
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

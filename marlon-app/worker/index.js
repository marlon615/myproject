/**
 * Marlon (the sellable copy): serves the offline invoice app from files packed into this Worker
 * (see scripts/build-worker.cjs) — "/" → index.html, "/v" → v.html, "/x.html" redirects to "/x", _headers rules
 * applied, ETag revalidation, friendly 404 page.
 *
 * Every business's data stays on its own phone. The only thing this Worker keeps is anonymous counts for the
 * maker's console (/console): which kinds of things happened on which day, and a random id per phone — no names,
 * customers, products, prices or amounts. Stored in one Durable Object (SQLite).
 *
 *   POST /api/ping            { device, events: [{ kind, day }] }          anonymous counts from the app
 *   GET  /api/console/state   { claimed }                                  has the maker set a passcode yet?
 *   POST /api/console/claim   { passcode } → { token }                     first visit only: sets the passcode
 *   POST /api/console/login   { passcode } → { token }                     5 wrong tries per 15 minutes, then wait
 *   GET  /api/console/stats   (Authorization: Bearer token) → the counts
 *   POST /api/console/logout
 *
 * Personal links (each buyer gets one; it works on up to the number of phones they paid for):
 *   POST /api/activate        { key, device } → { ok } | 403 { ok:false, reason: "full"|"off"|"unknown", contact }
 *   POST /api/check           { key, device } → the same, for a phone that's already active (switch-offs reach it here)
 *   GET  /api/contact         → { contact }   what blocked phones are told
 *   GET  /api/console/buyers  (Bearer) → { buyers: [...with devices], totalCents, contact }
 *   POST /api/console/buyers  (Bearer) { name, devices, amount } → { buyer, link }
 *   POST /api/console/buyer-off  (Bearer) { id, off }        switch a whole buyer off / on again
 *   POST /api/console/device-off (Bearer) { id, device, off } switch one phone off / on again (frees / takes a place)
 *   POST /api/console/contact    (Bearer) { contact }
 *
 * Marlon Pro (switched on per company in the console): $25 per rep per month, minus the automatic team discount for
 * that many reps (public/js/pricing.js, the same table as plain Marlon), minus any special deal % on top:
 *   POST /api/console/pro        (Bearer) { id, pro, reps, discountPct, startDate }   Pro on/off, the company's reps, the
 *                                special deal; switching Pro on also saves a payment notice (returned as { notice })
 *   POST /api/console/pro-notice (Bearer) { id, startDate }   a new payment notice at today's price (kept in the record)
 *   POST /api/console/buyer-contact (Bearer) { id, phone, email }  the buyer's phone (with country code) and email, which
 *                                fill in WhatsApp and email for payment notices
 *   POST /api/console/buyer-update  (Bearer) { id, name, phone, email, pro, reps, discountPct, startDate }  the customer's
 *                                edit page: everything is checked first, then saved together → { buyer, notice }
 *   /api/activate and /api/check also answer { pro } so phones show Pro features (remembered for offline)
 *   POST /api/team/sync          also takes { credits: [...] }: a rep's credit notes (returns) go to the boss too
 *   POST /api/pro/shelf          { key, device, image, mime, products } → { found, unknown } (Google Gemini); 20 per rep per day
 *   GET  /api/boss/data          also answers { pro, credits, orders } (orders: Marlon Pro shelf orders, without signatures)
 *   POST /api/team/sync          also takes { orders: [...] } (Pro only): shelf orders; the orderer's name and signature
 *                                are kept encrypted (AES-256-GCM, ENCRYPTION_KEY) → { storedOrders }
 *   POST /api/boss/order-signature (Bearer) { id } → { signer, signature, signedAt }  one order's signature, on demand
 *   Marlon Pay (the store-side app, Worker "marlon-pay", reached through the PAY service binding):
 *   GET  /api/console/pay         (Bearer) → { connected, stores: [{ …counts and problems, ownerLink, payLink }] }   never names or amounts
 *   POST /api/console/pay         (Bearer) { name } → { store }   a new store with its two links: the boss link and the store pay link
 *   POST /api/console/pay/set     (Bearer) { id, paid?, off?, payOff? } → { store }
 *   POST /api/console/pay/newlink (Bearer) { id } → { store }   a new store pay link (lost or stolen device); the old one stops
 *   POST /api/console/pay/moveboss (Bearer) { id } → { store }  the same boss link, free to open on a new device
 *   Marlon Pro · My Products (each company's own product list, private to that company; shelf photo matches only these):
 *   POST /api/pro/products        { key, device } or boss Bearer → { pro, canEdit, version, products: [{ id, name, size, price,
 *                                unit, photos: [{ id, thumb }] }] }   (a solo phone and the boss can edit; reps only read)
 *   POST /api/pro/products/save   … + { product: { id?, name, size, price, unit } } → { product }
 *   POST /api/pro/products/delete … + { id }
 *   POST /api/pro/products/photo  … + { productId, image (512 px JPEG, base64), thumb (small JPEG, base64) } → { photo }
 *   POST /api/pro/products/photo-delete … + { productId, photoId }
 *   POST /api/pro/products/photo-get    … + { photoId } → { image }
 *   POST /api/terms/agree         { key, device, which: "marlon"|"pro", at } → { termsAt, proTermsAt }   a solo business agrees
 *   POST /api/boss/terms-agree    (boss Bearer) { which, at } → the same   a team's boss agrees for the company
 *                                (activate/check, boss data and the console's buyers all say { termsAt, proTermsAt })
 *   POST /api/pro/products/seed   { key, device, products: [{ name, price, unit }] }  a solo phone's own list, once, while
 *                                the company has no saved products yet
 *
 * Business type (Deliveries or Rentals). Every company made before types existed is Deliveries. A new company picks one
 * the first time it opens Marlon (the first answer is kept; nobody can change it from a phone). The other type is a
 * paid add-on that only the maker switches on, in the console:
 *   /api/activate, /api/check and /api/boss/data also answer { businessType: null|"deliveries"|"rentals", bothTypes }
 *   POST /api/business-type          { key, device, type } → { businessType, bothTypes }   only while none is chosen yet
 *   POST /api/console/business-type  (Bearer) { id, both, addonCents?, type? } → { buyer }   the add-on on/off and its
 *                                monthly price; `type` sets the main type only for a company that hasn't chosen one
 *
 * Linked Marlon Inventory (switched on per store in the Inventory Maker's Console, "Link Marlon invoicing"): the company
 * and that store share ONE product list, kept in Marlon Inventory and reached Worker to Worker (INV service binding,
 * Inventory's InvLink entrypoint; Inventory reaches this Worker's MarlonLink entrypoint). While linked:
 *   POST /api/pro/products … works for every company phone whether or not it has Pro, answers { linked: true, store,
 *                                version: "i<n>", products: [... barcode, stock] }, and with { since: version } only
 *                                { unchanged: true } when nothing changed (phones ask every 15 seconds)
 *   POST /api/link/sale          { key, device, invoices: [{ id, number, at, deleted?, lines: [{ name, qty, productId, price }] }] }
 *                                → { ok }   each invoice takes its items off stock at the store; sent again after an edit,
 *                                only the difference counts; deleted → the stock goes back
 *   /api/activate, /api/check and /api/boss/data also answer { linked, linkedAt, linkedStore }
 *
 * Marlon Rentals booking link (a rental company = a team with one staff link; its owner dashboard is the boss link):
 *   POST /api/console/rental-company (Bearer) { name, amount, phone?, email? } → { buyer, ownerLink, staffLink, bookingLink }
 *   POST /api/console/booking        (Bearer) { id, off }   the booking link on/off ("bookings are closed" while off)
 *   POST /api/console/booking-make   (Bearer) { id }        a booking link for a rental team made before booking links
 *   POST /api/book/info    { key, day? } → { state: open|closed|unknown, company, items: [{ id, name, priceCents, free }] }
 *   POST /api/book/submit  { key, day, lines: [{ item, qty }], name, phone, email } → { booking }   holds the items that day
 *   POST /api/book/status  { ref } → { company, booking }   the customer's own booking page
 *   POST /api/boss/bookings | book-item | book-item-delete | book-decide { id, action: accept|cancel }  (boss Bearer)
 *   /api/boss/data also answers { booking: { link, off, newCount } }
 * Marlon Inventory stores in this console: POST /api/console/inv (Bearer) { action, ... } → Inventory's InvAdmin.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
// The versions of the terms a customer agrees to (the "Last updated" date on /terms and /pro-terms).
const TERMS_VERSION = "2026-11-22", PRO_TERMS_VERSION = "2026-11-22";
import { FILES, RULES } from "./assets.generated.js";
import { withTotals, normalizeUnit } from "../public/js/util.js";
import { newVapidKeys, pushEndpointOk, sendPush } from "./webpush.js";
import { shelfCount } from "./shelf.js";
import { PRO_REP_CENTS, TIER_LABELS, TYPE_ADDON_CENTS, cleanEmail, cleanPhone, cleanReps, proPrice } from "../public/js/pricing.js";
import { cleanRental } from "../public/js/rental-calc.js";
import { KEY as BOOK_KEY, DAY as BOOK_DAY, bookingMessage, cleanBookItem, cleanBooking, daysOf } from "../public/js/booking.js";

// Marlon Pro: the free-tier guard for shelf photos (the price lives in public/js/pricing.js).
const SHELF_REP_DAILY = 20; // shelf photos per rep per day (a solo business counts as one rep), by the phone's own date
const SHELF_MAX_PRODUCTS = 200;   // My Products per company
const ORDERS_MAX_PRODUCTS = 2000; // …and per company with Marlon Orders (a distributor's whole range, for its shops' order links)
const PRODUCT_PHOTOS = 3;          // photos per product
const SHELF_REFS = 40;
const BOOK_DAILY_LIMIT = 60;       // bookings one rental company's booking link takes per day (stops a flood)
const BOOK_MAX_ITEMS = 200;        // items customers can book, per company             // reference photos sent with one shelf photo (one per product)


const KINDS = ["open", "setup", "invoice", "voice", "print", "pdf", "picture"];
const BOSS_PLACES = 2; // boss phones per team (on iPhone, the browser and the Home Screen icon count as two)
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const todayUTC = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256Hex = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

// ── Send for signature: limits, encryption at rest, and the invoice copy that gets frozen ──────────────────
const SIGN_DAYS = 7, SIGN_DAILY_LIMIT = 200;
const SIGN_KEY_OK = (env) => typeof env?.ENCRYPTION_KEY === "string" && /^[A-Za-z0-9+/]{43}=$/.test(env.ENCRYPTION_KEY); // 32 bytes, base64
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
let aesKey = null;
async function sealKey(env) {
  if (!SIGN_KEY_OK(env)) throw new Error("ENCRYPTION_KEY is not set");
  return (aesKey ||= await crypto.subtle.importKey("raw", Uint8Array.from(atob(env.ENCRYPTION_KEY), (c) => c.charCodeAt(0)), "AES-GCM", false, ["encrypt", "decrypt"]));
}
/** AES-256-GCM: "v1:" + base64(iv | ciphertext). */
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(env), new TextEncoder().encode(String(text))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return "v1:" + b64(out);
}
async function unseal(env, stored) {
  if (stored == null) return null;
  const raw = Uint8Array.from(atob(String(stored).slice(3)), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, await sealKey(env), raw.slice(12)));
}
/**
 * The invoice as it will be frozen and shown to the buyer: only these fields, in this order, with every line total
 * and the grand total worked out here (whole cents) — never taken from the phone. → { inv } | { error }
 */
function cleanSignInvoice(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(raw.id)) return { error: "That invoice can't be sent." };
  const txt = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const items = Array.isArray(raw.items) ? raw.items.slice(0, 300) : [];
  if (!items.length) return { error: "Add at least one item first." };
  const bad = items.some((it) => !(typeof it?.qty === "number" && it.qty > 0 && it.qty < 1e6) || !(typeof it?.price === "number" && it.price >= 0 && it.price < 1e8) || !txt(it?.name, 80));
  if (bad) return { error: "Every item needs a name, a quantity and a price before it can be sent." };
  const store = txt(raw.store, 120);
  if (!store) return { error: "Add the buyer's name first." };
  const t = withTotals({ items: items.map((it) => ({ name: txt(it.name, 80), qty: it.qty, unit: normalizeUnit(it.unit), price: it.price })) });
  const credit = cleanCredit(raw.credit, t.total);
  return { inv: {
    id: raw.id, number: Number.isInteger(raw.number) && raw.number > 0 && raw.number < 1e7 ? raw.number : null,
    date: /^\d{4}-\d{2}-\d{2}$/.test(raw.date || "") ? raw.date : new Date().toISOString().slice(0, 10),
    seller: txt(raw.seller, 120), sellerAddress: txt(raw.sellerAddress, 300), sellerPhone: txt(raw.sellerPhone, 60),
    store, address: txt(raw.address, 300),
    items: t.items.map((it) => ({ name: it.name, qty: it.qty, unit: it.unit, price: it.price, total: it.total })), total: t.total,
    ...(credit ? { subtotal: t.total, credit, total: Math.round((t.total - credit.amount) * 100) / 100 } : {}),
  } };
}

/**
 * A credit (from credit notes for returned goods) taken off an invoice: { amount, notes: [{ id, number, amount }] }.
 * Never more than the items' subtotal; null when there's none. The total is subtotal − credit.
 */
function cleanCredit(raw, subtotal) {
  if (!raw || typeof raw !== "object") return null;
  const notes = (Array.isArray(raw.notes) ? raw.notes.slice(0, 50) : []).map((n) => ({
    id: String(n?.id ?? "").slice(0, 64), number: Number.isInteger(n?.number) && n.number > 0 && n.number < 1e7 ? n.number : null,
    amount: typeof n?.amount === "number" && Number.isFinite(n.amount) && n.amount > 0 ? Math.round(n.amount * 100) / 100 : 0,
  })).filter((n) => n.amount > 0);
  const amount = Math.min(Math.round(notes.reduce((t, n) => t + n.amount * 100, 0)) / 100, subtotal);
  return amount > 0 ? { amount, notes } : null;
}

/** A rep's credit note (returned goods), as the boss sees it. */
function cleanCreditNote(cn) {
  if (!cn || typeof cn !== "object" || typeof cn.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(cn.id)) return null;
  const txt = (v, n = 200) => String(v ?? "").slice(0, n);
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    id: cn.id, number: num(cn.number), date: /^\d{4}-\d{2}-\d{2}$/.test(cn.date || "") ? cn.date : null,
    store: txt(cn.store, 120), address: txt(cn.address, 300), total: num(cn.total) ?? 0, signed: Boolean(cn.signed), signer: txt(cn.signer, 80),
    lines: (Array.isArray(cn.lines) ? cn.lines.slice(0, 100) : []).map((l) => ({ name: txt(l?.name, 80), qty: num(l?.qty), unit: txt(l?.unit, 10), price: num(l?.price),
      total: num(l?.total) ?? 0, reason: l?.reason === "damaged" ? "damaged" : "expired" })),
    applied: num(cn.applied) ?? 0, updatedAt: txt(cn.updatedAt, 30),
  };
}

/** A shelf order from a rep's phone: what the boss sees, plus the orderer's name and signature (to be encrypted). */
function cleanOrder(o) {
  if (!o || typeof o !== "object" || typeof o.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(o.id)) return null;
  const txt = (v, n = 200) => String(v ?? "").slice(0, n);
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const iso = (v) => (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v || "") ? v : "");
  const sig = typeof o.signature === "string" && o.signature.length < 120000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(o.signature) ? o.signature : "";
  return {
    order: {
      id: o.id, number: num(o.number), date: /^\d{4}-\d{2}-\d{2}$/.test(o.date || "") ? o.date : null, store: txt(o.store, 120), address: txt(o.address, 300),
      status: ["pending", "delivered", "cancelled"].includes(o.status) ? o.status : "pending",
      lines: (Array.isArray(o.lines) ? o.lines.slice(0, 100) : []).map((l) => ({ name: txt(l?.name, 80), unit: txt(l?.unit, 10), onShelf: num(l?.onShelf), target: num(l?.target), qty: num(l?.qty) })),
      signedAt: iso(o.signedAt), deliveredAt: iso(o.deliveredAt), cancelledAt: iso(o.cancelledAt), invoiceNumber: num(o.invoiceNumber), signed: Boolean(sig), updatedAt: txt(o.updatedAt, 30),
    },
    secret: { signer: txt(o.signer, 80), signature: sig, signedAt: iso(o.signedAt) },
  };
}

const PID = /^[A-Za-z0-9_:.-]{1,100}$/;
const RECORD_PART = /^(main|sig|pickup|id|item:[A-Za-z0-9_:.-]{1,100})$/;
/** A return done on the owner dashboard, checked: { rental: { returnDate, lateDays, check, pickupSignature, … }, lines } | null */
function cleanReturn(b) {
  const txt = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const int = (v) => Math.max(0, Math.min(1e6, Math.floor(Number(v) || 0)));
  const num = (v) => { const n = Number(v); return v === null || v === "" || !Number.isFinite(n) ? null : Math.max(0, Math.min(1e8, Math.round(n * 100) / 100)); };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b?.returnDate || "")) return null;
  const sig = typeof b.pickupSignature === "string" && b.pickupSignature.length < 200000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(b.pickupSignature) ? b.pickupSignature : null;
  if (!sig || !Array.isArray(b.check) || !b.check.length) return null;
  const check = b.check.slice(0, 300).map((c) => {
    const qty = int(c?.qty), back = Math.min(qty, int(c?.back)), damaged = Math.min(back, int(c?.damaged));
    return { productId: typeof c?.productId === "string" && PID.test(c.productId) ? c.productId : "", name: txt(c?.name, 80), qty, back, missing: qty - back, damaged,
      note: txt(c?.note, 200), condition: txt(c?.condition, 20), extra: num(c?.extra), extraWhy: txt(c?.extraWhy, 60) };
  });
  const lines = (Array.isArray(b.lines) ? b.lines.slice(0, 300) : []).map((l) => ({ productId: typeof l?.productId === "string" && /^rc:/.test(l.productId) && PID.test(l.productId) ? l.productId : null,
    name: txt(l?.name, 120), qty: num(l?.qty), unit: "each", price: num(l?.price) })).filter((l) => l.productId && l.name && l.qty !== null && l.price !== null);
  const now = new Date().toISOString();
  return { lines, rental: { returned: true, returnDate: b.returnDate, returnedAt: now, lateDays: int(b.lateDays), check, pickupSignature: sig, pickupSignedAt: now,
    pickupName: txt(b.pickupName, 80), returnedBy: "boss" } };
}
/** Only the fields the boss dashboard shows, with sane sizes (a rep's phone sends these; nothing else is kept). */
function cleanInvoice(inv) {
  if (!inv || typeof inv !== "object" || typeof inv.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(inv.id)) return null;
  const txt = (v, n = 200) => String(v ?? "").slice(0, n);
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const p = inv.payment && typeof inv.payment === "object" ? inv.payment : null;
  return {
    id: inv.id, number: num(inv.number), date: /^\d{4}-\d{2}-\d{2}$/.test(inv.date || "") ? inv.date : null,
    store: txt(inv.store, 120), address: txt(inv.address, 300), total: num(inv.total) ?? 0, signed: Boolean(inv.signed),
    items: (Array.isArray(inv.items) ? inv.items.slice(0, 300) : []).map((it) => ({ name: txt(it?.name, 80), qty: num(it?.qty), unit: txt(it?.unit, 10), price: num(it?.price), total: num(it?.total) ?? 0,
      ...(typeof it?.pid === "string" && PID.test(it.pid) ? { pid: it.pid } : {}) })), // pid: the item picked from the list (rentals: holds and returns)
    payment: p ? { status: p.status === "paid" ? "paid" : "unpaid", method: txt(p.method, 10), termsDays: num(p.termsDays), dueDate: txt(p.dueDate, 10), paidAt: txt(p.paidAt, 30), ...(p.markedBy === "boss" ? { markedBy: "boss" } : {}) } : null,
    updatedAt: txt(inv.updatedAt, 30),
    ...(inv.credit ? { subtotal: num(inv.subtotal) ?? num(inv.total) ?? 0, credit: cleanCredit(inv.credit, num(inv.subtotal) ?? Infinity) } : {}),
    ...(inv.rental ? { rental: cleanRental(inv.rental) } : {}), // rentals only: dates, deposit, what came back (never signatures)
  };
}

/** "iPhone", "Android · Chrome", "Windows · Edge"… so the owner can tell a buyer's phones apart. */
function deviceLabel(ua) {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows"
    : /Macintosh/.test(ua) ? "Mac" : /Linux|CrOS/.test(ua) ? "Linux" : "Device";
  const br = /EdgA?\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /CriOS|Chrome\//.test(ua) ? "Chrome"
    : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return br ? `${os} · ${br}` : os;
}

async function hashPasscode(passcode, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 5000 }, key, 256);
  return hex(bits);
}
const sameText = (a, b) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };

/** The maker's anonymous counts and the console's passcode, in one place. */
/** A rental company (a team with a booking link): its booking items are the one item list for the booking page and staff. */
const shopKey = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase(); // (the same as storeKey on the phones)
const isRentalList = (b) => Boolean(b && b.kind === "team" && b.businessType === "rentals" && b.bookKey);
/** What a phone is told about a linked Marlon Inventory store. */
const linkInfo = (b) => ({ linked: Boolean(b.invStore), linkedAt: b.invAt || null, linkedStore: b.invStore ? b.invName : "" });
const SINCE = (v) => (typeof v === "string" && /^i\d{1,15}$/.test(v) ? Number(v.slice(1)) : null);

export class Stats extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS phones (id TEXT PRIMARY KEY, first_day TEXT NOT NULL, last_day TEXT NOT NULL, setup_day TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS daily (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS active (day TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (day, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL)`);
    // Buyers and their phones. Amounts in whole cents, so the total never drifts.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS buyers (id TEXT PRIMARY KEY, name TEXT NOT NULL, devices INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL, created TEXT NOT NULL, off INTEGER NOT NULL DEFAULT 0)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS buyer_devices (buyer TEXT NOT NULL, device TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
      first_at TEXT NOT NULL, last_at TEXT NOT NULL, off INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (buyer, device))`);
    // Teams (added later: new columns are added to existing tables, nothing is lost).
    const addColumn = (table, column, decl) => {
      if (!this.sql.exec(`PRAGMA table_info(${table})`).toArray().some((c) => c.name === column)) this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
    };
    addColumn("buyers", "kind", "TEXT NOT NULL DEFAULT 'solo'");
    addColumn("buyers", "boss_key", "TEXT");
    addColumn("buyers", "boss_salt", "TEXT");
    addColumn("buyers", "boss_hash", "TEXT");
    addColumn("buyers", "boss_fails", "TEXT NOT NULL DEFAULT '[]'");
    addColumn("buyer_devices", "role", "TEXT NOT NULL DEFAULT 'rep'");
    addColumn("buyer_devices", "rep_name", "TEXT NOT NULL DEFAULT ''");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS team_invoices (buyer TEXT NOT NULL, device TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
      updated TEXT NOT NULL, PRIMARY KEY (buyer, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS boss_sessions (token TEXT PRIMARY KEY, buyer TEXT NOT NULL, device TEXT NOT NULL, expires INTEGER NOT NULL)`);
    // One personal link per rep ("slot"): it locks to the first phone that opens it, so passing it on does nothing.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS team_slots (key TEXT PRIMARY KEY, buyer TEXT NOT NULL, n INTEGER NOT NULL, created TEXT NOT NULL)`);
    addColumn("buyer_devices", "slot_key", "TEXT");
    addColumn("team_slots", "name", "TEXT NOT NULL DEFAULT ''");          // the rep's name, as the boss typed it
    addColumn("buyer_devices", "released", "INTEGER NOT NULL DEFAULT 0"); // switched off by the boss: its link is free again
    addColumn("buyer_devices", "boss_name", "TEXT NOT NULL DEFAULT ''");  // the name the boss gave this rep (kept on old invoices)
    // Invoices the boss marked paid: a rep's phone can never undo that, and picks it up.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS boss_paid (buyer TEXT NOT NULL, id TEXT NOT NULL, paid_at TEXT NOT NULL, PRIMARY KEY (buyer, id))`);
    // "Send for signature": a frozen copy of the invoice behind a secret link. Only a SHA-256 hash of the link is kept,
    // the invoice, the buyer's name and their signature are encrypted (AES-256-GCM), and nothing here can change the copy.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sign_links (hash TEXT PRIMARY KEY, buyer TEXT NOT NULL, device TEXT NOT NULL, invoice_id TEXT NOT NULL,
      data TEXT NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL, created TEXT NOT NULL, expires INTEGER NOT NULL,
      opened_at TEXT, signed_at TEXT, signer TEXT, signature TEXT, delivered INTEGER NOT NULL DEFAULT 0)`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS sign_links_phone ON sign_links (buyer, device, invoice_id)");
    // Web push: each seller phone's push subscription(s) (encrypted), so it hears about signatures even when Marlon is closed.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS push_subs (hash TEXT PRIMARY KEY, buyer TEXT NOT NULL, device TEXT NOT NULL, data TEXT NOT NULL, created TEXT NOT NULL)`);
    // Marlon Pro: on/off and the discount per company, the reps' credit notes (returns), and the shelf-photo count per day.
    addColumn("buyers", "pro", "INTEGER NOT NULL DEFAULT 0");
    addColumn("buyers", "discount_pct", "REAL NOT NULL DEFAULT 0");
    addColumn("buyers", "pro_since", "TEXT");
    addColumn("buyers", "pro_reps", "INTEGER"); // how many reps Pro is billed for (asked when Pro is switched on)
    addColumn("buyers", "phone", "TEXT NOT NULL DEFAULT ''"); // the buyer's phone (with country code), for WhatsApp
    addColumn("buyers", "email", "TEXT NOT NULL DEFAULT ''");
    // When the customer agreed to the Marlon terms and (once Pro was on) the Marlon Pro terms, and which version.
    addColumn("buyers", "terms_at", "TEXT");
    addColumn("buyers", "terms_version", "TEXT");
    addColumn("buyers", "pro_terms_at", "TEXT");
    addColumn("buyers", "pro_terms_version", "TEXT");
    // Pro payment notices the maker sent (or can send again): the exact price at that moment, kept for good.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pro_notices (id TEXT PRIMARY KEY, buyer TEXT NOT NULL, created TEXT NOT NULL, start_date TEXT NOT NULL, data TEXT NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS team_credits (buyer TEXT NOT NULL, device TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
      updated TEXT NOT NULL, PRIMARY KEY (buyer, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS shelf_daily (buyer TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (buyer, day))`);
    // Shelf photos per rep per day ("rep" = the rep's phone for a team; "company" for a solo business, which counts as one rep).
    this.sql.exec(`CREATE TABLE IF NOT EXISTS shelf_rep_daily (buyer TEXT NOT NULL, rep TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (buyer, rep, day))`);
    // Marlon Pro · My Products: each company's own products and their photos (private to that company).
    this.sql.exec(`CREATE TABLE IF NOT EXISTS company_products (buyer TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, size TEXT NOT NULL DEFAULT '',
      price_cents INTEGER, unit TEXT NOT NULL DEFAULT 'each', position INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY (buyer, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS product_photos (buyer TEXT NOT NULL, product_id TEXT NOT NULL, id TEXT NOT NULL, image TEXT NOT NULL, thumb TEXT NOT NULL,
      created TEXT NOT NULL, PRIMARY KEY (buyer, id))`);
    addColumn("buyers", "catalog_ver", "INTEGER NOT NULL DEFAULT 0");
    // Marlon Pro shelf orders from reps' phones. `data` has no name or signature; `sealed` has both, encrypted.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS team_orders (buyer TEXT NOT NULL, device TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
      sealed TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY (buyer, id))`);
    // Business type: "deliveries" | "rentals" (NULL = a new company that hasn't chosen yet), and the other type as a
    // paid add-on the maker switches on (both_types) with its monthly price in whole cents.
    const hadTypes = this.sql.exec("PRAGMA table_info(buyers)").toArray().some((c) => c.name === "business_type");
    addColumn("buyers", "business_type", "TEXT");
    addColumn("buyers", "both_types", "INTEGER NOT NULL DEFAULT 0");
    addColumn("buyers", "addon_cents", "INTEGER");
    // Linked Marlon Inventory store (one shared product list; invoices take stock off there): its id, name, and since when.
    addColumn("buyers", "inv_store", "TEXT");
    addColumn("buyers", "inv_name", "TEXT");
    addColumn("buyers", "inv_at", "TEXT");
    // Marlon Rentals booking link: each rental company's public booking page (/book?c=<book_key>), switched on/off in the
    // console; the items customers can book (with how many the company has), and the bookings that come in (each holds
    // its items for that date: new and accepted bookings count, cancelled ones don't).
    addColumn("buyers", "book_key", "TEXT");
    addColumn("buyers", "book_off", "INTEGER NOT NULL DEFAULT 0");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS book_items (buyer TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, price_cents INTEGER, qty INTEGER NOT NULL,
      position INTEGER NOT NULL, created TEXT NOT NULL, PRIMARY KEY (buyer, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, buyer TEXT NOT NULL, ref TEXT NOT NULL UNIQUE, day TEXT NOT NULL, status TEXT NOT NULL,
      name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL, lines TEXT NOT NULL, created TEXT NOT NULL, decided_at TEXT, emailed TEXT)`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS bookings_day ON bookings (buyer, day)");
    // A booking can run several days (day → day_to; NULL = one day). Booking items have a photo (480 px) and a thumbnail
    // (120 px), both JPEG base64. For a rental company the booking items are the ONLY item list: the booking page and every
    // staff phone use it (catalog_ver goes up with every change, so phones fetch it again).
    addColumn("bookings", "day_to", "TEXT");
    addColumn("book_items", "photo", "TEXT");
    addColumn("book_items", "thumb", "TEXT");
    // Rental history: each rental invoice's full signed agreement from the staff phone, in parts: "main" (the invoice and
    // agreement without pictures) and one row per picture (signatures, ID photo, item photos). All encrypted (ENCRYPTION_KEY).
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rental_records (buyer TEXT NOT NULL, id TEXT NOT NULL, part TEXT NOT NULL, sealed TEXT NOT NULL, hash TEXT NOT NULL,
      updated TEXT NOT NULL, PRIMARY KEY (buyer, id, part))`);
    // A return the owner did on the owner dashboard, waiting for the staff phone to take it (encrypted: it has the signature).
    this.sql.exec(`CREATE TABLE IF NOT EXISTS boss_returns (buyer TEXT NOT NULL, id TEXT NOT NULL, sealed TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY (buyer, id))`);
    // Marlon Orders (a one-time paid add-on): on/off, since when, what was paid, the warehouse link (big companies), the
    // shops' order links (one per shop, made by its rep), their orders, and products a rep marked out of stock.
    addColumn("buyers", "orders_on", "INTEGER NOT NULL DEFAULT 0");
    addColumn("buyers", "orders_since", "TEXT");
    addColumn("buyers", "orders_cents", "INTEGER");
    addColumn("buyers", "wh_on", "INTEGER NOT NULL DEFAULT 0");
    addColumn("buyers", "wh_key", "TEXT");
    addColumn("buyers", "oos_ver", "INTEGER NOT NULL DEFAULT 0");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS shop_links (key TEXT PRIMARY KEY, buyer TEXT NOT NULL, slot TEXT, device TEXT NOT NULL, shop TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, pass_salt TEXT, pass_hash TEXT, fails TEXT NOT NULL DEFAULT '[]', off INTEGER NOT NULL DEFAULT 0, opened_at TEXT)`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS shop_links_buyer ON shop_links (buyer)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS shop_orders (id TEXT PRIMARY KEY, buyer TEXT NOT NULL, link TEXT NOT NULL, number INTEGER NOT NULL, shop TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, lines TEXT NOT NULL, delivery TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created TEXT NOT NULL,
      updated TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, packing_at TEXT, packed_at TEXT, delivered_at TEXT, cancelled_at TEXT, cancelled_by TEXT,
      invoice_id TEXT, invoice_number INTEGER, invoiced_at TEXT)`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS shop_orders_buyer ON shop_orders (buyer, created)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS shop_orders_link ON shop_orders (link, created)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS shop_oos (buyer TEXT NOT NULL, product TEXT NOT NULL, name TEXT NOT NULL, since TEXT NOT NULL, by TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (buyer, product))`);
    // Every company that existed before business types is Deliveries, automatically (once, when the column is added).
    if (!hadTypes) this.sql.exec("UPDATE buyers SET business_type = 'deliveries' WHERE business_type IS NULL");
  }

  #meta(k) { return this.sql.exec("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v ?? null; }
  #setMeta(k, v) { this.sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, String(v)); }

  // ── Send for signature ─────────────────────────────────────────────────────────────────────────────────
  // Statuses: sent → opened → signed (final), or replaced / cancelled (a newer link, or the seller cancelled), or
  // expired (worked out: not signed within 7 days). A signed copy can never be changed, replaced or cancelled.

  /** An active phone of an active buyer (solo or team), or null. */
  #activePhone(key, device) {
    const { b } = this.#resolve(key);
    if (!b || b.off) return null;
    const d = b.phones.find((x) => x.device === device);
    return d && !d.off ? b : null;
  }
  #signState(row, now = Date.now()) {
    if (row.status === "signed" || row.status === "replaced" || row.status === "cancelled") return row.status;
    return now > row.expires ? "expired" : row.status;
  }

  /** The seller sends a (cleaned) invoice: it's frozen, and a new secret link is made. Older unsigned links for it stop working. */
  async signCreate(key, device, inv) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    if (!SIGN_KEY_OK(this.env)) return { error: "setup" };
    const rows = this.sql.exec("SELECT status FROM sign_links WHERE buyer = ? AND device = ? AND invoice_id = ?", b.id, device, inv.id).toArray();
    if (rows.some((r) => r.status === "signed")) return { error: "signed" };
    const today = new Date().toISOString().slice(0, 10);
    const sentToday = this.sql.exec("SELECT COUNT(*) AS n FROM sign_links WHERE buyer = ? AND device = ? AND created >= ?", b.id, device, today).one().n;
    if (sentToday >= SIGN_DAILY_LIMIT) return { error: "limit" };
    this.sql.exec("UPDATE sign_links SET status = 'replaced' WHERE buyer = ? AND device = ? AND invoice_id = ? AND status IN ('sent', 'opened')", b.id, device, inv.id);
    const token = randomHex(32), hash = await sha256Hex(token), now = new Date();
    const text = JSON.stringify(inv), digest = await sha256Hex(text), expires = now.getTime() + SIGN_DAYS * 86_400_000;
    this.sql.exec("INSERT INTO sign_links (hash, buyer, device, invoice_id, data, digest, status, created, expires) VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, ?)",
      hash, b.id, device, inv.id, await seal(this.env, text), digest, now.toISOString(), expires);
    return { ok: true, token, expires: new Date(expires).toISOString(), digest };
  }

  async #signCopy(row) {
    const text = await unseal(this.env, row.data);
    if ((await sha256Hex(text)) !== row.digest) throw new Error("stored invoice doesn't match its fingerprint");
    return { invoice: JSON.parse(text), digest: row.digest };
  }
  async #signedOut(row) {
    return { ...(await this.#signCopy(row)), state: "signed", signedAt: row.signed_at, signer: await unseal(this.env, row.signer), signature: await unseal(this.env, row.signature) };
  }

  /** The buyer opens the link. The first open marks it "opened". */
  async signView(token, now = Date.now()) {
    const row = this.sql.exec("SELECT * FROM sign_links WHERE hash = ?", await sha256Hex(token)).toArray()[0];
    if (!row) return { state: "unknown" };
    const st = this.#signState(row, now);
    if (st === "signed") return this.#signedOut(row);
    const { invoice } = await this.#signCopy(row);
    const seller = invoice.seller || "the seller";
    if (st === "expired" || st === "replaced" || st === "cancelled") return { state: st, seller };
    if (row.status === "sent") this.sql.exec("UPDATE sign_links SET status = 'opened', opened_at = ? WHERE hash = ?", new Date().toISOString(), row.hash);
    return { state: "open", invoice, digest: row.digest, expires: new Date(row.expires).toISOString() };
  }

  // ── Web push ──────────────────────────────────────────────────────────────────────────────────────────
  // This server's VAPID key pair is made once and kept here, encrypted with ENCRYPTION_KEY (no extra secret to set up).
  #vapidP = null;
  #vapid() {
    return (this.#vapidP ||= (async () => {
      const stored = this.#meta("vapid");
      if (stored) { try { return JSON.parse(await unseal(this.env, stored)); } catch { this.sql.exec("DELETE FROM push_subs"); } } // key changed: old subscriptions can't work
      const keys = await newVapidKeys();
      this.#setMeta("vapid", await seal(this.env, JSON.stringify(keys)));
      return keys;
    })().catch((e) => { this.#vapidP = null; throw e; }));
  }
  async pushKey() { if (!SIGN_KEY_OK(this.env)) return { error: "setup" }; return { key: (await this.#vapid()).publicKey }; }
  async pushSubscribe(key, device, sub) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    if (!SIGN_KEY_OK(this.env)) return { error: "setup" };
    const hash = await sha256Hex(sub.endpoint);
    this.sql.exec("INSERT INTO push_subs (hash, buyer, device, data, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT(hash) DO UPDATE SET buyer = excluded.buyer, device = excluded.device, data = excluded.data",
      hash, b.id, device, await seal(this.env, JSON.stringify(sub)), new Date().toISOString());
    const extra = this.sql.exec("SELECT hash FROM push_subs WHERE buyer = ? AND device = ? ORDER BY created DESC LIMIT -1 OFFSET 5", b.id, device).toArray();
    for (const r of extra) this.sql.exec("DELETE FROM push_subs WHERE hash = ?", r.hash);
    return { ok: true };
  }
  async pushUnsubscribe(key, device, endpoint) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    this.sql.exec("DELETE FROM push_subs WHERE hash = ? AND buyer = ? AND device = ?", await sha256Hex(endpoint), b.id, device);
    return { ok: true };
  }
  /** Tells the seller's phone(s) an invoice was signed. Subscriptions the push service says are gone are removed. */
  async #pushSigned(buyer, device, payload, subject) {
    const rows = this.sql.exec("SELECT hash, data FROM push_subs WHERE buyer = ? AND device = ?", buyer, device).toArray();
    if (!rows.length) return;
    const keys = await this.#vapid();
    for (const r of rows) {
      let sub; try { sub = JSON.parse(await unseal(this.env, r.data)); } catch { this.sql.exec("DELETE FROM push_subs WHERE hash = ?", r.hash); continue; }
      const res = await sendPush(sub, keys, subject, payload);
      if (res.gone) this.sql.exec("DELETE FROM push_subs WHERE hash = ?", r.hash);
    }
  }

  /** The buyer signs. Only their name and signature are accepted, and only for the exact copy they were shown. */
  async signSubmit(token, name, signature, digest, now = Date.now(), origin = "") {
    const row = this.sql.exec("SELECT * FROM sign_links WHERE hash = ?", await sha256Hex(token)).toArray()[0];
    if (!row) return { state: "unknown" };
    const st = this.#signState(row, now);
    if (st === "signed") return { ...(await this.#signedOut(row)), already: true };
    if (st !== "sent" && st !== "opened") return { state: st };
    await this.#signCopy(row); // the stored copy must still match its fingerprint
    if (digest !== row.digest) return { state: "changed" };
    const at = new Date().toISOString();
    this.sql.exec("UPDATE sign_links SET status = 'signed', signed_at = ?, signer = ?, signature = ?, opened_at = COALESCE(opened_at, ?) WHERE hash = ? AND status IN ('sent', 'opened')",
      at, await seal(this.env, name), await seal(this.env, signature), at, row.hash);
    // Alert the seller's phone, even with Marlon closed (in the background: the buyer doesn't wait for it).
    const { invoice } = await this.#signCopy(row);
    this.ctx.waitUntil(this.#pushSigned(row.buyer, row.device, { type: "signed", invoiceId: row.invoice_id, number: invoice.number, store: invoice.store, signer: name, signedAt: at }, origin || "mailto:noreply@invalid")
      .catch((e) => console.error("push failed", e?.message)));
    return this.#signedOut(this.sql.exec("SELECT * FROM sign_links WHERE hash = ?", row.hash).one());
  }

  /** The seller's phone: the status of everything it sent (newest link per invoice), with signed copies it hasn't got yet. */
  async signStatus(key, device, ack, now = Date.now()) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    for (const id of ack) this.sql.exec("UPDATE sign_links SET delivered = 1 WHERE buyer = ? AND device = ? AND invoice_id = ? AND status = 'signed'", b.id, device, id);
    const rows = this.sql.exec(`SELECT * FROM sign_links WHERE buyer = ? AND device = ? AND status NOT IN ('replaced', 'cancelled')
      AND (status = 'signed' OR created >= ?) ORDER BY created`, b.id, device, new Date(Date.now() - 60 * 86_400_000).toISOString()).toArray();
    const latest = new Map();
    for (const r of rows) if (r.status === "signed" || !latest.has(r.invoice_id) || latest.get(r.invoice_id).status !== "signed") latest.set(r.invoice_id, r);
    const out = [];
    for (const r of latest.values()) {
      const st = this.#signState(r, now);
      if (st === "signed" && r.delivered) continue; // already on the phone
      const item = { invoiceId: r.invoice_id, state: st, sentAt: r.created, openedAt: r.opened_at, expires: new Date(r.expires).toISOString() };
      if (st === "signed") Object.assign(item, await this.#signedOut(r));
      out.push(item);
    }
    return { ok: true, links: out };
  }

  /** The seller cancels a link that hasn't been signed (to change the invoice). A signed one can't be cancelled. */
  signCancel(key, device, invoiceId) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    if (this.sql.exec("SELECT 1 FROM sign_links WHERE buyer = ? AND device = ? AND invoice_id = ? AND status = 'signed'", b.id, device, invoiceId).toArray().length) return { error: "signed" };
    this.sql.exec("UPDATE sign_links SET status = 'cancelled' WHERE buyer = ? AND device = ? AND invoice_id = ? AND status IN ('sent', 'opened')", b.id, device, invoiceId);
    return { ok: true };
  }

  /** Counts from one phone: grouped by day and kind first, so a batch costs a handful of writes, not one per event. */
  record(device, events) {
    const today = todayUTC(), oldest = addDays(today, -40), newest = addDays(today, 1);
    const counts = new Map(), days = new Set();
    let setupDay = null;
    for (const e of events) {
      const day = DAY.test(e.day) && e.day >= oldest && e.day <= newest ? e.day : today;
      const key = `${day}|${e.kind}`;
      counts.set(key, (counts.get(key) || 0) + 1);
      days.add(day);
      if (e.kind === "setup" && (!setupDay || day < setupDay)) setupDay = day;
    }
    for (const [key, n] of counts) {
      const [day, kind] = key.split("|");
      this.sql.exec("INSERT INTO daily (day, kind, n) VALUES (?, ?, ?) ON CONFLICT(day, kind) DO UPDATE SET n = n + excluded.n", day, kind, n);
    }
    for (const day of days) this.sql.exec("INSERT OR IGNORE INTO active (day, id) VALUES (?, ?)", day, device);
    const sorted = [...days].sort();
    this.sql.exec(`INSERT INTO phones (id, first_day, last_day, setup_day) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET last_day = MAX(last_day, excluded.last_day), first_day = MIN(first_day, excluded.first_day),
      setup_day = COALESCE(setup_day, excluded.setup_day)`, device, sorted[0], sorted[sorted.length - 1], setupDay);
    if (this.#meta("pruned") !== today) { // once a day: per-phone activity older than 120 days isn't needed
      this.sql.exec("DELETE FROM active WHERE day < ?", addDays(today, -120));
      this.#setMeta("pruned", today);
    }
  }

  // The passcode belongs to one "generation" (wrangler.toml → CONSOLE_GENERATION). Raising that number and
  // redeploying lets the passcode be set again (forgotten passcode, or someone else got there first); counts stay.
  #generation() { return String(this.env?.CONSOLE_GENERATION ?? "1"); }
  #claimed() { return Boolean(this.#meta("hash")) && this.#meta("gen") === this.#generation(); }

  state() { return { claimed: this.#claimed() }; }

  /** First visit only. One at a time, so two people can't both "set" it at the same moment. */
  claim(passcode) {
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.#claimed()) return { error: "taken" };
      const salt = randomHex(16);
      const hash = await hashPasscode(passcode, salt);
      this.sql.exec("DELETE FROM sessions");
      this.#setMeta("salt", salt);
      this.#setMeta("hash", hash);
      this.#setMeta("gen", this.#generation());
      this.#setMeta("since", todayUTC());
      this.#setMeta("fails", "[]");
      return { token: this.#session() };
    });
  }

  /** One try at a time, so sending many guesses at once can't get past the 5-tries limit. */
  login(passcode) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const fails = JSON.parse(this.#meta("fails") || "[]").filter((t) => now - t < 15 * 60 * 1000);
      if (fails.length >= 5) return { error: "wait", retryAfter: Math.ceil((15 * 60 * 1000 - (now - fails[0])) / 1000) };
      if (!this.#claimed()) return { error: "unclaimed" };
      if (!sameText(await hashPasscode(passcode, this.#meta("salt")), this.#meta("hash"))) {
        fails.push(now);
        this.#setMeta("fails", JSON.stringify(fails));
        return { error: "wrong", left: Math.max(0, 5 - fails.length) };
      }
      this.#setMeta("fails", "[]");
      return { token: this.#session() };
    });
  }

  #session() {
    const token = randomHex(32);
    this.sql.exec("DELETE FROM sessions WHERE expires < ?", Date.now());
    this.sql.exec("INSERT INTO sessions (token, expires) VALUES (?, ?)", token, Date.now() + 12 * 60 * 60 * 1000);
    return token;
  }

  check(token) {
    return Boolean(token) && this.#claimed() && this.sql.exec("SELECT 1 FROM sessions WHERE token = ? AND expires > ?", token, Date.now()).toArray().length > 0;
  }

  logout(token) { this.sql.exec("DELETE FROM sessions WHERE token = ?", token); }

  // ── Personal links ─────────────────────────────────────────────────────

  contact() { return this.#meta("contact") || ""; }
  setContact(text) { this.#setMeta("contact", text); return this.contact(); }

  /** kind "solo" (one business) or "team" (a company: `devices` rep phones, plus a boss link for the boss's phone). */
  createBuyer(name, devices, amountCents, kind = "solo", phone = "", email = "") {
    const id = randomHex(16);
    const bossKey = kind === "team" ? randomHex(16) : null;
    const now = new Date().toISOString();
    this.sql.exec("INSERT INTO buyers (id, name, devices, amount_cents, created, kind, boss_key, phone, email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, name, devices, amountCents, now, kind, bossKey, phone, email);
    if (kind === "team") for (let n = 1; n <= devices; n++) this.sql.exec("INSERT INTO team_slots (key, buyer, n, created) VALUES (?, ?, ?, ?)", randomHex(16), id, n, now);
    return this.#buyer(id);
  }

  #buyer(id) {
    const b = this.sql.exec("SELECT * FROM buyers WHERE id = ?", id).toArray()[0];
    if (!b) return null;
    const all = this.sql.exec("SELECT device, label, first_at, last_at, off, role, rep_name, slot_key, released, boss_name FROM buyer_devices WHERE buyer = ? ORDER BY first_at", id).toArray()
      .map((d) => ({ device: d.device, label: d.label, firstAt: d.first_at, lastAt: d.last_at, off: Boolean(d.off), role: d.role,
        repName: d.boss_name || d.rep_name, slotKey: d.slot_key || null, released: Boolean(d.released) }));
    const slots = this.sql.exec("SELECT key, n, name FROM team_slots WHERE buyer = ? ORDER BY n", id).toArray()
      .map((r) => ({ n: r.n, key: r.key, name: r.name || "", phone: all.find((d) => d.slotKey === r.key && !d.released) || null,
        used: all.some((d) => d.slotKey === r.key) }));
    const devices = all.filter((d) => d.role !== "boss"), bosses = all.filter((d) => d.role === "boss");
    const businessType = b.business_type === "rentals" || b.business_type === "deliveries" ? b.business_type : null;
    const addonCents = Number.isInteger(b.addon_cents) && b.addon_cents >= 0 ? b.addon_cents : TYPE_ADDON_CENTS;
    return { id: b.id, name: b.name, kind: b.kind || "solo", devices: b.devices, bookKey: b.book_key || null, bookOff: Boolean(b.book_off),
      bookingsNew: b.book_key ? this.sql.exec("SELECT COUNT(*) AS n FROM bookings WHERE buyer = ? AND status = 'new'", id).toArray()[0].n : 0, invStore: b.inv_store || null, invName: b.inv_name || "", invAt: b.inv_at || null, businessType, bothTypes: Boolean(b.both_types), addonCents,
      addonMonthlyCents: b.both_types ? addonCents : 0,
      ordersOn: Boolean(b.orders_on), ordersSince: b.orders_since || null, ordersCents: Number.isInteger(b.orders_cents) ? b.orders_cents : null,
      warehouseOn: Boolean(b.wh_on), whKey: b.wh_key || null,
      shopLinks: this.sql.exec("SELECT COUNT(*) AS n FROM shop_links WHERE buyer = ?", id).toArray()[0].n,
      shopOrders: this.sql.exec("SELECT COUNT(*) AS n FROM shop_orders WHERE buyer = ?", id).toArray()[0].n,
      termsAt: b.terms_at || null, proTermsAt: b.pro_terms_at || null, amountCents: b.amount_cents, created: b.created, off: Boolean(b.off), phone: b.phone || "", email: b.email || "",
      phones: devices, active: devices.filter((d) => !d.off).length, bossKey: b.boss_key || null, bossPhones: bosses, bossPlaces: BOSS_PLACES, slots,
      invoices: b.kind === "team" ? this.sql.exec("SELECT COUNT(*) AS n FROM team_invoices WHERE buyer = ?", id).toArray()[0].n : 0,
      productCount: this.sql.exec("SELECT COUNT(*) AS n FROM company_products WHERE buyer = ?", id).toArray()[0].n,
      ...(() => {
        // Companies on Pro before reps were asked: their rep places (a solo business: 1 rep), so their price is unchanged.
        const reps = cleanReps(b.pro_reps) || (b.kind === "team" ? b.devices : 1);
        const price = proPrice(reps, Number(b.discount_pct) || 0);
        const notices = this.sql.exec("SELECT id, created, start_date, data FROM pro_notices WHERE buyer = ? ORDER BY created DESC LIMIT 20", id).toArray()
          .map((n) => ({ id: n.id, created: n.created, startDate: n.start_date, ...JSON.parse(n.data) }));
        return { notices, pro: Boolean(b.pro), discountPct: price.extraPct, proSince: b.pro_since || null, proReps: reps, proRepsSaved: cleanReps(b.pro_reps) !== null, proTierPct: price.tierPct, proTierLabel: price.tierLabel, proPrice: price, proMonthlyCents: price.netCents };
      })() };
  }

  /** Marlon Pro on or off for one company, and its discount (0–100 %). */
  setPro(id, pro, discountPct, reps = null, startDate = null) {
    const b = this.#buyer(id);
    if (!b) return null;
    const since = pro ? (b.pro ? b.proSince : new Date().toISOString()) : null;
    this.sql.exec("UPDATE buyers SET pro = ?, discount_pct = ?, pro_since = ?, pro_reps = COALESCE(?, pro_reps) WHERE id = ?", pro ? 1 : 0, discountPct, since, reps, id);
    // Switched on just now: a payment notice with the price agreed, kept in the company's record.
    const notice = pro && !b.pro ? this.proNotice(id, startDate) : null;
    return { buyer: this.#buyer(id), notice };
  }

  /** The customer agreed to the Marlon terms ("marlon") or the Marlon Pro terms ("pro"). The first agreement to a version
   *  is kept (agreeing again changes nothing). `at` is when they tapped "I agree" (a phone may have been offline then). */
  #agree(b, which, at) {
    if (which === "pro" && !b.pro) return { error: "notpro" };
    const col = which === "pro" ? "pro_terms" : "terms";
    const version = which === "pro" ? PRO_TERMS_VERSION : TERMS_VERSION;
    const cur = this.sql.exec(`SELECT ${col}_at AS at, ${col}_version AS v FROM buyers WHERE id = ?`, b.id).toArray()[0];
    if (!cur.at || cur.v !== version) this.sql.exec(`UPDATE buyers SET ${col}_at = ?, ${col}_version = ? WHERE id = ?`, at, version, b.id);
    const after = this.#buyer(b.id);
    return { ok: true, termsAt: after.termsAt, proTermsAt: after.proTermsAt };
  }
  /** A solo business's phone agrees (a team's reps don't: their boss agrees for the company, in the boss dashboard). */
  agreeTerms(key, device, which, at) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    if (b.kind === "team") return { error: "boss" };
    return this.#agree(b, which, at);
  }
  bossAgreeTerms(token, which, at) {
    const s = this.sql.exec("SELECT buyer, device FROM boss_sessions WHERE token = ? AND expires > ?", token, Date.now()).toArray()[0];
    if (!s) return { error: "signin" };
    const b = this.#buyer(s.buyer);
    if (!this.#bossDeviceOk(b, s.device)) return { error: "off" };
    return this.#agree(b, which, at);
  }

  /** The customer's name (already checked). */
  renameBuyer(id, name) {
    if (!this.#buyer(id)) return null;
    this.sql.exec("UPDATE buyers SET name = ? WHERE id = ?", name, id);
    return this.#buyer(id);
  }

  /** The buyer's phone and email (already checked). */
  setBuyerContact(id, phone, email) {
    if (!this.#buyer(id)) return null;
    this.sql.exec("UPDATE buyers SET phone = ?, email = ? WHERE id = ?", phone, email, id);
    return this.#buyer(id);
  }

  /** A payment notice for a Pro company at its current price, starting on `startDate` (YYYY-MM-DD). Kept for good. */
  proNotice(id, startDate) {
    const b = this.#buyer(id);
    if (!b) return null;
    const start = DAY.test(startDate || "") ? startDate : todayUTC();
    const n = { id: randomHex(12), created: new Date().toISOString(), startDate: start, company: b.name, kind: b.kind, price: b.proPrice };
    this.sql.exec("INSERT INTO pro_notices (id, buyer, created, start_date, data) VALUES (?, ?, ?, ?, ?)", n.id, id, n.created, start,
      JSON.stringify({ company: n.company, kind: n.kind, price: n.price }));
    return n;
  }

  /** A shelf photo from a Pro company's active phone: counts it against today's limit. → { ok } | { error } */
  async shelfAllow(key, device, phoneDay = null) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    if (!b.pro) return { error: "notpro" };
    if (!b.proTermsAt) return { error: "proterms", team: b.kind === "team" };
    let list = this.#products(b.id);
    if (b.invStore) { // linked: the store's shared list
      const inv = await this.#inv("products", b, null);
      if (inv.error) return inv;
      list = inv.products.map((p) => ({ id: p.id, name: p.name, size: "" }));
    }
    if (!list.length) return { error: "noproducts", team: b.kind === "team" };
    // "Today" is the phone's own date (so the limit resets at the rep's midnight), if it's within a day of the server's.
    const utc = todayUTC();
    const day = DAY.test(phoneDay || "") && phoneDay >= addDays(utc, -1) && phoneDay <= addDays(utc, 1) ? phoneDay : utc;
    const rep = b.kind === "team" ? device : "company";
    const n = this.sql.exec("SELECT n FROM shelf_rep_daily WHERE buyer = ? AND rep = ? AND day = ?", b.id, rep, day).toArray()[0]?.n || 0;
    if (n >= SHELF_REP_DAILY) return { error: "daily" };
    this.sql.exec("INSERT INTO shelf_rep_daily (buyer, rep, day, n) VALUES (?, ?, ?, 1) ON CONFLICT(buyer, rep, day) DO UPDATE SET n = n + 1", b.id, rep, day);
    this.sql.exec("DELETE FROM shelf_rep_daily WHERE day < ?", addDays(utc, -30));
    // The company's saved products (name and size), and the first photo of each as a reference (up to SHELF_REFS).
    const label = (p) => (p.size ? `${p.name} (${p.size})` : p.name);
    const refs = [];
    for (const p of list) {
      if (refs.length >= SHELF_REFS) break;
      const ph = this.sql.exec("SELECT image FROM product_photos WHERE buyer = ? AND product_id = ? ORDER BY created LIMIT 1", b.id, p.id).toArray()[0];
      if (ph) refs.push({ label: label(p), data: ph.image });
    }
    return { ok: true, products: list.map((p) => ({ id: p.id, label: label(p) })), refs };
  }

  // ── Marlon Pro · My Products ──────────────────────────────────────────────────────────────────────────────────
  #products(buyerId) {
    return this.sql.exec("SELECT id, name, size, price_cents, unit, position FROM company_products WHERE buyer = ? ORDER BY position, created", buyerId).toArray()
      .map((r) => ({ id: r.id, name: r.name, size: r.size, price: r.price_cents === null ? null : r.price_cents / 100, unit: r.unit }));
  }
  /** Who is asking: a company phone ({ key, device }) or a signed-in boss phone ({ boss }). Solo phones and bosses can edit. */
  #catalogWho(who, { edit = false } = {}) {
    let b = null;
    if (who?.boss) {
      const s = this.sql.exec("SELECT buyer, device FROM boss_sessions WHERE token = ? AND expires > ?", who.boss, Date.now()).toArray()[0];
      if (!s) return { error: "signin" };
      b = this.#buyer(s.buyer);
      if (!this.#bossDeviceOk(b, s.device)) return { error: "off" };
    } else {
      b = this.#activePhone(who?.key, who?.device);
      if (!b) return { error: "off" };
    }
    // A rental company's item list is its booking items (edited only in the owner dashboard's Booking items).
    if (isRentalList(b)) { if (edit) return { error: "readonly" }; return { b, canEdit: false, rental: true }; }
    const linked = Boolean(b.invStore);
    if (!b.pro && !linked && !b.ordersOn) return { error: "notpro", b }; // (Marlon Orders: the shop links show My Products)
    const canEdit = Boolean(who?.boss) || b.kind !== "team";
    if (edit && !canEdit) return { error: "readonly" };
    return { b, canEdit, linked };
  }
  /** A call to the linked Marlon Inventory store. → its answer | { error: "inv" } (not reachable) | { error: "notlinked" } */
  async #inv(method, b, ...args) {
    if (!this.env.INV) return { error: "inv" };
    try {
      const r = await this.env.INV[method](b.invStore, b.id, ...args);
      return r && typeof r === "object" ? r : { error: "inv" };
    } catch { return { error: "inv" }; }
  }
  #invProduct(p, photos = null) {
    const out = { id: p.id, name: p.name, size: "", price: p.priceCents == null ? null : p.priceCents / 100, unit: normalizeUnit(p.unit), barcode: p.barcode || "", sku: p.sku || "", stock: Number(p.stock) || 0 };
    if (photos) out.photos = photos.filter((x) => x.product_id === p.id).map((x) => ({ id: x.id, thumb: x.thumb }));
    return out;
  }
  #bumpCatalog(id) { this.sql.exec("UPDATE buyers SET catalog_ver = catalog_ver + 1 WHERE id = ?", id); }
  async catalog(who, since = null) {
    const r = this.#catalogWho(who);
    if (r.error === "notpro") return { pro: false };
    if (r.error) return r;
    if (r.rental) { // the booking items: the same list the booking page shows, with photos and how many the company owns
      const version = `r${this.sql.exec("SELECT catalog_ver FROM buyers WHERE id = ?", r.b.id).toArray()[0].catalog_ver}`;
      const base = { pro: r.b.pro, rental: true, canEdit: false, team: true, version };
      if (since === version) return { ...base, unchanged: true };
      return { ...base, products: this.#bookItems(r.b.id, { thumbs: true }).map((i) => ({ id: i.id, name: i.name, size: "", price: i.priceCents === null ? null : i.priceCents / 100,
        unit: "each", owned: i.qty, photos: i.thumb ? [{ id: i.id, thumb: i.thumb }] : [] })) };
    }
    if (r.linked) {
      const inv = await this.#inv("products", r.b, SINCE(since));
      if (inv.error) return inv;
      const base = { pro: r.b.pro, linked: true, store: r.b.invName, location: inv.location || "", canEdit: r.canEdit, team: r.b.kind === "team", version: `i${inv.version}` };
      if (inv.unchanged) return { ...base, unchanged: true };
      const photos = this.sql.exec("SELECT id, product_id, thumb FROM product_photos WHERE buyer = ? ORDER BY created", r.b.id).toArray();
      return { ...base, products: inv.products.map((p) => this.#invProduct(p, photos)) };
    }
    const photos = this.sql.exec("SELECT id, product_id, thumb FROM product_photos WHERE buyer = ? ORDER BY created", r.b.id).toArray();
    const ver = this.sql.exec("SELECT catalog_ver FROM buyers WHERE id = ?", r.b.id).toArray()[0].catalog_ver;
    return { pro: true, canEdit: r.canEdit, team: r.b.kind === "team", version: ver,
      products: this.#products(r.b.id).map((p) => ({ ...p, photos: photos.filter((x) => x.product_id === p.id).map((x) => ({ id: x.id, thumb: x.thumb })) })) };
  }
  async catalogSave(who, p) {
    const r = this.#catalogWho(who, { edit: true });
    if (r.error) return r;
    if (r.linked) { // saved in the store's shared list (the size becomes part of the name there)
      const name = p.size ? `${p.name} ${p.size}` : p.name;
      const s = await this.#inv("save", r.b, { id: p.id || null, name, priceCents: p.priceCents, unit: p.unit, ...(p.barcode !== undefined ? { barcode: p.barcode } : {}) });
      if (s.error) return s.error === "bad" ? { error: "unknown" } : s;
      return { ok: true, product: { id: s.id, name, size: "", price: p.priceCents == null ? null : p.priceCents / 100, unit: p.unit, barcode: p.barcode || "" } };
    }
    const id = r.b.id, now = new Date().toISOString();
    const clash = this.sql.exec("SELECT id FROM company_products WHERE buyer = ? AND lower(name) = lower(?) AND lower(size) = lower(?) AND id != ?", id, p.name, p.size, p.id || "").toArray()[0];
    if (clash) return { error: "duplicate" };
    if (p.id) {
      if (!this.sql.exec("SELECT 1 FROM company_products WHERE buyer = ? AND id = ?", id, p.id).toArray().length) return { error: "unknown" };
      this.sql.exec("UPDATE company_products SET name = ?, size = ?, price_cents = ?, unit = ?, updated = ? WHERE buyer = ? AND id = ?", p.name, p.size, p.priceCents, p.unit, now, id, p.id);
    } else {
      const n = this.sql.exec("SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS m FROM company_products WHERE buyer = ?", id).toArray()[0];
      const max = r.b.ordersOn ? ORDERS_MAX_PRODUCTS : SHELF_MAX_PRODUCTS;
      if (n.n >= max) return { error: "limit", max };
      p.id = `cp_${randomHex(8)}`;
      this.sql.exec("INSERT INTO company_products (buyer, id, name, size, price_cents, unit, position, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, p.id, p.name, p.size, p.priceCents, p.unit, n.m + 1, now, now);
    }
    this.#bumpCatalog(id);
    return { ok: true, product: this.#products(id).find((x) => x.id === p.id) };
  }
  async catalogDelete(who, productId) {
    const r = this.#catalogWho(who, { edit: true });
    if (r.error) return r;
    if (r.linked) {
      const d = await this.#inv("remove", r.b, productId);
      if (d.error) return d;
      this.sql.exec("DELETE FROM product_photos WHERE buyer = ? AND product_id = ?", r.b.id, productId);
      return { ok: true };
    }
    this.sql.exec("DELETE FROM product_photos WHERE buyer = ? AND product_id = ?", r.b.id, productId);
    this.sql.exec("DELETE FROM company_products WHERE buyer = ? AND id = ?", r.b.id, productId);
    this.#bumpCatalog(r.b.id);
    return { ok: true };
  }
  catalogPhoto(who, productId, image, thumb) {
    const r = this.#catalogWho(who, { edit: true });
    if (r.error) return r;
    if (!r.linked && !this.sql.exec("SELECT 1 FROM company_products WHERE buyer = ? AND id = ?", r.b.id, productId).toArray().length) return { error: "unknown" };
    if (this.sql.exec("SELECT COUNT(*) AS n FROM product_photos WHERE buyer = ? AND product_id = ?", r.b.id, productId).toArray()[0].n >= PRODUCT_PHOTOS) return { error: "photos" };
    const photo = { id: `ph_${randomHex(8)}`, thumb };
    this.sql.exec("INSERT INTO product_photos (buyer, product_id, id, image, thumb, created) VALUES (?, ?, ?, ?, ?, ?)", r.b.id, productId, photo.id, image, thumb, new Date().toISOString());
    this.#bumpCatalog(r.b.id);
    return { ok: true, photo };
  }
  catalogPhotoDelete(who, productId, photoId) {
    const r = this.#catalogWho(who, { edit: true });
    if (r.error) return r;
    this.sql.exec("DELETE FROM product_photos WHERE buyer = ? AND product_id = ? AND id = ?", r.b.id, productId, photoId);
    this.#bumpCatalog(r.b.id);
    return { ok: true };
  }
  catalogPhotoGet(who, photoId) {
    const r = this.#catalogWho(who);
    if (r.error) return r;
    if (r.rental) { const it = this.sql.exec("SELECT photo FROM book_items WHERE buyer = ? AND id = ?", r.b.id, photoId).toArray()[0]; return it?.photo ? { ok: true, image: it.photo } : { error: "unknown" }; }
    const row = this.sql.exec("SELECT image FROM product_photos WHERE buyer = ? AND id = ?", r.b.id, photoId).toArray()[0]; // only this company's photos
    return row ? { ok: true, image: row.image } : { error: "unknown" };
  }
  /** A solo phone's own product list becomes My Products, once, while the company has none saved yet. */
  async catalogSeed(who, list) {
    const r = this.#catalogWho(who, { edit: true });
    if (r.error) return r;
    if (r.b.kind === "team" || who?.boss) return { error: "readonly" };
    if (r.linked) { // the phone's own products merge into the store's list (same name or barcode = the same product)
      const m = await this.#inv("merge", r.b, list.map((p) => ({ name: p.name, priceCents: p.priceCents, unit: p.unit, barcode: p.barcode || "" })));
      return m.error ? m : { ok: true, seeded: m.added, matched: m.matched };
    }
    if (this.#products(r.b.id).length) return { ok: true, seeded: 0 };
    const now = new Date().toISOString(), seen = new Set();
    let pos = 0;
    for (const p of list.slice(0, r.b.ordersOn ? ORDERS_MAX_PRODUCTS : SHELF_MAX_PRODUCTS)) {
      const k = p.name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      this.sql.exec("INSERT INTO company_products (buyer, id, name, size, price_cents, unit, position, created, updated) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?)",
        r.b.id, `cp_${randomHex(8)}`, p.name, p.priceCents, p.unit, ++pos, now, now);
    }
    this.#bumpCatalog(r.b.id);
    return { ok: true, seeded: pos };
  }

  // ── Linked Marlon Inventory ───────────────────────────────────────────────────────────────────────────────
  /** Invoices from a linked company's phone: they take stock off at the store (Inventory applies only the difference). */
  async linkSale(key, device, invoices) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    if (!b.invStore) return { error: "notlinked" };
    const d = b.phones.find((x) => x.device === device), by = String((b.kind === "team" ? d?.repName : b.name) || d?.label || "").slice(0, 60); // who made the invoice (Power Dashboard activity)
    return this.#inv("sale", b, (Array.isArray(invoices) ? invoices : []).map((i) => (i && typeof i === "object" ? { ...i, by } : i)));
  }
  /** For the Inventory console's company picker. */
  linkCompanies() {
    return { companies: this.sql.exec("SELECT id, name, kind, pro, inv_store FROM buyers WHERE off = 0 ORDER BY name COLLATE NOCASE").toArray()
      .map((r) => ({ id: r.id, name: r.name, kind: r.kind || "solo", pro: Boolean(r.pro), invStore: r.inv_store || null })) };
  }
  /** Inventory links a store to this company (or unlinks, storeId null). Answers the company's saved products to merge. */
  setInvLink(buyerId, storeId, storeName) {
    const b = this.#buyer(buyerId);
    if (!b) return { error: "unknown" };
    if (!storeId) { this.sql.exec("UPDATE buyers SET inv_store = NULL, inv_name = NULL, inv_at = NULL WHERE id = ?", b.id); return { ok: true }; }
    this.sql.exec("UPDATE buyers SET inv_store = NULL, inv_name = NULL, inv_at = NULL WHERE inv_store = ? AND id != ?", storeId, b.id); // one company per store
    this.sql.exec("UPDATE buyers SET inv_store = ?, inv_name = ?, inv_at = ? WHERE id = ?", storeId, storeName, b.invStore === storeId && b.invAt ? b.invAt : new Date().toISOString(), b.id);
    return { ok: true, buyer: { id: b.id, name: b.name },
      products: this.#products(b.id).map((p) => ({ name: p.size ? `${p.name} ${p.size}` : p.name, priceCents: p.price == null ? null : Math.round(p.price * 100), unit: p.unit })) };
  }

  buyers() {
    const list = this.sql.exec("SELECT id FROM buyers ORDER BY created DESC").toArray().map((r) => this.#buyer(r.id));
    const totalCents = this.sql.exec("SELECT COALESCE(SUM(amount_cents), 0) AS t FROM buyers").toArray()[0].t;
    const proMonthly = list.filter((b) => b.pro && !b.off).reduce((t, b) => t + b.proMonthlyCents, 0);
    const addonMonthly = list.filter((b) => !b.off).reduce((t, b) => t + b.addonMonthlyCents, 0);
    return { buyers: list, totalCents, proMonthlyCents: proMonthly, addonMonthlyCents: addonMonthly, typeAddonCents: TYPE_ADDON_CENTS, proRepCents: PRO_REP_CENTS, teamTiers: TIER_LABELS, contact: this.contact() };
  }

  /** Deletes a buyer or team completely: its phones, rep links, boss phones, passcode, sessions and team invoices. */
  deleteBuyer(id) {
    if (!this.#buyer(id)) return false;
    for (const t of ["buyer_devices", "team_slots", "team_invoices", "boss_paid", "boss_sessions", "team_credits", "shelf_daily", "shelf_rep_daily", "pro_notices", "team_orders", "company_products", "product_photos", "book_items", "bookings", "rental_records", "boss_returns", "shop_links", "shop_orders", "shop_oos"]) this.sql.exec(`DELETE FROM ${t} WHERE buyer = ?`, id);
    this.sql.exec("DELETE FROM buyers WHERE id = ?", id);
    return true;
  }

  /** What's left anywhere for a buyer (used by the tests to prove a delete leaves nothing). */
  leftovers(id) {
    const n = (t, col = "buyer") => this.sql.exec(`SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = ?`, id).toArray()[0].n;
    return { buyers: n("buyers", "id"), devices: n("buyer_devices"), slots: n("team_slots"), invoices: n("team_invoices"), paid: n("boss_paid"), sessions: n("boss_sessions"),
      credits: n("team_credits"), shelf: n("shelf_daily") + n("shelf_rep_daily"), notices: n("pro_notices"), orders: n("team_orders"), products: n("company_products"), photos: n("product_photos"), bookItems: n("book_items"), bookings: n("bookings"),
      rentalRecords: n("rental_records"), bossReturns: n("boss_returns"), shopLinks: n("shop_links"), shopOrders: n("shop_orders"), shopOos: n("shop_oos") };
  }

  setBuyerOff(id, off) {
    this.sql.exec("UPDATE buyers SET off = ? WHERE id = ?", off ? 1 : 0, id);
    return this.#buyer(id);
  }

  /** Switching a phone back on needs a free place (the buyer may have used it for another phone meanwhile). */
  setDeviceOff(id, device, off) {
    const b = this.#buyer(id);
    const boss = b?.bossPhones.find((x) => x.device === device);
    if (boss) {
      if (!off && boss.off && b.bossPhones.filter((x) => !x.off).length >= BOSS_PLACES) return { error: "full" };
      this.sql.exec("UPDATE buyer_devices SET off = ? WHERE buyer = ? AND device = ?", off ? 1 : 0, id, device);
      if (off) this.sql.exec("DELETE FROM boss_sessions WHERE buyer = ? AND device = ?", id, device);
      return { buyer: this.#buyer(id) };
    }
    const d = b?.phones.find((x) => x.device === device);
    if (!d) return { error: "unknown" };
    if (!off && d.off && b.active >= b.devices) return { error: "full" };
    if (!off && d.slotKey && !b.slots.some((x) => x.key === d.slotKey)) return { error: "replaced" };
    if (!off && d.released) return { error: "released" };
    this.sql.exec("UPDATE buyer_devices SET off = ? WHERE buyer = ? AND device = ?", off ? 1 : 0, id, device);
    return { buyer: this.#buyer(id) };
  }

  /**
   * A phone opening a personal link. All in one step (no waiting in between), so two phones can't both take the
   * last place. A phone already on the list keeps its place; a new one gets a free place or is turned away.
   */
  /** A link's key: a buyer's own link (solo, or a team made before personal rep links), or one rep's personal link. */
  #resolve(key) {
    const b = this.#buyer(key);
    if (b) return { b, slot: null };
    const s = this.sql.exec("SELECT buyer FROM team_slots WHERE key = ?", key).toArray()[0];
    return s ? { b: this.#buyer(s.buyer), slot: key } : { b: null, slot: null };
  }

  activate(key, device, label, { onlyKnown = false } = {}) {
    const { b, slot } = this.#resolve(key);
    const id = b?.id;
    if (!b) return { ok: false, reason: "unknown" };
    if (b.off) return { ok: false, reason: "off" };
    const now = new Date().toISOString();
    const d = b.phones.find((x) => x.device === device);
    if (d) {
      if (d.off) return { ok: false, reason: "off" };
      this.sql.exec("UPDATE buyer_devices SET last_at = ? WHERE buyer = ? AND device = ?", now, id, device);
      return { ok: true, team: b.kind === "team", company: b.kind === "team" ? b.name : "", pro: b.pro, orders: b.ordersOn, ...linkInfo(b), termsAt: b.termsAt, proTermsAt: b.proTermsAt, businessType: b.businessType, bothTypes: b.bothTypes };
    }
    if (onlyKnown) return { ok: false, reason: "off" };
    // A rep's personal link belongs to the first phone that opened it: any other phone is turned away.
    // (A rep the boss switched off has "released" the link: the next phone may take it.)
    if (slot && b.phones.some((x) => x.slotKey === slot && !x.released)) return { ok: false, reason: "full" };
    if (b.active >= b.devices) return { ok: false, reason: "full" };
    const slotName = slot ? b.slots.find((x) => x.key === slot)?.name || "" : "";
    this.sql.exec("INSERT INTO buyer_devices (buyer, device, label, first_at, last_at, slot_key, boss_name) VALUES (?, ?, ?, ?, ?, ?, ?)", id, device, label, now, now, slot, slotName);
    return { ok: true, team: b.kind === "team", company: b.kind === "team" ? b.name : "", repName: slotName, pro: b.pro, orders: b.ordersOn, ...linkInfo(b), termsAt: b.termsAt, proTermsAt: b.proTermsAt, businessType: b.businessType, bothTypes: b.bothTypes };
  }

  /** A company's first phone says what kind of business it is. Kept only while none is chosen (the first answer wins). */
  chooseType(key, device, type) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    if (!b.businessType) this.sql.exec("UPDATE buyers SET business_type = ? WHERE id = ? AND business_type IS NULL", type, b.id);
    const after = this.#buyer(b.id);
    return { businessType: after.businessType, bothTypes: after.bothTypes };
  }

  /** The maker switches the second business type on or off (a paid add-on) and sets its monthly price. */
  setTypes(id, { both, addonCents = null, type = null }) {
    const b = this.#buyer(id);
    if (!b) return null;
    if (type && !b.businessType) this.sql.exec("UPDATE buyers SET business_type = ? WHERE id = ?", type, id);
    this.sql.exec("UPDATE buyers SET both_types = ?, addon_cents = COALESCE(?, addon_cents) WHERE id = ?", both ? 1 : 0, addonCents, id);
    return { buyer: this.#buyer(id) };
  }

  /** What a link is, without using it up (shown before switching a phone to it). */
  linkInfo(key) {
    const { b, slot } = this.#resolve(key);
    if (!b) return { ok: false };
    const n = slot ? b.slots.find((x) => x.key === slot)?.n : null;
    return { ok: true, kind: b.kind, company: b.kind === "team" ? b.name : "", rep: n ?? null };
  }

  // ── Teams: reps send their invoices; the boss sees them all ───────────

  /** Invoices from a rep phone (saved there first). Only an active rep of an active team; the same id overwrites. */
  /** A new personal link for rep n; the old link stops working and the phone on it is switched off. */
  replaceRepLink(id, n) {
    const row = this.sql.exec("SELECT key FROM team_slots WHERE buyer = ? AND n = ?", id, n).toArray()[0];
    if (!row) return null;
    const key = randomHex(16);
    this.sql.exec("UPDATE buyer_devices SET off = 1 WHERE buyer = ? AND slot_key = ?", id, row.key);
    this.sql.exec("DELETE FROM team_slots WHERE key = ?", row.key);
    this.sql.exec("INSERT INTO team_slots (key, buyer, n, created) VALUES (?, ?, ?, ?)", key, id, n, new Date().toISOString());
    return { key, buyer: this.#buyer(id) };
  }

  teamSync(key, device, repName, invoices, credits = [], orders = []) {
    const { b } = this.#resolve(key);
    const id = b?.id;
    if (!b || b.kind !== "team") return { ok: false, reason: "unknown" };
    const d = b.phones.find((x) => x.device === device);
    if (b.off || !d || d.off) return { ok: false, reason: "off" };
    const now = new Date().toISOString();
    this.sql.exec("UPDATE buyer_devices SET last_at = ?, rep_name = ? WHERE buyer = ? AND device = ?", now, repName, id, device);
    const stored = [];
    const bossPaid = new Map(this.sql.exec("SELECT id, paid_at FROM boss_paid WHERE buyer = ?", id).toArray().map((r) => [r.id, r.paid_at]));
    const bossRet = new Set(this.sql.exec("SELECT id FROM boss_returns WHERE buyer = ?", id).toArray().map((r) => r.id));
    for (const inv of invoices) {
      // The owner did this rental's return on the owner dashboard: until the phone has it, its older copy never undoes it.
      if (bossRet.has(inv.id)) {
        if (inv.rental?.returned) { this.sql.exec("DELETE FROM boss_returns WHERE buyer = ? AND id = ?", id, inv.id); bossRet.delete(inv.id); }
        else {
          const was = this.sql.exec("SELECT data FROM team_invoices WHERE buyer = ? AND id = ?", id, inv.id).toArray()[0];
          const old = was ? JSON.parse(was.data) : null;
          if (old?.rental?.returned) Object.assign(inv, { items: old.items, total: old.total, rental: old.rental });
        }
      }
      // The boss marked it paid: an older "not paid" copy from the phone never undoes that.
      if (bossPaid.has(inv.id) && inv.payment?.status !== "paid") {
        inv.payment = { ...(inv.payment || { method: "boss", termsDays: null, dueDate: "" }), status: "paid", paidAt: bossPaid.get(inv.id), markedBy: "boss" };
      }
      this.sql.exec(`INSERT INTO team_invoices (buyer, device, id, data, updated) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(buyer, id) DO UPDATE SET data = excluded.data, updated = excluded.updated, device = excluded.device`, id, device, inv.id, JSON.stringify(inv), now);
      stored.push(inv.id);
    }
    const storedCredits = [];
    for (const cn of credits) {
      this.sql.exec(`INSERT INTO team_credits (buyer, device, id, data, updated) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(buyer, id) DO UPDATE SET data = excluded.data, updated = excluded.updated, device = excluded.device`, id, device, cn.id, JSON.stringify(cn), now);
      storedCredits.push(cn.id);
    }
    // Shelf orders: Marlon Pro only (the name and signature arrive already encrypted in `sealed`).
    const storedOrders = [];
    if (b.pro) {
      for (const { order, sealed } of orders) {
        this.sql.exec(`INSERT INTO team_orders (buyer, device, id, data, sealed, updated) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(buyer, id) DO UPDATE SET data = excluded.data, sealed = excluded.sealed, updated = excluded.updated, device = excluded.device`, id, device, order.id, JSON.stringify(order), sealed, now);
        storedOrders.push(order.id);
      }
    }
    // What the boss marked paid on this phone's invoices, so the phone shows it too.
    const paid = this.sql.exec("SELECT p.id, p.paid_at FROM boss_paid p JOIN team_invoices t ON t.buyer = p.buyer AND t.id = p.id WHERE p.buyer = ? AND t.device = ?", id, device)
      .toArray().map((r) => ({ id: r.id, paidAt: r.paid_at }));
    // Returns the owner did on the owner dashboard for this phone's rentals (still encrypted: the route opens them).
    const returns = this.sql.exec("SELECT r.id, r.sealed FROM boss_returns r JOIN team_invoices t ON t.buyer = r.buyer AND t.id = r.id WHERE r.buyer = ? AND t.device = ?", id, device).toArray()
      .map((r) => ({ id: r.id, sealed: r.sealed }));
    return { ok: true, stored, storedCredits, storedOrders, paid, returns };
  }

  // ── Rental history: the full signed agreement of each rental, from the staff phone ─────────────────────────────
  /** The staff phone sends a rental's agreement: "main" (no pictures) and/or pictures, already encrypted by the route.
   *  `keep` (with main) lists every picture the agreement has now; pictures no longer on it are removed. */
  rentalRecordSave(key, device, invId, parts, keep = null) {
    const { b } = this.#resolve(key);
    if (!b || b.kind !== "team") return { error: "unknown" };
    const d = b.phones.find((x) => x.device === device);
    if (b.off || !d || d.off) return { error: "off" };
    const now = new Date().toISOString();
    for (const x of parts) this.sql.exec(`INSERT INTO rental_records (buyer, id, part, sealed, hash, updated) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(buyer, id, part) DO UPDATE SET sealed = excluded.sealed, hash = excluded.hash, updated = excluded.updated`, b.id, invId, x.part, x.sealed, x.hash, now);
    if (Array.isArray(keep)) {
      const want = new Set(["main", "return", ...keep]);
      for (const r of this.sql.exec("SELECT part FROM rental_records WHERE buyer = ? AND id = ?", b.id, invId).toArray()) if (!want.has(r.part)) this.sql.exec("DELETE FROM rental_records WHERE buyer = ? AND id = ? AND part = ?", b.id, invId, r.part);
    }
    return { ok: true, saved: parts.map((x) => x.part) };
  }
  /** The owner opens a rental from the history: the invoice the dashboard has, and the agreement's parts (encrypted). */
  bossRentalRecord(token, invId) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    const row = this.sql.exec("SELECT device, data FROM team_invoices WHERE buyer = ? AND id = ?", b.id, invId).toArray()[0];
    if (!row) return { error: "unknown" };
    const parts = this.sql.exec("SELECT part, sealed, updated FROM rental_records WHERE buyer = ? AND id = ?", b.id, invId).toArray().map((r) => ({ part: r.part, sealed: r.sealed, updated: r.updated }));
    return { ok: true, invoice: { ...JSON.parse(row.data), rep: row.device }, parts, company: b.name };
  }
  /** The owner does a rental's return on the owner dashboard: what came back, the charges, the deposit off, the customer's
   *  signature. The dashboard copy is updated now (the items are free to book again at once) and the staff phone takes the
   *  return the next time it's online. `ret` is already checked; `sealed` (the whole return) and `pickup` are encrypted. */
  bossRentalReturn(token, invId, ret, sealed, pickup) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    const row = this.sql.exec("SELECT data FROM team_invoices WHERE buyer = ? AND id = ?", b.id, invId).toArray()[0];
    if (!row) return { error: "unknown" };
    const inv = JSON.parse(row.data);
    if (!inv.rental) return { error: "notrental" };
    if (inv.rental.returned) return { error: "returned", invoice: inv };
    const c = (n) => Math.round(Number(n || 0) * 100);
    const kept = (inv.items || []).filter((it) => !String(it.pid || "").startsWith("rc:"));
    const charges = ret.lines.map((l) => ({ name: l.name, qty: l.qty, unit: "each", price: l.price, total: c(l.qty * l.price) / 100, pid: l.productId }));
    inv.items = [...kept, ...charges];
    const subtotal = inv.items.reduce((t, it) => t + c(it.total), 0);
    if (inv.credit) inv.subtotal = subtotal / 100;
    inv.total = Math.max(0, subtotal - c(inv.credit?.amount)) / 100;
    inv.rental = { ...inv.rental, returned: true, returnDate: ret.returnDate, lateDays: ret.lateDays, pickupSigned: true, returnedBy: "boss",
      check: ret.check.map((x) => ({ name: x.name, qty: x.qty, back: x.back, missing: x.missing, damaged: x.damaged, note: x.note, condition: x.condition, extra: x.extra })) };
    const now = new Date().toISOString();
    this.sql.exec("UPDATE team_invoices SET data = ?, updated = ? WHERE buyer = ? AND id = ?", JSON.stringify(inv), now, b.id, invId);
    this.sql.exec("INSERT OR REPLACE INTO boss_returns (buyer, id, sealed, created) VALUES (?, ?, ?, ?)", b.id, invId, sealed, now);
    this.sql.exec(`INSERT INTO rental_records (buyer, id, part, sealed, hash, updated) VALUES (?, ?, 'return', ?, 'boss', ?)
      ON CONFLICT(buyer, id, part) DO UPDATE SET sealed = excluded.sealed, hash = excluded.hash, updated = excluded.updated`, b.id, invId, sealed, now);
    if (pickup) this.sql.exec(`INSERT INTO rental_records (buyer, id, part, sealed, hash, updated) VALUES (?, ?, 'pickup', ?, 'boss', ?)
      ON CONFLICT(buyer, id, part) DO UPDATE SET sealed = excluded.sealed, hash = excluded.hash, updated = excluded.updated`, b.id, invId, pickup, now);
    return { ok: true, invoice: inv };
  }

  /** The boss ticks an invoice as paid (the only change the boss can make). */
  bossMarkPaid(token, invoiceId) {
    const s = this.sql.exec("SELECT buyer, device FROM boss_sessions WHERE token = ? AND expires > ?", token, Date.now()).toArray()[0];
    if (!s) return { error: "signin" };
    const b = this.#buyer(s.buyer);
    if (!this.#bossDeviceOk(b, s.device)) return { error: "off" };
    const row = this.sql.exec("SELECT data FROM team_invoices WHERE buyer = ? AND id = ?", b.id, invoiceId).toArray()[0];
    if (!row) return { error: "unknown" };
    const inv = JSON.parse(row.data);
    if (inv.payment?.status === "paid") return { ok: true, invoice: inv };
    const paidAt = new Date().toISOString();
    this.sql.exec("INSERT OR IGNORE INTO boss_paid (buyer, id, paid_at) VALUES (?, ?, ?)", b.id, invoiceId, paidAt);
    inv.payment = { ...(inv.payment || { method: "boss", termsDays: null, dueDate: "" }), status: "paid", paidAt, markedBy: "boss" };
    this.sql.exec("UPDATE team_invoices SET data = ? WHERE buyer = ? AND id = ?", JSON.stringify(inv), b.id, invoiceId);
    return { ok: true, invoice: inv };
  }

  #bossBuyer(bossKey) {
    const r = this.sql.exec("SELECT id FROM buyers WHERE boss_key = ?", bossKey).toArray()[0];
    return r ? this.#buyer(r.id) : null;
  }

  /** The boss's phone opening the boss link (BOSS_PLACES phones: on iPhone, Safari and the Home Screen count apart). */
  bossActivate(bossKey, device, label) {
    const b = this.#bossBuyer(bossKey);
    if (!b) return { ok: false, reason: "unknown" };
    if (b.off) return { ok: false, reason: "off" };
    const d = b.bossPhones.find((x) => x.device === device);
    const now = new Date().toISOString();
    const claimed = Boolean(this.sql.exec("SELECT boss_hash FROM buyers WHERE id = ?", b.id).toArray()[0].boss_hash);
    if (d) {
      if (d.off) return { ok: false, reason: "off" };
      this.sql.exec("UPDATE buyer_devices SET last_at = ? WHERE buyer = ? AND device = ?", now, b.id, device);
      return { ok: true, claimed, company: b.name };
    }
    if (b.bossPhones.filter((x) => !x.off).length >= BOSS_PLACES) return { ok: false, reason: "full" };
    this.sql.exec("INSERT INTO buyer_devices (buyer, device, label, first_at, last_at, role) VALUES (?, ?, ?, ?, ?, 'boss')", b.id, device, label, now, now);
    return { ok: true, claimed, company: b.name };
  }

  #bossDeviceOk(b, device) { const d = b?.bossPhones.find((x) => x.device === device); return Boolean(b && !b.off && d && !d.off); }

  bossPasscode(bossKey, device, passcode, claim) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const b = this.#bossBuyer(bossKey);
      if (!this.#bossDeviceOk(b, device)) return { error: "off" };
      const row = this.sql.exec("SELECT boss_salt, boss_hash, boss_fails FROM buyers WHERE id = ?", b.id).toArray()[0];
      const now = Date.now();
      if (claim) {
        if (row.boss_hash) return { error: "taken" };
        const salt = randomHex(16);
        this.sql.exec("UPDATE buyers SET boss_salt = ?, boss_hash = ?, boss_fails = '[]' WHERE id = ?", salt, await hashPasscode(passcode, salt), b.id);
      } else {
        const fails = JSON.parse(row.boss_fails || "[]").filter((t) => now - t < 15 * 60 * 1000);
        if (fails.length >= 5) return { error: "wait", retryAfter: Math.ceil((15 * 60 * 1000 - (now - fails[0])) / 1000) };
        if (!row.boss_hash) return { error: "unclaimed" };
        if (!sameText(await hashPasscode(passcode, row.boss_salt), row.boss_hash)) {
          fails.push(now);
          this.sql.exec("UPDATE buyers SET boss_fails = ? WHERE id = ?", JSON.stringify(fails), b.id);
          return { error: "wrong", left: Math.max(0, 5 - fails.length) };
        }
        this.sql.exec("UPDATE buyers SET boss_fails = '[]' WHERE id = ?", b.id);
      }
      const token = randomHex(32);
      this.sql.exec("DELETE FROM boss_sessions WHERE expires < ?", now);
      this.sql.exec("INSERT INTO boss_sessions (token, buyer, device, expires) VALUES (?, ?, ?, ?)", token, b.id, device, now + 12 * 60 * 60 * 1000);
      return { token };
    });
  }

  /** Everything the boss dashboard shows, for a signed-in boss phone that's still switched on. */
  async bossData(token) {
    const s = this.sql.exec("SELECT buyer, device FROM boss_sessions WHERE token = ? AND expires > ?", token, Date.now()).toArray()[0];
    if (!s) return { error: "signin" };
    const b = this.#buyer(s.buyer);
    if (!this.#bossDeviceOk(b, s.device)) return { error: "off" };
    // Shelf orders (Pro): who ordered is decrypted for the list; the signature itself comes on demand (order-signature).
    const orders = [];
    if (b.pro) {
      for (const r of this.sql.exec("SELECT device, data, sealed, updated FROM team_orders WHERE buyer = ?", b.id).toArray()) {
        let signer = "";
        try { signer = JSON.parse(await unseal(this.env, r.sealed)).signer || ""; } catch { /* key changed: the name can't be read */ }
        orders.push({ ...JSON.parse(r.data), signer, rep: r.device, receivedAt: r.updated });
      }
    }
    const invoices = this.sql.exec("SELECT device, data, updated FROM team_invoices WHERE buyer = ?", b.id).toArray()
      .map((r) => ({ ...JSON.parse(r.data), rep: r.device, receivedAt: r.updated }));
    const credits = b.pro ? this.sql.exec("SELECT device, data, updated FROM team_credits WHERE buyer = ?", b.id).toArray()
      .map((r) => ({ ...JSON.parse(r.data), rep: r.device, receivedAt: r.updated })) : [];
    return { company: b.name, places: b.devices, slots: this.#bossSlots(b), pro: b.pro, shopOrdersOn: b.ordersOn, booking: b.bookKey ? { key: b.bookKey, off: b.bookOff || b.off, newCount: b.bookingsNew } : null, ...linkInfo(b), businessType: b.businessType, bothTypes: b.bothTypes, termsAt: b.termsAt, proTermsAt: b.proTermsAt, credits, orders,
      reps: b.phones.map((d, i) => ({ device: d.device, name: d.repName || `Rep ${i + 1}`, label: d.label, off: d.off, lastSeen: d.lastAt })), invoices };
  }

  bossLogout(token) { this.sql.exec("DELETE FROM boss_sessions WHERE token = ?", token); }

  /** One shelf order's signature and the orderer's name, for a signed-in boss phone (Pro only). */
  async bossOrderSignature(token, orderId) {
    const s = this.sql.exec("SELECT buyer, device FROM boss_sessions WHERE token = ? AND expires > ?", token, Date.now()).toArray()[0];
    if (!s) return { error: "signin" };
    const b = this.#buyer(s.buyer);
    if (!this.#bossDeviceOk(b, s.device)) return { error: "off" };
    if (!b.pro) return { error: "unknown" };
    const row = this.sql.exec("SELECT sealed FROM team_orders WHERE buyer = ? AND id = ?", b.id, orderId).toArray()[0];
    if (!row) return { error: "unknown" };
    try { const x = JSON.parse(await unseal(this.env, row.sealed)); return { signer: x.signer || "", signature: x.signature || "", signedAt: x.signedAt || "" }; }
    catch { return { error: "unreadable" }; }
  }

  #bossSession(token) {
    const s = this.sql.exec("SELECT buyer, device FROM boss_sessions WHERE token = ? AND expires > ?", token, Date.now()).toArray()[0];
    if (!s) return { error: "signin" };
    const b = this.#buyer(s.buyer);
    if (!this.#bossDeviceOk(b, s.device)) return { error: "off" };
    return { b };
  }

  /** The boss's reps: one row per rep place the company paid for (the boss can't make more). */
  #bossSlots(b) {
    return b.slots.map((x) => ({ n: x.n, key: x.key, name: x.name || x.phone?.repName || "", used: x.used,
      phone: x.phone ? { label: x.phone.label, since: x.phone.firstAt, lastSeen: x.phone.lastAt, off: x.phone.off } : null }));
  }

  /** "Add rep": gives a name to a free rep place (place n, or the first free one) and returns its link. */
  bossAddRep(token, name, n = null) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    if (!b.slots.length) return { error: "legacy" };
    const free = (x) => !x.name && !x.phone;
    const slot = n ? b.slots.find((x) => x.n === n && free(x)) : b.slots.find(free);
    if (!slot) return { error: "full", places: b.devices };
    this.sql.exec("UPDATE team_slots SET name = ? WHERE key = ?", name, slot.key);
    return { ok: true, n: slot.n, key: slot.key, slots: this.#bossSlots(this.#buyer(b.id)) };
  }

  /**
   * "Switch off" a rep (e.g. they left): their phone stops working and the place — the same link — is free for a
   * new rep. Their invoices stay, under their name.
   */
  bossRepOff(token, n) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    const slot = b.slots.find((x) => x.n === n);
    if (!slot) return { error: "unknown" };
    this.sql.exec("UPDATE buyer_devices SET off = 1, released = 1 WHERE buyer = ? AND slot_key = ? AND released = 0", b.id, slot.key);
    this.sql.exec("UPDATE team_slots SET name = '' WHERE key = ?", slot.key);
    return { ok: true, slots: this.#bossSlots(this.#buyer(b.id)) };
  }

  // ── Marlon Orders: shops order from their distributor through a private link ─────────────────────────────────
  // A one-time paid add-on the maker switches on in the console (orders_on). A rep makes one link per shop (/o?s=<key>);
  // the shop's manager picks a 4-digit ordering password the first time (only a salted hash is kept; 5 wrong tries =
  // a 15-minute wait) and every order, edit or cancel needs it. The shop sees ONLY product names, sizes and units, and
  // its own orders' items, quantities, dates and status: never prices, totals, balances or reminders. Orders land on the
  // rep the shop belongs to, on the boss dashboard and (switched on by the maker for big companies) the warehouse link.
  // New → Packing (locked: the shop can't change it any more) → Packed → Delivered, or Cancelled.
  // Every query here is scoped to one company (the link's, the phone's, the boss session's or the warehouse key's).

  #ordersOk(b) { return Boolean(b && !b.off && b.ordersOn); }
  /** The company's products for the shop links (names, sizes and units only), alphabetical, without out-of-stock ones. */
  async #orderProducts(b) {
    const oosVer = this.sql.exec("SELECT oos_ver FROM buyers WHERE id = ?", b.id).toArray()[0]?.oos_ver || 0;
    let src, list;
    if (b.invStore) {
      const inv = await this.#inv("products", b, null);
      if (inv.error) return { error: "inv" };
      src = `i${inv.version}`;
      list = (inv.products || []).map((p) => ({ id: String(p.id), name: String(p.name || ""), size: "", unit: normalizeUnit(p.unit) }));
    } else if (isRentalList(b)) { src = "r"; list = []; }
    else {
      src = `c${this.sql.exec("SELECT catalog_ver FROM buyers WHERE id = ?", b.id).toArray()[0]?.catalog_ver || 0}`;
      list = this.#products(b.id).map((p) => ({ id: p.id, name: p.name, size: p.size || "", unit: normalizeUnit(p.unit) }));
    }
    const out = new Set(this.sql.exec("SELECT product FROM shop_oos WHERE buyer = ?", b.id).toArray().map((r) => r.product));
    const all = list.filter((p) => p.name).sort((x, y) => `${x.name} ${x.size}`.localeCompare(`${y.name} ${y.size}`, "en", { sensitivity: "base", numeric: true }));
    return { ver: `${src}.${oosVer}`, all, list: all.filter((p) => !out.has(p.id)), out };
  }
  /** The phone a shop link belongs to now: the rep on its place (a new rep on the same place takes over the shop), else the phone that made it. */
  #linkRep(b, link) {
    if (link.slot) { const d = b.phones.find((x) => x.slotKey === link.slot && !x.released); if (d) return d.device; }
    return link.device;
  }
  /** Shops with an overdue balance: shop name (lower case) → [{ due, amount }] of unpaid invoices that have a due date (teams). */
  #owedByShop(b) {
    const map = new Map();
    if (b.kind !== "team") return map;
    for (const r of this.sql.exec("SELECT data FROM team_invoices WHERE buyer = ?", b.id).toArray()) {
      let inv; try { inv = JSON.parse(r.data); } catch { continue; }
      const p = inv.payment; // (the phones and dashboards keep only those whose due date has passed, by their own calendar)
      if (!p || p.status !== "unpaid" || !/^\d{4}-\d{2}-\d{2}$/.test(p.dueDate || "") || p.dueDate > todayUTC()) continue;
      const k = shopKey(inv.store);
      if (!k) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push({ due: p.dueDate, amount: Math.round((Number(inv.total) || 0) * 100) / 100, number: inv.number || null });
    }
    return map;
  }
  #orderRow(id, buyer) { return this.sql.exec("SELECT * FROM shop_orders WHERE id = ? AND buyer = ?", id, buyer).toArray()[0] || null; }
  /** One order, for whoever is looking: "shop" (no prices, no balances, no rep), "rep", "boss" or "warehouse". */
  #orderOut(r, who, ctx = {}) {
    const lines = JSON.parse(r.lines || "[]").map((l) => ({ id: l.id, name: l.name, size: l.size || "", unit: l.unit || "each", qty: l.qty }));
    const base = { id: r.id, number: r.number, status: r.status, locked: r.status !== "new" || Boolean(r.invoice_id), delivery: r.delivery, note: r.note || "",
      lines, created: r.created, updated: r.updated, rev: r.rev };
    if (who === "shop") return base;
    const out = { ...base, shop: r.shop, address: r.address || "", link: r.link, packingAt: r.packing_at || null, packedAt: r.packed_at || null,
      deliveredAt: r.delivered_at || null, cancelledAt: r.cancelled_at || null, cancelledBy: r.cancelled_by || null };
    if (ctx.owed) { const o = ctx.owed.get(shopKey(r.shop)); if (o?.length) out.owed = o; }
    if (ctx.rep) out.rep = ctx.rep;
    if (who === "warehouse") return out;
    return { ...out, invoiceId: r.invoice_id || null, invoiceNumber: r.invoice_number ?? null, invoicedAt: r.invoiced_at || null, ...(ctx.invTotal !== undefined ? { invoiceTotal: ctx.invTotal } : {}) };
  }
  #shopLink(key) {
    const link = this.sql.exec("SELECT * FROM shop_links WHERE key = ?", key).toArray()[0];
    if (!link) return { state: "unknown" };
    const b = this.#buyer(link.buyer);
    if (!b) return { state: "unknown" };
    if (!this.#ordersOk(b) || link.off) return { state: "off", company: b.name };
    return { link, b };
  }
  /** Checks a shop's ordering password (5 wrong tries per 15 minutes per link). */
  async #shopPass(link, pass) {
    if (!link.pass_hash) return { error: "nopass" };
    const now = Date.now();
    const fails = JSON.parse(link.fails || "[]").filter((t) => now - t < 15 * 60 * 1000);
    if (fails.length >= 5) return { error: "wait", retryAfter: Math.ceil((15 * 60 * 1000 - (now - fails[0])) / 1000) };
    if (!sameText(await hashPasscode(pass, link.pass_salt), link.pass_hash)) {
      fails.push(now);
      this.sql.exec("UPDATE shop_links SET fails = ? WHERE key = ?", JSON.stringify(fails), link.key);
      return { error: "wrong", left: Math.max(0, 5 - fails.length) };
    }
    if (fails.length) this.sql.exec("UPDATE shop_links SET fails = '[]' WHERE key = ?", link.key);
    return { ok: true };
  }
  /** The shop page opens: the company, the shop's name, whether a password is set, and the products (unless unchanged). */
  async shopInfo(key, since = null) {
    const s = this.#shopLink(key);
    if (!s.link) return s;
    const p = await this.#orderProducts(s.b);
    if (p.error) return { state: "busy", company: s.b.name };
    this.sql.exec("UPDATE shop_links SET opened_at = ? WHERE key = ?", new Date().toISOString(), key);
    const base = { state: "ok", company: s.b.name, shop: s.link.shop, passSet: Boolean(s.link.pass_hash), ver: p.ver };
    return since === p.ver ? { ...base, unchanged: true } : { ...base, products: p.list.map((x) => ({ id: x.id, name: x.name, size: x.size, unit: x.unit })) };
  }
  shopSetPass(key, pass) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const s = this.#shopLink(key);
      if (!s.link) return s;
      if (s.link.pass_hash) return { error: "taken" };
      const salt = randomHex(16);
      this.sql.exec("UPDATE shop_links SET pass_salt = ?, pass_hash = ?, fails = '[]' WHERE key = ?", salt, await hashPasscode(pass, salt), key);
      return { ok: true };
    });
  }
  /** The shop's own orders (newest first, the last 60 days and anything still open). Needs the password. */
  async shopOrders(key, pass) {
    const s = this.#shopLink(key);
    if (!s.link) return s;
    const ok = await this.#shopPass(s.link, pass);
    if (ok.error) return ok;
    const from = new Date(Date.now() - 60 * 86_400_000).toISOString();
    return { ok: true, orders: this.sql.exec("SELECT * FROM shop_orders WHERE buyer = ? AND link = ? AND (created >= ? OR status IN ('new', 'packing', 'packed')) ORDER BY created DESC LIMIT 100",
      s.b.id, key, from).toArray().map((r) => this.#orderOut(r, "shop")) };
  }
  /** A new order, or an edit of one that's still New (not packing, not invoiced). Lines: [{ id, qty }]. */
  async shopOrder(key, pass, { id = null, lines, delivery, note }, origin = "") {
    const s = this.#shopLink(key);
    if (!s.link) return s;
    const ok = await this.#shopPass(s.link, pass);
    if (ok.error) return ok;
    const { b, link } = s;
    const p = await this.#orderProducts(b);
    if (p.error) return { error: "busy" };
    const byId = new Map(p.all.map((x) => [x.id, x]));
    const out = [], seen = new Set();
    for (const l of lines) {
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      const prod = byId.get(l.id);
      if (!prod) return { error: "gone" };
      if (p.out.has(l.id)) return { error: "oos", name: prod.size ? `${prod.name} ${prod.size}` : prod.name };
      out.push({ id: prod.id, name: prod.name, size: prod.size, unit: prod.unit, qty: l.qty });
    }
    if (!out.length) return { error: "empty" };
    const now = new Date().toISOString();
    if (id) {
      const r = this.#orderRow(id, b.id);
      if (!r || r.link !== key) return { error: "unknown" };
      if (r.status !== "new" || r.invoice_id) return { error: "locked", order: this.#orderOut(r, "shop") };
      this.sql.exec("UPDATE shop_orders SET lines = ?, delivery = ?, note = ?, updated = ?, rev = rev + 1 WHERE id = ?", JSON.stringify(out), delivery, note, now, id);
      const after = this.#orderRow(id, b.id);
      this.#orderPush(b, link, after, "edited", origin);
      return { ok: true, order: this.#orderOut(after, "shop") };
    }
    const today = this.sql.exec("SELECT COUNT(*) AS n FROM shop_orders WHERE link = ? AND created >= ?", key, `${todayUTC()}T00:00:00`).toArray()[0].n;
    if (today >= 30) return { error: "busy-day" };
    const number = (this.sql.exec("SELECT COALESCE(MAX(number), 0) AS n FROM shop_orders WHERE buyer = ?", b.id).toArray()[0].n || 0) + 1;
    const oid = `so_${randomHex(8)}`;
    this.sql.exec(`INSERT INTO shop_orders (id, buyer, link, number, shop, address, status, lines, delivery, note, created, updated, rev)
      VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, 1)`, oid, b.id, key, number, link.shop, link.address || "", JSON.stringify(out), delivery, note, now, now);
    const r = this.#orderRow(oid, b.id);
    this.#orderPush(b, link, r, "new", origin);
    return { ok: true, order: this.#orderOut(r, "shop") };
  }
  async shopCancel(key, pass, id, origin = "") {
    const s = this.#shopLink(key);
    if (!s.link) return s;
    const ok = await this.#shopPass(s.link, pass);
    if (ok.error) return ok;
    const r = this.#orderRow(id, s.b.id);
    if (!r || r.link !== key) return { error: "unknown" };
    if (r.status === "cancelled") return { ok: true, order: this.#orderOut(r, "shop") };
    if (r.status !== "new" || r.invoice_id) return { error: "locked", order: this.#orderOut(r, "shop") };
    const now = new Date().toISOString();
    this.sql.exec("UPDATE shop_orders SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'shop', updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    const after = this.#orderRow(id, s.b.id);
    this.#orderPush(s.b, s.link, after, "cancelled", origin);
    return { ok: true, order: this.#orderOut(after, "shop") };
  }
  /** A push alert to the rep's phone (even with Marlon closed), in the background. */
  #orderPush(b, link, r, kind, origin) {
    if (!SIGN_KEY_OK(this.env)) return;
    const device = this.#linkRep(b, link);
    this.ctx.waitUntil(this.#pushSigned(b.id, device, { type: "shoporder", kind, id: r.id, number: r.number, shop: r.shop, delivery: r.delivery }, origin || "mailto:noreply@invalid")
      .catch((e) => console.error("order push failed", e?.message)));
  }

  // The rep's phone.
  #repOrders(key, device) {
    const b = this.#activePhone(key, device);
    if (!b) return { error: "off" };
    if (!this.#ordersOk(b)) return { error: "notorders", b };
    return { b };
  }
  /** Links (and their orders) that belong to this phone: a team rep's own shops; a solo business's phones share all. */
  #myLinks(b, device) {
    const all = this.sql.exec("SELECT * FROM shop_links WHERE buyer = ? ORDER BY created", b.id).toArray();
    return b.kind === "team" ? all.filter((l) => this.#linkRep(b, l) === device) : all;
  }
  #linkOut(l, origin) {
    return { key: l.key, link: `${origin}/o?s=${l.key}`, shop: l.shop, address: l.address || "", created: l.created, passSet: Boolean(l.pass_hash), off: Boolean(l.off), openedAt: l.opened_at || null };
  }
  repOrders(key, device, origin) {
    const r = this.#repOrders(key, device);
    if (r.error === "notorders") return { ok: true, on: false };
    if (r.error) return r;
    const { b } = r;
    const links = this.#myLinks(b, device);
    const keys = new Set(links.map((l) => l.key));
    const owed = this.#owedByShop(b);
    const from = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const orders = this.sql.exec("SELECT * FROM shop_orders WHERE buyer = ? AND (created >= ? OR status IN ('new', 'packing', 'packed')) ORDER BY created DESC LIMIT 500", b.id, from).toArray()
      .filter((o) => keys.has(o.link)).map((o) => this.#orderOut(o, "rep", { owed }));
    const oos = this.sql.exec("SELECT product, name, since FROM shop_oos WHERE buyer = ? ORDER BY name COLLATE NOCASE", b.id).toArray().map((x) => ({ id: x.product, name: x.name, since: x.since }));
    return { ok: true, on: true, company: b.name, warehouse: Boolean(b.kind === "team" && b.warehouseOn), team: b.kind === "team", links: links.map((l) => this.#linkOut(l, origin)), orders, oos };
  }
  repLinkCreate(key, device, shop, address, origin) {
    const r = this.#repOrders(key, device);
    if (r.error) return { error: r.error };
    const { b } = r;
    if (this.sql.exec("SELECT COUNT(*) AS n FROM shop_links WHERE buyer = ?", b.id).toArray()[0].n >= 5000) return { error: "limit" };
    const mine = this.#myLinks(b, device).find((l) => shopKey(l.shop) === shopKey(shop));
    if (mine) return { ok: true, existed: true, link: this.#linkOut(mine, origin) };
    const d = b.phones.find((x) => x.device === device);
    const k = randomHex(16);
    this.sql.exec("INSERT INTO shop_links (key, buyer, slot, device, shop, address, created) VALUES (?, ?, ?, ?, ?, ?, ?)", k, b.id, d?.slotKey || null, device, shop, address, new Date().toISOString());
    return { ok: true, link: this.#linkOut(this.sql.exec("SELECT * FROM shop_links WHERE key = ?", k).one(), origin) };
  }
  /** The rep switches a shop's link off or on, resets its ordering password, or gives it a new link (the old one stops). */
  repLinkSet(key, device, linkKey, { off = null, resetPass = false, renew = false }, origin) {
    const r = this.#repOrders(key, device);
    if (r.error) return { error: r.error };
    const l = this.#myLinks(r.b, device).find((x) => x.key === linkKey);
    if (!l) return { error: "unknown" };
    if (off !== null) this.sql.exec("UPDATE shop_links SET off = ? WHERE key = ?", off ? 1 : 0, l.key);
    if (resetPass) this.sql.exec("UPDATE shop_links SET pass_salt = NULL, pass_hash = NULL, fails = '[]' WHERE key = ?", l.key);
    let k = l.key;
    if (renew) {
      k = randomHex(16);
      this.sql.exec("UPDATE shop_links SET key = ?, pass_salt = NULL, pass_hash = NULL, fails = '[]', opened_at = NULL WHERE key = ?", k, l.key);
      this.sql.exec("UPDATE shop_orders SET link = ? WHERE buyer = ? AND link = ?", k, r.b.id, l.key);
    }
    return { ok: true, link: this.#linkOut(this.sql.exec("SELECT * FROM shop_links WHERE key = ?", k).one(), origin) };
  }
  /** The products the rep can mark out of stock (the company's list, the same the shop links show). */
  async repProducts(key, device) {
    const r = this.#repOrders(key, device);
    if (r.error) return { error: r.error };
    const p = await this.#orderProducts(r.b);
    if (p.error) return { error: "inv" };
    return { ok: true, products: p.all.map((x) => ({ id: x.id, name: x.name, size: x.size, out: p.out.has(x.id) })) };
  }
  async repOos(key, device, productId, out) {
    const r = this.#repOrders(key, device);
    if (r.error) return { error: r.error };
    const p = await this.#orderProducts(r.b);
    if (p.error) return { error: "inv" };
    const prod = p.all.find((x) => x.id === productId);
    if (out && !prod) return { error: "unknown" };
    const d = r.b.phones.find((x) => x.device === device);
    if (out) this.sql.exec("INSERT INTO shop_oos (buyer, product, name, since, by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(buyer, product) DO NOTHING",
      r.b.id, prod.id, prod.size ? `${prod.name} ${prod.size}` : prod.name, new Date().toISOString(), String(d?.repName || d?.label || "").slice(0, 60));
    else this.sql.exec("DELETE FROM shop_oos WHERE buyer = ? AND product = ?", r.b.id, productId);
    this.sql.exec("UPDATE buyers SET oos_ver = oos_ver + 1 WHERE id = ?", r.b.id);
    return { ok: true };
  }
  /** The rep's phone moves an order on: packing / packed (companies without a warehouse link), delivered, cancelled, or
   *  "invoiced" (the invoice was made from it: the order locks, so the invoice and the order always match). */
  repOrderSet(key, device, id, action, { invoiceId = null, invoiceNumber = null } = {}, origin = "") {
    const r = this.#repOrders(key, device);
    if (r.error) return { error: r.error };
    const { b } = r;
    const o = this.#orderRow(id, b.id);
    if (!o || !this.#myLinks(b, device).some((l) => l.key === o.link)) return { error: "unknown" };
    const now = new Date().toISOString();
    const wh = b.kind === "team" && b.warehouseOn;
    if (action === "invoiced") {
      if (o.status === "cancelled") return { error: "cancelled", order: this.#orderOut(o, "rep") };
      this.sql.exec("UPDATE shop_orders SET invoice_id = ?, invoice_number = ?, invoiced_at = COALESCE(invoiced_at, ?), updated = ? WHERE id = ?", invoiceId, invoiceNumber, now, now, id);
    } else if (action === "packing" || action === "packed") {
      if (wh) return { error: "warehouse" };
      if (!["new", "packing"].includes(o.status) || (action === "packing" && o.status !== "new")) return { error: "status", order: this.#orderOut(o, "rep") };
      if (action === "packing") this.sql.exec("UPDATE shop_orders SET status = 'packing', packing_at = ?, updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
      else this.sql.exec("UPDATE shop_orders SET status = 'packed', packing_at = COALESCE(packing_at, ?), packed_at = ?, updated = ?, rev = rev + 1 WHERE id = ?", now, now, now, id);
    } else if (action === "delivered") {
      if (o.status === "cancelled") return { error: "cancelled", order: this.#orderOut(o, "rep") };
      if (o.status !== "delivered") this.sql.exec("UPDATE shop_orders SET status = 'delivered', delivered_at = ?, updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    } else if (action === "cancel") {
      if (o.status === "delivered") return { error: "status", order: this.#orderOut(o, "rep") };
      if (o.status !== "cancelled") this.sql.exec("UPDATE shop_orders SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'rep', updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    } else return { error: "bad" };
    return { ok: true, order: this.#orderOut(this.#orderRow(id, b.id), "rep", { owed: this.#owedByShop(b) }) };
  }

  // The boss dashboard: every order from every shop and rep (view only), the shops, and the warehouse link.
  bossShopOrders(token, origin) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    if (!this.#ordersOk(b)) return { ok: true, on: false };
    const links = this.sql.exec("SELECT * FROM shop_links WHERE buyer = ? ORDER BY shop COLLATE NOCASE", b.id).toArray();
    const repOf = new Map(links.map((l) => [l.key, this.#linkRep(b, l)]));
    const owed = this.#owedByShop(b);
    const totals = new Map(this.sql.exec("SELECT id, data FROM team_invoices WHERE buyer = ?", b.id).toArray().map((x) => { try { return [x.id, Number(JSON.parse(x.data).total) || 0]; } catch { return [x.id, 0]; } }));
    const from = new Date(Date.now() - 120 * 86_400_000).toISOString();
    const orders = this.sql.exec("SELECT * FROM shop_orders WHERE buyer = ? AND (created >= ? OR status IN ('new', 'packing', 'packed')) ORDER BY created DESC LIMIT 3000", b.id, from).toArray()
      .map((o) => this.#orderOut(o, "boss", { owed, rep: repOf.get(o.link) || "", invTotal: o.invoice_id && totals.has(o.invoice_id) ? totals.get(o.invoice_id) : undefined }));
    return { ok: true, on: true, orders, shops: links.map((l) => ({ key: l.key, shop: l.shop, rep: repOf.get(l.key) || "", off: Boolean(l.off), passSet: Boolean(l.pass_hash), created: l.created })),
      warehouse: b.warehouseOn && b.whKey ? { link: `${origin}/w?k=${b.whKey}` } : null,
      reps: b.phones.map((d, i) => ({ device: d.device, name: d.repName || `Rep ${i + 1}` })) };
  }

  // The warehouse link: only orders to pack (items, quantities, shop, delivery date). No prices, no sales, no dashboard.
  #warehouse(whKey) {
    const row = this.sql.exec("SELECT id FROM buyers WHERE wh_key = ?", whKey).toArray()[0];
    const b = row ? this.#buyer(row.id) : null;
    if (!b) return { state: "unknown" };
    if (!this.#ordersOk(b) || !b.warehouseOn || b.kind !== "team") return { state: "off", company: b.name };
    return { b };
  }
  warehouseOrders(whKey) {
    const w = this.#warehouse(whKey);
    if (!w.b) return w;
    const owed = this.#owedByShop(w.b);
    const since = new Date(Date.now() - 36 * 3_600_000).toISOString();
    const rows = this.sql.exec("SELECT * FROM shop_orders WHERE buyer = ? AND (status IN ('new', 'packing') OR (status = 'packed' AND packed_at >= ?)) ORDER BY delivery, created LIMIT 1000", w.b.id, since).toArray();
    return { state: "ok", company: w.b.name, orders: rows.map((o) => this.#orderOut(o, "warehouse", { owed })) };
  }
  warehouseSet(whKey, id, action, origin = "") {
    const w = this.#warehouse(whKey);
    if (!w.b) return w;
    const o = this.#orderRow(id, w.b.id);
    if (!o) return { error: "unknown" };
    const now = new Date().toISOString();
    if (action === "packing") {
      if (o.status !== "new") return { error: "status", order: this.#orderOut(o, "warehouse") };
      this.sql.exec("UPDATE shop_orders SET status = 'packing', packing_at = ?, updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    } else if (action === "packed") {
      if (o.status !== "packing") return { error: "status", order: this.#orderOut(o, "warehouse") };
      this.sql.exec("UPDATE shop_orders SET status = 'packed', packed_at = ?, updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    } else return { error: "bad" };
    const after = this.#orderRow(id, w.b.id);
    const link = this.sql.exec("SELECT * FROM shop_links WHERE key = ?", after.link).toArray()[0];
    if (link && action === "packed") this.#orderPush(w.b, link, after, "packed", origin);
    return { ok: true, order: this.#orderOut(after, "warehouse", { owed: this.#owedByShop(w.b) }) };
  }

  // The console: Marlon Orders on/off (a one-time paid add-on) and the warehouse link.
  setOrders(id, on, cents = null) {
    const b = this.#buyer(id);
    if (!b) return null;
    this.sql.exec("UPDATE buyers SET orders_on = ?, orders_since = ?, orders_cents = COALESCE(?, orders_cents) WHERE id = ?", on ? 1 : 0, on ? (b.ordersSince || new Date().toISOString()) : b.ordersSince, cents, id);
    return { buyer: this.#buyer(id) };
  }
  setWarehouse(id, { on = null, renew = false }) {
    const b = this.#buyer(id);
    if (!b) return { error: "unknown" };
    if (b.kind !== "team") return { error: "solo" };
    if (on !== null) this.sql.exec("UPDATE buyers SET wh_on = ? WHERE id = ?", on ? 1 : 0, id);
    if ((on && !b.whKey) || renew) this.sql.exec("UPDATE buyers SET wh_key = ? WHERE id = ?", randomHex(16), id);
    return { buyer: this.#buyer(id) };
  }

  // ── Marlon Rentals booking link ────────────────────────────────────────────────────────────────────────────
  // A rental company (a team: the owner dashboard is its boss link, its staff use rep links) has a public booking link.
  // Its customers pick items, how many and the date, and see only what's free that day. Each booking holds its items for
  // that date from the moment it's sent (status "new"), until the owner cancels it. This Durable Object handles one
  // request at a time, so the check "is it free?" and saving the booking can never be split by another booking.

  #bookItems(buyerId, { thumbs = false } = {}) {
    return this.sql.exec(`SELECT id, name, price_cents, qty, photo IS NOT NULL AS has_photo${thumbs ? ", thumb" : ""} FROM book_items WHERE buyer = ? ORDER BY position, created`, buyerId).toArray()
      .map((r) => ({ id: r.id, name: r.name, priceCents: r.price_cents, qty: r.qty, photo: Boolean(r.has_photo), ...(thumbs ? { thumb: r.thumb || null } : {}) }));
  }
  /** How many of each item are taken on each day from `from` to `to`: bookings (new or accepted) plus the staff's rentals
   *  out that day (synced to the owner dashboard and not returned yet; matched by the item they picked from the list, or by
   *  name for invoices made before the list). → Map(itemId → most taken on any one of those days) */
  #heldOn(buyerId, from, to = from, items = this.#bookItems(buyerId)) {
    const days = daysOf(from, to);
    const per = new Map(days.map((d) => [d, new Map(items.map((i) => [i.id, 0]))]));
    const add = (d, id, n) => { const m = per.get(d); if (m && m.has(id)) m.set(id, m.get(id) + n); };
    const last = days[days.length - 1] || from;
    for (const r of this.sql.exec("SELECT day, day_to, lines FROM bookings WHERE buyer = ? AND day <= ? AND COALESCE(day_to, day) >= ? AND status IN ('new', 'accepted')", buyerId, last, from).toArray()) {
      const lines = JSON.parse(r.lines);
      for (const d of days) if (d >= r.day && d <= (r.day_to || r.day)) for (const l of lines) add(d, l.item, l.qty);
    }
    const ids = new Set(items.map((i) => i.id));
    const byName = new Map(items.map((i) => [i.name.trim().toLowerCase(), i.id]));
    for (const r of this.sql.exec("SELECT data FROM team_invoices WHERE buyer = ?", buyerId).toArray()) {
      const inv = JSON.parse(r.data), rent = inv.rental;
      if (!rent || rent.returned || !rent.out || !rent.due || last < rent.out || from > rent.due) continue;
      for (const it of inv.items || []) {
        const id = it.pid && ids.has(it.pid) ? it.pid : byName.get(String(it.name || "").trim().toLowerCase());
        if (id && Number(it.qty) > 0) for (const d of days) if (d >= rent.out && d <= rent.due) add(d, id, Math.ceil(Number(it.qty)));
      }
    }
    const held = new Map(items.map((i) => [i.id, 0]));
    for (const m of per.values()) for (const [id, n] of m) if (n > held.get(id)) held.set(id, n);
    return held;
  }
  #bookingOut(r) {
    return { id: r.id, ref: r.ref, day: r.day, dayTo: r.day_to || r.day, status: r.status, name: r.name, phone: r.phone, email: r.email, lines: JSON.parse(r.lines),
      created: r.created, decidedAt: r.decided_at || null, emailed: r.emailed || null };
  }
  #bookCompany(key) { return key ? this.sql.exec("SELECT id FROM buyers WHERE book_key = ?", key).toArray()[0]?.id || null : null; }

  /** The public booking page: the company, its items and (for a date, or from one date to another) how many are free. */
  bookInfo(key, day = null, dayTo = null) {
    const id = this.#bookCompany(key);
    if (!id) return { state: "unknown" };
    const b = this.#buyer(id);
    if (b.off || b.bookOff) return { state: "closed", company: b.name };
    const items = this.#bookItems(id), held = day ? this.#heldOn(id, day, dayTo || day, items) : null;
    const ver = this.sql.exec("SELECT catalog_ver FROM buyers WHERE id = ?", id).toArray()[0].catalog_ver;
    return { state: "open", company: b.name, today: todayUTC(), items: items.map((i) => ({ id: i.id, name: i.name, priceCents: i.priceCents, photo: i.photo ? `/api/book/photo?c=${key}&i=${i.id}&v=${ver}` : null,
      free: held ? Math.max(0, i.qty - held.get(i.id)) : null })) };
  }
  /** An item's photo for the public booking page (only that company's items). */
  bookPhoto(key, itemId) {
    const id = this.#bookCompany(key);
    if (!id) return null;
    const b = this.#buyer(id);
    if (b.off || b.bookOff) return null;
    return this.sql.exec("SELECT photo FROM book_items WHERE buyer = ? AND id = ?", id, itemId).toArray()[0]?.photo || null;
  }

  /** A customer sends a booking. Everything is checked again here: an item can't be booked beyond what's free on any of
   *  its days. */
  bookSubmit(key, { day, dayTo, lines, name, phone, email }) {
    const id = this.#bookCompany(key);
    if (!id) return { error: "unknown" };
    const b = this.#buyer(id);
    if (b.off || b.bookOff) return { error: "closed", company: b.name };
    const today = todayUTC();
    const to = dayTo && dayTo >= day ? dayTo : day;
    if (day < addDays(today, -1) || to > addDays(today, 366) || daysOf(day, to).slice(-1)[0] !== to) return { error: "day" };
    if (this.sql.exec("SELECT COUNT(*) AS n FROM bookings WHERE buyer = ? AND created >= ?", id, today).toArray()[0].n >= BOOK_DAILY_LIMIT) return { error: "busy" };
    const items = this.#bookItems(id), held = this.#heldOn(id, day, to, items);
    const want = new Map();
    for (const l of lines) want.set(l.item, (want.get(l.item) || 0) + l.qty);
    const out = [], short = [];
    for (const [itemId, qty] of want) {
      const it = items.find((x) => x.id === itemId);
      if (!it) { short.push({ item: itemId, name: "", free: 0 }); continue; }
      const free = Math.max(0, it.qty - held.get(it.id));
      if (qty > free) short.push({ item: it.id, name: it.name, free });
      out.push({ item: it.id, name: it.name, qty, priceCents: it.priceCents });
    }
    if (short.length) return { error: "taken", short };
    if (!out.length) return { error: "empty" };
    const row = { id: `bk_${randomHex(8)}`, ref: randomHex(16), created: new Date().toISOString() };
    this.sql.exec("INSERT INTO bookings (id, buyer, ref, day, day_to, status, name, phone, email, lines, created) VALUES (?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?)",
      row.id, id, row.ref, day, to === day ? null : to, name, phone, email, JSON.stringify(out), row.created);
    return { ok: true, company: b.name, booking: this.#bookingOut(this.sql.exec("SELECT * FROM bookings WHERE id = ?", row.id).one()) };
  }

  /** The customer's own booking page (from the link they get after booking): where it stands. */
  bookStatus(ref) {
    const r = this.sql.exec("SELECT * FROM bookings WHERE ref = ?", ref).toArray()[0];
    if (!r) return { state: "unknown" };
    const b = this.#buyer(r.buyer);
    return { state: "ok", company: b?.name || "", booking: this.#bookingOut(r) };
  }

  /** The owner dashboard's Bookings: the booking link, the items customers can book, and the bookings. */
  bossBookings(token) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    if (!b.bookKey) return { none: true };
    const rows = this.sql.exec("SELECT * FROM bookings WHERE buyer = ? AND (COALESCE(day_to, day) >= ? OR status = 'new') ORDER BY day, created LIMIT 300", b.id, addDays(todayUTC(), -30)).toArray();
    return { key: b.bookKey, off: b.bookOff || b.off, company: b.name, items: this.#bookItems(b.id, { thumbs: true }), bookings: rows.map((r) => this.#bookingOut(r)) };
  }
  bossBookItemSave(token, item) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    if (!b.bookKey) return { error: "nobooking" };
    const list = this.#bookItems(b.id);
    if (list.some((x) => x.id !== item.id && x.name.toLowerCase() === item.name.toLowerCase())) return { error: "duplicate" };
    if (item.id) {
      if (!list.some((x) => x.id === item.id)) return { error: "unknown" };
      this.sql.exec("UPDATE book_items SET name = ?, price_cents = ?, qty = ? WHERE buyer = ? AND id = ?", item.name, item.priceCents, item.qty, b.id, item.id);
    } else {
      if (list.length >= BOOK_MAX_ITEMS) return { error: "limit" };
      item.id = `bi_${randomHex(8)}`;
      const pos = this.sql.exec("SELECT COALESCE(MAX(position), 0) AS m FROM book_items WHERE buyer = ?", b.id).one().m + 1;
      this.sql.exec("INSERT INTO book_items (buyer, id, name, price_cents, qty, position, created) VALUES (?, ?, ?, ?, ?, ?, ?)", b.id, item.id, item.name, item.priceCents, item.qty, pos, new Date().toISOString());
    }
    this.#bumpCatalog(b.id); // staff phones take the change
    return { ok: true, id: item.id, items: this.#bookItems(b.id, { thumbs: true }) };
  }
  bossBookItemDelete(token, itemId) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    this.sql.exec("DELETE FROM book_items WHERE buyer = ? AND id = ?", b.id, itemId);
    this.#bumpCatalog(b.id);
    return { ok: true, items: this.#bookItems(b.id, { thumbs: true }) };
  }
  /** A booking item's photo (480 px + 120 px thumbnail, JPEG base64), or null to remove it. */
  bossBookItemPhoto(token, itemId, photo, thumb) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    if (!this.sql.exec("SELECT 1 FROM book_items WHERE buyer = ? AND id = ?", b.id, itemId).toArray().length) return { error: "unknown" };
    this.sql.exec("UPDATE book_items SET photo = ?, thumb = ? WHERE buyer = ? AND id = ?", photo, thumb, b.id, itemId);
    this.#bumpCatalog(b.id);
    return { ok: true, items: this.#bookItems(b.id, { thumbs: true }) };
  }
  /** Accept (a new booking) or cancel (a new or accepted one). A cancelled booking frees its items for that date. */
  async bossBookDecide(token, bookingId, action) {
    const { b, error } = this.#bossSession(token);
    if (error) return { error };
    const r = this.sql.exec("SELECT * FROM bookings WHERE buyer = ? AND id = ?", b.id, bookingId).toArray()[0];
    if (!r) return { error: "unknown" };
    if (action === "accept" && r.status !== "new") return { error: "state", booking: this.#bookingOut(r) };
    if (action === "cancel" && r.status === "cancelled") return { error: "state", booking: this.#bookingOut(r) };
    const status = action === "accept" ? "accepted" : "cancelled";
    this.sql.exec("UPDATE bookings SET status = ?, decided_at = ? WHERE id = ?", status, new Date().toISOString(), r.id);
    let booking = this.#bookingOut(this.sql.exec("SELECT * FROM bookings WHERE id = ?", r.id).one());
    const sent = await this.#bookEmail(b, booking);
    if (sent) { this.sql.exec("UPDATE bookings SET emailed = ? WHERE id = ?", new Date().toISOString(), r.id); booking = { ...booking, emailed: new Date().toISOString() }; }
    return { ok: true, booking, company: b.name, autoEmail: sent };
  }
  /** Sends the customer an email by itself, only if an email service is set up (RESEND_API_KEY secret + BOOKING_FROM).
   *  Without it, the owner sends the confirmation from their own phone (a filled-in text, WhatsApp or email). */
  async #bookEmail(b, k) {
    if (!this.env.RESEND_API_KEY || !this.env.BOOKING_FROM || !k.email) return false;
    const t = bookingMessage(b.name, k, this.env.BOOK_ORIGIN || "");
    try {
      const res = await fetch(this.env.EMAIL_URL || "https://api.resend.com/emails", { method: "POST",
        headers: { Authorization: `Bearer ${this.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: this.env.BOOKING_FROM, to: [k.email], subject: t.subject, text: t.text }) });
      return res.ok;
    } catch { return false; }
  }

  /** Console: the booking link on or off. */
  setBookingOff(id, off) {
    const b = this.#buyer(id);
    if (!b) return { error: "unknown" };
    if (!b.bookKey) return { error: "nobooking" };
    this.sql.exec("UPDATE buyers SET book_off = ? WHERE id = ?", off ? 1 : 0, id);
    return { buyer: this.#buyer(id) };
  }
  /** Console: a booking link for a rental company that was made before booking links (teams only: they have the owner
   *  dashboard where bookings land). */
  makeBookingLink(id) {
    const b = this.#buyer(id);
    if (!b) return { error: "unknown" };
    if (b.kind !== "team") return { error: "solo" };
    if (!(b.businessType === "rentals" || b.bothTypes)) return { error: "notrentals" };
    if (!b.bookKey) this.sql.exec("UPDATE buyers SET book_key = ?, book_off = 0 WHERE id = ?", randomHex(16), id);
    return { buyer: this.#buyer(id) };
  }
  /** Console: a new rental company, as one package: owner dashboard (boss link), one staff link and its booking link. */
  createRentalCompany(name, amountCents, phone = "", email = "") {
    const b = this.createBuyer(name, 1, amountCents, "team", phone, email);
    this.sql.exec("UPDATE buyers SET business_type = 'rentals', book_key = ?, book_off = 0 WHERE id = ?", randomHex(16), b.id);
    return this.#buyer(b.id);
  }

  stats() {
    const today = todayUTC();
    const one = (q, ...a) => this.sql.exec(q, ...a).toArray()[0] || {};
    const days = Array.from({ length: 30 }, (_, k) => addDays(today, k - 29));
    const byDay = new Map(days.map((d) => [d, { day: d, active: 0, invoices: 0, setups: 0 }]));
    for (const r of this.sql.exec("SELECT day, COUNT(*) AS n FROM active WHERE day >= ? GROUP BY day", days[0]).toArray()) if (byDay.has(r.day)) byDay.get(r.day).active = r.n;
    for (const r of this.sql.exec("SELECT day, kind, n FROM daily WHERE day >= ? AND kind IN ('invoice', 'setup')", days[0]).toArray()) {
      if (byDay.has(r.day)) byDay.get(r.day)[r.kind === "invoice" ? "invoices" : "setups"] = r.n;
    }
    const totals = Object.fromEntries(KINDS.map((k) => [k, 0]));
    for (const r of this.sql.exec("SELECT kind, SUM(n) AS n FROM daily GROUP BY kind").toArray()) totals[r.kind] = r.n;
    const last30 = Object.fromEntries(KINDS.map((k) => [k, 0]));
    for (const r of this.sql.exec("SELECT kind, SUM(n) AS n FROM daily WHERE day >= ? GROUP BY kind", days[0]).toArray()) last30[r.kind] = r.n;
    return {
      today,
      businesses: one("SELECT COUNT(*) AS n FROM phones WHERE setup_day IS NOT NULL").n || 0,
      phones: one("SELECT COUNT(*) AS n FROM phones").n || 0,
      activeToday: one("SELECT COUNT(*) AS n FROM active WHERE day = ?", today).n || 0,
      active7: one("SELECT COUNT(DISTINCT id) AS n FROM active WHERE day >= ?", addDays(today, -6)).n || 0,
      active30: one("SELECT COUNT(DISTINCT id) AS n FROM active WHERE day >= ?", days[0]).n || 0,
      totals, last30, days: [...byDay.values()], passcodeSince: this.#meta("since"),
    };
  }
}

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra },
});

async function readJson(request, limit = 8192) {
  const text = await request.text();
  if (text.length > limit) throw new Error("too big");
  return JSON.parse(text || "{}");
}

async function api(request, env, path) {
  if (!env.STATS) return json({ error: "The maker's counts aren't set up on this server." }, 503);
  const stub = env.STATS.get(env.STATS.idFromName("all"));
  if (path === "/api/ping") {
    if (request.method !== "POST") return json({ error: "POST only" }, 405);
    let body;
    try { body = await readJson(request, 6000); } catch { return json({ error: "bad request" }, 400); }
    const device = typeof body.device === "string" && /^[a-z0-9-]{8,64}$/i.test(body.device) ? body.device.toLowerCase() : null;
    const events = Array.isArray(body.events) ? body.events.slice(0, 50).filter((e) => e && KINDS.includes(e.kind)).map((e) => ({ kind: e.kind, day: String(e.day || "") })) : [];
    if (!device || !events.length) return json({ error: "bad request" }, 400);
    await stub.record(device, events);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  if (path === "/api/console/state" && request.method === "GET") return json(await stub.state());
  if (path === "/api/console/claim" || path === "/api/console/login") {
    if (request.method !== "POST") return json({ error: "POST only" }, 405);
    let body;
    try { body = await readJson(request, 1000); } catch { return json({ error: "bad request" }, 400); }
    const passcode = typeof body.passcode === "string" ? body.passcode : "";
    if (passcode.length < 8 || passcode.length > 200) return json({ error: "The passcode needs at least 8 characters." }, 400);
    const r = path.endsWith("claim") ? await stub.claim(passcode) : await stub.login(passcode);
    if (r.token) return json({ token: r.token });
    if (r.error === "taken") return json({ error: "A passcode is already set. Enter it to open the console." }, 409);
    if (r.error === "unclaimed") return json({ error: "No passcode is set yet." }, 409);
    if (r.error === "wait") return json({ error: "Too many wrong tries. Wait a few minutes, then try again.", retryAfter: r.retryAfter }, 429, { "Retry-After": String(r.retryAfter) });
    return json({ error: `That passcode isn't right.${r.left ? ` ${r.left} more tr${r.left === 1 ? "y" : "ies"} before a short wait.` : ""}` }, 401);
  }
  if (path === "/api/activate" || path === "/api/check") {
    if (request.method !== "POST") return json({ error: "POST only" }, 405);
    let body;
    try { body = await readJson(request, 1000); } catch { return json({ error: "bad request" }, 400); }
    const key = typeof body.key === "string" && /^[0-9a-f]{32}$/.test(body.key) ? body.key : null;
    const device = typeof body.device === "string" && /^[0-9a-f]{32}$/.test(body.device) ? body.device : null;
    if (!key || !device) return json({ ok: false, reason: "unknown", contact: await stub.contact() }, 403);
    const r = await stub.activate(key, device, deviceLabel(request.headers.get("User-Agent") || ""), { onlyKnown: path === "/api/check" });
    return r.ok ? json({ ok: true, team: Boolean(r.team), company: r.company || "", repName: r.repName || "", pro: Boolean(r.pro), orders: Boolean(r.orders), termsAt: r.termsAt || null, proTermsAt: r.proTermsAt || null,
      businessType: r.businessType || null, bothTypes: Boolean(r.bothTypes), linked: Boolean(r.linked), linkedAt: r.linkedAt || null, linkedStore: r.linkedStore || "" })
      : json({ ok: false, reason: r.reason, contact: await stub.contact() }, 403);
  }
  if (path === "/api/business-type" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const key = typeof body.key === "string" && /^[0-9a-f]{32}$/.test(body.key) ? body.key : null;
    const device = typeof body.device === "string" && /^[0-9a-f]{32}$/.test(body.device) ? body.device : null;
    const type = body.type === "rentals" || body.type === "deliveries" ? body.type : null;
    if (!key || !device || !type) return json({ error: "bad request" }, 400);
    const r = await stub.chooseType(key, device, type);
    if (r.error) return json({ error: "This phone's access has been switched off.", reason: "off" }, 403);
    return json(r);
  }
  // The customer agrees to the Marlon terms or the Marlon Pro terms (a solo phone here; a team's boss below).
  if ((path === "/api/terms/agree" || path === "/api/boss/terms-agree") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 1000); } catch { return json({ error: "bad request" }, 400); }
    const which = body.which === "pro" ? "pro" : body.which === "marlon" ? "marlon" : null;
    if (!which) return json({ error: "bad request" }, 400);
    // When they tapped "I agree": the phone's time if it's within the last 30 days (it may have been offline), else now.
    const now = Date.now(), t = Date.parse(typeof body.at === "string" ? body.at : "");
    const at = Number.isFinite(t) && t <= now + 5 * 60000 && t >= now - 30 * 864e5 ? new Date(Math.min(t, now)).toISOString() : new Date(now).toISOString();
    let r;
    if (path === "/api/terms/agree") {
      const key = typeof body.key === "string" && /^[0-9a-f]{32}$/.test(body.key) ? body.key : null;
      const device = typeof body.device === "string" && /^[0-9a-f]{32}$/.test(body.device) ? body.device : null;
      if (!key || !device) return json({ error: "bad request" }, 400);
      r = await stub.agreeTerms(key, device, which, at);
    } else r = await stub.bossAgreeTerms((request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""), which, at);
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off" }, 403);
    if (r.error === "boss") return json({ error: "Your boss accepts the terms for your company, in the boss dashboard." }, 403);
    if (r.error === "notpro") return json({ error: "Marlon Pro isn't on for your company." }, 409);
    return json(r);
  }
  if (path === "/api/contact" && request.method === "GET") return json({ contact: await stub.contact() });
  if (path === "/api/link-info" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ ok: false }, 400); }
    const key = typeof body.key === "string" && /^[0-9a-f]{32}$/.test(body.key) ? body.key : null;
    return json(key ? await stub.linkInfo(key) : { ok: false });
  }

  // Teams.
  const hex32 = (v) => (typeof v === "string" && /^[0-9a-f]{32}$/.test(v) ? v : null);

  // Web push for seller phones (alerts when an invoice is signed, even with Marlon closed).
  if (path === "/api/push/key" && request.method === "GET") {
    const r = await stub.pushKey();
    return r.error ? json({ error: "Alerts aren't set up on this server yet." }, 503) : json(r);
  }
  if ((path === "/api/push/subscribe" || path === "/api/push/unsubscribe") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 4000); } catch { return json({ error: "bad request" }, 400); }
    const key = hex32(body.key), device = hex32(body.device), sub = body.subscription || {};
    if (!key || !device) return json({ error: "This phone isn't set up for alerts." }, 400);
    const endpoint = typeof sub.endpoint === "string" && sub.endpoint.length < 1000 ? sub.endpoint : "";
    if (!pushEndpointOk(endpoint, { allowLocal: env.ALLOW_TEST_CLOCK === "1" })) return json({ error: "That isn't a push service this server can use." }, 400);
    let r;
    if (path === "/api/push/unsubscribe") r = await stub.pushUnsubscribe(key, device, endpoint);
    else {
      const p256dh = sub.keys?.p256dh, auth = sub.keys?.auth, b64u = (v, n) => typeof v === "string" && new RegExp(`^[A-Za-z0-9_-]{${n}}$`).test(v);
      if (!b64u(p256dh, 87) || !b64u(auth, 22)) return json({ error: "That subscription is missing its keys." }, 400);
      r = await stub.pushSubscribe(key, device, { endpoint, keys: { p256dh, auth } });
    }
    if (r.error === "off") return json({ error: "This phone is switched off." }, 403);
    if (r.error === "setup") return json({ error: "Alerts aren't set up on this server yet." }, 503);
    return json({ ok: true });
  }

  // Send for signature. The seller's phone proves itself with its personal link key + phone id; the buyer has only the
  // secret link. The buyer can send nothing but a name and a signature for the exact copy they saw.
  if (path.startsWith("/api/sign/") && request.method === "POST") {
    let body;
    try { body = await readJson(request, path === "/api/sign/submit" ? 300000 : 400000); } catch { return json({ error: "That request was too big or not readable." }, 400); }
    const token = typeof body.token === "string" && /^[0-9a-f]{64}$/.test(body.token) ? body.token : null;
    const sealed = (r) => (r.error === "setup" ? json({ error: "Sending for signature isn't set up on this server yet." }, 503) : null);
    const gone = { unknown: [404, "This link doesn't exist. Check you have the whole link, or ask the seller to send it again."],
      expired: [410, "This link has expired. Ask the seller to send it again."], replaced: [410, "The seller sent a newer link for this invoice. Use the newest one they sent you."],
      cancelled: [410, "The seller cancelled this link. Ask them to send it again."], changed: [409, "This invoice isn't the one that was sent. Reload the page and try again."] };
    // Tests only (ALLOW_TEST_CLOCK=1, never on the live site): "now" can be moved forward to check the 7-day expiry.
    const testNow = env.ALLOW_TEST_CLOCK === "1" && /^\d{13}$/.test(request.headers.get("X-Test-Now") || "") ? Number(request.headers.get("X-Test-Now")) : undefined;
    const answer = (r) => (gone[r.state] ? json({ state: r.state, error: gone[r.state][1], seller: r.seller || "" }, gone[r.state][0]) : json(r));
    if (path === "/api/sign/create") {
      const key = hex32(body.key), device = hex32(body.device);
      if (!key || !device) return json({ error: "This phone isn't set up for sending." }, 400);
      const c = cleanSignInvoice(body.invoice);
      if (c.error) return json({ error: c.error }, 400);
      const r = await stub.signCreate(key, device, c.inv);
      if (r.error === "off") return json({ error: "This phone is switched off.", contact: await stub.contact() }, 403);
      if (r.error === "signed") return json({ error: "This invoice is already signed, so it can't be sent again or changed." }, 409);
      if (r.error === "limit") return json({ error: "That's a lot of links today. Please try again tomorrow." }, 429);
      return sealed(r) || json({ ok: true, token: r.token, expires: r.expires, digest: r.digest, invoice: c.inv });
    }
    if (path === "/api/sign/view") {
      if (!token) return answer({ state: "unknown" });
      return answer(await stub.signView(token, testNow));
    }
    if (path === "/api/sign/submit") {
      const extra = Object.keys(body).filter((k) => !["token", "name", "signature", "digest"].includes(k));
      if (extra.length) return json({ error: "Only your name and signature can be sent. The invoice itself can't be changed." }, 400);
      if (!token) return answer({ state: "unknown" });
      const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
      if (name.length < 2 || name.length > 80) return json({ error: "Please type your full name." }, 400);
      const sig = typeof body.signature === "string" ? body.signature : "";
      let png = false;
      try { png = sig.length < 280000 && sig.startsWith("data:image/png;base64,") && atob(sig.slice(22, 54)).startsWith("\x89PNG"); } catch { png = false; }
      if (!png) return json({ error: "Please sign in the box first." }, 400);
      if (typeof body.digest !== "string" || !/^[0-9a-f]{64}$/.test(body.digest)) return answer({ state: "changed" });
      return answer(await stub.signSubmit(token, name, sig, body.digest, testNow, new URL(request.url).origin));
    }
    if (path === "/api/sign/status" || path === "/api/sign/cancel") {
      const key = hex32(body.key), device = hex32(body.device);
      if (!key || !device) return json({ error: "This phone isn't set up for sending." }, 400);
      const id = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null);
      const r = path === "/api/sign/status" ? await stub.signStatus(key, device, (Array.isArray(body.ack) ? body.ack : []).slice(0, 200).map(id).filter(Boolean), testNow)
        : await stub.signCancel(key, device, id(body.invoiceId) || "");
      if (r.error === "off") return json({ error: "This phone is switched off." }, 403);
      if (r.error === "signed") return json({ error: "This invoice is signed, so its link can't be cancelled." }, 409);
      return json(r);
    }
    return json({ error: "Not found" }, 404);
  }
  if (path === "/api/team/sync" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 1000000); } catch { return json({ error: "too big or not JSON" }, 400); }
    const key = hex32(body.key), device = hex32(body.device);
    const list = Array.isArray(body.invoices) ? body.invoices.slice(0, 50) : null;
    if (!key || !device || !list) return json({ ok: false, reason: "unknown" }, 400);
    const clean = list.map(cleanInvoice).filter(Boolean);
    const credits = (Array.isArray(body.credits) ? body.credits.slice(0, 50) : []).map(cleanCreditNote).filter(Boolean);
    // Shelf orders: the orderer's name and signature are encrypted here, before they're stored.
    const orders = [];
    if (SIGN_KEY_OK(env)) {
      for (const c of (Array.isArray(body.orders) ? body.orders.slice(0, 10) : []).map(cleanOrder).filter(Boolean)) orders.push({ order: c.order, sealed: await seal(env, JSON.stringify(c.secret)) });
    }
    const r = await stub.teamSync(key, device, String(body.rep || "").replace(/\s+/g, " ").trim().slice(0, 60), clean, credits, orders);
    if (!r.ok) return json({ ok: false, reason: r.reason, contact: await stub.contact() }, 403);
    const returns = [];
    for (const x of r.returns || []) { try { returns.push({ id: x.id, ...JSON.parse(await unseal(env, x.sealed)) }); } catch { /* unreadable: skipped */ } }
    return json({ ok: true, stored: r.stored, storedCredits: r.storedCredits, storedOrders: r.storedOrders, paid: r.paid, returns });
  }
  // Rental history: one rental's full agreement from the staff phone, in parts (encrypted here before it's stored).
  if (path === "/api/team/rental-record" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 4_000_000); } catch { return json({ error: "too big or not JSON" }, 400); }
    const key = hex32(body.key), device = hex32(body.device);
    const invId = typeof body.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.id) ? body.id : null;
    if (!key || !device || !invId || !body.parts || typeof body.parts !== "object") return json({ error: "bad request" }, 400);
    if (!SIGN_KEY_OK(env)) return json({ error: "Not set up on this server." }, 503);
    const parts = [];
    for (const [part, value] of Object.entries(body.parts).slice(0, 40)) {
      if (!RECORD_PART.test(part) || typeof value !== "string") return json({ error: "bad part" }, 400);
      if (part === "main") { if (value.length > 400_000) return json({ error: "too big" }, 400); try { JSON.parse(value); } catch { return json({ error: "bad main" }, 400); } }
      else if (value.length > 1_400_000 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value)) return json({ error: "bad picture" }, 400);
      parts.push({ part, sealed: await seal(env, value), hash: await sha256Hex(value) });
    }
    const keep = Array.isArray(body.keep) ? body.keep.filter((k) => typeof k === "string" && RECORD_PART.test(k)).slice(0, 400) : null;
    const r = await stub.rentalRecordSave(key, device, invId, parts, keep);
    if (r.error === "off") return json({ ok: false, reason: "off" }, 403);
    if (r.error) return json({ ok: false, reason: r.error }, 400);
    return json(r);
  }
  // The owner opens one rental from the history: everything the staff phone sent, opened here.
  if (path === "/api/boss/rental-record" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const invId = typeof body.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.id) ? body.id : null;
    if (!invId) return json({ error: "bad request" }, 400);
    const r = await stub.bossRentalRecord((request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""), invId);
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", contact: await stub.contact() }, 403);
    if (r.error) return json({ error: "That rental isn't here." }, 404);
    let main = null, ret = null;
    const pictures = {};
    for (const x of r.parts) {
      let v;
      try { v = await unseal(env, x.sealed); } catch { continue; }
      if (x.part === "main") { try { main = JSON.parse(v); } catch { /* skipped */ } }
      else if (x.part === "return") { try { ret = JSON.parse(v); } catch { /* skipped */ } }
      else pictures[x.part] = v;
    }
    return json({ ok: true, company: r.company, invoice: r.invoice, main, ret, pictures });
  }
  // The owner does a rental's return on the owner dashboard.
  if (path === "/api/boss/rental-return" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 400_000); } catch { return json({ error: "That was too big." }, 400); }
    const invId = typeof body.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.id) ? body.id : null;
    const ret = cleanReturn(body);
    if (!invId || !ret) return json({ error: "Something's missing from the return. Check it and try again." }, 400);
    if (!SIGN_KEY_OK(env)) return json({ error: "Not set up on this server." }, 503);
    const sealed = await seal(env, JSON.stringify(ret));
    const pickup = ret.rental.pickupSignature ? await seal(env, ret.rental.pickupSignature) : null;
    const r = await stub.bossRentalReturn((request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""), invId, { ...ret.rental, lines: ret.lines }, sealed, pickup);
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", contact: await stub.contact() }, 403);
    if (r.error === "returned") return json({ error: "This rental has already been returned.", invoice: r.invoice }, 409);
    if (r.error) return json({ error: "That rental isn't here." }, 404);
    return json({ ok: true, invoice: r.invoice });
  }
  if (path === "/api/pro/shelf" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 3_000_000); } catch { return json({ error: "That photo is too big. Try again." }, 400); }
    const key = hex32(body.key), device = hex32(body.device);
    if (!key || !device) return json({ error: "This phone isn't set up for Pro." }, 400);
    const mime = body.mime === "image/png" ? "image/png" : body.mime === "image/webp" ? "image/webp" : "image/jpeg";
    const image = typeof body.image === "string" && body.image.length > 100 && body.image.length < 2_900_000 && /^[A-Za-z0-9+/=]+$/.test(body.image) ? body.image : null;
    if (!image) return json({ error: "That photo couldn't be read. Take it again." }, 400);
    // Matched ONLY against the company's saved products (My Products), never names sent by the phone.
    const allow = await stub.shelfAllow(key, device, typeof body.today === "string" ? body.today : null);
    if (allow.error === "off") return json({ error: "This phone is switched off.", contact: await stub.contact() }, 403);
    if (allow.error === "notpro") return json({ error: "Shelf photo is part of Marlon Pro. Ask the seller to switch Pro on for your company." }, 403);
    if (allow.error === "proterms") return json({ error: allow.team ? "Marlon Pro opens once your boss accepts the Marlon Pro terms in the boss dashboard." : "Accept the Marlon Pro terms first (tap Pro on the invoice screen)." }, 403);
    if (allow.error === "noproducts") return json({ error: allow.team ? "Your boss needs to add your company's products in My Products first." : "Add your products in My Products first (dashboard → Pro), so Marlon knows what to look for." }, 400);
    if (allow.error === "inv") return json({ error: "Marlon Inventory couldn't be reached. Try again in a minute." }, 503);
    if (allow.error === "daily") return json({ error: `You've reached today's ${SHELF_REP_DAILY} shelf checks. More are available tomorrow.` }, 429);
    const r = await shelfCount(env, { image, mime, products: allow.products, refs: allow.refs });
    if (r.error === "setup") return json({ error: r.message }, 503);
    if (r.error === "limit") return json({ error: r.message }, 429);
    if (r.error) return json({ error: r.message }, 502);
    return json({ ok: true, found: r.found, unknown: r.unknown });
  }
  if (path === "/api/link/sale" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 1_000_000); } catch { return json({ error: "That was too big." }, 400); }
    const key = hex32(body.key), device = hex32(body.device);
    if (!key || !device) return json({ error: "This phone isn't set up." }, 400);
    const t = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
    const invoices = (Array.isArray(body.invoices) ? body.invoices.slice(0, 50) : []).map((x) => {
      const id = t(x?.id, 80);
      if (!id) return null;
      if (x.deleted) return { id, number: t(x.number, 20), deleted: true };
      const lines = (Array.isArray(x.lines) ? x.lines.slice(0, 500) : []).map((l) => ({ name: t(l?.name, 120), qty: Number(l?.qty), productId: typeof l?.productId === "string" ? t(l.productId, 64) : undefined,
        price: Number.isFinite(Number(l?.price)) && l?.price !== null && l?.price !== "" ? Number(l.price) : undefined })).filter((l) => l.name && Number.isFinite(l.qty) && l.qty > 0 && l.qty < 1e7);
      return { id, number: t(x.number, 20), at: typeof x.at === "string" ? t(x.at, 40) : undefined, lines };
    }).filter(Boolean);
    const r = await stub.linkSale(key, device, invoices);
    if (r.error === "off") return json({ ok: false, reason: "off", contact: await stub.contact() }, 403);
    if (r.error === "notlinked") return json({ ok: false, reason: "notlinked" }, 409);
    if (r.error) return json({ error: "Marlon Inventory couldn't be reached. Your invoices are kept and sent later." }, 503);
    return json({ ok: true, results: r.results });
  }
  if (path.startsWith("/api/pro/products") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 600000); } catch { return json({ error: "That's too big. Try a smaller photo." }, 400); }
    const bearer = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const who = body.key ? { key: hex32(body.key), device: hex32(body.device) } : { boss: bearer };
    const txt = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
    const oid = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null);
    const jpeg = (v, max) => (typeof v === "string" && v.length > 100 && v.length < max && /^[A-Za-z0-9+/=]+$/.test(v) ? v : null);
    const sub = path.slice("/api/pro/products".length);
    let r;
    if (sub === "") r = await stub.catalog(who, typeof body.since === "string" ? body.since.slice(0, 20) : null);
    else if (sub === "/save") {
      const p = body.product || {};
      const name = txt(p.name, 80), size = txt(p.size, 40);
      if (!name) return json({ error: "Type the product's name." }, 400);
      const price = p.price === null || p.price === undefined || p.price === "" ? null : Number(String(p.price).replace(/[$,\s]/g, ""));
      if (price !== null && (!Number.isFinite(price) || price < 0 || price > 1e7)) return json({ error: "The price should be a number, like 2.50." }, 400);
      const barcode = p.barcode === undefined ? undefined : String(p.barcode ?? "").replace(/\s+/g, "").slice(0, 64);
      if (barcode && !/^[A-Za-z0-9._-]+$/.test(barcode)) return json({ error: "A barcode is letters and numbers only." }, 400);
      r = await stub.catalogSave(who, { id: p.id ? oid(p.id) : null, name, size, priceCents: price === null ? null : Math.round(price * 100), unit: normalizeUnit(p.unit), barcode });
    } else if (sub === "/delete") r = await stub.catalogDelete(who, oid(body.id) || "");
    else if (sub === "/photo") {
      const image = jpeg(body.image, 400000), thumb = jpeg(body.thumb, 30000);
      if (!image || !thumb) return json({ error: "That photo couldn't be used. Take it again." }, 400);
      r = await stub.catalogPhoto(who, oid(body.productId) || "", image, thumb);
    } else if (sub === "/photo-delete") r = await stub.catalogPhotoDelete(who, oid(body.productId) || "", oid(body.photoId) || "");
    else if (sub === "/photo-get") r = await stub.catalogPhotoGet(who, oid(body.photoId) || "");
    else if (sub === "/seed") {
      const list = (Array.isArray(body.products) ? body.products : []).map((x) => {
        const price = x?.price === null || x?.price === undefined ? null : Number(x.price);
        const bc = String(x?.barcode ?? "").replace(/\s+/g, "").slice(0, 64);
        return { name: txt(x?.name, 80), priceCents: Number.isFinite(price) && price >= 0 ? Math.round(price * 100) : null, unit: normalizeUnit(x?.unit), barcode: /^[A-Za-z0-9._-]+$/.test(bc) ? bc : "" };
      }).filter((x) => x.name);
      r = await stub.catalogSeed(who, list);
    } else return json({ error: "Not found" }, 404);
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", contact: await stub.contact() }, 403);
    if (r.error === "notpro") return json({ error: "My Products is part of Marlon Pro. Ask the seller to switch Pro on for your company." }, 403);
    if (r.error === "readonly") return json({ error: "Your boss manages your company's products." }, 403);
    if (r.error === "inv") return json({ error: "Marlon Inventory couldn't be reached. Try again in a minute." }, 503);
    if (r.error === "notlinked") return json({ error: "This company's Marlon Inventory link was switched off. Pull down to refresh." }, 409);
    if (r.error === "duplicate") return json({ error: "You already have a product with that name and size." }, 409);
    if (r.error === "limit") return json({ error: `A company can save up to ${(r.max || SHELF_MAX_PRODUCTS).toLocaleString("en-US")} products.` }, 409);
    if (r.error === "photos") return json({ error: `Each product can have up to ${PRODUCT_PHOTOS} photos. Delete one first.` }, 409);
    if (r.error === "unknown") return json({ error: "That product or photo isn't in your company's list." }, 404);
    return json(r);
  }
  if (path === "/api/boss/activate" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 1000); } catch { return json({ error: "bad request" }, 400); }
    const boss = hex32(body.boss), device = hex32(body.device);
    if (!boss || !device) return json({ ok: false, reason: "unknown", contact: await stub.contact() }, 403);
    const r = await stub.bossActivate(boss, device, deviceLabel(request.headers.get("User-Agent") || ""));
    return r.ok ? json(r) : json({ ok: false, reason: r.reason, contact: await stub.contact() }, 403);
  }
  if ((path === "/api/boss/claim" || path === "/api/boss/login") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 1000); } catch { return json({ error: "bad request" }, 400); }
    const boss = hex32(body.boss), device = hex32(body.device);
    const passcode = typeof body.passcode === "string" ? body.passcode : "";
    if (!boss || !device) return json({ error: "bad request" }, 400);
    if (passcode.length < 6 || passcode.length > 200) return json({ error: "The passcode needs at least 6 characters." }, 400);
    const r = await stub.bossPasscode(boss, device, passcode, path.endsWith("claim"));
    if (r.token) return json({ token: r.token });
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", contact: await stub.contact() }, 403);
    if (r.error === "taken") return json({ error: "A boss passcode is already set. Enter it to open the dashboard." }, 409);
    if (r.error === "unclaimed") return json({ error: "No boss passcode is set yet." }, 409);
    if (r.error === "wait") return json({ error: "Too many wrong tries. Wait a few minutes, then try again." }, 429, { "Retry-After": String(r.retryAfter) });
    return json({ error: `That passcode isn't right.${r.left ? ` ${r.left} more tr${r.left === 1 ? "y" : "ies"} before a short wait.` : ""}` }, 401);
  }
  const bossToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (path === "/api/boss/data" && request.method === "GET") {
    const r = await stub.bossData(bossToken);
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", contact: await stub.contact() }, 403);
    const origin = new URL(request.url).origin;
    return json({ ...r, booking: r.booking ? { ...r.booking, link: `${origin}/book?c=${r.booking.key}`, key: undefined } : null, slots: r.slots.map((x) => ({ ...x, link: `${origin}/?k=${x.key}`, key: undefined })) });
  }
  if (path === "/api/boss/order-signature" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const oid = typeof body.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.id) ? body.id : null;
    if (!oid) return json({ error: "bad request" }, 400);
    const r = await stub.bossOrderSignature(bossToken, oid);
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", contact: await stub.contact() }, 403);
    if (r.error) return json({ error: "That order's signature isn't here." }, 404);
    return json(r);
  }
  if (path === "/api/boss/paid" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const invId = typeof body.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.id) ? body.id : null;
    if (!invId) return json({ error: "bad request" }, 400);
    const r = await stub.bossMarkPaid(bossToken, invId);
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", contact: await stub.contact() }, 403);
    if (r.error === "unknown") return json({ error: "That invoice isn't here." }, 404);
    return json({ ok: true, invoice: r.invoice });
  }
  if ((path === "/api/boss/add-rep" || path === "/api/boss/rep-off") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const n = body.n === undefined || body.n === null ? null : Number(body.n);
    if (n !== null && (!Number.isInteger(n) || n < 1)) return json({ error: "bad request" }, 400);
    let r;
    if (path === "/api/boss/add-rep") {
      const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 60) : "";
      if (!name) return json({ error: "Type the rep's name." }, 400);
      r = await stub.bossAddRep(bossToken, name, n);
    } else {
      if (n === null) return json({ error: "bad request" }, 400);
      r = await stub.bossRepOff(bossToken, n);
    }
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", contact: await stub.contact() }, 403);
    if (r.error === "full") return json({ error: `All ${r.places} rep places your company paid for are in use. Switch off a rep to free a place, or contact the seller to add more.` }, 409);
    if (r.error === "legacy") return json({ error: "This team uses one shared rep link, so reps can't be added here. Contact the seller." }, 409);
    if (r.error === "unknown") return json({ error: "That rep place isn't here." }, 404);
    const origin = new URL(request.url).origin;
    return json({ ok: true, link: r.key ? `${origin}/?k=${r.key}` : null, n: r.n ?? n, slots: r.slots.map((x) => ({ ...x, link: `${origin}/?k=${x.key}`, key: undefined })) });
  }
  // ── Marlon Orders: the shop's order link (/o?s=…), the rep's phone, the boss dashboard and the warehouse link ─────
  if ((path.startsWith("/api/shop/") || path.startsWith("/api/orders/rep") || path === "/api/boss/shop-orders" || path.startsWith("/api/wh/")) && request.method === "POST") {
    let body;
    try { body = await readJson(request, 60000); } catch { return json({ error: "That request was too big or not readable." }, 400); }
    const origin = new URL(request.url).origin;
    const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
    const oid = (v) => (typeof v === "string" && /^so_[0-9a-f]{16}$/.test(v) ? v : null);
    const contact = async () => ({ contact: await stub.contact() });
    if (path.startsWith("/api/shop/")) {
      const key = hex32(body.s);
      if (!key) return json({ state: "unknown", error: "This order link isn't valid." }, 404);
      const pass = typeof body.pass === "string" && /^\d{4}$/.test(body.pass) ? body.pass : null;
      const shopError = async (r) => {
        if (r.state === "unknown") return json({ state: "unknown", error: "This order link isn't valid. Ask your sales rep for a new one." }, 404);
        if (r.state === "off") return json({ state: "off", company: r.company, error: "This order link is switched off. Ask your sales rep." }, 403);
        if (r.error === "nopass") return json({ error: "Choose your ordering password first.", reason: "nopass" }, 409);
        if (r.error === "taken") return json({ error: "An ordering password is already set for this shop. Enter it when you send an order.", reason: "taken" }, 409);
        if (r.error === "wait") return json({ error: "Too many wrong passwords. Wait 15 minutes, then try again.", reason: "wait" }, 429, { "Retry-After": String(r.retryAfter) });
        if (r.error === "wrong") return json({ error: `That password isn't right.${r.left ? ` ${r.left} more tr${r.left === 1 ? "y" : "ies"} before a 15-minute wait.` : ""}`, reason: "wrong" }, 401);
        if (r.error === "gone") return json({ error: "An item on your order isn't offered any more. The list has been refreshed: check your order and send it again.", reason: "refresh" }, 409);
        if (r.error === "oos") return json({ error: `${r.name} just went out of stock. Take it off your order and send it again.`, reason: "refresh" }, 409);
        if (r.error === "empty") return json({ error: "Add at least one item and how many." }, 400);
        if (r.error === "locked") return json({ error: r.order?.status === "cancelled" ? "This order was cancelled." : "This order is already being packed, so it can't be changed or cancelled now. Contact your sales rep.", reason: "locked", order: r.order }, 409);
        if (r.error === "busy-day") return json({ error: "This shop has sent a lot of orders today. Please contact your sales rep." }, 429);
        if (r.error === "unknown") return json({ error: "That order isn't here any more." }, 404);
        if (r.error === "busy" || r.state === "busy") return json({ state: "busy", error: "The product list couldn't be loaded just now. Try again in a minute." }, 503);
        return null;
      };
      let r;
      if (path === "/api/shop/info") r = await stub.shopInfo(key, typeof body.since === "string" ? body.since.slice(0, 60) : null);
      else if (path === "/api/shop/password") {
        if (!pass) return json({ error: "The password is 4 numbers." }, 400);
        if (/^(\d)\1{3}$/.test(pass) || ["1234", "4321", "0123", "9876"].includes(pass)) return json({ error: "That password is too easy to guess. Choose 4 other numbers." }, 400);
        r = await stub.shopSetPass(key, pass);
      } else {
        if (!pass) return json({ error: "Type your 4-number ordering password.", reason: "pass" }, 400);
        if (path === "/api/shop/orders") r = await stub.shopOrders(key, pass);
        else if (path === "/api/shop/cancel") { const id = oid(body.id); if (!id) return json({ error: "bad request" }, 400); r = await stub.shopCancel(key, pass, id, origin); }
        else if (path === "/api/shop/order") {
          const id = body.id === undefined || body.id === null ? null : oid(body.id);
          if (body.id && !id) return json({ error: "bad request" }, 400);
          const raw = Array.isArray(body.lines) ? body.lines.slice(0, 400) : [];
          const lines = [];
          for (const l of raw) {
            const pid = typeof l?.id === "string" && /^[A-Za-z0-9_:.-]{1,80}$/.test(l.id) ? l.id : null;
            const qty = typeof l?.qty === "number" ? l.qty : Number(l?.qty);
            if (!pid || !Number.isFinite(qty) || qty <= 0) continue;
            if (qty > 99999) return json({ error: "One of the amounts is too big. Check it and try again." }, 400);
            lines.push({ id: pid, qty: Math.round(qty * 100) / 100 });
          }
          if (!lines.length) return json({ error: "Add at least one item and how many." }, 400);
          const delivery = typeof body.delivery === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.delivery) ? body.delivery : null;
          if (!delivery) return json({ error: "Choose the delivery date.", field: "delivery" }, 400);
          if (delivery < addDays(todayUTC(), -1) || delivery > addDays(todayUTC(), 90)) return json({ error: "Choose a delivery date from today, up to 90 days ahead.", field: "delivery" }, 400);
          r = await stub.shopOrder(key, pass, { id, lines, delivery, note: txt(body.note, 200) }, origin);
        } else return json({ error: "not found" }, 404);
      }
      return (await shopError(r)) || json(r);
    }
    if (path.startsWith("/api/orders/rep")) {
      const key = hex32(body.key), device = hex32(body.device);
      if (!key || !device) return json({ error: "This phone isn't set up." }, 400);
      let r;
      if (path === "/api/orders/rep") r = await stub.repOrders(key, device, origin);
      else if (path === "/api/orders/rep/link") {
        const shop = txt(body.shop, 60), address = txt(body.address, 120);
        if (!shop) return json({ error: "Type the shop's name." }, 400);
        r = await stub.repLinkCreate(key, device, shop, address, origin);
      } else if (path === "/api/orders/rep/link-set") {
        const lk = hex32(body.link);
        if (!lk) return json({ error: "bad request" }, 400);
        r = await stub.repLinkSet(key, device, lk, { off: typeof body.off === "boolean" ? body.off : null, resetPass: body.resetPass === true, renew: body.renew === true }, origin);
      } else if (path === "/api/orders/rep/products") r = await stub.repProducts(key, device);
      else if (path === "/api/orders/rep/oos") {
        const pid = typeof body.id === "string" && /^[A-Za-z0-9_:.-]{1,80}$/.test(body.id) ? body.id : null;
        if (!pid) return json({ error: "bad request" }, 400);
        r = await stub.repOos(key, device, pid, Boolean(body.out));
      } else if (path === "/api/orders/rep/set") {
        const id = oid(body.id), action = ["invoiced", "packing", "packed", "delivered", "cancel"].includes(body.action) ? body.action : null;
        if (!id || !action) return json({ error: "bad request" }, 400);
        const invoiceId = typeof body.invoiceId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.invoiceId) ? body.invoiceId : null;
        const invoiceNumber = Number.isInteger(body.invoiceNumber) && body.invoiceNumber > 0 ? body.invoiceNumber : null;
        if (action === "invoiced" && !invoiceId) return json({ error: "bad request" }, 400);
        r = await stub.repOrderSet(key, device, id, action, { invoiceId, invoiceNumber }, origin);
      } else return json({ error: "not found" }, 404);
      if (r.error === "off") return json({ error: "This phone is switched off.", reason: "off", ...(await contact()) }, 403);
      if (r.error === "notorders") return json({ error: "Marlon Orders isn't switched on for your company.", reason: "notorders" }, 403);
      if (r.error === "unknown") return json({ error: "That isn't here any more." }, 404);
      if (r.error === "inv") return json({ error: "Marlon Inventory couldn't be reached. Try again in a minute." }, 503);
      if (r.error === "limit") return json({ error: "Your company has reached 5,000 shop links." }, 409);
      if (r.error === "warehouse") return json({ error: "Your warehouse packs the orders: it marks them packing and packed." }, 409);
      if (r.error === "cancelled") return json({ error: "This order was cancelled.", order: r.order }, 409);
      if (r.error === "status") return json({ error: "That order has already moved on. It's been refreshed.", order: r.order }, 409);
      if (r.error) return json({ error: "bad request" }, 400);
      return json(r);
    }
    if (path === "/api/boss/shop-orders") {
      const r = await stub.bossShopOrders((request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""), origin);
      if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
      if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", ...(await contact()) }, 403);
      return json(r);
    }
    // The warehouse link.
    const wk = hex32(body.k);
    if (!wk) return json({ state: "unknown", error: "This warehouse link isn't valid." }, 404);
    let r;
    if (path === "/api/wh/orders") r = await stub.warehouseOrders(wk);
    else if (path === "/api/wh/set") {
      const id = oid(body.id), action = body.action === "packing" || body.action === "packed" ? body.action : null;
      if (!id || !action) return json({ error: "bad request" }, 400);
      r = await stub.warehouseSet(wk, id, action, origin);
    } else return json({ error: "not found" }, 404);
    if (r.state === "unknown") return json({ state: "unknown", error: "This warehouse link isn't valid. Ask for the new one." }, 404);
    if (r.state === "off") return json({ state: "off", company: r.company, error: "This warehouse link is switched off." }, 403);
    if (r.error === "status") return json({ error: "Someone already moved this order on. The list has been refreshed.", order: r.order }, 409);
    if (r.error) return json({ error: "That order isn't here any more." }, 404);
    return json(r);
  }
  // ── Marlon Rentals booking link: the public booking page and the owner dashboard's Bookings ──────────────────
  // A booking item's photo on the public booking page (cached: the address changes when the photo changes).
  if (path === "/api/book/photo" && request.method === "GET") {
    const q = new URL(request.url).searchParams, key = q.get("c"), item = q.get("i");
    if (!BOOK_KEY.test(key || "") || !/^bi_[0-9a-f]{16}$/.test(item || "")) return new Response("Not found", { status: 404 });
    const photo = await stub.bookPhoto(key, item);
    if (!photo) return new Response("Not found", { status: 404 });
    return new Response(Uint8Array.from(atob(photo), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=86400" } });
  }
  if (path.startsWith("/api/book/") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 8000); } catch { return json({ error: "bad request" }, 400); }
    if (path === "/api/book/status") {
      const ref = typeof body.ref === "string" && BOOK_KEY.test(body.ref) ? body.ref : null;
      const r = ref ? await stub.bookStatus(ref) : { state: "unknown" };
      return json(r, r.state === "unknown" ? 404 : 200);
    }
    const key = typeof body.key === "string" && BOOK_KEY.test(body.key) ? body.key : null;
    if (!key) return json({ state: "unknown" }, 404);
    if (path === "/api/book/info") {
      const day = typeof body.day === "string" && BOOK_DAY.test(body.day) ? body.day : null;
      const r = await stub.bookInfo(key, day, day && typeof body.dayTo === "string" && BOOK_DAY.test(body.dayTo) && body.dayTo >= day ? body.dayTo : null);
      return json(r, r.state === "unknown" ? 404 : 200);
    }
    if (path === "/api/book/submit") {
      const c = cleanBooking(body);
      if (c.error) return json({ error: c.error, field: c.field }, 400);
      const r = await stub.bookSubmit(key, c.booking);
      if (r.error === "unknown") return json({ state: "unknown", error: "This booking link isn't valid." }, 404);
      if (r.error === "closed") return json({ state: "closed", company: r.company, error: "Bookings are closed." }, 409);
      if (r.error === "day") return json({ error: "Choose dates from today on (up to a year ahead, at most 31 days).", field: "day" }, 400);
      if (r.error === "busy") return json({ error: "This company has had a lot of bookings today. Please try again tomorrow or contact them." }, 429);
      if (r.error === "taken") return json({ error: `Not enough free on those dates: ${r.short.map((x) => x.name ? `${x.name} (${x.free} free)` : "an item that's no longer offered").join(", ")}. Please change how many and try again.`, field: "items", short: r.short }, 409);
      if (r.error) return json({ error: "Choose at least one item and how many.", field: "items" }, 400);
      return json({ ok: true, company: r.company, booking: r.booking });
    }
    return json({ error: "not found" }, 404);
  }
  if (path.startsWith("/api/boss/book") && request.method === "POST") {
    let body;
    try { body = await readJson(request, path === "/api/boss/book-item-photo" ? 400000 : 2000); } catch { return json({ error: path === "/api/boss/book-item-photo" ? "That photo is too big." : "bad request" }, 400); }
    let r;
    const jpeg = (v, max) => (typeof v === "string" && v.length > 100 && v.length < max && /^[A-Za-z0-9+/=]+$/.test(v) ? v : null);
    if (path === "/api/boss/bookings") r = await stub.bossBookings(bossToken);
    else if (path === "/api/boss/book-item-photo") {
      const id = typeof body.id === "string" && /^bi_[0-9a-f]{16}$/.test(body.id) ? body.id : null;
      if (!id) return json({ error: "bad request" }, 400);
      if (body.remove) r = await stub.bossBookItemPhoto(bossToken, id, null, null);
      else {
        const photo = jpeg(body.photo, 300000), thumb = jpeg(body.thumb, 40000);
        if (!photo || !thumb) return json({ error: "That photo couldn't be used. Take it again." }, 400);
        r = await stub.bossBookItemPhoto(bossToken, id, photo, thumb);
      }
    }
    else if (path === "/api/boss/book-item") {
      const c = cleanBookItem(body);
      if (c.error) return json({ error: c.error }, 400);
      r = await stub.bossBookItemSave(bossToken, c.item);
    } else if (path === "/api/boss/book-item-delete") r = await stub.bossBookItemDelete(bossToken, typeof body.id === "string" ? body.id : "");
    else if (path === "/api/boss/book-decide") {
      const id = typeof body.id === "string" && /^bk_[0-9a-f]{16}$/.test(body.id) ? body.id : null;
      if (!id || !["accept", "cancel"].includes(body.action)) return json({ error: "bad request" }, 400);
      r = await stub.bossBookDecide(bossToken, id, body.action);
    } else return json({ error: "not found" }, 404);
    if (r.error === "signin") return json({ error: "Please enter your passcode again." }, 401);
    if (r.error === "off") return json({ error: "This phone's access has been switched off.", reason: "off", contact: await stub.contact() }, 403);
    if (r.error === "duplicate") return json({ error: "You already have an item with that name." }, 409);
    if (r.error === "limit") return json({ error: "You can list up to 200 items." }, 409);
    if (r.error === "state") return json({ error: r.booking.status === "cancelled" ? "That booking is already cancelled." : "That booking was already accepted.", booking: r.booking }, 409);
    if (r.error) return json({ error: "That isn't here any more. Refresh and try again." }, 404);
    if (r.key) r.link = `${new URL(request.url).origin}/book?c=${r.key}`;
    if (r.booking) r.message = bookingMessage(r.company, r.booking, new URL(request.url).origin);
    return json(r);
  }
  if (path === "/api/boss/logout" && request.method === "POST") { await stub.bossLogout(bossToken); return new Response(null, { status: 204 }); }

  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (path.startsWith("/api/console/") && !["/api/console/state", "/api/console/claim", "/api/console/login", "/api/console/logout"].includes(path)
    && !(await stub.check(token))) return json({ error: "Please enter your passcode again." }, 401);
  if (path === "/api/console/buyers" && request.method === "GET") return json(await stub.buyers());
  if (path === "/api/console/pay" || path === "/api/console/pay/set" || path === "/api/console/pay/newlink" || path === "/api/console/pay/moveboss") {
    const origin = String(env.PAY_ORIGIN || "https://marlon-pay.marlon615.workers.dev").replace(/\/$/, "");
    const withLink = (s) => ({ ...s, ownerLink: `${origin}/?k=${s.ownerKey}`, payLink: `${origin}/?k=${s.payKey}`, ownerKey: undefined, payKey: undefined });
    if (!env.PAY) return json({ connected: false, error: "Marlon Pay isn't connected yet (deploy marlon-pay, then this app)." });
    try {
      if (request.method === "GET") return json({ connected: true, payOrigin: origin, stores: (await env.PAY.stores()).stores.map(withLink) });
      let body;
      try { body = await readJson(request, 2000); } catch { return json({ error: "bad request" }, 400); }
      const r = path === "/api/console/pay" ? await env.PAY.createStore(body.name)
        : path === "/api/console/pay/newlink" ? await env.PAY.newPayLink(body.id)
        : path === "/api/console/pay/moveboss" ? await env.PAY.moveBoss(body.id)
        : await env.PAY.setStore(body.id, { paid: body.paid, off: body.off, payOff: body.payOff });
      if (r.error) return json({ error: r.error === "unknown" ? "That store isn't there." : r.error }, 400);
      return json({ connected: true, store: withLink(r.store) });
    } catch { return json({ connected: false, error: "Marlon Pay couldn't be reached. Try again in a moment." }); }
  }
  if (path === "/api/console/buyers" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 2000); } catch { return json({ error: "bad request" }, 400); }
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    const devices = Number(body.devices);
    const amount = typeof body.amount === "number" ? body.amount : Number(String(body.amount ?? "").replace(/[$,\s]/g, ""));
    if (!name) return json({ error: "Type the buyer's name." }, 400);
    if (!Number.isInteger(devices) || devices < 1 || devices > 1000) return json({ error: "Choose how many devices (1 or more)." }, 400);
    if (String(body.amount ?? "").trim() === "" || !Number.isFinite(amount) || amount < 0 || amount > 1e9) return json({ error: "Type how much the buyer paid (0 or more)." }, 400);
    const kind = body.kind === "team" ? "team" : "solo";
    const ph = cleanPhone(body.phone), em = cleanEmail(body.email);
    if (ph.error) return json({ error: ph.error }, 400);
    if (em.error) return json({ error: em.error }, 400);
    const buyer = await stub.createBuyer(name, devices, Math.round(amount * 100), kind, ph.phone, em.email);
    const origin = new URL(request.url).origin;
    return json({ buyer, link: `${origin}/?k=${buyer.id}`, bossLink: buyer.bossKey ? `${origin}/boss?b=${buyer.bossKey}` : null,
      repLinks: buyer.slots.map((x) => `${origin}/?k=${x.key}`) });
  }
  if ((path === "/api/console/buyer-off" || path === "/api/console/device-off") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 1000); } catch { return json({ error: "bad request" }, 400); }
    const id = typeof body.id === "string" && /^[0-9a-f]{32}$/.test(body.id) ? body.id : null;
    if (!id) return json({ error: "bad request" }, 400);
    if (path === "/api/console/buyer-off") {
      const buyer = await stub.setBuyerOff(id, Boolean(body.off));
      return buyer ? json({ buyer }) : json({ error: "not found" }, 404);
    }
    const device = typeof body.device === "string" && /^[0-9a-f]{32}$/.test(body.device) ? body.device : null;
    if (!device) return json({ error: "bad request" }, 400);
    const r = await stub.setDeviceOff(id, device, Boolean(body.off));
    if (r.error === "full") return json({ error: "All this buyer's places are in use. Switch another of their phones off first." }, 409);
    if (r.error === "replaced") return json({ error: "This rep's link was replaced, so this phone can't come back. Send the new link instead." }, 409);
    if (r.error === "released") return json({ error: "The boss switched this rep off and freed their link, so this phone can't come back." }, 409);
    return r.buyer ? json({ buyer: r.buyer }) : json({ error: "not found" }, 404);
  }
  if (path === "/api/console/delete-buyer" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    if (!id) return json({ error: "bad request" }, 400);
    const left = await stub.leftovers(id);
    if (!(await stub.deleteBuyer(id))) return json({ error: "not found" }, 404);
    return json({ ok: true, removed: left, left: await stub.leftovers(id) });
  }
  if (path === "/api/console/replace-rep-link" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id), n = Number(body.n);
    if (!id || !Number.isInteger(n) || n < 1) return json({ error: "bad request" }, 400);
    const r = await stub.replaceRepLink(id, n);
    return r ? json({ buyer: r.buyer, link: `${new URL(request.url).origin}/?k=${r.key}` }) : json({ error: "not found" }, 404);
  }
  if (path === "/api/console/pro" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    const pct = typeof body.discountPct === "number" ? body.discountPct : Number(String(body.discountPct ?? "0").replace(/[%\s]/g, "") || 0);
    if (!id) return json({ error: "bad request" }, 400);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return json({ error: "The special deal must be between 0 and 100 %." }, 400);
    const reps = body.reps === undefined || body.reps === null ? null : cleanReps(body.reps);
    if (body.reps !== undefined && body.reps !== null && reps === null) return json({ error: "Type how many reps they have (a whole number, 1 or more)." }, 400);
    const cur = (await stub.buyers()).buyers.find((x) => x.id === id);
    if (!cur) return json({ error: "not found" }, 404);
    if (body.pro && reps === null && !cur.pro && !cur.proRepsSaved) return json({ error: "Say how many reps they have before switching Pro on." }, 400);
    const r = await stub.setPro(id, Boolean(body.pro), Math.round(pct * 100) / 100, reps, typeof body.startDate === "string" ? body.startDate : null);
    return r ? json(r) : json({ error: "not found" }, 404);
  }
  // Marlon Orders (a one-time paid add-on) and its warehouse link.
  if ((path === "/api/console/orders" || path === "/api/console/warehouse") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    if (!id) return json({ error: "bad request" }, 400);
    if (path === "/api/console/orders") {
      let cents = null;
      if (body.amount !== undefined && body.amount !== null && String(body.amount).trim() !== "") {
        const amount = typeof body.amount === "number" ? body.amount : Number(String(body.amount).replace(/[$,\s]/g, ""));
        if (!Number.isFinite(amount) || amount < 0 || amount > 1e7) return json({ error: "Type what they paid for Marlon Orders (0 or more)." }, 400);
        cents = Math.round(amount * 100);
      }
      const r = await stub.setOrders(id, Boolean(body.on), cents);
      return r ? json(r) : json({ error: "not found" }, 404);
    }
    const r = await stub.setWarehouse(id, { on: typeof body.on === "boolean" ? body.on : null, renew: body.renew === true });
    if (r.error === "solo") return json({ error: "A warehouse link is for team companies (with reps)." }, 409);
    if (r.error) return json({ error: "not found" }, 404);
    return json(r);
  }
  if (path === "/api/console/business-type" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    if (!id) return json({ error: "bad request" }, 400);
    let addonCents = null;
    if (body.addonCents !== undefined && body.addonCents !== null) {
      addonCents = Number(body.addonCents);
      if (!Number.isInteger(addonCents) || addonCents < 0 || addonCents > 10000000) return json({ error: "Type the add-on's monthly price, e.g. 15 or 15.00." }, 400);
    }
    const type = body.type === "rentals" || body.type === "deliveries" ? body.type : null;
    const r = await stub.setTypes(id, { both: Boolean(body.both), addonCents, type });
    return r ? json(r) : json({ error: "not found" }, 404);
  }
  if (path === "/api/console/buyer-contact" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    if (!id) return json({ error: "bad request" }, 400);
    const ph = cleanPhone(body.phone), em = cleanEmail(body.email);
    if (ph.error) return json({ error: ph.error }, 400);
    if (em.error) return json({ error: em.error }, 400);
    const buyer = await stub.setBuyerContact(id, ph.phone, em.email);
    return buyer ? json({ buyer }) : json({ error: "not found" }, 404);
  }
  if (path === "/api/console/rename" && request.method === "POST") {
    // Only the name changes: the company's links, keys, phones, products and settings stay exactly as they are.
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    if (!id) return json({ error: "bad request" }, 400);
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (!name) return json({ error: "Type the new name." }, 400);
    const buyer = await stub.renameBuyer(id, name);
    return buyer ? json({ buyer: { id: buyer.id, name: buyer.name } }) : json({ error: "not found" }, 404);
  }
  if (path === "/api/console/buyer-update" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 1000); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    if (!id) return json({ error: "bad request" }, 400);
    const cur = (await stub.buyers()).buyers.find((x) => x.id === id);
    if (!cur) return json({ error: "not found" }, 404);
    // Check everything first: nothing is saved unless all of it is right.
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (!name) return json({ error: "Type the customer's name.", field: "name" }, 400);
    const ph = cleanPhone(body.phone), em = cleanEmail(body.email);
    if (ph.error) return json({ error: ph.error, field: "phone" }, 400);
    if (em.error) return json({ error: em.error, field: "email" }, 400);
    const pro = Boolean(body.pro);
    const pct = typeof body.discountPct === "number" ? body.discountPct : Number(String(body.discountPct ?? "0").replace(/[%\s]/g, "") || 0);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return json({ error: "The special deal must be between 0 and 100 %.", field: "deal" }, 400);
    const reps = body.reps === undefined || body.reps === null || body.reps === "" ? null : cleanReps(body.reps);
    if (body.reps !== undefined && body.reps !== null && body.reps !== "" && reps === null) return json({ error: "Type how many reps they have (a whole number, 1 or more).", field: "reps" }, 400);
    if (pro && reps === null && !cur.pro && !cur.proRepsSaved) return json({ error: "Type how many reps they have before switching Pro on.", field: "reps" }, 400);
    await stub.renameBuyer(id, name);
    await stub.setBuyerContact(id, ph.phone, em.email);
    const r = await stub.setPro(id, pro, Math.round(pct * 100) / 100, reps, typeof body.startDate === "string" ? body.startDate : null);
    return json(r);
  }
  if (path === "/api/console/pro-notice" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 300); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    if (!id) return json({ error: "bad request" }, 400);
    const b = (await stub.buyers()).buyers.find((x) => x.id === id);
    if (!b) return json({ error: "not found" }, 404);
    if (!b.pro) return json({ error: "Switch Marlon Pro on for this company first." }, 409);
    const notice = await stub.proNotice(id, typeof body.startDate === "string" ? body.startDate : null);
    return json({ notice });
  }
  // Marlon Rentals: a new rental company (owner dashboard + one staff link + booking link, made together), and the booking link.
  if (path === "/api/console/rental-company" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 2000); } catch { return json({ error: "bad request" }, 400); }
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    const amount = typeof body.amount === "number" ? body.amount : Number(String(body.amount ?? "").replace(/[$,\s]/g, ""));
    if (!name) return json({ error: "Type the rental company's name." }, 400);
    if (String(body.amount ?? "").trim() === "" || !Number.isFinite(amount) || amount < 0 || amount > 1e9) return json({ error: "Type how much they paid (0 or more)." }, 400);
    const ph = cleanPhone(body.phone), em = cleanEmail(body.email);
    if (ph.error) return json({ error: ph.error }, 400);
    if (em.error) return json({ error: em.error }, 400);
    const buyer = await stub.createRentalCompany(name, Math.round(amount * 100), ph.phone, em.email);
    const origin = new URL(request.url).origin;
    return json({ buyer, ownerLink: `${origin}/boss?b=${buyer.bossKey}`, staffLink: `${origin}/?k=${buyer.slots[0].key}`, bookingLink: `${origin}/book?c=${buyer.bookKey}` });
  }
  if ((path === "/api/console/booking" || path === "/api/console/booking-make") && request.method === "POST") {
    let body;
    try { body = await readJson(request, 500); } catch { return json({ error: "bad request" }, 400); }
    const id = hex32(body.id);
    if (!id) return json({ error: "bad request" }, 400);
    const r = path === "/api/console/booking" ? await stub.setBookingOff(id, Boolean(body.off)) : await stub.makeBookingLink(id);
    if (r.error === "solo") return json({ error: "A booking link needs the owner dashboard, which only team companies have." }, 409);
    if (r.error === "notrentals") return json({ error: "Only rental companies get a booking link." }, 409);
    if (r.error === "nobooking") return json({ error: "This company has no booking link yet." }, 409);
    if (r.error) return json({ error: "not found" }, 404);
    return json(r);
  }
  // Marlon Inventory stores, from this console (Inventory's InvAdmin entrypoint runs the same code as its own console).
  if (path === "/api/console/inv" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 2_000_000); } catch { return json({ error: "bad request" }, 400); }
    if (!env.INVADMIN) return json({ connected: false, error: "Marlon Inventory isn't connected to this console yet." });
    const action = typeof body.action === "string" ? body.action : "";
    if (!["stores", "create", "set", "import", "marlon-companies", "marlon-link", "chains", "chain-create", "chain-store", "chain-set"].includes(action)) return json({ error: "not found" }, 404);
    try {
      const r = await env.INVADMIN.run(action, body);
      return json({ connected: true, invOrigin: String(env.INV_ORIGIN || "https://marlon-inventory.marlon615.workers.dev").replace(/\/$/, ""), ...r.body }, r.status);
    } catch { return json({ connected: false, error: "Marlon Inventory couldn't be reached. Try again in a moment." }); }
  }
  if (path === "/api/console/contact" && request.method === "POST") {
    let body;
    try { body = await readJson(request, 2000); } catch { return json({ error: "bad request" }, 400); }
    return json({ contact: await stub.setContact(typeof body.contact === "string" ? body.contact.trim().slice(0, 200) : "") });
  }
  if (path === "/api/console/stats" && request.method === "GET") {
    if (!(await stub.check(token))) return json({ error: "Please enter your passcode again." }, 401);
    return json(await stub.stats());
  }
  if (path === "/api/console/logout" && request.method === "POST") {
    await stub.logout(token);
    return new Response(null, { status: 204 });
  }
  return json({ error: "not found" }, 404);
}

const bodies = new Map(); // decoded binary bodies, made once per isolate
const bodyOf = (path, f) => {
  if (f.text !== undefined) return f.text;
  if (!bodies.has(path)) bodies.set(path, Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)));
  return bodies.get(path);
};
const matches = (pattern, path) => (pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : pattern === path);

function respond(request, path, f, status = 200) {
  const headers = new Headers({ "Content-Type": f.type, "Cache-Control": "no-cache", ETag: f.etag });
  for (const r of RULES) if (matches(r.pattern, path)) for (const [k, v] of Object.entries(r.headers)) headers.set(k, v);
  if (status === 200 && request.headers.get("If-None-Match") === f.etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : bodyOf(path, f), { status, headers });
}

/** What the marlon-inventory Worker can ask (its MARLON service binding; never on the internet). */
export class MarlonLink extends WorkerEntrypoint {
  #stub() { return this.env.STATS.get(this.env.STATS.idFromName("all")); }
  async companies() { return this.#stub().linkCompanies(); }
  async setLink(buyerId, storeId, storeName) {
    const ok = (v) => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
    if (!ok(buyerId) || (storeId !== null && !ok(storeId))) return { error: "unknown" };
    return this.#stub().setInvLink(buyerId, storeId, String(storeName || "").replace(/\s+/g, " ").trim().slice(0, 80));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await api(request, env, url.pathname); } catch (err) { console.error("api error", url.pathname, err?.message || err); return json({ error: "Something went wrong." }, 500); }
    }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { path = url.pathname; }
    // Canonical URLs: "/index.html" → "/", "/v.html" → "/v".
    if (/\/index\.html$/.test(path)) return Response.redirect(new URL(path.replace(/index\.html$/, "") + url.search, url), 307);
    if (/\.html$/.test(path) && path !== "/404.html") return Response.redirect(new URL(path.replace(/\.html$/, "") + url.search, url), 307);
    // An iPhone adds the app to its home screen with its own storage, so the personal link has to travel with it:
    // "/manifest.webmanifest?k=…" starts the home-screen app at "/?k=…".
    const k = url.searchParams.get("k");
    if (path === "/manifest.webmanifest" && k && /^[0-9a-f]{32}$/.test(k) && FILES[path]) {
      const m = JSON.parse(FILES[path].text);
      m.start_url = `/?k=${k}`;
      m.id = `/?k=${k}`; // each personal link installs as its own app (its own storage), never as another link's app
      return new Response(JSON.stringify(m), { headers: { "Content-Type": FILES[path].type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } });
    }
    // A buyer's signing link: "/s/<secret>" always opens the signing page (the page reads the secret from the address).
    if (/^\/s\/[0-9a-f]{64}$/.test(path) && FILES["/sign.html"]) return respond(request, "/s/*", FILES["/sign.html"]);
    const key = path.endsWith("/") ? path + "index.html" : FILES[path] ? path : FILES[path + ".html"] ? path + ".html" : null;
    if (key && FILES[key]) return respond(request, path, FILES[key]);
    return respond(request, path, FILES["/404.html"], 404);
  },
};

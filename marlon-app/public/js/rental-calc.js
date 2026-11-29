/**
 * Rental mode: the sums and rules, with no screen code (the phone, the boss dashboard, the Worker and the tests all use
 * this one file, so they can never disagree).
 *
 * A rental invoice is a normal invoice with `rental`:
 *   { out: "YYYY-MM-DD", due: "YYYY-MM-DD", deposit: number | null,
 *     returned: false | true, returnDate, returnedAt (ISO), lateDays,
 *     check: [{ productId, name, qty, back, missing, damaged, note }],          what came back, ticked off at pickup
 *     pickupSignature (data URL, phone only), pickupSignedAt, pickupName }
 * The customer signs at drop-off with the invoice's normal signature. At pickup the missing, damage and late charges are
 * added as ordinary invoice lines (productId "rc:missing:…", "rc:damage:…", "rc:late"), so every total, receipt, PDF,
 * QR page and the boss's numbers include them with no extra sums. The deposit is then taken off: balance = total − deposit
 * (a negative balance is money to give back).
 * Invoices for deliveries have no `rental` and nothing here touches them.
 */
import { money, parseAmount, parseISODate, prettyDate, toCents } from "./util.js";

export const BUSINESS_TYPES = Object.freeze(["deliveries", "rentals"]);
export const TYPE_NAMES = Object.freeze({ deliveries: "Deliveries", rentals: "Rentals" });
export const CHARGE_PREFIX = "rc:";
// The agreement says the customer pays the cost-if-lost amount for a lost or damaged item, so damage defaults to 100 %.
export const DEFAULT_DAMAGE_PCT = 100;
/** The rental terms the customer ticks "I agree" to (the owner can change them in Settings). */
export const DEFAULT_TERMS = [
  "I am responsible for the items listed until they are returned.",
  "If an item is lost or damaged, I pay its cost-if-lost amount shown above.",
  "Late fees apply for every day after the due-back date, at the rate shown above.",
  "The deposit can be kept against any charges.",
].join("\n");
export const CONDITIONS = Object.freeze(["Good", "Fair", "Worn", "Damaged"]);
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[A-Za-z]{2,}$/;
const TIME = /^\d{2}:\d{2}$/;

/**
 * What still has to be filled in before the customer can sign the agreement (empty list = ready). The ID photo is
 * optional and never listed. inv: the invoice as it stands (store, address, items, rental).
 */
export function agreementMissing(inv) {
  const r = inv.rental || {}, out = [];
  if (!String(inv.store || "").trim()) out.push("customer's full name");
  if (!String(r.phone || "").replace(/\D/g, "").length || String(r.phone || "").replace(/\D/g, "").length < 7) out.push("phone number");
  if (!EMAIL.test(String(r.email || "").trim())) out.push("email");
  if (!String(inv.address || "").trim()) out.push("address");
  if (!rentItems(inv).length) out.push("at least one item");
  if (!DAY.test(r.out || "") || !TIME.test(r.outTime || "")) out.push("out date and time");
  if (!DAY.test(r.due || "") || !TIME.test(r.dueTime || "")) out.push("due date and time");
  else if (daysBetween(r.out, r.due) < 0 || (r.out === r.due && String(r.dueTime) <= String(r.outTime))) out.push("a due time after the out time");
  if (parseAmount(r.deposit) === null) out.push("deposit (0 if none)");
  if (!r.agreedAt) out.push("the customer ticking “I agree” to the terms");
  return out;
}

/** The late fee per day for a rental: the one saved on it when signed, else the owner's (null = one day's rent). */
export const lateFeeOf = (r, ownerFee = null) => (parseAmount(r?.lateFee) ?? parseAmount(ownerFee));

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const cents = (n) => toCents(n);
const dollars = (c) => c / 100;

/** Whole days from a to b ("YYYY-MM-DD"): positive when b is later; 0 if either is missing. */
export function daysBetween(a, b) {
  const x = parseISODate(a), y = parseISODate(b);
  if (!x || !y) return 0;
  return Math.round((Date.UTC(y.y, y.m - 1, y.d) - Date.UTC(x.y, x.m - 1, x.d)) / 86400000);
}
/** "2026-11-29" + 3 → "2026-12-02" */
export function plusDays(iso, n) {
  const p = parseISODate(iso);
  if (!p) return iso;
  return new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10);
}

export const isRental = (inv) => Boolean(inv && inv.rental && typeof inv.rental === "object");
export const isChargeLine = (it) => String(it?.productId || "").startsWith(CHARGE_PREFIX);
/** The rented items (not the pickup charges). */
export const rentItems = (inv) => (inv?.items || []).filter((it) => !isChargeLine(it));
export const chargeLines = (inv) => (inv?.items || []).filter(isChargeLine);

/**
 * Where a rental stands: null (not a rental) | "draft" (not signed at drop-off yet) | "out" | "overdue" | "returned".
 * `signed` is the drop-off signature (inv.signature on the phone, inv.signed on the boss's copy).
 */
export function rentalStatus(inv, today) {
  if (!isRental(inv)) return null;
  const r = inv.rental;
  if (r.returned) return "returned";
  if (!(inv.signature || inv.signed)) return "draft";
  return r.due && daysBetween(r.due, today) > 0 ? "overdue" : "out";
}

/** Days rented (out → due back), at least 1. */
export const rentalDays = (r) => Math.max(1, daysBetween(r?.out, r?.due));

/** Days late: how many days after the due-back date it came back (0 when on time). */
export const lateDaysFor = (due, returnDate) => Math.max(0, daysBetween(due, returnDate));

/** The rent: what the rented items add up to (whole cents → dollars). */
export const rentSubtotal = (inv) => dollars(rentItems(inv).reduce((t, it) => t + cents((parseAmount(it.qty) ?? 0) * (parseAmount(it.price) ?? 0)), 0));

/**
 * The automatic charges at pickup.
 *   check:   [{ productId, name, qty, back, damaged }]   (missing = qty − back)
 *   costs:   { productId: cost if lost }                  the product's replacement cost
 *   opts:    { lateFee: per day or null (null = one day's rent), damagePct: % of the replacement cost }
 * → { missing: [{ productId, name, qty, each, total, needsCost }], damaged: [...], late: { days, each, total }, totalCents }
 */
export function autoCharges(inv, check, returnDate, costs = {}, opts = {}) {
  const r = inv.rental || {};
  const setPct = parseAmount(opts.damagePct); // not set (null / "") → the default 50 %
  const pct = setPct === null ? DEFAULT_DAMAGE_PCT : Math.min(100, setPct);
  const missing = [], damaged = [];
  for (const c of check || []) {
    const qty = Math.max(0, Number(c.qty) || 0);
    const back = Math.min(qty, Math.max(0, Number(c.back) || 0));
    const lost = qty - back;
    const bad = Math.min(back, Math.max(0, Number(c.damaged) || 0));
    const cost = parseAmount(costs[c.productId]);
    if (lost > 0) missing.push({ productId: c.productId, name: c.name, qty: lost, each: cost ?? 0, total: dollars(cents(lost * (cost ?? 0))), needsCost: cost === null });
    if (bad > 0) {
      const each = cost === null ? 0 : dollars(Math.round(cents(cost) * pct / 100));
      damaged.push({ productId: c.productId, name: c.name, qty: bad, each, total: dollars(cents(bad * each)), needsCost: cost === null });
    }
  }
  const days = lateDaysFor(r.due, returnDate);
  const fee = parseAmount(opts.lateFee);
  const each = fee !== null ? fee : dollars(Math.round(cents(rentSubtotal(inv)) / rentalDays(r)));
  const late = { days, each: days ? each : 0, total: days ? dollars(cents(days * each)) : 0 };
  // Anything else staff charge for an item at the return check (cleaning, a broken part…).
  const extra = [];
  for (const c of check || []) {
    const e = parseAmount(c.extra);
    if (e !== null && e > 0) extra.push({ productId: c.productId, name: c.name, qty: 1, each: e, total: dollars(cents(e)), why: String(c.extraWhy || "").trim() });
  }
  const totalCents = [...missing, ...damaged, ...extra].reduce((t, x) => t + cents(x.total), 0) + cents(late.total);
  return { missing, damaged, extra, late, totalCents };
}

/** The charges as invoice lines (only the ones with an amount above zero or a count). */
export function chargeItems(ch) {
  const out = [];
  for (const m of ch.missing) out.push({ productId: `${CHARGE_PREFIX}missing:${m.productId}`, name: `Missing: ${m.name}`, qty: m.qty, unit: "each", price: m.each });
  for (const d of ch.damaged) out.push({ productId: `${CHARGE_PREFIX}damage:${d.productId}`, name: `Damaged: ${d.name}`, qty: d.qty, unit: "each", price: d.each });
  for (const e of ch.extra || []) out.push({ productId: `${CHARGE_PREFIX}extra:${e.productId}`, name: `Charge: ${e.name}${e.why ? ` (${e.why})` : ""}`, qty: 1, unit: "each", price: e.each });
  if (ch.late.days > 0) out.push({ productId: `${CHARGE_PREFIX}late`, name: `Late return: ${ch.late.days} day${ch.late.days === 1 ? "" : "s"}`, qty: ch.late.days, unit: "each", price: ch.late.each });
  return out;
}

/**
 * The money on a rental, from an invoice whose `total` is already worked out (withTotals).
 * → { rent, charges, total, deposit, balance, refund }   balance = total − deposit; refund = money to give back (> 0)
 */
export function rentalMoney(inv) {
  const totalC = cents(inv.total ?? 0);
  const depositC = cents(parseAmount(inv.rental?.deposit) ?? 0);
  const chargesC = chargeLines(inv).reduce((t, it) => t + cents(it.total ?? (parseAmount(it.qty) ?? 0) * (parseAmount(it.price) ?? 0)), 0);
  const balanceC = totalC - depositC;
  return { rent: dollars(cents(rentSubtotal(inv))), charges: dollars(chargesC), total: dollars(totalC), deposit: dollars(depositC),
    balance: dollars(Math.max(0, balanceC)), refund: dollars(Math.max(0, -balanceC)) };
}

/**
 * Only the rental fields that may leave the phone (the boss dashboard, team sync), with sane sizes. Never the pickup
 * signature picture. Returns null for anything that isn't a rental object.
 */
export function cleanRental(raw) {
  if (!raw || typeof raw !== "object") return null;
  const day = (v) => (DAY.test(String(v || "")) ? String(v) : null);
  const num = (v) => { const n = parseAmount(v); return n === null ? null : Math.min(n, 1e8); };
  const int = (v) => Math.max(0, Math.min(1e6, Math.floor(Number(v) || 0)));
  const txt = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  return {
    out: day(raw.out), due: day(raw.due), outTime: TIME.test(raw.outTime || "") ? raw.outTime : null, dueTime: TIME.test(raw.dueTime || "") ? raw.dueTime : null,
    phone: txt(raw.phone, 40), email: txt(raw.email, 120), lateFee: num(raw.lateFee), agreed: Boolean(raw.agreedAt || raw.agreed), idPhoto: Boolean(raw.idPhoto),
    items: (Array.isArray(raw.items) ? raw.items.slice(0, 300) : []).map((x) => ({ name: txt(x?.name, 80), lost: num(x?.lost), condition: txt(x?.condition, 20), note: txt(x?.note, 200), photo: Boolean(x?.photo) })),
    deposit: num(raw.deposit), returned: Boolean(raw.returned),
    returnDate: day(raw.returnDate), lateDays: int(raw.lateDays),
    pickupSigned: Boolean(raw.pickupSignature || raw.pickupSigned),
    check: (Array.isArray(raw.check) ? raw.check.slice(0, 300) : []).map((c) => ({
      name: txt(c?.name, 80), qty: int(c?.qty), back: int(c?.back), missing: int(c?.missing), damaged: int(c?.damaged), note: txt(c?.note, 200),
      condition: txt(c?.condition, 20), extra: num(c?.extra),
    })),
  };
}

/**
 * The rental board (boss dashboards): what's out now and what's due back, overdue first and in red.
 * → { out: [{ inv, status, due, daysLeft, overdueDays }], overdue: n, dueToday: n, dueSoon: n }
 */
export function rentalBoard(invoices, today) {
  const out = [];
  for (const inv of invoices || []) {
    const st = rentalStatus(inv, today);
    if (st !== "out" && st !== "overdue") continue;
    const left = inv.rental.due ? daysBetween(today, inv.rental.due) : null;
    out.push({ inv, status: st, due: inv.rental.due, daysLeft: left, overdueDays: left !== null && left < 0 ? -left : 0 });
  }
  out.sort((a, b) => String(a.due || "9999").localeCompare(String(b.due || "9999")) || (a.inv.number || 0) - (b.inv.number || 0));
  return { out, overdue: out.filter((x) => x.status === "overdue").length, dueToday: out.filter((x) => x.daysLeft === 0).length,
    dueSoon: out.filter((x) => x.daysLeft !== null && x.daysLeft >= 0 && x.daysLeft <= 7).length };
}

/** "Due back today" / "Due back tomorrow" / "Due back in 3 days" / "Overdue 2 days". */
export function dueBackText(row) {
  if (row.daysLeft === null) return "No due-back date";
  if (row.daysLeft < 0) return `Overdue ${row.overdueDays} day${row.overdueDays === 1 ? "" : "s"}`;
  if (row.daysLeft === 0) return "Due back today";
  if (row.daysLeft === 1) return "Due back tomorrow";
  return `Due back in ${row.daysLeft} days`;
}

/** The phone's business types from what the server said (and what this phone picked offline). */
export function typesFrom(license, picked = null) {
  const primary = BUSINESS_TYPES.includes(license?.businessType) ? license.businessType : BUSINESS_TYPES.includes(picked) ? picked : null;
  const both = Boolean(license?.bothTypes);
  return { primary, both, rentals: primary === "rentals" || (both && primary !== null), deliveries: primary === "deliveries" || (both && primary !== null) };
}

/**
 * What a receipt, PDF or QR page prints for a rental (null for a delivery invoice). `t` is the invoice with totals.
 * → { outText, dueText, deposit, depositText, returned, returnText, balanceLabel, balanceText, pickupSignature, pickupBy }
 */
export function rentalPrint(t) {
  if (!isRental(t)) return null;
  const r = t.rental, m = rentalMoney(t);
  return {
    outText: r.out ? prettyDate(r.out) : "", dueText: r.due ? prettyDate(r.due) : "",
    deposit: m.deposit, depositText: money(m.deposit), returned: Boolean(r.returned),
    returnText: r.returned ? `Returned ${r.returnDate ? prettyDate(r.returnDate) : ""}${r.lateDays ? ` (${r.lateDays} day${r.lateDays === 1 ? "" : "s"} late)` : ""}`.trim() : "",
    balanceLabel: m.refund > 0 ? "REFUND DUE" : "BALANCE DUE", balanceText: money(m.refund > 0 ? m.refund : m.balance),
    pickupSignature: r.pickupSignature || null, pickupBy: r.pickupName ? `Signed at pickup by ${r.pickupName}` : r.returned ? "Signed at pickup" : "",
    outWhen: [r.out ? prettyDate(r.out) : "", r.outTime || ""].filter(Boolean).join(" "), dueWhen: [r.due ? prettyDate(r.due) : "", r.dueTime || ""].filter(Boolean).join(" "),
    phone: r.phone || "", email: r.email || "", idPhoto: r.idPhoto || null,
    lateFeeText: parseAmount(r.lateFee) !== null ? `${money(parseAmount(r.lateFee))} per day` : "",
    terms: r.terms || "", agreedText: r.agreedAt ? `✓ I agree — ticked by the customer before signing` : "",
    items: (rentItems(t)).map((it) => { const a = (r.items || []).find((x) => x.productId === it.productId) || {};
      return { name: it.name, qtyText: String(it.qty ?? ""), priceText: it.price === null || it.price === undefined ? "" : money(it.price), lostText: parseAmount(a.lost) !== null ? money(parseAmount(a.lost)) : "—",
        condition: [a.condition, a.note].filter(Boolean).join(": ") || "—", photo: a.photo || null }; }),
    check: (r.check || []).map((c) => ({ name: c.name, text: `${c.back} of ${c.qty} back${c.missing ? `, ${c.missing} missing` : ""}${c.damaged ? `, ${c.damaged} damaged` : ""}`, condition: [c.condition, c.note].filter(Boolean).join(": ") })),
  };
}

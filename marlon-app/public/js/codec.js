/**
 * Invoice ⇄ QR payload.
 *
 * Link QR (payload v2): `${origin}/v#` + payload. Everything travels after "#", which browsers never send to a
 * server, so the customer's phone shows the invoice from the link alone. Grammar:
 *   payload = "2" ~ seller ~ sellerPhone ~ number ~ YYYYMMDD ~ store ~ address ~ items ~ total ~ flags
 *   items   = item *( "*" item ),  item = text "," qty [unit] "," price
 *   unit    = "d" (dozen) | "b" (bag) | "p" (pounds); none = each
 *   flags   = "" | "s" (signed by the customer)
 *   [ ~ credit ]  only when a credit note's credit comes off the invoice (Marlon Pro): amount "," numbers ("3.4")
 *                 Invoices without a credit keep exactly the 10 fields above.
 *   [ ~ rental ]  Rentals only, always last: "R" out "." due "." deposit "." returned   (dates YYYYMMDD; returned = the
 *                 return date, or empty while the items are still out). Invoices for deliveries never have it.
 * Every business has its own products, so they travel by name. (Version 1 links, without the phone, still read.)
 * Text QR: invoiceToText() — a plain-text invoice for phones with no internet.
 */
import { business, creditLabel, creditNo, invoiceNo, lineTotal, money, normalizeUnit, parseISODate, prettyDate, qtyWithUnit, sumTotals, withTotals } from "./util.js";

export const PAYLOAD_VERSION = "2";

const MAX_PAYLOAD = 20000;
const MAX_TEXT = 300;
const MAX_ITEMS = 300;

/** encodeURIComponent, then "+" for spaces, and ~ * ! ' ( ) escaped so they can't clash with the separators. */
const enc = (s) => encodeURIComponent(String(s ?? ""))
  .replace(/%20/g, "+")
  .replace(/[~*!'()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/** Undoes enc(); throws on a bad escape or an over-long field. */
function dec(s) {
  const v = decodeURIComponent(s.replace(/\+/g, " "));
  if (v.length > MAX_TEXT) throw new Error("field too long");
  return v;
}

/** Shortest decimal form: 12 → "12", 1.5 → "1.5"; missing → "". */
function num(n) {
  if (n === null || n === undefined || n === "") return "";
  const x = Number(n);
  if (!Number.isFinite(x) || x < 0) return "";
  return String(Number(x.toFixed(4)));
}

/** A strictly formatted non-negative decimal, or undefined if malformed. */
const strictNum = (s) => (/^\d{1,12}(\.\d{1,4})?$/.test(s) ? Number(s) : undefined);
const UNIT_CODE = { dozen: "d", bag: "b", lb: "p" };
const CODE_UNIT = { d: "dozen", b: "bag", p: "lb" };

/** The payload part of the link (after "#"). */
export function encodePayload(inv) {
  const t = withTotals(inv);
  const items = t.items.map((it) => {
    const unit = it.qty === null ? "" : UNIT_CODE[normalizeUnit(it.unit)] || "";
    return `${enc(it.name)},${num(it.qty)}${unit},${num(it.price)}`;
  }).join("*");
  return [
    PAYLOAD_VERSION,
    enc(t.seller || business.name),
    enc(t.sellerPhone ?? business.phone),
    String(Math.max(0, Math.floor(Number(t.number) || 0))),
    String(t.date || "").replace(/-/g, ""),
    enc(t.store),
    enc(t.address),
    items,
    num(t.total) || "0",
    t.signature ? "s" : "",
    ...(t.credit ? [`${num(t.credit.amount)},${t.credit.notes.map((n) => Math.max(0, Math.floor(Number(n.number) || 0))).join(".")}`] : []),
    ...(t.rental ? [`R${[t.rental.out, t.rental.due].map((d) => String(d || "").replace(/-/g, "")).join(".")}.${num(t.rental.deposit)}.${t.rental.returned ? String(t.rental.returnDate || t.rental.due || "").replace(/-/g, "") : ""}`] : []),
  ].join("~");
}

/** Full link for the customer's QR code. */
export function invoiceToUrl(inv, origin = location.origin) {
  return `${origin}/v#${encodePayload(inv)}`;
}

/**
 * Reads "#1~…" (or "1~…") back into a view model, or null if it isn't a valid invoice. Never throws.
 * → { v, seller, number, date, store, address, items: [{ name, qty, price, total }], total, computedTotal, signed }
 */
export function parseInvoiceHash(hash) {
  try {
    let s = String(hash ?? "");
    if (s.startsWith("#")) s = s.slice(1);
    if (!s || s.length > MAX_PAYLOAD) return null;
    let f = s.split("~");
    if (f[0] === "1" && f.length === 9) f = ["2", f[1], "", ...f.slice(2)]; // older links: no phone
    let rental = null;
    if (f.length >= 11 && f[f.length - 1].startsWith("R")) { // Rentals: out, due back, deposit, returned
      const rm = /^R(\d{8})?\.(\d{8})?\.(\d{1,12}(?:\.\d{1,4})?)?\.(\d{8})?$/.exec(f[f.length - 1]);
      if (!rm) return null;
      const day = (x) => (x ? `${x.slice(0, 4)}-${x.slice(4, 6)}-${x.slice(6, 8)}` : null);
      rental = { out: day(rm[1]), due: day(rm[2]), deposit: rm[3] ? Number(rm[3]) : null, returned: Boolean(rm[4]), returnDate: day(rm[4]) };
      f = f.slice(0, -1);
    }
    if ((f.length !== 10 && f.length !== 11) || f[0] !== PAYLOAD_VERSION) return null;
    let credit = null;
    if (f.length === 11) {
      const cm = /^(\d{1,12}(?:\.\d{1,4})?),(\d{1,7}(?:\.\d{1,7}){0,49})$/.exec(f[10]);
      if (!cm) return null;
      credit = { amount: Number(cm[1]), notes: cm[2].split(".").map((n) => ({ number: Number(n) })) };
      f = f.slice(0, 10);
    }
    const sellerPhone = dec(f[2]);
    f = [f[0], f[1], ...f.slice(3)];

    const seller = dec(f[1]);
    if (!/^\d{1,9}$/.test(f[2])) return null;
    const number = Number(f[2]);
    const d = /^(\d{4})(\d{2})(\d{2})$/.exec(f[3]);
    if (!d) return null;
    const date = `${d[1]}-${d[2]}-${d[3]}`;
    if (!parseISODate(date)) return null;
    const store = dec(f[4]);
    const address = dec(f[5]);

    const items = [];
    if (f[6]) {
      const parts = f[6].split("*");
      if (parts.length > MAX_ITEMS) return null;
      for (const part of parts) {
        const q = part.split(",");
        if (q.length !== 3) return null;
        if (q[0].startsWith("@")) return null; // built-in product codes belong to another app
        const name = dec(q[0]);
        const qm = /^(\d{1,12}(?:\.\d{1,4})?)([dbp]?)$/.exec(q[1]);
        if (q[1] !== "" && !qm) return null;
        const qty = qm ? Number(qm[1]) : null;
        const unit = qm ? CODE_UNIT[qm[2]] || "each" : "each";
        const price = q[2] === "" ? null : strictNum(q[2]);
        if (price === undefined) return null;
        items.push({ name, qty, unit, price, total: lineTotal(qty, price) });
      }
    }
    const total = strictNum(f[7]);
    if (total === undefined) return null;
    if (f[8] !== "" && f[8] !== "s") return null;
    const computed = sumTotals(items);
    return { v: 2, seller, sellerPhone, number, date, store, address, items, total, signed: f[8] === "s", ...(rental ? { rental } : {}),
      ...(credit ? { credit, subtotal: computed, computedTotal: Math.max(0, Math.round((computed - credit.amount) * 100) / 100) } : { computedTotal: computed }) };
  } catch {
    return null;
  }
}

/** Plain-text invoice for the text-only QR (readable by any camera, no internet needed anywhere). */
export function invoiceToText(inv) {
  const t = withTotals(inv);
  const rule = "--------------------";
  const seller = t.seller || business.name, phone = t.sellerPhone ?? business.phone;
  const lines = [`INVOICE No. ${invoiceNo(t.number)}`, ...(seller ? [seller] : []), ...(phone ? [`Tel: ${phone}`] : []), `Date: ${prettyDate(t.date)}`];
  if (t.store) lines.push(`${t.rental ? "Customer" : "Store"}: ${t.store}`);
  if (t.rental) lines.push(`Out: ${prettyDate(t.rental.out)} - Due back: ${prettyDate(t.rental.due)}`);
  const address = String(t.address || "").split("\n").map((s) => s.trim()).filter(Boolean).join(", ");
  if (address) lines.push(`Address: ${address}`);
  lines.push(rule);
  for (const it of t.items) {
    lines.push(it.name, `  ${qtyWithUnit(it.qty, it.unit)} x ${it.price === null ? "(no price)" : money(it.price)} = ${money(it.total)}`);
  }
  if (!t.items.length) lines.push("(no items)");
  lines.push(rule);
  if (t.credit) lines.push(`Subtotal: ${money(t.subtotal)}`, `${creditLabel(t.credit)}: -${money(t.credit.amount)}`);
  lines.push(`TOTAL: ${money(t.total)}`);
  if (t.rental) {
    const dep = Number(t.rental.deposit) || 0, bal = Math.round((t.total - dep) * 100) / 100;
    if (t.rental.returned) { if (dep) lines.push(`Deposit paid: -${money(dep)}`); lines.push(bal < 0 ? `REFUND DUE: ${money(-bal)}` : `BALANCE DUE: ${money(bal)}`); }
    else if (dep) lines.push(`Deposit held: ${money(dep)} (taken off at pickup)`);
  }
  lines.push(`${t.items.length} item${t.items.length === 1 ? "" : "s"} - Signed by customer: ${t.signature ? "Yes" : "No"}`);
  return lines.join("\n");
}

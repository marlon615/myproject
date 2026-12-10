/**
 * Checkout connections: turns what each checkout sends into one shape, a "sale":
 *   { ext, type: "sale"|"refund", ref, at, location?, lines: [{ sku, barcode, name, key, qty, priceCents }] }
 * `ext` is the checkout's own id for it: the same id sent again (a retry, or an edited order) replaces the earlier
 * version instead of being counted twice. A sale with no lines (cancelled, voided) puts its stock back.
 * Pure functions (no network); Square and Clover need the order fetched first (see index.js), then use these.
 */
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const cents = (v) => (v === undefined || v === null || v === "" ? null : Math.round(num(v) * 100));
const s = (v, n = 120) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const line = ({ sku, barcode, name, key, qty, priceCents }) => ({ sku: s(sku, 64), barcode: s(barcode, 64), name: s(name), key: s(key, 80), qty: num(qty), priceCents: priceCents ?? null });
const keep = (lines) => lines.map(line).filter((l) => l.qty > 0 && (l.sku || l.barcode || l.name || l.key));
const iso = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString(); };

/** Our own API (any checkout): { id, type?, location?, at?, lines: [{ sku?, barcode?, name?, quantity, price? }] } */
export function fromApi(b) {
  const id = s(b?.id, 80);
  if (!id || !Array.isArray(b.lines)) return { error: "Send an id and a lines list: { id, lines: [{ sku or barcode or name, quantity }] }." };
  const lines = keep(b.lines.slice(0, 1000).map((l) => ({ sku: l.sku, barcode: l.barcode, name: l.name, qty: l.quantity ?? l.qty, priceCents: l.price !== undefined ? cents(l.price) : null })));
  if (!lines.length && !b.void) return { error: "No lines with a quantity above 0 (send \"void\": true to cancel a sale)." };
  return { ext: id, type: b.type === "refund" ? "refund" : "sale", ref: `Sale ${id}`, at: iso(b.at), location: s(b.location, 80), lines: b.void ? [] : lines };
}

/** Shopify (orders/create, orders/updated, orders/cancelled, refunds/create). Topic from the X-Shopify-Topic header. */
export function fromShopify(topic, b) {
  if (topic === "refunds/create") {
    return { ext: `refund:${b.id}`, type: "refund", ref: `Shopify refund (order ${b.order_id})`, at: iso(b.created_at),
      lines: keep((b.refund_line_items || []).map((r) => ({ sku: r.line_item?.sku, name: r.line_item?.title, key: r.line_item?.variant_id ? `shopify:${r.line_item.variant_id}` : "", qty: r.quantity }))) };
  }
  if (!/^orders\//.test(topic || "") || !b?.id) return null;
  const cancelled = topic === "orders/cancelled" || Boolean(b.cancelled_at);
  return { ext: `order:${b.id}`, type: "sale", ref: `Shopify order ${b.name || b.order_number || b.id}`, at: iso(b.created_at),
    lines: cancelled ? [] : keep((b.line_items || []).map((l) => ({ sku: l.sku, name: [l.title, l.variant_title].filter(Boolean).join(" "), key: l.variant_id ? `shopify:${l.variant_id}` : "", qty: l.quantity, priceCents: cents(l.price) }))) };
}

/** Square: a COMPLETED order (fetched with GET /v2/orders/{id}). Quantities are strings in Square. */
export function fromSquareOrder(o) {
  if (!o?.id) return null;
  const done = o.state === "COMPLETED";
  return { ext: `order:${o.id}`, type: "sale", ref: `Square order ${o.id.slice(-6)}`, at: iso(o.closed_at || o.created_at), location: s(o.location_id, 80), skip: !done && o.state !== "CANCELED",
    lines: o.state === "CANCELED" ? [] : keep((o.line_items || []).map((l) => ({ name: [l.name, l.variation_name && l.variation_name !== "Regular" ? l.variation_name : ""].filter(Boolean).join(" "),
      key: l.catalog_object_id ? `square:${l.catalog_object_id}` : "", qty: l.quantity, priceCents: l.base_price_money?.amount != null ? num(l.base_price_money.amount) : null }))) };
}

/** Loyverse receipts webhook: { receipts: [{ receipt_number, receipt_type: "SALE"|"REFUND", cancelled_at, line_items }] } */
export function fromLoyverse(b) {
  return (Array.isArray(b?.receipts) ? b.receipts : []).filter((r) => r?.receipt_number).map((r) => ({
    ext: `receipt:${r.receipt_number}`, type: r.receipt_type === "REFUND" ? "refund" : "sale", ref: `Loyverse receipt ${r.receipt_number}`, at: iso(r.receipt_date || r.created_at),
    location: s(r.store_id, 80),
    lines: r.cancelled_at ? [] : keep((r.line_items || []).map((l) => ({ sku: l.sku, name: [l.item_name, l.variant_name].filter(Boolean).join(" "), key: l.variant_id ? `loyverse:${l.variant_id}` : "", qty: l.quantity, priceCents: cents(l.price) }))),
  }));
}

/** Clover: an order fetched with ?expand=lineItems. Each line item is one unit unless it's sold by weight (unitQty in thousandths). */
export function fromCloverOrder(o) {
  if (!o?.id) return null;
  const items = o.lineItems?.elements || [];
  return { ext: `order:${o.id}`, type: "sale", ref: `Clover order ${o.id}`, at: iso(o.createdTime ? new Date(o.createdTime).toISOString() : ""), skip: o.state === "open" && !items.length,
    lines: o.state === "deleted" ? [] : keep(items.filter((l) => !l.refunded).map((l) => ({ name: l.name, sku: l.item?.sku || "", key: l.item?.id ? `clover:${l.item.id}` : "",
      qty: l.unitQty ? num(l.unitQty) / 1000 : 1, priceCents: l.price != null ? num(l.price) : null }))) };
}

/** Lightspeed Retail X-Series sale.update: { id, status, invoice_number, register_sale_products: [{ product_id, quantity, price }] } */
export function fromLightspeed(b) {
  if (!b?.id) return null;
  const voided = /VOIDED|DELETED/i.test(b.status || "");
  return { ext: `sale:${b.id}`, type: "sale", ref: `Lightspeed sale ${b.invoice_number || b.id}`, at: iso(b.sale_date || b.created_at), skip: /SAVED|OPEN/i.test(b.status || ""),
    lines: voided ? [] : keep((b.register_sale_products || []).map((l) => ({ sku: l.sku || l.product?.sku, name: l.name || l.product?.name || "", key: l.product_id ? `lightspeed:${l.product_id}` : "",
      qty: l.quantity, priceCents: cents(l.price) }))) };
}

/** Marlon (our invoice app): one invoice, sent again whenever it changes. Rentals aren't sales. */
export function fromMarlon(b) {
  const id = s(b?.id, 80);
  if (!id) return null;
  return { ext: `invoice:${id}`, type: "sale", ref: `Marlon invoice No. ${s(b.number, 20) || "?"}`, at: iso(b.at), location: "", by: s(b.by, 60),
    lines: b.deleted ? [] : keep((b.lines || []).slice(0, 500).map((l) => ({ name: l.name, key: l.productId ? `marlon:${l.productId}` : "", qty: l.qty, priceCents: l.price != null ? cents(l.price) : null }))) };
}

/** A sales file (CSV or Excel, read on the phone): rows already mapped to { sku, barcode, name, qty, price }. One file = one sale. */
export function fromFile(id, name, rows) {
  return { ext: `file:${s(id, 80)}`, type: "sale", ref: `Sales file ${s(name, 60)}`, at: new Date().toISOString(),
    lines: keep((rows || []).slice(0, 20000).map((r) => ({ sku: r.sku, barcode: r.barcode, name: r.name, qty: r.qty, priceCents: r.price != null && r.price !== "" ? cents(r.price) : null }))) };
}

export const PROVIDERS = { api: "Our API", shopify: "Shopify POS", square: "Square", lightspeed: "Lightspeed", loyverse: "Loyverse", clover: "Clover", marlon: "Marlon", file: "Sales file" };

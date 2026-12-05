/**
 * Marlon Inventory connection (optional). When the owner pastes the connection code from Marlon Inventory
 * (Settings → Inventory connection), every sale made in Marlon from then on takes its items off stock there.
 * A sale = an invoice that was signed (here or through a link) or has a payment recorded, with or without a receipt.
 * Rentals aren't sales. Each invoice is sent again whenever it changes (Inventory only applies the difference, so
 * nothing counts twice); a deleted invoice puts its stock back. Offline: it waits and sends when there's internet.
 *
 * Linked Marlon Inventory (the store and this company share one product list, switched on in the Inventory console):
 * no code is needed. Every invoice (not rentals) takes stock off: once it's signed or paid, or once the seller has moved
 * on to another invoice (the one still being typed waits). Sent through Marlon's server (/api/link/sale), every 15
 * seconds while open; an edited invoice sends only the difference, a deleted one puts its stock back.
 */
import { invoices, settings } from "./db.js";

const CODE = /^https:\/\/marlon-inventory\.marlon615\.workers\.dev\/hook\/marlon\/[0-9a-f]{32}$/;
let timer = null, running = null;

export const inventoryCode = () => settings.get("inventoryLink", null);
export function checkCode(text) {
  const t = String(text || "").trim();
  return CODE.test(t) ? t : null;
}
/** Saves (or removes, with "") the connection code. Only sales from this moment on are sent. */
export async function setInventoryCode(text) {
  if (!String(text || "").trim()) { await settings.set("inventoryLink", null); await settings.set("inventorySent", {}); return null; }
  const url = checkCode(text);
  if (!url) throw new Error("That isn't a Marlon Inventory connection code. Copy it from Marlon Inventory: More → Checkout connection → Marlon.");
  const old = await settings.get("inventoryLink", null);
  await settings.set("inventoryLink", { url, since: old?.url === url ? old.since : new Date().toISOString() });
  if (old?.url !== url) await settings.set("inventorySent", {});
  sendSales();
  return url;
}

const isSale = (inv) => !inv.rental && (Boolean(inv.signature) || Boolean(inv.payment) || inv.remote?.state === "signed");
/** Linked: every invoice counts, except the one still being typed (until it's signed or paid). */
const isLinkedSale = (inv, currentId) => !inv.rental && (inv.items || []).length > 0 && (inv.id !== currentId || isSale(inv));
const body = (inv) => ({ id: inv.id, number: String(inv.number ?? ""), at: inv.date ? `${inv.date}T12:00:00` : inv.createdAt,
  lines: (inv.items || []).filter((it) => Number(it.qty) > 0 && String(it.name || "").trim()).map((it) => ({ name: it.name, qty: Number(it.qty), productId: it.productId || undefined, price: it.price ?? undefined })) });
/** How many of each product an invoice took off stock (so its own lines don't count against it in the stock warning). */
const perProduct = (b) => { const o = {}; for (const l of b.lines || []) if (l.productId) o[l.productId] = (o[l.productId] || 0) + l.qty; return o; };
/** What this invoice has already taken off stock, per product id. */
export const sentQtyFor = async (invoiceId) => ((await settings.get("inventorySentQty", {})) || {})[invoiceId] || {};
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

/** Sends every new or changed sale (and deleted ones) since the code was saved. Resolves with how many were sent. */
export function sendSales() {
  if (running) return running;
  running = (async () => {
    const lic = await settings.get("license", null);
    const linked = Boolean(lic?.linked && lic.state !== "off");
    const code = await settings.get("inventoryLink", null);
    if ((!linked && !code?.url) || navigator.onLine === false) return 0;
    // Linked: from the moment of linking (or the older code's start: Inventory never counts the same invoice twice).
    const since = linked ? [lic.linkedAt || "", code?.url ? code.since : ""].filter(Boolean).sort()[0] || "" : code.since;
    const currentId = linked ? await settings.get("currentId", null) : null;
    const tag = linked ? `linked|${lic.linkedStore}|${lic.linkedAt}` : code.url; // a new store or link: everything is sent afresh (never counted twice)
    if ((await settings.get("inventorySentTag", null)) !== tag) { await settings.set("inventorySent", {}); await settings.set("inventorySentQty", {}); await settings.set("inventorySentTag", tag); }
    const sent = { ...(await settings.get("inventorySent", {})) }, qty = { ...(await settings.get("inventorySentQty", {})) }, seen = new Set();
    const todo = [];
    for (const inv of await invoices.all()) {
      if ((inv.createdAt || "") < since) continue;
      if (!(linked ? isLinkedSale(inv, currentId) : isSale(inv))) { if (sent[inv.id]) todo.push({ id: inv.id, data: { id: inv.id, number: String(inv.number ?? ""), deleted: true }, h: null }); continue; }
      seen.add(inv.id);
      const b = body(inv), h = hash(JSON.stringify(b));
      if (sent[inv.id] !== h) todo.push({ id: inv.id, data: b, h });
    }
    for (const id of Object.keys(sent)) if (!seen.has(id) && !todo.some((t) => t.id === id)) todo.push({ id, data: { id, deleted: true }, h: null });
    let n = 0;
    const done = async (t) => {
      if (t.h) { sent[t.id] = t.h; qty[t.id] = perProduct(t.data); } else { delete sent[t.id]; delete qty[t.id]; }
      n++;
    };
    if (linked) {
      for (let i = 0; i < todo.length; i += 20) {
        const part = todo.slice(i, i + 20);
        try {
          const r = await fetch("/api/link/sale", { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
            body: JSON.stringify({ key: lic.key, device: lic.device, invoices: part.map((t) => t.data) }) });
          if (!r.ok) break; // switched off, unlinked or not reachable: kept, tried again later
        } catch { break; }
        for (const t of part) await done(t);
        await settings.set("inventorySent", sent); await settings.set("inventorySentQty", qty);
      }
    } else for (const t of todo) {
      try {
        const r = await fetch(code.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(t.data) });
        if (r.status === 404 || r.status === 403) { await settings.set("inventoryError", "Marlon Inventory refused the connection code. Copy a new one from Marlon Inventory."); break; }
        if (!r.ok) break;
      } catch { break; } // no internet: try again later
      await done(t);
      await settings.set("inventorySent", sent); await settings.set("inventorySentQty", qty);
    }
    if (n) { await settings.set("inventoryError", null); document.dispatchEvent(new Event("inventory:sent")); }
    return n;
  })().finally(() => { running = null; });
  return running;
}
/** Starts sending: now, every 15 seconds while linked and on screen (every minute with a code), and when the internet comes back. */
export function startInventoryLink() {
  if (timer) return;
  const kick = () => { sendSales().catch(() => {}); };
  let ticks = 0;
  timer = setInterval(async () => {
    ticks++;
    const lic = await settings.get("license", null).catch(() => null);
    if ((lic?.linked && document.visibilityState === "visible") || ticks % 4 === 0) kick();
  }, 15000);
  document.addEventListener("license:pro", kick);
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") kick(); });
  kick();
}

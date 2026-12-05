/**
 * Marlon Inventory connection (optional). When the owner pastes the connection code from Marlon Inventory
 * (Settings → Inventory connection), every sale made in Marlon from then on takes its items off stock there.
 * A sale = an invoice that was signed (here or through a link) or has a payment recorded, with or without a receipt.
 * Rentals aren't sales. Each invoice is sent again whenever it changes (Inventory only applies the difference, so
 * nothing counts twice); a deleted invoice puts its stock back. Offline: it waits and sends when there's internet.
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
const body = (inv) => ({ id: inv.id, number: String(inv.number ?? ""), at: inv.date ? `${inv.date}T12:00:00` : inv.createdAt,
  lines: (inv.items || []).filter((it) => Number(it.qty) > 0 && String(it.name || "").trim()).map((it) => ({ name: it.name, qty: Number(it.qty), productId: it.productId || undefined, price: it.price ?? undefined })) });
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

/** Sends every new or changed sale (and deleted ones) since the code was saved. Resolves with how many were sent. */
export function sendSales() {
  if (running) return running;
  running = (async () => {
    const link = await settings.get("inventoryLink", null);
    if (!link?.url || navigator.onLine === false) return 0;
    const sent = { ...(await settings.get("inventorySent", {})) }, seen = new Set();
    const todo = [];
    for (const inv of await invoices.all()) {
      if ((inv.createdAt || "") < link.since) continue;
      if (!isSale(inv)) { if (sent[inv.id]) todo.push({ id: inv.id, data: { id: inv.id, number: String(inv.number ?? ""), deleted: true }, h: null }); continue; }
      seen.add(inv.id);
      const b = body(inv), h = hash(JSON.stringify(b));
      if (sent[inv.id] !== h) todo.push({ id: inv.id, data: b, h });
    }
    for (const id of Object.keys(sent)) if (!seen.has(id) && !todo.some((t) => t.id === id)) todo.push({ id, data: { id, deleted: true }, h: null });
    let n = 0;
    for (const t of todo) {
      try {
        const r = await fetch(link.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(t.data) });
        if (r.status === 404 || r.status === 403) { await settings.set("inventoryError", "Marlon Inventory refused the connection code. Copy a new one from Marlon Inventory."); break; }
        if (!r.ok) break;
      } catch { break; } // no internet: try again later
      if (t.h) sent[t.id] = t.h; else delete sent[t.id];
      n++;
      await settings.set("inventorySent", sent);
    }
    if (n) await settings.set("inventoryError", null);
    return n;
  })().finally(() => { running = null; });
  return running;
}
/** Starts sending: now, every minute, and when the internet comes back. */
export function startInventoryLink() {
  if (timer) return;
  const kick = () => { sendSales().catch(() => {}); };
  timer = setInterval(kick, 60000);
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") kick(); });
  kick();
}

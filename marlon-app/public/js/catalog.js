/**
 * Marlon Pro · My Products on the phone: keeps this phone's product list in step with the company's saved products.
 *
 *   - Every Pro phone asks the server for the company's list (when it opens, when the signal comes back, every 5 minutes,
 *     and right after a change). The last list is kept on the phone (with photo thumbnails), so it works offline.
 *   - While the company has saved products, the phone uses exactly those for invoices, returns and orders: the phone's own
 *     products are hidden (not deleted) and come back if the company list is ever emptied. A product's name on the phone
 *     includes its size ("Mango Juice 1 L"), so two sizes are told apart on invoices.
 *   - A solo business's own list becomes its My Products once, the first time (so nothing is lost); a team rep's list
 *     stays until the boss saves the first company product.
 *
 *   - Linked Marlon Inventory (any company, Pro or not): the list IS the store's product list in Marlon Inventory, with
 *     barcodes and stock. The phone asks every 15 seconds while Marlon is open (a tiny "unchanged" answer when nothing
 *     changed), so a price or product changed in either app shows on the phone within about 15 seconds. A solo phone's
 *     own products merge into the store's list once (same name = the same product, never a duplicate).
 *
 *   - Marlon Rentals (a rental company's staff phones): the list IS the owner's Booking items (name, photo, price per day,
 *     how many they own), the same list the booking page shows. Staff only pick from it (nothing typed); asked every 15
 *     seconds while open, so a change in the owner dashboard reaches the phone within about 15 seconds.
 *
 *   startCatalogSync({ onChanged })   syncCatalog() → catalog | null   catalogApi(sub, body)   cachedCatalog()
 */
import { products, settings } from "./db.js";

const CACHE = "catalog";       // { version, canEdit, team, products } — the last list from the server
const SEEDED = "catalogSeeded"; // this solo phone has already offered its own list
const LINK_SEEDED = "catalogLinkSeeded"; // …and to which linked store (its own products merged in once per link)
let lastFull = 0;
let onChanged = () => {};
let running = null;

const license = () => settings.get("license", null);
export const cachedCatalog = () => settings.get(CACHE, null);

/** POST /api/pro/products…, signed with this phone's personal link. */
export async function catalogApi(sub, body = {}) {
  const lic = await license();
  const res = await fetch(`/api/pro/products${sub}`, { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ key: lic?.key, device: lic?.device, ...body }) });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

export function syncCatalog() {
  if (running) return running;
  running = (async () => {
    const lic = await license();
    const cached = await cachedCatalog();
    if (!lic || lic.state === "off" || navigator.onLine === false) return cached;
    const rent = Boolean(lic.team && lic.businessType === "rentals"); // a rental company: the owner's Booking items are the list
    if (!(lic.pro || lic.linked || rent || lic.orders)) { // (Marlon Orders: the shop links show the company's saved products)
      if (!cached?.linked) return cached;
      await settings.set(CACHE, null); // unlinked from Marlon Inventory (and no Pro): the phone's own list comes back
      if (await products.applyCompany([])) onChanged(null);
      return null;
    }
    const since = ((lic.linked && cached?.linked) || (rent && cached?.rental)) && Array.isArray(cached.products) ? cached.version : undefined;
    let r = await catalogApi("", since ? { since } : {}).catch(() => null);
    if (r?.ok && r.data.unchanged && cached) return cached;
    if (r?.ok && !r.data.pro && !r.data.linked && cached?.linked) { // the store link was switched off: the phone's own list comes back
      await settings.set(CACHE, null);
      if (await products.applyCompany([])) onChanged(null);
      return null;
    }
    if (r?.ok && !r.data.pro && !r.data.linked && !r.data.rental && cached?.rental) { // no longer a rental list: the phone's own list comes back
      await settings.set(CACHE, null);
      if (await products.applyCompany([])) onChanged(null);
      return null;
    }
    if (!r?.ok || !(r.data.pro || r.data.linked || r.data.rental)) return cachedCatalog();
    lastFull = Date.now();
    // Linked: this solo phone's own products merge into the store's list, once per link (no duplicates).
    const linkTag = r.data.linked ? `${lic.linkedStore}|${lic.linkedAt}` : null;
    if (linkTag && r.data.canEdit && !r.data.team && (await settings.get(LINK_SEEDED, null)) !== linkTag) {
      const own = (await products.all()).filter((p) => !p.company).map((p) => ({ name: p.name, price: p.price ?? null, unit: p.unit || "each", barcode: p.barcode || "" }));
      const s = own.length ? await catalogApi("/seed", { products: own }).catch(() => null) : { ok: true };
      if (s?.ok) { await settings.set(LINK_SEEDED, linkTag); await settings.set(SEEDED, true); if (own.length) r = await catalogApi("").catch(() => r); }
    }
    // A solo business: its own products become My Products the first time (nothing is lost).
    if (!r.data.linked && r.data.canEdit && !r.data.team && !r.data.products.length && !(await settings.get(SEEDED, false))) {
      const own = (await products.all()).filter((p) => !p.company).map((p) => ({ name: p.name, price: p.price ?? null, unit: p.unit || "each" }));
      if (own.length) {
        const s = await catalogApi("/seed", { products: own }).catch(() => null);
        if (s?.ok) { await settings.set(SEEDED, true); r = await catalogApi("").catch(() => r); }
      } else await settings.set(SEEDED, true);
    }
    const cat = { version: r.data.version, canEdit: r.data.canEdit, team: r.data.team, linked: Boolean(r.data.linked), rental: Boolean(r.data.rental), store: r.data.store || "", location: r.data.location || "",
      products: r.data.products, at: new Date().toISOString() };
    const before = cached;
    await settings.set(CACHE, cat);
    const changedList = await products.applyCompany(cat.products, { only: cat.rental });
    if (changedList || before?.version !== cat.version) onChanged(cat);
    return cat;
  })().finally(() => { running = null; });
  return running;
}

export function startCatalogSync(o = {}) {
  onChanged = o.onChanged || onChanged;
  const kick = () => { syncCatalog().catch(() => {}); };
  kick();
  // Every 15 seconds while Marlon is on screen and linked to Marlon Inventory; every 5 minutes otherwise (Pro).
  setInterval(async () => {
    if (document.visibilityState !== "visible") return;
    const lic = await license().catch(() => null);
    if (lic?.linked || (lic?.team && lic.businessType === "rentals") || Date.now() - lastFull > 5 * 60 * 1000) kick();
  }, 15000);
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") kick(); });
  document.addEventListener("license:pro", kick);
  document.addEventListener("license:orders", kick);
  window.__catalogSync = () => syncCatalog(); // (used by the tests)
}

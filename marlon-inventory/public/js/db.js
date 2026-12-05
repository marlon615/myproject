/**
 * Marlon Inventory on this phone (IndexedDB). The store's data as last received from the server, plus "ops": changes
 * made on this phone that haven't reached the server yet (they're kept until the server confirms them, so nothing is
 * lost offline). Stock shown = the server's stock + what pending ops add or take away.
 *
 *   items, locations, suppliers, pos, transfers, unmatched   records from the server (or made here, pending)
 *   stock   { k: item|loc, item, loc, qty }
 *   ops     { id, type, data, at, fx: [{ item, loc, delta }] }   (fx: the stock effect, for the display only)
 *   meta    { key, value }
 * Each owner link has its own database.
 */
let NAME = null, dbp = null;
const STORES = { items: "id", locations: "id", suppliers: "id", pos: "id", transfers: "id", unmatched: "k", stock: "k", ops: "id", meta: "key" };
export function useDb(key) { NAME = `marlon-inv2-${String(key).slice(0, 16)}`; dbp = null; }
function open() {
  return (dbp ||= new Promise((resolve, reject) => {
    if (!("indexedDB" in self)) return reject(new Error("This browser can't save data. Open the link in Safari or Chrome."));
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => { for (const [s, k] of Object.entries(STORES)) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: k }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbp = null; reject(req.error); };
  }));
}
const done = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
export async function tx(names, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(names, mode), s = Object.fromEntries([].concat(names).map((n) => [n, t.objectStore(n)]));
    let out;
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Couldn't save on this phone."));
    Promise.resolve(fn(s, done)).then((r) => { out = r; }, (e) => { try { t.abort(); } catch {} reject(e); });
  });
}
export const getAll = (store) => tx(store, "readonly", (s) => done(s[store].getAll()));
export const newId = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
export const meta = {
  async get(key, fallback = null) { const r = await tx("meta", "readonly", (s) => done(s.meta.get(key))); return r ? r.value : fallback; },
  async set(key, value) { await tx("meta", "readwrite", (s) => done(s.meta.put({ key, value }))); return value; },
};

/** A change made on this phone: saved with its optimistic copy (`local`: records to show at once) in one go. */
export async function queue(type, data, { fx = [], local = {} } = {}) {
  const op = { id: newId("op"), type, data, at: new Date().toISOString(), fx };
  await tx(["ops", ...Object.keys(local)], "readwrite", async (s) => {
    await done(s.ops.add(op));
    for (const [store, recs] of Object.entries(local)) for (const r of [].concat(recs)) await done(s[store].put({ ...r, _pending: true }));
  });
  return op;
}
export async function pendingOps() { return (await getAll("ops")).sort((a, b) => a.at.localeCompare(b.at)); }

/** After a sync: confirmed and refused ops leave the queue; the server's changes replace the local copies. */
export async function applySync(res) {
  const ch = res.changes;
  await tx(Object.keys(STORES), "readwrite", async (s) => {
    for (const id of [...res.done, ...res.failed.map((f) => f.id)]) await done(s.ops.delete(id));
    for (const r of ch.items) await done(s.items.put(r));
    for (const r of ch.locations) await done(s.locations.put(r));
    for (const r of ch.suppliers) await done(s.suppliers.put(r));
    for (const r of ch.pos) await done(s.pos.put(r));
    for (const r of ch.transfers) await done(s.transfers.put(r));
    for (const r of ch.stock) await done(s.stock.put({ k: `${r.item}|${r.loc}`, ...r }));
    for (const r of ch.unmatched) { const k = `${r.akey}|${r.source}|${r.loc}`; if (r.qty) await done(s.unmatched.put({ k, ...r })); else await done(s.unmatched.delete(k)); }
    if (res.settings) await done(s.meta.put({ key: "settings", value: res.settings }));
    await done(s.meta.put({ key: "cursor", value: res.cursor }));
  });
}

/** Everything the screens need, in one read: items A to Z with stock per location (server + pending), etc. */
export async function snapshot() {
  const [items, stock, locations, suppliers, pos, transfers, unmatched, ops, settings] = await tx(Object.keys(STORES), "readonly", (s) =>
    Promise.all(["items", "stock", "locations", "suppliers", "pos", "transfers", "unmatched", "ops"].map((n) => done(s[n].getAll())).concat(done(s.meta.get("settings")))));
  const qty = new Map();
  const add = (item, loc, d) => { let m = qty.get(item); if (!m) qty.set(item, (m = {})); m[loc] = (m[loc] || 0) + d; };
  for (const r of stock) add(r.item, r.loc, r.qty);
  for (const o of ops) for (const f of o.fx || []) add(f.item, f.loc, f.delta);
  const coll = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  return {
    items: items.filter((i) => !i.archived).sort((a, b) => coll.compare(a.name, b.name)), qty,
    locations: locations.filter((l) => !l.archived), allLocations: locations, suppliers: suppliers.filter((x) => !x.archived).sort((a, b) => coll.compare(a.name, b.name)),
    pos: pos.sort((a, b) => (b.created || "").localeCompare(a.created || "")), transfers: transfers.sort((a, b) => (b.created || "").localeCompare(a.created || "")),
    unmatched: unmatched.filter((u) => u.qty), waiting: ops.length, ops, settings: settings?.value || {},
  };
}
export async function keepData() { try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; } }

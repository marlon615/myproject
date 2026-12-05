/**
 * Marlon Inventory's storage on this phone (IndexedDB): everything is saved here first, so it works with no signal.
 *   products { id, name, count (the server's), priceCents, barcode, low, archived, updatedAt, pending: { changed fields not sent yet } }
 *   moves    { id, productId, delta, kind ("in"|"out"|"adjust"|"import"), who, at, synced }
 *   meta     { key, value }   link, cursor, staff name
 * The count shown is the server's count plus this phone's moves that haven't reached the server yet.
 * Each link has its own database, so the owner and staff links can sit in the same browser without mixing.
 */
let DB = null, dbp = null;
export function useDb(key) { DB = `marlon-inv-${String(key).slice(0, 16)}`; dbp = null; }
function open() {
  return (dbp ||= new Promise((resolve, reject) => {
    if (!("indexedDB" in self)) return reject(new Error("This browser can't save data. Open the link in Safari or Chrome."));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of ["products", "moves"]) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbp = null; reject(req.error); };
  }));
}
const done = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function run(names, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(names, mode), s = Object.fromEntries([].concat(names).map((n) => [n, t.objectStore(n)]));
    let out;
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Couldn't save on this phone."));
    Promise.resolve(fn(s)).then((r) => { out = r; }, (e) => { try { t.abort(); } catch {} reject(e); });
  });
}
export const newId = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export const meta = {
  async get(key, fallback = null) { const r = await run("meta", "readonly", (s) => done(s.meta.get(key))); return r ? r.value : fallback; },
  async set(key, value) { await run("meta", "readwrite", (s) => done(s.meta.put({ key, value }))); return value; },
};

/** Every item with the count to show (the server's plus this phone's unsent moves), A to Z. */
export async function items() {
  const [ps, ms] = await run(["products", "moves"], "readonly", (s) => Promise.all([done(s.products.getAll()), done(s.moves.getAll())]));
  const extra = {};
  for (const m of ms) if (!m.synced) extra[m.productId] = (extra[m.productId] || 0) + m.delta;
  return ps.map((p) => ({ ...p, ...(p.pending || {}), count: (p.count || 0) + (extra[p.id] || 0) }))
    .filter((p) => !p.archived).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
}
export async function allMoves() { return (await run("moves", "readonly", (s) => done(s.moves.getAll()))).sort((a, b) => b.at.localeCompare(a.at)); }

/** Change an item on this phone (sent with the next sync). A new item starts at count 0. */
export async function editProduct(id, fields) {
  await run("products", "readwrite", async (s) => {
    const cur = (await done(s.products.get(id))) || { id, name: fields.name, count: 0, priceCents: null, barcode: "", low: null, archived: false };
    if (fields.barcode) { // a barcode belongs to one item only
      for (const o of await done(s.products.getAll())) if (o.id !== id && (o.pending?.barcode ?? o.barcode) === fields.barcode) {
        await done(s.products.put({ ...o, barcode: "", pending: { ...(o.pending || {}), ...(o.pending?.barcode ? { barcode: "" } : {}) } }));
      }
    }
    await done(s.products.put({ ...cur, pending: { ...(cur.pending || {}), ...fields } }));
  });
}
export async function addMove(productId, delta, kind, who) {
  const m = { id: newId("m"), productId, delta, kind, who, at: new Date().toISOString(), synced: false };
  await run("moves", "readwrite", (s) => done(s.moves.add(m)));
  return m;
}
export async function waiting() {
  const [ps, ms] = await run(["products", "moves"], "readonly", (s) => Promise.all([done(s.products.getAll()), done(s.moves.getAll())]));
  return ps.filter((p) => p.pending && Object.keys(p.pending).length).length + ms.filter((m) => !m.synced).length;
}
export async function outbox() {
  const [ps, ms] = await run(["products", "moves"], "readonly", (s) => Promise.all([done(s.products.getAll()), done(s.moves.getAll())]));
  return { products: ps.filter((p) => p.pending && Object.keys(p.pending).length).map((p) => ({ id: p.id, ...p.pending })),
    moves: ms.filter((m) => !m.synced).map(({ synced, ...m }) => m) };
}
/** After a sync: what the server took is marked sent (refused items are dropped so they don't block the rest), then the server's changes are merged. */
export async function applySync(sent, res) {
  await run(["products", "moves"], "readwrite", async (s) => {
    const done1 = new Set([...res.stored.products, ...res.rejected.products.map((r) => r.id)]);
    for (const p of sent.products) if (done1.has(p.id)) {
      const cur = await done(s.products.get(p.id)); if (!cur) continue;
      const pend = { ...(cur.pending || {}) };
      for (const k of Object.keys(p)) if (k !== "id" && JSON.stringify(pend[k]) === JSON.stringify(p[k])) delete pend[k]; // (unless changed again meanwhile)
      await done(s.products.put({ ...cur, pending: pend }));
    }
    for (const id of res.stored.moves) { const m = await done(s.moves.get(id)); if (m) await done(s.moves.put({ ...m, synced: true })); }
    for (const r of res.rejected.moves) await done(s.moves.delete(r.id));
    for (const sp of res.changes.products) { const cur = await done(s.products.get(sp.id)); await done(s.products.put({ ...sp, pending: cur?.pending || {} })); }
    for (const sm of res.changes.moves) { const cur = await done(s.moves.get(sm.id)); if (!cur || !cur.synced) await done(s.moves.put({ ...sm, synced: true })); }
  });
}
export async function keepData() { try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; } }

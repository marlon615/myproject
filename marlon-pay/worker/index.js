/**
 * Marlon Pay — the store's signed cash-payout book (the store-side partner to Marlon).
 *
 * The Worker serves the app (packed in from public/) and its API. One Durable Object (SQLite), PayHub, keeps every
 * store's data; every request is checked against the store's own link + device, so a store only ever sees its own.
 *
 * Links: the maker creates a store in the maker's console (marlon-app). Each store has exactly two links:
 *   · the boss link ("owner"): the Dashboard and Records, behind the owner's PIN (no Pay screen);
 *   · the store pay link ("pay"): the Pay screen only, for one company device (tablet, company phone or laptop).
 * Both lock to the first device that opens them (like Marlon); others are turned away. The maker can switch the pay link
 * off, or make a new one if the device is lost or stolen (the old link and its device never work again). A store can
 * only be used once the maker has marked it paid (unpaid stores are blocked with a message to contact us).
 *
 *   POST /api/activate     { key, device }  → { ok, role: "owner"|"pay", store, paidBy } | { ok: false, reason }
 *   POST /api/sync         { key, device, cursor, suppliers, payouts, notes }
 *                          → { ok, stored: { suppliers, payouts, notes }, rejected: { payouts: [{ id, reason }] }, cursor, changes }
 *        Payouts are signed records: append only. A payout id the server already has is only ever accepted again if it
 *        is exactly the same (the server works out its own fingerprint, SHA-256); any different copy is refused
 *        ("locked") and logged as a problem. There is no way to edit or delete a payout. Notes (owner only) are
 *        dated corrections added to a payout, never changed or removed.
 *   POST /api/signatures   { key, device, ids } (owner) → { signatures: { id: dataURL } }   (decrypted on demand)
 *   POST /api/terms        { key, device } → { termsAt }   has the store agreed to the Marlon Pay terms (/terms)?
 *   POST /api/terms/agree  { key, device, at } (owner) → { termsAt }   the store owner agrees, on the boss link
 *        Neither link opens Marlon Pay until the store has agreed: the boss link shows the terms first, and the pay
 *        device waits for the boss. (activate and sync also answer { termsAt }.)
 *
 * Signatures are kept encrypted (AES-256-GCM) with the ENCRYPTION_KEY secret; without it, sync refuses (records stay
 * safely on the devices) instead of storing signatures in the clear.
 *
 * The maker's console reaches this Worker only through the PayAdmin entrypoint (a Worker-to-Worker binding from
 * marlon-app; not reachable from the internet). It gets each store's counts and problems, never names or amounts.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { FILES, RULES } from "./assets.generated.js";
import { DEMO_DAILY_PAYMENTS, DEMO_MAX_SUPPLIERS, DEMO_OWNER_KEY, DEMO_PAY_KEY, DEMO_SEED_VERSION, DEMO_STORE_ID, demoSeed, lastReset } from "./demo.js";

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256Hex = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const hex32 = (v) => (typeof v === "string" && /^[0-9a-f]{32}$/.test(v) ? v : null);
const oid = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(v) ? v : null);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/[ \t]+/g, " ").trim().slice(0, n);
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
async function readJson(request, limit) {
  const text = await request.text();
  if (text.length > limit) throw new Error("too big");
  const v = JSON.parse(text);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("bad");
  return v;
}

// ── Signatures, encrypted at rest ────────────────────────────────────────────────────────────────────────────────
const KEY_OK = (env) => typeof env?.ENCRYPTION_KEY === "string" && /^[A-Za-z0-9+/]{43}=$/.test(env.ENCRYPTION_KEY);
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
let aesKey = null;
const sealKey = async (env) => (aesKey ||= await crypto.subtle.importKey("raw", Uint8Array.from(atob(env.ENCRYPTION_KEY), (c) => c.charCodeAt(0)), "AES-GCM", false, ["encrypt", "decrypt"]));
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(env), new TextEncoder().encode(String(text))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return "v1:" + b64(out);
}
async function unseal(env, stored) {
  const raw = Uint8Array.from(atob(String(stored).slice(3)), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, await sealKey(env), raw.slice(12)));
}

/** A payout as the server keeps it (from what a device sent), or null if it isn't a valid signed record. */
function cleanPayout(p) {
  if (!p || typeof p !== "object") return null;
  const id = oid(p.id), supplierId = oid(p.supplierId);
  const cents = Number(p.amountCents);
  const sig = typeof p.signature === "string" && p.signature.length < 200000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(p.signature) ? p.signature : null;
  if (!id || !supplierId || !sig || !DAY.test(p.date || "") || !Number.isInteger(cents) || cents <= 0 || cents > 1e10) return null;
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(p.signedAt || "")) return null;
  const m = p.fromMarlon && typeof p.fromMarlon === "object" ? { seller: txt(p.fromMarlon.seller, 120), totalCents: Number.isInteger(Number(p.fromMarlon.totalCents)) ? Number(p.fromMarlon.totalCents) : null } : null;
  // How it was paid: "cash" or "cheque" (with its cheque number). Records from before this choice existed are cash.
  const method = p.method === "cheque" ? "cheque" : "cash", chequeNo = method === "cheque" ? txt(p.chequeNo, 40) : "";
  if (method === "cheque" && !chequeNo) return null;
  return { id, supplierId, supplierName: txt(p.supplierName, 120), date: p.date, invoiceNo: txt(p.invoiceNo, 60), amountCents: cents, staffName: txt(p.staffName, 80),
    signedAt: p.signedAt, fromMarlon: m, method, chequeNo, signature: sig };
}
/** The record's fingerprint: every field that was signed, including the signature itself. Cash records keep the original
 *  fingerprint (so records signed before the Cash/Cheque choice still match); cheque records add the method and number. */
const fingerprint = (p) => sha256Hex(JSON.stringify([p.id, p.supplierId, p.supplierName, p.date, p.invoiceNo, p.amountCents, p.staffName, p.signedAt, p.fromMarlon, p.signature,
  ...(p.method === "cheque" ? ["cheque", p.chequeNo] : [])]));

export class PayHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, places INTEGER NOT NULL, owner_key TEXT NOT NULL UNIQUE,
      paid INTEGER NOT NULL DEFAULT 0, off INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0)`);
    // Each store's pay link (added after the first version: existing stores get one here, once).
    for (const col of ["pay_key TEXT", "pay_off INTEGER NOT NULL DEFAULT 0", "terms_at TEXT", "terms_version TEXT", "demo INTEGER NOT NULL DEFAULT 0"]) { try { this.sql.exec(`ALTER TABLE stores ADD COLUMN ${col}`); } catch { /* already there */ } }
    for (const r of this.sql.exec("SELECT id FROM stores WHERE pay_key IS NULL").toArray()) this.sql.exec("UPDATE stores SET pay_key = ? WHERE id = ?", randomHex(16), r.id);
    this.sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS stores_pay_key ON stores (pay_key)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS devices (key TEXT PRIMARY KEY, store TEXT NOT NULL, device TEXT NOT NULL, label TEXT NOT NULL, first_at TEXT NOT NULL, last_at TEXT NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS suppliers (store TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, notes TEXT NOT NULL,
      archived INTEGER NOT NULL, updated TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS payouts (store TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, sig TEXT NOT NULL, hash TEXT NOT NULL,
      device_key TEXT NOT NULL, received TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS notes (store TEXT NOT NULL, id TEXT NOT NULL, payout TEXT NOT NULL, text TEXT NOT NULL, created TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS problems (store TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS usage (store TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (store, day, kind))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
  }
  #store(id) { return this.sql.exec("SELECT * FROM stores WHERE id = ?", id).toArray()[0] || null; }
  #problem(store, kind, detail = "") {
    this.sql.exec("INSERT INTO problems (store, at, kind, detail) VALUES (?, ?, ?, ?)", store, new Date().toISOString(), kind, String(detail).slice(0, 160));
    this.sql.exec("DELETE FROM problems WHERE store = ? AND at < ?", store, new Date(Date.now() - 90 * 864e5).toISOString());
  }
  #count(store, kind, n = 1) {
    this.sql.exec("INSERT INTO usage (store, day, kind, n) VALUES (?, ?, ?, ?) ON CONFLICT(store, day, kind) DO UPDATE SET n = n + excluded.n", store, new Date().toISOString().slice(0, 10), kind, n);
  }
  #nextSeq(store) { this.sql.exec("UPDATE stores SET seq = seq + 1 WHERE id = ?", store); return this.#store(store).seq; }

  /** Who a link belongs to: { store, role: "owner" (the boss link) | "pay" (the store pay link) } (no device check). */
  #resolve(key) {
    const s = this.sql.exec("SELECT * FROM stores WHERE owner_key = ?", key).toArray()[0];
    if (s) return { store: s, role: "owner" };
    const p = this.sql.exec("SELECT * FROM stores WHERE pay_key = ?", key).toArray()[0];
    return p ? { store: p, role: "pay" } : null;
  }
  /** A link + device that may use the store now, or { error }. The first device to open a link takes it. */
  #who(key, device, label = "", { claim = false } = {}) {
    const r = key && this.#resolve(key);
    if (!r || !r.store) return { error: "unknown" };
    // The public demo store: its two links work on any device (no device lock, nothing to switch off, no problems).
    if (r.store.demo) return { ...r, key };
    const link = r.role === "owner" ? "boss link" : "pay link";
    if (r.store.off) { this.#problem(r.store.id, "store-off", link); return { error: "storeoff" }; }
    // A store the maker hasn't marked paid can't be used yet (records already on its devices are kept there).
    if (!r.store.paid) { this.#problem(r.store.id, "store-unpaid", link); return { error: "unpaid" }; }
    if (r.role === "pay" && r.store.pay_off) { this.#problem(r.store.id, "pay-off", "pay link"); return { error: "off" }; }
    const d = this.sql.exec("SELECT * FROM devices WHERE key = ?", key).toArray()[0];
    const now = new Date().toISOString();
    if (d) {
      if (d.device !== device) { this.#problem(r.store.id, "other-device", link); return { error: "taken" }; }
      this.sql.exec("UPDATE devices SET last_at = ? WHERE key = ?", now, key);
    } else {
      if (!claim) return { error: "unknown" };
      this.sql.exec("INSERT INTO devices (key, store, device, label, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?)", key, r.store.id, device, String(label).slice(0, 80), now, now);
    }
    return { ...r, key };
  }

  activate(key, device, label) {
    const w = this.#who(key, device, label, { claim: true });
    if (w.error) return { ok: false, reason: w.error };
    return { ok: true, role: w.role, store: { name: w.store.name }, paidBy: w.role === "owner" ? "Owner" : "Store pay device", termsAt: w.store.terms_at || null,
      ...(w.store.demo ? { demo: true, demoEpoch: this.#kv("demo_epoch") } : {}) };
  }

  // ── The public demo (only ever in its own Durable Object, "demo-store": never the real stores' one) ─────────────
  #kv(k) { return this.sql.exec("SELECT v FROM kv WHERE k = ?", k).toArray()[0]?.v || null; }
  /** Puts the demo back to its sample data if it hasn't been since the last 2 AM Jamaica time (the nightly reset). */
  async demoEnsure(now = Date.now()) {
    const epoch = this.#kv("demo_epoch");
    if (!epoch || Date.parse(epoch) < lastReset(now) || this.#kv("demo_seed") !== DEMO_SEED_VERSION) await this.demoReset(now);
  }
  async demoReset(now = Date.now()) {
    if (this.sql.exec("SELECT COUNT(*) AS n FROM stores WHERE demo = 0").toArray()[0].n) throw new Error("not the demo store"); // never in a real one
    const resetAt = lastReset(now), { suppliers, payouts } = demoSeed(resetAt), at = new Date(resetAt).toISOString();
    for (const t of ["stores", "devices", "suppliers", "payouts", "notes", "problems", "usage"]) this.sql.exec(`DELETE FROM ${t}`);
    this.sql.exec("INSERT INTO stores (id, name, places, owner_key, pay_key, paid, off, created, seq, terms_at, terms_version, demo) VALUES (?, 'Demo Store', 0, ?, ?, 1, 0, ?, 0, ?, ?, 1)",
      DEMO_STORE_ID, DEMO_OWNER_KEY, DEMO_PAY_KEY, at, at, TERMS_VERSION);
    for (const sp of suppliers) this.sql.exec("INSERT INTO suppliers (store, id, name, phone, notes, archived, updated, seq) VALUES (?, ?, ?, ?, ?, 0, ?, ?)", DEMO_STORE_ID, sp.id, sp.name, sp.phone, sp.notes, sp.updatedAt, this.#nextSeq(DEMO_STORE_ID));
    for (const p of payouts) {
      const { signature, ...data } = p;
      this.sql.exec("INSERT INTO payouts (store, id, data, sig, hash, device_key, received, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        DEMO_STORE_ID, p.id, JSON.stringify(data), await seal(this.env, signature), await fingerprint(p), DEMO_PAY_KEY, p.signedAt, this.#nextSeq(DEMO_STORE_ID));
    }
    // A new stamp each reset (demo devices clear their own copy when it changes).
    this.sql.exec("INSERT INTO kv (k, v) VALUES ('demo_epoch', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", new Date(now).toISOString());
    this.sql.exec("INSERT INTO kv (k, v) VALUES ('demo_seed', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", DEMO_SEED_VERSION);
    return { ok: true, suppliers: suppliers.length, payouts: payouts.length };
  }

  /** Has the store agreed to the Marlon Pay terms? (Any of its devices may ask; the pay device waits for this.) */
  termsStatus(key, device) {
    const w = this.#who(key, device);
    if (w.error) return { error: w.error };
    return { ok: true, termsAt: w.store.terms_at || null };
  }
  /** The store owner (the boss link) agrees to the Marlon Pay terms for the store. The first agreement to a version stays. */
  agreeTerms(key, device, at) {
    const w = this.#who(key, device);
    if (w.error) return { error: w.error };
    if (w.role !== "owner") return { error: "owner" };
    if (!w.store.terms_at || w.store.terms_version !== TERMS_VERSION) this.sql.exec("UPDATE stores SET terms_at = ?, terms_version = ? WHERE id = ?", at, TERMS_VERSION, w.store.id);
    return { ok: true, termsAt: this.#store(w.store.id).terms_at };
  }

  async sync(key, device, body, sealed) {
    const w = this.#who(key, device);
    if (w.error) return { error: w.error };
    const store = w.store.id;
    const stored = { suppliers: [], payouts: [], notes: [] }, rejected = { payouts: [], notes: [] };
    const demo = Boolean(w.store.demo);
    const demoToday = demo ? this.sql.exec("SELECT COUNT(*) AS n FROM payouts WHERE store = ? AND received >= ?", store, new Date(lastReset()).toISOString()).toArray()[0].n : 0;
    // Suppliers: anyone in the store can add, edit or archive; the newest edit wins.
    for (const s of body.suppliers) {
      if (demo && !this.sql.exec("SELECT 1 FROM suppliers WHERE store = ? AND id = ?", store, s.id).toArray().length
        && this.sql.exec("SELECT COUNT(*) AS n FROM suppliers WHERE store = ?", store).toArray()[0].n >= DEMO_MAX_SUPPLIERS) { stored.suppliers.push(s.id); continue; } // (the demo is full of suppliers)
      const cur = this.sql.exec("SELECT updated FROM suppliers WHERE store = ? AND id = ?", store, s.id).toArray()[0];
      if (!cur || cur.updated < s.updatedAt) {
        this.sql.exec(`INSERT INTO suppliers (store, id, name, phone, notes, archived, updated, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(store, id) DO UPDATE SET name = excluded.name, phone = excluded.phone, notes = excluded.notes, archived = excluded.archived, updated = excluded.updated, seq = excluded.seq`,
          store, s.id, s.name, s.phone, s.notes, s.archived ? 1 : 0, s.updatedAt, this.#nextSeq(store));
      }
      stored.suppliers.push(s.id);
    }
    // Payouts: signed records, append only.
    for (const p of sealed) {
      const cur = this.sql.exec("SELECT hash FROM payouts WHERE store = ? AND id = ?", store, p.id).toArray()[0];
      if (cur) {
        if (cur.hash === p.hash) stored.payouts.push(p.id);
        else { rejected.payouts.push({ id: p.id, reason: "locked" }); this.#problem(store, "changed-record", "a device sent a different copy of a signed record (refused)"); }
        continue;
      }
      if (demo && demoToday + stored.payouts.length >= DEMO_DAILY_PAYMENTS) { rejected.payouts.push({ id: p.id, reason: "demo-full" }); continue; }
      this.sql.exec("INSERT INTO payouts (store, id, data, sig, hash, device_key, received, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        store, p.id, JSON.stringify(p.data), p.sig, p.hash, key, new Date().toISOString(), this.#nextSeq(store));
      this.#count(store, "payouts");
      stored.payouts.push(p.id);
    }
    // Correction notes: owner only, added to a payout, never changed.
    for (const n of body.notes) {
      if (w.role !== "owner") { rejected.notes.push({ id: n.id, reason: "owner" }); continue; }
      if (!this.sql.exec("SELECT 1 FROM payouts WHERE store = ? AND id = ?", store, n.payoutId).toArray().length) { rejected.notes.push({ id: n.id, reason: "unknown" }); continue; }
      const cur = this.sql.exec("SELECT 1 FROM notes WHERE store = ? AND id = ?", store, n.id).toArray().length;
      if (!cur) this.sql.exec("INSERT INTO notes (store, id, payout, text, created, seq) VALUES (?, ?, ?, ?, ?, ?)", store, n.id, n.payoutId, n.text, new Date().toISOString(), this.#nextSeq(store));
      stored.notes.push(n.id);
    }
    if (body.suppliers.length || sealed.length || body.notes.length) this.#count(store, "syncs");
    // What changed since this device last asked. The pay device gets the suppliers; the boss gets everything.
    const since = Number.isInteger(body.cursor) && body.cursor >= 0 ? body.cursor : 0;
    const changes = {
      suppliers: this.sql.exec("SELECT id, name, phone, notes, archived, updated FROM suppliers WHERE store = ? AND seq > ? ORDER BY seq", store, since).toArray()
        .map((r) => ({ id: r.id, name: r.name, phone: r.phone, notes: r.notes, archived: Boolean(r.archived), updatedAt: r.updated })),
      payouts: w.role === "owner" ? this.sql.exec("SELECT data, received FROM payouts WHERE store = ? AND seq > ? ORDER BY seq", store, since).toArray()
        .map((r) => ({ ...JSON.parse(r.data), receivedAt: r.received })) : [],
      notes: w.role === "owner" ? this.sql.exec("SELECT id, payout, text, created FROM notes WHERE store = ? AND seq > ? ORDER BY seq", store, since).toArray()
        .map((r) => ({ id: r.id, payoutId: r.payout, text: r.text, createdAt: r.created })) : [],
    };
    return { ok: true, stored, rejected, cursor: this.#store(store).seq, changes, role: w.role, store: { name: w.store.name }, termsAt: this.#store(store).terms_at || null,
      ...(demo ? { demo: true, demoEpoch: this.#kv("demo_epoch") } : {}) };
  }

  /** Owner only: signatures of the store's own records (still encrypted; the Worker decrypts them). */
  signatures(key, device, ids) {
    const w = this.#who(key, device);
    if (w.error) return { error: w.error };
    if (w.role !== "owner") return { error: "owner" };
    const out = {};
    for (const id of ids) { const r = this.sql.exec("SELECT sig FROM payouts WHERE store = ? AND id = ?", w.store.id, id).toArray()[0]; if (r) out[id] = r.sig; }
    return { ok: true, sealed: out };
  }

  // ── The maker's console (through PayAdmin) ──────────────────────────────────────────────────────────────────────
  adminCreate(name) {
    const id = randomHex(16);
    this.sql.exec("INSERT INTO stores (id, name, places, owner_key, pay_key, created) VALUES (?, ?, 0, ?, ?, ?)", id, name, randomHex(16), randomHex(16), new Date().toISOString());
    return this.adminStores().stores.find((s) => s.id === id);
  }
  adminSet(id, { paid, off, payOff }) {
    if (!this.#store(id)) return { error: "unknown" };
    if (paid !== undefined) this.sql.exec("UPDATE stores SET paid = ? WHERE id = ?", paid ? 1 : 0, id);
    if (off !== undefined) this.sql.exec("UPDATE stores SET off = ? WHERE id = ?", off ? 1 : 0, id);
    if (payOff !== undefined) this.sql.exec("UPDATE stores SET pay_off = ? WHERE id = ?", payOff ? 1 : 0, id);
    return { ok: true, store: this.adminStores().stores.find((s) => s.id === id) };
  }
  /** The boss has a new phone (or opened the link somewhere else first): the same boss link, free for the next device that
   *  opens it. The old device stops working the next time it's online (records already on it are kept there). */
  adminMoveBoss(id) {
    const s = this.#store(id);
    if (!s) return { error: "unknown" };
    this.sql.exec("DELETE FROM devices WHERE key = ?", s.owner_key);
    this.#problem(id, "boss-moved", "the boss link can open on a new device");
    return { ok: true, store: this.adminStores().stores.find((x) => x.id === id) };
  }
  /** A lost or stolen pay device: a new pay link; the old link and its device never work again (its records stay on it). */
  adminNewPayLink(id) {
    const s = this.#store(id);
    if (!s) return { error: "unknown" };
    this.sql.exec("DELETE FROM devices WHERE key = ?", s.pay_key);
    this.sql.exec("UPDATE stores SET pay_key = ?, pay_off = 0 WHERE id = ?", randomHex(16), id);
    this.#problem(id, "new-pay-link", "the old pay link no longer works");
    return { ok: true, store: this.adminStores().stores.find((x) => x.id === id) };
  }
  /** Every store with counts and problems only: never supplier names, amounts or signatures. */
  adminStores() {
    const since30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    const n = (sql, ...a) => this.sql.exec(sql, ...a).toArray()[0].n;
    const dev = (key) => { const d = this.sql.exec("SELECT label, last_at FROM devices WHERE key = ?", key).toArray()[0]; return d ? { label: d.label, lastSeen: d.last_at } : null; };
    const stores = this.sql.exec("SELECT * FROM stores ORDER BY created DESC").toArray().map((s) => ({
      id: s.id, name: s.name, created: s.created, termsAt: s.terms_at || null, paid: Boolean(s.paid), off: Boolean(s.off), payOff: Boolean(s.pay_off), ownerKey: s.owner_key, payKey: s.pay_key,
      ownerDevice: dev(s.owner_key), payDevice: dev(s.pay_key),
      devices: n("SELECT COUNT(*) AS n FROM devices WHERE store = ?", s.id),
      suppliers: n("SELECT COUNT(*) AS n FROM suppliers WHERE store = ? AND archived = 0", s.id),
      payouts: n("SELECT COUNT(*) AS n FROM payouts WHERE store = ?", s.id),
      payouts30: n("SELECT COALESCE(SUM(n), 0) AS n FROM usage WHERE store = ? AND kind = 'payouts' AND day >= ?", s.id, since30),
      lastActive: this.sql.exec("SELECT MAX(last_at) AS t FROM devices WHERE store = ?", s.id).toArray()[0].t || null,
      problems: this.sql.exec("SELECT at, kind, detail FROM problems WHERE store = ? ORDER BY at DESC LIMIT 10", s.id).toArray(),
      problems30: n("SELECT COUNT(*) AS n FROM problems WHERE store = ? AND at >= ?", s.id, since30),
    }));
    return { stores };
  }
}

const hub = (env) => env.HUB.get(env.HUB.idFromName("hub"));
// The public demo has its own Durable Object, so it can never read or change a real store.
const demoHub = (env) => env.HUB.get(env.HUB.idFromName("demo-store"));
const isDemoKey = (k) => k === DEMO_OWNER_KEY || k === DEMO_PAY_KEY;
// The public demo is OFF unless the Worker has DEMO_ENABLED = "1" (the live Worker doesn't): its links lead nowhere,
// its keys are unknown links, and nothing resets it. The code stays here, ready to switch on.
const demoOn = (env) => env?.DEMO_ENABLED === "1";
// The version of the Marlon Pay terms a store agrees to (the "Last updated" date on marlon-pay-terms.html, served at /terms).
const TERMS_VERSION = "2026-11-22";

/** The maker's console (marlon-app) calls these through a service binding; they aren't reachable from the internet. */
export class PayAdmin extends WorkerEntrypoint {
  async stores() { return hub(this.env).adminStores(); }
  async createStore(name) {
    const n = txt(name, 80);
    if (!n) return { error: "Type the store's name." };
    return { ok: true, store: await hub(this.env).adminCreate(n) };
  }
  async moveBoss(id) { return hex32(id) ? hub(this.env).adminMoveBoss(id) : { error: "unknown" }; }
  async newPayLink(id) { return hex32(id) ? hub(this.env).adminNewPayLink(id) : { error: "unknown" }; }
  async setStore(id, changes = {}) {
    if (!hex32(id)) return { error: "unknown" };
    const c = {};
    if (changes.paid !== undefined) c.paid = Boolean(changes.paid);
    if (changes.off !== undefined) c.off = Boolean(changes.off);
    if (changes.payOff !== undefined) c.payOff = Boolean(changes.payOff);
    return hub(this.env).adminSet(id, c);
  }
}

// ── HTTP API ─────────────────────────────────────────────────────────────────────────────────────────────────────
const REASON = {
  unknown: "This link isn't valid. Ask the store owner for a new one.",
  taken: "This link is already open on another device. (On iPhone, Safari and a Home Screen icon count as two devices.) Ask the person who set up Marlon Pay to move it to this device.",
  off: "This link has been switched off. Ask the store owner.",
  storeoff: "Marlon Pay is switched off for this store. Contact the person who sold it to you.",
  unpaid: "Marlon Pay isn't active for this store yet, because payment hasn't been completed. Store owner: please contact us at marlonapp.sales@gmail.com to finish setting it up.",
  owner: "Only the store owner can do that.",
};
async function api(request, env, path) {
  if (request.method !== "POST") return json({ error: "Not found" }, 404);
  if (!/^application\/json\b/i.test(request.headers.get("content-type") || "")) return json({ error: "bad request" }, 415);
  let body;
  try { body = await readJson(request, path === "/api/sync" ? 3_000_000 : 20000); } catch { return json({ error: "That was too big or not readable." }, 400); }
  const key = hex32(body.key), device = hex32(body.device);
  if (!key || !device) return json({ ok: false, reason: "unknown", error: REASON.unknown }, 403);
  const demo = demoOn(env) && isDemoKey(key);
  const h = demo ? demoHub(env) : hub(env);
  if (demo) await h.demoEnsure(); // (back to the sample data if the nightly reset hasn't run since 2 AM)
  const fail = (r) => json({ ok: false, reason: r.error, error: REASON[r.error] || "That didn't work." }, r.error === "owner" ? 403 : 403);

  if (path === "/api/activate") {
    const label = (() => { const ua = request.headers.get("User-Agent") || ""; return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Browser"; })();
    const r = await h.activate(key, device, label);
    return r.ok ? json(r) : json({ ok: false, reason: r.reason, error: REASON[r.reason] }, 403);
  }
  if (path === "/api/sync") {
    if (!KEY_OK(env)) return json({ ok: false, error: "Marlon Pay isn't finished being set up on the server yet. Your records are safe on this device." }, 503);
    const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
    const suppliers = list(body.suppliers, 200).map((s) => ({ id: oid(s?.id), name: txt(s?.name, 120), phone: txt(s?.phone, 40), notes: txt(s?.notes, 500), archived: Boolean(s?.archived),
      updatedAt: /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(s?.updatedAt || "") ? s.updatedAt : "" })).filter((s) => s.id && s.name && s.updatedAt);
    const notes = list(body.notes, 50).map((n) => ({ id: oid(n?.id), payoutId: oid(n?.payoutId), text: txt(n?.text, 500) })).filter((n) => n.id && n.payoutId && n.text);
    const sealed = [], bad = [];
    for (const raw of list(body.payouts, 20)) {
      const p = cleanPayout(raw);
      if (!p) { bad.push(oid(raw?.id) || "?"); continue; }
      const { signature, ...data } = p;
      sealed.push({ id: p.id, data, sig: await seal(env, signature), hash: await fingerprint(p) });
    }
    const r = await h.sync(key, device, { cursor: body.cursor, suppliers, notes }, sealed);
    if (r.error) return fail(r);
    for (const id of bad) r.rejected.payouts.push({ id, reason: "invalid" });
    return json(r);
  }
  if (path === "/api/terms" || path === "/api/terms/agree") {
    let r;
    if (path === "/api/terms") r = await h.termsStatus(key, device);
    else {
      const now = Date.now(), t = Date.parse(typeof body.at === "string" ? body.at : "");
      const at = Number.isFinite(t) && t <= now + 5 * 60000 && t >= now - 30 * 864e5 ? new Date(Math.min(t, now)).toISOString() : new Date(now).toISOString();
      r = await h.agreeTerms(key, device, at);
    }
    if (r.error) return fail(r);
    return json(r);
  }
  if (path === "/api/signatures") {
    const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 200).map(oid).filter(Boolean);
    const r = await h.signatures(key, device, ids);
    if (r.error) return fail(r);
    const signatures = {};
    for (const [id, s] of Object.entries(r.sealed)) { try { signatures[id] = await unseal(env, s); } catch { signatures[id] = null; } }
    return json({ ok: true, signatures });
  }
  return json({ error: "Not found" }, 404);
}

// ── Files ────────────────────────────────────────────────────────────────────────────────────────────────────────
const matches = (pattern, path) => pattern === path || (pattern.endsWith("*") && path.startsWith(pattern.slice(0, -1)));
const bodyOf = (f) => (f.text !== undefined ? f.text : Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)));
function respond(request, path, f, status = 200) {
  const headers = new Headers({ "Content-Type": f.type, "Cache-Control": "no-cache", ETag: f.etag });
  for (const r of RULES) if (matches(r.pattern, path)) for (const [k, v] of Object.entries(r.headers)) headers.set(k, v);
  if (status === 200 && (request.headers.get("If-None-Match") || "").replace(/^W\//, "") === f.etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : bodyOf(f), { status, headers });
}

export default {
  // Every night at 2 AM Jamaica time (07:00 UTC, see wrangler.toml): the demo goes back to its sample data.
  async scheduled(event, env, ctx) { if (demoOn(env)) ctx.waitUntil(demoHub(env).demoReset()); },
  async fetch(request, env) {
    const url = new URL(request.url);
    // The two public demo links: anyone can open them, on any phone (iPhone: in Safari, no Home Screen step).
    if (demoOn(env) && (url.pathname === "/demo/owner" || url.pathname === "/demo" || url.pathname === "/demo/pay")) {
      return Response.redirect(`${url.origin}/?k=${url.pathname === "/demo/pay" ? DEMO_PAY_KEY : DEMO_OWNER_KEY}&here=1`, 302);
    }
    if (url.pathname.startsWith("/api/")) {
      try { return await api(request, env, url.pathname); } catch { return json({ error: "Something went wrong. Your records are safe on this device." }, 500); }
    }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    const path = url.pathname;
    // The home-screen app keeps its personal link: "/manifest.webmanifest?k=…" starts at "/?k=…".
    const k = url.searchParams.get("k");
    if (path === "/manifest.webmanifest" && hex32(k)) {
      const m = JSON.parse(FILES[path].text);
      m.start_url = `/?k=${k}`; m.id = `/?k=${k}`;
      return new Response(JSON.stringify(m), { headers: { "Content-Type": FILES[path].type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } });
    }
    const f = path === "/" ? FILES["/index.html"] : FILES[path] || FILES[path + ".html"];
    if (f) return respond(request, path, f);
    return respond(request, path, FILES["/index.html"], 404);
  },
};

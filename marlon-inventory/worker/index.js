/**
 * Marlon Inventory: a store's stock book. A separate product (its own Worker), built like Marlon Pay.
 *
 * One Durable Object (SQLite), InvHub, keeps every store's data; every request is checked against the store's own link,
 * so a store only ever sees its own. Each store has two links:
 *   · the owner link: everything (prices, add/edit items, correct counts, low-stock alerts, history);
 *   · the staff link: the item list, stock in / stock out, the barcode scanner (staff may teach an item its barcode).
 * The maker can switch either link off or replace it with a new one (the old one stops working). A store can only be
 * used once the maker has marked it paid (US$149 one-time); new stores start unpaid.
 *
 *   POST /api/open { key }  → { ok, role: "owner"|"staff", store: { name } } | { ok: false, reason }
 *   POST /api/sync { key, cursor, products: [{ id, ...changed fields }], moves: [{ id, productId, delta, kind, who, at }] }
 *        → { ok, stored: { products, moves }, rejected: { products, moves }, cursor, more, changes: { products, moves } }
 *        Counts only ever change through moves (stock in, stock out, the owner's count corrections, imports), each
 *        applied once by its id, so phones that were offline add up correctly when they come back.
 *
 *   POST /api/console/<action> { ck, ... }   the Maker's Console (page at /console), checked against CONSOLE_KEY.
 */
import { DurableObject } from "cloudflare:workers";
import { FILES, RULES } from "./assets.generated.js";
import { parseList } from "./parse.mjs";

const PRICE_USD = 149;
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const hex32 = (v) => (typeof v === "string" && /^[0-9a-f]{32}$/.test(v) ? v : null);
const oid = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(v) ? v : null);
const ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const intOrNull = (v, max) => (v === null || v === "" ? null : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= max ? Number(v) : undefined);

export class InvHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_key TEXT NOT NULL UNIQUE, staff_key TEXT NOT NULL UNIQUE,
      owner_off INTEGER NOT NULL DEFAULT 0, staff_off INTEGER NOT NULL DEFAULT 0, paid INTEGER NOT NULL DEFAULT 0, paid_at TEXT, created TEXT NOT NULL,
      last_at TEXT, seq INTEGER NOT NULL DEFAULT 0)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS products (store TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0,
      price_cents INTEGER, barcode TEXT NOT NULL DEFAULT '', low INTEGER, archived INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL, seq INTEGER NOT NULL,
      PRIMARY KEY (store, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS moves (store TEXT NOT NULL, id TEXT NOT NULL, product TEXT NOT NULL, delta INTEGER NOT NULL, kind TEXT NOT NULL,
      who TEXT NOT NULL, at TEXT NOT NULL, received TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
  }
  #store(id) { return this.sql.exec("SELECT * FROM stores WHERE id = ?", id).toArray()[0] || null; }
  #seq(store) { this.sql.exec("UPDATE stores SET seq = seq + 1 WHERE id = ?", store); return this.#store(store).seq; }
  #who(key) {
    const o = this.sql.exec("SELECT * FROM stores WHERE owner_key = ?", key).toArray()[0];
    const s = o || this.sql.exec("SELECT * FROM stores WHERE staff_key = ?", key).toArray()[0];
    if (!s) return { error: "unknown" };
    const role = o ? "owner" : "staff";
    if (role === "owner" ? s.owner_off : s.staff_off) return { error: "off" };
    if (!s.paid) return { error: "unpaid" };
    this.sql.exec("UPDATE stores SET last_at = ? WHERE id = ?", new Date().toISOString(), s.id);
    return { store: s, role };
  }
  open(key) {
    const w = this.#who(key);
    return w.error ? { ok: false, reason: w.error } : { ok: true, role: w.role, store: { name: w.store.name } };
  }
  #product(store, id) { return this.sql.exec("SELECT * FROM products WHERE store = ? AND id = ?", store, id).toArray()[0] || null; }
  /** A barcode belongs to one item only: giving it to an item takes it off any other. */
  #takeBarcode(store, barcode, id) {
    if (!barcode) return;
    for (const r of this.sql.exec("SELECT id FROM products WHERE store = ? AND barcode = ? AND id != ?", store, barcode, id).toArray())
      this.sql.exec("UPDATE products SET barcode = '', updated = ?, seq = ? WHERE store = ? AND id = ?", new Date().toISOString(), this.#seq(store), store, r.id);
  }
  #move(store, m, productId) {
    if (this.sql.exec("SELECT 1 FROM moves WHERE store = ? AND id = ?", store, m.id).toArray().length) return "dup";
    const now = new Date().toISOString();
    this.sql.exec("INSERT INTO moves (store, id, product, delta, kind, who, at, received, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      store, m.id, productId, m.delta, m.kind, m.who, m.at, now, this.#seq(store));
    this.sql.exec("UPDATE products SET count = count + ?, updated = ?, seq = ? WHERE store = ? AND id = ?", m.delta, now, this.#seq(store), store, productId);
    return "ok";
  }

  sync(key, body) {
    const w = this.#who(key);
    if (w.error) return { error: w.error };
    const store = w.store.id, owner = w.role === "owner", now = () => new Date().toISOString();
    const stored = { products: [], moves: [] }, rejected = { products: [], moves: [] };
    for (const p of body.products) {
      const cur = this.#product(store, p.id);
      if (!owner) { // staff: only teach an existing item its barcode
        if (!cur || p.barcode === undefined || Object.keys(p).some((k) => !["id", "barcode"].includes(k))) { rejected.products.push({ id: p.id, reason: "owner" }); continue; }
      }
      if (!cur && !p.name) { rejected.products.push({ id: p.id, reason: "invalid" }); continue; }
      if (p.barcode) this.#takeBarcode(store, p.barcode, p.id);
      if (!cur) this.sql.exec("INSERT INTO products (store, id, name, price_cents, barcode, low, archived, updated, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        store, p.id, p.name, p.priceCents ?? null, p.barcode || "", p.low ?? null, p.archived ? 1 : 0, now(), this.#seq(store));
      else {
        const v = { name: p.name ?? cur.name, price: p.priceCents !== undefined ? p.priceCents : cur.price_cents, barcode: p.barcode ?? cur.barcode,
          low: p.low !== undefined ? p.low : cur.low, archived: p.archived !== undefined ? (p.archived ? 1 : 0) : cur.archived };
        this.sql.exec("UPDATE products SET name = ?, price_cents = ?, barcode = ?, low = ?, archived = ?, updated = ?, seq = ? WHERE store = ? AND id = ?",
          v.name, v.price, v.barcode, v.low, v.archived, now(), this.#seq(store), store, p.id);
      }
      stored.products.push(p.id);
    }
    for (const m of body.moves) {
      if ((m.kind === "adjust") && !owner) { rejected.moves.push({ id: m.id, reason: "owner" }); continue; }
      if (!this.#product(store, m.productId)) { rejected.moves.push({ id: m.id, reason: "unknown" }); continue; }
      this.#move(store, m, m.productId);
      stored.moves.push(m.id);
    }
    // What changed since this phone last asked, in windows of 2000 changes (the phone asks again while "more").
    const since = Number.isInteger(body.cursor) && body.cursor >= 0 ? body.cursor : 0, top = this.#store(store).seq, upto = Math.min(top, since + 2000);
    const changes = {
      products: this.sql.exec("SELECT * FROM products WHERE store = ? AND seq > ? AND seq <= ? ORDER BY seq", store, since, upto).toArray().map((r) => ({
        id: r.id, name: r.name, count: r.count, priceCents: r.price_cents, barcode: r.barcode, low: r.low, archived: Boolean(r.archived), updatedAt: r.updated })),
      moves: this.sql.exec("SELECT * FROM moves WHERE store = ? AND seq > ? AND seq <= ? ORDER BY seq", store, since, upto).toArray().map((r) => ({
        id: r.id, productId: r.product, delta: r.delta, kind: r.kind, who: r.who, at: r.at })),
    };
    return { ok: true, role: w.role, store: { name: w.store.name }, stored, rejected, cursor: upto, more: upto < top, changes };
  }

  // ── The Maker's Console ─────────────────────────────────────────────────────────────────────────────────────────
  adminStores() {
    const n = (sql, ...a) => this.sql.exec(sql, ...a).toArray()[0].n;
    return { price: PRICE_USD, stores: this.sql.exec("SELECT * FROM stores ORDER BY created DESC").toArray().map((s) => ({
      id: s.id, name: s.name, created: s.created, paid: Boolean(s.paid), paidAt: s.paid_at, ownerKey: s.owner_key, staffKey: s.staff_key,
      ownerOff: Boolean(s.owner_off), staffOff: Boolean(s.staff_off), lastActive: s.last_at,
      products: n("SELECT COUNT(*) AS n FROM products WHERE store = ? AND archived = 0", s.id),
      units: n("SELECT COALESCE(SUM(count), 0) AS n FROM products WHERE store = ? AND archived = 0", s.id),
      low: n("SELECT COUNT(*) AS n FROM products WHERE store = ? AND archived = 0 AND low IS NOT NULL AND count <= low", s.id),
      moves: n("SELECT COUNT(*) AS n FROM moves WHERE store = ?", s.id),
    })) };
  }
  #one(id) { return this.adminStores().stores.find((s) => s.id === id); }
  adminCreate(name) {
    const id = randomHex(16);
    this.sql.exec("INSERT INTO stores (id, name, owner_key, staff_key, created) VALUES (?, ?, ?, ?, ?)", id, name, randomHex(16), randomHex(16), new Date().toISOString());
    return { ok: true, store: this.#one(id) };
  }
  adminSet(id, c) {
    const s = this.#store(id);
    if (!s) return { error: "unknown" };
    if (c.paid !== undefined) this.sql.exec("UPDATE stores SET paid = ?, paid_at = ? WHERE id = ?", c.paid ? 1 : 0, c.paid ? (s.paid_at || new Date().toISOString()) : null, id);
    if (c.ownerOff !== undefined) this.sql.exec("UPDATE stores SET owner_off = ? WHERE id = ?", c.ownerOff ? 1 : 0, id);
    if (c.staffOff !== undefined) this.sql.exec("UPDATE stores SET staff_off = ? WHERE id = ?", c.staffOff ? 1 : 0, id);
    if (c.newOwner) this.sql.exec("UPDATE stores SET owner_key = ?, owner_off = 0 WHERE id = ?", randomHex(16), id);
    if (c.newStaff) this.sql.exec("UPDATE stores SET staff_key = ?, staff_off = 0 WHERE id = ?", randomHex(16), id);
    return { ok: true, store: this.#one(id) };
  }
  /** Loads a product list into a store: new names are added with their count (price blank); a name the store already
   *  has gets its count set to the list's count (recorded in its history as "Import"). */
  adminImport(id, items) {
    if (!this.#store(id)) return { error: "unknown" };
    let added = 0, updated = 0, same = 0;
    const at = new Date().toISOString();
    const byName = new Map(this.sql.exec("SELECT id, name, count FROM products WHERE store = ? AND archived = 0", id).toArray().map((r) => [r.name.toLowerCase(), r]));
    for (const it of items) {
      const cur = byName.get(it.name.toLowerCase());
      let pid = cur?.id, delta = it.count - (cur?.count || 0);
      if (!cur) {
        pid = "p_" + randomHex(8);
        this.sql.exec("INSERT INTO products (store, id, name, updated, seq) VALUES (?, ?, ?, ?, ?)", id, pid, it.name, at, this.#seq(id));
        byName.set(it.name.toLowerCase(), { id: pid, name: it.name, count: 0 });
        added++;
      } else if (delta) updated++; else same++;
      if (delta) { this.#move(id, { id: "m_" + randomHex(8), delta, kind: "import", who: "Import", at }, pid); byName.get(it.name.toLowerCase()).count = it.count; }
    }
    return { ok: true, added, updated, same, store: this.#one(id) };
  }
}

const hub = (env) => env.HUB.get(env.HUB.idFromName("hub"));
const REASON = {
  unknown: "This link isn't valid. Ask the store owner for the current link.",
  off: "This link has been switched off. Ask the store owner for the new link.",
  unpaid: "Marlon Inventory isn't active for this store yet, because payment hasn't been completed. Store owner: please contact us at marlonapp.sales@gmail.com.",
  owner: "Only the store owner can do that.",
};

async function readBody(request, limit) {
  if (request.method !== "POST" || !/^application\/json\b/i.test(request.headers.get("content-type") || "")) throw new Error("bad");
  const text = await request.text();
  if (text.length > limit) throw new Error("too big");
  const v = JSON.parse(text);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("bad");
  return v;
}
const sameKey = async (a, b) => { // constant-time compare via hashes
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)))));
  const u = new Uint8Array(x), v = new Uint8Array(y); let d = 0; for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i]; return d === 0;
};

async function consoleApi(request, env, action) {
  let body;
  try { body = await readBody(request, 400000); } catch { return json({ error: "bad request" }, 400); }
  if (!hex32(env.CONSOLE_KEY) || !hex32(body.ck) || !(await sameKey(body.ck, env.CONSOLE_KEY))) return json({ error: "This console link isn't valid." }, 403);
  const h = hub(env), id = hex32(body.id);
  if (action === "stores") return json(await h.adminStores());
  if (action === "create") { const n = txt(body.name, 80); return n ? json(await h.adminCreate(n)) : json({ error: "Type the store's name." }, 400); }
  if (!id) return json({ error: "unknown store" }, 400);
  if (action === "set") {
    const c = {};
    for (const k of ["paid", "ownerOff", "staffOff", "newOwner", "newStaff"]) if (body[k] !== undefined) c[k] = Boolean(body[k]);
    return json(await h.adminSet(id, c));
  }
  if (action === "import") {
    const { items, noCount } = parseList(body.text);
    if (!items.length) return json({ error: "No products found. Put one product per line: name and count." }, 400);
    if (items.length > 5000) return json({ error: "That's more than 5,000 products at once." }, 400);
    const r = await h.adminImport(id, items);
    return json({ ...r, lines: items.length, noCount });
  }
  return json({ error: "Not found" }, 404);
}

async function api(request, env, path) {
  let body;
  try { body = await readBody(request, 1_000_000); } catch { return json({ error: "That was too big or not readable." }, 400); }
  const key = hex32(body.key);
  if (!key) return json({ ok: false, reason: "unknown", error: REASON.unknown }, 403);
  const fail = (reason) => json({ ok: false, reason, error: REASON[reason] || "That didn't work." }, 403);
  if (path === "/api/open") { const r = await hub(env).open(key); return r.ok ? json(r) : fail(r.reason); }
  if (path === "/api/sync") {
    const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
    const products = [];
    for (const raw of list(body.products, 500)) {
      const id = oid(raw?.id); if (!id) continue;
      const p = { id };
      if (raw.name !== undefined) { p.name = txt(raw.name, 120); if (!p.name) continue; }
      if (raw.priceCents !== undefined) { const v = intOrNull(raw.priceCents, 1e10); if (v === undefined) continue; p.priceCents = v; }
      if (raw.low !== undefined) { const v = intOrNull(raw.low, 1e6); if (v === undefined) continue; p.low = v; }
      if (raw.barcode !== undefined) p.barcode = txt(raw.barcode, 64);
      if (raw.archived !== undefined) p.archived = Boolean(raw.archived);
      products.push(p);
    }
    const moves = list(body.moves, 500).map((m) => ({ id: oid(m?.id), productId: oid(m?.productId), delta: Number(m?.delta), kind: m?.kind, who: txt(m?.who, 60) || "Staff",
      at: ISO.test(m?.at || "") && Date.parse(m.at) <= Date.now() + 5 * 60000 ? m.at : new Date().toISOString() }))
      .filter((m) => m.id && m.productId && Number.isInteger(m.delta) && m.delta !== 0 && Math.abs(m.delta) <= 1e6 && ["in", "out", "adjust"].includes(m.kind)
        && (m.kind !== "in" || m.delta > 0) && (m.kind !== "out" || m.delta < 0));
    const r = await hub(env).sync(key, { cursor: body.cursor, products, moves });
    return r.error ? fail(r.error) : json(r);
  }
  return json({ error: "Not found" }, 404);
}

const matches = (pattern, path) => pattern === path || (pattern.endsWith("*") && path.startsWith(pattern.slice(0, -1)));
const bodyOf = (f) => (f.text !== undefined ? f.text : Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)));
function respond(request, path, f, status = 200) {
  const headers = new Headers({ "Content-Type": f.type, "Cache-Control": "no-cache", ETag: f.etag });
  for (const r of RULES) if (matches(r.pattern, path)) for (const [k, v] of Object.entries(r.headers)) headers.set(k, v);
  if (status === 200 && (request.headers.get("If-None-Match") || "").replace(/^W\//, "") === f.etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : bodyOf(f), { status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), path = url.pathname;
    try {
      if (path.startsWith("/api/console/")) return await consoleApi(request, env, path.slice(13));
      if (path.startsWith("/api/")) return await api(request, env, path);
    } catch { return json({ error: "Something went wrong. Your changes are safe on this phone." }, 500); }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    // The home-screen app keeps its link: "/manifest.webmanifest?k=…" starts at "/?k=…".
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

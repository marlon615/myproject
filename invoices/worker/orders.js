/**
 * Shop order links for the invoice app (one business: the owner's phone is the only one that sees orders).
 *
 * Shops order through a private link (/o?s=<key>) protected by a 4-number ordering password the manager picks the first
 * time. They see the product names only (never prices, totals or balances). Orders wait here until the owner's phone
 * picks them up; everything else (customers, invoices, who owes and who paid) stays on the owner's phone as before.
 *
 * The owner's phone is set up once with a one-time setup link (/?orders=<setup>): the setup code is a Worker secret
 * (ORDERS_SETUP). Using it gives that phone a private owner key; a new setup secret moves orders to a new phone.
 *
 *   POST /api/own/claim       { setup, device }                  → { token }
 *   POST /api/own             Bearer token                       → { on, company, links, orders, oos }
 *   POST /api/own/products    Bearer { products: [{ id, name, unit }] } the owner's product list (names only, no prices)
 *   POST /api/own/link        Bearer { shop, address }           → { link }   (the existing one if the shop already has one)
 *   POST /api/own/link-set    Bearer { link, off?, resetPass?, renew? }
 *   POST /api/own/oos         Bearer { id, out }                 out of stock: gone from the shop links until back
 *   POST /api/own/set         Bearer { id, action, invoiceId?, invoiceNumber? }  invoiced / packing / packed / delivered / cancel
 *   POST /api/shop/info | password | order | orders | cancel   (the shop's page, body { s, pass, … })
 */
import { DurableObject } from "cloudflare:workers";

export const COMPANY = "Marlon Williams";
const MAX_PRODUCTS = 2000;

const todayUTC = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256Hex = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const sameText = (a, b) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };
const shopKey = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const UNITS = ["each", "dozen", "bag", "lb"];
const normalizeUnit = (u) => (UNITS.includes(u) ? u : "each");
async function hashPasscode(passcode, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 5000 }, key, 256));
}

export class OrdersHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1), token_hash TEXT, device TEXT, setup_hash TEXT, claimed TEXT);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'each', position INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS shop_links (key TEXT PRIMARY KEY, shop TEXT NOT NULL, address TEXT, created TEXT NOT NULL,
        pass_salt TEXT, pass_hash TEXT, fails TEXT NOT NULL DEFAULT '[]', off INTEGER NOT NULL DEFAULT 0, opened_at TEXT);
      CREATE TABLE IF NOT EXISTS shop_orders (id TEXT PRIMARY KEY, link TEXT NOT NULL, number INTEGER NOT NULL, shop TEXT NOT NULL, address TEXT,
        status TEXT NOT NULL, lines TEXT NOT NULL, delivery TEXT NOT NULL, note TEXT, created TEXT NOT NULL, updated TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1,
        packing_at TEXT, packed_at TEXT, delivered_at TEXT, cancelled_at TEXT, cancelled_by TEXT, invoice_id TEXT, invoice_number INTEGER, invoiced_at TEXT);
      CREATE INDEX IF NOT EXISTS shop_orders_created ON shop_orders (created);
      CREATE INDEX IF NOT EXISTS shop_orders_link ON shop_orders (link, created);
      CREATE TABLE IF NOT EXISTS shop_oos (product TEXT PRIMARY KEY, name TEXT NOT NULL, since TEXT NOT NULL);
    `);
  }

  #meta(k) { return this.sql.exec("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v || 0; }
  #bump(k) { this.sql.exec("INSERT INTO meta (k, v) VALUES (?, 1) ON CONFLICT(k) DO UPDATE SET v = v + 1", k); }

  // ── The owner's phone ────────────────────────────────────────────────────────────────────────────────────────────
  claim(setup, device) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const real = this.env.ORDERS_SETUP;
      if (typeof real !== "string" || real.length < 32 || !sameText(setup, real)) return { error: "setup" };
      const setupHash = await sha256Hex(`setup:${setup}`);
      const row = this.sql.exec("SELECT * FROM owner WHERE id = 1").toArray()[0];
      if (row?.setup_hash === setupHash && row.device !== device) return { error: "used" }; // a setup link works once (on one phone)
      const token = randomHex(32);
      this.sql.exec(`INSERT INTO owner (id, token_hash, device, setup_hash, claimed) VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash, device = excluded.device, setup_hash = excluded.setup_hash, claimed = excluded.claimed`,
        await sha256Hex(`owner:${token}`), device, setupHash, new Date().toISOString());
      return { ok: true, token };
    });
  }
  async #owner(token) {
    const row = this.sql.exec("SELECT token_hash FROM owner WHERE id = 1").toArray()[0];
    return Boolean(row?.token_hash && token && sameText(await sha256Hex(`owner:${token}`), row.token_hash));
  }

  #products() {
    const out = new Set(this.sql.exec("SELECT product FROM shop_oos").toArray().map((r) => r.product));
    const all = this.sql.exec("SELECT id, name, unit FROM products").toArray().map((p) => ({ id: p.id, name: p.name, size: "", unit: normalizeUnit(p.unit) }))
      .sort((x, y) => x.name.localeCompare(y.name, "en", { sensitivity: "base", numeric: true }));
    return { ver: `c${this.#meta("catalog")}.${this.#meta("oos")}`, all, list: all.filter((p) => !out.has(p.id)), out };
  }
  #orderRow(id) { return this.sql.exec("SELECT * FROM shop_orders WHERE id = ?", id).toArray()[0] || null; }
  #orderOut(r, who) {
    const lines = JSON.parse(r.lines || "[]").map((l) => ({ id: l.id, name: l.name, size: l.size || "", unit: l.unit || "each", qty: l.qty }));
    const base = { id: r.id, number: r.number, status: r.status, locked: r.status !== "new" || Boolean(r.invoice_id), delivery: r.delivery, note: r.note || "",
      lines, created: r.created, updated: r.updated, rev: r.rev };
    if (who === "shop") return base;
    return { ...base, shop: r.shop, address: r.address || "", link: r.link, packingAt: r.packing_at || null, packedAt: r.packed_at || null,
      deliveredAt: r.delivered_at || null, cancelledAt: r.cancelled_at || null, cancelledBy: r.cancelled_by || null,
      invoiceId: r.invoice_id || null, invoiceNumber: r.invoice_number ?? null, invoicedAt: r.invoiced_at || null };
  }
  #linkOut(l, origin) {
    return { key: l.key, link: `${origin}/o?s=${l.key}`, shop: l.shop, address: l.address || "", created: l.created, passSet: Boolean(l.pass_hash), off: Boolean(l.off), openedAt: l.opened_at || null };
  }

  async ownState(token, origin) {
    if (!(await this.#owner(token))) return { error: "owner" };
    const from = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const orders = this.sql.exec("SELECT * FROM shop_orders WHERE created >= ? OR status IN ('new', 'packing', 'packed') ORDER BY created DESC LIMIT 500", from).toArray().map((o) => this.#orderOut(o, "owner"));
    const links = this.sql.exec("SELECT * FROM shop_links ORDER BY created").toArray().map((l) => this.#linkOut(l, origin));
    const oos = this.sql.exec("SELECT product, name, since FROM shop_oos ORDER BY name COLLATE NOCASE").toArray().map((x) => ({ id: x.product, name: x.name, since: x.since }));
    return { ok: true, on: true, company: COMPANY, warehouse: false, team: false, links, orders, oos, products: this.sql.exec("SELECT COUNT(*) AS n FROM products").one().n };
  }
  /** The owner's phone sends its product list (names and units only: prices never leave the phone). */
  async ownProducts(token, list) {
    if (!(await this.#owner(token))) return { error: "owner" };
    const now = this.sql.exec("SELECT id, name, unit, position FROM products ORDER BY position").toArray();
    const same = now.length === list.length && now.every((p, i) => p.id === list[i].id && p.name === list[i].name && p.unit === list[i].unit);
    if (same) return { ok: true, unchanged: true };
    this.sql.exec("DELETE FROM products");
    list.forEach((p, i) => this.sql.exec("INSERT INTO products (id, name, unit, position) VALUES (?, ?, ?, ?)", p.id, p.name, p.unit, i));
    this.#bump("catalog");
    return { ok: true };
  }
  async ownLink(token, shop, address, origin) {
    if (!(await this.#owner(token))) return { error: "owner" };
    const same = this.sql.exec("SELECT * FROM shop_links").toArray().find((l) => shopKey(l.shop) === shopKey(shop));
    if (same) return { ok: true, existed: true, link: this.#linkOut(same, origin) };
    if (this.sql.exec("SELECT COUNT(*) AS n FROM shop_links").one().n >= 5000) return { error: "limit" };
    const k = randomHex(16);
    this.sql.exec("INSERT INTO shop_links (key, shop, address, created) VALUES (?, ?, ?, ?)", k, shop, address, new Date().toISOString());
    return { ok: true, link: this.#linkOut(this.sql.exec("SELECT * FROM shop_links WHERE key = ?", k).one(), origin) };
  }
  async ownLinkSet(token, linkKey, { off = null, resetPass = false, renew = false }, origin) {
    if (!(await this.#owner(token))) return { error: "owner" };
    const l = this.sql.exec("SELECT * FROM shop_links WHERE key = ?", linkKey).toArray()[0];
    if (!l) return { error: "unknown" };
    if (off !== null) this.sql.exec("UPDATE shop_links SET off = ? WHERE key = ?", off ? 1 : 0, l.key);
    if (resetPass) this.sql.exec("UPDATE shop_links SET pass_salt = NULL, pass_hash = NULL, fails = '[]' WHERE key = ?", l.key);
    let k = l.key;
    if (renew) {
      k = randomHex(16);
      this.sql.exec("UPDATE shop_links SET key = ?, pass_salt = NULL, pass_hash = NULL, fails = '[]', opened_at = NULL WHERE key = ?", k, l.key);
      this.sql.exec("UPDATE shop_orders SET link = ? WHERE link = ?", k, l.key);
    }
    return { ok: true, link: this.#linkOut(this.sql.exec("SELECT * FROM shop_links WHERE key = ?", k).one(), origin) };
  }
  async ownProductsList(token) {
    if (!(await this.#owner(token))) return { error: "owner" };
    const p = this.#products();
    return { ok: true, products: p.all.map((x) => ({ id: x.id, name: x.name, size: "", out: p.out.has(x.id) })) };
  }
  async ownOos(token, productId, out) {
    if (!(await this.#owner(token))) return { error: "owner" };
    const prod = this.#products().all.find((x) => x.id === productId);
    if (out && !prod) return { error: "unknown" };
    if (out) this.sql.exec("INSERT INTO shop_oos (product, name, since) VALUES (?, ?, ?) ON CONFLICT(product) DO NOTHING", prod.id, prod.name, new Date().toISOString());
    else this.sql.exec("DELETE FROM shop_oos WHERE product = ?", productId);
    this.#bump("oos");
    return { ok: true };
  }
  async ownSet(token, id, action, { invoiceId = null, invoiceNumber = null } = {}) {
    if (!(await this.#owner(token))) return { error: "owner" };
    const o = this.#orderRow(id);
    if (!o) return { error: "unknown" };
    const now = new Date().toISOString();
    if (action === "invoiced") {
      if (o.status === "cancelled") return { error: "cancelled", order: this.#orderOut(o, "owner") };
      this.sql.exec("UPDATE shop_orders SET invoice_id = ?, invoice_number = ?, invoiced_at = COALESCE(invoiced_at, ?), updated = ? WHERE id = ?", invoiceId, invoiceNumber, now, now, id);
    } else if (action === "packing") {
      if (o.status !== "new") return { error: "status", order: this.#orderOut(o, "owner") };
      this.sql.exec("UPDATE shop_orders SET status = 'packing', packing_at = ?, updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    } else if (action === "packed") {
      if (!["new", "packing"].includes(o.status)) return { error: "status", order: this.#orderOut(o, "owner") };
      this.sql.exec("UPDATE shop_orders SET status = 'packed', packing_at = COALESCE(packing_at, ?), packed_at = ?, updated = ?, rev = rev + 1 WHERE id = ?", now, now, now, id);
    } else if (action === "delivered") {
      if (o.status === "cancelled") return { error: "cancelled", order: this.#orderOut(o, "owner") };
      if (o.status !== "delivered") this.sql.exec("UPDATE shop_orders SET status = 'delivered', delivered_at = ?, updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    } else if (action === "cancel") {
      if (o.status === "delivered") return { error: "status", order: this.#orderOut(o, "owner") };
      if (o.status !== "cancelled") this.sql.exec("UPDATE shop_orders SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'rep', updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    } else return { error: "bad" };
    return { ok: true, order: this.#orderOut(this.#orderRow(id), "owner") };
  }

  // ── The shop's page ──────────────────────────────────────────────────────────────────────────────────────────────
  #link(key) {
    const link = this.sql.exec("SELECT * FROM shop_links WHERE key = ?", key).toArray()[0];
    if (!link) return { state: "unknown" };
    if (link.off) return { state: "off", company: COMPANY };
    return { link };
  }
  async #pass(link, pass) {
    if (!link.pass_hash) return { error: "nopass" };
    const now = Date.now();
    const fails = JSON.parse(link.fails || "[]").filter((t) => now - t < 15 * 60 * 1000);
    if (fails.length >= 5) return { error: "wait", retryAfter: Math.ceil((15 * 60 * 1000 - (now - fails[0])) / 1000) };
    if (!sameText(await hashPasscode(pass, link.pass_salt), link.pass_hash)) {
      fails.push(now);
      this.sql.exec("UPDATE shop_links SET fails = ? WHERE key = ?", JSON.stringify(fails), link.key);
      return { error: "wrong", left: Math.max(0, 5 - fails.length) };
    }
    if (fails.length) this.sql.exec("UPDATE shop_links SET fails = '[]' WHERE key = ?", link.key);
    return { ok: true };
  }
  shopInfo(key, since = null) {
    const s = this.#link(key);
    if (!s.link) return s;
    const p = this.#products();
    this.sql.exec("UPDATE shop_links SET opened_at = ? WHERE key = ?", new Date().toISOString(), key);
    const base = { state: "ok", company: COMPANY, shop: s.link.shop, passSet: Boolean(s.link.pass_hash), ver: p.ver };
    return since === p.ver ? { ...base, unchanged: true } : { ...base, products: p.list.map((x) => ({ id: x.id, name: x.name, size: x.size, unit: x.unit })) };
  }
  shopSetPass(key, pass) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const s = this.#link(key);
      if (!s.link) return s;
      if (s.link.pass_hash) return { error: "taken" };
      const salt = randomHex(16);
      this.sql.exec("UPDATE shop_links SET pass_salt = ?, pass_hash = ?, fails = '[]' WHERE key = ?", salt, await hashPasscode(pass, salt), key);
      return { ok: true };
    });
  }
  async shopOrders(key, pass) {
    const s = this.#link(key);
    if (!s.link) return s;
    const ok = await this.#pass(s.link, pass);
    if (ok.error) return ok;
    const from = new Date(Date.now() - 60 * 86_400_000).toISOString();
    return { ok: true, orders: this.sql.exec("SELECT * FROM shop_orders WHERE link = ? AND (created >= ? OR status IN ('new', 'packing', 'packed')) ORDER BY created DESC LIMIT 100", key, from)
      .toArray().map((r) => this.#orderOut(r, "shop")) };
  }
  async shopOrder(key, pass, { id = null, lines, delivery, note }) {
    const s = this.#link(key);
    if (!s.link) return s;
    const ok = await this.#pass(s.link, pass);
    if (ok.error) return ok;
    const p = this.#products();
    const byId = new Map(p.all.map((x) => [x.id, x]));
    const out = [], seen = new Set();
    for (const l of lines) {
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      const prod = byId.get(l.id);
      if (!prod) return { error: "gone" };
      if (p.out.has(l.id)) return { error: "oos", name: prod.name };
      out.push({ id: prod.id, name: prod.name, size: "", unit: prod.unit, qty: l.qty });
    }
    if (!out.length) return { error: "empty" };
    const now = new Date().toISOString();
    if (id) {
      const r = this.#orderRow(id);
      if (!r || r.link !== key) return { error: "unknown" };
      if (r.status !== "new" || r.invoice_id) return { error: "locked", order: this.#orderOut(r, "shop") };
      this.sql.exec("UPDATE shop_orders SET lines = ?, delivery = ?, note = ?, updated = ?, rev = rev + 1 WHERE id = ?", JSON.stringify(out), delivery, note, now, id);
      return { ok: true, order: this.#orderOut(this.#orderRow(id), "shop") };
    }
    if (this.sql.exec("SELECT COUNT(*) AS n FROM shop_orders WHERE link = ? AND created >= ?", key, `${todayUTC()}T00:00:00`).one().n >= 30) return { error: "busy-day" };
    const number = (this.sql.exec("SELECT COALESCE(MAX(number), 0) AS n FROM shop_orders").one().n || 0) + 1;
    const oid = `so_${randomHex(8)}`;
    this.sql.exec(`INSERT INTO shop_orders (id, link, number, shop, address, status, lines, delivery, note, created, updated, rev)
      VALUES (?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, 1)`, oid, key, number, s.link.shop, s.link.address || "", JSON.stringify(out), delivery, note, now, now);
    return { ok: true, order: this.#orderOut(this.#orderRow(oid), "shop") };
  }
  async shopCancel(key, pass, id) {
    const s = this.#link(key);
    if (!s.link) return s;
    const ok = await this.#pass(s.link, pass);
    if (ok.error) return ok;
    const r = this.#orderRow(id);
    if (!r || r.link !== key) return { error: "unknown" };
    if (r.status === "cancelled") return { ok: true, order: this.#orderOut(r, "shop") };
    if (r.status !== "new" || r.invoice_id) return { error: "locked", order: this.#orderOut(r, "shop") };
    const now = new Date().toISOString();
    this.sql.exec("UPDATE shop_orders SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'shop', updated = ?, rev = rev + 1 WHERE id = ?", now, now, id);
    return { ok: true, order: this.#orderOut(this.#orderRow(id), "shop") };
  }
}

// ── Routes ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra },
});
const hex32 = (v) => (typeof v === "string" && /^[0-9a-f]{32}$/.test(v) ? v : null);
const oid = (v) => (typeof v === "string" && /^so_[0-9a-f]{16}$/.test(v) ? v : null);
const pid = (v) => (typeof v === "string" && /^[A-Za-z0-9_:.-]{1,80}$/.test(v) ? v : null);
const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

export async function ordersApi(request, env, path) {
  if (request.method !== "POST") return json({ error: "POST only" }, 405);
  if (!env.ORDERS) return json({ error: "Shop orders aren't set up on this server." }, 503);
  const stub = env.ORDERS.get(env.ORDERS.idFromName("main"));
  let body;
  try { const t = await request.text(); if (t.length > 200000) throw new Error("big"); body = JSON.parse(t || "{}"); } catch { return json({ error: "That request was too big or not readable." }, 400); }
  const origin = new URL(request.url).origin;

  if (path === "/api/own/claim") {
    const setup = typeof body.setup === "string" && /^[0-9a-f]{32,128}$/.test(body.setup) ? body.setup : null;
    const device = hex32(body.device);
    if (!setup || !device) return json({ error: "This setup link isn't complete." }, 400);
    const r = await stub.claim(setup, device);
    if (r.error === "used") return json({ error: "This setup link was already used on another phone.", reason: "used" }, 409);
    if (r.error) return json({ error: "This setup link isn't valid.", reason: "setup" }, 403);
    return json(r);
  }
  if (path === "/api/own" || path.startsWith("/api/own/")) {
    const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!/^[0-9a-f]{64}$/.test(token)) return json({ error: "This phone isn't set up for shop orders.", reason: "owner" }, 401);
    let r;
    if (path === "/api/own") r = await stub.ownState(token, origin);
    else if (path === "/api/own/products") {
      if (!Array.isArray(body.products)) return json({ error: "bad request" }, 400);
      const list = [], seen = new Set();
      for (const p of body.products.slice(0, MAX_PRODUCTS)) {
        const id = pid(p?.id), name = txt(p?.name, 60);
        if (!id || !name || seen.has(id)) continue;
        seen.add(id);
        list.push({ id, name, unit: normalizeUnit(p.unit) });
      }
      r = await stub.ownProducts(token, list);
    } else if (path === "/api/own/link") {
      const shop = txt(body.shop, 60), address = txt(body.address, 120);
      if (!shop) return json({ error: "Type the shop's name." }, 400);
      r = await stub.ownLink(token, shop, address, origin);
    } else if (path === "/api/own/link-set") {
      const lk = hex32(body.link);
      if (!lk) return json({ error: "bad request" }, 400);
      r = await stub.ownLinkSet(token, lk, { off: typeof body.off === "boolean" ? body.off : null, resetPass: body.resetPass === true, renew: body.renew === true }, origin);
    } else if (path === "/api/own/stock") r = await stub.ownProductsList(token);
    else if (path === "/api/own/oos") {
      const id = pid(body.id);
      if (!id) return json({ error: "bad request" }, 400);
      r = await stub.ownOos(token, id, Boolean(body.out));
    } else if (path === "/api/own/set") {
      const id = oid(body.id), action = ["invoiced", "packing", "packed", "delivered", "cancel"].includes(body.action) ? body.action : null;
      if (!id || !action) return json({ error: "bad request" }, 400);
      const invoiceId = typeof body.invoiceId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.invoiceId) ? body.invoiceId : null;
      const invoiceNumber = Number.isInteger(body.invoiceNumber) && body.invoiceNumber > 0 ? body.invoiceNumber : null;
      if (action === "invoiced" && !invoiceId) return json({ error: "bad request" }, 400);
      r = await stub.ownSet(token, id, action, { invoiceId, invoiceNumber });
    } else return json({ error: "not found" }, 404);
    if (r.error === "owner") return json({ error: "This phone isn't set up for shop orders.", reason: "owner" }, 401);
    if (r.error === "unknown") return json({ error: "That isn't here any more." }, 404);
    if (r.error === "limit") return json({ error: "You've reached 5,000 shop links." }, 409);
    if (r.error === "cancelled") return json({ error: "This order was cancelled.", order: r.order }, 409);
    if (r.error === "status") return json({ error: "That order has already moved on. It's been refreshed.", order: r.order }, 409);
    if (r.error) return json({ error: "bad request" }, 400);
    return json(r);
  }
  if (path.startsWith("/api/shop/")) {
    const key = hex32(body.s);
    if (!key) return json({ state: "unknown", error: "This order link isn't valid." }, 404);
    const pass = typeof body.pass === "string" && /^\d{4}$/.test(body.pass) ? body.pass : null;
    let r;
    if (path === "/api/shop/info") r = await stub.shopInfo(key, typeof body.since === "string" ? body.since.slice(0, 60) : null);
    else if (path === "/api/shop/password") {
      if (!pass) return json({ error: "The password is 4 numbers." }, 400);
      if (/^(\d)\1{3}$/.test(pass) || ["1234", "4321", "0123", "9876"].includes(pass)) return json({ error: "That password is too easy to guess. Choose 4 other numbers." }, 400);
      r = await stub.shopSetPass(key, pass);
    } else {
      if (!pass) return json({ error: "Type your 4-number ordering password.", reason: "pass" }, 400);
      if (path === "/api/shop/orders") r = await stub.shopOrders(key, pass);
      else if (path === "/api/shop/cancel") { const id = oid(body.id); if (!id) return json({ error: "bad request" }, 400); r = await stub.shopCancel(key, pass, id); }
      else if (path === "/api/shop/order") {
        const id = body.id === undefined || body.id === null ? null : oid(body.id);
        if (body.id && !id) return json({ error: "bad request" }, 400);
        const lines = [];
        for (const l of Array.isArray(body.lines) ? body.lines.slice(0, 400) : []) {
          const p = pid(l?.id), qty = typeof l?.qty === "number" ? l.qty : Number(l?.qty);
          if (!p || !Number.isFinite(qty) || qty <= 0) continue;
          if (qty > 99999) return json({ error: "One of the amounts is too big. Check it and try again." }, 400);
          lines.push({ id: p, qty: Math.round(qty * 100) / 100 });
        }
        if (!lines.length) return json({ error: "Add at least one item and how many." }, 400);
        const delivery = typeof body.delivery === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.delivery) ? body.delivery : null;
        if (!delivery) return json({ error: "Choose the delivery date.", field: "delivery" }, 400);
        if (delivery < addDays(todayUTC(), -1) || delivery > addDays(todayUTC(), 90)) return json({ error: "Choose a delivery date from today, up to 90 days ahead.", field: "delivery" }, 400);
        r = await stub.shopOrder(key, pass, { id, lines, delivery, note: txt(body.note, 200) });
      } else return json({ error: "not found" }, 404);
    }
    if (r.state === "unknown") return json({ state: "unknown", error: "This order link isn't valid. Ask for a new one." }, 404);
    if (r.state === "off") return json({ state: "off", company: r.company, error: "This order link is switched off." }, 403);
    if (r.error === "nopass") return json({ error: "Choose your ordering password first.", reason: "nopass" }, 409);
    if (r.error === "taken") return json({ error: "An ordering password is already set for this shop. Enter it when you send an order.", reason: "taken" }, 409);
    if (r.error === "wait") return json({ error: "Too many wrong passwords. Wait 15 minutes, then try again.", reason: "wait" }, 429, { "Retry-After": String(r.retryAfter) });
    if (r.error === "wrong") return json({ error: `That password isn't right.${r.left ? ` ${r.left} more tr${r.left === 1 ? "y" : "ies"} before a 15-minute wait.` : ""}`, reason: "wrong" }, 401);
    if (r.error === "gone") return json({ error: "An item on your order isn't offered any more. The list has been refreshed: check your order and send it again.", reason: "refresh" }, 409);
    if (r.error === "oos") return json({ error: `${r.name} just went out of stock. Take it off your order and send it again.`, reason: "refresh" }, 409);
    if (r.error === "empty") return json({ error: "Add at least one item and how many." }, 400);
    if (r.error === "locked") return json({ error: r.order?.status === "cancelled" ? "This order was cancelled." : "This order is already being packed, so it can't be changed or cancelled now.", reason: "locked", order: r.order }, 409);
    if (r.error === "busy-day") return json({ error: "This shop has sent a lot of orders today. Please call us." }, 429);
    if (r.error === "unknown") return json({ error: "That order isn't here any more." }, 404);
    if (r.error) return json({ error: "bad request" }, 400);
    return json(r);
  }
  return json({ error: "not found" }, 404);
}

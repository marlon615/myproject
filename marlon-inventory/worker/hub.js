/**
 * InvHub: every store's data (one Durable Object, SQLite). A store is one customer business; it can have many
 * locations (branches). Stock is kept per item per location and only ever changes through a move, each with its
 * source (POS sale, Marlon sale, file import, purchase order, transfer, count adjustment, manual, import) and time.
 *
 * The owner's phone works offline: it sends "ops" (each with its own id, applied once) and pulls everything that
 * changed since its cursor (every changed row gets the store's next sequence number).
 */
import { DurableObject } from "cloudflare:workers";

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
export const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const now = () => new Date().toISOString();
const J = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
const SALE_SOURCES = ["api", "shopify", "square", "lightspeed", "loyverse", "clover", "marlon", "file"];
export const norm = (v) => String(v || "").trim().toLowerCase().replace(/\s+/g, " ");

export class InvHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const q = (s) => ctx.storage.sql.exec(s);
    this.sql = ctx.storage.sql;
    q(`CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_key TEXT NOT NULL UNIQUE, staff_key TEXT NOT NULL UNIQUE,
      owner_off INTEGER NOT NULL DEFAULT 0, staff_off INTEGER NOT NULL DEFAULT 0, paid INTEGER NOT NULL DEFAULT 0, paid_at TEXT, created TEXT NOT NULL, last_at TEXT, seq INTEGER NOT NULL DEFAULT 0)`);
    for (const c of ["api_key TEXT", "settings TEXT NOT NULL DEFAULT '{}'", "secrets TEXT NOT NULL DEFAULT '{}'", "po_no INTEGER NOT NULL DEFAULT 0", "tr_no INTEGER NOT NULL DEFAULT 0",
      "settings_seq INTEGER NOT NULL DEFAULT 0", "v2 INTEGER NOT NULL DEFAULT 0",
      // Linked to a Marlon (invoicing) company: its id and name there, and when (one shared product list; invoices take stock off).
      "marlon_buyer TEXT", "marlon_name TEXT", "marlon_at TEXT"]) { try { q(`ALTER TABLE stores ADD COLUMN ${c}`); } catch { /* there */ } }
    q(`CREATE TABLE IF NOT EXISTS locations (store TEXT, id TEXT, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    q(`CREATE TABLE IF NOT EXISTS items (store TEXT, id TEXT, name TEXT NOT NULL, sku TEXT NOT NULL DEFAULT '', barcode TEXT NOT NULL DEFAULT '', cost INTEGER, price INTEGER, low INTEGER,
      supplier TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    try { q("ALTER TABLE items ADD COLUMN unit TEXT NOT NULL DEFAULT 'each'"); } catch { /* there */ } // the selling unit Marlon invoices use
    q("CREATE INDEX IF NOT EXISTS items_seq ON items (store, seq)"); q("CREATE INDEX IF NOT EXISTS items_bc ON items (store, barcode)"); q("CREATE INDEX IF NOT EXISTS items_sku ON items (store, sku)");
    q("CREATE INDEX IF NOT EXISTS items_name ON items (store, name COLLATE NOCASE)");
    q(`CREATE TABLE IF NOT EXISTS stock (store TEXT, item TEXT, loc TEXT, qty REAL NOT NULL DEFAULT 0, seq INTEGER NOT NULL, PRIMARY KEY (store, item, loc))`);
    q("CREATE INDEX IF NOT EXISTS stock_seq ON stock (store, seq)");
    q(`CREATE TABLE IF NOT EXISTS mv (n INTEGER PRIMARY KEY AUTOINCREMENT, store TEXT NOT NULL, item TEXT NOT NULL, loc TEXT NOT NULL, delta REAL NOT NULL, source TEXT NOT NULL,
      ref TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, cost INTEGER, price INTEGER)`);
    q("CREATE INDEX IF NOT EXISTS mv_store ON mv (store, n)"); q("CREATE INDEX IF NOT EXISTS mv_item ON mv (store, item, n)"); q("CREATE INDEX IF NOT EXISTS mv_at ON mv (store, at)");
    q(`CREATE TABLE IF NOT EXISTS suppliers (store TEXT, id TEXT, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
      archived INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    q(`CREATE TABLE IF NOT EXISTS pos (store TEXT, id TEXT, number INTEGER, supplier TEXT NOT NULL, loc TEXT NOT NULL, status TEXT NOT NULL, lines TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
      created TEXT NOT NULL, updated TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    q(`CREATE TABLE IF NOT EXISTS transfers (store TEXT, id TEXT, number INTEGER, src TEXT NOT NULL, dst TEXT NOT NULL, status TEXT NOT NULL, lines TEXT NOT NULL,
      created TEXT NOT NULL, updated TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    q(`CREATE TABLE IF NOT EXISTS counts (store TEXT, id TEXT, loc TEXT NOT NULL, lines TEXT NOT NULL, at TEXT NOT NULL, shrink_units REAL NOT NULL, shrink_cost INTEGER NOT NULL, PRIMARY KEY (store, id))`);
    q(`CREATE TABLE IF NOT EXISTS sales (store TEXT, source TEXT, ext TEXT, applied TEXT NOT NULL, loc TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (store, source, ext))`);
    q(`CREATE TABLE IF NOT EXISTS aliases (store TEXT, akey TEXT, item TEXT NOT NULL, PRIMARY KEY (store, akey))`);
    q(`CREATE TABLE IF NOT EXISTS unmatched (store TEXT, akey TEXT, source TEXT, label TEXT NOT NULL, loc TEXT NOT NULL, qty REAL NOT NULL, last_at TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (store, akey, source, loc))`);
    q(`CREATE TABLE IF NOT EXISTS ops_seen (store TEXT, id TEXT, PRIMARY KEY (store, id))`);
    q(`CREATE TABLE IF NOT EXISTS hooklog (store TEXT, n INTEGER, at TEXT, source TEXT, result TEXT, PRIMARY KEY (store, n))`);
  }

  // ── Basics ───────────────────────────────────────────────────────────────────────────────────────────────────
  #one(sql, ...a) { return this.sql.exec(sql, ...a).toArray()[0] || null; }
  #all(sql, ...a) { return this.sql.exec(sql, ...a).toArray(); }
  #store(id) { return this.#one("SELECT * FROM stores WHERE id = ?", id); }
  #seq(store) { return this.#one("UPDATE stores SET seq = seq + 1 WHERE id = ? RETURNING seq", store).seq; }
  #settings(s) { return { salesLoc: "", checkout: "", ...J(s.settings, {}) }; }
  /** A store made before version 2 gets its first location, its API key, and its old items moved over (once). */
  #ensure(s) {
    if (s.v2) return s;
    const loc = "l_" + randomHex(6);
    this.sql.exec("INSERT INTO locations (store, id, name, seq) VALUES (?, ?, ?, ?)", s.id, loc, s.name, this.#seq(s.id));
    let old = [];
    try { old = this.#all("SELECT * FROM products WHERE store = ? AND archived = 0", s.id); } catch { /* no old table */ }
    for (const p of old) {
      this.sql.exec("INSERT OR IGNORE INTO items (store, id, name, barcode, price, low, updated, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", s.id, p.id, p.name, p.barcode || "", p.price_cents, p.low, now(), this.#seq(s.id));
      if (p.count) this.#move(s.id, p.id, loc, p.count, "import", "Moved from the first version");
    }
    this.sql.exec("UPDATE stores SET v2 = 1, api_key = COALESCE(api_key, ?), settings = ? WHERE id = ?", randomHex(16), JSON.stringify({ ...this.#settings(s), salesLoc: loc }), s.id);
    return this.#store(s.id);
  }
  #auth(key) {
    let s = this.#one("SELECT * FROM stores WHERE owner_key = ?", key);
    if (!s) return { error: "unknown" };
    if (s.owner_off) return { error: "off" };
    if (!s.paid) return { error: "unpaid" };
    s = this.#ensure(s);
    this.sql.exec("UPDATE stores SET last_at = ? WHERE id = ?", now(), s.id);
    return { store: s };
  }
  #byApiKey(apiKey) {
    let s = this.#one("SELECT * FROM stores WHERE api_key = ?", apiKey);
    if (!s || s.owner_off || !s.paid) return null;
    return this.#ensure(s);
  }
  #locs(store) { return this.#all("SELECT id, name FROM locations WHERE store = ? AND archived = 0 ORDER BY rowid", store); }
  #item(store, id) { return this.#one("SELECT * FROM items WHERE store = ? AND id = ?", store, id); }

  /** One stock change: the move (with the item's cost and price at that moment, for the money reports) and the new level. */
  #move(store, item, loc, delta, source, ref, { at = now(), price = null } = {}) {
    if (!delta) return;
    const it = this.#item(store, item);
    this.sql.exec("INSERT INTO mv (store, item, loc, delta, source, ref, at, cost, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", store, item, loc, delta, source, String(ref).slice(0, 160), at, it?.cost ?? null, price ?? it?.price ?? null);
    this.sql.exec(`INSERT INTO stock (store, item, loc, qty, seq) VALUES (?, ?, ?, ?, ?) ON CONFLICT(store, item, loc) DO UPDATE SET qty = qty + excluded.qty, seq = excluded.seq`,
      store, item, loc, delta, this.#seq(store));
  }
  #qty(store, item, loc) { return this.#one("SELECT qty FROM stock WHERE store = ? AND item = ? AND loc = ?", store, item, loc)?.qty || 0; }

  // ── Opening and syncing the owner's phone ─────────────────────────────────────────────────────────────────────
  open(key) {
    const a = this.#auth(key);
    return a.error ? { ok: false, reason: a.error } : { ok: true, store: { name: a.store.name } };
  }
  sync(key, ops, cursor) {
    const a = this.#auth(key);
    if (a.error) return { error: a.error };
    const store = a.store.id, done = [], failed = [];
    for (const op of ops) {
      if (this.#one("SELECT 1 AS x FROM ops_seen WHERE store = ? AND id = ?", store, op.id)) { done.push(op.id); continue; }
      let r;
      try { r = this.#op(store, op); } catch (e) { r = { error: String(e?.message || e).slice(0, 120) }; }
      if (r?.error) failed.push({ id: op.id, error: r.error }); else done.push(op.id);
      this.sql.exec("INSERT OR IGNORE INTO ops_seen (store, id) VALUES (?, ?)", store, op.id);
    }
    const since = Number.isInteger(cursor) && cursor >= 0 ? cursor : 0, s = this.#store(store), top = s.seq, upto = Math.min(top, since + 5000);
    const w = (t, cols = "*") => this.#all(`SELECT ${cols} FROM ${t} WHERE store = ? AND seq > ? AND seq <= ? ORDER BY seq`, store, since, upto);
    const changes = {
      items: w("items").map((r) => ({ id: r.id, name: r.name, sku: r.sku, barcode: r.barcode, cost: r.cost, price: r.price, low: r.low, supplier: r.supplier, archived: Boolean(r.archived) })),
      stock: w("stock").map((r) => ({ item: r.item, loc: r.loc, qty: r.qty })),
      locations: w("locations").map((r) => ({ id: r.id, name: r.name, archived: Boolean(r.archived) })),
      suppliers: w("suppliers").map((r) => ({ id: r.id, name: r.name, phone: r.phone, email: r.email, notes: r.notes, archived: Boolean(r.archived) })),
      pos: w("pos").map((r) => ({ id: r.id, number: r.number, supplier: r.supplier, loc: r.loc, status: r.status, lines: J(r.lines, []), note: r.note, created: r.created, updated: r.updated })),
      transfers: w("transfers").map((r) => ({ id: r.id, number: r.number, src: r.src, dst: r.dst, status: r.status, lines: J(r.lines, []), created: r.created, updated: r.updated })),
      unmatched: w("unmatched").map((r) => ({ akey: r.akey, source: r.source, label: r.label, loc: r.loc, qty: r.qty, lastAt: r.last_at })),
    };
    const settings = !since || s.settings_seq > since ? this.#settings(s) : undefined;
    return { ok: true, store: { name: s.name }, done, failed, cursor: upto, more: upto < top, changes, settings };
  }

  /** One change from the owner's phone. Each is applied once (by its id). */
  #op(store, op) {
    const d = op.data || {}, at = op.at || now(), locOk = (id) => this.#one("SELECT 1 AS x FROM locations WHERE store = ? AND id = ?", store, id);
    switch (op.type) {
      case "item.save": {
        const cur = this.#item(store, d.id);
        if (!cur && !d.name) return { error: "no name" };
        const v = { name: d.name ?? cur?.name, sku: d.sku ?? cur?.sku ?? "", barcode: d.barcode ?? cur?.barcode ?? "", cost: d.cost !== undefined ? d.cost : cur?.cost ?? null,
          price: d.price !== undefined ? d.price : cur?.price ?? null, low: d.low !== undefined ? d.low : cur?.low ?? null, supplier: d.supplier ?? cur?.supplier ?? "", archived: d.archived !== undefined ? (d.archived ? 1 : 0) : cur?.archived ?? 0 };
        if (v.barcode) for (const o of this.#all("SELECT id FROM items WHERE store = ? AND barcode = ? AND id != ?", store, v.barcode, d.id)) // a barcode belongs to one item
          this.sql.exec("UPDATE items SET barcode = '', seq = ? WHERE store = ? AND id = ?", this.#seq(store), store, o.id);
        this.sql.exec(`INSERT INTO items (store, id, name, sku, barcode, cost, price, low, supplier, archived, updated, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(store, id) DO UPDATE SET name = excluded.name, sku = excluded.sku, barcode = excluded.barcode, cost = excluded.cost, price = excluded.price, low = excluded.low,
          supplier = excluded.supplier, archived = excluded.archived, updated = excluded.updated, seq = excluded.seq`,
          store, d.id, v.name, v.sku, v.barcode, v.cost, v.price, v.low, v.supplier, v.archived, now(), this.#seq(store));
        if (!cur && d.qty > 0 && locOk(d.loc)) this.#move(store, d.id, d.loc, d.qty, "manual", "New item", { at });
        return {};
      }
      case "stock.adjust": {
        if (!this.#item(store, d.item) || !locOk(d.loc) || !d.delta) return { error: "unknown item or location" };
        this.#move(store, d.item, d.loc, d.delta, "manual", d.reason || (d.delta > 0 ? "Stock in" : "Stock out"), { at });
        return {};
      }
      case "count.commit": {
        if (!locOk(d.loc)) return { error: "unknown location" };
        let units = 0, cost = 0;
        for (const l of d.lines) {
          const it = this.#item(store, l.item); if (!it) continue;
          const diff = l.counted - l.expected; // against what the phone expected at the moment of counting (sales since then still count)
          if (diff) this.#move(store, l.item, d.loc, diff, "count", diff < 0 ? `Count: ${-diff} missing` : `Count: ${diff} extra`, { at });
          if (diff < 0) { units += -diff; cost += -diff * (it.cost || 0); }
        }
        this.sql.exec("INSERT OR IGNORE INTO counts (store, id, loc, lines, at, shrink_units, shrink_cost) VALUES (?, ?, ?, ?, ?, ?, ?)", store, op.id, d.loc, JSON.stringify(d.lines), at, units, Math.round(cost));
        return {};
      }
      case "supplier.save": {
        const cur = this.#one("SELECT * FROM suppliers WHERE store = ? AND id = ?", store, d.id);
        const v = { name: d.name ?? cur?.name, phone: d.phone ?? cur?.phone ?? "", email: d.email ?? cur?.email ?? "", notes: d.notes ?? cur?.notes ?? "", archived: d.archived !== undefined ? (d.archived ? 1 : 0) : cur?.archived ?? 0 };
        if (!v.name) return { error: "no name" };
        this.sql.exec(`INSERT INTO suppliers (store, id, name, phone, email, notes, archived, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(store, id) DO UPDATE SET
          name = excluded.name, phone = excluded.phone, email = excluded.email, notes = excluded.notes, archived = excluded.archived, seq = excluded.seq`, store, d.id, v.name, v.phone, v.email, v.notes, v.archived, this.#seq(store));
        return {};
      }
      case "location.save": {
        const cur = this.#one("SELECT * FROM locations WHERE store = ? AND id = ?", store, d.id);
        if (!cur && !d.name) return { error: "no name" };
        if (d.archived && this.#locs(store).length <= 1) return { error: "A store needs at least one location." };
        this.sql.exec(`INSERT INTO locations (store, id, name, archived, seq) VALUES (?, ?, ?, ?, ?) ON CONFLICT(store, id) DO UPDATE SET name = excluded.name, archived = excluded.archived, seq = excluded.seq`,
          store, d.id, d.name ?? cur.name, d.archived ? 1 : 0, this.#seq(store));
        return {};
      }
      case "settings.save": {
        const s = this.#store(store), cur = this.#settings(s);
        const next = { ...cur, ...(d.checkout !== undefined ? { checkout: String(d.checkout).slice(0, 20) } : {}), ...(d.salesLoc && locOk(d.salesLoc) ? { salesLoc: d.salesLoc } : {}) };
        this.sql.exec("UPDATE stores SET settings = ?, settings_seq = ? WHERE id = ?", JSON.stringify(next), this.#seq(store), store);
        return {};
      }
      case "po.save": {
        const cur = this.#one("SELECT * FROM pos WHERE store = ? AND id = ?", store, d.id);
        if (cur && ["received", "cancelled"].includes(cur.status)) return { error: "This order is closed." };
        const lines = (d.lines || []).filter((l) => this.#item(store, l.item) && l.qty > 0).map((l) => ({ item: l.item, qty: l.qty, cost: l.cost ?? null, received: cur ? (J(cur.lines, []).find((x) => x.item === l.item)?.received || 0) : 0 }));
        if (!d.supplier || !locOk(d.loc)) return { error: "Choose a supplier and a location." };
        const status = ["draft", "sent", "cancelled"].includes(d.status) ? d.status : cur?.status || "draft";
        const number = cur?.number || this.#one("UPDATE stores SET po_no = po_no + 1 WHERE id = ? RETURNING po_no", store).po_no;
        this.sql.exec(`INSERT INTO pos (store, id, number, supplier, loc, status, lines, note, created, updated, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(store, id) DO UPDATE SET
          supplier = excluded.supplier, loc = excluded.loc, status = excluded.status, lines = excluded.lines, note = excluded.note, updated = excluded.updated, seq = excluded.seq`,
          store, d.id, number, d.supplier, d.loc, status, JSON.stringify(lines), String(d.note || "").slice(0, 500), cur?.created || at, now(), this.#seq(store));
        return {};
      }
      case "po.receive": {
        const po = this.#one("SELECT * FROM pos WHERE store = ? AND id = ?", store, d.po);
        if (!po || ["received", "cancelled"].includes(po.status)) return { error: "This order can't be received." };
        const lines = J(po.lines, []);
        for (const r of d.lines || []) {
          const l = lines.find((x) => x.item === r.item); if (!l || !(r.qty > 0)) continue;
          l.received = (l.received || 0) + r.qty;
          if (l.cost != null) this.sql.exec("UPDATE items SET cost = ?, seq = ? WHERE store = ? AND id = ?", l.cost, this.#seq(store), store, l.item); // latest cost price
          this.#move(store, l.item, po.loc, r.qty, "po", `PO-${String(po.number).padStart(4, "0")} received`, { at });
        }
        const status = lines.every((l) => (l.received || 0) >= l.qty) ? "received" : lines.some((l) => l.received) ? "partial" : po.status;
        this.sql.exec("UPDATE pos SET lines = ?, status = ?, updated = ?, seq = ? WHERE store = ? AND id = ?", JSON.stringify(lines), status, now(), this.#seq(store), store, po.id);
        return {};
      }
      case "transfer.send": {
        if (!locOk(d.src) || !locOk(d.dst) || d.src === d.dst) return { error: "Choose two different locations." };
        const lines = (d.lines || []).filter((l) => this.#item(store, l.item) && l.qty > 0).map((l) => ({ item: l.item, qty: l.qty, received: 0 }));
        if (!lines.length) return { error: "No items." };
        const number = this.#one("UPDATE stores SET tr_no = tr_no + 1 WHERE id = ? RETURNING tr_no", store).tr_no;
        const names = Object.fromEntries(this.#locs(store).map((l) => [l.id, l.name]));
        for (const l of lines) this.#move(store, l.item, d.src, -l.qty, "transfer", `Transfer ${number} sent to ${names[d.dst]}`, { at });
        this.sql.exec("INSERT INTO transfers (store, id, number, src, dst, status, lines, created, updated, seq) VALUES (?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?)",
          store, d.id, number, d.src, d.dst, JSON.stringify(lines), at, now(), this.#seq(store));
        return {};
      }
      case "transfer.receive": {
        const t = this.#one("SELECT * FROM transfers WHERE store = ? AND id = ?", store, d.id);
        if (!t || t.status === "received") return { error: "Already received." };
        const lines = J(t.lines, []), names = Object.fromEntries(this.#locs(store).map((l) => [l.id, l.name]));
        for (const r of d.lines || []) {
          const l = lines.find((x) => x.item === r.item); if (!l || !(r.qty > 0)) continue;
          const q = Math.min(r.qty, l.qty - (l.received || 0)); if (q <= 0) continue;
          l.received = (l.received || 0) + q;
          this.#move(store, l.item, t.dst, q, "transfer", `Transfer ${t.number} received from ${names[t.src]}`, { at });
        }
        const status = lines.every((l) => (l.received || 0) >= l.qty) ? "received" : "partial";
        this.sql.exec("UPDATE transfers SET lines = ?, status = ?, updated = ?, seq = ? WHERE store = ? AND id = ?", JSON.stringify(lines), status, now(), this.#seq(store), store, t.id);
        return {};
      }
      case "unmatched.link": {
        if (!this.#item(store, d.item)) return { error: "unknown item" };
        this.sql.exec("INSERT INTO aliases (store, akey, item) VALUES (?, ?, ?) ON CONFLICT(store, akey) DO UPDATE SET item = excluded.item", store, d.akey, d.item);
        for (const u of this.#all("SELECT * FROM unmatched WHERE store = ? AND akey = ? AND qty != 0", store, d.akey)) {
          this.#move(store, d.item, u.loc, -u.qty, u.source, `${u.label}: sales before it was linked`, { at });
          this.sql.exec("UPDATE unmatched SET qty = 0, seq = ? WHERE store = ? AND akey = ? AND source = ? AND loc = ?", this.#seq(store), store, u.akey, u.source, u.loc);
        }
        return {};
      }
      case "file.import": {
        return this.#applySale(store, "file", d.sale, d.loc);
      }
      default: return { error: "unknown change" };
    }
  }

  // ── Sales from checkouts ──────────────────────────────────────────────────────────────────────────────────────
  /** Which item a sale line is: an alias the owner linked, the barcode, the SKU, then the exact name. */
  #match(store, l) {
    if (l.item) { const r = this.#one("SELECT id FROM items WHERE store = ? AND id = ?", store, l.item); if (r) return { item: r.id }; } // a linked Marlon product is the item itself
    const keys = [l.key, l.barcode && `bc:${l.barcode}`, l.sku && `sku:${norm(l.sku)}`, l.name && `name:${norm(l.name)}`].filter(Boolean);
    for (const k of keys) { const a = this.#one("SELECT item FROM aliases WHERE store = ? AND akey = ?", store, k); if (a && this.#item(store, a.item)) return { item: a.item }; }
    if (l.barcode) { const r = this.#one("SELECT id FROM items WHERE store = ? AND barcode = ? AND archived = 0", store, l.barcode); if (r) return { item: r.id }; }
    if (l.sku) { const r = this.#one("SELECT id FROM items WHERE store = ? AND sku = ? COLLATE NOCASE AND archived = 0 AND sku != ''", store, l.sku); if (r) return { item: r.id }; }
    if (l.name) { const r = this.#one("SELECT id FROM items WHERE store = ? AND name = ? COLLATE NOCASE AND archived = 0", store, l.name.trim()); if (r) return { item: r.id }; }
    return { akey: keys[0], label: l.name || l.sku || l.barcode || l.key };
  }
  /** A sale (or refund) from a checkout. The same sale id sent again only applies what changed since. */
  #applySale(store, source, sale, locHint = "") {
    if (sale.skip) return { ok: true, skipped: true };
    const s = this.#store(store), st = this.#settings(s), locs = this.#locs(store);
    const prev = this.#one("SELECT * FROM sales WHERE store = ? AND source = ? AND ext = ?", store, source, sale.ext);
    const loc = prev?.loc || locs.find((l) => l.id === locHint || l.id === sale.location || norm(l.name) === norm(sale.location))?.id || st.salesLoc || locs[0]?.id;
    const sign = sale.type === "refund" ? -1 : 1, next = {}, prices = {}, labels = {};
    for (const l of sale.lines) {
      const m = this.#match(store, l), k = m.item ? `i:${m.item}` : `u:${m.akey}`;
      next[k] = (next[k] || 0) + sign * l.qty;
      if (m.item && l.priceCents != null) prices[m.item] = l.priceCents;
      if (!m.item) labels[k] = m.label;
    }
    const old = J(prev?.applied, {});
    let matched = 0, unmatched = 0;
    for (const k of new Set([...Object.keys(old), ...Object.keys(next)])) {
      const diff = (next[k] || 0) - (old[k] || 0);
      if (!diff) continue;
      if (k.startsWith("i:")) { const item = k.slice(2); if (this.#item(store, item)) { this.#move(store, item, loc, -diff, source, sale.ref, { at: sale.at, price: prices[item] }); matched++; } }
      else {
        const akey = k.slice(2);
        this.sql.exec(`INSERT INTO unmatched (store, akey, source, label, loc, qty, last_at, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(store, akey, source, loc) DO UPDATE SET
          qty = qty + excluded.qty, label = excluded.label, last_at = excluded.last_at, seq = excluded.seq`, store, akey, source, String(labels[k] || akey.replace(/^\w+:/, "")).slice(0, 120), loc, diff, now(), this.#seq(store));
        unmatched++;
      }
    }
    this.sql.exec("INSERT INTO sales (store, source, ext, applied, loc, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(store, source, ext) DO UPDATE SET applied = excluded.applied, at = excluded.at",
      store, source, sale.ext, JSON.stringify(next), loc, sale.at);
    return { ok: true, matched, unmatched };
  }
  /** A checkout (API, POS webhook, Marlon) sends sales with the store's API key. */
  sale(apiKey, source, sales, note = "") {
    const s = this.#byApiKey(apiKey);
    if (!s) return { error: "unknown" };
    const out = sales.map((x) => this.#applySale(s.id, source, x));
    const n = (this.#one("SELECT MAX(n) AS n FROM hooklog WHERE store = ?", s.id)?.n || 0) + 1;
    this.sql.exec("INSERT INTO hooklog (store, n, at, source, result) VALUES (?, ?, ?, ?, ?)", s.id, n, now(), source, (note || `${sales.length} sale(s): ${out.reduce((a, r) => a + (r.matched || 0), 0)} lines matched, ${out.reduce((a, r) => a + (r.unmatched || 0), 0)} unmatched`).slice(0, 200));
    this.sql.exec("DELETE FROM hooklog WHERE store = ? AND n <= ?", s.id, n - 50);
    return { ok: true, results: out };
  }
  /** Where a checkout connection reads its saved keys (index.js decrypts). */
  secretsFor(apiKey) { const s = this.#byApiKey(apiKey); return s ? { store: s.id, secrets: J(s.secrets, {}) } : null; }
  hookNote(apiKey, source, note) { const s = this.#byApiKey(apiKey); if (s) this.sale(apiKey, source, [], note); }

  // ── Linked Marlon invoicing (Worker to Worker, see index.js InvLink): one product list, invoices take stock off ──
  /** The store, only while it is linked to exactly this Marlon company (and active). */
  #linked(storeId, buyerId) {
    let s = this.#store(storeId);
    if (!s || !buyerId || s.marlon_buyer !== buyerId || s.owner_off || !s.paid) return null;
    return this.#ensure(s);
  }
  #salesLoc(s) { const st = this.#settings(s), locs = this.#locs(s.id); return locs.find((l) => l.id === st.salesLoc)?.id || locs[0]?.id; }
  /** The shared product list with each item's stock at the location Marlon sells from. `version` changes with any change. */
  linkProducts(storeId, buyerId, since = null) {
    const s = this.#linked(storeId, buyerId);
    if (!s) return { error: "notlinked" };
    if (since !== null && Number(since) === s.seq) return { ok: true, version: s.seq, unchanged: true };
    const loc = this.#salesLoc(s);
    const qty = new Map(this.#all("SELECT item, qty FROM stock WHERE store = ? AND loc = ?", s.id, loc).map((r) => [r.item, r.qty]));
    const products = this.#all("SELECT id, name, sku, barcode, price, unit FROM items WHERE store = ? AND archived = 0 ORDER BY name COLLATE NOCASE", s.id)
      .map((i) => ({ id: i.id, name: i.name, sku: i.sku, barcode: i.barcode, priceCents: i.price, unit: i.unit || "each", stock: qty.get(i.id) || 0 }));
    return { ok: true, version: s.seq, store: s.name, location: this.#locs(s.id).find((l) => l.id === loc)?.name || "", products };
  }
  /** A product added or changed in Marlon: saved in the store's list (the same item the Inventory app shows). */
  linkSave(storeId, buyerId, p) {
    const s = this.#linked(storeId, buyerId);
    if (!s) return { error: "notlinked" };
    const cur = p.id ? this.#item(s.id, p.id) : null;
    if (p.id && (!cur || cur.archived)) return { error: "unknown" };
    if (this.#one("SELECT id FROM items WHERE store = ? AND archived = 0 AND id != ? AND name = ? COLLATE NOCASE", s.id, p.id || "", p.name.trim())) return { error: "duplicate" };
    const id = cur?.id || "p_" + randomHex(8), barcode = p.barcode !== undefined ? p.barcode : cur?.barcode || "";
    if (barcode) for (const o of this.#all("SELECT id FROM items WHERE store = ? AND barcode = ? AND id != ?", s.id, barcode, id)) // a barcode belongs to one item
      this.sql.exec("UPDATE items SET barcode = '', seq = ? WHERE store = ? AND id = ?", this.#seq(s.id), s.id, o.id);
    this.sql.exec(`INSERT INTO items (store, id, name, barcode, price, unit, updated, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(store, id) DO UPDATE SET
      name = excluded.name, barcode = excluded.barcode, price = excluded.price, unit = excluded.unit, updated = excluded.updated, seq = excluded.seq`,
      s.id, id, p.name.trim(), barcode, p.priceCents ?? null, p.unit || "each", now(), this.#seq(s.id));
    return { ok: true, id };
  }
  /** A product removed in Marlon: archived in Inventory (its stock history is kept). */
  linkDelete(storeId, buyerId, id) {
    const s = this.#linked(storeId, buyerId);
    if (!s) return { error: "notlinked" };
    if (!this.#item(s.id, id)) return { error: "unknown" };
    this.sql.exec("UPDATE items SET archived = 1, updated = ?, seq = ? WHERE store = ? AND id = ?", now(), this.#seq(s.id), s.id, id);
    return { ok: true };
  }
  /** A Marlon invoice (new, edited or deleted): only the difference from last time changes stock. */
  linkSale(storeId, buyerId, sales) {
    const s = this.#linked(storeId, buyerId);
    if (!s) return { error: "notlinked" };
    const out = sales.map((x) => this.#applySale(s.id, "marlon", x, this.#salesLoc(s)));
    const n = (this.#one("SELECT MAX(n) AS n FROM hooklog WHERE store = ?", s.id)?.n || 0) + 1;
    this.sql.exec("INSERT INTO hooklog (store, n, at, source, result) VALUES (?, ?, ?, ?, ?)", s.id, n, now(), "marlon",
      `Linked Marlon: ${sales.length} invoice(s), ${out.reduce((a, r) => a + (r.matched || 0), 0)} lines matched, ${out.reduce((a, r) => a + (r.unmatched || 0), 0)} unmatched`);
    this.sql.exec("DELETE FROM hooklog WHERE store = ? AND n <= ?", s.id, n - 50);
    return { ok: true, results: out };
  }
  /** Marlon products merged into the store's list without duplicates: the same name (any case or spacing) or the same
   *  barcode is the same product; it keeps its own details and only an empty price or barcode is filled in. */
  linkMerge(storeId, buyerId, list) {
    const s = this.#linked(storeId, buyerId);
    if (!s) return { error: "notlinked" };
    const rows = this.#all("SELECT id, name, barcode, price FROM items WHERE store = ? AND archived = 0", s.id);
    const byName = new Map(rows.map((r) => [norm(r.name), r])), byBc = new Map(rows.filter((r) => r.barcode).map((r) => [r.barcode, r]));
    let added = 0, matched = 0;
    for (const p of list) {
      const name = String(p.name || "").replace(/\s+/g, " ").trim();
      if (!name) continue;
      const hit = byName.get(norm(name)) || (p.barcode && byBc.get(p.barcode));
      if (hit) {
        matched++;
        const fillPrice = hit.price == null && p.priceCents != null, fillBc = !hit.barcode && p.barcode && !byBc.has(p.barcode);
        if (fillPrice || fillBc) {
          this.sql.exec("UPDATE items SET price = ?, barcode = ?, updated = ?, seq = ? WHERE store = ? AND id = ?", fillPrice ? p.priceCents : hit.price, fillBc ? p.barcode : hit.barcode, now(), this.#seq(s.id), s.id, hit.id);
          if (fillPrice) hit.price = p.priceCents; if (fillBc) { hit.barcode = p.barcode; byBc.set(p.barcode, hit); }
        }
        continue;
      }
      const r = { id: "p_" + randomHex(8), name, barcode: p.barcode && !byBc.has(p.barcode) ? p.barcode : "", price: p.priceCents ?? null };
      this.sql.exec("INSERT INTO items (store, id, name, barcode, price, unit, updated, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", s.id, r.id, r.name, r.barcode, r.price, p.unit || "each", now(), this.#seq(s.id));
      byName.set(norm(name), r); if (r.barcode) byBc.set(r.barcode, r);
      added++;
    }
    return { ok: true, added, matched };
  }

  // ── Owner-only, online: connections, history, reports ───────────────────────────────────────────────────────
  conn(key, change) {
    const a = this.#auth(key);
    if (a.error) return { error: a.error };
    let s = a.store;
    if (change?.newApiKey) this.sql.exec("UPDATE stores SET api_key = ? WHERE id = ?", randomHex(16), s.id);
    if (change?.secrets) this.sql.exec("UPDATE stores SET secrets = ? WHERE id = ?", JSON.stringify({ ...J(s.secrets, {}), ...change.secrets }), s.id);
    s = this.#store(s.id);
    const sec = J(s.secrets, {});
    return { ok: true, apiKey: s.api_key, saved: Object.fromEntries(Object.entries(sec).filter(([, v]) => v).map(([k]) => [k, true])), cloverCode: sec.cloverCode || null,
      log: this.#all("SELECT at, source, result FROM hooklog WHERE store = ? ORDER BY n DESC LIMIT 15", s.id) };
  }
  history(key, f = {}) {
    const a = this.#auth(key);
    if (a.error) return { error: a.error };
    const where = ["m.store = ?"], args = [a.store.id];
    if (f.item) { where.push("m.item = ?"); args.push(f.item); }
    if (f.loc) { where.push("m.loc = ?"); args.push(f.loc); }
    if (f.source) { if (f.source === "sales") where.push(`m.source IN (${SALE_SOURCES.map(() => "?").join(",")})`), args.push(...SALE_SOURCES); else { where.push("m.source = ?"); args.push(f.source); } }
    if (Number.isInteger(f.before)) { where.push("m.n < ?"); args.push(f.before); }
    const rows = this.#all(`SELECT m.n, m.item, i.name, m.loc, m.delta, m.source, m.ref, m.at FROM mv m LEFT JOIN items i ON i.store = m.store AND i.id = m.item
      WHERE ${where.join(" AND ")} ORDER BY m.n DESC LIMIT 100`, ...args);
    return { ok: true, rows, more: rows.length === 100 };
  }
  report(key, { from, to, loc, idleDays = 30 }) {
    const a = this.#auth(key);
    if (a.error) return { error: a.error };
    const store = a.store.id, lf = loc ? " AND loc = ?" : "", la = loc ? [loc] : [];
    const ph = SALE_SOURCES.map(() => "?").join(",");
    const sold = Object.fromEntries(this.#all(`SELECT item, -SUM(delta) AS units, SUM(-delta * COALESCE(price, 0)) AS revenue, SUM(-delta * COALESCE(cost, 0)) AS cogs FROM mv
      WHERE store = ? AND source IN (${ph}) AND at >= ? AND at < ?${lf} GROUP BY item`, store, ...SALE_SOURCES, from, to, ...la).map((r) => [r.item, r]));
    const shrink = this.#one(`SELECT COALESCE(-SUM(delta), 0) AS units, COALESCE(SUM(-delta * COALESCE(cost, 0)), 0) AS cost FROM mv WHERE store = ? AND source = 'count' AND delta < 0 AND at >= ? AND at < ?${lf}`, store, from, to, ...la);
    const idleSince = new Date(Date.now() - idleDays * 864e5).toISOString();
    const lastSale = Object.fromEntries(this.#all(`SELECT item, MAX(at) AS t FROM mv WHERE store = ? AND source IN (${ph})${lf} GROUP BY item`, store, ...SALE_SOURCES, ...la).map((r) => [r.item, r.t]));
    const onHand = Object.fromEntries(this.#all(`SELECT item, SUM(qty) AS q FROM stock WHERE store = ?${lf} GROUP BY item`, store, ...la).map((r) => [r.item, r.q]));
    const items = this.#all("SELECT id, name, sku, cost, price FROM items WHERE store = ? AND archived = 0 ORDER BY name COLLATE NOCASE", store).map((i) => {
      const s = sold[i.id] || { units: 0, revenue: 0, cogs: 0 }, q = onHand[i.id] || 0;
      return { id: i.id, name: i.name, sku: i.sku, cost: i.cost, price: i.price, margin: i.cost != null && i.price != null ? i.price - i.cost : null, units: s.units, revenue: Math.round(s.revenue),
        profit: Math.round(s.revenue - s.cogs), onHand: q, valueCost: Math.round(q * (i.cost || 0)), valueRetail: Math.round(q * (i.price || 0)), lastSale: lastSale[i.id] || null };
    });
    const sum = (k) => items.reduce((t, i) => t + (i[k] || 0), 0);
    return { ok: true, from, to, loc: loc || null, idleDays,
      totals: { units: sum("units"), revenue: sum("revenue"), profit: sum("profit"), valueCost: sum("valueCost"), valueRetail: sum("valueRetail"), shrinkUnits: shrink.units, shrinkCost: Math.round(shrink.cost),
        noCost: items.filter((i) => i.cost == null).length },
      items, best: items.filter((i) => i.units > 0).sort((x, y) => y.units - x.units).slice(0, 20).map((i) => i.id),
      idle: items.filter((i) => i.onHand > 0 && (!i.lastSale || i.lastSale < idleSince)).sort((x, y) => y.valueCost - x.valueCost).map((i) => i.id) };
  }

  // ── The Maker's Console ─────────────────────────────────────────────────────────────────────────────────────
  adminStores(price) {
    const n = (sql, ...a) => this.#one(sql, ...a).n;
    return { price, stores: this.#all("SELECT * FROM stores ORDER BY created DESC").map((s) => ({
      id: s.id, name: s.name, created: s.created, paid: Boolean(s.paid), paidAt: s.paid_at, ownerKey: s.owner_key, ownerOff: Boolean(s.owner_off), lastActive: s.last_at,
      locations: s.v2 ? n("SELECT COUNT(*) AS n FROM locations WHERE store = ? AND archived = 0", s.id) : 1,
      products: n("SELECT COUNT(*) AS n FROM items WHERE store = ? AND archived = 0", s.id) || (() => { try { return n("SELECT COUNT(*) AS n FROM products WHERE store = ? AND archived = 0", s.id); } catch { return 0; } })(),
      units: n("SELECT COALESCE(SUM(qty), 0) AS n FROM stock WHERE store = ?", s.id),
      moves: n("SELECT COUNT(*) AS n FROM mv WHERE store = ?", s.id),
      checkout: this.#settings(s).checkout || "",
      marlon: s.marlon_buyer ? { id: s.marlon_buyer, name: s.marlon_name || "", at: s.marlon_at } : null,
    })) };
  }
  adminCreate(name, price) {
    const id = randomHex(16);
    this.sql.exec("INSERT INTO stores (id, name, owner_key, staff_key, created) VALUES (?, ?, ?, ?, ?)", id, name, randomHex(16), randomHex(16), now());
    this.#ensure(this.#store(id));
    return { ok: true, store: this.adminStores(price).stores.find((s) => s.id === id) };
  }
  adminSet(id, c, price) {
    const s = this.#store(id);
    if (!s) return { error: "unknown" };
    if (c.paid !== undefined) this.sql.exec("UPDATE stores SET paid = ?, paid_at = ? WHERE id = ?", c.paid ? 1 : 0, c.paid ? (s.paid_at || now()) : null, id);
    if (c.ownerOff !== undefined) this.sql.exec("UPDATE stores SET owner_off = ? WHERE id = ?", c.ownerOff ? 1 : 0, id);
    if (c.newOwner) this.sql.exec("UPDATE stores SET owner_key = ?, owner_off = 0 WHERE id = ?", randomHex(16), id);
    return { ok: true, store: this.adminStores(price).stores.find((x) => x.id === id) };
  }
  /** Links the store to a Marlon company (or unlinks it, with null). A company is linked to one store at a time. */
  adminLink(id, buyer, price) {
    const s = this.#store(id);
    if (!s) return { error: "unknown" };
    if (buyer) {
      this.sql.exec("UPDATE stores SET marlon_buyer = NULL, marlon_name = NULL, marlon_at = NULL WHERE marlon_buyer = ? AND id != ?", buyer.id, id);
      this.sql.exec("UPDATE stores SET marlon_buyer = ?, marlon_name = ?, marlon_at = ? WHERE id = ?", buyer.id, buyer.name, s.marlon_buyer === buyer.id ? s.marlon_at : now(), id);
    } else this.sql.exec("UPDATE stores SET marlon_buyer = NULL, marlon_name = NULL, marlon_at = NULL WHERE id = ?", id);
    this.#ensure(this.#store(id));
    return { ok: true, store: this.adminStores(price).stores.find((x) => x.id === id) };
  }
  /** A product list into a store's location: new names added with their count (and cost/price if given), a name the
   *  store already has gets its count at that location set to the list's count. */
  adminImport(id, items, locName, price) {
    let s = this.#store(id);
    if (!s) return { error: "unknown" };
    s = this.#ensure(s);
    const locs = this.#locs(id), loc = locs.find((l) => norm(l.name) === norm(locName))?.id || this.#settings(s).salesLoc || locs[0].id;
    let added = 0, updated = 0, same = 0;
    const byName = new Map(this.#all("SELECT id, name FROM items WHERE store = ? AND archived = 0", id).map((r) => [norm(r.name), r.id]));
    for (const it of items) {
      let pid = byName.get(norm(it.name));
      const existed = Boolean(pid);
      if (!pid) {
        pid = "p_" + randomHex(8);
        this.sql.exec("INSERT INTO items (store, id, name, sku, cost, price, updated, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, pid, it.name, it.sku || "", it.cost ?? null, it.price ?? null, now(), this.#seq(id));
        byName.set(norm(it.name), pid); added++;
      } else if (it.cost != null || it.price != null) this.sql.exec("UPDATE items SET cost = COALESCE(?, cost), price = COALESCE(?, price), seq = ? WHERE store = ? AND id = ?", it.cost ?? null, it.price ?? null, this.#seq(id), id, pid);
      const delta = it.count - this.#qty(id, pid, loc);
      if (delta) this.#move(id, pid, loc, delta, "import", "Product list import");
      if (existed) { if (delta) updated++; else same++; }
    }
    return { ok: true, added, updated, same, location: locs.find((l) => l.id === loc).name, store: this.adminStores(price).stores.find((x) => x.id === id) };
  }
}

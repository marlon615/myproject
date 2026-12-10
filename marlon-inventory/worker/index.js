/**
 * Marlon Inventory: a full inventory system for stores and chains (its own Worker; it works without Marlon).
 * It has no checkout of its own: sales come in from the store's checkout and take stock off automatically.
 *
 * Owner (one owner link per store, the boss):
 *   POST /api/open    { key }                      → { ok, store }
 *   POST /api/sync    { key, cursor, ops }         → { ok, done, failed, cursor, more, changes, settings }   (works offline: ops queue on the phone)
 *   POST /api/history { key, item?, loc?, source?, before? } → 100 stock changes at a time, newest first
 *   POST /api/report  { key, from, to, loc?, idleDays? }     → money report
 *   POST /api/conn    { key, newApiKey?, secrets? }          → checkout connection details (keys are kept encrypted)
 * Checkouts (with the store's API key):
 *   POST /api/v1/sales  Authorization: Bearer <API key>   { id, type?, location?, at?, lines: [{ sku|barcode|name, quantity, price? }] }
 *   POST /hook/<shopify|square|lightspeed|loyverse|clover|marlon>/<API key>   each POS's own webhook
 * Power Dashboard (the boss of a store chain; made only in the Maker's Console; locked to 2 phones):
 *   page /power?k=<power key>; POST /api/power/<overview|items|move|price|manager|activity|report> { k, dev, … }
 *   The boss opens a store with the store's own app at /?p=<power key>&s=<store id>: the owner API above with { key: power
 *   key, store, dev }, so the boss can do everything the store's manager can, and each change records who made it.
 * Maker's Console: page /console, API /api/console/<action> { ck } (CONSOLE_KEY secret).
 *   POST /api/console/marlon-companies → { companies }  Marlon companies (through the MARLON service binding)
 *   POST /api/console/marlon-link { id, buyer|null }     "Link Marlon invoicing": one shared product list for that store and
 *                                company (the company's saved products merge in without duplicates); null unlinks
 * Marlon's Maker's Console runs the same console actions through the InvAdmin entrypoint (marlon-app's INVADMIN binding).
 * Linked Marlon invoicing (Worker to Worker, never on the internet): the marlon-app Worker calls InvLink through its INV
 * service binding. Products, prices and barcodes come from this store's list; every invoice takes stock off.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { FILES, RULES } from "./assets.generated.js";
import { parseList } from "./parse.mjs";
import { fromApi, fromCloverOrder, fromFile, fromLightspeed, fromLoyverse, fromMarlon, fromShopify, fromSquareOrder } from "./pos.mjs";

export { InvHub } from "./hub.js";

const PRICE_USD = 149;
const hex32 = (v) => (typeof v === "string" && /^[0-9a-f]{32}$/.test(v) ? v : null);
const oid = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(v) ? v : null);
const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const DAY = /^\d{4}-\d{2}-\d{2}/;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, authorization", "Access-Control-Max-Age": "86400" };
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra } });
const hub = (env) => env.HUB.get(env.HUB.idFromName("hub"));
const barcodeOf = (v) => { const t = txt(v, 64).replace(/\s+/g, ""); return /^[A-Za-z0-9._-]{1,64}$/.test(t) ? t : ""; };
const UNITS = new Set(["each", "dozen", "bag", "lb", "kg", "case", "box", "pack"]);
const unitOf = (v) => (UNITS.has(String(v || "").toLowerCase()) ? String(v).toLowerCase() : "each");
const centsIn = (v) => (v === null || v === undefined || v === "" ? null : Number.isInteger(v) && v >= 0 && v <= 1e11 ? v : undefined);

/** What the marlon-app Worker can do for a store linked to one of its companies (each call names both, and the store
 *  must be linked to exactly that company). Prices in whole cents. */
export class InvLink extends WorkerEntrypoint {
  async products(storeId, buyerId, since = null) { return hub(this.env).linkProducts(String(storeId), String(buyerId), since); }
  async save(storeId, buyerId, p) {
    const name = txt(p?.name, 120), priceCents = centsIn(p?.priceCents);
    if (!name || priceCents === undefined) return { error: "bad" };
    return hub(this.env).linkSave(String(storeId), String(buyerId), { id: oid(p.id), name, priceCents, unit: unitOf(p.unit), barcode: p.barcode === undefined ? undefined : barcodeOf(p.barcode) });
  }
  async remove(storeId, buyerId, id) { return oid(id) ? hub(this.env).linkDelete(String(storeId), String(buyerId), id) : { error: "unknown" }; }
  /** Marlon invoices: { id, number, at, deleted?, lines: [{ name, qty, productId, price }] }. */
  async sale(storeId, buyerId, invoices) {
    const sales = (Array.isArray(invoices) ? invoices.slice(0, 50) : []).map((b) => {
      const s = fromMarlon(b); if (!s) return null;
      s.lines = s.lines.map((l) => ({ ...l, item: l.key.startsWith("marlon:") ? oid(l.key.slice(7)) || undefined : undefined })); // the product is the store's item
      return s;
    }).filter(Boolean);
    return hub(this.env).linkSale(String(storeId), String(buyerId), sales);
  }
  async merge(storeId, buyerId, list) {
    const clean = (Array.isArray(list) ? list.slice(0, 5000) : []).map((p) => ({ name: txt(p?.name, 120), priceCents: centsIn(p?.priceCents) ?? null, unit: unitOf(p?.unit), barcode: barcodeOf(p?.barcode) })).filter((p) => p.name);
    return hub(this.env).linkMerge(String(storeId), String(buyerId), clean);
  }
}
const REASON = {
  unknown: "This link isn't valid. Ask for the current link.",
  off: "This link has been switched off.",
  unpaid: "Marlon Inventory isn't active for this store yet, because payment hasn't been completed. Please contact us at marlonapp.sales@gmail.com.",
  full: "This Power Dashboard is already open on 2 phones. Ask Marlon to move it to this phone.",
  moved: "This Power Dashboard was moved to a new phone, so it no longer opens here. Ask Marlon if this phone should have it.",
  device: "This phone couldn't be checked. Close the page and open the link again.",
  notinchain: "This store isn't part of your Power Dashboard any more.",
};
const POWER_OFF = "This Power Dashboard has been switched off. Please contact Marlon.";
const devId = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(v) ? v : null);

// ── Encrypted keys (the store's POS access tokens and signing secrets), AES-256-GCM with ENCRYPTION_KEY ──────────
const KEY_OK = (env) => typeof env?.ENCRYPTION_KEY === "string" && /^[A-Za-z0-9+/]{43}=$/.test(env.ENCRYPTION_KEY);
let aes = null;
const aesKey = async (env) => (aes ||= await crypto.subtle.importKey("raw", Uint8Array.from(atob(env.ENCRYPTION_KEY), (c) => c.charCodeAt(0)), "AES-GCM", false, ["encrypt", "decrypt"]));
const b64 = (u8) => { let s = ""; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), new TextEncoder().encode(text)));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return "v1:" + b64(out);
}
async function unseal(env, v) {
  if (!v || !String(v).startsWith("v1:")) return v || "";
  const raw = Uint8Array.from(atob(v.slice(3)), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, await aesKey(env), raw.slice(12)));
}
async function hmacB64(secret, data) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))));
}
const same = async (a, b) => {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)))));
  const u = new Uint8Array(x), v = new Uint8Array(y); let d = 0; for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i]; return d === 0;
};

async function readJson(request, limit) {
  const text = await request.text();
  if (text.length > limit) throw new Error("too big");
  const v = JSON.parse(text);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("bad");
  return v;
}

// ── The owner's app ──────────────────────────────────────────────────────────────────────────────────────────────
const OPS = new Set(["item.save", "stock.adjust", "count.commit", "supplier.save", "location.save", "settings.save", "po.save", "po.receive", "transfer.send", "transfer.receive", "unmatched.link", "file.import"]);
const n = (v, lo, hi) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : null);
const centsOrNull = (v) => (v === null || v === "" ? null : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 1e11 ? Number(v) : undefined);
/** Each change from the phone, checked and trimmed before it reaches the store's data. */
function cleanOp(op) {
  if (!op || !oid(op.id) || !OPS.has(op.type)) return null;
  const d = op.data || {}, at = typeof op.at === "string" && Date.parse(op.at) <= Date.now() + 5 * 60000 ? new Date(op.at).toISOString() : new Date().toISOString();
  const lines = (arr, max = 5000) => (Array.isArray(arr) ? arr.slice(0, max) : []).map((l) => ({ item: oid(l?.item), qty: n(l?.qty, 0, 1e7), cost: centsOrNull(l?.cost ?? null), expected: n(l?.expected, -1e7, 1e7), counted: n(l?.counted, 0, 1e7) }));
  let data;
  switch (op.type) {
    case "item.save": {
      if (!oid(d.id)) return null;
      data = { id: d.id };
      for (const [k, max] of [["name", 120], ["sku", 64], ["barcode", 64], ["supplier", 64]]) if (d[k] !== undefined) data[k] = txt(d[k], max);
      for (const k of ["cost", "price"]) if (d[k] !== undefined) { const v = centsOrNull(d[k]); if (v === undefined) return null; data[k] = v; }
      if (d.low !== undefined) data.low = d.low === null || d.low === "" ? null : n(d.low, 0, 1e7);
      if (d.archived !== undefined) data.archived = Boolean(d.archived);
      if (d.qty !== undefined) { data.qty = n(d.qty, 0, 1e7) || 0; data.loc = oid(d.loc); }
      if (data.name === "") return null;
      break;
    }
    case "stock.adjust": data = { item: oid(d.item), loc: oid(d.loc), delta: n(d.delta, -1e7, 1e7), reason: txt(d.reason, 80) }; if (!data.item || !data.loc || !data.delta) return null; break;
    case "count.commit": data = { loc: oid(d.loc), lines: lines(d.lines, 20000).filter((l) => l.item && l.expected !== null && l.counted !== null) }; if (!data.loc) return null; break;
    case "supplier.save": data = { id: oid(d.id), ...Object.fromEntries(["name", "phone", "email", "notes"].filter((k) => d[k] !== undefined).map((k) => [k, txt(d[k], k === "notes" ? 500 : 120)])) }; if (d.archived !== undefined) data.archived = Boolean(d.archived); if (!data.id) return null; break;
    case "location.save": data = { id: oid(d.id), name: d.name !== undefined ? txt(d.name, 80) : undefined, archived: Boolean(d.archived) }; if (!data.id || data.name === "") return null; break;
    case "settings.save": data = { checkout: d.checkout !== undefined ? txt(d.checkout, 20) : undefined, salesLoc: oid(d.salesLoc) }; break;
    case "po.save": data = { id: oid(d.id), supplier: oid(d.supplier), loc: oid(d.loc), status: txt(d.status, 12), note: txt(d.note, 500), lines: lines(d.lines).filter((l) => l.item && l.qty) }; if (!data.id) return null; break;
    case "po.receive": data = { po: oid(d.po), lines: lines(d.lines).filter((l) => l.item && l.qty) }; if (!data.po) return null; break;
    case "transfer.send": data = { id: oid(d.id), src: oid(d.src), dst: oid(d.dst), lines: lines(d.lines).filter((l) => l.item && l.qty) }; if (!data.id) return null; break;
    case "transfer.receive": data = { id: oid(d.id), lines: lines(d.lines).filter((l) => l.item && l.qty) }; if (!data.id) return null; break;
    case "unmatched.link": data = { akey: txt(d.akey, 120), item: oid(d.item) }; if (!data.akey || !data.item) return null; break;
    case "file.import": {
      const rows = Array.isArray(d.rows) ? d.rows.slice(0, 20000) : [];
      data = { loc: oid(d.loc) || "", sale: fromFile(d.fileId || op.id, txt(d.name, 60), rows) };
      if (!data.sale.lines.length) return null;
      break;
    }
  }
  return { id: op.id, type: op.type, at, data };
}

async function ownerApi(request, env, path) {
  let body;
  try { body = await readJson(request, 6_000_000); } catch { return json({ error: "That was too big or not readable." }, 400); }
  const key = hex32(body.key);
  if (!key) return json({ ok: false, reason: "unknown", error: REASON.unknown }, 403);
  // The chain boss opening one of the stores from the Power Dashboard: the Power Dashboard link + the store + this phone.
  const via = hex32(body.store) ? { store: body.store, dev: devId(body.dev), label: txt(body.label, 80) } : null;
  const h = hub(env), fail = (r) => json({ ok: false, reason: r, error: (via && r === "off" ? POWER_OFF : REASON[r]) || "That didn't work." }, 403);
  let r;
  if (path === "/api/open") r = await h.open(key, via);
  else if (path === "/api/sync") {
    const ops = (Array.isArray(body.ops) ? body.ops.slice(0, 300) : []).map(cleanOp);
    r = await h.sync(key, ops.filter(Boolean), body.cursor, via);
    if (r.ok) for (const [i, o] of ops.entries()) if (!o && body.ops[i]?.id) r.failed.push({ id: String(body.ops[i].id).slice(0, 64), error: "not readable" });
  } else if (path === "/api/history") r = await h.history(key, { item: oid(body.item), loc: oid(body.loc), source: txt(body.source, 20), before: Number.isInteger(body.before) ? body.before : undefined }, via);
  else if (path === "/api/report") {
    if (!DAY.test(body.from || "") || !DAY.test(body.to || "")) return json({ error: "Choose the dates." }, 400);
    r = await h.report(key, { from: body.from, to: body.to, loc: oid(body.loc), idleDays: n(body.idleDays, 1, 3650) || 30 }, via);
  } else if (path === "/api/conn") {
    const secrets = {};
    if (body.secrets && typeof body.secrets === "object") {
      if (!KEY_OK(env)) return json({ error: "Saving POS keys isn't set up on the server yet." }, 503);
      for (const k of ["shopifySecret", "squareKey", "squareToken", "cloverToken", "cloverMerchant", "lightspeedSecret"]) if (body.secrets[k] !== undefined) {
        const v = txt(body.secrets[k], 400);
        secrets[k] = v ? (k === "cloverMerchant" ? v : await seal(env, v)) : "";
      }
    }
    r = await h.conn(key, { newApiKey: Boolean(body.newApiKey), secrets: Object.keys(secrets).length ? secrets : null }, via);
  } else return json({ error: "Not found" }, 404);
  if (r.error) return fail(r.error);
  if (r.ok === false) return fail(r.reason);
  return json(r);
}

// ── The Power Dashboard (/power?k=<power key>): the boss of a store chain ────────────────────────────────────────
const ISO = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) ? v : null);
async function powerApi(request, env, action) {
  let body;
  try { body = await readJson(request, 200_000); } catch { return json({ error: "That was too big or not readable." }, 400); }
  const key = hex32(body.k), dev = devId(body.dev);
  if (!key) return json({ ok: false, reason: "unknown", error: "This link isn't valid. Ask Marlon for the current link." }, 403);
  const h = hub(env);
  let r;
  if (action === "overview") {
    const since = body.since || {}, d = (v) => ISO(v) || new Date(Date.now() - 864e5).toISOString();
    r = await h.powerOverview(key, dev, txt(body.label, 80), { today: d(since.today), week: d(since.week), month: d(since.month) });
  } else if (action === "items") r = await h.powerItems(key, dev, hex32(body.store));
  else if (action === "move") {
    const qty = n(body.qty, 0.001, 1e7), id = oid(body.id);
    if (!qty || !id || !hex32(body.from) || !hex32(body.to) || !oid(body.item)) return json({ error: "Choose the stores, the item and how many." }, 400);
    r = await h.powerMove(key, dev, { id, from: body.from, to: body.to, item: body.item, qty });
  } else if (action === "price") {
    const price = centsOrNull(body.price);
    if (price === undefined || !hex32(body.store) || !oid(body.item)) return json({ error: "Type the price like 2500 or 2500.00." }, 400);
    r = await h.powerPrice(key, dev, { store: body.store, item: body.item, price, all: Boolean(body.all) });
  } else if (action === "manager") r = await h.powerManager(key, dev, hex32(body.store), Boolean(body.off));
  else if (action === "activity") r = await h.powerActivity(key, dev, { store: hex32(body.store), kind: ["in", "out", "count", "price", "sale"].includes(body.kind) ? body.kind : "", before: ISO(body.before) });
  else if (action === "report") {
    if (!ISO(body.from) || !ISO(body.to)) return json({ error: "Choose the dates." }, 400);
    r = await h.powerReport(key, dev, { from: body.from, to: body.to, store: hex32(body.store) });
  } else return json({ error: "Not found" }, 404);
  if (r.error) return json({ ok: false, reason: r.error, error: r.error === "off" ? POWER_OFF : REASON[r.error] || "That didn't work." }, 403);
  if (r.fail) return json({ error: r.fail }, 400);
  return json(r);
}

// ── Checkouts: our API and each POS's webhook ────────────────────────────────────────────────────────────────────
async function checkoutApi(request, env) {
  const apiKey = hex32((request.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
  if (!apiKey) return json({ error: "Send the store's API key: Authorization: Bearer <key>." }, 401, CORS);
  let body;
  try { body = await readJson(request, 1_000_000); } catch { return json({ error: "Send JSON." }, 400, CORS); }
  const list = Array.isArray(body.sales) ? body.sales.slice(0, 100) : [body], sales = [];
  for (const b of list) { const s = fromApi(b); if (s.error) return json({ error: s.error }, 400, CORS); sales.push(s); }
  const r = await hub(env).sale(apiKey, "api", sales);
  if (r.error) return json({ error: "This API key isn't valid (or the store isn't active)." }, 403, CORS);
  return json({ ok: true, results: r.results }, 200, CORS);
}

async function webhook(request, env, provider, apiKey, url) {
  const raw = await request.text();
  if (raw.length > 2_000_000) return json({ error: "too big" }, 413);
  const h = hub(env), info = await h.secretsFor(apiKey);
  if (!info) return json({ error: "unknown" }, 404, provider === "marlon" ? CORS : {});
  const sec = async (k) => (KEY_OK(env) ? unseal(env, info.secrets[k]).catch(() => "") : "");
  const bad = async (why) => { await h.hookNote(apiKey, provider, `Refused: ${why}`); return json({ error: why }, 401); };
  let body = {};
  try { body = provider === "lightspeed" && !raw.trim().startsWith("{") ? JSON.parse(new URLSearchParams(raw).get("payload") || "{}") : JSON.parse(raw || "{}"); } catch { return json({ error: "not readable" }, 400); }
  let sales = [];
  if (provider === "marlon") { const s = fromMarlon(body); if (s) sales = [s]; }
  else if (provider === "shopify") {
    const secret = await sec("shopifySecret");
    if (secret && !(await same(request.headers.get("x-shopify-hmac-sha256") || "", await hmacB64(secret, raw)))) return await bad("Shopify signature didn't match");
    const s = fromShopify(request.headers.get("x-shopify-topic") || "orders/create", body); if (s) sales = [s];
  } else if (provider === "loyverse") sales = fromLoyverse(body);
  else if (provider === "lightspeed") { const s = fromLightspeed(body); if (s) sales = [s]; }
  else if (provider === "square") {
    const key = await sec("squareKey");
    if (key && !(await same(request.headers.get("x-square-hmacsha256-signature") || "", await hmacB64(key, url.href + raw)))) return await bad("Square signature didn't match");
    const orderId = body?.data?.object?.order_updated?.order_id || body?.data?.object?.order_created?.order_id || body?.data?.object?.payment?.order_id || (body?.data?.type === "order" ? body.data.id : null);
    const token = await sec("squareToken");
    if (orderId && token) {
      const r = await fetch(`https://connect.squareup.com/v2/orders/${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${token}`, "Square-Version": "2025-01-23", "Content-Type": "application/json" } });
      if (!r.ok) { await h.hookNote(apiKey, provider, `Square order ${orderId}: Square answered ${r.status}`); return json({ ok: false }, 200); }
      const s = fromSquareOrder((await r.json()).order); if (s) sales = [s];
    } else if (orderId) { await h.hookNote(apiKey, provider, "Square: save your Square access token in Checkout settings"); return json({ ok: false }, 200); }
  } else if (provider === "clover") {
    if (body.verificationCode) { await h.hookNote(apiKey, "clover", `Clover verification code: ${txt(body.verificationCode, 80)}`); return json({ ok: true }); }
    const token = await sec("cloverToken"), mid = info.secrets.cloverMerchant;
    if (!token || !mid) { await h.hookNote(apiKey, provider, "Clover: save your Clover API token and merchant ID in Checkout settings"); return json({ ok: false }, 200); }
    for (const u of body?.merchants?.[mid] || []) {
      const m = /^O:(.+)$/.exec(u.objectId || ""); if (!m) continue;
      const r = await fetch(`https://api.clover.com/v3/merchants/${encodeURIComponent(mid)}/orders/${encodeURIComponent(m[1])}?expand=lineItems`, { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) { const s = fromCloverOrder(await r.json()); if (s) sales.push(s); } else await h.hookNote(apiKey, provider, `Clover order ${m[1]}: Clover answered ${r.status}`);
    }
  } else return json({ error: "Not found" }, 404);
  if (!sales.length) return json({ ok: true, note: "nothing to apply" }, 200, provider === "marlon" ? CORS : {});
  const r = await h.sale(apiKey, provider, sales);
  return json(r.error ? { error: r.error } : { ok: true, results: r.results }, r.error ? 403 : 200, provider === "marlon" ? CORS : {});
}

// ── Maker's Console ──────────────────────────────────────────────────────────────────────────────────────────────
async function consoleApi(request, env, action) {
  let body;
  try { body = await readJson(request, 2_000_000); } catch { return json({ error: "bad request" }, 400); }
  if (!hex32(env.CONSOLE_KEY) || !hex32(body.ck) || !(await same(body.ck, env.CONSOLE_KEY))) return json({ error: "This console link isn't valid." }, 403);
  const r = await consoleAction(env, action, body);
  return json(r.body, r.status);
}
/** Every Maker's Console action, for this Worker's own console page and for Marlon's Maker's Console (InvAdmin below),
 *  so both run exactly the same code. → { status, body } */
async function consoleAction(env, action, body) {
  const json = (data, status = 200) => ({ status, body: data });
  const h = hub(env), id = hex32(body.id);
  if (action === "stores") return json(await h.adminStores(PRICE_USD));
  if (action === "create") { const nm = txt(body.name, 80); return nm ? json(await h.adminCreate(nm, PRICE_USD)) : json({ error: "Type the store's name." }, 400); }
  // Power Dashboards: made only here (a chain name, then its stores attached).
  if (action === "chains") return json({ ok: true, ...(await h.adminChains()) });
  if (action === "chain-create") { const nm = txt(body.name, 80); return nm ? json(await h.adminChainCreate(nm)) : json({ error: "Type the chain's name." }, 400); }
  if (action === "chain-store" || action === "chain-set") {
    const chain = hex32(body.chain);
    if (!chain) return json({ error: "unknown Power Dashboard" }, 400);
    const r = action === "chain-store" ? (hex32(body.store) ? await h.adminChainStore(chain, body.store, body.attach !== false) : { error: "Choose the store." })
      : await h.adminChainSet(chain, { off: body.off === undefined ? undefined : Boolean(body.off), move: Boolean(body.move), newKey: Boolean(body.newKey), name: body.name ? txt(body.name, 80) : "" });
    return r.error ? json({ error: r.error === "unknown" ? "That Power Dashboard isn't there any more." : r.error }, 400) : json(r);
  }
  if (action === "marlon-companies") {
    if (!env.MARLON) return json({ error: "Marlon isn't connected to Inventory yet." }, 503);
    return json({ ok: true, companies: (await env.MARLON.companies()).companies });
  }
  if (!id) return json({ error: "unknown store" }, 400);
  if (action === "marlon-link") {
    if (!env.MARLON) return json({ error: "Marlon isn't connected to Inventory yet." }, 503);
    const stores = (await h.adminStores(PRICE_USD)).stores, st = stores.find((x) => x.id === id);
    if (!st) return json({ error: "unknown store" }, 400);
    if (body.buyer === null) {
      if (st.marlon) await env.MARLON.setLink(st.marlon.id, null, "");
      return json(await h.adminLink(id, null, PRICE_USD));
    }
    const buyer = hex32(body.buyer);
    if (!buyer) return json({ error: "Choose the Marlon company." }, 400);
    if (!st.paid) return json({ error: "Mark the store paid first: an unpaid store can't be linked." }, 400);
    const m = await env.MARLON.setLink(buyer, id, st.name);
    if (!m?.ok) return json({ error: m?.error === "unknown" ? "That Marlon company wasn't found." : "Marlon didn't accept the link." }, 400);
    for (const other of stores) if (other.id !== id && other.marlon?.id === buyer) await h.adminLink(other.id, null, PRICE_USD); // one store per company
    if (st.marlon && st.marlon.id !== buyer) await env.MARLON.setLink(st.marlon.id, null, "");                                 // the store's old company
    await h.adminLink(id, { id: buyer, name: txt(m.buyer.name, 80) }, PRICE_USD);
    const merged = await h.linkMerge(id, buyer, (m.products || []).map((p) => ({ name: txt(p?.name, 120), priceCents: centsIn(p?.priceCents) ?? null, unit: unitOf(p?.unit), barcode: barcodeOf(p?.barcode) })).filter((p) => p.name));
    return json({ ok: true, merged, store: (await h.adminStores(PRICE_USD)).stores.find((x) => x.id === id) });
  }
  if (action === "set") {
    const c = {};
    for (const k of ["paid", "ownerOff", "newOwner"]) if (body[k] !== undefined) c[k] = Boolean(body[k]);
    return json(await h.adminSet(id, c, PRICE_USD));
  }
  if (action === "import") {
    const { items, noCount } = parseList(body.text);
    if (!items.length) return json({ error: "No products found. Put one product per line: name and count." }, 400);
    if (items.length > 20000) return json({ error: "That's more than 20,000 products at once." }, 400);
    const r = await h.adminImport(id, items, txt(body.location, 80), PRICE_USD);
    return json({ ...r, lines: items.length, noCount });
  }
  return json({ error: "Not found" }, 404);
}

/** What Marlon's Maker's Console can ask (marlon-app's INVADMIN service binding; Worker to Worker, never on the internet,
 *  and only behind Marlon's console passcode). The same actions as this Worker's own console. */
export class InvAdmin extends WorkerEntrypoint {
  async run(action, body) {
    if (!["stores", "create", "set", "import", "marlon-companies", "marlon-link", "chains", "chain-create", "chain-store", "chain-set"].includes(action)) return { status: 404, body: { error: "Not found" } };
    try { return await consoleAction(this.env, action, body && typeof body === "object" ? body : {}); }
    catch { return { status: 500, body: { error: "Something went wrong in Marlon Inventory. Try again." } }; }
  }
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
  async fetch(request, env) {
    const url = new URL(request.url), path = url.pathname;
    const isHook = path.startsWith("/hook/"), isV1 = path === "/api/v1/sales";
    if (request.method === "OPTIONS" && (isHook || isV1)) return new Response(null, { status: 204, headers: CORS });
    try {
      if (isV1) return request.method === "POST" ? await checkoutApi(request, env) : json({ error: "POST sales here." }, 405, CORS);
      if (isHook) {
        const m = /^\/hook\/([a-z]+)\/([0-9a-f]{32})$/.exec(path);
        if (!m || request.method !== "POST") return json({ error: "Not found" }, 404, CORS);
        return await webhook(request, env, m[1], m[2], url);
      }
      if (path.startsWith("/api/console/")) return request.method === "POST" ? await consoleApi(request, env, path.slice(13)) : json({ error: "Not found" }, 404);
      if (path.startsWith("/api/power/")) {
        if (request.method !== "POST" || !/^application\/json\b/i.test(request.headers.get("content-type") || "")) return json({ error: "Not found" }, 404);
        return await powerApi(request, env, path.slice(11));
      }
      if (path.startsWith("/api/")) {
        if (request.method !== "POST" || !/^application\/json\b/i.test(request.headers.get("content-type") || "")) return json({ error: "Not found" }, 404);
        return await ownerApi(request, env, path);
      }
    } catch (e) { return json({ error: "Something went wrong. Your changes are safe on this phone." }, 500, isHook || isV1 ? CORS : {}); }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    const k = url.searchParams.get("k"), pk = url.searchParams.get("p");
    if (path === "/manifest.webmanifest" && (hex32(k) || hex32(pk))) {
      const m = JSON.parse(FILES[path].text);
      if (hex32(pk)) { m.start_url = `/power?k=${pk}`; m.id = `/power?k=${pk}`; m.name = "Marlon Power Dashboard"; m.short_name = "Marlon"; }
      else { m.start_url = `/?k=${k}`; m.id = `/?k=${k}`; }
      return new Response(JSON.stringify(m), { headers: { "Content-Type": FILES[path].type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } });
    }
    const f = path === "/" ? FILES["/index.html"] : FILES[path] || FILES[path + ".html"];
    if (f) return respond(request, path, f);
    return respond(request, path, FILES["/index.html"], 404);
  },
};

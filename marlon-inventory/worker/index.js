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
 * Maker's Console: page /console, API /api/console/<action> { ck } (CONSOLE_KEY secret).
 */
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
const REASON = {
  unknown: "This link isn't valid. Ask for the current link.",
  off: "This link has been switched off.",
  unpaid: "Marlon Inventory isn't active for this store yet, because payment hasn't been completed. Please contact us at marlonapp.sales@gmail.com.",
};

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
  const h = hub(env), fail = (r) => json({ ok: false, reason: r, error: REASON[r] || "That didn't work." }, 403);
  let r;
  if (path === "/api/open") r = await h.open(key);
  else if (path === "/api/sync") {
    const ops = (Array.isArray(body.ops) ? body.ops.slice(0, 300) : []).map(cleanOp);
    r = await h.sync(key, ops.filter(Boolean), body.cursor);
    if (r.ok) for (const [i, o] of ops.entries()) if (!o && body.ops[i]?.id) r.failed.push({ id: String(body.ops[i].id).slice(0, 64), error: "not readable" });
  } else if (path === "/api/history") r = await h.history(key, { item: oid(body.item), loc: oid(body.loc), source: txt(body.source, 20), before: Number.isInteger(body.before) ? body.before : undefined });
  else if (path === "/api/report") {
    if (!DAY.test(body.from || "") || !DAY.test(body.to || "")) return json({ error: "Choose the dates." }, 400);
    r = await h.report(key, { from: body.from, to: body.to, loc: oid(body.loc), idleDays: n(body.idleDays, 1, 3650) || 30 });
  } else if (path === "/api/conn") {
    const secrets = {};
    if (body.secrets && typeof body.secrets === "object") {
      if (!KEY_OK(env)) return json({ error: "Saving POS keys isn't set up on the server yet." }, 503);
      for (const k of ["shopifySecret", "squareKey", "squareToken", "cloverToken", "cloverMerchant", "lightspeedSecret"]) if (body.secrets[k] !== undefined) {
        const v = txt(body.secrets[k], 400);
        secrets[k] = v ? (k === "cloverMerchant" ? v : await seal(env, v)) : "";
      }
    }
    r = await h.conn(key, { newApiKey: Boolean(body.newApiKey), secrets: Object.keys(secrets).length ? secrets : null });
  } else return json({ error: "Not found" }, 404);
  if (r.error) return fail(r.error);
  if (r.ok === false) return fail(r.reason);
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
  const h = hub(env), id = hex32(body.id);
  if (action === "stores") return json(await h.adminStores(PRICE_USD));
  if (action === "create") { const nm = txt(body.name, 80); return nm ? json(await h.adminCreate(nm, PRICE_USD)) : json({ error: "Type the store's name." }, 400); }
  if (!id) return json({ error: "unknown store" }, 400);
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
      if (path.startsWith("/api/")) {
        if (request.method !== "POST" || !/^application\/json\b/i.test(request.headers.get("content-type") || "")) return json({ error: "Not found" }, 404);
        return await ownerApi(request, env, path);
      }
    } catch (e) { return json({ error: "Something went wrong. Your changes are safe on this phone." }, 500, isHook || isV1 ? CORS : {}); }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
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

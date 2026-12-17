// The boss's store: settings, counting links (the team), and products.
import { HttpError, bad, json, notFound, nowMs, randomId, readJson, str, int, num, emailParam, sha256Hex, bool } from '../lib/util.js';
import { getPrices, linksAllowed, bossOnly, rules, parseJson } from '../lib/store.js';
import { parseMoney } from '../../public/shared/core.js';
import { newLinkToken } from './auth.js';

export async function getStore({ store, user }) {
  bossOnly(user);
  return json({ store: { ...store, rules: rules(store) } });
}

export async function updateStore({ request, env, store, user }) {
  bossOnly(user);
  const b = await readJson(request);
  const name = b.name !== undefined ? str(b.name, { field: 'Store name', required: true, max: 80 }) : store.name;
  const currency = b.currency !== undefined ? str(b.currency, { max: 3 })?.toUpperCase() || 'USD' : store.currency;
  if (!/^[A-Z]{3}$/.test(currency)) throw bad('Currency must be a 3-letter code like USD');
  const accountant = b.accountant_email === undefined ? store.accountant_email : (b.accountant_email ? emailParam(b.accountant_email) : null);
  const timezone = b.timezone !== undefined ? str(b.timezone, { max: 60 }) || store.timezone : store.timezone;
  let r = rules(store);
  if (b.rules) {
    r = {
      recount_pct: int(b.rules.recount_pct, { field: 'Percent', min: 0, max: 100 }) ?? r.recount_pct,
      recount_units: int(b.rules.recount_units, { field: 'Items', min: 0, max: 100000 }) ?? r.recount_units,
      recount_value: int(b.rules.recount_value, { field: 'Money', min: 0, max: 1e9 }) ?? r.recount_value,
    };
  }
  const setup = b.setup_done !== undefined ? (bool(b.setup_done) ? 1 : 0) : store.setup_done;
  await env.DB.prepare('UPDATE stores SET name = ?, currency = ?, accountant_email = ?, timezone = ?, rules = ?, setup_done = ? WHERE id = ?')
    .bind(name, currency, accountant, timezone, JSON.stringify(r), setup, store.id).run();
  return json({ ok: true });
}

// ---------- team: counting links ----------
export async function team({ env, store, user }) {
  bossOnly(user);
  const prices = await getPrices(env);
  const { results } = await env.DB.prepare("SELECT id, name, role, email, can_setup, active, created_at, last_seen_at FROM users WHERE store_id = ? ORDER BY role, created_at").bind(store.id).all();
  const counters = results.filter((u) => u.role === 'counter' && u.active);
  return json({ people: results, used: counters.length, allowed: linksAllowed(store, prices), extra_price: prices.extra_link_monthly });
}

export async function addCounter({ request, env, store, user, baseUrl }) {
  bossOnly(user);
  const b = await readJson(request);
  const name = str(b.name, { field: 'Name', required: true, max: 60 });
  const prices = await getPrices(env);
  const used = (await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE store_id = ? AND role = 'counter' AND active = 1").bind(store.id).first()).n;
  const allowed = linksAllowed(store, prices);
  if (used >= allowed) throw new HttpError(402, `Your package has ${allowed} counting links and all are in use. Switch one off, or ask for an extra link.`, 'links_full');
  const token = newLinkToken();
  const id = randomId();
  await env.DB.prepare('INSERT INTO users (id, store_id, role, name, link_hash, can_setup, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, store.id, 'counter', name, await sha256Hex(token), b.can_setup === false ? 0 : 1, nowMs(env)).run();
  return json({ id, link: `${baseUrl}/c/${token}` }, 201);
}

export async function counterLink({ env, store, user, params, baseUrl }) {
  bossOnly(user);
  const u = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND store_id = ? AND role = 'counter'").bind(params.id, store.id).first();
  if (!u) throw notFound('Person not found');
  const token = newLinkToken();
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET link_hash = ? WHERE id = ?').bind(await sha256Hex(token), u.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id), // the old link and phone stop working
  ]);
  return json({ link: `${baseUrl}/c/${token}` });
}

export async function updateCounter({ request, env, store, user, params }) {
  bossOnly(user);
  const b = await readJson(request);
  const u = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND store_id = ? AND role = 'counter'").bind(params.id, store.id).first();
  if (!u) throw notFound('Person not found');
  const active = b.active === undefined ? u.active : (bool(b.active) ? 1 : 0);
  if (active && !u.active) {
    const prices = await getPrices(env);
    const used = (await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE store_id = ? AND role = 'counter' AND active = 1").bind(store.id).first()).n;
    if (used >= linksAllowed(store, prices)) throw new HttpError(402, 'All your counting links are in use.', 'links_full');
  }
  const name = b.name !== undefined ? str(b.name, { field: 'Name', required: true, max: 60 }) : u.name;
  const canSetup = b.can_setup === undefined ? u.can_setup : (bool(b.can_setup) ? 1 : 0);
  const stmts = [env.DB.prepare('UPDATE users SET name = ?, active = ?, can_setup = ? WHERE id = ?').bind(name, active, canSetup, u.id)];
  if (!active) stmts.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id));
  await env.DB.batch(stmts);
  return json({ ok: true });
}

// ---------- products ----------
const PUBLIC_FIELDS = 'id, barcode, name, category, faces, updated_at';

/** Counters get names, barcodes and faces only: never costs, prices or stock numbers. */
export async function listProducts({ env, store, user, url }) {
  const since = Number(url.searchParams.get('since')) || 0;
  const withPhoto = url.searchParams.get('photos') === '1';
  const fields = user.role === 'boss' ? `*` : PUBLIC_FIELDS;
  const { results } = await env.DB.prepare(`SELECT ${fields} FROM products WHERE store_id = ? AND active = 1 AND updated_at > ? ORDER BY name`).bind(store.id, since).all();
  const products = results.map((p) => {
    const o = { ...p, faces: parseJson(p.faces, []) };
    if (!withPhoto) { o.has_photo = !!p.photo; delete o.photo; }
    return o;
  });
  const removed = since ? (await env.DB.prepare('SELECT id FROM products WHERE store_id = ? AND active = 0 AND updated_at > ?').bind(store.id, since).all()).results.map((r) => r.id) : [];
  return json({ products, removed, at: nowMs(null) });
}

function money(v, field) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const c = typeof v === 'number' ? Math.round(v) : parseMoney(v);
  if (!Number.isFinite(c) || c < 0 || c > 1e9) throw bad(`${field} is not a price`);
  return c;
}
function qty(v, field) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  return int(typeof v === 'string' ? Number(v.replace(/[, ]/g, '')) : v, { field, min: 0, max: 10000000 });
}
function barcodeParam(v) {
  if (v === undefined) return undefined;
  const s = str(v, { field: 'Barcode', max: 40 });
  if (s && !/^[A-Za-z0-9\-. ]+$/.test(s)) throw bad('Barcode can only have letters and numbers');
  return s ? s.replace(/\s+/g, '') : null;
}

function productFields(b, role) {
  const f = {
    name: b.name !== undefined ? str(b.name, { field: 'Product name', required: true, max: 120 }) : undefined,
    barcode: barcodeParam(b.barcode),
    category: b.category !== undefined ? str(b.category, { max: 60 }) : undefined,
    on_hand: qty(b.on_hand, 'Amount on the shelf'),
  };
  if (role === 'boss') {
    Object.assign(f, {
      unit_cost: money(b.unit_cost, 'Cost price'), sell_price: money(b.sell_price, 'Selling price'),
      reorder_level: qty(b.reorder_level, 'Reorder level'), reorder_to: qty(b.reorder_to, 'Order up to'),
    });
  }
  return f;
}

async function barcodeFree(env, storeId, barcode, exceptId) {
  if (!barcode) return;
  const row = await env.DB.prepare('SELECT id, name, active FROM products WHERE store_id = ? AND barcode = ?').bind(storeId, barcode).first();
  if (row && row.id !== exceptId) {
    if (!row.active) { await env.DB.prepare('UPDATE products SET barcode = NULL WHERE id = ?').bind(row.id).run(); return; }
    throw new HttpError(409, `That barcode is already on "${row.name}"`, 'barcode_taken');
  }
}

export async function addProduct({ request, env, store, user }) {
  if (user.role === 'counter' && !user.can_setup) throw new HttpError(403, 'Ask your boss to let you set up products', 'forbidden');
  const b = await readJson(request);
  const f = productFields(b, user.role);
  if (!f.name) throw bad('Product name is required');
  await barcodeFree(env, store.id, f.barcode);
  const id = randomId(), now = nowMs(env);
  await env.DB.prepare(`INSERT INTO products (id, store_id, barcode, name, category, unit_cost, sell_price, on_hand, reorder_level, reorder_to, updated_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, store.id, f.barcode ?? null, f.name, f.category ?? null, f.unit_cost ?? null, f.sell_price ?? null,
    f.on_hand ?? null, f.reorder_level ?? null, f.reorder_to ?? null, now, now).run();
  return json({ id }, 201);
}

export async function updateProduct({ request, env, store, user, params }) {
  const p = await env.DB.prepare('SELECT * FROM products WHERE id = ? AND store_id = ? AND active = 1').bind(params.id, store.id).first();
  if (!p) throw notFound('Product not found');
  if (user.role === 'counter' && !user.can_setup) throw new HttpError(403, 'Ask your boss to let you set up products', 'forbidden');
  const b = await readJson(request);
  const f = productFields(b, user.role);
  if (user.role !== 'boss') delete f.on_hand; // only the boss changes stock numbers after set-up
  if (f.barcode !== undefined) await barcodeFree(env, store.id, f.barcode, p.id);
  const keys = Object.keys(f).filter((k) => f[k] !== undefined);
  if (!keys.length) return json({ ok: true });
  await env.DB.prepare(`UPDATE products SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(...keys.map((k) => f[k]), nowMs(env), p.id).run();
  return json({ ok: true });
}

export async function removeProduct({ env, store, user, params }) {
  bossOnly(user);
  await env.DB.prepare('UPDATE products SET active = 0, updated_at = ? WHERE id = ? AND store_id = ?').bind(nowMs(env), params.id, store.id).run();
  return json({ ok: true });
}

/** Set-up photo: the product's face (worked out on the phone) and a small picture. Up to 3 per product. */
export async function addFace({ request, env, store, user, params }) {
  if (user.role === 'counter' && !user.can_setup) throw new HttpError(403, 'Ask your boss to let you set up products', 'forbidden');
  const p = await env.DB.prepare('SELECT id, faces FROM products WHERE id = ? AND store_id = ? AND active = 1').bind(params.id, store.id).first();
  if (!p) throw notFound('Product not found');
  const b = await readJson(request);
  const faces = Array.isArray(b.faces) ? b.faces : [];
  if (!faces.length || faces.length > 4 || faces.some((f) => typeof f !== 'string' || !/^\d{1,2}x\d{1,2}:[A-Za-z0-9+/=]+$/.test(f) || f.length > 120000)) throw bad('That set-up photo could not be read. Try again.');
  const photo = typeof b.photo === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.photo) && b.photo.length < 120000 ? b.photo : null;
  let list = parseJson(p.faces, []);
  if (b.replace) list = [];
  list.push(faces);
  list = list.slice(-3); // the 3 newest set-up photos
  await env.DB.prepare('UPDATE products SET faces = ?, photo = COALESCE(?, photo), updated_at = ? WHERE id = ?').bind(JSON.stringify(list), photo, nowMs(env), p.id).run();
  return json({ ok: true, photos: list.length });
}

/**
 * Upload of the till's product list (already read on the boss's device from Excel or CSV).
 * rows: [{ barcode, name, category, unit_cost, sell_price, on_hand, reorder_level }]. Matched by barcode, then name.
 */
export async function importProducts({ request, env, store, user }) {
  bossOnly(user);
  const b = await readJson(request);
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) throw bad('The list has no products');
  if (rows.length > 20000) throw bad('That list is too long (20,000 products at most)');
  const { results } = await env.DB.prepare('SELECT id, barcode, name, active FROM products WHERE store_id = ?').bind(store.id).all();
  const byCode = new Map(results.filter((r) => r.barcode).map((r) => [r.barcode, r]));
  const byName = new Map(results.filter((r) => r.active).map((r) => [r.name.toLowerCase(), r]));
  const now = nowMs(env);
  let added = 0, updated = 0;
  const skipped = [];
  const stmts = [];
  const seen = new Set();
  rows.forEach((r, i) => {
    let f;
    try { f = productFields(r, 'boss'); } catch (e) { skipped.push({ row: i + 2, why: e.message }); return; }
    if (!f.name) { skipped.push({ row: i + 2, why: 'No product name' }); return; }
    if (f.barcode && seen.has(f.barcode)) { skipped.push({ row: i + 2, why: 'Same barcode twice in the list' }); return; }
    if (f.barcode) seen.add(f.barcode);
    const hit = (f.barcode && byCode.get(f.barcode)) || byName.get(f.name.toLowerCase());
    if (hit) {
      const keys = Object.keys(f).filter((k) => f[k] !== undefined && f[k] !== null);
      stmts.push(env.DB.prepare(`UPDATE products SET ${keys.map((k) => `${k} = ?`).join(', ')}, active = 1, updated_at = ? WHERE id = ?`).bind(...keys.map((k) => f[k]), now, hit.id));
      updated++;
    } else {
      stmts.push(env.DB.prepare(`INSERT INTO products (id, store_id, barcode, name, category, unit_cost, sell_price, on_hand, reorder_level, reorder_to, updated_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(randomId(), store.id, f.barcode ?? null, f.name, f.category ?? null, f.unit_cost ?? null, f.sell_price ?? null,
        f.on_hand ?? null, f.reorder_level ?? null, f.reorder_to ?? null, now, now));
      added++;
    }
  });
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return json({ added, updated, skipped: skipped.slice(0, 50), skipped_count: skipped.length });
}

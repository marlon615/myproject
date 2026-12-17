// The Power Dashboard for a chain boss: every linked store side by side, photo proof per store, one combined report.
import { HttpError, json, notFound } from '../lib/util.js';
import { getPrices, access, parseJson } from '../lib/store.js';
import { pct } from '../../public/shared/core.js';
import { buildReport } from './counts.js';

export function chainOnly(user) {
  if (user.role !== 'chain' || !user.chain_id) throw new HttpError(403, 'Only the chain boss can see this', 'forbidden');
}

export async function chainStores(env, user) {
  const { results } = await env.DB.prepare('SELECT * FROM stores WHERE chain_id = ? ORDER BY name').bind(user.chain_id).all();
  return results;
}

async function powerOn(env, stores) {
  const prices = await getPrices(env);
  return { on: stores.length >= prices.power_min_stores, min: prices.power_min_stores };
}

export async function overview({ env, user, chain }) {
  chainOnly(user);
  const stores = await chainStores(env, user);
  const power = await powerOn(env, stores);
  const out = [];
  const combined = { value: 0, missing_value: 0, extra_value: 0, expected_value: 0, items: 0 };
  for (const s of stores) {
    const last = await env.DB.prepare("SELECT id, name, approved_at, totals FROM counts WHERE store_id = ? AND status = 'done' ORDER BY approved_at DESC LIMIT 1").bind(s.id).first();
    const open = await env.DB.prepare("SELECT id, name, status, started_at FROM counts WHERE store_id = ? AND status != 'done' ORDER BY started_at DESC LIMIT 1").bind(s.id).first();
    const t = last ? parseJson(last.totals, null) : null;
    if (t) for (const k of Object.keys(combined)) combined[k] += t[k] || 0;
    out.push({ id: s.id, name: s.name, currency: s.currency, timezone: s.timezone, access: access(s, env).state,
      last: last ? { id: last.id, name: last.name, approved_at: last.approved_at, totals: t } : null, open });
  }
  combined.loss_pct = pct(combined.missing_value, combined.expected_value);
  return json({ chain: { id: chain.id, name: chain.name }, power, stores: power.on ? out : out.map((s) => ({ id: s.id, name: s.name })), combined: power.on ? combined : null });
}

/** The chain boss may open any stock take of their own stores, with photo proof. */
export async function storeFor(env, user, storeId) {
  chainOnly(user);
  const stores = await chainStores(env, user);
  const power = await powerOn(env, stores);
  if (!power.on) throw new HttpError(403, `The Power Dashboard turns on when ${power.min} stores are linked`, 'power_off');
  const s = stores.find((x) => x.id === storeId);
  if (!s) throw notFound('Store not found');
  return s;
}

export async function storeCounts({ env, user, params }) {
  const s = await storeFor(env, user, params.store);
  const { results } = await env.DB.prepare('SELECT id, name, status, started_at, approved_at, totals FROM counts WHERE store_id = ? ORDER BY started_at DESC LIMIT 100').bind(s.id).all();
  return json({ store: { id: s.id, name: s.name }, counts: results.map((c) => ({ ...c, totals: parseJson(c.totals, null) })) });
}

export async function storeReport({ env, user, params }) {
  const s = await storeFor(env, user, params.store);
  const c = await env.DB.prepare('SELECT * FROM counts WHERE id = ? AND store_id = ?').bind(params.id, s.id).first();
  if (!c) throw notFound('Stock take not found');
  return json(await buildReport(env, s, c));
}

export async function storeLines({ env, user, params, url }) {
  const s = await storeFor(env, user, params.store);
  const pid = url.searchParams.get('product');
  const { results } = await env.DB.prepare(`SELECT l.id, l.qty, l.method, l.photo_id, l.created_at, u.name who FROM count_lines l JOIN users u ON u.id = l.user_id
    JOIN counts c ON c.id = l.count_id WHERE l.count_id = ? AND c.store_id = ? AND l.product_id = ? AND l.removed = 0 ORDER BY l.created_at`).bind(params.id, s.id, pid).all();
  return json({ lines: results });
}

export async function storePhoto({ env, user, params }) {
  const s = await storeFor(env, user, params.store);
  const p = await env.DB.prepare('SELECT id, data, boxes, created_at FROM count_photos WHERE id = ? AND store_id = ?').bind(params.photo, s.id).first();
  if (!p) throw notFound('Photo not found');
  return json({ ...p, boxes: parseJson(p.boxes, []) });
}

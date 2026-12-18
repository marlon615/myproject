// The kitchen screen: open orders by table, oldest first. Signed in by the private kitchen link.
import { HttpError, json, readJson, nowMs } from '../lib/util.js';
import { kitchenRestaurant } from '../lib/data.js';
import { orderView } from './diner.js';

export async function orders(req, env) {
  const r = await kitchenRestaurant(env, req);
  const now = nowMs(env);
  const rows = (await env.DB.prepare("SELECT * FROM orders WHERE restaurant_id = ? AND (status != 'served' OR updated_at > ?) AND created_at > ? ORDER BY id").bind(r.id, now - 10 * 60000, now - 18 * 3600000).all()).results;
  return json({ restaurant: { name: r.name }, orders: rows.map(orderView), now });
}

const NEXT = { new: ['cooking', 'ready'], cooking: ['ready', 'new'], ready: ['served', 'cooking'], served: ['ready'] };
export async function setStatus(req, env, { id }) {
  const r = await kitchenRestaurant(env, req);
  const { status } = await readJson(req);
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id = ? AND restaurant_id = ?').bind(Number(id), r.id).first();
  if (!o) throw new HttpError(404, 'That order is gone.');
  if (o.status !== status && !(NEXT[o.status] || []).includes(status)) throw new HttpError(409, 'That order has already moved on.');
  await env.DB.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').bind(status, nowMs(env), o.id).run();
  return json({ order: orderView({ ...o, status, updated_at: nowMs(env) }) });
}

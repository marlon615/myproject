// Marlon's private owner dashboard: every restaurant customer, their links, and switching them on or off.
import { HttpError, json, readJson, clean, slugify, sameKey, nowMs, DAY, sha256 } from '../lib/util.js';
import { createRestaurant, DEMO } from '../lib/demo.js';
import { newKey } from '../lib/data.js';

function admin(req, env) {
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 16 || !sameKey(req.headers.get('x-key'), env.ADMIN_KEY)) throw new HttpError(401, 'That admin link is not right.');
}
const links = (env, r, ownerKey, kitchenKey) => ({
  menu: `${env.APP_URL || ''}/r/${r.slug}`,
  owner: ownerKey ? `${env.APP_URL || ''}/owner#key=${ownerKey}` : null,
  kitchen: kitchenKey ? `${env.APP_URL || ''}/kitchen#key=${kitchenKey}` : null,
});

export async function list(req, env) {
  admin(req, env);
  const now = nowMs(env);
  const rows = (await env.DB.prepare(`SELECT r.id, r.slug, r.name, r.status, r.created_at, r.is_demo, r.setup_done,
      (SELECT COUNT(*) FROM diners d WHERE d.restaurant_id = r.id) AS diners,
      (SELECT COUNT(*) FROM orders o WHERE o.restaurant_id = r.id AND o.created_at > ?) AS orders_30d,
      (SELECT COALESCE(SUM(total_cents), 0) FROM orders o WHERE o.restaurant_id = r.id AND o.created_at > ?) AS sales_30d,
      (SELECT COUNT(*) FROM codes c WHERE c.restaurant_id = r.id AND c.used_at IS NOT NULL) AS codes_used,
      (SELECT ROUND(AVG(stars), 1) FROM ratings g WHERE g.restaurant_id = r.id) AS rating
    FROM restaurants r ORDER BY r.created_at DESC`).bind(now - 30 * DAY, now - 30 * DAY).all()).results;
  return json({ restaurants: rows.map((r) => ({ ...r, menu_url: links(env, r).menu })) });
}

/** A new customer restaurant. The owner and kitchen links are shown once: keep them safe. */
export async function create(req, env) {
  admin(req, env);
  const b = await readJson(req);
  const name = clean(b.name, 80);
  if (name.length < 2) throw new HttpError(400, 'Please enter the restaurant name.');
  let slug = slugify(b.slug || name);
  if (slug === 'demo') slug = 'demo-1';
  for (let i = 2; await env.DB.prepare('SELECT id FROM restaurants WHERE slug = ?').bind(slug).first(); i++) slug = `${slugify(b.slug || name)}-${i}`;
  const ownerKey = newKey(), kitchenKey = newKey();
  const r = await createRestaurant(env, { slug, name, ownerKey, kitchenKey, sample: b.sample_menu ? DEMO : { sections: [], offers: [], welcome_line: '', friend_reward: '', birthday_gift: '' }, timezone: b.timezone || 'America/New_York' });
  return json({ restaurant: { id: r.id, slug, name }, links: links(env, r, ownerKey, kitchenKey) }, 201);
}

export async function resetKeys(req, env, { id }) {
  admin(req, env);
  const r = await env.DB.prepare('SELECT * FROM restaurants WHERE id = ?').bind(Number(id)).first();
  if (!r) throw new HttpError(404, 'Not found.');
  const ownerKey = newKey(), kitchenKey = newKey();
  await env.DB.prepare('UPDATE restaurants SET owner_key_hash = ?, kitchen_key_hash = ? WHERE id = ?').bind(await sha256(ownerKey), await sha256(kitchenKey), r.id).run();
  return json({ links: links(env, r, ownerKey, kitchenKey) });
}

export async function setStatus(req, env, { id }) {
  admin(req, env);
  const { status } = await readJson(req);
  if (!['active', 'paused'].includes(status)) throw new HttpError(400, 'Status must be active or paused.');
  await env.DB.prepare('UPDATE restaurants SET status = ? WHERE id = ?').bind(status, Number(id)).run();
  return json({ ok: true });
}

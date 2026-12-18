// Loading restaurants, menus and diners.
import { HttpError, sha256, randomToken, nowMs, DAY } from './util.js';
import { seedDemo } from './demo.js';

export async function restaurantBySlug(env, slug) {
  let r = await env.DB.prepare('SELECT * FROM restaurants WHERE slug = ?').bind(String(slug || '').toLowerCase()).first();
  if (!r && slug === 'demo' && env.DEMO !== 'off') r = await seedDemo(env);
  if (!r) throw new HttpError(404, "We couldn't find that restaurant.");
  if (r.status !== 'active') throw new HttpError(403, 'This menu is resting right now. Please ask your server for a menu.');
  return r;
}

async function byKey(env, column, key) {
  if (!key || String(key).length < 8) return null;
  return env.DB.prepare(`SELECT * FROM restaurants WHERE ${column} = ?`).bind(await sha256(key)).first();
}

/** Owner: the key from the owner link, sent in the x-key header. */
export async function ownerRestaurant(env, req) {
  const key = req.headers.get('x-key');
  let r = await byKey(env, 'owner_key_hash', key);
  if (!r && key === 'demo-owner' && env.DEMO !== 'off') { await restaurantBySlug(env, 'demo'); r = await byKey(env, 'owner_key_hash', key); }
  if (!r) throw new HttpError(401, 'That owner link is not right. Please use the link you were given.');
  return r;
}
export async function kitchenRestaurant(env, req) {
  const key = req.headers.get('x-key');
  let r = await byKey(env, 'kitchen_key_hash', key);
  if (!r && key === 'demo-kitchen' && env.DEMO !== 'off') { await restaurantBySlug(env, 'demo'); r = await byKey(env, 'kitchen_key_hash', key); }
  if (!r) throw new HttpError(401, 'That kitchen link is not right. Please use the link you were given.');
  return r;
}

/** The menu as the diner and the assistant see it. Ingredients are included: they power allergy answers. */
export async function loadMenu(env, r, { all = false } = {}) {
  const [sections, dishes, offers, pop] = await Promise.all([
    env.DB.prepare('SELECT id, name, sort FROM sections WHERE restaurant_id = ? ORDER BY sort, id').bind(r.id).all(),
    env.DB.prepare(`SELECT id, section_id, name, description, price_cents, ingredients, tags, featured, available, sort FROM dishes WHERE restaurant_id = ? ${all ? '' : 'AND available = 1'} ORDER BY sort, id`).bind(r.id).all(),
    env.DB.prepare(`SELECT id, name, active, sort FROM offers WHERE restaurant_id = ? ${all ? '' : 'AND active = 1'} ORDER BY sort, id`).bind(r.id).all(),
    env.DB.prepare('SELECT items FROM orders WHERE restaurant_id = ? AND created_at > ? ORDER BY id DESC LIMIT 300').bind(r.id, nowMs(env) - 30 * DAY).all(),
  ]);
  const count = new Map();
  for (const o of pop.results) for (const it of JSON.parse(o.items)) count.set(it.dish_id, (count.get(it.dish_id) || 0) + it.qty);
  return {
    restaurant: publicRestaurant(r),
    sections: sections.results,
    dishes: dishes.results,
    offers: offers.results,
    popular: [...count].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id]) => id),
  };
}

export function publicRestaurant(r) {
  return { slug: r.slug, name: r.name, welcome_line: r.welcome_line, friend_reward: r.friend_reward, birthday_gift: r.birthday_gift, offer_days: r.offer_days, has_google: !!r.google_review_url, is_demo: !!r.is_demo, tables_count: r.tables_count };
}

export async function dinerByDevice(env, r, device) {
  if (!device || String(device).length < 16) return null;
  return env.DB.prepare('SELECT * FROM diners WHERE restaurant_id = ? AND device_hash = ? ORDER BY id DESC LIMIT 1').bind(r.id, await sha256(device)).first();
}

export const newKey = () => randomToken(18);

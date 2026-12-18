// The restaurant owner's dashboard. Signed in by the private owner link (key sent in the x-key header).
import { HttpError, json, readJson, clean, cleanLong, nowMs, prettyCode, localDate, fmtDate, DAY } from '../lib/util.js';
import { ownerRestaurant, loadMenu, publicRestaurant } from '../lib/data.js';
import { issueCode, codeView, queueText } from '../lib/loyalty.js';
import { orderView } from './diner.js';

const first = (n) => String(n || '').split(' ')[0];

export async function overview(req, env) {
  const r = await ownerRestaurant(env, req);
  const now = nowMs(env);
  const dayStart = now - 18 * 3600000;
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
  const [bills, orders, codes, ratings, diners, texts, newDiners] = await Promise.all([
    q('SELECT id, table_no, created_at FROM bills WHERE restaurant_id = ? AND done_at IS NULL ORDER BY id', r.id).all(),
    q('SELECT status, total_cents FROM orders WHERE restaurant_id = ? AND created_at > ?', r.id, dayStart).all(),
    q('SELECT COUNT(*) AS n FROM codes WHERE restaurant_id = ? AND used_at IS NULL AND expires_at > ?', r.id, now).first('n'),
    q('SELECT AVG(stars) AS avg, COUNT(*) AS n FROM ratings WHERE restaurant_id = ? AND created_at > ?', r.id, now - 30 * DAY).first(),
    q('SELECT COUNT(*) AS n FROM diners WHERE restaurant_id = ?', r.id).first('n'),
    q("SELECT COUNT(*) AS n FROM texts WHERE restaurant_id = ? AND status = 'held'", r.id).first('n'),
    q('SELECT COUNT(*) AS n FROM diners WHERE restaurant_id = ? AND created_at > ?', r.id, dayStart).first('n'),
  ]);
  const o = orders.results;
  return json({
    restaurant: { ...publicRestaurant(r), google_review_url: r.google_review_url, timezone: r.timezone, setup_done: !!r.setup_done, extension_days: r.extension_days },
    bills: bills.results,
    today: { orders: o.length, open: o.filter((x) => x.status !== 'served').length, sales_cents: o.reduce((s, x) => s + x.total_cents, 0), new_diners: newDiners },
    open_codes: codes, diners, held_texts: texts,
    rating: { avg: ratings.avg ? Math.round(ratings.avg * 10) / 10 : null, count: ratings.n },
  });
}

export async function updateRestaurant(req, env) {
  const r = await ownerRestaurant(env, req);
  const b = await readJson(req);
  const set = {};
  if (b.name !== undefined) { set.name = clean(b.name, 80); if (set.name.length < 2) throw new HttpError(400, 'Please enter the restaurant name.'); }
  if (b.welcome_line !== undefined) set.welcome_line = clean(b.welcome_line, 160);
  if (b.friend_reward !== undefined) set.friend_reward = clean(b.friend_reward, 120);
  if (b.birthday_gift !== undefined) set.birthday_gift = clean(b.birthday_gift, 120);
  if (b.google_review_url !== undefined) {
    const u = clean(b.google_review_url, 400);
    if (u && !/^https:\/\/[^\s]+$/.test(u)) throw new HttpError(400, 'The Google review link should start with https://');
    set.google_review_url = u;
  }
  if (b.tables_count !== undefined) set.tables_count = Math.max(1, Math.min(300, Math.floor(Number(b.tables_count) || 1)));
  if (b.timezone !== undefined) { try { new Intl.DateTimeFormat('en', { timeZone: b.timezone }); set.timezone = b.timezone; } catch { throw new HttpError(400, 'Unknown time zone.'); } }
  if (b.setup_done !== undefined) set.setup_done = b.setup_done ? 1 : 0;
  const keys = Object.keys(set);
  if (keys.length) await env.DB.prepare(`UPDATE restaurants SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), r.id).run();
  return json({ ok: true });
}

// ---- Menu ----
export async function getMenu(req, env) {
  const r = await ownerRestaurant(env, req);
  return json(await loadMenu(env, r, { all: true }));
}
async function ownSection(env, r, id) {
  if (id === null || id === undefined || id === '') return null;
  const s = await env.DB.prepare('SELECT id FROM sections WHERE id = ? AND restaurant_id = ?').bind(Number(id), r.id).first();
  if (!s) throw new HttpError(404, 'That section is gone.');
  return s.id;
}
export async function addSection(req, env) {
  const r = await ownerRestaurant(env, req);
  const name = clean((await readJson(req)).name, 60);
  if (!name) throw new HttpError(400, 'Please name the section.');
  const sort = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS s FROM sections WHERE restaurant_id = ?').bind(r.id).first('s');
  return json({ section: await env.DB.prepare('INSERT INTO sections (restaurant_id, name, sort) VALUES (?, ?, ?) RETURNING id, name, sort').bind(r.id, name, sort).first() }, 201);
}
export async function updateSection(req, env, { id }) {
  const r = await ownerRestaurant(env, req);
  const b = await readJson(req);
  await ownSection(env, r, id);
  if (b.name !== undefined) await env.DB.prepare('UPDATE sections SET name = ? WHERE id = ?').bind(clean(b.name, 60) || 'Menu', Number(id)).run();
  if (b.sort !== undefined) await env.DB.prepare('UPDATE sections SET sort = ? WHERE id = ?').bind(Number(b.sort) || 0, Number(id)).run();
  return json({ ok: true });
}
export async function deleteSection(req, env, { id }) {
  const r = await ownerRestaurant(env, req);
  await ownSection(env, r, id);
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM dishes WHERE section_id = ?').bind(Number(id)).first('n');
  if (n) throw new HttpError(409, 'Move or remove the dishes in this section first.');
  await env.DB.prepare('DELETE FROM sections WHERE id = ?').bind(Number(id)).run();
  return json({ ok: true });
}
function dishFields(b) {
  const f = {};
  if (b.name !== undefined) { f.name = clean(b.name, 80); if (!f.name) throw new HttpError(400, 'Please name the dish.'); }
  if (b.description !== undefined) f.description = clean(b.description, 300);
  if (b.price !== undefined) { const p = Math.round(Number(String(b.price).replace(/[$,\s]/g, '')) * 100); if (!(p >= 0 && p < 1e7)) throw new HttpError(400, 'Please check the price.'); f.price_cents = p; }
  if (b.ingredients !== undefined) f.ingredients = cleanLong(b.ingredients, 1000).replace(/\s*\n\s*/g, ', ');
  if (b.tags !== undefined) f.tags = clean(b.tags, 200).toLowerCase();
  if (b.featured !== undefined) f.featured = b.featured ? 1 : 0;
  if (b.available !== undefined) f.available = b.available ? 1 : 0;
  return f;
}
export async function addDish(req, env) {
  const r = await ownerRestaurant(env, req);
  const b = await readJson(req);
  const f = { name: '', description: '', price_cents: 0, ingredients: '', tags: '', featured: 0, available: 1, ...dishFields(b) };
  if (!f.name) throw new HttpError(400, 'Please name the dish.');
  const sid = await ownSection(env, r, b.section_id);
  const sort = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS s FROM dishes WHERE restaurant_id = ? AND section_id IS ?').bind(r.id, sid).first('s');
  const d = await env.DB.prepare('INSERT INTO dishes (restaurant_id, section_id, name, description, price_cents, ingredients, tags, featured, available, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *')
    .bind(r.id, sid, f.name, f.description, f.price_cents, f.ingredients, f.tags, f.featured, f.available, sort).first();
  return json({ dish: d }, 201);
}
export async function updateDish(req, env, { id }) {
  const r = await ownerRestaurant(env, req);
  const b = await readJson(req);
  const d = await env.DB.prepare('SELECT id FROM dishes WHERE id = ? AND restaurant_id = ?').bind(Number(id), r.id).first();
  if (!d) throw new HttpError(404, 'That dish is gone.');
  const f = dishFields(b);
  if (b.section_id !== undefined) f.section_id = await ownSection(env, r, b.section_id);
  const keys = Object.keys(f);
  if (keys.length) await env.DB.prepare(`UPDATE dishes SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => f[k]), d.id).run();
  return json({ dish: await env.DB.prepare('SELECT * FROM dishes WHERE id = ?').bind(d.id).first() });
}
export async function deleteDish(req, env, { id }) {
  const r = await ownerRestaurant(env, req);
  await env.DB.prepare('DELETE FROM dishes WHERE id = ? AND restaurant_id = ?').bind(Number(id), r.id).run();
  return json({ ok: true });
}

// ---- Free treats ----
export async function addOffer(req, env) {
  const r = await ownerRestaurant(env, req);
  const name = clean((await readJson(req)).name, 80);
  if (!name) throw new HttpError(400, 'Please describe the free treat.');
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM offers WHERE restaurant_id = ? AND active = 1').bind(r.id).first('n');
  if (n >= 6) throw new HttpError(409, 'Six free treats is the most. Three works best.');
  return json({ offer: await env.DB.prepare('INSERT INTO offers (restaurant_id, name, sort) VALUES (?, ?, ?) RETURNING *').bind(r.id, name, n).first() }, 201);
}
export async function updateOffer(req, env, { id }) {
  const r = await ownerRestaurant(env, req);
  const b = await readJson(req);
  if (b.name !== undefined) await env.DB.prepare('UPDATE offers SET name = ? WHERE id = ? AND restaurant_id = ?').bind(clean(b.name, 80) || 'Free treat', Number(id), r.id).run();
  if (b.active !== undefined) await env.DB.prepare('UPDATE offers SET active = ? WHERE id = ? AND restaurant_id = ?').bind(b.active ? 1 : 0, Number(id), r.id).run();
  return json({ ok: true });
}

// ---- Codes ----
async function codeRow(env, r, where, ...args) {
  return env.DB.prepare(`SELECT c.*, d.name AS diner_name, d.phone, d.referred_by FROM codes c JOIN diners d ON d.id = c.diner_id WHERE c.restaurant_id = ? AND ${where}`).bind(r.id, ...args).first();
}
function codeStatus(c, now) { return c.used_at ? 'used' : c.expires_at <= now ? 'expired' : 'ready'; }
const codeOut = (c, r, now) => ({ ...codeView(c, r.timezone), diner: c.diner_name, phone_end: String(c.phone).slice(-4), status: codeStatus(c, now), used_on: c.used_at ? fmtDate(c.used_at, r.timezone) : null });

export async function listCodes(req, env) {
  const r = await ownerRestaurant(env, req);
  const now = nowMs(env);
  const rows = (await env.DB.prepare('SELECT c.*, d.name AS diner_name, d.phone FROM codes c JOIN diners d ON d.id = c.diner_id WHERE c.restaurant_id = ? ORDER BY c.used_at IS NOT NULL, c.expires_at < ?, c.created_at DESC LIMIT 500').bind(r.id, now).all()).results;
  return json({ codes: rows.map((c) => codeOut(c, r, now)) });
}
export async function checkCode(req, env) {
  const r = await ownerRestaurant(env, req);
  const code = String((await readJson(req)).code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const c2 = code.length >= 4 && await codeRow(env, r, 'c.code = ?', code);
  if (!c2) throw new HttpError(404, "That code isn't one of ours. Please check the letters again.");
  return json({ code: codeOut(c2, r, nowMs(env)) });
}
/** Mark a code used. Works once. When a friend's first treat is used, the person who invited them earns their reward. */
export async function useCode(req, env, { id }) {
  const r = await ownerRestaurant(env, req);
  const now = nowMs(env);
  const c = await codeRow(env, r, 'c.id = ?', Number(id));
  if (!c) throw new HttpError(404, 'That code is gone.');
  if (c.used_at) throw new HttpError(409, `That code was already used on ${fmtDate(c.used_at, r.timezone)}.`);
  if (c.expires_at <= now) throw new HttpError(409, `That code ran out on ${fmtDate(c.expires_at - 1, r.timezone)}.`);
  const res = await env.DB.prepare('UPDATE codes SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(now, c.id).run();
  if (!res.meta.changes) throw new HttpError(409, 'That code was just used.');
  let friendReward = null;
  if (c.kind === 'welcome' && c.referred_by) {
    const inviter = await env.DB.prepare('SELECT * FROM diners WHERE id = ?').bind(c.referred_by).first();
    const already = inviter && await env.DB.prepare("SELECT id FROM codes WHERE kind = 'friend' AND for_friend_id = ?").bind(c.diner_id).first();
    if (inviter && !already) {
      const fc = await issueCode(env, r, inviter, { kind: 'friend', reward: r.friend_reward, forFriend: c.diner_id });
      await queueText(env, r, inviter, 'friend_reward', `Thank you for bringing ${first(c.diner_name)} to ${r.name}, ${first(inviter.name)}! Your reward: ${r.friend_reward.charAt(0).toLowerCase() + r.friend_reward.slice(1)}. Show code ${prettyCode(fc.code)} within ${r.offer_days} days.`, `friend:${fc.id}`);
      friendReward = { to: inviter.name, code: prettyCode(fc.code) };
    }
  }
  return json({ code: codeOut({ ...c, used_at: now }, r, now), friend_reward: friendReward });
}

// ---- Customers, ratings, texts, bills, orders ----
export async function customers(req, env) {
  const r = await ownerRestaurant(env, req);
  const rows = (await env.DB.prepare(`SELECT d.id, d.name, d.phone, d.email, d.bday_month, d.bday_day, d.text_consent, d.visits, d.last_visit_day, d.created_at, d.signed_up_by,
      (SELECT name FROM diners x WHERE x.id = d.referred_by) AS invited_by,
      (SELECT COUNT(*) FROM diners y WHERE y.referred_by = d.id) AS friends_brought,
      (SELECT COALESCE(SUM(total_cents), 0) FROM orders o WHERE o.diner_id = d.id) AS spent_cents
    FROM diners d WHERE d.restaurant_id = ? ORDER BY d.created_at DESC LIMIT 2000`).bind(r.id).all()).results;
  return json({ customers: rows });
}
/** A customer sheet the owner can open in any spreadsheet app. */
export async function customersCsv(req, env) {
  const r = await ownerRestaurant(env, req);
  const rows = (await env.DB.prepare('SELECT name, phone, email, bday_month, bday_day, text_consent, visits, last_visit_day FROM diners WHERE restaurant_id = ? ORDER BY name').bind(r.id).all()).results;
  const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };
  const csv = ['Name,Phone,Email,Birthday,Texts OK,Visits,Last visit', ...rows.map((d) => [d.name, d.phone, d.email, d.bday_month ? `${d.bday_month}/${d.bday_day}` : '', d.text_consent ? 'Yes' : 'No', d.visits, d.last_visit_day].map(esc).join(','))].join('\n');
  return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="customers.csv"', 'cache-control': 'no-store' } });
}
export async function ratings(req, env) {
  const r = await ownerRestaurant(env, req);
  const rows = (await env.DB.prepare('SELECT g.id, g.stars, g.comment, g.table_no, g.created_at, d.name, d.phone FROM ratings g LEFT JOIN diners d ON d.id = g.diner_id WHERE g.restaurant_id = ? ORDER BY g.id DESC LIMIT 500').bind(r.id).all()).results;
  return json({ ratings: rows });
}
export async function texts(req, env) {
  const r = await ownerRestaurant(env, req);
  const rows = (await env.DB.prepare('SELECT t.id, t.kind, t.body, t.status, t.created_at, d.name FROM texts t JOIN diners d ON d.id = t.diner_id WHERE t.restaurant_id = ? ORDER BY t.id DESC LIMIT 300').bind(r.id).all()).results;
  return json({ texts: rows, texting_on: false });
}
export async function bills(req, env) {
  const r = await ownerRestaurant(env, req);
  return json({ bills: (await env.DB.prepare('SELECT id, table_no, created_at FROM bills WHERE restaurant_id = ? AND done_at IS NULL ORDER BY id').bind(r.id).all()).results });
}
export async function billDone(req, env, { id }) {
  const r = await ownerRestaurant(env, req);
  await env.DB.prepare('UPDATE bills SET done_at = ? WHERE id = ? AND restaurant_id = ?').bind(nowMs(env), Number(id), r.id).run();
  return json({ ok: true });
}
export async function todaysOrders(req, env) {
  const r = await ownerRestaurant(env, req);
  const rows = (await env.DB.prepare('SELECT * FROM orders WHERE restaurant_id = ? AND created_at > ? ORDER BY id DESC').bind(r.id, nowMs(env) - 18 * 3600000).all()).results;
  return json({ orders: rows.map(orderView) });
}
export async function chats(req, env) {
  const r = await ownerRestaurant(env, req);
  const rows = (await env.DB.prepare(`SELECT c.visit_id, c.role, c.text, c.created_at, v.table_no FROM chat c JOIN visits v ON v.id = c.visit_id WHERE c.restaurant_id = ? AND c.created_at > ? ORDER BY c.id DESC LIMIT 200`).bind(r.id, nowMs(env) - 2 * DAY).all()).results;
  return json({ chat: rows, today: localDate(nowMs(env), r.timezone).iso });
}

// Everything the diner's phone talks to. No sign-in: a table visit id and a device token held by the phone.
import { HttpError, json, readJson, clean, cleanPhone, cleanEmail, randomToken, sha256, nowMs, localDate, prettyCode } from '../lib/util.js';
import { restaurantBySlug, loadMenu, dinerByDevice } from '../lib/data.js';
import { issueCode, codeView, queueText } from '../lib/loyalty.js';
import { smartAnswer } from '../lib/claude.js';

export const CONSENT_TEXT = (name) => `Yes, text me about my free treat, birthday offers and specials from ${name}. Up to 4 messages a month. Message and data rates may apply. Reply STOP to opt out or HELP for help. You don't have to agree to get your free treat.`;

/** Allow `max` hits per hour per address and action. */
export async function limit(env, req, action, max) {
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  const key = `${action}:${ip}`;
  const now = nowMs(env);
  const row = await env.DB.prepare('SELECT n, reset_at FROM hits WHERE key = ?').bind(key).first();
  if (!row || row.reset_at < now) { await env.DB.prepare('INSERT OR REPLACE INTO hits (key, n, reset_at) VALUES (?, 1, ?)').bind(key, now + 3600000).run(); return; }
  if (row.n >= max) throw new HttpError(429, 'Too many tries from this connection. Please ask your server for help.');
  await env.DB.prepare('UPDATE hits SET n = n + 1 WHERE key = ?').bind(key).run();
}

async function getVisit(env, r, id) {
  const v = id && await env.DB.prepare('SELECT * FROM visits WHERE id = ? AND restaurant_id = ?').bind(String(id), r.id).first();
  if (!v) throw new HttpError(404, 'Please scan the table code again.');
  return v;
}

const first = (n) => String(n || '').split(' ')[0];
const inviteUrl = (env, r, d) => `${env.APP_URL || ''}/r/${r.slug}/i/${d.invite_token}`;

async function dinerBundle(env, r, d) {
  if (!d) return null;
  const codes = (await env.DB.prepare('SELECT * FROM codes WHERE diner_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY expires_at').bind(d.id, nowMs(env)).all()).results;
  const last = await env.DB.prepare('SELECT items FROM orders WHERE diner_id = ? ORDER BY id DESC LIMIT 1').bind(d.id).first();
  return {
    name: d.name, first_name: first(d.name), visits: d.visits,
    codes: codes.map((c) => codeView(c, r.timezone)),
    invite_url: inviteUrl(env, r, d),
    last_order: last ? JSON.parse(last.items).map((i) => ({ dish_id: i.dish_id, name: i.name })) : [],
  };
}

export async function menu(req, env, { slug }) {
  const r = await restaurantBySlug(env, slug);
  return json(await loadMenu(env, r), 200, { 'cache-control': 'no-cache' });
}

/** The scan: open a table visit, recognise a returning diner on this phone, read an invite link. */
export async function start(req, env, { slug }) {
  const r = await restaurantBySlug(env, slug);
  const b = await readJson(req);
  const table = clean(b.table, 12);
  const now = nowMs(env);
  const today = localDate(now, r.timezone).iso;
  let d = await dinerByDevice(env, r, b.device);
  if (d && d.last_visit_day !== today) {
    await env.DB.prepare('UPDATE diners SET visits = visits + 1, last_visit_day = ? WHERE id = ?').bind(today, d.id).run();
    d = { ...d, visits: d.visits + 1, last_visit_day: today };
  }
  // A reload or a second look within a few hours keeps the same table visit (and its orders and bill).
  let visitId = null;
  if (b.resume) {
    const old = await env.DB.prepare('SELECT id, table_no, diner_id, started_at FROM visits WHERE id = ? AND restaurant_id = ?').bind(clean(b.resume, 40), r.id).first();
    if (old && now - old.started_at < 5 * 3600000 && (!table || old.table_no === table) && (!old.diner_id || old.diner_id === d?.id)) {
      visitId = old.id;
      if (!old.diner_id && d) await env.DB.prepare('UPDATE visits SET diner_id = ? WHERE id = ?').bind(d.id, old.id).run();
    }
  }
  if (!visitId) {
    visitId = randomToken(16);
    await env.DB.prepare('INSERT INTO visits (id, restaurant_id, table_no, diner_id, started_at) VALUES (?, ?, ?, ?, ?)').bind(visitId, r.id, table, d?.id ?? null, now).run();
  }
  let inviter = null;
  if (b.invite) {
    const inv = await env.DB.prepare('SELECT id, name FROM diners WHERE restaurant_id = ? AND invite_token = ?').bind(r.id, clean(b.invite, 64)).first();
    if (inv && inv.id !== d?.id) inviter = first(inv.name);
  }
  return json({ visit_id: visitId, table: table || (await env.DB.prepare('SELECT table_no FROM visits WHERE id = ?').bind(visitId).first('table_no')) || '', menu: await loadMenu(env, r), diner: await dinerBundle(env, r, d), inviter, consent_text: CONSENT_TEXT(r.name) });
}

/** Free-treat sign-up. On a staff phone (staff: true) the phone is not linked to the diner. */
export async function signup(req, env, { slug }) {
  const r = await restaurantBySlug(env, slug);
  const b = await readJson(req);
  await limit(env, req, 'signup', b.staff ? 120 : 15);
  const name = clean(b.name, 60);
  const phone = cleanPhone(b.phone);
  const email = b.email ? cleanEmail(b.email) : '';
  const month = Number(b.bday_month), day = Number(b.bday_day);
  const errors = {};
  if (name.length < 2) errors.name = 'Please tell us your name.';
  if (!phone) errors.phone = 'Please check the phone number.';
  if (b.email && !email) errors.email = 'Please check the email address.';
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1])) errors.birthday = 'Please pick your birthday month and day.';
  const offer = await env.DB.prepare('SELECT * FROM offers WHERE id = ? AND restaurant_id = ? AND active = 1').bind(Number(b.offer_id), r.id).first();
  if (!offer) errors.offer = 'Please pick your free treat.';
  if (Object.keys(errors).length) throw new HttpError(400, Object.values(errors)[0], { errors });
  const visit = b.visit_id ? await getVisit(env, r, b.visit_id) : null;
  const now = nowMs(env);
  const consent = b.consent === true;
  const deviceHash = !b.staff && b.device && String(b.device).length >= 16 ? await sha256(b.device) : null;

  const existing = await env.DB.prepare('SELECT * FROM diners WHERE restaurant_id = ? AND phone = ?').bind(r.id, phone).first();
  if (existing) {
    // Already signed up: no second welcome treat, and nothing about that person is shown on this phone
    // (anyone could type someone else's number). Staff can look them up on the owner dashboard.
    return json({ already: true, diner: null });
  }

  let referredBy = null;
  if (b.invite) referredBy = (await env.DB.prepare('SELECT id FROM diners WHERE restaurant_id = ? AND invite_token = ?').bind(r.id, clean(b.invite, 64)).first())?.id ?? null;
  const today = localDate(now, r.timezone).iso;
  const d = await env.DB.prepare(`INSERT INTO diners (restaurant_id, name, phone, email, bday_month, bday_day, text_consent, consent_at, consent_text, device_hash, invite_token, referred_by, signed_up_by, last_visit_day, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
    .bind(r.id, name, phone, email || '', month, day, consent ? 1 : 0, consent ? now : null, consent ? CONSENT_TEXT(r.name) : '', deviceHash, randomToken(9), referredBy, b.staff ? 'staff' : 'self', today, now).first();
  if (visit && !b.staff) await env.DB.prepare('UPDATE visits SET diner_id = ? WHERE id = ?').bind(d.id, visit.id).run();
  const code = await issueCode(env, r, d, { kind: 'welcome', reward: offer.name });
  await queueText(env, r, d, 'welcome', `Welcome to the ${r.name} family, ${first(name)}! Your free ${offer.name.toLowerCase()} is waiting on your next visit. Show code ${prettyCode(code.code)} within ${r.offer_days} days.`, `welcome:${d.id}`);
  return json({ diner: await dinerBundle(env, r, d), code: codeView(code, r.timezone) }, 201);
}

export async function chat(req, env, { slug }) {
  const r = await restaurantBySlug(env, slug);
  const b = await readJson(req);
  await limit(env, req, 'chat', 300);
  const v = await getVisit(env, r, b.visit_id);
  const message = clean(b.message, 500);
  const m = await loadMenu(env, r);
  const d = v.diner_id ? await env.DB.prepare('SELECT * FROM diners WHERE id = ?').bind(v.diner_id).first() : null;
  const last = d ? await env.DB.prepare('SELECT items FROM orders WHERE diner_id = ? ORDER BY id DESC LIMIT 1').bind(d.id).first() : null;
  const out = await smartAnswer(env, message, m, { name: d ? first(d.name) : '', lastOrderDishIds: last ? JSON.parse(last.items).map((i) => i.dish_id) : [] });
  const now = nowMs(env);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO chat (restaurant_id, visit_id, diner_id, role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(r.id, v.id, v.diner_id, 'diner', message, now),
    env.DB.prepare('INSERT INTO chat (restaurant_id, visit_id, diner_id, role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(r.id, v.id, v.diner_id, 'assistant', out.text, now + 1),
  ]);
  return json(out);
}

/** The order goes straight to the kitchen screen. Prices come from the menu, never from the phone. */
export async function order(req, env, { slug }) {
  const r = await restaurantBySlug(env, slug);
  const b = await readJson(req);
  await limit(env, req, 'order', 120);
  const v = await getVisit(env, r, b.visit_id);
  const ref = clean(b.client_ref, 64);
  if (ref.length < 8) throw new HttpError(400, 'Please try sending the order again.');
  const dup = await env.DB.prepare('SELECT * FROM orders WHERE restaurant_id = ? AND client_ref = ?').bind(r.id, ref).first();
  if (dup) return json({ order: orderView(dup) });
  const dishes = new Map((await env.DB.prepare('SELECT id, name, price_cents FROM dishes WHERE restaurant_id = ? AND available = 1').bind(r.id).all()).results.map((d) => [d.id, d]));
  const items = [];
  for (const it of Array.isArray(b.items) ? b.items.slice(0, 40) : []) {
    const d = dishes.get(Number(it.dish_id));
    const qty = Math.max(1, Math.min(20, Math.floor(Number(it.qty) || 1)));
    if (!d) throw new HttpError(409, 'One of those dishes just sold out. Please check your order.');
    items.push({ dish_id: d.id, name: d.name, qty, price_cents: d.price_cents, note: clean(it.note, 120) });
  }
  if (!items.length) throw new HttpError(400, 'Your order is empty.');
  const table = clean(b.table, 12) || v.table_no;
  if (!table) throw new HttpError(400, 'Which table are you at?');
  const now = nowMs(env);
  const startOfDay = now - 18 * 3600000;
  const n = await env.DB.prepare('SELECT COALESCE(MAX(number), 0) AS n FROM orders WHERE restaurant_id = ? AND created_at > ?').bind(r.id, startOfDay).first('n');
  const total = items.reduce((s, i) => s + i.qty * i.price_cents, 0);
  const o = await env.DB.prepare(`INSERT INTO orders (restaurant_id, number, visit_id, diner_id, table_no, items, note, total_cents, client_ref, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`).bind(r.id, (n % 999) + 1, v.id, v.diner_id, table, JSON.stringify(items), clean(b.note, 200), total, ref, now, now).first();
  return json({ order: orderView(o) }, 201);
}

export function orderView(o) {
  return { id: o.id, number: o.number, table: o.table_no, items: JSON.parse(o.items), note: o.note, total_cents: o.total_cents, status: o.status, created_at: o.created_at, updated_at: o.updated_at };
}

export async function visitState(req, env, { slug, visit }) {
  const r = await restaurantBySlug(env, slug);
  const v = await getVisit(env, r, visit);
  const orders = (await env.DB.prepare('SELECT * FROM orders WHERE visit_id = ? ORDER BY id').bind(v.id).all()).results.map(orderView);
  const bill = await env.DB.prepare('SELECT created_at, done_at FROM bills WHERE visit_id = ? ORDER BY id DESC LIMIT 1').bind(v.id).first();
  const rated = await env.DB.prepare('SELECT stars FROM ratings WHERE visit_id = ?').bind(v.id).first();
  return json({ orders, bill, rated: rated?.stars ?? null });
}

export async function bill(req, env, { slug }) {
  const r = await restaurantBySlug(env, slug);
  const b = await readJson(req);
  const v = await getVisit(env, r, b.visit_id);
  const table = clean(b.table, 12) || v.table_no || '?';
  const open = await env.DB.prepare('SELECT id FROM bills WHERE visit_id = ? AND done_at IS NULL').bind(v.id).first();
  if (!open) await env.DB.prepare('INSERT INTO bills (restaurant_id, visit_id, table_no, created_at) VALUES (?, ?, ?, ?)').bind(r.id, v.id, table, nowMs(env)).run();
  return json({ ok: true, table });
}

export async function rating(req, env, { slug }) {
  const r = await restaurantBySlug(env, slug);
  const b = await readJson(req);
  const v = await getVisit(env, r, b.visit_id);
  const stars = Math.floor(Number(b.stars));
  if (!(stars >= 1 && stars <= 5)) throw new HttpError(400, 'Please pick from 1 to 5 stars.');
  await env.DB.prepare('INSERT INTO ratings (restaurant_id, visit_id, diner_id, table_no, stars, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(visit_id) DO UPDATE SET stars = excluded.stars, comment = excluded.comment')
    .bind(r.id, v.id, v.diner_id, v.table_no, stars, clean(b.comment, 1000), nowMs(env)).run();
  return json({ ok: true, google_url: stars >= 4 && r.google_review_url ? r.google_review_url : null });
}


// Marlon's private owner dashboard: every store, payments, prices, and Power Dashboards for chains of 5 or more stores.
import { HttpError, bad, json, notFound, nowMs, randomId, randomToken, readJson, str, int, emailParam, timingSafeEqual, sha256Hex } from '../lib/util.js';
import { createSession, destroySession, hashPassword, validatePassword, rateLimit, clientIp } from '../lib/auth.js';
import { getPrices, today, addMonths, access, monthlyPrice, linksAllowed, parseJson } from '../lib/store.js';
import { DEFAULT_PRICES } from '../../public/shared/core.js';

export async function ownerLogin({ request, env }) {
  if (!(await rateLimit(env, 'owner:' + clientIp(request), 8, 900000))) throw new HttpError(429, 'Too many tries. Wait 15 minutes.', 'rate');
  const b = await readJson(request);
  if (!env.OWNER_KEY || !timingSafeEqual(await sha256Hex(String(b.key || '')), await sha256Hex(env.OWNER_KEY))) throw new HttpError(401, 'That owner key is not right', 'bad_login');
  return json({ ok: true }, 200, { 'set-cookie': await createSession(env, 'owner') });
}

export async function ownerLogout({ request, env }) {
  return json({ ok: true }, 200, { 'set-cookie': await destroySession(env, request, 'owner') });
}

export async function overview({ env }) {
  const prices = await getPrices(env);
  const { results: stores } = await env.DB.prepare(`SELECT s.*,
      (SELECT name FROM users u WHERE u.store_id = s.id AND u.role = 'boss' LIMIT 1) boss_name,
      (SELECT email FROM users u WHERE u.store_id = s.id AND u.role = 'boss' LIMIT 1) boss_email,
      (SELECT COUNT(*) FROM users u WHERE u.store_id = s.id AND u.role = 'counter' AND u.active = 1) counters,
      (SELECT COUNT(*) FROM products p WHERE p.store_id = s.id AND p.active = 1) products,
      (SELECT COUNT(*) FROM counts c WHERE c.store_id = s.id) counts,
      (SELECT name FROM chains ch WHERE ch.id = s.chain_id) chain_name
    FROM stores s ORDER BY s.created_at DESC`).all();
  const { results: chains } = await env.DB.prepare(`SELECT ch.*, (SELECT COUNT(*) FROM stores s WHERE s.chain_id = ch.id) stores,
      (SELECT email FROM users u WHERE u.chain_id = ch.id AND u.role = 'chain' LIMIT 1) login_email FROM chains ch ORDER BY ch.created_at DESC`).all();
  let monthly = 0, paying = 0;
  const list = stores.map((s) => {
    const a = access(s, env);
    if (a.usable) { paying++; monthly += monthlyPrice(s, prices); }
    return { id: s.id, name: s.name, boss_name: s.boss_name, boss_email: s.boss_email, status: s.status, paid_until: s.paid_until, access: a.state,
      extra_links: s.extra_links, links: linksAllowed(s, prices), counters: s.counters, products: s.products, counts: s.counts,
      monthly: monthlyPrice(s, prices), chain_id: s.chain_id, chain_name: s.chain_name, created_at: s.created_at, last_active_at: s.last_active_at };
  });
  return json({ stores: list, chains, prices, defaults: DEFAULT_PRICES, totals: { stores: stores.length, paying, monthly } });
}

/** Mark months paid (PayPal money arrived), switch a store off or on, give extra counting links. */
export async function updateStore({ request, env, params }) {
  const s = await env.DB.prepare('SELECT * FROM stores WHERE id = ?').bind(params.id).first();
  if (!s) throw notFound('Store not found');
  const b = await readJson(request);
  const prices = await getPrices(env);
  const stmts = [];
  let paidUntil = s.paid_until, status = s.status;
  if (b.months !== undefined) {
    const months = int(b.months, { field: 'Months', min: 1, max: 24, required: true });
    const t = today(env, s.timezone);
    const from = paidUntil && paidUntil >= t ? paidUntil : t;
    paidUntil = addMonths(from, months);
    if (status === 'unpaid') status = 'active';
    const amount = b.amount !== undefined ? int(b.amount, { field: 'Amount', min: 0, max: 1e8 }) : monthlyPrice(s, prices) * months;
    stmts.push(env.DB.prepare('INSERT INTO payments (id, store_id, amount, months, note, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(randomId(), s.id, amount, months, str(b.note, { max: 120 }) || null, nowMs(env)));
  }
  if (b.paid_until !== undefined) {
    if (b.paid_until !== null && !/^\d{4}-\d{2}-\d{2}$/.test(b.paid_until)) throw bad('Date must look like 2027-01-31');
    paidUntil = b.paid_until;
  }
  if (b.status !== undefined) {
    if (!['unpaid', 'active', 'off'].includes(b.status)) throw bad('Unknown status');
    status = b.status;
  }
  const extra = b.extra_links !== undefined ? int(b.extra_links, { field: 'Extra links', min: 0, max: 200 }) : s.extra_links;
  stmts.push(env.DB.prepare('UPDATE stores SET paid_until = ?, status = ?, extra_links = ? WHERE id = ?').bind(paidUntil, status, extra, s.id));
  await env.DB.batch(stmts);
  return json({ ok: true, paid_until: paidUntil, status });
}

export async function payments({ env, params }) {
  const { results } = await env.DB.prepare('SELECT * FROM payments WHERE store_id = ? ORDER BY created_at DESC').bind(params.id).all();
  return json({ payments: results });
}

/** A new password for a boss who forgot theirs. Shown once to Marlon to pass on. */
export async function resetBoss({ env, params }) {
  const u = await env.DB.prepare("SELECT * FROM users WHERE store_id = ? AND role = 'boss'").bind(params.id).first();
  if (!u) throw notFound('Boss not found');
  const pw = randomToken(5);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(pw), u.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
  ]);
  return json({ email: u.email, password: pw });
}

export async function setPrices({ request, env }) {
  const b = await readJson(request);
  const cur = await getPrices(env);
  const next = {
    store_monthly: b.store_monthly !== undefined ? int(b.store_monthly, { field: 'Store price', min: 0, max: 1e7 }) : cur.store_monthly,
    links_included: b.links_included !== undefined ? int(b.links_included, { field: 'Links included', min: 1, max: 100 }) : cur.links_included,
    extra_link_monthly: b.extra_link_monthly !== undefined ? int(b.extra_link_monthly, { field: 'Extra link price', min: 0, max: 1e6 }) : cur.extra_link_monthly,
    power_min_stores: b.power_min_stores !== undefined ? int(b.power_min_stores, { field: 'Stores for a Power Dashboard', min: 2, max: 1000 }) : cur.power_min_stores,
  };
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('prices', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(next)).run();
  return json({ prices: next });
}

/** A Power Dashboard: a chain, its boss's login, and the stores linked to it. Never sold online. */
export async function createChain({ request, env }) {
  const b = await readJson(request);
  const name = str(b.name, { field: 'Chain name', required: true, max: 80 });
  const boss = str(b.boss_name, { field: 'Chain boss name', required: true, max: 60 });
  const email = emailParam(b.email);
  const password = validatePassword(b.password);
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) throw bad('That email already has a login');
  const id = randomId(), now = nowMs(env);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO chains (id, name, created_at) VALUES (?, ?, ?)').bind(id, name, now),
    env.DB.prepare('INSERT INTO users (id, chain_id, role, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(randomId(), id, 'chain', boss, email, await hashPassword(password), now),
  ]);
  return json({ id }, 201);
}

export async function linkStore({ request, env, params }) {
  const chain = await env.DB.prepare('SELECT * FROM chains WHERE id = ?').bind(params.id).first();
  if (!chain) throw notFound('Chain not found');
  const b = await readJson(request);
  const s = await env.DB.prepare('SELECT id FROM stores WHERE id = ?').bind(String(b.store_id || '')).first();
  if (!s) throw notFound('Store not found');
  await env.DB.prepare('UPDATE stores SET chain_id = ? WHERE id = ?').bind(b.unlink ? null : chain.id, s.id).run();
  return json({ ok: true });
}

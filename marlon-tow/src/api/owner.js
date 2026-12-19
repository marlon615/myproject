// Marlon's private owner dashboard: every wrecker company, its plan, its payments, switch on or off.
import { createSession, destroySession, hashPassword, rateLimit, clientIp } from '../lib/auth.js';
import { accessState } from '../lib/access.js';
import { HttpError, bad, json, notFound, nowMs, randomId, randomToken, readJson, str, int, timingSafeEqual } from '../lib/util.js';
import { localParts, addDays, monthStart } from '../../public/shared/core.js';
import { countryInfo } from '../../public/shared/countries.js';
import { paypalStatus } from '../lib/paypal.js';

export async function login({ request, env }) {
  if (!(await rateLimit(env, 'owner:' + clientIp(request), 10, 900000))) throw new HttpError(429, 'Too many tries. Wait 15 minutes.', 'rate');
  const b = await readJson(request);
  const key = env.OWNER_KEY || '';
  if (key.length < 16) throw new HttpError(503, 'The owner key is not set up yet', 'no_key');
  if (!timingSafeEqual(String(b.key || ''), key)) throw new HttpError(401, 'Wrong key', 'bad_key');
  return json({ ok: true }, 200, { 'set-cookie': await createSession(env, 'owner') });
}

export async function logout({ request, env }) {
  return json({ ok: true }, 200, { 'set-cookie': await destroySession(env, request, 'owner') });
}

function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

function today(env) {
  return localParts(env.OWNER_TIMEZONE || 'America/Jamaica', nowMs(env)).date;
}

export async function overview({ env }) {
  const now = nowMs(env);
  const t = today(env);
  const ms = monthStart(t);
  const [companies, plans, counts, subs, monthSubs] = await Promise.all([
    env.DB.prepare('SELECT * FROM companies ORDER BY created_at DESC').all(),
    env.DB.prepare('SELECT * FROM plans ORDER BY sort').all(),
    env.DB.prepare(`SELECT company_id,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS jobs_30d, COUNT(*) AS jobs_all
      FROM jobs GROUP BY company_id`).bind(now - 30 * 86400000).all(),
    env.DB.prepare('SELECT company_id, SUM(amount_cents) AS total, MAX(paid_at) AS last_at FROM subscription_payments GROUP BY company_id').all(),
    env.DB.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total, COUNT(*) AS n FROM subscription_payments WHERE paid_at >= ?').bind(Date.parse(ms + 'T00:00:00Z')).first(),
  ]);
  const extra = async (table) => new Map((await env.DB.prepare(`SELECT company_id, COUNT(*) AS n FROM ${table} WHERE active = 1 GROUP BY company_id`).all()).results.map((r) => [r.company_id, r.n]));
  const [trucks, users] = await Promise.all([extra('trucks'), extra('users')]);
  const planMap = new Map(plans.results.map((p) => [p.id, p]));
  const countMap = new Map(counts.results.map((r) => [r.company_id, r]));
  const subMap = new Map(subs.results.map((r) => [r.company_id, r]));
  const list = companies.results.map((c) => {
    const access = accessState(c, t, env);
    return {
      id: c.id, name: c.name, country: c.country, country_name: countryInfo(c.country)?.name || c.country, currency: c.currency,
      email: c.email, phone: c.phone, plan_id: c.plan_id, plan_name: planMap.get(c.plan_id)?.name, plan_price_cents: planMap.get(c.plan_id)?.price_usd_cents,
      status: c.status, access: access.state, until: access.until, trial_ends: c.trial_ends, paid_until: c.paid_until,
      trucks: trucks.get(c.id) || 0, people: users.get(c.id) || 0,
      jobs_30d: countMap.get(c.id)?.jobs_30d || 0, jobs_all: countMap.get(c.id)?.jobs_all || 0,
      paid_total_cents: subMap.get(c.id)?.total || 0, last_paid_at: subMap.get(c.id)?.last_at || null,
      created_at: c.created_at, last_active_at: c.last_active_at,
    };
  });
  const paying = list.filter((c) => c.access === 'paid');
  return json({
    today: t,
    totals: {
      companies: list.length,
      paying: paying.length,
      trial: list.filter((c) => c.access === 'trial').length,
      overdue: list.filter((c) => c.access === 'grace' || c.access === 'locked').length,
      off: list.filter((c) => c.access === 'off').length,
      monthly_cents: paying.reduce((a, c) => a + (c.plan_price_cents || 0), 0),
      collected_month_cents: monthSubs.total,
      collected_all_cents: list.reduce((a, c) => a + c.paid_total_cents, 0),
    },
    companies: list,
    plans: plans.results,
    paypal: await paypalStatus(env),
  });
}

async function company(env, id) {
  const c = await env.DB.prepare('SELECT * FROM companies WHERE id = ?').bind(id).first();
  if (!c) throw notFound('Company not found');
  return c;
}

export async function detail({ env, params }) {
  const c = await company(env, params.id);
  const [users, payments, trucks, jobs] = await Promise.all([
    env.DB.prepare('SELECT id, role, name, email, phone, active, last_seen_at, created_at FROM users WHERE company_id = ? ORDER BY role, name').bind(c.id).all(),
    env.DB.prepare('SELECT * FROM subscription_payments WHERE company_id = ? ORDER BY paid_at DESC').bind(c.id).all(),
    env.DB.prepare('SELECT name, plate, kind, active FROM trucks WHERE company_id = ? ORDER BY name').bind(c.id).all(),
    env.DB.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN status = 'held' THEN 1 ELSE 0 END) AS held FROM jobs WHERE company_id = ?").bind(c.id).first(),
  ]);
  const out = { ...c };
  delete out.prices_json;
  return json({
    company: { ...out, access: accessState(c, today(env), env), country_name: countryInfo(c.country)?.name },
    users: users.results, payments: payments.results, trucks: trucks.results, jobs: { total: jobs.n, held: jobs.held || 0 },
  });
}

/** Record a plan payment (PayPal, bank, cash) and move "paid until" forward by the months paid. */
export async function markPaid({ request, env, params }) {
  const c = await company(env, params.id);
  const b = await readJson(request);
  const months = int(b.months, { field: 'Months', min: 1, max: 36, required: true });
  const amount = int(b.amount_cents, { field: 'Amount', min: 0, max: 100000000, required: true });
  const method = ['paypal', 'bank', 'cash', 'other'].includes(b.method) ? b.method : 'paypal';
  const t = today(env);
  const start = c.paid_until && c.paid_until >= t ? c.paid_until : addDays(t, -1);
  const until = addMonths(start, months);
  const id = randomId();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO subscription_payments (id, company_id, amount_cents, months, method, note, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, c.id, amount, months, method, str(b.note, { field: 'Note', max: 200 }), nowMs(env)),
    env.DB.prepare("UPDATE companies SET paid_until = ?, status = 'active' WHERE id = ?").bind(until, c.id),
  ]);
  return json({ ok: true, id, paid_until: until });
}

export async function undoPaid({ env, params }) {
  const p = await env.DB.prepare('SELECT * FROM subscription_payments WHERE id = ?').bind(params.id).first();
  if (!p) throw notFound('Payment not found');
  const c = await company(env, p.company_id);
  const back = c.paid_until ? addMonths(c.paid_until, -p.months) : null;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM subscription_payments WHERE id = ?').bind(p.id),
    env.DB.prepare('UPDATE companies SET paid_until = ? WHERE id = ?').bind(back && back > c.trial_ends ? back : null, c.id),
  ]);
  return json({ ok: true });
}

export async function setPlan({ request, env, params }) {
  const c = await company(env, params.id);
  const b = await readJson(request);
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(String(b.plan_id || '')).first();
  if (!plan) throw bad('Plan not found');
  await env.DB.prepare('UPDATE companies SET plan_id = ? WHERE id = ?').bind(plan.id, c.id).run();
  return json({ ok: true });
}

export async function setStatus({ request, env, params }) {
  const c = await company(env, params.id);
  const b = await readJson(request);
  if (!['active', 'off'].includes(b.status)) throw bad('Status must be active or off');
  await env.DB.prepare('UPDATE companies SET status = ? WHERE id = ?').bind(b.status, c.id).run();
  if (b.status === 'off') {
    await env.DB.prepare("DELETE FROM sessions WHERE kind = 'pound' AND place_id IN (SELECT id FROM places WHERE company_id = ?)").bind(c.id).run();
  }
  return json({ ok: true });
}

export async function extendTrial({ request, env, params }) {
  const c = await company(env, params.id);
  const b = await readJson(request);
  const days = int(b.days, { field: 'Days', min: 1, max: 365, required: true });
  const t = today(env);
  const from = c.trial_ends >= t ? c.trial_ends : t;
  await env.DB.prepare('UPDATE companies SET trial_ends = ? WHERE id = ?').bind(addDays(from, days), c.id).run();
  return json({ ok: true, trial_ends: addDays(from, days) });
}

/** A new temporary password for a company's boss, shown once, for when they forget theirs. */
export async function resetPassword({ request, env, params }) {
  const c = await company(env, params.id);
  const b = await readJson(request);
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND company_id = ? AND role = 'boss'").bind(String(b.user_id || ''), c.id).first();
  if (!user) throw notFound('Boss not found');
  if (!user.email) throw bad('This person signs in with a link, not a password');
  const temp = randomToken(6);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(temp), user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'user'").bind(user.id),
  ]);
  return json({ ok: true, temp_password: temp, email: user.email });
}

export async function updatePlan({ request, env, params }) {
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(params.id).first();
  if (!plan) throw notFound('Plan not found');
  const b = await readJson(request);
  const price = b.price_usd_cents === undefined ? plan.price_usd_cents : int(b.price_usd_cents, { field: 'Price', min: 0, max: 10000000 });
  const name = b.name === undefined ? plan.name : str(b.name, { field: 'Name', required: true, max: 40 });
  const max = b.max_trucks === undefined ? plan.max_trucks : int(b.max_trucks, { field: 'Trucks', min: 1, max: 100000 });
  await env.DB.prepare('UPDATE plans SET price_usd_cents = ?, name = ?, max_trucks = ? WHERE id = ?').bind(price, name, max, plan.id).run();
  return json({ ok: true });
}

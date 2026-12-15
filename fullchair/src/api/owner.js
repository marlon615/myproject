// The app owner's private dashboard. Login is a long secret key (OWNER_KEY) set as a Cloudflare secret.
import { accessState } from '../lib/access.js';
import { clientIp, createSession, destroySession, hashPassword, rateLimit } from '../lib/auth.js';
import { markSubscriptionPaid, ownerOverview, ownerToday, paymentNoticeText } from '../lib/billing.js';
import { workerStats } from '../lib/stats.js';
import { visitStats } from '../lib/visits.js';
import { billingProvider } from '../lib/checkout.js';
import { connectPaypal, disconnectPaypal, paypalConfig, paypalStatus } from '../lib/paypal.js';
import { HttpError, bad, notFound, json, readJson, str, int, nowMs, randomId, timingSafeEqual, waLink } from '../lib/util.js';

export async function login(ctx) {
  const { env, request } = ctx;
  if (!(await rateLimit(env, `owner-login:${clientIp(request)}`, 5, 15 * 60000))) throw new HttpError(429, 'Too many tries. Please wait 15 minutes.');
  const key = String((await readJson(request)).key || '');
  if (!env.OWNER_KEY || env.OWNER_KEY.length < 16) throw new HttpError(503, 'The owner key is not set up yet.', 'owner_key_missing');
  if (!timingSafeEqual(key, env.OWNER_KEY)) throw new HttpError(401, 'Wrong key');
  return json({ ok: true }, 200, { 'set-cookie': await createSession(env, 'owner') });
}

export async function logout(ctx) {
  return json({ ok: true }, 200, { 'set-cookie': await destroySession(ctx.env, ctx.request, 'owner') });
}

export async function overview(ctx) {
  const { env } = ctx;
  const provider = await billingProvider(env);
  const { results: recent } = await env.DB.prepare(`SELECT p.id, p.worker_id, w.business_name, p.amount_cents, p.currency, p.method, p.provider, p.period_from, p.period_to, p.created_at
    FROM subscription_payments p JOIN workers w ON w.id = p.worker_id ORDER BY p.created_at DESC LIMIT 30`).all();
  const [base, visits] = await Promise.all([ownerOverview(env), visitStats(env)]);
  return json({
    ...base,
    visits,
    billing: { online_ready: !!provider, provider: provider ? provider.name : null, trial_days: Number(env.TRIAL_DAYS || 14), grace_days: Number(env.GRACE_DAYS || 3), paypal: await paypalStatus(env) },
    recent_payments: recent,
  });
}

async function loadWorker(env, id) {
  const w = await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(id).first();
  if (!w) throw notFound('Worker not found');
  return w;
}

function safe(w, env) {
  const { password_hash, ...rest } = w;
  return { ...rest, access: accessState(w, ownerToday(env), env) };
}

export async function workerDetail(ctx) {
  const { env, params } = ctx;
  const w = await loadWorker(env, params.id);
  const [payments, notices, stats, channels] = await Promise.all([
    env.DB.prepare('SELECT * FROM subscription_payments WHERE worker_id = ? ORDER BY created_at DESC LIMIT 60').bind(w.id).all(),
    env.DB.prepare('SELECT * FROM notices WHERE worker_id = ? ORDER BY created_at DESC LIMIT 20').bind(w.id).all(),
    workerStats(env, w, 30),
    env.DB.prepare('SELECT kind, display, status, connected_at FROM channels WHERE worker_id = ?').bind(w.id).all(),
  ]);
  return json({
    worker: safe(w, env), booking_url: `${ctx.baseUrl}/b/${w.slug}`,
    payments: payments.results, notices: notices.results, stats, channels: channels.results,
  });
}

export async function setStatus(ctx) {
  const { env, params } = ctx;
  const status = String((await readJson(ctx.request)).status || '');
  if (!['active', 'off'].includes(status)) throw bad('Status must be active or off');
  const w = await loadWorker(env, params.id);
  await env.DB.prepare('UPDATE workers SET status = ? WHERE id = ?').bind(status, w.id).run();
  // Switching off also signs the worker out everywhere.
  if (status === 'off') await env.DB.prepare(`DELETE FROM sessions WHERE kind = 'worker' AND worker_id = ?`).bind(w.id).run();
  return json({ worker: safe(await loadWorker(env, w.id), env) });
}

export async function markPaid(ctx) {
  const { env, params } = ctx;
  const b = await readJson(ctx.request);
  const w = await loadWorker(env, params.id);
  const payment = await markSubscriptionPaid(env, w, {
    months: int(b.months ?? 1, { field: 'Months', min: 1, max: 24 }),
    amount_cents: b.amount_cents == null ? undefined : int(b.amount_cents, { field: 'Amount', min: 0, max: 100000000 }),
    method: String(b.method || 'bank'),
    note: str(b.note, { field: 'Note', max: 200 }) || '',
  });
  return json({ payment, worker: safe(await loadWorker(env, w.id), env) }, 201);
}

export async function undoPaid(ctx) {
  const { env, params } = ctx;
  const p = await env.DB.prepare('SELECT * FROM subscription_payments WHERE id = ?').bind(params.id).first();
  if (!p) throw notFound('Payment not found');
  await env.DB.prepare('DELETE FROM subscription_payments WHERE id = ?').bind(p.id).run();
  const last = await env.DB.prepare('SELECT MAX(period_to) AS to_date FROM subscription_payments WHERE worker_id = ?').bind(p.worker_id).first();
  await env.DB.prepare('UPDATE workers SET paid_until = ? WHERE id = ?').bind(last.to_date || null, p.worker_id).run();
  return json({ worker: safe(await loadWorker(env, p.worker_id), env) });
}

export async function setPlan(ctx) {
  const { env, params } = ctx;
  const plan = String((await readJson(ctx.request)).plan || '');
  if (!(await env.DB.prepare('SELECT 1 FROM plans WHERE id = ?').bind(plan).first())) throw bad('Unknown plan');
  const w = await loadWorker(env, params.id);
  await env.DB.prepare('UPDATE workers SET plan = ? WHERE id = ?').bind(plan, w.id).run();
  return json({ worker: safe(await loadWorker(env, w.id), env) });
}

export async function updatePlan(ctx) {
  const { env, params } = ctx;
  const b = await readJson(ctx.request);
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(params.id).first();
  if (!plan) throw notFound('Plan not found');
  const name = 'name' in b ? str(b.name, { field: 'Name', required: true, max: 40 }) : plan.name;
  const price = 'price_cents' in b ? int(b.price_cents, { field: 'Price', min: 0, max: 100000000, required: true }) : plan.price_cents;
  await env.DB.prepare('UPDATE plans SET name = ?, price_cents = ? WHERE id = ?').bind(name, price, plan.id).run();
  return json({ plan: await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(plan.id).first() });
}

/**
 * Payment notice: shows inside the worker's app straight away, and gives the owner a WhatsApp link
 * with the message ready. Nothing is sent by the server; the owner taps to send it from their own WhatsApp.
 */
export async function sendNotice(ctx) {
  const { env, params } = ctx;
  const b = await readJson(ctx.request);
  const w = await loadWorker(env, params.id);
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(w.plan).first();
  const message = str(b.message, { field: 'Message', max: 600 }) || paymentNoticeText(env, w, plan, accessState(w, ownerToday(env), env));
  const id = randomId();
  await env.DB.prepare('INSERT INTO notices (id, worker_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, w.id, 'payment', message, nowMs(env)).run();
  return json({ notice: { id, message }, whatsapp_link: w.phone ? waLink(w.phone, message) : null }, 201);
}

export async function resetPassword(ctx) {
  const { env, params } = ctx;
  const w = await loadWorker(env, params.id);
  const temp = randomId(10);
  await env.DB.batch([
    env.DB.prepare('UPDATE workers SET password_hash = ? WHERE id = ?').bind(await hashPassword(temp), w.id),
    env.DB.prepare(`DELETE FROM sessions WHERE kind = 'worker' AND worker_id = ?`).bind(w.id),
  ]);
  return json({ temporary_password: temp });
}

export async function paypalGet(ctx) {
  const cfg = await paypalConfig(ctx.env);
  // The Client ID is public (it goes in PayPal's script address), so the owner page can ask PayPal which buttons it offers.
  return json({ paypal: await paypalStatus(ctx.env), client_id: cfg ? cfg.clientId : null, webhook_url: `${ctx.baseUrl}/webhooks/billing/paypal` });
}

/** The owner pastes the PayPal app's Client ID and Secret. FullChair checks them with PayPal and sets everything up. */
export async function paypalConnect(ctx) {
  const b = await readJson(ctx.request);
  const status = await connectPaypal(ctx.env, ctx.baseUrl, { clientId: b.client_id, secret: b.secret, mode: b.mode });
  return json({ paypal: status });
}

export async function paypalDisconnect(ctx) {
  await disconnectPaypal(ctx.env);
  return json({ paypal: await paypalStatus(ctx.env) });
}

// Sign up (store boss), log in, counting links, log out, who am I.
import { paypalConfig } from '../lib/paypal.js';
import { createSession, destroySession, hashPassword, verifyPassword, validatePassword, rateLimit, clientIp } from '../lib/auth.js';
import { HttpError, bad, json, nowMs, randomId, randomToken, readJson, str, emailParam, sha256Hex } from '../lib/util.js';
import { access, getPrices, linksAllowed, monthlyPrice } from '../lib/store.js';

export async function signup({ request, env }) {
  if (!(await rateLimit(env, 'signup:' + clientIp(request), 8, 3600000))) throw new HttpError(429, 'Too many sign-ups from here. Try again in an hour.', 'rate');
  const b = await readJson(request);
  const store = str(b.store, { field: 'Store name', required: true, max: 80 });
  const name = str(b.name, { field: 'Your name', required: true, max: 60 });
  const email = emailParam(b.email);
  const password = validatePassword(b.password);
  const tz = str(b.timezone, { max: 60 }) || 'America/New_York';
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) throw bad('That email already has an account. Log in instead.', 'email_taken');
  const now = nowMs(env);
  const storeId = randomId(), userId = randomId();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO stores (id, name, timezone, created_at, last_active_at) VALUES (?, ?, ?, ?, ?)').bind(storeId, store, tz, now, now),
    env.DB.prepare('INSERT INTO users (id, store_id, role, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(userId, storeId, 'boss', name, email, await hashPassword(password), now),
  ]);
  return json({ ok: true }, 201, { 'set-cookie': await createSession(env, 'user', { userId }) });
}

export async function login({ request, env }) {
  const b = await readJson(request);
  const email = emailParam(b.email);
  if (!(await rateLimit(env, 'login:' + email, 10, 900000))) throw new HttpError(429, 'Too many tries. Wait 15 minutes.', 'rate');
  const u = await env.DB.prepare('SELECT * FROM users WHERE email = ? AND active = 1').bind(email).first();
  if (!u || !(await verifyPassword(String(b.password || ''), u.password_hash))) throw new HttpError(401, 'Wrong email or password', 'bad_login');
  return json({ ok: true, role: u.role }, 200, { 'set-cookie': await createSession(env, 'user', { userId: u.id }) });
}

/** A counting link opens the counting app on that phone and keeps it signed in. */
export async function link({ request, env }) {
  if (!(await rateLimit(env, 'link:' + clientIp(request), 30, 900000))) throw new HttpError(429, 'Too many tries. Wait 15 minutes.', 'rate');
  const b = await readJson(request);
  const token = String(b.token || '');
  if (!/^[a-f0-9]{40}$/.test(token)) throw bad('This counting link is not right. Ask your boss for a new one.', 'bad_link');
  const u = await env.DB.prepare("SELECT * FROM users WHERE link_hash = ? AND active = 1 AND role = 'counter'").bind(await sha256Hex(token)).first();
  if (!u) throw new HttpError(404, 'This counting link was switched off. Ask your boss for a new one.', 'bad_link');
  return json({ ok: true, name: u.name }, 200, { 'set-cookie': await createSession(env, 'user', { userId: u.id }) });
}

export async function logout({ request, env }) {
  return json({ ok: true }, 200, { 'set-cookie': await destroySession(env, request, 'user') });
}

export async function me({ env, user, store, chain }) {
  const prices = await getPrices(env);
  const out = { user: { id: user.id, name: user.name, role: user.role, email: user.email, can_setup: !!user.can_setup } };
  if (store) {
    out.store = { id: store.id, name: store.name, currency: store.currency, timezone: store.timezone, setup_done: !!store.setup_done };
    out.access = access(store, env);
    if (user.role === 'boss') {
      out.store.accountant_email = store.accountant_email;
      out.billing = { monthly: monthlyPrice(store, prices), links: linksAllowed(store, prices), included: prices.links_included, extra_price: prices.extra_link_monthly, paypal: !!(await paypalConfig(env)), support: env.SUPPORT_EMAIL || '', status: store.status, paid_until: store.paid_until };
    }
  }
  if (chain) out.chain = { id: chain.id, name: chain.name };
  return json(out);
}

export async function changePassword({ request, env, user }) {
  const b = await readJson(request);
  if (!user.password_hash || !(await verifyPassword(String(b.current || ''), user.password_hash))) throw bad('Your current password is not right', 'bad_password');
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(validatePassword(b.password)), user.id).run();
  return json({ ok: true });
}

export const newLinkToken = () => randomToken(20);

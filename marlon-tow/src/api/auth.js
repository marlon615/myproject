// Sign up a wrecker company, log in, driver join links, who am I.
import { createSession, destroySession, hashPassword, verifyPassword, validatePassword, rateLimit, clientIp } from '../lib/auth.js';
import { HttpError, bad, json, nowMs, randomId, readJson, str, emailParam, sha256Hex } from '../lib/util.js';
import { countryInfo, countriesForPicker, CURRENCIES, DEFAULT_COUNTRY } from '../../public/shared/countries.js';
import { defaultPrices, validTimeZone, localParts, addDays } from '../../public/shared/core.js';

const DEFAULT_TZ = { US: 'America/New_York', JM: 'America/Jamaica', GB: 'Europe/London', CA: 'America/Toronto' };

export async function countries() {
  return json({ countries: countriesForPicker(), currencies: CURRENCIES, default: DEFAULT_COUNTRY }, 200, { 'cache-control': 'public, max-age=86400' });
}

export async function signup({ request, env }) {
  if (!(await rateLimit(env, 'signup:' + clientIp(request), 10, 3600000))) throw new HttpError(429, 'Too many sign-ups from here. Try again in an hour.', 'rate');
  const b = await readJson(request);
  const companyName = str(b.company_name, { field: 'Company name', required: true, max: 100 });
  const name = str(b.name, { field: 'Your name', required: true, max: 80 });
  const email = emailParam(b.email);
  const password = validatePassword(b.password);
  const country = countryInfo(b.country || DEFAULT_COUNTRY);
  if (!country) throw bad('Pick your country');
  const currency = b.currency ? String(b.currency).toUpperCase() : country.currency;
  if (!CURRENCIES.includes(currency)) throw bad('Pick a currency from the list');
  const unit = b.unit === 'km' || b.unit === 'mi' ? b.unit : country.unit;
  const tz = b.timezone && validTimeZone(b.timezone) ? b.timezone : (DEFAULT_TZ[country.code] || 'UTC');
  const phone = str(b.phone, { field: 'Phone', max: 30 });
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) throw new HttpError(409, 'That email already has an account. Log in instead.', 'email_taken');
  const now = nowMs(env);
  const today = localParts(tz, now).date;
  const companyId = randomId();
  const userId = randomId();
  const prices = defaultPrices(country.code);
  // A US company gets the US starting prices; prices only count as "set" once the boss saves them.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO companies (id, name, country, currency, unit, timezone, phone, email, prices_json, trial_ends, created_at, last_active_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(companyId, companyName, country.code, currency, unit, tz, phone, email, JSON.stringify(prices), addDays(today, Number(env.TRIAL_DAYS || 14)), now, now),
    env.DB.prepare('INSERT INTO users (id, company_id, role, name, email, phone, password_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(userId, companyId, 'boss', name, email, phone, await hashPassword(password), now, now),
    env.DB.prepare('INSERT INTO places (id, company_id, kind, name, created_at) VALUES (?, ?, ?, ?, ?)').bind(randomId(), companyId, 'yard', 'Our yard', now),
    env.DB.prepare('INSERT INTO trucks (id, company_id, name, created_at) VALUES (?, ?, ?, ?)').bind(randomId(), companyId, 'Truck 1', now),
  ]);
  const cookie = await createSession(env, 'user', { userId });
  return json({ ok: true, company_id: companyId }, 201, { 'set-cookie': cookie });
}

export async function login({ request, env }) {
  const b = await readJson(request);
  const email = emailParam(b.email);
  if (!(await rateLimit(env, 'login:' + clientIp(request), 20, 900000)) || !(await rateLimit(env, 'login:' + email, 10, 900000))) {
    throw new HttpError(429, 'Too many tries. Wait 15 minutes and try again.', 'rate');
  }
  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ? AND active = 1').bind(email).first();
  if (!user || !(await verifyPassword(String(b.password || ''), user.password_hash))) throw new HttpError(401, 'Email or password is wrong', 'bad_login');
  const cookie = await createSession(env, 'user', { userId: user.id });
  return json({ ok: true, role: user.role }, 200, { 'set-cookie': cookie });
}

/** A driver opens the link the boss sent them and is signed in on that phone. */
export async function join({ request, env }) {
  if (!(await rateLimit(env, 'join:' + clientIp(request), 30, 900000))) throw new HttpError(429, 'Too many tries. Wait 15 minutes.', 'rate');
  const b = await readJson(request);
  const token = String(b.token || '');
  if (!/^[a-f0-9]{32,64}$/.test(token)) throw bad('This link is not valid');
  const user = await env.DB.prepare('SELECT * FROM users WHERE join_token_hash = ? AND active = 1').bind(await sha256Hex(token)).first();
  if (!user || (user.join_expires_at && user.join_expires_at < nowMs(env))) {
    throw new HttpError(410, 'This sign-in link has expired or was already used. Ask your boss for a new one.', 'link_expired');
  }
  // One use only: a forwarded link can't sign in a second phone.
  await env.DB.prepare('UPDATE users SET join_token_hash = NULL, join_expires_at = NULL WHERE id = ?').bind(user.id).run();
  const cookie = await createSession(env, 'user', { userId: user.id });
  return json({ ok: true, name: user.name, role: user.role }, 200, { 'set-cookie': cookie });
}

export async function logout({ request, env }) {
  return json({ ok: true }, 200, { 'set-cookie': await destroySession(env, request, 'user') });
}

export async function me({ env, user, company, access }) {
  const [trucks, places, team] = await Promise.all([
    env.DB.prepare('SELECT id, name, plate, kind FROM trucks WHERE company_id = ? AND active = 1 ORDER BY name').bind(company.id).all(),
    env.DB.prepare('SELECT id, kind, name, address FROM places WHERE company_id = ? AND active = 1 ORDER BY kind DESC, name').bind(company.id).all(),
    env.DB.prepare("SELECT id, name, role FROM users WHERE company_id = ? AND active = 1 ORDER BY role, name").bind(company.id).all(),
  ]);
  const c = { ...company };
  delete c.prices_json;
  const dial = countryInfo(company.country)?.dial || '1';
  return json({
    user: { id: user.id, name: user.name, role: user.role, email: user.email },
    company: { ...c, dial },
    access,
    trucks: trucks.results, places: places.results, team: team.results,
    now: nowMs(env),
  });
}

export async function changePassword({ request, env, user }) {
  const b = await readJson(request);
  if (user.password_hash && !(await verifyPassword(String(b.current || ''), user.password_hash))) throw new HttpError(400, 'Current password is wrong', 'bad_password');
  const pw = validatePassword(b.password);
  const email = b.email !== undefined && !user.email ? emailParam(b.email) : user.email;
  if (!email) throw bad('Add an email so you can log in with it');
  if (email !== user.email && (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first())) throw new HttpError(409, 'That email already has an account', 'email_taken');
  await env.DB.prepare('UPDATE users SET password_hash = ?, email = ? WHERE id = ?').bind(await hashPassword(pw), email, user.id).run();
  return json({ ok: true });
}

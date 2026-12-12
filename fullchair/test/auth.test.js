import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup } from './helpers.js';
import { hashPassword, verifyPassword } from '../src/lib/auth.js';
import { normalizePhone, slugify, formatMoney } from '../src/lib/util.js';

test('passwords are hashed and checked', async () => {
  const h = await hashPassword('secret-pass-1');
  assert.match(h, /^pbkdf2\$100000\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  assert.equal(await verifyPassword('secret-pass-1', h), true);
  assert.equal(await verifyPassword('secret-pass-2', h), false);
});

test('sign up starts a free trial with hours and a service menu ready', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env, { business_name: 'Kings Corner Barbershop' });
  assert.equal(worker.slug, 'kings-corner-barbershop');
  assert.equal(worker.trial_ends, '2026-12-27');
  assert.equal(worker.access.state, 'trial');
  assert.equal(worker.password_hash, undefined);
  assert.equal(worker.timezone, 'America/Jamaica');
  const hours = (await call(env, 'GET', '/api/hours', { client })).data.hours;
  assert.equal(hours.length, 6);
  const svc = (await call(env, 'GET', '/api/services', { client })).data.services;
  assert.equal(svc[0].name, 'Haircut');
  assert.equal(svc[0].duration_min, 45);
  const second = await signup(env, { business_name: 'Kings Corner Barbershop' });
  assert.equal(second.worker.slug, 'kings-corner-barbershop-2');
  const dup = await call(env, 'POST', '/api/auth/signup', { client: {}, body: { business_name: 'Dup', email: worker.email, phone: '8765550999', password: 'longenough1' } });
  assert.equal(dup.status, 409);
  const weak = await call(env, 'POST', '/api/auth/signup', { client: {}, body: { business_name: 'Weak', email: 'w@example.com', phone: '8765550998', password: 'short' } });
  assert.equal(weak.status, 400);
});

test('log in, log out, wrong password, and pages need a login', async () => {
  const env = makeEnv();
  const { worker } = await signup(env);
  const c = {};
  assert.equal((await call(env, 'GET', '/api/today', { client: c })).status, 401);
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: c, body: { email: worker.email, password: 'wrong-password' } })).status, 401);
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: c, body: { email: worker.email.toUpperCase(), password: 'correct-horse-9' } })).status, 200);
  assert.match(c.cookie, /fc_session=/);
  assert.equal((await call(env, 'GET', '/api/today', { client: c })).status, 200);
  await call(env, 'POST', '/api/auth/logout', { client: c, body: {} });
  assert.equal((await call(env, 'GET', '/api/today', { client: c })).status, 401);
});

test('cookies are HttpOnly, Secure and SameSite', async () => {
  const env = makeEnv();
  const r = await call(env, 'POST', '/api/auth/signup', { client: {}, body: { business_name: 'Cookie Shop', email: 'c@example.com', phone: '8765550997', password: 'longenough1' } });
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /Secure/);
  assert.match(sc, /SameSite=Lax/);
});

test('login attempts are rate limited', async () => {
  const env = makeEnv();
  const { worker } = await signup(env);
  const c = { ip: '10.44.0.1' };
  for (let i = 0; i < 8; i++) await call(env, 'POST', '/api/auth/login', { client: c, body: { email: worker.email, password: 'nope-nope' } });
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: c, body: { email: worker.email, password: 'correct-horse-9' } })).status, 429);
});

test('changes from another website are refused, and JSON is required', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const evil = await call(env, 'PATCH', '/api/me', { client, body: { business_name: 'Hacked' }, headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  const form = await call(env, 'PATCH', '/api/me', { client, body: 'business_name=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 400);
  const same = await call(env, 'PATCH', '/api/me', { client, body: { business_name: 'Fine Name' }, headers: { origin: 'https://fullchair.test' } });
  assert.equal(same.status, 200);
});

test('settings: link name, password change, validation', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  const other = await signup(env);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { slug: other.worker.slug } })).status, 409);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { slug: 'api' } })).status, 400);
  const ok = await call(env, 'PATCH', '/api/me', { client, body: { slug: 'Fresh Fades JA' } });
  assert.equal(ok.data.worker.slug, 'fresh-fades-ja');
  assert.equal(ok.data.booking_url, 'https://fullchair.test/b/fresh-fades-ja');
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { slot_step_min: 7 } })).status, 400);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { timezone: 'Mars/Base' } })).status, 400);
  assert.equal((await call(env, 'POST', '/api/me/password', { client, body: { current: 'bad', password: 'newpassword1' } })).status, 401);
  assert.equal((await call(env, 'POST', '/api/me/password', { client, body: { current: 'correct-horse-9', password: 'newpassword1' } })).status, 200);
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: {}, body: { email: worker.email, password: 'newpassword1' } })).status, 200);
});

test('hours: overlapping shifts and bad times are rejected', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const bad1 = await call(env, 'PUT', '/api/hours', { client, body: { hours: [{ weekday: 1, start_min: 540, end_min: 720 }, { weekday: 1, start_min: 700, end_min: 900 }] } });
  assert.equal(bad1.status, 400);
  const bad2 = await call(env, 'PUT', '/api/hours', { client, body: { hours: [{ weekday: 1, start_min: 900, end_min: 600 }] } });
  assert.equal(bad2.status, 400);
  const good = await call(env, 'PUT', '/api/hours', { client, body: { hours: [{ weekday: 0, start_min: 600, end_min: 960 }], breaks: [] } });
  assert.equal(good.data.hours.length, 1);
});

test('services: add, edit, hide used ones, delete unused ones', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  assert.equal((await call(env, 'POST', '/api/services', { client, body: { name: 'Too long', duration_min: 800 } })).status, 400);
  const s = (await call(env, 'POST', '/api/services', { client, body: { name: 'Twists', duration_min: 90, price_cents: 500000, rebook_weeks: 4 } })).data.service;
  assert.equal(s.duration_min, 90);
  const e = await call(env, 'PATCH', `/api/services/${s.id}`, { client, body: { duration_min: 100 } });
  assert.equal(e.data.service.duration_min, 100);
  await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Q', service_ids: [s.id], date: '2026-12-15', start_min: 600 } });
  const del = await call(env, 'DELETE', `/api/services/${s.id}`, { client });
  assert.equal(del.data.hidden, true); // kept for history, hidden from the menu
  const fresh = (await call(env, 'POST', '/api/services', { client, body: { name: 'Temp', duration_min: 30 } })).data.service;
  assert.equal((await call(env, 'DELETE', `/api/services/${fresh.id}`, { client })).data.hidden, false);
});

test('phone numbers, link names and money format', () => {
  assert.equal(normalizePhone('555-1234'), '18765551234');
  assert.equal(normalizePhone('(876) 555-1234'), '18765551234');
  assert.equal(normalizePhone('+1 876 555 1234'), '18765551234');
  assert.equal(normalizePhone('+44 7700 900123'), '447700900123');
  assert.equal(normalizePhone('12'), null);
  assert.equal(slugify("Tasha's Hair & Makeup!"), 'tasha-s-hair-makeup');
  assert.equal(formatMoney(250000, 'JMD'), 'J$2,500');
  assert.equal(formatMoney(2550, 'USD'), 'US$25.50');
});

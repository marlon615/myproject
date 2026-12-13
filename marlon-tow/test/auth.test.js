import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, addPeople, DAY } from './helpers.js';

test('US sign-up: US is the default country, USD, miles, 14-day trial, US starting prices, a yard and a truck', async () => {
  const env = makeEnv();
  const client = {};
  const r = await call(env, 'POST', '/api/auth/signup', { client, body: { company_name: 'Big Joe Towing', name: 'Joe', email: 'joe@example.com', password: 'longenough1' } });
  assert.equal(r.status, 201);
  const me = (await call(env, 'GET', '/api/me', { client })).data;
  assert.equal(me.company.country, 'US');
  assert.equal(me.company.currency, 'USD');
  assert.equal(me.company.unit, 'mi');
  assert.equal(me.company.dial, '1');
  assert.equal(me.access.state, 'trial');
  assert.equal(me.company.trial_ends, '2026-12-28');
  assert.equal(me.company.prices.base.impound, 15000);
  assert.equal(me.company.prices_set, 0);
  assert.equal(me.user.role, 'boss');
  assert.deepEqual(me.places.map((p) => [p.kind, p.name]), [['yard', 'Our yard']]);
  assert.equal(me.trucks.length, 1);
});

test('Other countries get their own currency and distance unit, and start with zero prices', async () => {
  const env = makeEnv();
  const jm = await signup(env, { country: 'JM', timezone: 'America/Jamaica' });
  assert.equal(jm.me.company.currency, 'JMD');
  assert.equal(jm.me.company.unit, 'km');
  assert.equal(jm.me.company.prices.base.impound, 0);
  const jp = await signup(env, { country: 'JP', timezone: 'Asia/Tokyo' });
  assert.equal(jp.me.company.currency, 'JPY');
  const gb = await signup(env, { country: 'GB', timezone: 'Europe/London' });
  assert.equal(gb.me.company.currency, 'GBP');
  assert.equal(gb.me.company.unit, 'mi');
  const pick = await signup(env, { country: 'TT', currency: 'USD', unit: 'mi' });
  assert.equal(pick.me.company.currency, 'USD');
  assert.equal(pick.me.company.unit, 'mi');
});

test('Sign-up refuses missing or bad details in plain words', async () => {
  const env = makeEnv();
  const bad = async (body) => (await call(env, 'POST', '/api/auth/signup', { body: { company_name: 'A', name: 'B', email: 'a@b.co', password: 'longenough1', ...body } })).data.error;
  assert.match(await bad({ company_name: '' }), /Company name/);
  assert.match(await bad({ password: 'short' }), /8/);
  assert.match(await bad({ email: 'nope' }), /email/i);
  assert.match(await bad({ country: 'ZZ' }), /country/i);
  assert.match(await bad({ currency: 'XYZ' }), /currency/i);
  await signup(env, { email: 'taken@example.com' });
  const r = await call(env, 'POST', '/api/auth/signup', { body: { company_name: 'A', name: 'B', email: 'taken@example.com', password: 'longenough1' } });
  assert.equal(r.status, 409);
});

test('Log in and log out', async () => {
  const env = makeEnv();
  await signup(env, { email: 'pat@example.com' });
  const c = { ip: '10.5.5.5' };
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: c, body: { email: 'pat@example.com', password: 'wrong-password' } })).status, 401);
  const ok = await call(env, 'POST', '/api/auth/login', { client: c, body: { email: 'PAT@example.com', password: 'correct-horse-9' } });
  assert.equal(ok.status, 200);
  assert.equal((await call(env, 'GET', '/api/me', { client: c })).status, 200);
  await call(env, 'POST', '/api/auth/logout', { client: c, body: {} });
  assert.equal((await call(env, 'GET', '/api/me', { client: c })).status, 401);
});

test('Driver sign-in link works once, and expires after 7 days', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const d = await addPeople(env, client, { name: 'Dana Driver' });
  const me = (await call(env, 'GET', '/api/me', { client: d.client })).data;
  assert.equal(me.user.role, 'driver');
  assert.equal(me.user.name, 'Dana Driver');
  const again = await call(env, 'POST', '/api/auth/join', { client: {}, body: { token: d.token } });
  assert.equal(again.status, 410);
  const r = await call(env, 'POST', '/api/users', { client, body: { name: 'Late Larry' } });
  env.__now += 8 * DAY;
  const late = await call(env, 'POST', '/api/auth/join', { client: {}, body: { token: r.data.link.split('/join/')[1] } });
  assert.equal(late.status, 410);
});

test('Switching a person off signs them out at once', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const d = await addPeople(env, client, { name: 'Dana' });
  assert.equal((await call(env, 'PATCH', `/api/users/${d.id}`, { client, body: { active: false } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/me', { client: d.client })).status, 401);
});

test('Changes from another website are refused', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const r = await call(env, 'PATCH', '/api/company', { client, body: { name: 'Hacked' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  const ok = await call(env, 'PATCH', '/api/company', { client, body: { name: 'Fine' }, headers: { origin: 'https://tow.test' } });
  assert.equal(ok.status, 200);
});

test('Countries list starts with the US and offers every currency', async () => {
  const env = makeEnv();
  const r = (await call(env, 'GET', '/api/countries')).data;
  assert.equal(r.default, 'US');
  assert.equal(r.countries[0].code, 'US');
  assert.ok(r.countries.length > 200);
  for (const c of ['USD', 'JMD', 'GBP', 'EUR', 'JPY', 'KWD', 'NGN', 'INR', 'CAD', 'AUD', 'TTD']) assert.ok(r.currencies.includes(c), c);
});

test('Driver changes password needs an email; boss password change checks the old one', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const bad = await call(env, 'POST', '/api/me/password', { client, body: { current: 'nope-nope-1', password: 'newpassword1' } });
  assert.equal(bad.status, 400);
  assert.equal((await call(env, 'POST', '/api/me/password', { client, body: { current: 'correct-horse-9', password: 'newpassword1' } })).status, 200);
  const d = await addPeople(env, client, { name: 'Dana' });
  const noEmail = await call(env, 'POST', '/api/me/password', { client: d.client, body: { password: 'driverpass1' } });
  assert.equal(noEmail.status, 400);
  const ok = await call(env, 'POST', '/api/me/password', { client: d.client, body: { email: 'dana@example.com', password: 'driverpass1' } });
  assert.equal(ok.status, 200);
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: {}, body: { email: 'dana@example.com', password: 'driverpass1' } })).status, 200);
});

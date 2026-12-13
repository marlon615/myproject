import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, makeJob, DAY } from './helpers.js';

async function ownerLogin(env) {
  const owner = { ip: '10.77.0.1' };
  assert.equal((await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: 'wrong-key-wrong-key' } })).status, 401);
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).status, 401);
  assert.equal((await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } })).status, 200);
  return owner;
}

test('Owner dashboard: only with the owner key; lists every company, its plan and payments', async () => {
  const env = makeEnv({ PAYPAL_LINK: 'https://www.paypal.com/ncp/payment/TEST' });
  const a = await signup(env);
  const b = await signup(env, { country: 'JM', timezone: 'America/Jamaica' });
  await makeJob(env, a.client);
  // Company bosses can't use the owner dashboard.
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: a.client })).status, 401);
  const owner = await ownerLogin(env);
  let o = (await call(env, 'GET', '/api/owner/overview', { client: owner })).data;
  assert.equal(o.totals.companies, 2);
  assert.equal(o.totals.trial, 2);
  assert.equal(o.paypal_link, 'https://www.paypal.com/ncp/payment/TEST');
  assert.deepEqual(o.plans.map((p) => [p.id, p.price_usd_cents, p.max_trucks]), [['solo', 3900, 1], ['fleet', 9900, 10], ['enterprise', 24900, null]]);
  const rowA = o.companies.find((c) => c.id === a.me.company.id);
  assert.equal(rowA.jobs_all, 1);
  assert.equal(rowA.country_name, 'United States');
  // Mark 3 months paid by PayPal.
  const paid = await call(env, 'POST', `/api/owner/companies/${b.me.company.id}/paid`, { client: owner, body: { months: 3, amount_cents: 29700, method: 'paypal', note: 'Invoice 7' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.paid_until, '2027-03-13');
  o = (await call(env, 'GET', '/api/owner/overview', { client: owner })).data;
  assert.equal(o.totals.paying, 1);
  assert.equal(o.totals.collected_month_cents, 29700);
  assert.equal(o.totals.monthly_cents, o.companies.find((c) => c.id === b.me.company.id).plan_price_cents);
  const detail = (await call(env, 'GET', `/api/owner/companies/${b.me.company.id}`, { client: owner })).data;
  assert.equal(detail.payments.length, 1);
  assert.equal(detail.company.access.state, 'paid');
  assert.equal(detail.company.prices_json, undefined);
  // Undo puts it back to trial.
  assert.equal((await call(env, 'DELETE', `/api/owner/payments/${paid.data.id}`, { client: owner })).status, 200);
  assert.equal((await call(env, 'GET', `/api/owner/companies/${b.me.company.id}`, { client: owner })).data.company.access.state, 'trial');
  assert.equal((await call(env, 'POST', '/api/owner/logout', { client: owner, body: {} })).status, 200);
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).status, 401);
});

test('Owner sign-in ends after 12 hours', async () => {
  const env = makeEnv();
  const owner = await ownerLogin(env);
  env.__now += 13 * 3600000;
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).status, 401);
});

test('No owner key set means the owner dashboard stays shut', async () => {
  const env = makeEnv({ OWNER_KEY: '' });
  assert.equal((await call(env, 'POST', '/api/owner/login', { client: { ip: '10.77.1.1' }, body: { key: '' } })).status, 503);
});

test('Trial ends, 3 grace days, then the app pauses until paid; paying opens it again', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  env.__now += 14 * DAY; // Dec 28: last trial day
  assert.equal((await call(env, 'GET', '/api/me', { client })).data.access.state, 'trial');
  env.__now += 3 * DAY; // Dec 31: grace
  assert.equal((await call(env, 'GET', '/api/me', { client })).data.access.state, 'grace');
  assert.equal((await call(env, 'GET', '/api/jobs', { client })).status, 200);
  env.__now += DAY; // Jan 1: paused
  const locked = await call(env, 'GET', '/api/jobs', { client });
  assert.equal(locked.status, 402);
  assert.match(locked.data.error, /overdue/);
  const me2 = await call(env, 'GET', '/api/me', { client });
  assert.equal(me2.status, 200, 'the app can still load to show the pay screen');
  assert.equal(me2.data.access.state, 'locked');
  assert.equal((await call(env, 'GET', '/api/billing', { client })).status, 200);
  // Extra trial days or a payment opens it again. (Owner sign-in lasts 12 hours, so sign in now.)
  const owner = await ownerLogin(env);
  assert.equal((await call(env, 'POST', `/api/owner/companies/${me.company.id}/trial`, { client: owner, body: { days: 7 } })).data.trial_ends, '2027-01-08');
  assert.equal((await call(env, 'GET', '/api/jobs', { client })).status, 200);
  await call(env, 'POST', `/api/owner/companies/${me.company.id}/paid`, { client: owner, body: { months: 1, amount_cents: 3900 } });
  assert.equal((await call(env, 'GET', '/api/me', { client })).data.access.state, 'paid');
});

test('Owner can switch a company off, reset the boss password, change plan, and plan truck limits apply', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const owner = await ownerLogin(env);
  // Plan limits: Solo covers 1 truck (the one made at sign-up).
  await call(env, 'POST', `/api/owner/companies/${me.company.id}/plan`, { client: owner, body: { plan_id: 'solo' } });
  const t = await call(env, 'POST', '/api/trucks', { client, body: { name: 'Truck 2' } });
  assert.equal(t.status, 402);
  assert.match(t.data.error, /Solo plan covers 1 truck/);
  await call(env, 'POST', `/api/owner/companies/${me.company.id}/plan`, { client: owner, body: { plan_id: 'fleet' } });
  assert.equal((await call(env, 'POST', '/api/trucks', { client, body: { name: 'Truck 2' } })).status, 201);
  assert.equal((await call(env, 'POST', `/api/owner/companies/${me.company.id}/plan`, { client: owner, body: { plan_id: 'gold' } })).status, 400);
  // Edit a plan's price.
  assert.equal((await call(env, 'PATCH', '/api/owner/plans/fleet', { client: owner, body: { price_usd_cents: 8900, name: 'Fleet', max_trucks: 10 } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).data.plans.find((p) => p.id === 'fleet').price_usd_cents, 8900);
  // Reset password: old sessions end, temp password works once shown.
  const r = await call(env, 'POST', `/api/owner/companies/${me.company.id}/reset-password`, { client: owner, body: { user_id: me.user.id } });
  assert.equal(r.status, 200);
  assert.equal((await call(env, 'GET', '/api/me', { client })).status, 401);
  const back = { ip: '10.77.2.1' };
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: back, body: { email: r.data.email, password: r.data.temp_password } })).status, 200);
  // Switch off: the company gets the switched-off message.
  await call(env, 'POST', `/api/owner/companies/${me.company.id}/status`, { client: owner, body: { status: 'off' } });
  const off = await call(env, 'GET', '/api/jobs', { client: back });
  assert.equal(off.status, 402);
  assert.match(off.data.error, /switched off/);
  await call(env, 'POST', `/api/owner/companies/${me.company.id}/status`, { client: owner, body: { status: 'active' } });
  assert.equal((await call(env, 'GET', '/api/jobs', { client: back })).status, 200);
});

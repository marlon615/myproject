import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, services, setWorker, DAY } from './helpers.js';
import { accessState } from '../src/lib/access.js';
import { nextPeriod, paymentNoticeText } from '../src/lib/billing.js';

const env0 = { GRACE_DAYS: '3' };

test('account states: trial, paid, grace, unpaid, switched off', () => {
  assert.equal(accessState({ status: 'active', trial_ends: '2026-12-27' }, '2026-12-14', env0).state, 'trial');
  assert.equal(accessState({ status: 'active', trial_ends: '2026-12-27', paid_until: '2027-01-26' }, '2027-01-02', env0).state, 'active');
  const g = accessState({ status: 'active', trial_ends: '2026-12-27' }, '2026-12-29', env0);
  assert.equal(g.state, 'grace');
  assert.equal(g.usable, true);
  assert.equal(g.daysLeft, 1);
  const u = accessState({ status: 'active', trial_ends: '2026-12-27' }, '2026-12-31', env0);
  assert.equal(u.state, 'unpaid');
  assert.equal(u.usable, false);
  assert.equal(accessState({ status: 'off', paid_until: '2030-01-01' }, '2026-12-14', env0).state, 'off');
  assert.equal(accessState({ status: 'active' }, '2026-12-14', env0).state, 'unpaid');
});

test('paying early stacks on the end of the current month or trial', () => {
  assert.deepEqual(nextPeriod({ trial_ends: '2026-12-27' }, '2026-12-20', 1), { from: '2026-12-28', to: '2027-01-27' });
  assert.deepEqual(nextPeriod({ paid_until: '2027-01-27' }, '2027-01-20', 2), { from: '2027-01-28', to: '2027-03-27' });
  assert.deepEqual(nextPeriod({ paid_until: '2026-11-30' }, '2026-12-14', 1), { from: '2026-12-14', to: '2027-01-13' });
  assert.deepEqual(nextPeriod({ paid_until: '2027-01-31' }, '2027-01-20', 1), { from: '2027-02-01', to: '2027-02-28' });
});

test('owner dashboard needs the owner key', async () => {
  const env = makeEnv();
  const owner = {};
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).status, 401);
  assert.equal((await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: 'wrong' } })).status, 401);
  // A worker login is not an owner login.
  const { client } = await signup(env);
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client })).status, 401);
  assert.equal((await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).status, 200);
  await call(env, 'POST', '/api/owner/logout', { client: owner, body: {} });
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).status, 401);
});

test('owner login is refused when no strong key is set, and is rate limited', async () => {
  const env = makeEnv({ OWNER_KEY: 'short' });
  assert.equal((await call(env, 'POST', '/api/owner/login', { client: {}, body: { key: 'short' } })).status, 503);
  const env2 = makeEnv();
  const c = { ip: '10.66.0.1' };
  for (let i = 0; i < 5; i++) await call(env2, 'POST', '/api/owner/login', { client: c, body: { key: 'nope' } });
  assert.equal((await call(env2, 'POST', '/api/owner/login', { client: c, body: { key: env2.OWNER_KEY } })).status, 429);
});

async function ownerScene() {
  const env = makeEnv();
  const owner = {};
  await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } });
  const a = await signup(env, { business_name: 'Alpha Barbers' });
  const b = await signup(env, { business_name: 'Beta Beauty', trade: 'makeup' });
  return { env, owner, a, b };
}

test('owner sees every worker: plan, paid this month, join date and usage', async () => {
  const { env, owner, a, b } = await ownerScene();
  const [cut] = await services(env, a.client);
  await call(env, 'POST', '/api/appointments', { client: a.client, body: { client_name: 'X', client_phone: '8765550401', service_ids: [cut.id], date: '2026-12-15', start_min: 600 } });
  const o = (await call(env, 'GET', '/api/owner/overview', { client: owner })).data;
  assert.equal(o.summary.workers, 2);
  assert.equal(o.summary.trial, 2);
  const alpha = o.workers.find((w) => w.id === a.worker.id);
  assert.equal(alpha.plan_name, 'Standard');
  assert.equal(alpha.plan_price_cents, 2500);
  assert.equal(alpha.paid_this_month, false);
  assert.equal(alpha.access.state, 'trial');
  assert.equal(alpha.usage.bookings_30d, 1);
  assert.equal(alpha.usage.clients, 1);
  assert.equal(alpha.usage.active_days_30d, 1);
  assert.ok(alpha.created_at > 0);
  assert.equal(alpha.password_hash, undefined);
  const d = (await call(env, 'GET', `/api/owner/workers/${b.worker.id}`, { client: owner })).data;
  assert.equal(d.worker.business_name, 'Beta Beauty');
  assert.equal(d.worker.password_hash, undefined);
});

test('owner marks a worker paid, and that stacks months and switches them back on', async () => {
  const { env, owner, a } = await ownerScene();
  const r = await call(env, 'POST', `/api/owner/workers/${a.worker.id}/paid`, { client: owner, body: { method: 'lynk', months: 1 } });
  assert.equal(r.status, 201);
  assert.equal(r.data.payment.amount_cents, 2500);
  assert.equal(r.data.payment.from, '2026-12-28'); // after the 14-day trial
  assert.equal(r.data.worker.paid_until, '2027-01-27');
  const o = (await call(env, 'GET', '/api/owner/overview', { client: owner })).data;
  assert.equal(o.workers.find((w) => w.id === a.worker.id).paid_this_month, true);
  assert.equal(o.summary.collected_this_month_cents, 2500);
  assert.equal((await call(env, 'POST', `/api/owner/workers/${a.worker.id}/paid`, { client: owner, body: { method: 'card' } })).status, 400);
  // Undo the payment.
  const undo = await call(env, 'DELETE', `/api/owner/payments/${r.data.payment.id}`, { client: owner });
  assert.equal(undo.data.worker.paid_until, null);
});

test('unpaid accounts switch off: app, booking link and AI all stop; paying turns them back on', async () => {
  const { env, owner, a } = await ownerScene();
  const [cut] = await services(env, a.client);
  env.__now += 15 * DAY; // trial over, inside the 3 grace days
  const me = (await call(env, 'GET', '/api/me', { client: a.client })).data;
  assert.equal(me.worker.access.state, 'grace');
  assert.equal((await call(env, 'GET', '/api/today', { client: a.client })).status, 200);
  env.__now += 4 * DAY; // past grace
  const locked = await call(env, 'GET', '/api/today', { client: a.client });
  assert.equal(locked.status, 402);
  assert.equal(locked.data.code, 'account_locked');
  // They can still see what they owe and how to pay.
  const bill = await call(env, 'GET', '/api/billing', { client: a.client });
  assert.equal(bill.status, 200);
  assert.equal(bill.data.access.state, 'unpaid');
  assert.equal((await call(env, 'GET', `/api/public/${a.worker.slug}`)).data.worker.open, false);
  const tryBook = await call(env, 'POST', `/api/public/${a.worker.slug}/book`, { client: { ip: '10.7.7.7' }, body: { name: 'Al', phone: '8765550402', service_ids: [cut.id], date: '2027-01-05', start_min: 600 } });
  assert.equal(tryBook.status, 403);
  // The owner login lasts 12 hours, so after 19 days the owner logs in again.
  assert.equal((await call(env, 'POST', `/api/owner/workers/${a.worker.id}/paid`, { client: owner, body: { method: 'cash' } })).status, 401);
  await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } });
  assert.equal((await call(env, 'POST', `/api/owner/workers/${a.worker.id}/paid`, { client: owner, body: { method: 'cash' } })).status, 201);
  assert.equal((await call(env, 'GET', '/api/today', { client: a.client })).status, 200);
  assert.equal((await call(env, 'GET', `/api/public/${a.worker.slug}`)).data.worker.open, true);
});

test('owner switches a worker off and on; off signs them out', async () => {
  const { env, owner, a } = await ownerScene();
  const off = await call(env, 'POST', `/api/owner/workers/${a.worker.id}/status`, { client: owner, body: { status: 'off' } });
  assert.equal(off.data.worker.access.state, 'off');
  assert.equal((await call(env, 'GET', '/api/today', { client: a.client })).status, 401);
  const login = await call(env, 'POST', '/api/auth/login', { client: a.client, body: { email: 'shop' + a.worker.email.match(/\d+/)[0] + '@example.com', password: 'correct-horse-9' } });
  assert.equal(login.status, 200);
  assert.equal((await call(env, 'GET', '/api/today', { client: a.client })).status, 402);
  assert.equal((await call(env, 'GET', `/api/public/${a.worker.slug}`)).data.worker.open, false);
  await call(env, 'POST', `/api/owner/workers/${a.worker.id}/status`, { client: owner, body: { status: 'active' } });
  assert.equal((await call(env, 'GET', '/api/today', { client: a.client })).status, 200);
  assert.equal((await call(env, 'POST', `/api/owner/workers/${a.worker.id}/status`, { client: owner, body: { status: 'maybe' } })).status, 400);
});

test('payment notice: shows in the worker app and gives the owner a WhatsApp message to send', async () => {
  const env = makeEnv({ PAY_BANK_DETAILS: 'BANK PLACEHOLDER 000', PAY_LYNK_HANDLE: '@lynk-placeholder' });
  const owner = {};
  await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } });
  const a = await signup(env, { business_name: 'Gamma Cuts' });
  const r = await call(env, 'POST', `/api/owner/workers/${a.worker.id}/notice`, { client: owner, body: {} });
  assert.equal(r.status, 201);
  assert.match(r.data.notice.message, /Gamma Cuts/);
  assert.match(r.data.notice.message, /US\$25/);
  assert.match(r.data.notice.message, /BANK PLACEHOLDER 000/);
  assert.match(r.data.notice.message, /FullChair, M\. D\. Williams Enterprise/);
  assert.match(r.data.notice.message, /Please pay by (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \d+\./);
  assert.ok(r.data.whatsapp_link.startsWith(`https://wa.me/${a.worker.phone}?text=`));
  const me = (await call(env, 'GET', '/api/me', { client: a.client })).data;
  assert.equal(me.notices.length, 1);
  await call(env, 'POST', `/api/notices/${me.notices[0].id}/read`, { client: a.client, body: {} });
  assert.equal((await call(env, 'GET', '/api/me', { client: a.client })).data.notices.length, 0);
  const text = paymentNoticeText(env, { business_name: 'X' }, { price_cents: 2500 }, { state: 'unpaid' });
  assert.match(text, /paused until the payment comes in/);
});

test('owner changes the plan price and resets a worker password', async () => {
  const { env, owner, a } = await ownerScene();
  const p = await call(env, 'PATCH', '/api/owner/plans/standard', { client: owner, body: { price_cents: 3000 } });
  assert.equal(p.data.plan.price_cents, 3000);
  const r = await call(env, 'POST', `/api/owner/workers/${a.worker.id}/reset-password`, { client: owner, body: {} });
  assert.equal(r.data.temporary_password.length, 10);
  assert.equal((await call(env, 'GET', '/api/today', { client: a.client })).status, 401);
  const email = (await call(env, 'GET', `/api/owner/workers/${a.worker.id}`, { client: owner })).data.worker.email;
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: {}, body: { email, password: r.data.temporary_password } })).status, 200);
  setWorker(env, a.worker.id, { plan: 'standard' });
});

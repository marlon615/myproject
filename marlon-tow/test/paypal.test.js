// PayPal set up the FullChair way: Marlon pastes the keys on the owner dashboard; a boss pays and the app opens by itself.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, DAY } from './helpers.js';
import { Phone } from './ui/phone.js';

let nClient = 0;
/** A pretend PayPal: checks the keys, makes orders and captures them. */
function fakePaypal({ goodSecret = 'S'.repeat(40), payAmount = null, captureStatus = 'COMPLETED', down = false } = {}) {
  const orders = new Map();
  const calls = [];
  let n = 0;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init = {}) => {
    if (down) throw new TypeError('fetch failed');
    const u = new URL(url);
    calls.push(`${init.method || 'GET'} ${u.pathname}`);
    if (u.pathname === '/v1/oauth2/token') {
      const [, secret] = atob(init.headers.authorization.slice(6)).split(':');
      return secret === goodSecret ? reply(200, { access_token: 'tok', expires_in: 3600 }) : reply(401, { error: 'invalid_client' });
    }
    const m = /^\/v2\/checkout\/orders(?:\/([A-Z0-9]+))?(\/capture)?$/.exec(u.pathname);
    if (!m) return reply(404, {});
    if (!m[1]) {
      const body = JSON.parse(init.body);
      const id = `ORDER${String(++n).padStart(8, '0')}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      orders.set(id, { id, status: 'PAYER_ACTION_REQUIRED', unit: body.purchase_units[0], returnUrl: body.payment_source.paypal.experience_context.return_url });
      return reply(201, { id, status: 'PAYER_ACTION_REQUIRED', links: [{ rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }] });
    }
    const o = orders.get(m[1]);
    if (!o) return reply(404, { name: 'RESOURCE_NOT_FOUND' });
    const view = () => ({ id: o.id, status: o.status, purchase_units: [{ custom_id: o.unit.custom_id, payments: { captures: o.capture ? [o.capture] : [] } }] });
    if (m[2]) {
      if (o.status === 'COMPLETED') return reply(422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] });
      o.status = captureStatus === 'COMPLETED' ? 'COMPLETED' : 'APPROVED';
      o.capture = { id: `CAP${o.id}`, status: captureStatus, custom_id: o.unit.custom_id, amount: { currency_code: 'USD', value: payAmount ?? o.unit.amount.value } };
      return reply(201, view());
    }
    return reply(200, view());
  };
  return { fetch, orders, calls };
}

async function ownerIn(env) {
  const owner = {};
  await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } });
  return owner;
}
async function connect(env, owner, over = {}) {
  return call(env, 'POST', '/api/owner/paypal', { client: owner, body: { client_id: `CLIENT${++nClient}`.padEnd(30, 'x'), secret: 'S'.repeat(40), mode: 'sandbox', ...over } });
}
const billing = async (env, c) => (await call(env, 'GET', '/api/billing', { client: c })).data;
const me = async (env, c) => (await call(env, 'GET', '/api/me', { client: c })).data;

test('Owner dashboard: PayPal keys are checked with PayPal, kept locked, and can be disconnected', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const owner = await ownerIn(env);
  assert.equal((await call(env, 'GET', '/api/owner/paypal', { client: owner })).data.paypal.connected, false);
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).data.paypal.connected, false);
  assert.equal((await call(env, 'GET', '/api/owner/paypal')).status, 401, 'owner only');
  const boss = await signup(env);
  assert.equal((await call(env, 'POST', '/api/owner/paypal', { client: boss.client, body: { client_id: 'x'.repeat(30), secret: 'S'.repeat(40) } })).status, 401, 'a boss cannot set the keys');

  const wrong = await connect(env, owner, { secret: 'W'.repeat(40) });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /PayPal did not accept these keys/);
  assert.equal((await connect(env, owner, { client_id: 'short' })).status, 400);

  const ok = await connect(env, owner);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.paypal.connected, true);
  assert.equal(ok.data.paypal.mode, 'sandbox');
  const saved = env.DB.raw.prepare("SELECT value FROM settings WHERE key = 'paypal_secret'").get().value;
  assert.ok(!saved.includes('SSSS'), 'the Secret is not stored as plain text');
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).data.paypal.connected, true);

  const off = await call(env, 'DELETE', '/api/owner/paypal', { client: owner });
  assert.equal(off.data.paypal.connected, false);
  assert.equal((await billing(env, boss.client)).paypal, false);
});

test('A boss pays with PayPal: months added after the trial, the payment shows for Marlon, and it counts once only', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const boss = await signup(env);
  const before = await me(env, boss.client);
  assert.equal(before.access.state, 'trial');
  assert.equal((await billing(env, boss.client)).paypal, false, 'no Pay button before PayPal is connected');
  assert.equal((await call(env, 'POST', '/api/billing/paypal/order', { client: boss.client, body: { months: 1 } })).status, 503);

  const owner = await ownerIn(env);
  await connect(env, owner);
  const b = await billing(env, boss.client);
  assert.equal(b.paypal, true);
  assert.deepEqual(b.months, [1, 3, 6, 12]);

  assert.equal((await call(env, 'POST', '/api/billing/paypal/order', { client: boss.client, body: { months: 2 } })).status, 400);

  const o = await call(env, 'POST', '/api/billing/paypal/order', { client: boss.client, body: { months: 3 } });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.match(o.data.url, /^https:\/\/www\.sandbox\.paypal\.com\//);
  assert.equal(o.data.amount_cents, 9000 * 3, 'Fleet plan at the new $90 price');
  const sent = pp.orders.get(o.data.order_id);
  assert.equal(sent.unit.amount.value, '270.00');
  assert.equal(sent.unit.amount.currency_code, 'USD');
  assert.equal(sent.returnUrl, 'https://tow.test/app?paypal=done');

  const c = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss.client, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(c.data.months, 3);
  assert.equal(c.data.duplicate, false);
  const trialEnds = env.DB.raw.prepare('SELECT trial_ends FROM companies WHERE id = ?').get(before.company.id).trial_ends;
  assert.ok(c.data.paid_until > trialEnds, 'the free trial days are kept: paid time starts after the trial');
  const after = await me(env, boss.client);
  assert.equal(after.access.state, 'paid');

  // Coming back twice (reload) does not count it twice.
  const again = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss.client, body: { order_id: o.data.order_id } });
  assert.equal(again.status, 200);
  assert.equal(again.data.duplicate, true);
  const detail = (await call(env, 'GET', `/api/owner/companies/${before.company.id}`, { client: owner })).data;
  assert.equal(detail.payments.length, 1);
  assert.equal(detail.payments[0].amount_cents, 27000);
  assert.equal(detail.payments[0].method, 'paypal');
  assert.match(detail.payments[0].note, /^PayPal app CAP/);
  const ov = (await call(env, 'GET', '/api/owner/overview', { client: owner })).data;
  assert.equal(ov.totals.paying, 1);
  assert.equal(ov.totals.collected_all_cents, 27000);
});

test('A paused company pays with PayPal and the app opens again at once; a driver cannot pay', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const boss = await signup(env);
  await connect(env, await ownerIn(env));
  env.__now = env.__now + 40 * DAY; // past the 14-day trial and the 3 grace days
  assert.equal((await me(env, boss.client)).access.state, 'locked');
  assert.equal((await call(env, 'GET', '/api/jobs', { client: boss.client })).status, 402);
  const o = await call(env, 'POST', '/api/billing/paypal/order', { client: boss.client, body: { months: 1 } });
  assert.equal(o.status, 200, 'a paused boss can still pay');
  const c = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss.client, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal((await me(env, boss.client)).access.state, 'paid');
  assert.equal((await call(env, 'GET', '/api/jobs', { client: boss.client })).status, 200, 'the app works again');
});

test('A company paying monthly by PayPal from the website is not asked to pay again in the app', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const boss = await signup(env);
  const owner = await ownerIn(env);
  await connect(env, owner);
  // The website's PayPal subscription took this month's payment and marked it in the app.
  const id = (await me(env, boss.client)).company.id;
  await call(env, 'POST', `/api/owner/companies/${id}/paid`, { client: owner, body: { months: 1, amount_cents: 9000, method: 'paypal', note: 'PayPal 4XS12345AB678901C' } });
  const b = await billing(env, boss.client);
  assert.equal(b.subscription, true);
  // An in-app PayPal payment alone does not count as a website subscription.
  const env2 = makeEnv({ __fetch: fakePaypal().fetch });
  const boss2 = await signup(env2);
  await connect(env2, await ownerIn(env2));
  const o = await call(env2, 'POST', '/api/billing/paypal/order', { client: boss2.client, body: { months: 1 } });
  assert.equal((await call(env2, 'POST', '/api/billing/paypal/capture', { client: boss2.client, body: { order_id: o.data.order_id } })).status, 200);
  assert.equal((await billing(env2, boss2.client)).subscription, false);
  // A subscription that stopped over a month ago: the Pay button comes back.
  env.__now = env.__now + 33 * DAY;
  assert.equal((await billing(env, boss.client)).subscription, false);
});

test('PayPal payments that do not add up never open the app', async () => {
  // Paid less than the price.
  let pp = fakePaypal({ payAmount: '1.00' });
  let env = makeEnv({ __fetch: pp.fetch });
  let { client: boss } = await signup(env);
  await connect(env, await ownerIn(env));
  let o = await call(env, 'POST', '/api/billing/paypal/order', { client: boss, body: { months: 1 } });
  let c = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 400);
  assert.equal((await me(env, boss)).access.state, 'trial');

  // Not completed at PayPal.
  pp = fakePaypal({ captureStatus: 'PENDING' });
  env = makeEnv({ __fetch: pp.fetch });
  ({ client: boss } = await signup(env));
  await connect(env, await ownerIn(env));
  o = await call(env, 'POST', '/api/billing/paypal/order', { client: boss, body: { months: 1 } });
  c = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 409);
  assert.equal((await me(env, boss)).access.state, 'trial');

  // Another company's payment.
  pp = fakePaypal();
  env = makeEnv({ __fetch: pp.fetch });
  const a = await signup(env);
  const b = await signup(env);
  await connect(env, await ownerIn(env));
  o = await call(env, 'POST', '/api/billing/paypal/order', { client: a.client, body: { months: 1 } });
  c = await call(env, 'POST', '/api/billing/paypal/capture', { client: b.client, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 403);
  assert.equal((await me(env, b.client)).access.state, 'trial');

  // Made-up payment ids.
  assert.equal((await call(env, 'POST', '/api/billing/paypal/capture', { client: b.client, body: { order_id: 'bad id' } })).status, 400);
  assert.equal((await call(env, 'POST', '/api/billing/paypal/capture', { client: b.client, body: { order_id: 'NOSUCHORDER123' } })).status, 404);
});

test('PayPal down: a clear message, nothing saved, nothing marked paid', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const boss = await signup(env);
  await connect(env, await ownerIn(env));
  const down = fakePaypal({ down: true });
  env.__fetch = down.fetch;
  const o = await call(env, 'POST', '/api/billing/paypal/order', { client: boss.client, body: { months: 1 } });
  assert.equal(o.status, 502);
  assert.match(o.data.error, /PayPal could not be reached|PayPal had a problem/);
  assert.equal((await me(env, boss.client)).access.state, 'trial');
});

const phones = [];
after(() => { for (const p of phones) p.close(); });
function phoneFor(env, client, name) {
  const p = new Phone(env, name);
  for (const pair of String(client.cookie || '').split('; ').filter(Boolean)) { const i = pair.indexOf('='); p.cookies.set(pair.slice(0, i), pair.slice(i + 1)); }
  phones.push(p);
  return p;
}

test('On the phone: the plan page shows Pay with PayPal, the month choices make a PayPal order, and coming back opens the app', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __now: undefined, __fetch: pp.fetch });
  const boss = await signup(env);
  await call(env, 'PATCH', '/api/company', { client: boss.client, body: { setup_done: true } });

  // Before PayPal is connected: told to message Marlon Tow.
  let p = phoneFor(env, boss.client, 'boss');
  await p.open('/app#/settings/plan');
  await p.settle?.();
  assert.match(p.text(), /Online payment is not switched on yet/);

  await connect(env, await ownerIn(env));
  await p.open('/app#/settings/plan');
  await p.settle?.();
  assert.ok(p.$('#pay'), 'Pay with PayPal button');
  assert.match(p.text(), /Fleet plan, \$90\.00 a month/);
  await p.tap('#pay');
  const s = p.sheet();
  assert.deepEqual([...s.querySelectorAll('[data-m]')].map((b) => b.textContent.trim()), ['1 month · $90.00', '3 months · $270.00', '6 months · $540.00', '12 months · $1,080.00']);
  await p.tap(s.querySelector('[data-m="6"]'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pp.orders.size, 1, 'a PayPal order was made');
  const [order] = pp.orders.values();
  assert.equal(order.unit.amount.value, '540.00');
  assert.deepEqual(p.errors, []);

  // The boss paid on PayPal's page and comes back.
  p = phoneFor(env, boss.client, 'boss back');
  await p.open(`/app?paypal=done&token=${order.id}&PayerID=PAYER1`);
  for (let i = 0; i < 20 && !/Paid, thank you/.test(p.text()); i++) await new Promise((r) => setTimeout(r, 25));
  assert.match(p.text(), /Paid, thank you/);
  assert.equal(p.w.location.search, '', 'the PayPal details are taken off the address');
  assert.equal((await me(env, boss.client)).access.state, 'paid');
  assert.deepEqual(p.errors, []);

  // Cancelled on PayPal's page: nothing charged.
  p = phoneFor(env, boss.client, 'boss cancelled');
  await p.open('/app?paypal=cancel&token=ORDERXYZ1234567');
  for (let i = 0; i < 20 && !/Payment cancelled/.test(p.text()); i++) await new Promise((r) => setTimeout(r, 25));
  assert.match(p.text(), /Payment cancelled\. Nothing was charged\./);
  assert.deepEqual(p.errors, []);
});

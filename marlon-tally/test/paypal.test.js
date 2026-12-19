// PayPal: Marlon connects it on the owner dashboard; a boss pays and the store switches on by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup } from './helpers.js';

let nClient = 0;
/** A pretend PayPal: checks the keys, makes orders and captures them. */
function fakePaypal({ goodSecret = 'S'.repeat(40), payAmount = null, captureStatus = 'COMPLETED' } = {}) {
  const orders = new Map();
  const calls = [];
  let n = 0;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init = {}) => {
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
      const id = `ORDER${String(++n).padStart(8, '0')}`;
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

test('owner dashboard: PayPal keys are checked with PayPal, kept encrypted, and can be disconnected', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const owner = await ownerIn(env);
  assert.equal((await call(env, 'GET', '/api/owner/paypal', { client: owner })).data.paypal.connected, false);
  assert.equal((await call(env, 'GET', '/api/owner/paypal')).status, 401, 'owner only');

  const wrong = await connect(env, owner, { secret: 'W'.repeat(40) });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /PayPal did not accept these keys/);

  const ok = await connect(env, owner);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.paypal.connected, true);
  assert.equal(ok.data.paypal.mode, 'sandbox');
  const saved = env.DB.raw.prepare("SELECT value FROM settings WHERE key = 'paypal_secret'").get().value;
  assert.ok(!saved.includes('SSSS'), 'the Secret is not stored as plain text');

  const page = await call(env, 'GET', '/owner', { raw: true });
  assert.equal(page.status, 200);

  const off = await call(env, 'DELETE', '/api/owner/paypal', { client: owner });
  assert.equal(off.data.paypal.connected, false);
});

test('a boss pays with PayPal: the store switches on by itself, the payment shows for Marlon, and it counts once only', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const { client: boss, me } = await signup(env);
  assert.equal(me.access.state, 'unpaid');
  assert.equal(me.billing.paypal, false, 'no Pay button before PayPal is connected');
  assert.equal((await call(env, 'POST', '/api/billing/paypal/order', { client: boss, body: { months: 1 } })).status, 503);

  const owner = await ownerIn(env);
  await connect(env, owner);
  assert.equal((await call(env, 'GET', '/api/me', { client: boss })).data.billing.paypal, true);

  const bad = await call(env, 'POST', '/api/billing/paypal/order', { client: boss, body: { months: 2 } });
  assert.equal(bad.status, 400);

  const o = await call(env, 'POST', '/api/billing/paypal/order', { client: boss, body: { months: 3 } });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.match(o.data.url, /^https:\/\/www\.sandbox\.paypal\.com\//);
  assert.equal(o.data.amount, 9900 * 3);
  const sent = pp.orders.get(o.data.order_id);
  assert.equal(sent.unit.amount.value, '297.00');
  assert.equal(sent.returnUrl, 'https://tally.test/app?paypal=done');

  const c = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(c.data.months, 3);
  assert.equal(c.data.duplicate, false);
  const after = (await call(env, 'GET', '/api/me', { client: boss })).data;
  assert.equal(after.access.state, 'paid');
  assert.equal(after.access.paid_until, c.data.paid_until);
  assert.equal((await call(env, 'POST', '/api/counts', { client: boss, body: {} })).status, 201, 'counting is open now');

  // Coming back twice (reload) does not count it twice.
  const again = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss, body: { order_id: o.data.order_id } });
  assert.equal(again.status, 200);
  assert.equal(again.data.duplicate, true);
  const { payments } = (await call(env, 'GET', `/api/owner/stores/${me.store.id}/payments`, { client: owner })).data;
  assert.equal(payments.length, 1);
  assert.equal(payments[0].amount, 29700);
  assert.equal(payments[0].months, 3);
  assert.match(payments[0].note, /^PayPal CAP/);
});

test('PayPal payments that do not add up never switch a store on', async () => {
  // Paid less than the price.
  let pp = fakePaypal({ payAmount: '1.00' });
  let env = makeEnv({ __fetch: pp.fetch });
  let { client: boss } = await signup(env);
  await connect(env, await ownerIn(env));
  let o = await call(env, 'POST', '/api/billing/paypal/order', { client: boss, body: { months: 1 } });
  let c = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 400);
  assert.equal((await call(env, 'GET', '/api/me', { client: boss })).data.access.state, 'unpaid');

  // Not completed at PayPal.
  pp = fakePaypal({ captureStatus: 'PENDING' });
  env = makeEnv({ __fetch: pp.fetch });
  ({ client: boss } = await signup(env));
  await connect(env, await ownerIn(env));
  o = await call(env, 'POST', '/api/billing/paypal/order', { client: boss, body: { months: 1 } });
  c = await call(env, 'POST', '/api/billing/paypal/capture', { client: boss, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 409);
  assert.equal((await call(env, 'GET', '/api/me', { client: boss })).data.access.state, 'unpaid');

  // Another store's payment.
  pp = fakePaypal();
  env = makeEnv({ __fetch: pp.fetch });
  const a = await signup(env);
  const b = await signup(env);
  await connect(env, await ownerIn(env));
  o = await call(env, 'POST', '/api/billing/paypal/order', { client: a.client, body: { months: 1 } });
  c = await call(env, 'POST', '/api/billing/paypal/capture', { client: b.client, body: { order_id: o.data.order_id } });
  assert.equal(c.status, 403);
  assert.equal((await call(env, 'GET', '/api/me', { client: b.client })).data.access.state, 'unpaid');

  // Made-up order id.
  c = await call(env, 'POST', '/api/billing/paypal/capture', { client: b.client, body: { order_id: '../../x' } });
  assert.equal(c.status, 400);
});

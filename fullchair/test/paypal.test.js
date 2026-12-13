// PayPal monthly subscriptions: owner connects PayPal, barber pays with PayPal on My plan, payments come in
// through PayPal's signed webhook / the return page / the cron, the booking link follows the payments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, setWorker, scheduled, DAY } from './helpers.js';

const CLIENT_ID = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const SECRET = 'EFgHiJkLmNoPqRsTuVwXyZ0123456789abcd';

/** A small stand-in for the PayPal REST API, enough for FullChair's calls. */
function fakePaypal() {
  const pp = { products: [], plans: [], webhooks: [], subs: new Map(), txs: new Map(), calls: [], verify: 'SUCCESS', n: 0 };
  pp.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body && typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body;
    pp.calls.push({ method, path: u.pathname, host: u.host, body });
    const ok = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/v1/oauth2/token') {
      const auth = init.headers.authorization;
      return auth === `Basic ${btoa(`${CLIENT_ID}:${SECRET}`)}` ? ok({ access_token: 'tok', expires_in: 32400 }) : ok({ error: 'invalid_client' }, 401);
    }
    if (init.headers?.authorization !== 'Bearer tok') return ok({}, 401);
    if (u.pathname === '/v1/catalogs/products' && method === 'POST') { const p = { id: `PROD-${++pp.n}AAAA`, ...body }; pp.products.push(p); return ok(p, 201); }
    if (u.pathname === '/v1/billing/plans' && method === 'POST') { const p = { id: `P-${++pp.n}PLAN`, ...body }; pp.plans.push(p); return ok(p, 201); }
    if (u.pathname === '/v1/notifications/webhooks' && method === 'GET') return ok({ webhooks: pp.webhooks });
    if (u.pathname === '/v1/notifications/webhooks' && method === 'POST') { const w = { id: `WH-${++pp.n}`, ...body }; pp.webhooks.push(w); return ok(w, 201); }
    if (u.pathname === '/v1/notifications/verify-webhook-signature') return ok({ verification_status: pp.verify });
    if (u.pathname === '/v1/billing/subscriptions' && method === 'POST') {
      const id = `I-${String(++pp.n).padStart(6, '0')}SUB`;
      const s = { id, status: 'APPROVAL_PENDING', plan_id: body.plan_id, custom_id: body.custom_id, create_time: '2026-12-14T13:00:00Z', ctx: body.application_context, links: [{ rel: 'approve', href: `https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=BA-${id}` }] };
      pp.subs.set(id, s);
      pp.txs.set(id, []);
      return ok(s, 201);
    }
    let m = /^\/v1\/billing\/subscriptions\/([^/]+)(\/(transactions|cancel))?$/.exec(u.pathname);
    if (m) {
      const s = pp.subs.get(m[1]);
      if (!s) return ok({ name: 'RESOURCE_NOT_FOUND' }, 404);
      if (m[3] === 'transactions') return ok({ transactions: pp.txs.get(s.id) });
      if (m[3] === 'cancel') { s.status = 'CANCELLED'; return new Response(null, { status: 204 }); }
      return ok({ id: s.id, status: s.status, custom_id: s.custom_id, plan_id: s.plan_id, create_time: s.create_time, billing_info: { next_billing_time: s.next } });
    }
    return ok({ name: 'NOT_FOUND', path: u.pathname }, 404);
  };
  pp.approve = (id, next) => { const s = pp.subs.get(id); s.status = 'ACTIVE'; s.next = next; };
  pp.charge = (id, txId, value = '25.00') => { pp.txs.get(id).push({ id: txId, status: 'COMPLETED', time: new Date().toISOString(), amount_with_breakdown: { gross_amount: { currency_code: 'USD', value } } }); };
  return pp;
}

async function ownerClient(env) {
  const owner = { ip: '10.9.9.9' };
  assert.equal((await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } })).status, 200);
  return owner;
}

const SIGNED = { 'paypal-transmission-sig': 'sig', 'paypal-transmission-id': 't1', 'paypal-transmission-time': '2026-12-28T15:00:00Z', 'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.paypal.com/cert' };

async function connected() {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const owner = await ownerClient(env);
  const r = await call(env, 'POST', '/api/owner/paypal', { client: owner, body: { client_id: CLIENT_ID, secret: SECRET, mode: 'sandbox' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { pp, env, owner, status: r.data.paypal };
}

test('owner connects PayPal: keys are checked, kept locked, and the product and payment alerts are made once', async () => {
  const pp = fakePaypal();
  const env = makeEnv({ __fetch: pp.fetch });
  const owner = await ownerClient(env);
  // Not connected yet: barbers see "coming soon", the webhook is closed.
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).data.billing.paypal.connected, false);
  assert.equal((await call(env, 'POST', '/webhooks/billing/paypal', { body: {} })).status, 404);
  // Only the owner can connect.
  assert.equal((await call(env, 'POST', '/api/owner/paypal', { client: {}, body: { client_id: CLIENT_ID, secret: SECRET } })).status, 401);
  // Wrong secret: refused with a clear message, nothing saved.
  const wrong = await call(env, 'POST', '/api/owner/paypal', { client: owner, body: { client_id: CLIENT_ID, secret: SECRET.replace('E', 'X'), mode: 'sandbox' } });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /did not accept these keys/);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM settings').get().n, 0);
  // Half-pasted keys.
  assert.equal((await call(env, 'POST', '/api/owner/paypal', { client: owner, body: { client_id: 'abc', secret: SECRET } })).status, 400);

  const r = await call(env, 'POST', '/api/owner/paypal', { client: owner, body: { client_id: CLIENT_ID, secret: SECRET, mode: 'sandbox' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.paypal.connected, true);
  assert.equal(r.data.paypal.mode, 'sandbox');
  assert.ok(pp.calls.every((c) => c.host === 'api-m.sandbox.paypal.com'));
  assert.equal(pp.products.length, 1);
  assert.equal(pp.products[0].type, 'SERVICE');
  assert.equal(pp.webhooks.length, 1);
  assert.equal(pp.webhooks[0].url, 'https://fullchair.test/webhooks/billing/paypal');
  assert.ok(pp.webhooks[0].event_types.some((e) => e.name === 'PAYMENT.SALE.COMPLETED'));
  // The secret is stored encrypted, never as typed, and never sent back.
  const stored = env.DB.raw.prepare(`SELECT value FROM settings WHERE key = 'paypal_secret'`).get().value;
  assert.equal(stored.includes(SECRET), false);
  const ov = await call(env, 'GET', '/api/owner/overview', { client: owner });
  assert.equal(JSON.stringify(ov.data).includes(SECRET), false);
  assert.equal(ov.data.billing.online_ready, true);
  assert.equal(ov.data.billing.provider, 'paypal');
  // Connecting again reuses the same product and webhook.
  await call(env, 'POST', '/api/owner/paypal', { client: owner, body: { client_id: CLIENT_ID, secret: SECRET, mode: 'sandbox' } });
  assert.equal(pp.products.length, 1);
  assert.equal(pp.webhooks.length, 1);
  // A changed owner key means the saved secret can no longer be opened: the dashboard asks for the keys again.
  const env2 = { ...env, OWNER_KEY: 'a-different-owner-key-0123456789' };
  const o2 = await ownerClient(env2);
  const st = (await call(env2, 'GET', '/api/owner/paypal', { client: o2 })).data.paypal;
  assert.equal(st.connected, false);
  assert.equal(st.needs_keys_again, true);
  // Disconnect.
  assert.equal((await call(env, 'DELETE', '/api/owner/paypal', { client: owner })).status, 200);
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).data.billing.online_ready, false);
});

test('barber in the free trial pays with PayPal: first charge after the trial, then the payment comes in and the link stays on', async () => {
  const { pp, env } = await connected();
  let owner;
  const { client, worker } = await signup(env); // trial to 27 December
  let b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.online_ready, true);
  assert.equal(b.provider, 'paypal');
  assert.equal(b.paypal.on, false);
  assert.equal(b.paypal.free_days, 14);

  const r = await call(env, 'POST', '/api/billing/checkout', { client, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.url, /^https:\/\/www\.sandbox\.paypal\.com\//);
  // The plan: 14 free days, then US$25.00 every month, for ever.
  const plan = pp.plans.at(-1);
  assert.deepEqual(plan.billing_cycles[0], { frequency: { interval_unit: 'DAY', interval_count: 14 }, tenure_type: 'TRIAL', sequence: 1, total_cycles: 1 });
  assert.equal(plan.billing_cycles[1].tenure_type, 'REGULAR');
  assert.deepEqual(plan.billing_cycles[1].frequency, { interval_unit: 'MONTH', interval_count: 1 });
  assert.equal(plan.billing_cycles[1].total_cycles, 0);
  assert.deepEqual(plan.billing_cycles[1].pricing_scheme.fixed_price, { value: '25.00', currency_code: 'USD' });
  const sub = [...pp.subs.values()].at(-1);
  assert.equal(sub.custom_id, worker.id);
  assert.equal(sub.ctx.return_url, 'https://fullchair.test/connect/paypal/return');
  assert.equal(sub.ctx.shipping_preference, 'NO_SHIPPING');

  // The barber agrees on PayPal and comes back.
  pp.approve(sub.id, '2026-12-28T10:00:00Z');
  const back = await call(env, 'GET', `/connect/paypal/return?subscription_id=${sub.id}&ba_token=BA-1&token=T`);
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), 'https://fullchair.test/app#/billing?paid=1');
  b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.paypal.on, true);
  assert.equal(b.paypal.next_payment, '2026-12-28');
  assert.equal(b.access.state, 'trial');
  assert.equal(b.history.length, 0); // nothing taken during the trial
  // Paying twice is not possible.
  assert.equal((await call(env, 'POST', '/api/billing/checkout', { client, body: {} })).data.code, 'paypal_already_on');

  // 28 December: PayPal takes the first US$25 and sends its signed alert.
  env.__now += 14 * DAY;
  pp.charge(sub.id, 'TX-1');
  const event = { id: 'WH-EV-1', event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: 'TX-1', billing_agreement_id: sub.id, amount: { total: '25.00', currency: 'USD' } } };
  assert.equal((await call(env, 'POST', '/webhooks/billing/paypal', { body: event, headers: SIGNED })).status, 200);
  assert.equal((await call(env, 'POST', '/webhooks/billing/paypal', { body: event, headers: SIGNED })).status, 200); // PayPal repeats
  b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.history.length, 1);
  assert.equal(b.history[0].amount_cents, 2500);
  assert.equal(b.history[0].provider, 'paypal');
  assert.equal(b.paid_until, '2027-01-27');
  assert.equal(b.access.state, 'active');
  assert.equal((await call(env, 'GET', `/api/public/${worker.slug}`)).data.worker.open, true);

  // The owner dashboard shows the payment and the PayPal status.
  owner = await ownerClient(env); // two weeks later: log in again
  const ov = (await call(env, 'GET', '/api/owner/overview', { client: owner })).data;
  assert.equal(ov.summary.collected_this_month_cents, 2500);
  assert.equal(ov.summary.paying, 1);
  assert.equal(ov.recent_payments[0].provider, 'paypal');
  assert.equal(ov.recent_payments[0].business_name, worker.business_name);
  assert.equal(ov.workers.find((w) => w.id === worker.id).paypal_status, 'ACTIVE');
  const detail = (await call(env, 'GET', `/api/owner/workers/${worker.id}`, { client: owner })).data;
  assert.equal(detail.payments[0].method, 'online');
  assert.equal(detail.worker.paypal_status, 'ACTIVE');
});

test('PayPal payments stop: the account goes to grace, then pauses, and the booking link switches off until PayPal pays again', async () => {
  const { pp, env } = await connected();
  const { client, worker } = await signup(env);
  // Trial already over (in the grace days): PayPal plan has no free days, so the first charge is straight away.
  setWorker(env, worker.id, { trial_ends: '2026-12-12' });
  assert.equal((await call(env, 'GET', '/api/billing', { client })).data.paypal.free_days, 0);
  await call(env, 'POST', '/api/billing/checkout', { client, body: {} });
  const plan = pp.plans.at(-1);
  assert.equal(plan.billing_cycles.length, 1);
  assert.equal(plan.billing_cycles[0].tenure_type, 'REGULAR');
  const sub = [...pp.subs.values()].at(-1);
  pp.approve(sub.id, '2027-01-14T10:00:00Z');
  pp.charge(sub.id, 'TX-A');
  // The barber comes back to the app without the return page (e.g. the installed app): My plan reads PayPal itself.
  let b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.history.length, 1);
  assert.equal(b.paid_until, '2027-01-13');
  assert.equal(b.access.state, 'active');

  // The next month's payment fails: no money, so no new paid time.
  env.__now += 31 * DAY; // 14 January
  pp.subs.get(sub.id).status = 'SUSPENDED';
  await scheduled(env);
  assert.equal(env.DB.raw.prepare('SELECT paypal_status FROM workers WHERE id = ?').get(worker.id).paypal_status, 'SUSPENDED');
  b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.access.state, 'grace');
  assert.equal((await call(env, 'GET', `/api/public/${worker.slug}`)).data.worker.open, true);
  env.__now += 4 * DAY; // past the 3 grace days
  const shut = (await call(env, 'GET', `/api/public/${worker.slug}`)).data;
  assert.equal(shut.worker.open, false);
  assert.equal(shut.services.length, 0);
  b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.access.state, 'unpaid');

  // PayPal collects the outstanding payment: the cron picks it up and the link is back on.
  pp.subs.get(sub.id).status = 'ACTIVE';
  pp.charge(sub.id, 'TX-B');
  env.DB.raw.prepare('UPDATE workers SET paypal_synced_at = 0 WHERE id = ?').run(worker.id);
  await scheduled(env);
  b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.access.state, 'active');
  assert.equal(b.history.length, 2);
  assert.equal((await call(env, 'GET', `/api/public/${worker.slug}`)).data.worker.open, true);
});

test('PayPal webhooks are only trusted after PayPal confirms the signature, and only for the right barber', async () => {
  const { pp, env } = await connected();
  const { client, worker } = await signup(env);
  const other = await signup(env);
  await call(env, 'POST', '/api/billing/checkout', { client, body: {} });
  const sub = [...pp.subs.values()].at(-1);
  pp.approve(sub.id, '2026-12-28T10:00:00Z');
  pp.charge(sub.id, 'TX-9');
  const event = { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: 'TX-9', billing_agreement_id: sub.id } };
  // No signature headers, or PayPal says the signature is wrong: nothing changes.
  await call(env, 'POST', '/webhooks/billing/paypal', { body: event });
  pp.verify = 'FAILURE';
  await call(env, 'POST', '/webhooks/billing/paypal', { body: event, headers: SIGNED });
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM subscription_payments').get().n, 0);
  // Nonsense ids are ignored.
  pp.verify = 'SUCCESS';
  assert.equal((await call(env, 'POST', '/webhooks/billing/paypal', { body: { event_type: 'PAYMENT.SALE.COMPLETED', resource: { billing_agreement_id: "I-1' OR 1=1" } }, headers: SIGNED })).status, 200);
  // Signed: the payment lands on the barber whose subscription it is, not anyone else.
  await call(env, 'POST', '/webhooks/billing/paypal', { body: event, headers: SIGNED });
  const rows = env.DB.raw.prepare('SELECT worker_id FROM subscription_payments').all();
  assert.deepEqual(rows.map((r) => r.worker_id), [worker.id]);
  assert.equal((await call(env, 'GET', '/api/billing', { client: other.client })).data.history.length, 0);
  // The return page with another barber's subscription id cannot change anything for the other barber.
  await call(env, 'GET', `/connect/paypal/return?subscription_id=${sub.id}`, { client: other.client });
  assert.equal((await call(env, 'GET', '/api/billing', { client: other.client })).data.paypal.on, false);
});

test('barber stops PayPal payments: PayPal is told, paid time is kept, and they can start again later', async () => {
  const { pp, env } = await connected();
  const { client, worker } = await signup(env);
  await call(env, 'POST', '/api/billing/checkout', { client, body: {} });
  const sub = [...pp.subs.values()].at(-1);
  pp.approve(sub.id, '2026-12-28T10:00:00Z');
  await call(env, 'GET', `/connect/paypal/return?subscription_id=${sub.id}`);
  const stop = await call(env, 'POST', '/api/billing/paypal/stop', { client });
  assert.equal(stop.status, 200);
  assert.equal(pp.subs.get(sub.id).status, 'CANCELLED');
  assert.ok(pp.calls.some((c) => c.path === `/v1/billing/subscriptions/${sub.id}/cancel`));
  const b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.paypal.on, false);
  assert.equal(b.access.state, 'trial'); // still has the free days
  assert.equal((await call(env, 'POST', '/api/billing/paypal/stop', { client })).status, 400);
  // Starting again makes a fresh subscription.
  const again = await call(env, 'POST', '/api/billing/checkout', { client, body: {} });
  assert.equal(again.status, 200);
  assert.notEqual([...pp.subs.values()].at(-1).id, sub.id);
  assert.equal(env.DB.raw.prepare('SELECT paypal_sub_id FROM workers WHERE id = ?').get(worker.id).paypal_sub_id, [...pp.subs.values()].at(-1).id);
});

test('pages: My plan has the Pay with PayPal button and the owner dashboard has the PayPal box', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const owner = readFileSync(new URL('../public/owner.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/ui.css', import.meta.url), 'utf8');
  assert.match(app, /'Pay with ', h\('b', 'PayPal'\)/);
  assert.match(app, /\/api\/billing\/paypal\/stop/);
  assert.match(owner, /\/api\/owner\/paypal/);
  assert.match(owner, /Latest fee payments/);
  assert.match(css, /\.btn\.paypal \{/);
});

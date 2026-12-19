import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, makeApp, makePaypal, call, NOW } from './helpers.js';
import { videoFrom, standing } from '../src/index.js';
import { resetOwnerSession } from '../src/app.js';

const realFetch = globalThis.fetch;
let ipN = 0;
const client = () => ({ ip: '10.1.0.' + (++ipN), cookie: '' });
const form = (o = {}) => ({ plan: 'fleet', company_name: 'Big Rig Towing', name: 'Sam Lee', email: `sam${++ipN}@bigrig.test`, phone: '+1 555 0100', country: 'US', password: 'longpassword1', ...o });

function withPaypal(t) {
  const pp = makePaypal();
  globalThis.fetch = pp.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  return pp;
}
async function ownerClient(env) {
  const c = client();
  const r = await call(env, 'POST', '/api/owner/login', { body: { key: env.OWNER_KEY }, client: c });
  assert.equal(r.status, 200);
  return c;
}
async function connectPaypal(env) {
  const o = await ownerClient(env);
  const r = await call(env, 'POST', '/api/owner/paypal', { body: { client_id: 'CLIENT_ID_live_0123456789abcdef', secret: 'SECRET_live_0123456789abcdef', mode: 'live' }, client: o });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return o;
}
test.beforeEach(() => resetOwnerSession());

test('pages: home, sign-up, pay, terms, privacy, owner load with security headers; .html redirects; 404 page', async () => {
  const env = makeEnv();
  for (const p of ['/', '/start', '/pay', '/terms', '/privacy', '/owner']) {
    const r = await call(env, 'GET', p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.doesNotMatch(r.data, /<script>(?!\s*<\/script>)|style="/, p + ' has inline script or style');
  }
  const red = await call(env, 'GET', '/terms.html');
  assert.equal(red.status, 301);
  assert.equal(red.headers.get('location'), 'https://site.test/terms');
  const nf = await call(env, 'GET', '/nope');
  assert.equal(nf.status, 404);
  assert.match(nf.data, /<html/);
  const css = await call(env, 'GET', '/site.css');
  assert.equal(css.status, 200);
});

test('home page has every section Marlon asked for, and nothing he ruled out', async () => {
  const env = makeEnv();
  const html = (await call(env, 'GET', '/')).data;
  for (const s of ['Run your whole tow company', 'any computer, laptop, tablet or phone', 'Voice setup guide', 'Car photo fills it in', 'id="demo"', 'id="demo-play"', 'No paper books', 'No lost slips', 'No chasing payments', 'Start free trial',
    'New tow', 'Dropped off', 'Release and pay', 'Unlimited drivers', 'Unlimited tows', '$34', '$90', '$235', '14 days',
    'marlonappsales@gmail.com', 'The Marlon Team', 'M. D. Williams Enterprise', 'QR', 'offline', 'Signature on screen', 'id="video-frame"']) {
    assert.ok(html.includes(s), 'missing: ' + s);
  }
  assert.doesNotMatch(html, /book a call|video call|zoom|schedule a demo|meeting/i);
  for (const p of ['/', '/start', '/pay', '/terms', '/privacy', '/404-page']) {
    const page = (await call(env, 'GET', p)).data;
    assert.doesNotMatch(page, /Marlon Williams|Marlon D\.|book a call/i, p);
    assert.doesNotMatch(page, /876|wa\.me|Phone or WhatsApp|Message us on WhatsApp/i, p + ': WhatsApp number must be gone');
    assert.doesNotMatch(page, /on your phone|on the phone|from your phone|Signature on the phone|saved on the phone/i, p + ': no phone-only wording');
  }
});

test('config: plans in US dollars, 14-day trial, PayPal off until connected, no video yet', async () => {
  const env = makeEnv();
  const r = await call(env, 'GET', '/api/config');
  assert.deepEqual(r.data.plans.map((p) => [p.id, p.price_cents]), [['solo', 3400], ['fleet', 9000], ['enterprise', 23500]]);
  assert.equal(r.data.trial_days, 14);
  assert.equal(r.data.paypal, false);
  assert.equal(r.data.video, null);
});

test('countries come from the app', async () => {
  const env = makeEnv();
  const r = await call(env, 'GET', '/api/countries');
  assert.equal(r.status, 200);
  assert.equal(r.data.default, 'US');
});

test('sign-up makes the boss login in the app, sets the picked plan there, and starts a 14-day trial', async () => {
  const env = makeEnv();
  const c = client();
  const r = await call(env, 'POST', '/api/signup', { body: form({ plan: 'solo', email: 'boss@acme.test' }), client: c });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.trial_ends, '2026-12-28');
  assert.equal(r.data.paypal, false);
  const su = env.APP.calls.find((x) => x.path === '/api/auth/signup');
  assert.equal(su.body.email, 'boss@acme.test');
  assert.equal(su.body.country, 'US');
  assert.equal(su.ip, c.ip, 'customer IP is passed on so the app rate limit is per customer');
  assert.equal(su.origin, null, 'no Origin header, so the app accepts it');
  const plan = env.APP.calls.find((x) => x.path.endsWith('/plan'));
  assert.equal(plan.body.plan_id, 'solo');
  assert.equal(env.APP.companies.get('co1').plan_id, 'solo');
  const row = await env.DB.prepare('SELECT * FROM signups').first();
  assert.equal(row.plan_in_app, 1);
  assert.equal(row.app_company_id, 'co1');
  assert.equal(row.sub_status, 'none');
});

test('sign-up refuses bad input, a used email, and a cross-site post', async () => {
  const env = makeEnv();
  assert.equal((await call(env, 'POST', '/api/signup', { body: form({ plan: 'gold' }), client: client() })).status, 400);
  assert.equal((await call(env, 'POST', '/api/signup', { body: form({ email: 'nope' }), client: client() })).status, 400);
  assert.equal((await call(env, 'POST', '/api/signup', { body: form({ password: 'short' }), client: client() })).status, 400);
  assert.equal((await call(env, 'POST', '/api/signup', { body: form({ company_name: '' }), client: client() })).status, 400);
  const ok = await call(env, 'POST', '/api/signup', { body: form({ email: 'a@b.test' }), client: client() });
  assert.equal(ok.status, 201);
  const dup = await call(env, 'POST', '/api/signup', { body: form({ email: 'a@b.test' }), client: client() });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.code, 'email_taken');
  env.APP.emails.add('inapp@b.test');
  const dup2 = await call(env, 'POST', '/api/signup', { body: form({ email: 'inapp@b.test' }), client: client() });
  assert.equal(dup2.status, 409);
  const x = await call(env, 'POST', '/api/signup', { body: form(), client: client(), headers: { origin: 'https://evil.test' } });
  assert.equal(x.status, 403);
});

test('sign-up: app down gives a plain message and saves nothing; no app owner key still works', async () => {
  const env = makeEnv({ APP: makeApp({ down: true }) });
  const r = await call(env, 'POST', '/api/signup', { body: form(), client: client() });
  assert.equal(r.status, 502);
  assert.match(r.data.error, /could not be reached/);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) n FROM signups').first()).n, 0);

  const env2 = makeEnv({ APP_OWNER_KEY: '' });
  const r2 = await call(env2, 'POST', '/api/signup', { body: form(), client: client() });
  assert.equal(r2.status, 201);
  assert.equal((await env2.DB.prepare('SELECT plan_in_app FROM signups').first()).plan_in_app, 0);
});

test('sign-up is limited to 8 an hour from one place', async () => {
  const env = makeEnv();
  const c = client();
  for (let i = 0; i < 8; i++) assert.equal((await call(env, 'POST', '/api/signup', { body: form(), client: c })).status, 201);
  assert.equal((await call(env, 'POST', '/api/signup', { body: form(), client: c })).status, 429);
});

test('pay start before PayPal is connected says so plainly', async () => {
  const env = makeEnv();
  const s = await call(env, 'POST', '/api/signup', { body: form(), client: client() });
  const r = await call(env, 'POST', '/api/pay/start', { body: { signup_id: s.data.signup_id }, client: client() });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'paypal_off');
});

test('owner connects PayPal: product, three monthly USD plans with the right prices, and the webhook', async (t) => {
  const pp = withPaypal(t);
  const env = makeEnv();
  await connectPaypal(env);
  const prices = [...pp.plans.values()].map((p) => [p.name, p.billing_cycles[0].pricing_scheme.fixed_price.value, p.billing_cycles[0].pricing_scheme.fixed_price.currency_code, p.billing_cycles[0].frequency.interval_unit]);
  assert.deepEqual(prices, [['Marlon Tow Solo', '34.00', 'USD', 'MONTH'], ['Marlon Tow Fleet', '90.00', 'USD', 'MONTH'], ['Marlon Tow Enterprise', '235.00', 'USD', 'MONTH']]);
  assert.equal(pp.webhooks[0].url, 'https://site.test/api/paypal/webhook');
  assert.equal((await call(env, 'GET', '/api/config')).data.paypal, true);
  // connecting again with the same keys makes no new plans
  const before = pp.plans.size;
  await connectPaypal(env);
  assert.equal(pp.plans.size, before);
});

test('owner connect with wrong PayPal keys gives a plain message and saves nothing', async (t) => {
  withPaypal(t);
  const env = makeEnv();
  const o = await ownerClient(env);
  const r = await call(env, 'POST', '/api/owner/paypal', { body: { client_id: 'WRONG_ID_0123456789abcdefgh', secret: 'WRONG_SECRET_0123456789abc', mode: 'live' }, client: o });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /did not accept/);
  assert.equal((await call(env, 'GET', '/api/config')).data.paypal, false);
});

test('full paid path: sign up, PayPal monthly from trial end, back from PayPal, monthly payment marks the app paid', async (t) => {
  const pp = withPaypal(t);
  const env = makeEnv();
  const o = await connectPaypal(env);
  const s = await call(env, 'POST', '/api/signup', { body: form({ plan: 'enterprise', email: 'big@fleet.test' }), client: client() });
  assert.equal(s.data.paypal, true);
  const id = s.data.signup_id;
  const start = await call(env, 'POST', '/api/pay/start', { body: { signup_id: id }, client: client() });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.match(start.data.approve_url, /^https:\/\/www\.paypal\.com\//);
  const subCall = pp.calls.find((c) => c.path === '/v1/billing/subscriptions' && c.method === 'POST');
  assert.equal(subCall.body.custom_id, id);
  assert.equal(subCall.body.start_time, '2026-12-28T12:00:00Z', 'first charge only when the trial ends');
  assert.equal(subCall.body.plan_id, pp.subs.get([...pp.subs.keys()][0]).plan_id);
  assert.equal(subCall.body.application_context.return_url, `https://site.test/start?s=${id}&paypal=done`);

  // Customer approves on PayPal and comes back.
  const subId = [...pp.subs.keys()][0];
  pp.subs.get(subId).status = 'ACTIVE';
  const conf = await call(env, 'POST', '/api/pay/confirm', { body: { signup_id: id, subscription_id: subId }, client: client() });
  assert.equal(conf.status, 200, JSON.stringify(conf.data));
  assert.equal(conf.data.active, true);

  let ov = (await call(env, 'GET', '/api/owner/overview', { client: o })).data;
  assert.equal(ov.totals.trial, 1);
  assert.equal(ov.totals.trial_paypal, 1);
  assert.equal(ov.signups[0].standing, 'trial_paypal');
  assert.equal(ov.signups[0].plan_name, 'Enterprise');

  // First monthly payment comes in by webhook; the site checks it with PayPal before counting it.
  pp.sales.set('SALE0001ABC', { id: 'SALE0001ABC', state: 'completed', billing_agreement_id: subId, amount: { total: '235.00', currency: 'USD' } });
  const wh = await call(env, 'POST', '/api/paypal/webhook', { body: { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: 'SALE0001ABC' } }, client: client(), headers: { origin: 'https://paypal.com' } });
  assert.equal(wh.status, 200);
  const paid = env.APP.companies.get('co1').paid;
  assert.equal(paid.length, 1);
  assert.deepEqual({ months: paid[0].months, cents: paid[0].amount_cents, method: paid[0].method }, { months: 1, cents: 23500, method: 'paypal' });
  // the same event again is not counted twice
  await call(env, 'POST', '/api/paypal/webhook', { body: { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: 'SALE0001ABC' } }, client: client() });
  assert.equal(env.APP.companies.get('co1').paid.length, 1);

  ov = (await call(env, 'GET', '/api/owner/overview', { client: o })).data;
  assert.equal(ov.totals.paying, 1);
  assert.equal(ov.totals.monthly_cents, 23500);
  assert.equal(ov.totals.collected_all_cents, 23500);
  assert.equal(ov.totals.collected_month_cents, 23500);
  assert.equal(ov.unmarked_payments, 0);
  assert.equal(ov.signups[0].app.access, 'paid');

  // Customer cancels on PayPal.
  pp.subs.get(subId).status = 'CANCELLED';
  await call(env, 'POST', '/api/paypal/webhook', { body: { event_type: 'BILLING.SUBSCRIPTION.CANCELLED', resource: { id: subId } }, client: client() });
  ov = (await call(env, 'GET', '/api/owner/overview', { client: o })).data;
  assert.equal(ov.signups[0].standing, 'stopped');
  assert.equal(ov.totals.not_paying, 1);
});

test('webhook trusts nothing it is told: fake sale, wrong subscription, PayPal off', async (t) => {
  const pp = withPaypal(t);
  const env = makeEnv();
  // PayPal not connected: ignored
  let r = await call(env, 'POST', '/api/paypal/webhook', { body: { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: 'FAKE000001' } }, client: client() });
  assert.equal(r.data.ignored, 'paypal off');
  await connectPaypal(env);
  // a sale PayPal does not know: PayPal is asked, says not found, nothing recorded (502 so PayPal retries a real one)
  r = await call(env, 'POST', '/api/paypal/webhook', { body: { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: 'FAKE000001', amount: { total: '999' } } }, client: client() });
  assert.equal(r.status, 502);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) n FROM payments').first()).n, 0);
  // a real sale for some other subscription
  pp.sales.set('OTHER00001', { id: 'OTHER00001', state: 'completed', billing_agreement_id: 'I-NOTOURS0001', amount: { total: '10.00', currency: 'USD' } });
  r = await call(env, 'POST', '/api/paypal/webhook', { body: { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: 'OTHER00001' } }, client: client() });
  assert.equal(r.data.ignored, 'unknown subscription');
  // junk
  r = await call(env, 'POST', '/api/paypal/webhook', { body: 'not json', client: client() });
  assert.equal(r.status, 200);
});

test('pay confirm refuses a subscription that belongs to someone else', async (t) => {
  const pp = withPaypal(t);
  const env = makeEnv();
  await connectPaypal(env);
  const a = await call(env, 'POST', '/api/signup', { body: form(), client: client() });
  const b = await call(env, 'POST', '/api/signup', { body: form(), client: client() });
  await call(env, 'POST', '/api/pay/start', { body: { signup_id: a.data.signup_id }, client: client() });
  const subA = [...pp.subs.keys()][0];
  const r = await call(env, 'POST', '/api/pay/confirm', { body: { signup_id: b.data.signup_id, subscription_id: subA }, client: client() });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'paypal_mismatch');
});

test('pay later: find a sign-up by email; unknown email says so', async () => {
  const env = makeEnv();
  await call(env, 'POST', '/api/signup', { body: form({ email: 'later@x.test', plan: 'solo' }), client: client() });
  const r = await call(env, 'POST', '/api/pay/find', { body: { email: 'LATER@x.test' }, client: client() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.signup.plan_name, 'Solo');
  assert.equal(r.data.signup.price_cents, 3400);
  const nf = await call(env, 'POST', '/api/pay/find', { body: { email: 'who@x.test' }, client: client() });
  assert.equal(nf.status, 404);
});

test('owner page is locked: no key, wrong key, and logout all keep it closed', async () => {
  const env = makeEnv();
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: client() })).status, 401);
  assert.equal((await call(env, 'POST', '/api/owner/login', { body: { key: 'wrong-key-wrong-key' }, client: client() })).status, 401);
  const o = await ownerClient(env);
  assert.match(o.cookie, /^mts_owner=[a-f0-9]{64}$/);
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: o })).status, 200);
  const saved = o.cookie;
  await call(env, 'POST', '/api/owner/logout', { client: o });
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: { ...o, cookie: saved } })).status, 401);
  // no key set up at all
  const env2 = makeEnv({ OWNER_KEY: '' });
  assert.equal((await call(env2, 'POST', '/api/owner/login', { body: { key: '' }, client: client() })).status, 503);
  // session runs out after 12 hours
  const o3 = await ownerClient(env);
  env.__now = NOW + 13 * 3600000;
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: o3 })).status, 401);
});

test('owner overview counts sign-ups, trials, paying customers and plans', async () => {
  const env = makeEnv();
  for (const plan of ['solo', 'fleet', 'fleet', 'enterprise']) await call(env, 'POST', '/api/signup', { body: form({ plan }), client: client() });
  // one trial ended without paying
  await env.DB.prepare("UPDATE signups SET trial_ends = '2026-12-01' WHERE plan = 'solo'").run();
  const o = await ownerClient(env);
  const ov = (await call(env, 'GET', '/api/owner/overview', { client: o })).data;
  assert.equal(ov.totals.signups, 4);
  assert.equal(ov.totals.trial, 3);
  assert.equal(ov.totals.paying, 0);
  assert.equal(ov.totals.not_paying, 1);
  assert.deepEqual(ov.totals.plans, { solo: 1, fleet: 2, enterprise: 1 });
  assert.equal(ov.app_link, true);
  assert.equal(ov.signups.find((s) => s.plan === 'solo').standing, 'not_paying');
});

test('owner retry puts the plan into the app when it was missed at sign-up', async () => {
  const env = makeEnv({ APP_OWNER_KEY: '' });
  const s = await call(env, 'POST', '/api/signup', { body: form({ plan: 'enterprise' }), client: client() });
  env.APP_OWNER_KEY = 'app-owner-key-0123456789';
  const o = await ownerClient(env);
  const r = await call(env, 'POST', `/api/owner/signups/${s.data.signup_id}/retry`, { client: o });
  assert.equal(r.status, 200);
  assert.equal(r.data.plan_in_app, true);
  assert.equal(env.APP.companies.get('co1').plan_id, 'enterprise');
});

test('owner sets the demo video; only YouTube, Vimeo or an mp4 is taken', async () => {
  const env = makeEnv();
  const o = await ownerClient(env);
  assert.equal((await call(env, 'POST', '/api/owner/video', { body: { link: 'https://evil.test/page' }, client: o })).status, 400);
  const r = await call(env, 'POST', '/api/owner/video', { body: { link: 'https://youtu.be/dQw4w9WgXcQ' }, client: o });
  assert.equal(r.status, 200);
  const cfg = (await call(env, 'GET', '/api/config')).data;
  assert.equal(cfg.video.kind, 'youtube');
  assert.match(cfg.video.src, /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
});

test('videoFrom handles the usual links and refuses the rest', () => {
  assert.equal(videoFrom('https://www.youtube.com/watch?v=dQw4w9WgXcQ').kind, 'youtube');
  assert.equal(videoFrom('https://youtube.com/shorts/dQw4w9WgXcQ').kind, 'youtube');
  assert.equal(videoFrom('https://vimeo.com/123456789').src, 'https://player.vimeo.com/video/123456789');
  assert.equal(videoFrom('https://cdn.test/demo.mp4').kind, 'file');
  assert.equal(videoFrom('/media/demo.mp4').kind, 'file');
  assert.equal(videoFrom('http://cdn.test/demo.mp4'), null);
  assert.equal(videoFrom('javascript:alert(1)'), null);
  assert.equal(videoFrom('https://youtube.com/watch?v=<script>'), null);
  assert.equal(videoFrom(''), null);
});

test('standing in plain words', () => {
  const today = '2026-12-14';
  assert.equal(standing({ sub_status: 'none', trial_ends: '2026-12-20' }, today), 'trial');
  assert.equal(standing({ sub_status: 'active', trial_ends: '2026-12-20' }, today), 'trial_paypal');
  assert.equal(standing({ sub_status: 'active', trial_ends: '2026-12-01', last_paid_at: 1 }, today), 'paying');
  assert.equal(standing({ sub_status: 'none', trial_ends: '2026-12-01' }, today), 'not_paying');
  assert.equal(standing({ sub_status: 'cancelled', trial_ends: '2026-12-20' }, today), 'stopped');
});

test('new prices (Dec 15) with PayPal already connected at the old prices: a new plan is made at the new price, old sign-ups still recognised', async (t) => {
  const pp = withPaypal(t);
  const env = makeEnv();
  await connectPaypal(env);
  // Pretend PayPal was connected before the price change: the stored plans are at $39, $99 and $249.
  const raw = env.DB.raw.prepare("SELECT value FROM settings WHERE key = 'paypal'").get().value;
  const s = JSON.parse(raw);
  const oldSolo = s.plans.solo;
  s.prices = { solo: '39.00', fleet: '99.00', enterprise: '249.00' };
  env.DB.raw.prepare("UPDATE settings SET value = ? WHERE key = 'paypal'").run(JSON.stringify(s));
  const before = pp.plans.size;
  const sign = await call(env, 'POST', '/api/signup', { body: form({ plan: 'solo', email: 'solo@price.test' }), client: client() });
  const start = await call(env, 'POST', '/api/pay/start', { body: { signup_id: sign.data.signup_id }, client: client() });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.equal(pp.plans.size, before + 3, 'one new PayPal plan per plan, made once');
  const subCall = pp.calls.filter((c) => c.path === '/v1/billing/subscriptions' && c.method === 'POST').pop();
  const used = pp.plans.get(subCall.body.plan_id);
  assert.equal(used.billing_cycles[0].pricing_scheme.fixed_price.value, '34.00');
  assert.notEqual(subCall.body.plan_id, oldSolo);
  // A second sign-up makes no more plans.
  const sign2 = await call(env, 'POST', '/api/signup', { body: form({ plan: 'fleet', email: 'fleet@price.test' }), client: client() });
  await call(env, 'POST', '/api/pay/start', { body: { signup_id: sign2.data.signup_id }, client: client() });
  assert.equal(pp.plans.size, before + 3);
  // Someone who started on PayPal at the old Solo price is still recognised as this sign-up when they come back.
  const saved = JSON.parse(env.DB.raw.prepare("SELECT value FROM settings WHERE key = 'paypal'").get().value);
  assert.equal(saved.old_plans[oldSolo], 'solo');
});

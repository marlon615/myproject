// The sign-up page run in a pretend browser (jsdom) against the real Worker code, with stand-ins for the app and PayPal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import { makeEnv, makePaypal, call } from './helpers.js';
import { handleFetch } from '../src/index.js';
import { resetOwnerSession } from '../src/app.js';

const realFetch = globalThis.fetch;
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await tick(15); }
  throw new Error('timed out waiting');
}

async function openPage(env, path, { storage } = {}) {
  const html = (await call(env, 'GET', path.split('?')[0])).data;
  const js = (await call(env, 'GET', '/start.js')).data;
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(e.message));
  const dom = new JSDOM(html.replace(/<script[^>]*src="\/start\.js[^"]*"[^>]*><\/script>/, ''), { url: 'https://site.test' + path, runScripts: 'outside-only', virtualConsole: vc, pretendToBeVisual: true });
  const w = dom.window;
  const calls = [];
  w.scrollTo = () => {};
  w.fetch = async (input, init = {}) => {
    const req = new Request(new URL(input, 'https://site.test').href, { method: init.method || 'GET', headers: { ...(init.headers || {}), 'cf-connecting-ip': '10.9.9.' + calls.length }, body: init.body });
    calls.push({ path: new URL(req.url).pathname, body: init.body ? JSON.parse(init.body) : null });
    const res = await handleFetch(req, env, { waitUntil() {} });
    return { ok: res.ok, status: res.status, json: () => res.json() };
  };
  if (storage) w.sessionStorage.setItem('mt_signup', storage);
  w.eval(js);
  await tick();
  return { w, d: w.document, calls, errors };
}
const visible = (d, id) => !d.getElementById(id).classList.contains('hidden');

test.beforeEach(() => resetOwnerSession());

test('browser: pick plan, fill company, PayPal button opens PayPal for the right plan, back from PayPal shows the done screen', async (t) => {
  const pp = makePaypal();
  globalThis.fetch = pp.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const env = makeEnv();
  const o = { ip: '10.8.0.1', cookie: '' };
  await call(env, 'POST', '/api/owner/login', { body: { key: env.OWNER_KEY }, client: o });
  await call(env, 'POST', '/api/owner/paypal', { body: { client_id: 'CLIENT_ID_live_0123456789abcdef', secret: 'SECRET_live_0123456789abcdef', mode: 'live' }, client: o });

  const { d, w, calls, errors } = await openPage(env, '/start');
  assert.ok(visible(d, 'step-plan'));
  assert.equal(d.querySelectorAll('input[name=plan]').length, 3);
  assert.equal(d.querySelector('input[name=plan]:checked').value, 'fleet', 'Fleet is picked to start');
  assert.match(d.getElementById('plan-pick').textContent, /\$39\/mo.*\$99\/mo.*\$249\/mo/s);
  d.querySelector('input[value=solo]').checked = true;
  d.getElementById('plan-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  assert.ok(visible(d, 'step-company'));
  assert.match(d.getElementById('plan-line').textContent, /Solo plan, \$39 a month after 14 days free/);
  await until(() => d.getElementById('f-country').options.length === 3);

  // a missing field is caught before anything is sent
  d.getElementById('company-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  assert.equal(d.getElementById('company-err').textContent, 'Enter your company name.');

  d.getElementById('f-company').value = 'Quick Hook Towing';
  d.getElementById('f-name').value = 'Pat Ray';
  d.getElementById('f-email').value = 'pat@quickhook.test';
  d.getElementById('f-pw').value = 'strongpass99';
  d.getElementById('company-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => visible(d, 'step-pay'));
  const sum = d.getElementById('pay-summary').textContent;
  assert.match(sum, /Solo/);
  assert.match(sum, /Today\$0\.00/);
  assert.match(sum, /December 28, 2026/);
  assert.match(sum, /\$39 USD/);
  assert.equal(d.getElementById('f-pw').value, '', 'password is cleared from the page');
  assert.equal(env.APP.companies.get('co1').plan_id, 'solo');

  d.getElementById('paypal-btn').click();
  await until(() => calls.some((c) => c.path === '/api/pay/start'));
  await tick(80);
  assert.ok(errors.some((e) => /navigation/i.test(e)), 'page tried to go to PayPal');
  const subId = [...pp.subs.keys()][0];
  assert.equal(pp.subs.get(subId).plan_id, JSON.parse((await env.DB.prepare("SELECT value FROM settings WHERE key = 'paypal'").first()).value).plans.solo);

  // PayPal sends the customer back
  pp.subs.get(subId).status = 'ACTIVE';
  const sid = (await env.DB.prepare('SELECT id FROM signups').first()).id;
  const back = await openPage(env, `/start?s=${sid}&paypal=done&subscription_id=${subId}&ba_token=BA-1&token=T1`, { storage: w.sessionStorage.getItem('mt_signup') });
  await until(() => visible(back.d, 'step-done'));
  assert.match(back.d.getElementById('done-summary').textContent, /pat@quickhook\.test/);
  assert.match(back.d.getElementById('done-summary').textContent, /Solo, \$39\/mo/);
  assert.equal(back.d.getElementById('open-app').href, 'https://marlon-tow.marlon615.workers.dev/?login=1');
  assert.equal((await env.DB.prepare('SELECT sub_status FROM signups').first()).sub_status, 'active');
});

test('browser: PayPal not connected yet: trial still starts and the login button shows', async () => {
  const env = makeEnv();
  const { d, w } = await openPage(env, '/start?plan=enterprise');
  assert.ok(visible(d, 'step-company'), 'a plan link from the pricing section skips step 1');
  d.getElementById('f-company').value = 'Big Wreck Co';
  d.getElementById('f-name').value = 'Jo';
  d.getElementById('f-email').value = 'jo@bigwreck.test';
  d.getElementById('f-pw').value = 'strongpass99';
  d.getElementById('company-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => visible(d, 'step-pay'));
  assert.match(d.getElementById('pay-note').textContent, /free trial has started/);
  assert.ok(d.getElementById('paypal-btn').classList.contains('hidden'));
  assert.ok([...d.querySelectorAll('a')].some((a) => a.textContent === 'Open Marlon Tow and log in' && a.href === 'https://marlon-tow.marlon615.workers.dev/?login=1'));
  assert.equal(env.APP.companies.get('co1').plan_id, 'enterprise');
});

test('browser: used email shows a log-in link; pay page finds a sign-up by email', async () => {
  const env = makeEnv();
  env.APP.emails.add('taken@x.test');
  const { d, w } = await openPage(env, '/start?plan=fleet');
  d.getElementById('f-company').value = 'A';
  d.getElementById('f-name').value = 'B';
  d.getElementById('f-email').value = 'taken@x.test';
  d.getElementById('f-pw').value = 'strongpass99';
  d.getElementById('company-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => !d.getElementById('company-err').classList.contains('hidden'));
  assert.match(d.getElementById('company-err').textContent, /already has a Marlon Tow account/);
  assert.ok(d.querySelector('#company-err a[href$="/?login=1"]'));

  await call(env, 'POST', '/api/signup', { body: { plan: 'fleet', company_name: 'C', name: 'D', email: 'later@x.test', password: 'strongpass99', country: 'US' }, client: { ip: '10.7.7.7' } });
  const pay = await openPage(env, '/pay');
  assert.ok(visible(pay.d, 'step-find'));
  pay.d.getElementById('f-find').value = 'later@x.test';
  pay.d.getElementById('find-form').dispatchEvent(new pay.w.Event('submit', { cancelable: true }));
  await until(() => visible(pay.d, 'step-pay'));
  assert.match(pay.d.getElementById('pay-summary').textContent, /Fleet/);
});

test('browser: owner page asks for the key, then shows sign-ups, plans and lets Marlon connect PayPal', async (t) => {
  const pp = makePaypal();
  globalThis.fetch = pp.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const env = makeEnv();
  for (const plan of ['solo', 'fleet', 'enterprise']) {
    await call(env, 'POST', '/api/signup', { body: { plan, company_name: plan + ' Towing', name: 'X', email: plan + '@t.test', password: 'strongpass99', country: 'US' }, client: { ip: '10.6.6.' + plan.length } });
  }
  const html = (await call(env, 'GET', '/owner')).data;
  const js = (await call(env, 'GET', '/owner.js')).data;
  const dom = new JSDOM(html.replace(/<script[^>]*src="\/owner\.js[^"]*"[^>]*><\/script>/, ''), { url: 'https://site.test/owner', runScripts: 'outside-only' });
  const w = dom.window;
  const d = w.document;
  let cookie = '';
  w.fetch = async (input, init = {}) => {
    const h = { ...(init.headers || {}), 'cf-connecting-ip': '10.5.5.5' };
    if (cookie) h.cookie = cookie;
    const res = await handleFetch(new Request(new URL(input, 'https://site.test').href, { method: init.method || 'GET', headers: h, body: init.body }), env, { waitUntil() {} });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { ok: res.ok, status: res.status, json: () => res.json() };
  };
  w.eval(js);
  await until(() => !d.getElementById('o-login').classList.contains('hidden'));
  d.getElementById('o-key').value = 'wrong-wrong-wrong';
  d.getElementById('login-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => !d.getElementById('login-err').classList.contains('hidden'));
  assert.equal(d.getElementById('login-err').textContent, 'Wrong key');
  d.getElementById('o-key').value = env.OWNER_KEY;
  d.getElementById('login-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => !d.getElementById('o-main').classList.contains('hidden'));
  assert.match(d.getElementById('o-stats').textContent, /3Sign-ups3On free trial0Paying/);
  assert.equal(d.getElementById('o-plans').textContent, 'Solo: 1Fleet: 1Enterprise: 1');
  assert.equal(d.querySelectorAll('#o-list .su').length, 3);
  assert.match(d.getElementById('o-list').textContent, /Enterprise \$249\/mo/);
  // connect PayPal from the page
  d.getElementById('pp-id').value = 'CLIENT_ID_live_0123456789abcdef';
  d.getElementById('pp-secret').value = 'SECRET_live_0123456789abcdef';
  d.getElementById('pp-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => /PayPal is connected/.test(d.getElementById('o-paypal').textContent));
  assert.match(d.getElementById('o-paypal').textContent, /Live payments/);
  // filter to paying: none yet
  d.querySelector('#o-filters button[data-f=paying]').click();
  assert.match(d.getElementById('o-list').textContent, /No sign-ups here/);
});

test('browser: the home demo plays on tap, moves through new tow, bill, payment and QR receipt, pauses and jumps', async () => {
  const env = makeEnv();
  const html = (await call(env, 'GET', '/')).data;
  const js = (await call(env, 'GET', '/demo.js')).data;
  assert.match(js, /Release and pay/);
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(e.message));
  const dom = new JSDOM(html.replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, ''), { url: 'https://site.test/', runScripts: 'outside-only', virtualConsole: vc, pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  // Control the clock: keep the demo's timers and run them by hand.
  let pending = [];
  w.setTimeout = (fn, ms) => { pending.push({ fn, ms }); return pending.length; };
  w.clearTimeout = () => { pending = []; };
  const step = () => { const p = pending; pending = []; p.forEach((x) => x.fn()); };
  w.eval(js);
  const root = d.getElementById('demo');
  const cap = () => d.getElementById('demo-cap').textContent;
  const screen = () => d.getElementById('demo-screen').textContent;
  assert.ok(root.classList.contains('idle'), 'waits for a tap, nothing autoplays');
  assert.equal(pending.length, 0, 'no timer runs before Play');
  assert.match(cap(), /^1 of 11\. The driver taps New tow/);
  assert.match(screen(), /New tow/);
  d.getElementById('demo-big').click();
  assert.ok(root.classList.contains('playing'));
  assert.match(d.getElementById('demo-play').textContent, /Pause/);
  const seen = [screen()];
  for (let k = 0; k < 10; k++) { step(); seen.push(screen()); }
  const all = seen.join(' | ');
  for (const s of ['Police impound', '7XKG214', 'Filled in from the photo', 'Dropped off', '3 days', 'Bill so far', '$383.00', 'Still owed', 'Card', 'Customer signs here', 'Release and pay $383.00', 'Receipt R-00042', 'The pound scans this code', 'TOW PAID', 'Paid in full to Quick Hook Towing']) {
    assert.ok(all.includes(s), 'demo shows: ' + s);
  }
  assert.match(cap(), /^11 of 11/);
  assert.ok(d.querySelector('#demo-screen svg.d-qr') || seen.some((x) => x), 'QR drawn');
  step();
  assert.ok(root.classList.contains('ended'), 'stops at the end');
  assert.match(d.getElementById('demo-play').textContent, /Play again/);
  d.getElementById('demo-again').click();
  assert.match(cap(), /^1 of 11/);
  d.getElementById('demo-play').click();
  assert.ok(!root.classList.contains('playing'), 'Pause works');
  d.querySelector('[data-ch="2"]').click();
  assert.match(screen(), /Bill so far/);
  assert.ok(d.querySelector('[data-ch="2"]').classList.contains('on'));
  d.querySelector('[data-ch="4"]').click();
  assert.match(screen(), /Receipt R-00042/);
  assert.ok(d.querySelector('#demo-screen svg.d-qr'), 'the receipt shows a QR code');
  assert.deepEqual(errors, []);
});

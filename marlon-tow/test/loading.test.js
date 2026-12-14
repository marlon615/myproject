// Never stuck on "Loading": the 8-second server timeout, the phone database falling back to memory (private mode,
// a blocked or hanging database), and the app opening from the phone's saved copy.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Phone } from './ui/phone.js';
import { makeEnv } from './helpers.js';

const env = makeEnv({ __now: undefined });
const phones = [];
const phone = (name) => { const p = new Phone(env, name); phones.push(p); return p; };
after(() => { for (const p of phones) p.close(); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function signedIn(name) {
  n++;
  const p = phone(name);
  const r = await p.request('/api/auth/signup', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ company_name: `Fast Tow ${n}`, name: 'Fran Boss', email: `fast${n}@example.com`, password: 'fast-tow-2026', country: 'US', timezone: 'America/New_York' }),
  });
  assert.equal(r.status, 201);
  // A boss who already went through the first-time setup guide.
  const done = await p.request('/api/company', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setup_done: true }) });
  assert.equal(done.status, 200);
  return p;
}

/** A phone database that fails to open (iPhone Safari private mode in older versions, or a storage bug). */
const failingIdb = { open() { const req = {}; setTimeout(() => { req.error = new Error('The operation is insecure.'); req.onerror?.(); }, 1); return req; } };
/** One that is held open by another tab with an old version. */
const blockedIdb = { open() { const req = {}; setTimeout(() => req.onblocked?.(), 1); return req; } };
/** One that never answers at all. */
const hangingIdb = { open() { return {}; } };

for (const [label, idb, ms] of [['fails to open (private mode)', failingIdb, 0], ['is blocked by another tab', blockedIdb, 0], ['never answers', hangingIdb, 3200]]) {
  test(`phone database ${label}: the app still opens, from memory, and says changes stay on this page`, async () => {
    const p = await signedIn('private');
    p.idb = idb;
    const t0 = Date.now();
    await p.open('/app#/');
    if (ms) await wait(ms);
    await p.settle();
    assert.doesNotMatch(p.text(), /Loading/, p.text().slice(0, 200));
    assert.match(p.text(), /Fast Tow|Home|New tow/);
    assert.ok(Date.now() - t0 < 6000, `opened in ${Date.now() - t0} ms`);
    assert.match(p.text('.toast'), /Private browsing/);
    // It still works: a new tow can be started from memory.
    await p.go('#/new');
    assert.match(p.text(), /Police impound|impound/i);
    assert.deepEqual(p.errors, []);
  });
}

test('server never answers (very weak signal): after 8 seconds the app says "Weak signal. Try again." with a Try again button', async () => {
  const p = await signedIn('weak');
  p.hang = true;
  const t0 = Date.now();
  await p.open('/app#/');
  assert.match(p.text(), /Loading|Marlon Tow/);
  await wait(8300);
  await p.settle(500);
  assert.match(p.text(), /No connection/);
  assert.match(p.text(), /Weak signal\. Try again\./);
  assert.ok(p.$('#reload'), 'Try again button');
  assert.ok(Date.now() - t0 < 10000, 'well before 10 seconds');
  assert.deepEqual(p.errors, []);
});

test('opened before on this phone: the app draws at once from the phone\'s copy, even with the server not answering', async () => {
  const p = await signedIn('again');
  await p.open('/app#/');
  assert.match(p.text(), /Fast Tow|Home/);
  p.hang = true;
  const t0 = Date.now();
  await p.open('/app#/jobs');
  await p.settle(800);
  assert.ok(Date.now() - t0 < 2000, `drawn in ${Date.now() - t0} ms`);
  assert.doesNotMatch(p.text(), /No connection|Loading Marlon Tow/);
  p.hang = false;
});

test('sign-up and log-in use the same 8-second timeout: a hanging log-in shows "Weak signal. Try again." and the button works again', async () => {
  const p = await signedIn('login');
  await p.request('/api/auth/logout', { method: 'POST' }).catch(() => {});
  p.cookies.clear();
  await p.open('/?login=1');
  const f = p.$('#login');
  await p.fill(f.elements.email, `fast${n}@example.com`);
  await p.fill(f.elements.password, 'fast-tow-2026');
  p.hang = true;
  await p.submit(f);
  await wait(8300);
  await p.settle(300);
  assert.equal(p.text('#l-err'), 'Weak signal. Try again.');
  assert.equal(f.querySelector('button[type=submit]').disabled, false);
  p.hang = false;
  await p.submit(f);
  assert.deepEqual(p.navs.at(-1), '/app');
});

test('a fresh app page carries the signed-in details: the app and the boss dashboard draw with no further server calls', async () => {
  const p = await signedIn('boot');
  p.requests = [];
  await p.open('/app#/');
  assert.match(p.text(), /Fast Tow/);
  assert.match(p.text(), /Tows today/);
  const calls = p.requests.filter((r) => r.startsWith('GET /api/'));
  assert.deepEqual(calls.filter((r) => /\/api\/(me|dashboard) /.test(r)), [], calls.join(', '));
  assert.equal(p.$('#boot'), null, 'the details are taken off the page once read');
  // Going back to Home later asks the server again (the numbers in the page are used once).
  await p.go('#/jobs');
  p.requests = [];
  await p.go('#/');
  assert.ok(p.requests.some((r) => r.startsWith('GET /api/dashboard ')), p.requests.join(', '));
  assert.deepEqual(p.errors, []);
});

test('the app page carries no signed-in details for someone not signed in, and none leak into the page source as HTML', async () => {
  const { makeEnv } = await import('./helpers.js');
  const { handleFetch } = await import('../src/index.js');
  const env = makeEnv();
  const html = await (await handleFetch(new Request('https://tow.test/app'), env, {})).text();
  assert.doesNotMatch(html, /id="boot"/);
});

// The five December 15 additions, clicked through on pretend phones: the talking job slip, job sharing between
// companies, live truck tracking on the map, the proof pack PDF, all with and without signal.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Phone } from './ui/phone.js';
import { makeEnv, call, signup, sync, newId, addPeople, root } from './helpers.js';

process.env.TZ = 'America/Jamaica';
const env = makeEnv({ __now: undefined });
const phones = [];
const log = [];
const shot = (p, label) => log.push(`--- ${p.name}: ${label} (${p.w.location.pathname}${p.w.location.hash})\n${p.text()}\n`);
const noErrors = (p) => assert.deepEqual(p.errors, [], `${p.name} had page errors: ${JSON.stringify(p.errors).slice(0, 600)}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
after(() => { for (const p of phones) p.close(); writeFileSync(join(root, 'test', 'ui', 'screens-new.log'), log.join('\n')); });

const KINGSTON = { base_lat: 17.9971, base_lng: -76.7936 };
const SPANISH_TOWN = { base_lat: 17.9911, base_lng: -76.9574 };

/** A signed-up Jamaican company, set up, with a pound and a yard, in job sharing at `base`. */
async function company(name, base) {
  const c = await signup(env, { company_name: name, country: 'JM', timezone: 'America/Jamaica', phone: '876 555 0100' });
  await call(env, 'PATCH', '/api/company', { client: c.client, body: { setup_done: true } });
  await call(env, 'POST', '/api/places', { client: c.client, body: { kind: 'pound', name: 'Spanish Town Pound' } });
  await call(env, 'POST', '/api/places', { client: c.client, body: { kind: 'yard', name: 'Our yard' } });
  if (base) assert.equal((await call(env, 'PATCH', '/api/share/settings', { client: c.client, body: { ...base, share_on: true } })).status, 200);
  return c;
}
function phoneFor(client, name, opts = {}) {
  const p = new Phone(env, name);
  Object.assign(p, opts);
  for (const pair of String(client.cookie || '').split('; ').filter(Boolean)) { const i = pair.indexOf('='); p.cookies.set(pair.slice(0, i), pair.slice(i + 1)); }
  phones.push(p);
  return p;
}
const jobsOf = async (c) => (await call(env, 'GET', '/api/jobs', { client: c.client })).data.jobs;
/** Tap the mic, let the phone hear phone.speech, and tap again for "done" (or wait for the quiet). */
async function say(p, speech, { tapDone = true } = {}) {
  p.speech = speech;
  await p.tap('#mic');
  await wait(30);
  if (tapDone && p.$('#mic.live')) await p.tap('#mic');
  await p.settle();
}
const checkBox = (p, k) => p.$(`#check [data-k="${k}"]`)?.value;

const ace = await company('Ace Towing Kingston', KINGSTON);
const best = await company('Best Wreckers Spanish Town', SPANISH_TOWN);

// ---------------------------------------------------------------- talking job slip
test('Talking job slip: "Toyota Corolla, plate 1234 HJ, Spanish Town to the pound" fills the slip and opens Check; nothing saved until Save', async () => {
  const boss = phoneFor(ace.client, 'ace-boss', { listens: true });
  await boss.open('/app#/new');
  shot(boss, 'New tow with the mic');
  assert.ok(boss.$('#mic'), 'big mic on New tow');
  assert.match(boss.text('#mic'), /Say the job/);
  // The phone hears it in two pieces, with a second guess for the second piece.
  await say(boss, { pieces: ['Toyota Corolla plate 1234 HJ', ['Spanish Town to the pound', 'Spanish Town to the pond']] });
  assert.equal(boss.w.location.hash, '#/new/impound', 'the pound means a police impound');
  assert.ok(!boss.$('[data-step="3"]').hidden, 'straight to the Check page');
  shot(boss, 'Check page after talking');
  assert.equal(checkBox(boss, 'plate'), '1234 HJ');
  assert.equal(checkBox(boss, 'make'), 'Toyota');
  assert.equal(checkBox(boss, 'model'), 'Corolla');
  assert.equal(checkBox(boss, 'pickup_location'), 'Spanish Town');
  assert.equal(checkBox(boss, 'pound_name'), 'Spanish Town Pound', 'matched to the company\'s own pound');
  assert.match(boss.text('#heard-banner'), /I heard: Toyota Corolla plate 1234 HJ Spanish Town to the pound/);
  assert.match(boss.text('#heard-banner'), /Nothing is saved until you tap Save/);
  assert.ok(boss.$('[name=plate]').classList.contains('ai'), 'filled boxes are marked for checking');
  assert.equal((await jobsOf(ace)).length, 0, 'nothing saved by talking');
  // The driver fixes the colour on the Check page, then saves.
  await boss.fill('#check [data-k="colour"]', 'White');
  // The owner wasn't said: Save asks for it rather than saving a half job.
  await boss.submit('#f');
  assert.match(boss.text('#err'), /Add the owner or driver name, their phone/);
  assert.equal((await jobsOf(ace)).length, 0);
  await boss.fill('#check [data-k="owner_name"]', 'John Brown');
  await boss.fill('#check [data-k="owner_phone"]', '876 555 0199');
  await boss.submit('#f');
  await wait(50); await boss.settle();
  const jobs = await jobsOf(ace);
  assert.equal(jobs.length, 1, `saved: ${boss.text('#err')} | ${boss.w.location.hash} | ${boss.toast()} | ${boss.requests.slice(-4).join(', ')}`);
  assert.equal(jobs[0].plate, '1234 HJ');
  assert.equal(jobs[0].make, 'Toyota');
  assert.equal(jobs[0].model, 'Corolla');
  assert.equal(jobs[0].colour, 'White');
  assert.equal(jobs[0].pickup_location, 'Spanish Town');
  assert.equal(jobs[0].type, 'impound');
  assert.equal(boss.recognisers[0].lang, 'en-JM', 'listens in Jamaican English for a Jamaican company');
  assert.equal(boss.recognisers[0].maxAlternatives, 3);
  noErrors(boss);
});

test('Talking job slip: when the words don\'t say the kind of job, it asks; a crash fills the crash form with owner and extras', async () => {
  const boss = phoneFor(ace.client, 'ace-boss-2', { listens: true });
  await boss.open('/app#/new');
  await say(boss, { pieces: ['blue Honda Fit plate five six seven eight F K, owner Mary Smith 876 444 1234, need winching'] });
  assert.equal(boss.w.location.hash, '#/new', 'stays to ask');
  assert.match(boss.text('#mic-heard'), /Now tap the kind of job/);
  await boss.tap('a[href="#/new/crash"]');
  assert.ok(!boss.$('[data-step="3"]').hidden);
  assert.equal(checkBox(boss, 'plate'), '5678 FK');
  assert.equal(checkBox(boss, 'colour'), 'Blue');
  assert.equal(checkBox(boss, 'owner_name'), 'Mary Smith');
  assert.equal(checkBox(boss, 'owner_phone'), '876 444 1234');
  assert.ok(boss.$('[name=x_winching]').checked, 'winching ticked');
  assert.match(boss.text('#check'), /✓ Winching/);
  // What was said is used once: a new form later starts empty.
  await boss.go('#/new/impound');
  assert.equal(boss.$('[name=plate]').value, '');
  noErrors(boss);
});

test('Talking job slip: never writes over what the driver typed; offers to switch when the words say the other kind of job', async () => {
  const boss = phoneFor(ace.client, 'ace-boss-3', { listens: true });
  await boss.open('/app#/new/crash');
  assert.ok(boss.$('#mic'), 'mic on the form too');
  await boss.type('plate', 'XYZ 999');
  await say(boss, { pieces: ['police seized a red Nissan Tiida plate 4321 HJ take it to the pound'] });
  assert.equal(checkBox(boss, 'plate'), 'XYZ 999', 'typed plate kept');
  assert.equal(checkBox(boss, 'make'), 'Nissan');
  assert.match(boss.text('#heard-banner'), /That sounds like a police impound/);
  await boss.tap('#heard-switch');
  assert.equal(boss.w.location.hash, '#/new/impound');
  assert.equal(checkBox(boss, 'make'), 'Nissan');
  assert.equal(checkBox(boss, 'pound_name'), 'Spanish Town Pound');
  noErrors(boss);
});

test('Talking job slip with no signal: the phone that needs internet says so, and typing works as before', async () => {
  const boss = phoneFor(ace.client, 'ace-boss-4', { listens: true });
  await boss.open('/app#/new/impound');
  await boss.loseSignal();
  await say(boss, { error: 'network' }, { tapDone: false });
  assert.match(boss.text('#mic-heard'), /Talking needs signal on this phone. Type the job instead/);
  assert.ok(!boss.$('#mic').classList.contains('live'), 'the mic is ready again');
  assert.ok(!boss.$('[data-step="1"]').hidden, 'still on the form to type');
  // Blocked microphone, and nothing heard.
  await say(boss, { error: 'not-allowed' }, { tapDone: false });
  assert.match(boss.text('#mic-heard'), /microphone is blocked/);
  noErrors(boss);
});

test('Talking job slip: the phone stops after each sentence (some Androids do); it keeps listening and ends by itself when it goes quiet', async () => {
  const boss = phoneFor(ace.client, 'ace-boss-6', { listens: true });
  await boss.open('/app#/new');
  await say(boss, { sessions: [['grey Toyota Axio plate 7788 HK'], ['crash on Washington Boulevard'], ['take it to our yard no key']] }, { tapDone: false });
  assert.ok(boss.$('#mic.live'), 'still listening between sentences');
  await wait(3800); // nothing new said for a few seconds: it stops by itself
  await boss.settle();
  assert.equal(boss.w.location.hash, '#/new/crash');
  assert.equal(checkBox(boss, 'plate'), '7788 HK');
  assert.equal(checkBox(boss, 'pickup_location'), 'Washington Boulevard');
  assert.equal(checkBox(boss, 'taken_to'), 'Our yard', boss.text('#heard-banner') + ' / ' + boss.$$('#places option').map((o) => o.value).join('|'));
  assert.ok(boss.$('[name=x_no_key]')?.checked ?? true);
  assert.ok(boss.recognisers.length >= 3, 'started again after each sentence');
  noErrors(boss);
});

test('Talking job slip: a phone that can\'t listen shows no mic at all', async () => {
  const boss = phoneFor(ace.client, 'ace-boss-5', { listens: false });
  await boss.open('/app#/new');
  assert.equal(boss.$('#mic'), null);
  await boss.go('#/new/crash');
  assert.equal(boss.$('#mic'), null);
  assert.ok(boss.$('[name=plate]'), 'the typing form as before');
  noErrors(boss);
});

// ---------------------------------------------------------------- job sharing
let passedJob;
test('Job sharing: Ace passes a job on; Best Wreckers sees it on Home and takes it; Ace sees it passed', async () => {
  const [r] = await sync(env, ace.client, { kind: 'job.create', data: { id: newId('job'), type: 'crash', plate: '7788 HK', make: 'Toyota', model: 'Axio', pickup_location: 'Spanish Town Road', owner_name: 'Paul Morgan', owner_phone: '876 222 3344' } });
  passedJob = r.job;
  const a = phoneFor(ace.client, 'ace-share');
  await a.open(`/app#/job/${passedJob.id}`);
  await a.tap('#share-pass');
  shot(a, 'pass it on sheet');
  assert.match(a.text(a.sheet()), /Best Wreckers Spanish Town/);
  assert.match(a.text(a.sheet()), /km away/);
  assert.doesNotMatch(a.text(a.sheet()), /Ace Towing Kingston/, 'never yourself');
  await a.tap(a.find('Too far', '.chip'));
  await a.submit('#pf');
  await wait(50); await a.settle();
  assert.match(a.text(), /Offered to 1 nearby company/);

  const b = phoneFor(best.client, 'best-boss');
  await b.open('/app#/');
  shot(b, 'Best Wreckers home with the offer');
  assert.match(b.text(), /Jobs offered to you/);
  assert.match(b.text('.offer'), /Toyota Axio/);
  assert.match(b.text('.offer'), /Ace Towing Kingston passed it on/);
  assert.doesNotMatch(b.text('.offer'), /Paul Morgan|222 3344/, 'owner details only go to the company that takes it');
  await b.tap('.offer [data-yes]');
  await wait(50); await b.settle();
  assert.match(b.w.location.hash, /^#\/job\//);
  assert.match(b.text(), /From Ace Towing Kingston/);
  assert.match(b.text(), /Paul Morgan/, 'the taker gets the owner details');
  const bJobs = await jobsOf(best);
  assert.equal(bJobs.length, 1);
  assert.equal(bJobs[0].plate, '7788 HK');

  await a.open(`/app#/job/${passedJob.id}`);
  assert.match(a.text(), /Passed to Best Wreckers Spanish Town/);
  assert.doesNotMatch(a.text(), /Take payment/, 'not billed by the passer');
  // The tally.
  await a.go('#/settings/sharing');
  shot(a, 'job sharing settings with the tally');
  assert.match(a.text(), /Best Wreckers Spanish Town/);
  assert.match(a.text(), /they owe you one/);
  noErrors(a); noErrors(b);
});

test('Job sharing with no signal: passing on and taking a job are saved on the phone and sent when there is signal', async () => {
  const [r] = await sync(env, best.client, { kind: 'job.create', data: { id: newId('job'), type: 'impound', plate: '2020 GT', make: 'Honda', model: 'Fit', pickup_location: 'Portmore Mall' } });
  const b = phoneFor(best.client, 'best-offline');
  await b.open(`/app#/job/${r.job.id}`);
  await b.tap('#share-pass'); // with signal once, so the phone keeps the list of nearby companies
  await b.tap(b.sheet().querySelector('[data-close], .grab') || b.sheet());
  await b.go('#/');
  await b.open(`/app#/job/${r.job.id}`);
  await b.loseSignal();
  await b.tap('#share-pass');
  assert.match(b.text(b.sheet()), /No signal: this list is from the last time you were online/);
  await b.submit('#pf');
  await wait(30); await b.settle();
  assert.match(b.text(), /It goes out when this phone has signal/);
  assert.equal((await call(env, 'GET', '/api/share/offers', { client: ace.client })).data.offers.length, 0, 'not sent yet');
  await b.getSignal();
  await wait(100); await b.settle();
  const offers = (await call(env, 'GET', '/api/share/offers', { client: ace.client })).data.offers;
  assert.equal(offers.length, 1, 'sent once the phone has signal');

  // Ace takes it with no signal.
  const a = phoneFor(ace.client, 'ace-offline');
  await a.open('/app#/');
  assert.match(a.text('.offer'), /Honda Fit/);
  await a.loseSignal();
  await a.tap('.offer [data-yes]');
  await wait(30); await a.settle();
  assert.match(a.w.location.hash, /^#\/job\//);
  assert.match(a.text(), /2020 GT/);
  const before = (await jobsOf(ace)).filter((j) => j.plate === '2020 GT').length;
  assert.equal(before, 0, 'not at the office yet');
  await a.getSignal();
  await wait(100); await a.settle();
  assert.equal((await jobsOf(ace)).filter((j) => j.plate === '2020 GT').length, 1, 'sent once, with signal');
  noErrors(a); noErrors(b);
});

test('Job sharing settings: Busy stops offers; with no signal the change is kept and sent later', async () => {
  const b = phoneFor(best.client, 'best-settings');
  await b.open('/app#/settings/sharing');
  assert.ok(b.$('#s-on').checked);
  await b.loseSignal();
  await b.fill('#s-free', false);
  await wait(30); await b.settle();
  assert.match(b.text(), /changes are saved on this phone/);
  assert.equal(b.$('#s-free').checked, false, 'shows the change at once');
  await b.getSignal();
  await wait(100); await b.settle();
  const t = (await call(env, 'GET', '/api/share/tally', { client: best.client })).data;
  assert.equal(t.share_free, false);
  await call(env, 'PATCH', '/api/share/settings', { client: best.client, body: { share_free: true } });
  noErrors(b);
});

// ---------------------------------------------------------------- live tracking
test('Live tracking: a driver on a job shares where the truck is, also after no signal; the boss sees it on the map', async () => {
  const dan = await addPeople(env, ace.client, { name: 'Dan Driver', role: 'driver' });
  await sync(env, ace.client, { kind: 'job.create', data: { id: newId('job'), type: 'impound', plate: '5544 HT', make: 'Toyota', model: 'Fielder', pickup_location: 'Half Way Tree', driver_id: dan.id } });
  const d = phoneFor(dan.client, 'dan');
  await d.open('/app#/');
  await wait(50); await d.settle();
  shot(d, 'driver home on a job');
  assert.match(d.text(), /your boss can see your truck on the map/);
  assert.equal(d.watchers.size, 1, 'GPS watch on while on a job');
  // Lose signal and keep driving: points are kept.
  await d.loseSignal();
  d.moveTo(18.0100, -76.8000);
  await wait(20);
  d.moveTo(18.0200, -76.8100);
  await wait(20);
  const q = await new Promise((resolve) => {
    const req = d.idb.open('marlon-tow');
    req.onsuccess = () => { const tx = req.result.transaction('kv'); const g = tx.objectStore('kv').get('locq'); g.onsuccess = () => resolve(g.result); g.onerror = () => resolve(null); };
    req.onerror = () => resolve(null);
  });
  assert.ok(q, 'points kept on the phone');
  await d.getSignal();
  await wait(100); await d.settle();
  const rows = env.DB.raw.prepare('SELECT lat, lng FROM locations WHERE user_id = ? ORDER BY at').all(dan.id);
  assert.ok(rows.length >= 3, `points reached the office: ${rows.length}`);
  assert.ok(rows.some((r) => Math.abs(r.lat - 18.02) < 0.001), 'the no-signal point arrived late');

  // The boss's map, with a stand-in for the map library (the real one is Leaflet, loaded from the app itself).
  const boss = phoneFor(ace.client, 'ace-map');
  await boss.open('/app#/');
  const drawn = [];
  boss.w.L = {
    map: () => ({ fitBounds: () => drawn.push('fit'), setView: () => drawn.push('view') }),
    tileLayer: (url, o) => ({ addTo() { drawn.push(`tiles ${url} ${o.attribution.includes('OpenStreetMap') ? 'credited' : ''}`); return this; } }),
    layerGroup: () => ({ addTo() { return this; }, clearLayers() {} }),
    polyline: (pts) => ({ addTo() { drawn.push(`trail ${pts.length}`); return this; } }),
    divIcon: (o) => o,
    marker: (ll, o) => ({ addTo() { drawn.push(`truck ${o.title}`); return this; }, bindPopup() { return this; } }),
  };
  await boss.go('#/map');
  shot(boss, 'trucks on the map');
  assert.ok(drawn.includes('tiles https://tile.openstreetmap.org/{z}/{x}/{y}.png credited'), 'free OpenStreetMap tiles, credited');
  assert.ok(drawn.includes('truck Dan Driver'));
  assert.ok(drawn.some((x) => /^trail \d+/.test(x)), 'the road it took');
  assert.match(boss.text(), /Dan Driver/);
  assert.match(boss.text(), /Towing 5544 HT · Toyota Fielder from Half Way Tree/);

  // With no signal the boss sees where the trucks were last, and the list still works if the map can't load.
  const boss2 = phoneFor(ace.client, 'ace-map-2');
  await boss2.open('/app#/');
  await boss2.go('#/map');
  const s = boss2.doc.querySelector('script[src="/vendor/leaflet/leaflet.js"]');
  assert.ok(s, 'loads the map library from the app itself, not another site');
  s.dispatchEvent(new boss2.w.Event('error'));
  await boss2.settle();
  assert.match(boss2.text(), /The map could not load. The list below still shows each truck/);
  assert.match(boss2.text(), /Dan Driver/);
  await boss2.loseSignal();
  await boss2.go('#/');
  await boss2.go('#/map');
  assert.match(boss2.text(), /No signal: where the trucks were at/);
  noErrors(d); noErrors(boss);
});

test('Live tracking: location blocked on the driver\'s phone says how to fix it, and nothing breaks', async () => {
  const eve = await addPeople(env, ace.client, { name: 'Eve Driver', role: 'driver' });
  await sync(env, ace.client, { kind: 'job.create', data: { id: newId('job'), type: 'crash', plate: '1122 DD', pickup_location: 'Mandeville', driver_id: eve.id } });
  const e = phoneFor(eve.client, 'eve', { geoDenied: true });
  await e.open('/app#/');
  await wait(50); await e.settle();
  assert.match(e.text(), /Location is blocked, so your boss can't see your truck/);
  noErrors(e);
});

// ---------------------------------------------------------------- proof pack
test('Proof pack: one tap makes the PDF and offers it to send; with no signal the last copy is kept', async () => {
  const [r] = await sync(env, ace.client, { kind: 'job.create', data: { id: newId('job'), type: 'impound', plate: '6677 FW', make: 'Toyota', model: 'Mark X', pickup_location: 'New Kingston', officer_name: 'Cpl Brown' } });
  const boss = phoneFor(ace.client, 'ace-proof', { canShareFiles: true });
  await boss.open(`/app#/job/${r.job.id}`);
  assert.match(boss.text(), /Proof pack/);
  await boss.tap('#proof');
  await wait(50); await boss.settle();
  shot(boss, 'proof pack ready');
  assert.match(boss.text(boss.sheet()), /Proof pack ready/);
  assert.ok(boss.requests.some((x) => x.startsWith(`GET /api/jobs/${r.job.id}/proof.pdf 200`)));
  await boss.tap('#pp-share');
  assert.equal(boss.shared.length, 1);
  assert.match(boss.shared[0].files[0].name, /^proof-of-tow-.*\.pdf$/);
  await boss.tap(boss.sheet().querySelector('[data-close]'));
  await boss.loseSignal();
  await boss.tap('#proof');
  await wait(30); await boss.settle();
  assert.match(boss.text(boss.sheet()), /No signal: this is the copy made/);
  noErrors(boss);
});

test('Proof pack with no signal and no copy yet: made by itself when the signal comes back', async () => {
  const [r] = await sync(env, ace.client, { kind: 'job.create', data: { id: newId('job'), type: 'crash', plate: '3030 HK', pickup_location: 'Three Miles' } });
  const boss = phoneFor(ace.client, 'ace-proof-2');
  await boss.open(`/app#/job/${r.job.id}`);
  await boss.loseSignal();
  await boss.tap('#proof');
  assert.match(boss.toast(), /made as soon as you have signal/);
  await boss.getSignal();
  await wait(150); await boss.settle();
  assert.ok(boss.requests.some((x) => x.startsWith(`GET /api/jobs/${r.job.id}/proof.pdf 200`)), 'made when the signal came back');
  noErrors(boss);
});

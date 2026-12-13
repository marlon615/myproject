// Click through every screen, the way a boss, a driver (with and without signal), a pound and Marlon would.
// Real page scripts run in a pretend phone browser (jsdom) against the real server code and an in-memory database.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Phone } from './ui/phone.js';
import { makeEnv, root } from './helpers.js';

process.env.TZ = 'America/New_York';
const env = makeEnv({ __now: undefined, PAYPAL_LINK: 'https://www.paypal.com/ncp/payment/TESTLINK', SUPPORT_WHATSAPP: '18765550100' });
const phones = [];
const phone = (name) => { const p = new Phone(env, name); phones.push(p); return p; };
const log = [];
const shot = (p, label) => log.push(`--- ${p.name}: ${label} (${p.w.location.pathname}${p.w.location.hash})\n${p.text()}\n`);
const noErrors = (p) => assert.deepEqual(p.errors, [], `${p.name} had page errors: ${JSON.stringify(p.errors).slice(0, 600)}`);
const S = {}; // what later steps need: links, ids

after(() => {
  for (const p of phones) p.close();
  writeFileSync(join(root, 'test', 'ui', 'screens.log'), log.join('\n'));
});

const boss = phone('boss');
const driver = phone('driver');
const pound = phone('pound');
const owner = phone('owner');
const stranger = phone('stranger');

test('Front page: country picker (US first, local currency) and sign-up', async () => {
  await boss.open('/');
  assert.equal(boss.status, 200);
  shot(boss, 'front page');
  assert.match(boss.text('#hero'), /tow/i);
  await boss.tap('#cta');
  assert.ok(!boss.$('#auth').classList.contains('hidden'));
  assert.equal(boss.$('#country').value, 'US');
  assert.equal(boss.$('#country-q').value, 'United States');
  assert.equal(boss.$('#currency').value, 'USD');
  assert.equal(boss.$('#unit').value, 'mi');
  assert.equal(boss.$$('#country option').length, 0, 'no long country dropdown');
  // Type-to-search: typing "J" shows Jamaica straight away.
  await boss.fill('#country-q', 'J');
  const jNames = boss.$$('#country-list li').map((li) => li.textContent);
  assert.ok(jNames.includes('Jamaica'), `typing J shows Jamaica: ${jNames.join(', ')}`);
  const firstOther = jNames.findIndex((n) => !/^J/.test(n));
  assert.ok(firstOther === -1 || jNames.slice(firstOther).every((n) => !/^J/.test(n)), `names starting with J come first: ${jNames.join(', ')}`);
  assert.ok(jNames.indexOf('Jamaica') < 4);
  assert.ok(!boss.$('#country-list').classList.contains('hidden'));
  await boss.tap('#country-list li[data-code="JM"]');
  assert.equal(boss.$('#country').value, 'JM');
  assert.equal(boss.$('#country-q').value, 'Jamaica');
  assert.equal(boss.$('#currency').value, 'JMD');
  assert.equal(boss.$('#unit').value, 'km');
  assert.ok(boss.$('#country-list').classList.contains('hidden'), 'the list closes after picking');
  // Part of a name anywhere, and common short names, work too.
  await boss.fill('#country-q', 'kingdom');
  assert.ok(boss.$$('#country-list li').some((li) => li.textContent === 'United Kingdom'));
  await boss.fill('#country-q', 'uk');
  await boss.tap('#country-list li[data-code="GB"]');
  assert.equal(boss.$('#currency').value, 'GBP');
  await boss.fill('#country-q', 'zzzz');
  assert.match(boss.text('#country-list'), /No country matches/);
  await boss.fill('#country-q', 'united st');
  await boss.tap('#country-list li[data-code="US"]');
  assert.equal(boss.$('#country').value, 'US');
  assert.equal(boss.$('#currency').value, 'USD');
  // Missing fields are caught on the phone.
  await boss.submit('#signup');
  assert.match(boss.text('#s-err'), /company name/);
  const f = boss.$('#signup');
  await boss.fill(f.elements.company_name, 'Kingston Wreckers');
  await boss.fill(f.elements.name, 'Marla Boss');
  await boss.fill(f.elements.phone, '(212) 555-0199');
  await boss.fill(f.elements.email, 'marla@example.com');
  await boss.fill(f.elements.password, 'short');
  await boss.submit(f);
  assert.match(boss.text('#s-err'), /8 or more/);
  await boss.fill(f.elements.password, 'tow-trucks-2026');
  await boss.submit(f);
  assert.equal(boss.text('#s-err'), '');
  assert.deepEqual(boss.navs, ['/app#/settings/prices']);
  noErrors(boss);
});

test('Front page: signing up with an email that already has an account offers Log in instead', async () => {
  await stranger.open('/#signup');
  const f = stranger.$('#signup');
  await stranger.fill(f.elements.company_name, 'Copy Cat Towing');
  await stranger.fill(f.elements.name, 'Cat');
  await stranger.fill(f.elements.email, 'marla@example.com');
  await stranger.fill(f.elements.password, 'another-pass-99');
  await stranger.submit(f);
  assert.equal(stranger.text('#s-err'), 'This email already has an account. Log in instead');
  assert.ok(!stranger.$('#s-taken').classList.contains('hidden'));
  await stranger.tap('#s-login');
  assert.ok(stranger.$('#signup').classList.contains('hidden'));
  assert.ok(!stranger.$('#login').classList.contains('hidden'));
  assert.equal(stranger.$('#login').elements.email.value, 'marla@example.com');
  assert.deepEqual(stranger.navs, []);
  noErrors(stranger);
});

test('Boss: first screen is prices; set them and save', async () => {
  await boss.open('/app#/settings/prices');
  shot(boss, 'prices (first time)');
  assert.match(boss.text(), /typical US starting prices/);
  const f = boss.$('#f');
  await boss.fill(f.elements.impound, '160');
  await boss.fill(f.elements.crash, '210.50');
  await boss.fill(f.elements.per_unit, '4');
  await boss.fill(f.elements.included, '5');
  await boss.fill(f.elements.storage_day, '40');
  await boss.fill(f.elements.free_days, '0');
  await boss.tap('#add');
  const labels = boss.$$('[data-l]');
  await boss.fill(labels[labels.length - 1], 'Dolly');
  await boss.fill(boss.$$('[data-a]').at(-1), '45');
  await boss.submit(f);
  assert.equal(boss.w.location.hash, '#/');
  shot(boss, 'dashboard (empty)');
  assert.match(boss.text(), /Kingston Wreckers/);
  noErrors(boss);
});

test('Boss: company settings (hours, tax), yard and pound list, pound link, add a driver and a truck', async () => {
  await boss.go('#/more');
  shot(boss, 'more menu');
  await boss.go('#/settings/company');
  shot(boss, 'company settings');
  const f = boss.$('#f');
  assert.equal(f.elements.currency.value, 'USD');
  // Open all day, weekends normal, so the after-hours charge doesn't depend on when this test runs.
  await boss.fill(f.elements.open, '00:00');
  await boss.fill(f.elements.close, '00:00');
  await boss.fill(f.elements.weekends, false);
  await boss.fill(f.elements.address, '12 Harbour St');
  await boss.submit(f);
  assert.equal(boss.w.location.hash, '#/more');

  await boss.go('#/settings/places');
  shot(boss, 'yards and pounds');
  assert.match(boss.text(), /Our yard/);
  await boss.tap('#add');
  let s = boss.sheet();
  await boss.fill('kind', 'pound', s);
  await boss.fill('name', 'City Pound', s);
  await boss.fill('address', '1 Lot Road', s);
  await boss.fill('fee', '20', s);
  await boss.submit(s.querySelector('#pf'));
  assert.match(boss.text(), /City Pound/);
  await boss.tap(boss.find('City Pound', '.row'));
  await boss.tap('#link');
  s = boss.sheet();
  shot(boss, 'pound link sheet');
  S.poundLink = /https:\/\/tow\.test\/pound\/[a-f0-9]+/.exec(s.textContent + s.innerHTML)?.[0];
  assert.ok(S.poundLink, 'pound link shown');
  await boss.tap(s.querySelector('#cp'));
  assert.equal(boss.clipboard, S.poundLink);
  await boss.tap(s.querySelector('[data-close]') || boss.$('.veil'));
  boss.$('.veil')?.remove();

  await boss.go('#/settings/team');
  shot(boss, 'team');
  await boss.tap('#add');
  s = boss.sheet();
  await boss.fill('name', 'Dan Driver', s);
  await boss.fill('phone', '876 555 1234', s);
  await boss.submit(s.querySelector('#af'));
  s = boss.sheet();
  S.joinLink = /https:\/\/tow\.test\/join\/[a-f0-9]+/.exec(s.innerHTML)?.[0];
  assert.ok(S.joinLink, 'driver sign-in link shown');
  boss.$$('.veil').forEach((v) => v.remove());
  assert.match(boss.text(), /Dan Driver/);

  await boss.go('#/settings/trucks');
  await boss.tap('#add');
  s = boss.sheet();
  await boss.fill('name', 'Flatbed 2', s);
  await boss.fill('plate', 'TRK 22', s);
  await boss.submit(s.querySelector('#tf'));
  shot(boss, 'trucks');
  assert.match(boss.text(), /Flatbed 2/);

  await boss.go('#/settings/plan');
  shot(boss, 'plan and payment');
  assert.match(boss.text(), /trial/i);
  assert.ok(boss.$$('a').some((a) => a.href.startsWith('https://www.paypal.com/')), 'PayPal button shown');
  noErrors(boss);
});

test('Boss: new police impound job, only the needed boxes plus police details', async () => {
  await boss.go('#/new');
  shot(boss, 'pick job type');
  await boss.tap('a.type.impound');
  shot(boss, 'impound form');
  const f = boss.$('#f');
  // Nothing filled: the phone says what's needed.
  await boss.submit(f);
  assert.match(boss.text('#err'), /plate/);
  await boss.fill(f.elements.pickup_location, 'Half Way Tree Rd');
  await boss.fill(f.elements.plate, 'pk 4421');
  await boss.fill(f.elements.make, 'Toyota');
  await boss.fill(f.elements.colour, 'Silver');
  await boss.fill(f.elements.officer_name, 'Sgt Brown');
  await boss.fill(f.elements.badge_no, '3321');
  await boss.fill(f.elements.police_station, 'Central Police');
  await boss.tap(boss.find('No insurance', '[data-reason]'));
  assert.equal(f.elements.reason.value, 'No insurance');
  await boss.fill(f.elements.pound_name, 'City Pound');
  await boss.fill(f.elements.driver_id, boss.$$('[name=driver_id] option').find((o) => o.textContent === 'Dan Driver').value);
  await boss.submit(f);
  shot(boss, 'impound job page');
  S.impoundId = /#\/job\/(.+)$/.exec(boss.w.location.hash)[1];
  assert.match(boss.text('.top .title'), /J-00001 · Police impound/);
  assert.match(boss.text(), /PK 4421/);
  assert.match(boss.text('.bill'), /Police impound \$160\.00/);
  assert.match(boss.text(), /Sgt Brown, badge 3321/);
  assert.match(boss.text(), /On the road/);
  noErrors(boss);
});

test('Boss: drop-off at our yard with distance, then Release and pay with a receipt, QR, PDF and WhatsApp', async () => {
  await boss.tap('#drop');
  let s = boss.sheet();
  shot(boss, 'drop-off sheet');
  await boss.tap(boss.find('Our yard', '.sheet label'));
  boss.find('Our yard', '.sheet label').querySelector('input').checked = true;
  await boss.fill('distance', '12.5', s);
  await boss.submit(s.querySelector('#df'));
  shot(boss, 'job held in yard');
  assert.match(boss.text(), /In our yard/);
  // 160 + 7.5 mi x $4 + 1 day storage $40
  assert.match(boss.text('.bill'), /Distance 12\.5 mi \(first 5 mi included\) \$30\.00/);
  assert.match(boss.text('.bill'), /Storage 1 day \$40\.00/);
  assert.match(boss.text('.bill'), /Total \$230\.00/);

  await boss.tap('#release');
  s = boss.sheet();
  shot(boss, 'release and pay sheet');
  assert.match(s.textContent, /Final bill/);
  assert.equal(s.querySelector('[name=amount]').value, '230.00');
  // Part payment is refused without approval.
  await boss.fill('amount', '100', s);
  await boss.submit(s.querySelector('#rf'));
  assert.match(s.querySelector('#rerr').textContent, /full \$230\.00 is needed/);
  await boss.fill('amount', '230', s);
  await boss.tap(s.querySelector('[data-m="card"]'));
  await boss.fill('payer_name', 'Paul Owner', s);
  await boss.fill('payer_phone', '(212) 555-0142', s);
  await boss.fill('released_to', 'Paul Owner', s);
  await boss.submit(s.querySelector('#rf'));
  s = boss.sheet();
  shot(boss, 'receipt sheet');
  assert.match(s.textContent, /Receipt R-00001/);
  assert.match(s.textContent, /\$230\.00/);
  assert.ok(s.querySelector('.qrbox svg'), 'QR code drawn');
  const wa = s.querySelector('#wa').getAttribute('href');
  assert.match(wa, /^https:\/\/wa\.me\/12125550142\?text=/);
  assert.match(decodeURIComponent(wa), /Receipt R-00001 from Kingston Wreckers: \$230\.00/);
  const pdfHref = s.querySelector('a[href$="/pdf"]').getAttribute('href');
  S.receipt1 = pdfHref.replace(/\/pdf$/, '');
  const pdf = await stranger.request(new URL(pdfHref).pathname);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  boss.$$('.veil').forEach((v) => v.remove());
  await boss.settle();
  assert.match(boss.text(), /Released/);
  assert.match(boss.text('.bill'), /Still owed \$0\.00/);
  noErrors(boss);
});

test('Boss: crash recovery with no plate, extras ticked, discount, part payment', async () => {
  await boss.go('#/new/crash');
  shot(boss, 'crash form');
  const f = boss.$('#f');
  await boss.fill(f.elements.vehicle_desc, 'Grey pickup, front smashed');
  await boss.fill(f.elements.pickup_location, 'Hope Rd and Old Hope Rd');
  await boss.fill(f.elements.owner_name, 'Ann Crash');
  await boss.fill(f.elements.owner_phone, '212 555 0177');
  await boss.fill(f.elements.insurance_company, 'Guardian');
  await boss.fill(f.elements.claim_no, 'CL-9');
  await boss.fill(f.elements.taken_to, 'Smith Body Shop');
  boss.$('details.more').open = true;
  await boss.fill(f.elements.x_winching, true);
  await boss.fill(f.elements.signed_by, 'Ann Crash');
  const c = boss.$('canvas.sig');
  c.dispatchEvent(new boss.w.Event('pointerdown'));
  c.dispatchEvent(new boss.w.Event('pointermove'));
  c.dispatchEvent(new boss.w.Event('pointerup'));
  await boss.submit(f);
  shot(boss, 'crash job page');
  S.crashId = /#\/job\/(.+)$/.exec(boss.w.location.hash)[1];
  assert.match(boss.text('.top .title'), /J-00002 · Crash recovery/);
  assert.match(boss.text(), /Grey pickup, front smashed/);
  assert.match(boss.text('.bill'), /Crash recovery \$210\.50/);
  assert.match(boss.text('.bill'), /Winching \$75\.00/);
  assert.match(boss.text(), /Guardian, claim CL-9/);
  assert.ok(boss.$('img.sig-img'), 'signature saved');

  await boss.tap('#drop');
  let s = boss.sheet();
  boss.find('Somewhere else', '.sheet label').querySelector('input').checked = true;
  s.querySelector('[name=place][value=""]').dispatchEvent(new boss.w.Event('change'));
  assert.equal(s.querySelector('[name=dropoff_location]').value, 'Smith Body Shop');
  await boss.fill('is_pound', false, s);
  await boss.submit(s.querySelector('#df'));
  assert.match(boss.text(), /Dropped off/);

  await boss.tap('#adjust');
  s = boss.sheet();
  await boss.fill('amount', '-10.50', s);
  await boss.fill('note', 'Regular customer', s);
  await boss.submit(s.querySelector('#jf'));
  await boss.settle();
  assert.match(boss.text('.bill'), /Regular customer -\$10\.50/);
  assert.match(boss.text('.bill'), /Total \$275\.00/);

  await boss.tap('#pay');
  s = boss.sheet();
  await boss.fill('amount', '100', s);
  await boss.submit(s.querySelector('#pf'));
  s = boss.sheet();
  assert.match(s.textContent, /Receipt R-00002/);
  S.receipt2 = s.querySelector('a[href$="/pdf"]').getAttribute('href').replace(/\/pdf$/, '');
  boss.$$('.veil').forEach((v) => v.remove());
  assert.match(boss.text('.bill'), /Still owed \$175\.00/);
  noErrors(boss);
});

test('Driver: opens the sign-in link and sees their own jobs', async () => {
  await driver.open(new URL(S.joinLink).pathname);
  shot(driver, 'driver home');
  assert.equal(driver.w.location.pathname, '/app');
  assert.match(driver.text(), /Hi Dan/);
  assert.match(driver.text('#nav'), /My jobs/);
  assert.doesNotMatch(driver.text('#nav'), /Home/);
  // The boss's impound was given to Dan; it's done today.
  assert.match(driver.text(), /PK 4421/);
  // Drivers can't open the boss's money page.
  await driver.go('#/money');
  assert.match(driver.text(), /Only the boss/);
  await driver.go('#/');
  noErrors(driver);
});

test('Driver with no signal: new impound job, drop-off at the pound, take payment, all saved on the phone', async () => {
  await driver.loseSignal();
  await driver.go('#/new/impound');
  const f = driver.$('#f');
  await driver.tap('#gps');
  assert.match(f.elements.pickup_location.value, /^GPS 17\.99710, -76\.79360$/);
  await driver.fill(f.elements.plate, 'off 777');
  await driver.fill(f.elements.colour, 'Blue');
  await driver.fill(f.elements.officer_name, 'Cpl Reid');
  await driver.tap(driver.find('Expired licence or registration', '[data-reason]'));
  await driver.submit(f);
  shot(driver, 'offline job page');
  S.offJobId = /#\/job\/(.+)$/.exec(driver.w.location.hash)[1];
  assert.match(driver.text(), /Saved on this phone/);
  assert.match(driver.text(), /OFF 777/);
  assert.match(driver.text('#sync'), /Offline · 1 to send/);
  assert.match(driver.text('.bill'), /Police impound \$160\.00/, 'bill worked out on the phone');

  await driver.tap('#drop');
  let s = driver.sheet();
  const pr = driver.find('City Pound', '.sheet label').querySelector('input');
  assert.ok(pr.checked, 'impound goes to the pound by default');
  await driver.fill('distance', '3', s);
  await driver.submit(s.querySelector('#df'));
  assert.match(driver.text(), /At pound/);
  assert.match(driver.text('#sync'), /Offline · 2 to send/);

  await driver.tap('#pay');
  s = driver.sheet();
  assert.equal(s.querySelector('[name=amount]').value, '160.00');
  await driver.fill('payer_name', 'Rita Owner', s);
  await driver.submit(s.querySelector('#pf'));
  shot(driver, 'offline payment taken');
  assert.match(driver.text(), /\$160\.00 Cash taken\. The receipt is made when this phone is online/);
  assert.match(driver.text('#sync'), /Offline · 3 to send/);

  await driver.go('#/');
  shot(driver, 'driver home offline');
  assert.match(driver.text(), /No signal/);
  assert.match(driver.text(), /OFF 777/);
  await driver.go('#/jobs');
  assert.match(driver.text(), /showing jobs saved on this phone/);
  await driver.fill('#q', 'off');
  await new Promise((r) => setTimeout(r, 350));
  await driver.settle();
  assert.match(driver.text('#res'), /OFF 777/);
  // Nothing reached the office yet.
  const r = await boss.request('/api/jobs?view=all');
  assert.ok(!(await r.json()).jobs.some((j) => j.plate === 'OFF 777'));
  noErrors(driver);
});

test('Driver gets signal back: everything is sent once, with a job number and a receipt', async () => {
  await driver.getSignal();
  await driver.go(`#/job/${S.offJobId}`);
  shot(driver, 'job after sync');
  assert.match(driver.text('#sync'), /Saved ✓/);
  assert.match(driver.text('.top .title'), /J-00003 · Police impound/);
  assert.doesNotMatch(driver.text(), /Saved on this phone/);
  assert.match(driver.text(), /R-00003 · \$160\.00/);
  assert.match(driver.text(), /At pound/);
  // Sending again (like a retry after a dropped signal) changes nothing.
  const r = await boss.request('/api/jobs?view=all');
  const jobs = (await r.json()).jobs.filter((j) => j.plate === 'OFF 777');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].bill.balance, 0);
  await driver.tap(driver.find('R-00003', '[data-pay]'));
  const s = driver.sheet();
  S.receipt3 = s.querySelector('a[href$="/pdf"]').getAttribute('href').replace(/\/pdf$/, '');
  assert.ok(!s.querySelector('#void'), 'drivers cannot void receipts');
  driver.$$('.veil').forEach((v) => v.remove());
  noErrors(driver);
});

test('Pound: opens its link, sees vehicles held there, finds by receipt, records its fee and releases', async () => {
  await pound.open(new URL(S.poundLink).pathname);
  shot(pound, 'pound home');
  assert.equal(pound.w.location.pathname, '/pound');
  assert.match(pound.text(), /City Pound/);
  assert.match(pound.text(), /OFF 777/);
  const f = pound.$('#sf');
  await pound.fill(f.elements.q, 'R-00003');
  await pound.submit(f);
  shot(pound, 'pound job page');
  assert.match(pound.text(), /J-00003/);
  assert.match(pound.text(), /PAID/);
  assert.match(pound.text(), /R-00003 · \$160\.00/);
  await pound.tap('#fee');
  let s = pound.sheet();
  assert.match(s.textContent, /usual daily fee/);
  await pound.fill('ref', 'CP-1001', s);
  await pound.submit(s.querySelector('#ff'));
  assert.match(pound.text(), /receipt CP-1001/);
  await pound.tap('#rel');
  s = pound.sheet();
  await pound.fill('to', 'Rita Owner', s);
  await pound.submit(s.querySelector('#rf'));
  shot(pound, 'pound released');
  assert.match(pound.text(), /RELEASED/);
  noErrors(pound);
});

test('Pound: an unpaid vehicle can\'t be released there', async () => {
  // The boss sends another impound to City Pound and takes no payment.
  await boss.go('#/new/impound');
  const f = boss.$('#f');
  await boss.fill(f.elements.plate, 'NOPAY 1');
  await boss.fill(f.elements.pickup_location, 'Constant Spring Rd');
  await boss.submit(f);
  await boss.tap('#drop');
  await boss.submit(boss.sheet().querySelector('#df'));
  await pound.go('');
  await pound.tap('#refresh');
  await pound.tap(pound.find('NOPAY 1', '.row'));
  shot(pound, 'pound unpaid');
  assert.match(pound.text(), /NOT PAID/);
  assert.ok(pound.$('#rel').disabled, 'release button is off');
  assert.match(pound.text(), /Release opens once the tow is paid in full/);
  noErrors(pound);
});

test('Receipt check page (what the QR opens) for anyone', async () => {
  await stranger.open(new URL(S.receipt3).pathname);
  shot(stranger, 'verify released receipt');
  assert.match(stranger.text(), /RELEASED/);
  assert.match(stranger.text(), /R-00003/);
  await stranger.open(new URL(S.receipt2).pathname);
  shot(stranger, 'verify part-paid receipt');
  assert.match(stranger.text(), /NOT PAID IN FULL/);
  assert.match(stranger.text(), /\$175\.00 still owed/);
  await stranger.open('/v/' + '0'.repeat(24));
  assert.match(stranger.text(), /RECEIPT NOT FOUND/);
  noErrors(stranger);
});

test('Boss: dashboard, jobs search, yard list and money page', async () => {
  await boss.go('#/');
  shot(boss, 'dashboard');
  const t = boss.text();
  assert.match(t, /Kingston Wreckers/);
  assert.match(t, /\$490\.00/, 'collected today: 230 + 100 + 160');
  assert.match(t, /Dan Driver/);
  await boss.go('#/jobs');
  await boss.tap(boss.find('All', '[data-v]'));
  shot(boss, 'jobs list');
  assert.equal(boss.$$('#res .row').length, 4);
  await boss.fill('#q', 'R-00002');
  await new Promise((r) => setTimeout(r, 350));
  await boss.settle();
  assert.equal(boss.$$('#res .row').length, 1);
  assert.match(boss.text('#res'), /Grey pickup/);
  await boss.go('#/yard');
  shot(boss, 'yard list');
  assert.match(boss.text(), /City Pound/);
  assert.match(boss.text(), /NOPAY 1/);
  await boss.go('#/money');
  shot(boss, 'money page');
  assert.match(boss.text(), /\$490\.00/);
  assert.match(boss.text(), /R-00001/);
  noErrors(boss);
});

test('Boss: void a receipt and the pound check shows it as void', async () => {
  await boss.go(`#/job/${S.crashId}`);
  await boss.tap(boss.find('R-00002', '[data-pay]'));
  await boss.tap(boss.sheet().querySelector('#void'));
  const s = boss.sheet();
  await boss.fill('reason', 'Card declined', s);
  await boss.submit(s.querySelector('#vf'));
  assert.match(boss.text('.bill'), /Still owed \$275\.00/);
  await stranger.open(new URL(S.receipt2).pathname);
  assert.match(stranger.text(), /VOID RECEIPT/);
  noErrors(boss);
});

test('Owner dashboard: key login, every company with plan and payments, mark paid', async () => {
  await owner.open('/owner');
  shot(owner, 'owner login');
  let f = owner.$('#lf');
  await owner.fill('key', 'not-the-key', f);
  await owner.submit(f);
  assert.match(owner.text(), /Wrong key/);
  f = owner.$('#lf');
  await owner.fill('key', env.OWNER_KEY, f);
  await owner.submit(f);
  shot(owner, 'owner dashboard');
  assert.match(owner.text(), /Kingston Wreckers/);
  assert.match(owner.text(), /United States/);
  await owner.tap(owner.find('Kingston Wreckers', 'tr'));
  const s = owner.sheet();
  shot(owner, 'owner company sheet');
  await owner.fill('months', '2', s.querySelector('#mp'));
  await owner.submit(s.querySelector('#mp'));
  await owner.settle();
  shot(owner, 'owner after marking paid');
  const o = await (await owner.request('/api/owner/overview')).json();
  assert.equal(o.totals.paying, 1);
  noErrors(owner);
});

test('Owner switches a company off: the boss app shows it paused; back on, it works again', async () => {
  const id = (await (await owner.request('/api/owner/overview')).json()).companies[0].id;
  await owner.request(`/api/owner/companies/${id}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'off' }) });
  await boss.open('/app#/');
  shot(boss, 'app paused');
  assert.match(boss.text(), /App paused/);
  assert.match(boss.text(), /switched off/);
  await owner.request(`/api/owner/companies/${id}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'active' }) });
  await boss.open('/app#/');
  assert.doesNotMatch(boss.text(), /App paused/);
  noErrors(boss);
});

test('Log out: the boss leaves the app and the phone forgets the jobs', async () => {
  await boss.go('#/settings/account');
  shot(boss, 'my login');
  await boss.tap('#out');
  const s = boss.sheet();
  if (s?.querySelector('#cs-yes')) await boss.tap(s.querySelector('#cs-yes'));
  await boss.settle();
  assert.ok(boss.navs.at(-1) === '/' || boss.navs.at(-1)?.startsWith('/?'), `went to ${boss.navs.at(-1)}`);
  assert.equal((await boss.request('/api/me')).status, 401);
  noErrors(boss);
});

// Drives the real app in headless Chrome with a fake camera: set up a product with a photo, then count a row.
import { chromium } from '/home/user/pw/node_modules/playwright-core/index.mjs';
const BASE = 'http://localhost:8787';
const CHROME = '/home/user/pw/chrome-headless-shell-linux64/chrome-headless-shell';
const out = (n) => `/tmp/shots/${n}.png`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function api(method, path, body, cookie) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', origin: BASE, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  return { status: r.status, data: await r.json().catch(() => null), cookie: sc ? sc.split(';')[0] : null };
}
const mode = process.argv[2];
const state = mode === 'seed' ? null : JSON.parse((await import('node:fs')).readFileSync('/tmp/seed.json', 'utf8'));

if (mode === 'seed') {
  const s = await api('POST', '/api/auth/signup', { store: 'Corner Mart', name: 'Pat', email: `pat${Date.now()}@example.com`, password: 'correct-horse-9' });
  const boss = s.cookie;
  const me = (await api('GET', '/api/me', null, boss)).data;
  const o = await api('POST', '/api/owner/login', { key: 'owner-key-for-tests-0123456789' });
  await api('PATCH', `/api/owner/stores/${me.store.id}`, { months: 1, status: 'active' }, o.cookie);
  await api('POST', '/api/products/import', { rows: [{ name: 'Ginger Beer', barcode: '0222222222222', unit_cost: 100, sell_price: 180, on_hand: 15 }, { name: 'Rice 1kg', unit_cost: 300, on_hand: 8 }] }, boss);
  const t = await api('POST', '/api/team', { name: 'Andre', can_setup: true }, boss);
  (await import('node:fs')).writeFileSync('/tmp/seed.json', JSON.stringify({ boss, link: t.data.link.replace('https://tally.test', BASE), storeId: me.store.id }));
  log('seeded', t.data.link);
  process.exit(0);
}

if (mode === 'count') log('start count', (await api('POST', '/api/counts', {}, state.boss)).status);
const video = mode === 'setup' ? '/tmp/closeup.y4m' : '/tmp/row.y4m';
const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`, '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-webgl'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] });
const page = await ctx.newPage();
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) log('console', m.type(), m.text().slice(0, 200)); });
page.on('pageerror', (e) => log('PAGEERROR', e.message));

await page.goto(state.link);
await page.waitForSelector('#go, #setup', { timeout: 20000 });
await page.screenshot({ path: out(`${mode}-1-home`) });

if (mode === 'setup') {
  await page.click('#setup');
  await page.waitForTimeout(4000);
  await page.screenshot({ path: out('setup-2-scan') });
  log('panel', await page.evaluate(() => document.querySelector('#panel')?.innerHTML.slice(0, 300)), await page.evaluate(() => document.body.innerText.slice(0, 300)));
  await page.waitForSelector('#type', { timeout: 10000 });
  await page.screenshot({ path: out('setup-2-scan') });
  await page.click('#type');
  await page.fill('#code', '0123456789012');
  await page.click('#ok');
  await page.waitForSelector('#name');
  await page.fill('#name', 'Betty Tin Milk');
  await page.fill('#qty', '20');
  await page.screenshot({ path: out('setup-3-details') });
  await page.click('#save');
  const t0 = Date.now();
  await page.waitForSelector('#snap:not([disabled])', { timeout: 120000 });
  log('engine ready for photo after', Date.now() - t0, 'ms (first load, model download included)');
  await page.screenshot({ path: out('setup-4-photo') });
  const t1 = Date.now();
  await page.click('#snap');
  for (let i = 0; i < 60; i++) { await page.waitForTimeout(1000); const b = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 300)); if (i % 5 === 0) log('after snap', b); if (/Saved|Next product/.test(b)) break; }
  log('learned the look in', Date.now() - t1, 'ms');
  await page.screenshot({ path: out('setup-5-saved') });
  const info = await page.evaluate(() => window.__tallyEngineInfo?.() || null);
  log('engine', JSON.stringify(info));
}

if (mode === 'count') {
  const t0 = Date.now();
  await page.click('#go');
  let shown = null, firstName = null;
  for (let i = 0; i < 600; i++) {
    const s = await page.evaluate(() => ({ name: document.querySelector('.pname')?.textContent || '', live: document.querySelector('.live')?.textContent || '', hint: document.querySelector('#hint')?.textContent || '' }));
    if (!firstName && /Betty|Ginger/i.test(s.name)) { firstName = Date.now() - t0; shown = s; log('name shown after', firstName, 'ms:', JSON.stringify(s)); break; }
    if (i % 20 === 0) log('waiting', JSON.stringify(s));
    await page.waitForTimeout(100);
  }
  await page.screenshot({ path: out('count-2-front') });
  // Identify speed once the camera is warm: say "Not this one" and time the second recognition.
  const times = await page.evaluate(() => window.__tallyTimes || []);
  log('engine look times (ms)', JSON.stringify(times.slice(-10)));
  await page.click('#tight');
  await page.waitForSelector('.pad');
  await page.click('[data-n="3"]'); await page.click('[data-n="ok"]');
  await page.waitForSelector('#add');
  await page.screenshot({ path: out('count-3-total') });
  const total = await page.textContent('#tot');
  log('total shown', total);
  await page.click('#add');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out('count-4-after-add') });
  await page.click('#back');
  await page.waitForSelector('#finish');
  await page.click('#finish');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: out('count-5-finished') });
  const rep = await api('GET', '/api/counts', null, state.boss);
  log('boss sees', JSON.stringify(rep.data.counts.map((c) => [c.name, c.status, c.lines])));
}
await browser.close();

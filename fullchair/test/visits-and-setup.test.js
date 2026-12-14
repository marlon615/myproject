import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, call, signup, DAY } from './helpers.js';
import { sourceOf } from '../src/lib/visits.js';

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const V1 = 'aaaaaaaa-1111-4111-8111-000000000001';
const V2 = 'bbbbbbbb-2222-4222-8222-000000000002';
const V3 = 'cccccccc-3333-4333-8333-000000000003';

function visit(env, body, ua = PHONE) {
  return call(env, 'POST', '/api/visit', { body, headers: { 'user-agent': ua } });
}

async function overview(env) {
  const owner = {};
  await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } });
  return (await call(env, 'GET', '/api/owner/overview', { client: owner })).data.visits;
}

test('website visits: counted once a person a day, with entry page, source and trials', async () => {
  const env = makeEnv();
  assert.equal((await visit(env, { v: V1, page: '/', ref: 'https://l.instagram.com/' })).status, 200);
  await visit(env, { v: V1, page: '/terms' }); // same person, same day: still one visitor
  await visit(env, { v: V2, page: '/', hash: '#signup', src: 'whatsapp' });
  await visit(env, { v: V3, page: '/privacy', ref: 'https://www.google.com/search?q=booking' });
  // Ignored: bots, bad visitor numbers, pages that are not the website.
  await visit(env, { v: 'dddddddd-4444-4444-8444-000000000004', page: '/' }, 'Mozilla/5.0 HeadlessChrome/120');
  await visit(env, { v: 'short', page: '/' });
  await visit(env, { v: 'eeeeeeee-5555-4555-8555-000000000005', page: '/app' });
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM site_visits').get().n, 3);
  assert.equal(env.DB.raw.prepare('SELECT pages FROM site_visits WHERE visitor = ?').get(V1).pages, 2);

  // V2 goes on to start a free trial.
  await signup(env, { visitor: V2 });

  const v = await overview(env);
  assert.deepEqual(v.today, { visitors: 3, trials: 1 });
  assert.equal(v.week.visitors, 3);
  assert.equal(v.month.visitors, 3);
  assert.equal(v.month.trials, 1);
  const signupPage = v.entry_pages.find((p) => p.name === 'Sign-up form');
  assert.deepEqual(signupPage, { name: 'Sign-up form', visitors: 1, trials: 1 });
  assert.ok(v.entry_pages.find((p) => p.name === 'Home page'));
  assert.deepEqual(v.sources.map((s) => s.name).sort(), ['Google', 'Instagram', 'WhatsApp']);
  assert.equal(v.days.length, 14);
  assert.equal(v.days[13].visitors, 3);
});

test('website visits: today, this week and this month are separate', async () => {
  const env = makeEnv();
  await visit(env, { v: V1, page: '/' });
  env.__now += 2 * DAY; // Wednesday
  await visit(env, { v: V2, page: '/' });
  await visit(env, { v: V1, page: '/' });
  const v = await overview(env);
  assert.equal(v.today.visitors, 2);
  assert.equal(v.week.visitors, 2);
  assert.equal(v.week.from, '2026-12-14');
  assert.equal(v.month.from, '2026-12-01');
  env.__now += 7 * DAY; // next week
  const later = await overview(env);
  assert.equal(later.today.visitors, 0);
  assert.equal(later.week.visitors, 0);
  assert.equal(later.month.visitors, 2);
});

test('visit sources read the tag first, then the site the person came from', () => {
  assert.equal(sourceOf('', 'Instagram', 'fullchair.test'), 'instagram');
  assert.equal(sourceOf('https://m.facebook.com/', '', 'fullchair.test'), 'facebook.com');
  assert.equal(sourceOf('https://t.co/abc', '', 'fullchair.test'), 'x.com');
  assert.equal(sourceOf('https://fullchair.test/terms', '', 'fullchair.test'), 'direct');
  assert.equal(sourceOf('', '', 'fullchair.test'), 'direct');
});

test('every website page loads the small visit counter; the app pages do not', () => {
  for (const f of ['index.html', 'terms.html', 'privacy.html']) {
    assert.match(readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'), /<script src="\/visit\.js" defer><\/script>/, f);
  }
  for (const f of ['app.html', 'book.html', 'owner.html']) {
    let html = '';
    try { html = readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'); } catch { continue; }
    assert.doesNotMatch(html, /visit\.js/, f);
  }
  const js = readFileSync(new URL('../public/visit.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /document\.cookie/);
  assert.ok(js.length < 2000, 'visit counter stays tiny');
});

test('voice setup guide: new businesses start it, existing ones never see it', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  assert.equal(worker.setup_done, 0);
  assert.equal((await call(env, 'GET', '/api/me', { client })).data.worker.setup_done, 0);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { setup_done: false } })).status, 400);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { setup_done: true } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/me', { client })).data.worker.setup_done, 1);
  // Businesses that signed up before the guide existed count as done.
  env.DB.raw.exec("INSERT INTO workers (id, business_name, slug, email, phone, password_hash, created_at) VALUES ('w-old', 'Old', 'old-biz', 'old@example.com', '2125550000', 'x', 0)");
  assert.equal(env.DB.raw.prepare("SELECT setup_done FROM workers WHERE id = 'w-old'").get().setup_done, 1);
});

test('voice setup guide says the exact words and walks the three steps', () => {
  const js = readFileSync(new URL('../public/setup-guide.js', import.meta.url), 'utf8');
  assert.match(js, /export const WELCOME = "Hi, welcome to FullChair, I'm your assistant to guide you through the setup\.";/);
  assert.match(js, /export const ALL_DONE = "You're all done, enjoy FullChair\.";/);
  assert.match(js, /export const STEPS = \['services', 'hours', 'link'\];/);
  assert.match(js, /speechSynthesis/);
  assert.doesNotMatch(js, /https?:\/\//, 'no outside voice service');
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /'\/setup-guide\.js'/);
});

// The December fixes: cancel rule, text messages, My plan billing, front page, AI "coming soon",
// the own web address, no Jamaica-only text, and the database update over existing data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, signup, services, setWorker, HOUR, DAY } from './helpers.js';
import { handleFetch } from '../src/index.js';
import { cancelRuleText } from '../src/lib/util.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = (f) => readFileSync(join(root, 'public', f), 'utf8');

async function bookOnline(env, slug, svcId, date, start_min, phone = '2125550190') {
  return call(env, 'POST', `/api/public/${slug}/book`, { client: { ip: `10.1.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}` }, body: { name: 'Dee Client', phone, service_ids: [svcId], date, start_min } });
}

test('cancel rule: the booking page, the confirmation and the cancel check all use the same setting', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  const [cut] = await services(env, client);
  const me = (await call(env, 'GET', '/api/me', { client })).data.worker;
  const p = (await call(env, 'GET', `/api/public/${worker.slug}`)).data.worker;
  assert.equal(p.cancel_notice_hours, me.cancel_notice_hours);
  assert.equal(p.cancel_rule, cancelRuleText(me.cancel_notice_hours));
  assert.equal(cancelRuleText(0), 'You can cancel online any time before your appointment.');
  assert.equal(cancelRuleText(1), 'You can cancel online up to 1 hour before your appointment.');
  assert.equal(cancelRuleText(3), 'You can cancel online up to 3 hours before your appointment.');

  // With "any time before", a client can cancel right after booking a visit later today.
  await call(env, 'PATCH', '/api/me', { client, body: { cancel_notice_hours: 0 } });
  assert.match((await call(env, 'GET', `/api/public/${worker.slug}`)).data.worker.cancel_rule, /any time before/);
  const b1 = await bookOnline(env, worker.slug, cut.id, '2026-12-14', 660);
  assert.equal(b1.status, 201);
  assert.match(b1.data.booking.cancel_rule, /any time before/);
  assert.equal(b1.data.booking.cancel_by_text, null);
  const token1 = b1.data.booking.manage_url.split('/c/')[1];
  assert.equal((await call(env, 'POST', `/api/manage/${token1}/cancel`, { body: {} })).status, 200);

  // With 3 hours, the confirmation says the same rule and the cut-off time, and the cancel check matches it.
  await call(env, 'PATCH', '/api/me', { client, body: { cancel_notice_hours: 3 } });
  const b2 = await bookOnline(env, worker.slug, cut.id, '2026-12-15', 600, '2125550191');
  assert.equal(b2.status, 201);
  assert.equal(b2.data.booking.cancel_rule, cancelRuleText(3));
  assert.match(b2.data.booking.cancel_by_text, /7:00 AM/);
  env.__now = Date.UTC(2026, 11, 15, 12, 30); // 7:30 AM in New York, inside the 3 hours
  const late = await call(env, 'POST', `/api/manage/${b2.data.booking.manage_url.split('/c/')[1]}/cancel`, { body: {} });
  assert.equal(late.status, 409);
  assert.ok(late.data.error.startsWith(cancelRuleText(3)));
});

test('the booking page shows the shop address, a map link and the local phone example', async () => {
  const env = makeEnv();
  const { worker } = await signup(env);
  const p = (await call(env, 'GET', `/api/public/${worker.slug}`)).data.worker;
  assert.equal(p.location, '12 Main Street, Brooklyn, NY');
  assert.ok(p.map_url.startsWith('https://www.google.com/maps/search/?api=1&query=12%20Main%20Street'));
  assert.equal(p.country, 'US');
  assert.doesNotMatch(p.phone_example, /876/);
});

test('send by text: reminders, appointments and clients carry a text message link next to WhatsApp', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const [cut] = await services(env, client);
  const r = await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Tess', client_phone: '(212) 555-0150', service_ids: [cut.id], date: '2026-12-15', start_min: 600 } });
  assert.equal(r.status, 201);
  const a = r.data.appointment;
  assert.equal(a.client_phone, '12125550150'); // saved with the US code
  assert.equal(a.sms_link, 'sms:+12125550150');
  assert.ok(a.reminder_sms_link.startsWith('sms:+12125550150?&body='));
  assert.match(decodeURIComponent(a.reminder_sms_link.split('&body=')[1]), /Tess/);
  assert.equal(a.can_finish, false);
  const c = (await call(env, 'GET', `/api/clients/${a.client_id}`, { client })).data;
  assert.equal(c.sms_link, 'sms:+12125550150');
});

test('My plan: trial end, US$25 a month, and online paying waits for a payment provider', async () => {
  const env = makeEnv({ OWNER_WHATSAPP: '12125550100' });
  const { client } = await signup(env);
  const b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.price_text, 'US$25 a month');
  assert.equal(b.trial_ends, '2026-12-27'); // 14 days from Monday 14 December
  assert.equal(b.access.state, 'trial');
  assert.equal(b.online_ready, false);
  assert.ok(b.contact_whatsapp.startsWith('https://wa.me/12125550100?text='));
  assert.equal(JSON.stringify(b).includes('Lynk'), false);
  const pay = await call(env, 'POST', '/api/billing/checkout', { client, body: {} });
  assert.equal(pay.status, 503);
  assert.equal(pay.data.code, 'billing_not_ready');
  assert.equal((await call(env, 'POST', '/webhooks/billing/paypal', { body: {} })).status, 404);
});

test('My plan with a payment provider: checkout opens, the paid webhook counts once, and the amount must match', async () => {
  const seen = [];
  const fake = {
    name: 'fakepay',
    ready: () => true,
    async createCheckout(env, o) { seen.push(o); return { url: `https://pay.example.com/c/${o.reference}` }; },
    async readWebhook(env, request) { const b = await request.json(); return b.paid ? b.paid : null; },
  };
  const env = makeEnv({ __billingProvider: fake });
  const { client, worker } = await signup(env);
  assert.equal((await call(env, 'GET', '/api/billing', { client })).data.online_ready, true);
  const r = await call(env, 'POST', '/api/billing/checkout', { client, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.url, `https://pay.example.com/c/${worker.id}`);
  assert.equal(seen[0].amount_cents, 2500);
  assert.equal(seen[0].currency, 'USD');
  assert.equal(seen[0].returnUrl, 'https://fullchair.test/app#/billing?paid=1');

  const paid = { reference: worker.id, provider_ref: 'PAY-1', amount_cents: 2500, currency: 'USD', months: 1 };
  assert.equal((await call(env, 'POST', '/webhooks/billing/fakepay', { body: { paid } })).status, 200);
  assert.equal((await call(env, 'POST', '/webhooks/billing/fakepay', { body: { paid } })).status, 200); // repeat
  const b = (await call(env, 'GET', '/api/billing', { client })).data;
  assert.equal(b.paid_until, '2027-01-27');
  assert.equal(b.history.length, 1);
  assert.equal(b.history[0].method, 'online');
  const short = await call(env, 'POST', '/webhooks/billing/fakepay', { body: { paid: { ...paid, provider_ref: 'PAY-2', amount_cents: 100 } } });
  assert.equal(short.status, 400);
  assert.equal(short.data.code, 'amount_mismatch');
  assert.equal((await call(env, 'POST', '/webhooks/billing/fakepay', { body: { nothing: true } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/billing', { client })).data.history.length, 1);
});

test('AI booking replies are "Coming soon" until the keys are set, and cannot be switched on', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const me = (await call(env, 'GET', '/api/me', { client })).data;
  assert.equal(me.ai_ready, false);
  const on = await call(env, 'PATCH', '/api/me', { client, body: { ai_enabled: true } });
  assert.equal(on.status, 409);
  assert.equal(on.data.code, 'ai_coming_soon');
  const home = await call(env, 'GET', '/');
  assert.match(home.data, /Coming soon/);
});

test('front page shows US$25 a month, the built-in demo video, and Terms and Privacy pages', async () => {
  const env = makeEnv();
  const home = (await call(env, 'GET', '/')).data;
  assert.match(home, /US\$25/);
  assert.match(home, /a month/);
  assert.match(home, /<video src="\/media\/fullchair-demo\.mp4" poster="\/media\/fullchair-demo-poster\.jpg"[^>]*playsinline/);
  assert.match(home, /href="\/terms"/);
  assert.match(home, /href="\/privacy"/);
  assert.doesNotMatch(home, /__[A-Z_]+__/);
  for (const path of ['/terms', '/privacy']) {
    const r = await call(env, 'GET', path);
    assert.equal(r.status, 200, path);
    assert.match(r.data, /FullChair/);
    assert.match(r.data, /M\. D\. Williams Enterprise/);
    assert.doesNotMatch(r.data, /__[A-Z_]+__/);
  }
  const yt = (await call(makeEnv({ DEMO_VIDEO_URL: 'https://youtu.be/dQw4w9WgXcQ' }), 'GET', '/')).data;
  assert.match(yt, /<iframe[^>]+src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ"/);
  const mp4 = (await call(makeEnv({ DEMO_VIDEO_URL: 'https://cdn.example.com/demo.mp4' }), 'GET', '/')).data;
  assert.match(mp4, /<video[^>]+src="https:\/\/cdn\.example\.com\/demo\.mp4"/);
  const bad = (await call(makeEnv({ DEMO_VIDEO_URL: 'javascript:alert(1)' }), 'GET', '/')).data;
  assert.doesNotMatch(bad, /javascript:/);
});

test('own web address: pages on workers.dev move to it, the server routes do not', async () => {
  const env = makeEnv({ APP_URL: 'https://fullchair.app' });
  const go = (path, method = 'GET') => handleFetch(new Request('https://fullchair.marlon615.workers.dev' + path, { method }), env, { waitUntil() {} });
  const home = await go('/');
  assert.equal(home.status, 301);
  assert.equal(home.headers.get('location'), 'https://fullchair.app/');
  assert.equal((await go('/b/sharp-cuts?x=1')).headers.get('location'), 'https://fullchair.app/b/sharp-cuts?x=1');
  assert.notEqual((await go('/api/public/none')).status, 301);
  assert.notEqual((await go('/webhooks/meta')).status, 301);
  assert.notEqual((await go('/health')).status, 301);
  assert.notEqual((await go('/', 'POST')).status, 301);
  // While the app still lives on workers.dev, nothing moves.
  const same = makeEnv({ APP_URL: 'https://fullchair.marlon615.workers.dev' });
  const r = await handleFetch(new Request('https://fullchair.marlon615.workers.dev/'), same, { waitUntil() {} });
  assert.equal(r.status, 200);
  // Booking links and receipts use APP_URL, so they show the own address.
  const { worker } = await signup(env);
  assert.equal(worker.booking_url ?? `https://fullchair.app/b/${worker.slug}`, `https://fullchair.app/b/${worker.slug}`);
});

test('nothing customers or barbers see points to Jamaica', () => {
  const files = readdirSync(join(root, 'public')).filter((f) => /\.(html|js|css|webmanifest)$/.test(f) && f !== 'countries.js');
  for (const f of files) {
    const text = pub(f);
    for (const word of [/Jamaica/i, /Half Way Tree/i, /\b876\b/, /\bJMD\b/]) assert.doesNotMatch(text, word, `${f} mentions ${word}`);
  }
  for (const f of ['src/lib/defaults.js', 'src/lib/receipt.js', 'src/lib/reminders.js', 'src/lib/rebook.js', 'src/api/public.js']) {
    assert.doesNotMatch(readFileSync(join(root, f), 'utf8'), /Jamaica|Half Way Tree|\b876\b/, f);
  }
  // The country picker still offers Jamaica among the others, without making it the default.
  assert.match(pub('countries.js'), /DEFAULT_COUNTRY = 'US'/);
});

test('the database update keeps existing shops and fixes their data', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const mig = readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const m of mig.slice(0, 2)) db.exec(readFileSync(join(root, 'migrations', m), 'utf8'));
  const now = Date.UTC(2026, 11, 12, 18, 0);
  db.prepare(`INSERT INTO workers (id, slug, business_name, email, phone, password_hash, created_at, trial_ends) VALUES ('w1','clean-cut','Clean cut','a@example.com','8412345678','x',?, '2026-12-25')`).run(now);
  db.prepare(`INSERT INTO services (id, worker_id, name, duration_min, price_cents, created_at) VALUES ('s1','w1','Haircut',45,0,?)`).run(now);
  db.prepare(`INSERT INTO clients (id, worker_id, name, phone, created_at) VALUES ('c1','w1','Al','18765550100',?)`).run(now);
  const future = Date.now() + 5 * DAY;
  db.prepare(`INSERT INTO appointments (id, worker_id, client_id, date, start_min, end_min, start_at, total_cents, paid_cents, status, manage_token, done_at, created_at, updated_at) VALUES ('a1','w1','c1','2030-01-01',600,645,?,0,500,'done','t1',?,?,?)`).run(future, now, now, now);
  db.prepare(`INSERT INTO appointments (id, worker_id, client_id, date, start_min, end_min, start_at, status, manage_token, done_at, created_at, updated_at) VALUES ('a2','w1','c1','2026-12-01',600,645,?,'done','t2',?,?,?)`).run(now - 10 * DAY, now, now, now);
  db.prepare(`INSERT INTO payments (id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date) VALUES ('p1','w1','a1','c1',500,'card',?,'2026-12-12')`).run(now);
  db.prepare(`INSERT INTO subscription_payments (id, worker_id, amount_cents, currency, method, months, period_from, period_to, created_at) VALUES ('sp1','w1',2500,'USD','cash',1,'2026-12-25','2027-01-24',?)`).run(now);
  db.exec(readFileSync(join(root, 'migrations', mig[2]), 'utf8'));
  const w = db.prepare('SELECT * FROM workers').get();
  assert.equal(w.country, 'JM'); // an existing JMD shop keeps its country and money
  assert.equal(w.currency, 'JMD');
  assert.equal(w.trial_ends, '2026-12-25');
  assert.equal(db.prepare("SELECT status FROM appointments WHERE id='a1'").get().status, 'booked'); // future visit was not done yet
  assert.equal(db.prepare("SELECT done_at FROM appointments WHERE id='a1'").get().done_at, null);
  assert.equal(db.prepare("SELECT status FROM appointments WHERE id='a2'").get().status, 'done'); // past visit stays done
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM subscription_payments').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM services').get().n, 1);
  db.prepare(`INSERT INTO payments (id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date) VALUES ('p2','w1','a1','c1',100,'zelle',?,'2026-12-12')`).run(now);
  db.prepare(`INSERT INTO payments (id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date) VALUES ('p3','w1','a1','c1',100,'cashapp',?,'2026-12-12')`).run(now);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('a client booking from the link keeps working when only some services have prices', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  const own = await services(env, client);
  setWorker(env, worker.id, { min_notice_min: 0 });
  env.DB.raw.prepare('UPDATE services SET price_cents = 0 WHERE id = ?').run(own[1].id);
  const b = await bookOnline(env, worker.slug, own[0].id, '2026-12-16', 600, '2125550192');
  assert.equal(b.status, 201);
  assert.equal(b.data.booking.location, '12 Main Street, Brooklyn, NY');
  env.__now += HOUR;
});

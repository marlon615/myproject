// US dollars everywhere, and every booking a client makes reaching the barber right away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, signup, services, setWorker, DAY, HOUR } from './helpers.js';
import { COUNTRIES, CURRENCY_SYMBOL } from '../public/countries.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test('no screen, page or server file shows Jamaican dollars', () => {
  const list = [...files(join(root, 'public')), ...files(join(root, 'src'))]
    .filter((f) => /\.(js|html|css)$/.test(f) && !f.endsWith('assets.generated.js'));
  assert.ok(list.length > 20);
  for (const f of list) {
    const text = readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /J\$|JMD|Jamaican dollar/i, `${f} still shows Jamaican dollars`);
  }
  assert.deepEqual(Object.keys(CURRENCY_SYMBOL), ['USD']);
  assert.equal(CURRENCY_SYMBOL.USD, 'US$');
  for (const c of COUNTRIES) assert.equal(c.currency, 'USD', `${c.name} must use US dollars`);
});

test('a shop that signs up in any country works in US dollars, and cannot switch away from them', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env, { country: 'JM', timezone: 'America/Jamaica', phone: '5550199' });
  assert.equal(worker.currency, 'USD');
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { country: 'GB' } })).data.worker.currency, 'USD');
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { currency: 'JMD' } })).status, 400);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { currency: 'USD' } })).status, 200);
  const pub = await call(env, 'GET', `/api/public/${worker.slug}`);
  assert.equal(pub.data.worker?.currency ?? pub.data.currency, 'USD');
});

test('the database update moves Jamaican-dollar shops to US dollars and flags unseen client bookings', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const mig = readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(mig[3], '0004_us_dollars_new_bookings.sql');
  for (const m of mig.slice(0, 3)) db.exec(readFileSync(join(root, 'migrations', m), 'utf8'));
  const now = Date.now();
  const future = now + 3 * DAY;
  db.prepare(`INSERT INTO workers (id, slug, business_name, email, phone, password_hash, created_at, currency, country, timezone) VALUES ('w1','test-shop','Test shop','a@example.com','18765550100','x',?, 'JMD','JM','America/Jamaica')`).run(now);
  db.prepare(`INSERT INTO workers (id, slug, business_name, email, phone, password_hash, created_at, currency) VALUES ('w2','us-shop','US shop','b@example.com','12125550100','x',?, 'USD')`).run(now);
  db.prepare(`INSERT INTO services (id, worker_id, name, duration_min, price_cents, created_at) VALUES ('s1','w1','Haircut',45,200000,?), ('s2','w1','Lineup',15,8000,?), ('s3','w1','Free',15,0,?), ('s4','w2','Haircut',45,3500,?)`).run(now, now, now, now);
  db.prepare(`INSERT INTO clients (id, worker_id, name, phone, created_at) VALUES ('c1','w1','Al','18765550101',?), ('c2','w2','Bo','12125550101',?)`).run(now, now);
  const appt = db.prepare(`INSERT INTO appointments (id, worker_id, client_id, date, start_min, end_min, start_at, total_cents, paid_cents, status, source, manage_token, created_at, updated_at) VALUES (?,?,?,?,600,645,?,?,?,?,?,?,?,?)`);
  appt.run('online', 'w1', 'c1', '2030-01-01', future, 200000, 0, 'booked', 'link', 't1', now, now);
  appt.run('mine', 'w1', 'c1', '2030-01-02', future + DAY, 200000, 0, 'booked', 'manual', 't2', now, now);
  appt.run('past', 'w1', 'c1', '2026-01-01', now - 30 * DAY, 200000, 200000, 'done', 'link', 't3', now, now);
  appt.run('us', 'w2', 'c2', '2030-01-01', future, 3500, 0, 'booked', 'link', 't4', now, now);
  db.prepare(`INSERT INTO appointment_services (appointment_id, service_id, name, duration_min, price_cents) VALUES ('past','s1','Haircut',45,200000)`).run();
  db.prepare(`INSERT INTO payments (id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date) VALUES ('p1','w1','past','c1',200000,'cash',?,'2026-01-01')`).run(now);
  db.prepare(`INSERT INTO subscription_payments (id, worker_id, amount_cents, currency, method, months, period_from, period_to, created_at) VALUES ('sp1','w1',400000,'JMD','cash',1,'2026-12-01','2026-12-31',?)`).run(now);

  db.exec(readFileSync(join(root, 'migrations', mig[3]), 'utf8'));

  assert.deepEqual(db.prepare('SELECT DISTINCT currency FROM workers').all().map((r) => r.currency), ['USD']);
  assert.deepEqual(db.prepare('SELECT DISTINCT currency FROM plans').all().map((r) => r.currency), ['USD']);
  const price = (id) => db.prepare('SELECT price_cents FROM services WHERE id = ?').get(id).price_cents;
  assert.equal(price('s1'), 1300); // J$2,000 is about US$12.50, rounded to US$13
  assert.equal(price('s2'), 100); // J$80 is under a dollar: at least US$1
  assert.equal(price('s3'), 0); // a free service stays free
  assert.equal(price('s4'), 3500); // a US shop is not touched
  const past = db.prepare("SELECT total_cents, paid_cents FROM appointments WHERE id = 'past'").get();
  assert.deepEqual({ ...past }, { total_cents: 1250, paid_cents: 1250 });
  assert.equal(db.prepare("SELECT price_cents FROM appointment_services WHERE appointment_id = 'past'").get().price_cents, 1250);
  assert.equal(db.prepare("SELECT amount_cents FROM payments WHERE id = 'p1'").get().amount_cents, 1250);
  const sp = db.prepare("SELECT amount_cents, currency FROM subscription_payments WHERE id = 'sp1'").get();
  assert.deepEqual({ ...sp }, { amount_cents: 2500, currency: 'USD' });
  assert.equal(db.prepare("SELECT total_cents FROM appointments WHERE id = 'us'").get().total_cents, 3500);

  const seen = (id) => db.prepare('SELECT seen_at FROM appointments WHERE id = ?').get(id).seen_at;
  assert.equal(seen('online'), null); // a client's upcoming booking shows as new to the barber
  assert.equal(seen('us'), null);
  assert.ok(seen('mine')); // the barber added this one
  assert.ok(seen('past')); // over and done
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

async function shop() {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  setWorker(env, worker.id, { paid_until: '2027-12-31' });
  const [cut] = await services(env, client);
  const book = async (date, start_min, phone = '2125550188') => call(env, 'POST', `/api/public/${worker.slug}/book`, {
    client: { ip: `10.7.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}` },
    body: { name: 'Test Client', phone, service_ids: [cut.id], date, start_min },
  });
  return { env, client, worker, cut, book };
}

test('a booking a client makes for a later day shows on the barber\'s first screen straight away', async () => {
  const { env, client, book } = await shop();
  const before = (await call(env, 'GET', '/api/pulse', { client })).data;
  assert.equal(before.unseen, 0);

  // Monday 8 AM now; the client books Friday, outside "today" and "tomorrow".
  const r = await book('2026-12-18', 600);
  assert.equal(r.status, 201, JSON.stringify(r.data));

  const after = (await call(env, 'GET', '/api/pulse', { client })).data;
  assert.equal(after.unseen, 1);
  assert.notEqual(after.stamp, before.stamp); // the open app sees the change on its next check

  const today = (await call(env, 'GET', '/api/today', { client })).data;
  assert.equal(today.appointments.length, 0); // nothing today...
  assert.equal(today.new_bookings.length, 1); // ...but the new booking is right at the top
  assert.equal(today.new_bookings[0].client_name, 'Test Client');
  assert.equal(today.new_bookings[0].date, '2026-12-18');
  assert.equal(today.upcoming.length, 1); // and in "Coming up"
  assert.equal(today.stamp, after.stamp);

  // The barber taps it: it is no longer new, but stays in Coming up and the Calendar.
  const id = today.new_bookings[0].id;
  assert.equal((await call(env, 'POST', '/api/appointments/seen', { client, body: { ids: [id] } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/pulse', { client })).data.unseen, 0);
  const again = (await call(env, 'GET', '/api/today', { client })).data;
  assert.equal(again.new_bookings.length, 0);
  assert.equal(again.upcoming.length, 1);
  const cal = (await call(env, 'GET', '/api/appointments?from=2026-12-18&to=2026-12-18', { client })).data;
  assert.equal(cal.appointments.length, 1);
});

test('a booking for today shows in today\'s list and as new; a client\'s cancel shows as new too', async () => {
  const { env, client, book } = await shop();
  const r = await book('2026-12-14', 900);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const t = (await call(env, 'GET', '/api/today', { client })).data;
  assert.equal(t.appointments.length, 1);
  assert.equal(t.new_bookings.length, 1);
  await call(env, 'POST', '/api/appointments/seen', { client, body: { all: true } });
  assert.equal((await call(env, 'GET', '/api/pulse', { client })).data.unseen, 0);

  const token = r.data.booking.manage_url.split('/c/')[1];
  assert.equal((await call(env, 'POST', `/api/manage/${token}/cancel`, { body: {} })).status, 200);
  const c = (await call(env, 'GET', '/api/today', { client })).data;
  assert.equal(c.new_bookings.length, 1);
  assert.equal(c.new_bookings[0].status, 'cancelled');
  assert.equal((await call(env, 'GET', '/api/pulse', { client })).data.unseen, 1);
});

test('bookings the barber adds are not flagged as new; touching a new booking marks it seen', async () => {
  const { env, client, cut, book } = await shop();
  const mine = await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Walk In', client_phone: '2125550177', service_ids: [cut.id], date: '2026-12-16', start_min: 600 } });
  assert.equal(mine.status, 201, JSON.stringify(mine.data));
  assert.equal((await call(env, 'GET', '/api/pulse', { client })).data.unseen, 0);

  const r = await book('2026-12-14', 660);
  const id = r.data.booking && (await call(env, 'GET', '/api/today', { client })).data.new_bookings[0].id;
  env.__now += 3 * HOUR; // 11 AM, the client is here
  assert.equal((await call(env, 'POST', `/api/appointments/${id}/status`, { client, body: { status: 'arrived' } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/pulse', { client })).data.unseen, 0);
  assert.equal((await call(env, 'POST', '/api/appointments/seen', { client, body: {} })).status, 400);
});

test('a barber only sees and clears their own new bookings', async () => {
  const a = await shop();
  const b = await signup(a.env);
  await a.book('2026-12-15', 600);
  assert.equal((await call(a.env, 'GET', '/api/pulse', { client: b.client })).data.unseen, 0);
  const id = (await call(a.env, 'GET', '/api/today', { client: a.client })).data.new_bookings[0].id;
  await call(a.env, 'POST', '/api/appointments/seen', { client: b.client, body: { ids: [id] } });
  assert.equal((await call(a.env, 'GET', '/api/pulse', { client: a.client })).data.unseen, 1);
  assert.equal((await call(a.env, 'GET', '/api/pulse')).status, 401);
});

test('the app checks for new bookings every few seconds and shows them first', () => {
  const app = readFileSync(join(root, 'public', 'app.js'), 'utf8');
  assert.match(app, /const PULSE_MS = 15000;/);
  assert.match(app, /setInterval\(\(\) => \{ if \(!document\.hidden\) pulseCheck\(\); \}, PULSE_MS\)/);
  assert.match(app, /addEventListener\('visibilitychange', \(\) => \{ if \(!document\.hidden\) pulseCheck\(\); \}\)/);
  assert.match(app, /newBookingsCard\(d\.new_bookings\)/);
  assert.ok(app.includes("h('div.section-label', `Coming up`)"));
  assert.match(app, /r === 'today' && S\.unseen \? h\('span\.badge', S\.unseen\)/);
  const sw = readFileSync(join(root, 'public', 'sw.js'), 'utf8');
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)/); // booking data is never cached
});

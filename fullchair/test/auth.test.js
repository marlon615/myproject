import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup } from './helpers.js';
import { hashPassword, verifyPassword } from '../src/lib/auth.js';
import { normalizePhone, slugify, formatMoney } from '../src/lib/util.js';

test('passwords are hashed and checked', async () => {
  const h = await hashPassword('secret-pass-1');
  assert.match(h, /^pbkdf2\$100000\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  assert.equal(await verifyPassword('secret-pass-1', h), true);
  assert.equal(await verifyPassword('secret-pass-2', h), false);
});

test('sign up starts a free trial with hours and a service menu ready', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env, { business_name: 'Kings Corner Barbershop' });
  assert.equal(worker.slug, 'kings-corner-barbershop');
  assert.equal(worker.trial_ends, '2026-12-27');
  assert.equal(worker.access.state, 'trial');
  assert.equal(worker.password_hash, undefined);
  assert.equal(worker.timezone, 'America/New_York');
  assert.equal(worker.country, 'US');
  assert.equal(worker.currency, 'USD');
  assert.equal(worker.phone.startsWith('1212555'), true);
  assert.equal(worker.location, '12 Main Street, Brooklyn, NY');
  const hours = (await call(env, 'GET', '/api/hours', { client })).data.hours;
  assert.equal(hours.length, 6);
  const svc = (await call(env, 'GET', '/api/services', { client })).data.services;
  assert.equal(svc[0].name, 'Haircut');
  assert.equal(svc[0].duration_min, 45);
  const second = await signup(env, { business_name: 'Kings Corner Barbershop' });
  assert.equal(second.worker.slug, 'kings-corner-barbershop-2');
  const base = { country: 'US', location: '1 Elm St', services: [{ name: 'Haircut', duration_min: 45, price_cents: 3500 }] };
  const dup = await call(env, 'POST', '/api/auth/signup', { client: {}, body: { ...base, business_name: 'Dup', email: worker.email, phone: '2125550999', password: 'longenough1' } });
  assert.equal(dup.status, 409);
  const dupPhone = await call(env, 'POST', '/api/auth/signup', { client: {}, body: { ...base, business_name: 'Dup', phone: worker.phone.slice(1), password: 'longenough1' } });
  assert.equal(dupPhone.status, 409);
  assert.equal(dupPhone.data.code, 'phone_taken');
  const weak = await call(env, 'POST', '/api/auth/signup', { client: {}, body: { ...base, business_name: 'Weak', phone: '2125550998', password: 'short' } });
  assert.equal(weak.status, 400);
});

test('log in, log out, wrong password, and pages need a login', async () => {
  const env = makeEnv();
  const { worker } = await signup(env);
  const c = {};
  assert.equal((await call(env, 'GET', '/api/today', { client: c })).status, 401);
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: c, body: { email: worker.email, password: 'wrong-password' } })).status, 401);
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: c, body: { email: worker.email.toUpperCase(), password: 'correct-horse-9' } })).status, 200);
  assert.match(c.cookie, /fc_session=/);
  assert.equal((await call(env, 'GET', '/api/today', { client: c })).status, 200);
  await call(env, 'POST', '/api/auth/logout', { client: c, body: {} });
  assert.equal((await call(env, 'GET', '/api/today', { client: c })).status, 401);
});

test('cookies are HttpOnly, Secure and SameSite', async () => {
  const env = makeEnv();
  const r = await call(env, 'POST', '/api/auth/signup', { client: {}, body: { business_name: 'Cookie Shop', phone: '2125550997', password: 'longenough1', location: '1 Elm St', services: [{ name: 'Haircut', duration_min: 45, price_cents: 3500 }] } });
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /Secure/);
  assert.match(sc, /SameSite=Lax/);
});

test('login attempts are rate limited', async () => {
  const env = makeEnv();
  const { worker } = await signup(env);
  const c = { ip: '10.44.0.1' };
  for (let i = 0; i < 8; i++) await call(env, 'POST', '/api/auth/login', { client: c, body: { email: worker.email, password: 'nope-nope' } });
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: c, body: { email: worker.email, password: 'correct-horse-9' } })).status, 429);
});

test('changes from another website are refused, and JSON is required', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const evil = await call(env, 'PATCH', '/api/me', { client, body: { business_name: 'Hacked' }, headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  const form = await call(env, 'PATCH', '/api/me', { client, body: 'business_name=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 400);
  const same = await call(env, 'PATCH', '/api/me', { client, body: { business_name: 'Fine Name' }, headers: { origin: 'https://fullchair.test' } });
  assert.equal(same.status, 200);
});

test('settings: link name, password change, validation', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  const other = await signup(env);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { slug: other.worker.slug } })).status, 409);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { slug: 'api' } })).status, 400);
  const ok = await call(env, 'PATCH', '/api/me', { client, body: { slug: 'Fresh Fades JA' } });
  assert.equal(ok.data.worker.slug, 'fresh-fades-ja');
  assert.equal(ok.data.booking_url, 'https://fullchair.test/b/fresh-fades-ja');
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { slot_step_min: 7 } })).status, 400);
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { timezone: 'Mars/Base' } })).status, 400);
  assert.equal((await call(env, 'POST', '/api/me/password', { client, body: { current: 'bad', password: 'newpassword1' } })).status, 401);
  assert.equal((await call(env, 'POST', '/api/me/password', { client, body: { current: 'correct-horse-9', password: 'newpassword1' } })).status, 200);
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: {}, body: { email: worker.email, password: 'newpassword1' } })).status, 200);
});

test('hours: overlapping shifts and bad times are rejected', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const bad1 = await call(env, 'PUT', '/api/hours', { client, body: { hours: [{ weekday: 1, start_min: 540, end_min: 720 }, { weekday: 1, start_min: 700, end_min: 900 }] } });
  assert.equal(bad1.status, 400);
  const bad2 = await call(env, 'PUT', '/api/hours', { client, body: { hours: [{ weekday: 1, start_min: 900, end_min: 600 }] } });
  assert.equal(bad2.status, 400);
  const good = await call(env, 'PUT', '/api/hours', { client, body: { hours: [{ weekday: 0, start_min: 600, end_min: 960 }], breaks: [] } });
  assert.equal(good.data.hours.length, 1);
});

test('services: add, edit, hide used ones, delete unused ones', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  assert.equal((await call(env, 'POST', '/api/services', { client, body: { name: 'Too long', duration_min: 800 } })).status, 400);
  const s = (await call(env, 'POST', '/api/services', { client, body: { name: 'Twists', duration_min: 90, price_cents: 500000, rebook_weeks: 4 } })).data.service;
  assert.equal(s.duration_min, 90);
  const e = await call(env, 'PATCH', `/api/services/${s.id}`, { client, body: { duration_min: 100 } });
  assert.equal(e.data.service.duration_min, 100);
  await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Q', service_ids: [s.id], date: '2026-12-15', start_min: 600 } });
  const del = await call(env, 'DELETE', `/api/services/${s.id}`, { client });
  assert.equal(del.data.hidden, true); // kept for history, hidden from the menu
  const noPrice = await call(env, 'POST', '/api/services', { client, body: { name: 'Temp', duration_min: 30 } });
  assert.equal(noPrice.status, 400); // no $0 services
  assert.equal((await call(env, 'POST', '/api/services', { client, body: { name: 'Temp', duration_min: 30, price_cents: 0 } })).status, 400);
  assert.equal((await call(env, 'PATCH', `/api/services/${s.id}`, { client, body: { price_cents: 0 } })).status, 400);
  const fresh = (await call(env, 'POST', '/api/services', { client, body: { name: 'Temp', duration_min: 30, price_cents: 1500 } })).data.service;
  assert.equal((await call(env, 'DELETE', `/api/services/${fresh.id}`, { client })).data.hidden, false);
});

test('phone numbers, link names and money format', () => {
  // A US number typed without a code saves with +1 (it used to come out as +84...).
  assert.equal(normalizePhone('(212) 555-1234'), '12125551234');
  assert.equal(normalizePhone('212 555 1234'), '12125551234');
  assert.equal(normalizePhone('8455551234'), '18455551234');
  assert.equal(normalizePhone('1 212 555 1234'), '12125551234');
  assert.equal(normalizePhone('+1 212 555 1234'), '12125551234');
  assert.equal(normalizePhone('555-1234'), null); // too short for the US: ask for the area code
  assert.equal(normalizePhone('555-1234', 'JM'), '18765551234');
  assert.equal(normalizePhone('07700 900123', 'GB'), '447700900123');
  assert.equal(normalizePhone('+44 7700 900123'), '447700900123');
  assert.equal(normalizePhone('0044 7700 900123'), '447700900123');
  assert.equal(normalizePhone('12'), null);
  assert.equal(slugify("Tasha's Hair & Makeup!"), 'tasha-s-hair-makeup');
  assert.equal(formatMoney(3500, 'USD'), 'US$35');
  assert.equal(formatMoney(2550, 'USD'), 'US$25.50');
  assert.equal(formatMoney(250000, 'JMD'), 'US$2,500'); // always US dollars
});

test('sign up asks only for business name, WhatsApp, shop address, prices and a password', async () => {
  const env = makeEnv();
  const c = { ip: '10.77.0.1' };
  const body = {
    business_name: 'Fade Factory', phone: '(312) 555-0144', location: '400 State St, Chicago', password: 'longenough1',
    timezone: 'America/Chicago',
    services: [
      { name: 'Haircut', duration_min: 45, price_cents: 3500 },
      { name: 'Beard trim', duration_min: 20, price_cents: '' }, // left blank: skipped
      { name: '', price_cents: '' }, // empty row: skipped
    ],
  };
  const r = await call(env, 'POST', '/api/auth/signup', { client: c, body });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const w = r.data.worker;
  assert.equal(w.country, 'US'); // default country
  assert.equal(w.currency, 'USD');
  assert.equal(w.timezone, 'America/Chicago'); // detected on the phone
  assert.equal(w.phone, '13125550144');
  assert.equal(w.email, ''); // no email needed, and the placeholder is never shown
  assert.equal(w.buffer_min, 10); // advanced settings start on good defaults
  assert.equal(w.cancel_notice_hours, 3);
  const svc = (await call(env, 'GET', '/api/services', { client: c })).data.services;
  assert.deepEqual(svc.map((s) => [s.name, s.price_cents]), [['Haircut', 3500]]);
  const me = (await call(env, 'GET', '/api/me', { client: c })).data;
  assert.equal(me.link_live, true);
  assert.equal(me.unpriced_services, 0);

  // Each required part is checked.
  const bad = async (over) => (await call(env, 'POST', '/api/auth/signup', { client: { ip: '10.77.0.2' }, body: { ...body, phone: '3125550199', ...over } })).status;
  assert.equal(await bad({ location: '' }), 400);
  assert.equal(await bad({ location: undefined }), 400);
  assert.equal(await bad({ services: [{ name: 'Haircut', duration_min: 45, price_cents: 0 }] }), 400);
  assert.equal(await bad({ services: [{ name: 'Haircut', duration_min: 45, price_cents: '' }] }), 400);
  assert.equal(await bad({ services: [] }), 400);
  assert.equal(await bad({ phone: '555-0199' }), 400);
  // A detected time zone from another country is ignored.
  const other = await call(env, 'POST', '/api/auth/signup', { client: { ip: '10.77.0.3' }, body: { ...body, phone: '2125550111', timezone: 'Europe/Paris' } });
  assert.equal(other.data.worker.timezone, 'America/New_York');
});

test('the country picker sets the phone code, money and time zone', async () => {
  const env = makeEnv();
  const c = { ip: '10.78.0.1' };
  const r = await call(env, 'POST', '/api/auth/signup', { client: c, body: {
    business_name: 'Kingston Cuts', country: 'JM', phone: '555 0123', location: 'Shop 3, Main Road', password: 'longenough1',
    services: [{ name: 'Haircut', duration_min: 45, price_cents: 200000 }],
  } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.worker.phone, '18765550123');
  assert.equal(r.data.worker.currency, 'USD'); // US dollars in every country
  assert.equal(r.data.worker.timezone, 'America/Jamaica');
  const uk = await call(env, 'PATCH', '/api/me', { client: c, body: { country: 'GB', detected_timezone: 'Europe/London' } });
  assert.equal(uk.data.worker.currency, 'USD');
  assert.equal(uk.data.worker.timezone, 'Europe/London');
  assert.equal((await call(env, 'PATCH', '/api/me', { client: c, body: { phone: '07700 900123' } })).data.worker.phone, '447700900123');
  assert.equal((await call(env, 'PATCH', '/api/me', { client: c, body: { country: 'XX' } })).status, 400);
  assert.equal((await call(env, 'PATCH', '/api/me', { client: c, body: { location: '' } })).status, 400);
});

test('log in with the WhatsApp number, and an email can be added later', async () => {
  const env = makeEnv();
  const { worker } = await signup(env, { email: undefined, phone: '(646) 555-0101' });
  const local = '6465550101';
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: {}, body: { login: local, country: 'US', password: 'wrong-one-1' } })).status, 401);
  const c = {};
  const ok = await call(env, 'POST', '/api/auth/login', { client: c, body: { login: '(646) 555-0101', country: 'US', password: 'correct-horse-9' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.worker.id, worker.id);
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: {}, body: { login: '+1 646 555 0101', password: 'correct-horse-9' } })).status, 200);
  const e = await call(env, 'PATCH', '/api/me', { client: c, body: { email: 'Fades@Example.com' } });
  assert.equal(e.data.worker.email, 'fades@example.com');
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: {}, body: { login: 'fades@example.com', password: 'correct-horse-9' } })).status, 200);
  assert.equal((await call(env, 'PATCH', '/api/me', { client: c, body: { email: '' } })).data.worker.email, '');
});

test('photo or logo: upload, show on the booking page, remove', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  assert.equal(worker.photo_url, null);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.equal((await call(env, 'PUT', '/api/me/photo', { client, body: { data_url: 'data:text/html;base64,PGgxPg==' } })).status, 400);
  assert.equal((await call(env, 'PUT', '/api/me/photo', { client, body: { data_url: 'data:image/png;base64,' + 'A'.repeat(500000) } })).status, 400);
  const up = await call(env, 'PUT', '/api/me/photo', { client, body: { data_url: 'data:image/png;base64,' + png } });
  assert.equal(up.status, 200);
  assert.match(up.data.photo_url, new RegExp(`^/api/public/${worker.slug}/photo\\?v=\\d+$`));
  const me = (await call(env, 'GET', '/api/me', { client })).data.worker;
  assert.equal(me.photo_url, up.data.photo_url);
  const pub = (await call(env, 'GET', `/api/public/${worker.slug}`)).data.worker;
  assert.equal(pub.photo_url, up.data.photo_url);
  const img = await call(env, 'GET', up.data.photo_url);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  await call(env, 'DELETE', '/api/me/photo', { client });
  assert.equal((await call(env, 'GET', `/api/public/${worker.slug}/photo`)).status, 404);
  assert.equal((await call(env, 'GET', '/api/me', { client })).data.worker.photo_url, null);
});

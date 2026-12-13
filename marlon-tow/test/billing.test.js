import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBill, daysHeld, formatMoney, parseMoney, moneyInput, intlPhone, isAfterHours, defaultPrices, cleanPrices, straightDistance, localParts } from '../public/shared/core.js';
import { makeEnv, call, signup, sync, makeJob, newId, DAY, HOUR } from './helpers.js';

const company = { currency: 'USD', unit: 'mi', tax_bp: 0, timezone: 'America/New_York', open_min: 420, close_min: 1080 };
const prices = defaultPrices('US');

test('Bill: tow price + distance past the free miles + extras', () => {
  const b = computeBill({ type: 'impound', prices, distance_x100: 1250, extras: { winching: 1, no_key: 1 } }, company, 0);
  assert.deepEqual(b.lines.map((l) => [l.code, l.amount]), [['base', 15000], ['distance', 3000], ['winching', 7500], ['no_key', 5000]]);
  assert.equal(b.total, 30500);
  assert.equal(b.lines[1].label, 'Distance 12.5 mi (first 5 mi included)');
});

test('Bill: storage counts every started day, minus free days, and stops at release', () => {
  const from = Date.UTC(2026, 0, 1);
  const p = { ...prices, storage_free_days: 1 };
  const open = computeBill({ type: 'crash', prices: p, storage_from: from }, company, from + 2 * DAY + 1);
  assert.equal(open.storage.days, 3);
  assert.equal(open.storage.charge_days, 2);
  assert.equal(open.storage.amount, 7000);
  assert.equal(open.storage.frozen, false);
  const released = computeBill({ type: 'crash', prices: p, storage_from: from, storage_until: from + DAY }, company, from + 30 * DAY);
  assert.equal(released.storage.days, 1);
  assert.equal(released.storage.amount, 0);
  assert.equal(daysHeld(from, from), 1);
  assert.equal(daysHeld(from, from + DAY), 1);
  assert.equal(daysHeld(from, from + DAY + 1), 2);
});

test('Bill: tax, discount and what is still owed', () => {
  const b = computeBill({ type: 'impound', prices, adjust_minor: -1000, adjust_note: 'Regular', paid_minor: 5000 }, { ...company, tax_bp: 1650, tax_label: 'GCT' }, 0);
  assert.equal(b.subtotal, 14000);
  assert.equal(b.tax, 2310);
  assert.equal(b.total, 16310);
  assert.equal(b.balance, 11310);
  assert.equal(b.tax_label, 'GCT');
});

test('Money works in every currency: cents, no decimals (yen) and three decimals (dinar)', () => {
  assert.equal(formatMoney(12345, 'USD'), '$123.45');
  assert.equal(formatMoney(12345, 'JMD'), '$123.45');
  assert.equal(formatMoney(5000, 'JPY'), '¥5,000');
  assert.equal(formatMoney(12345, 'KWD').replace(/\s/g, ' '), 'KWD 12.345');
  assert.equal(formatMoney(1999, 'GBP'), '£19.99');
  assert.equal(parseMoney('1,234.56', 'USD'), 123456);
  assert.equal(parseMoney('5000', 'JPY'), 5000);
  assert.equal(parseMoney('1.5', 'KWD'), 1500);
  assert.equal(parseMoney('', 'USD'), null);
  assert.equal(moneyInput(5000, 'JPY'), '5000');
  assert.equal(moneyInput(150, 'USD'), '1.50');
});

test('Phone numbers turn into WhatsApp numbers the local way', () => {
  assert.equal(intlPhone('876 555 1234', '1'), '18765551234');
  assert.equal(intlPhone('(212) 555-0100', '1'), '12125550100');
  assert.equal(intlPhone('07700 900123', '44'), '447700900123');
  assert.equal(intlPhone('+234 803 123 4567', '1'), '2348031234567');
  assert.equal(intlPhone('0044 7700 900123', '1'), '447700900123');
  assert.equal(intlPhone('555 1234', '1'), null);
  assert.equal(intlPhone('', '1'), null);
});

test('After hours uses the company\'s own time zone and hours', () => {
  const ny = Date.UTC(2026, 11, 14, 15, 0); // Monday 10 AM New York
  assert.equal(isAfterHours(company, ny), false);
  assert.equal(isAfterHours(company, ny + 9 * HOUR), true); // 7 PM
  assert.equal(isAfterHours({ ...company, timezone: 'Asia/Tokyo' }, ny), true); // midnight in Tokyo
  assert.equal(isAfterHours({ ...company, weekends_after_hours: 1 }, ny - 2 * DAY), true); // Saturday
  assert.equal(localParts('America/Jamaica', ny).date, '2026-12-14');
});

test('Prices from the boss are checked; bad prices are refused', () => {
  assert.throws(() => cleanPrices({ base: { impound: -5 } }), /zero or more/);
  assert.throws(() => cleanPrices({ base: { impound: 1.5 } }), /zero or more/);
  const p = cleanPrices({ base: { impound: 100, crash: 200 }, extras: [{ label: 'Dolly', amount: 50 }, { label: '' }, { code: 'winching', label: 'Winch', amount: 70 }] });
  assert.deepEqual(p.extras.map((e) => e.code), ['x_dolly', 'winching']);
});

test('GPS distance: Kingston to Spanish Town is about 13 km in a straight line', () => {
  const d = straightDistance({ lat: 18.0179, lng: -76.8099 }, { lat: 17.9911, lng: -76.9574 }, 'km');
  assert.ok(d > 15 && d < 17, String(d));
});

test('Changing prices doesn\'t change the bill of a job already made', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client);
  const r = await call(env, 'PUT', '/api/company/prices', { client, body: { prices: { ...prices, base: { impound: 99900, crash: 1 } } } });
  assert.equal(r.status, 200);
  const old = (await call(env, 'GET', `/api/jobs/${j.id}`, { client })).data.job;
  assert.equal(old.bill.total, 15000);
  const fresh = await makeJob(env, client);
  assert.equal(fresh.bill.total, 99900);
  const me = (await call(env, 'GET', '/api/me', { client })).data;
  assert.equal(me.company.prices_set, 1);
});

test('Storage in our yard adds up by itself day by day, and the dashboard and yard list show it', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const j = await makeJob(env, client);
  await sync(env, client, { kind: 'job.dropoff', data: { id: j.id, place_id: me.places[0].id } });
  const at = async () => (await call(env, 'GET', '/api/yard', { client })).data;
  assert.equal((await at()).storage, 3500);
  env.__now += 5 * DAY + HOUR;
  const y = await at();
  assert.equal(y.storage, 6 * 3500);
  assert.equal(y.groups[0].jobs[0].days_held, 6);
  assert.equal(y.owed, 15000 + 6 * 3500);
  const dash = (await call(env, 'GET', '/api/dashboard', { client })).data;
  assert.equal(dash.held.storage, 6 * 3500);
  assert.equal(dash.owed.total, 15000 + 6 * 3500);
});

test('Currency can\'t change once a receipt exists', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  assert.equal((await call(env, 'PATCH', '/api/company', { client, body: { currency: 'JMD' } })).status, 200);
  const j = await makeJob(env, client);
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 100 } });
  const r = await call(env, 'PATCH', '/api/company', { client, body: { currency: 'USD' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Currency/);
});

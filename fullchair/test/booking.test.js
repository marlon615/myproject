import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, services, setWorker, HOUR } from './helpers.js';

const MON = '2026-12-14';
const TUE = '2026-12-15';
const SUN = '2026-12-20';

async function scene(over = {}) {
  const env = makeEnv();
  const { client, worker } = await signup(env, over);
  const list = await services(env, client);
  const cut = list.find((s) => s.name === 'Haircut'); // 45 min
  const beard = list.find((s) => s.name === 'Beard trim'); // 20 min
  return { env, client, worker, cut, beard, slug: worker.slug };
}

const book = (env, slug, body, ip = '10.9.9.9') => call(env, 'POST', `/api/public/${slug}/book`, { client: { ip }, body: { name: 'Client One', phone: '8765550101', ...body } });

test('booking page shows the menu and only free times', async () => {
  const { env, slug, cut } = await scene();
  const p = await call(env, 'GET', `/api/public/${slug}`);
  assert.equal(p.status, 200);
  assert.equal(p.data.worker.open, true);
  assert.ok(p.data.services.length >= 3);
  assert.equal(p.data.services[0].password_hash, undefined);
  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${TUE}&services=${cut.id}`);
  assert.equal(s.status, 200);
  assert.equal(s.data.slots[0], 540);
  assert.equal(s.data.slots.at(-1), 1080 - 45);
});

test('closed days, past days and days beyond the booking window have no times', async () => {
  const { env, slug, cut } = await scene();
  const sun = await call(env, 'GET', `/api/public/${slug}/slots?date=${SUN}&services=${cut.id}`);
  assert.deepEqual(sun.data.slots, []);
  const past = await call(env, 'GET', `/api/public/${slug}/slots?date=2026-12-13&services=${cut.id}`);
  assert.deepEqual(past.data.slots, []);
  const far = await call(env, 'GET', `/api/public/${slug}/slots?date=2027-03-01&services=${cut.id}`);
  assert.deepEqual(far.data.slots, []);
  const days = await call(env, 'GET', `/api/public/${slug}/days?services=${cut.id}`);
  assert.equal(days.data.days.find((d) => d.date === SUN).open, false);
  assert.equal(days.data.days.find((d) => d.date === TUE).open, true);
});

test('same-day booking respects the notice time', async () => {
  const { env, slug, cut } = await scene();
  // It's 8:00 AM with 60 minutes notice: first time today is 9:00.
  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${MON}&services=${cut.id}`);
  assert.equal(s.data.slots[0], 540);
  env.__now += 3 * HOUR + 10 * 60000; // 11:10 AM -> earliest 12:10 -> next grid slot 12:15
  const s2 = await call(env, 'GET', `/api/public/${slug}/slots?date=${MON}&services=${cut.id}`);
  assert.equal(s2.data.slots[0], 735);
});

test('a client books and it lands in the worker app instantly', async () => {
  const { env, slug, cut, client } = await scene();
  const r = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 600 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.booking.time_text, '10:00 AM');
  assert.match(r.data.booking.manage_url, /\/c\/[a-f0-9]{32}$/);
  const list = await call(env, 'GET', `/api/appointments?from=${TUE}&to=${TUE}`, { client });
  assert.equal(list.data.appointments.length, 1);
  const a = list.data.appointments[0];
  assert.equal(a.client_name, 'Client One');
  assert.equal(a.client_phone, '18765550101');
  assert.equal(a.source, 'link');
  assert.equal(a.end_min, 645);
});

test('nobody can book over another client, including the breathing space', async () => {
  const { env, slug, cut } = await scene();
  assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 600 })).status, 201);
  const same = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 600, phone: '8765550102' });
  assert.equal(same.status, 409);
  assert.equal(same.data.code, 'slot_taken');
  const inBuffer = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 645, phone: '8765550103' });
  assert.equal(inBuffer.status, 409); // 10:45 is inside the 10 minutes after the 10:00-10:45 client
  const after = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 660, phone: '8765550104' });
  assert.equal(after.status, 201);
  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${TUE}&services=${cut.id}`);
  for (const m of s.data.slots) assert.ok(m + 45 + 10 <= 600 || m >= 645 + 10, `slot ${m} overlaps`);
});

test('two clients racing for the same time: only one gets it', async () => {
  const { env, slug, cut } = await scene();
  const [a, b] = await Promise.all([
    book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720 }, '10.0.1.1'),
    book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720, phone: '8765550199' }, '10.0.1.2'),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const rows = env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE date = ? AND status = 'booked'`).get(TUE);
  assert.equal(rows.n, 1);
});

test('the race is also safe inside the database insert itself', async () => {
  const { env, worker, cut } = await scene();
  const { createBooking, findOrCreateClient } = await import('../src/lib/booking.js');
  const w = env.DB.raw.prepare('SELECT * FROM workers WHERE id = ?').get(worker.id);
  const c1 = await findOrCreateClient(env, w.id, { name: 'A', phone: '18765550001' });
  const c2 = await findOrCreateClient(env, w.id, { name: 'B', phone: '18765550002' });
  // Manual + force skips the free-time check, so only the atomic insert stands between them.
  await createBooking(env, w, { clientId: c1.id, serviceIds: [cut.id], date: TUE, start_min: 600, mode: 'manual', force: true });
  await assert.rejects(createBooking(env, w, { clientId: c2.id, serviceIds: [cut.id], date: TUE, start_min: 620, mode: 'manual', force: true }), (e) => e.status === 409);
  const svc = env.DB.raw.prepare('SELECT COUNT(*) AS n FROM appointment_services').get();
  assert.equal(svc.n, 1); // the failed booking left nothing behind
});

test('cannot book outside working hours, on a break, or at an odd time', async () => {
  const { env, slug, cut, client } = await scene();
  const tooLate = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 1050 });
  assert.equal(tooLate.status, 409);
  const early = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 480 });
  assert.equal(early.status, 409);
  const offGrid = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 547 });
  assert.equal(offGrid.status, 409);
  // Add a lunch break on Tuesdays 12-1.
  const hours = (await call(env, 'GET', '/api/hours', { client })).data;
  const put = await call(env, 'PUT', '/api/hours', { client, body: { hours: hours.hours, breaks: [{ weekday: 2, start_min: 720, end_min: 780, label: 'Lunch' }] } });
  assert.equal(put.status, 200);
  const lunch = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720 });
  assert.equal(lunch.status, 409);
  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${TUE}&services=${cut.id}`);
  for (const m of s.data.slots) assert.ok(m + 45 <= 720 || m >= 780);
  const sunday = await book(env, slug, { service_ids: [cut.id], date: SUN, start_min: 600 });
  assert.equal(sunday.status, 409);
});

test('time off removes the day from the booking page', async () => {
  const { env, slug, cut, client } = await scene();
  const r = await call(env, 'POST', '/api/time-off', { client, body: { date: TUE, note: 'Holiday' } });
  assert.equal(r.status, 201);
  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${TUE}&services=${cut.id}`);
  assert.deepEqual(s.data.slots, []);
});

test('combined services book as one longer slot', async () => {
  const { env, slug, cut, beard, client } = await scene();
  const r = await book(env, slug, { service_ids: [cut.id, beard.id], date: TUE, start_min: 540 });
  assert.equal(r.status, 201);
  assert.equal(r.data.booking.end_min - r.data.booking.start_min, 65);
  assert.equal(r.data.booking.total_cents, cut.price_cents + beard.price_cents);
  const a = (await call(env, 'GET', `/api/appointments?from=${TUE}&to=${TUE}`, { client })).data.appointments[0];
  assert.deepEqual(a.services.map((s) => s.name), ['Haircut', 'Beard trim']);

  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${TUE}&services=${cut.id},${beard.id}`);
  assert.equal(s.data.slots.at(-1), 1080 - 65 - ((1080 - 65 - 540) % 15));
  assert.ok(s.data.slots.every((m) => m >= 540 + 65 + 10));
});

test('hair 2 hours plus makeup books as one 3-hour slot', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env, { trade: 'hair_makeup' });
  const add = (name, duration_min) => call(env, 'POST', '/api/services', { client, body: { name, duration_min, price_cents: 500000 } });
  const hair = (await add('Hair', 120)).data.service;
  const makeup = (await add('Makeup', 60)).data.service;
  const r = await book(env, worker.slug, { service_ids: [hair.id, makeup.id], date: TUE, start_min: 600 });
  assert.equal(r.status, 201);
  assert.equal(r.data.booking.end_min, 780);
  const s = await call(env, 'GET', `/api/public/${worker.slug}/slots?date=${TUE}&services=${hair.id}`);
  for (const m of s.data.slots) assert.ok(m + 120 + 10 <= 600 || m >= 790);
});

test('the worker sets the breathing space and slots move with it', async () => {
  const { env, slug, cut, client } = await scene();
  assert.equal((await call(env, 'PATCH', '/api/me', { client, body: { buffer_min: 30 } })).status, 200);
  await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 600 });
  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${TUE}&services=${cut.id}`);
  assert.ok(!s.data.slots.includes(660));
  assert.ok(s.data.slots.includes(675)); // 10:45 + 30 min
  assert.ok(!s.data.slots.includes(525 + 15));
  const bad = await call(env, 'PATCH', '/api/me', { client, body: { buffer_min: 500 } });
  assert.equal(bad.status, 400);
});

test('worker adds a walk-in by hand; outside hours needs a confirm; never over a client', async () => {
  const { env, slug, cut, client } = await scene();
  await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 600 });
  const walkIn = await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Walk In', service_ids: [cut.id], date: TUE, start_min: 700 } });
  assert.equal(walkIn.status, 201);
  assert.equal(walkIn.data.appointment.source, 'manual');
  const late = await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Late', service_ids: [cut.id], date: TUE, start_min: 1110 } });
  assert.equal(late.status, 409);
  assert.equal(late.data.code, 'outside_hours');
  const forced = await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Late', service_ids: [cut.id], date: TUE, start_min: 1110, force: true } });
  assert.equal(forced.status, 201);
  const over = await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Over', service_ids: [cut.id], date: TUE, start_min: 610, force: true } });
  assert.equal(over.status, 409);
  assert.equal(over.data.code, 'slot_taken');
});

test('status buttons: arrived, done, no-show, and a cancelled booking cannot come back over someone', async () => {
  const { env, slug, cut, client } = await scene();
  const a = (await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 600 })).data.booking;
  const list = (await call(env, 'GET', `/api/appointments?from=${TUE}&to=${TUE}`, { client })).data.appointments;
  const id = list[0].id;
  assert.equal(list[0].can_finish, false);
  // Not before the visit starts: Done and No-show wait for the start time.
  const early = await call(env, 'POST', `/api/appointments/${id}/status`, { client, body: { status: 'done' } });
  assert.equal(early.status, 409);
  assert.equal(early.data.code, 'too_early');
  assert.equal((await call(env, 'POST', `/api/appointments/${id}/status`, { client, body: { status: 'no_show' } })).status, 409);
  env.__now += 26 * HOUR; // Tuesday 10:00, the start time
  assert.equal((await call(env, 'POST', `/api/appointments/${id}/status`, { client, body: { status: 'arrived' } })).data.appointment.status, 'arrived');
  const done = (await call(env, 'POST', `/api/appointments/${id}/status`, { client, body: { status: 'done' } })).data.appointment;
  assert.equal(done.status, 'done');
  assert.equal(done.can_finish, true);
  const badMove = await call(env, 'POST', `/api/appointments/${id}/status`, { client, body: { status: 'no_show' } });
  assert.equal(badMove.status, 400);
  // Cancel a second booking, let another client take its time, then try to put it back.
  const b = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720, phone: '8765550111' });
  assert.equal(b.status, 201);
  const bid = (await call(env, 'GET', `/api/appointments?from=${TUE}&to=${TUE}`, { client })).data.appointments.find((x) => x.start_min === 720).id;
  await call(env, 'POST', `/api/appointments/${bid}/status`, { client, body: { status: 'cancelled' } });
  assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720, phone: '8765550112' })).status, 201);
  const back = await call(env, 'POST', `/api/appointments/${bid}/status`, { client, body: { status: 'booked' } });
  assert.equal(back.status, 409);
  assert.ok(a && b);
});

test('a no-show frees the time for others', async () => {
  const { env, slug, cut, client } = await scene();
  await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 600 });
  const id = (await call(env, 'GET', `/api/appointments?from=${TUE}&to=${TUE}`, { client })).data.appointments[0].id;
  env.__now += 26 * HOUR + 15 * 60000; // 15 minutes after the start time
  assert.equal((await call(env, 'POST', `/api/appointments/${id}/status`, { client, body: { status: 'no_show' } })).status, 200);
  env.__now -= 26 * HOUR + 15 * 60000; // back to Monday morning to look at Tuesday's free times
  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${TUE}&services=${cut.id}`);
  assert.ok(s.data.slots.includes(600));
});

test('client cancels from their link, but only before the cancel cut-off', async () => {
  const { env, slug, cut } = await scene();
  const r = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 600 });
  const token = r.data.booking.token;
  const view = await call(env, 'GET', `/api/manage/${token}`);
  assert.equal(view.data.booking.can_cancel, true);
  const ics = await call(env, 'GET', `/api/manage/${token}/ics`);
  assert.match(ics.data, /BEGIN:VEVENT/);
  assert.match(ics.data, /DTSTART:20261215T150000Z/);
  // Second booking, then move the clock to 1 hour before it (cut-off is 3 hours).
  const r2 = await book(env, slug, { service_ids: [cut.id], date: MON, start_min: 720, phone: '8765550120' });
  env.__now += 3 * HOUR + 10 * 60000;
  const late = await call(env, 'POST', `/api/manage/${r2.data.booking.token}/cancel`, { body: {} });
  assert.equal(late.status, 409);
  assert.equal(late.data.code, 'too_late');
  const ok = await call(env, 'POST', `/api/manage/${token}/cancel`, { body: {} });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.booking.status, 'cancelled');
  const s = await call(env, 'GET', `/api/public/${slug}/slots?date=${TUE}&services=${cut.id}`);
  assert.ok(s.data.slots.includes(600));
  assert.equal((await call(env, 'GET', '/api/manage/not-a-token')).status, 404);
});

test('booking form checks: name, phone, honeypot, blocked numbers and too many bookings', async () => {
  const { env, slug, cut, client } = await scene();
  assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 540, name: '' })).status, 400);
  assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 540, phone: '12' })).status, 400);
  assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 540, website: 'spam.example' })).status, 400);
  assert.equal((await book(env, slug, { service_ids: [], date: TUE, start_min: 540 })).status, 400);
  for (const m of [540, 600, 660]) assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: m })).status, 201);
  const fourth = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720 });
  assert.equal(fourth.status, 409);
  assert.equal(fourth.data.code, 'too_many');
  const c = await call(env, 'POST', '/api/clients', { client, body: { name: 'Nuisance', phone: '8765550666', relation: 'blocked' } });
  assert.equal(c.status, 201);
  const blocked = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 900, phone: '8765550666' });
  assert.equal(blocked.status, 403);
});

test('booking link closes when the worker pauses bookings or a service is switched off', async () => {
  const { env, slug, cut, client } = await scene();
  await call(env, 'PATCH', `/api/services/${cut.id}`, { client, body: { active: false } });
  assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 540 })).status, 400);
  await call(env, 'PATCH', '/api/me', { client, body: { accepting_bookings: false } });
  const p = await call(env, 'GET', `/api/public/${slug}`);
  assert.equal(p.data.worker.open, false);
  assert.deepEqual(p.data.services, []);
  assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 540 })).status, 403);
  assert.equal((await call(env, 'GET', '/api/public/no-such-shop')).status, 404);
});

test('workers cannot see or touch each other\'s data', async () => {
  const env = makeEnv();
  const a = await signup(env);
  const b = await signup(env);
  const cutA = (await services(env, a.client))[0];
  const r = await book(env, a.worker.slug, { service_ids: [cutA.id], date: TUE, start_min: 600 });
  assert.equal(r.status, 201);
  const idA = (await call(env, 'GET', `/api/appointments?from=${TUE}&to=${TUE}`, { client: a.client })).data.appointments[0].id;
  assert.equal((await call(env, 'GET', `/api/appointments/${idA}`, { client: b.client })).status, 404);
  assert.equal((await call(env, 'POST', `/api/appointments/${idA}/pay`, { client: b.client, body: {} })).status, 404);
  assert.equal((await call(env, 'PATCH', `/api/services/${cutA.id}`, { client: b.client, body: { name: 'x' } })).status, 404);
  assert.equal((await call(env, 'GET', `/api/clients`, { client: b.client })).data.clients.length, 0);
  // B cannot book A's service through B's link.
  assert.equal((await book(env, b.worker.slug, { service_ids: [cutA.id], date: TUE, start_min: 600 })).status, 400);

});

test('a booking that fails leaves no empty client card behind', async () => {
  const { env, slug, cut, client, worker } = await scene();
  assert.equal((await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720 })).status, 201);
  const lost = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720, name: 'Second Person', phone: '8765550177' }, '10.0.2.2');
  assert.equal(lost.status, 409);
  const late = await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Late', service_ids: [cut.id], date: TUE, start_min: 1110 } });
  assert.equal(late.data.code, 'outside_hours');
  const forced = await call(env, 'POST', '/api/appointments', { client, body: { client_name: 'Late', service_ids: [cut.id], date: TUE, start_min: 1110, force: true } });
  assert.equal(forced.status, 201);
  const names = env.DB.raw.prepare('SELECT name FROM clients WHERE worker_id = ? ORDER BY name').all(worker.id).map((r) => r.name);
  assert.deepEqual(names, ['Client One', 'Late']);
  // An existing client who fails to book again keeps their card and history.
  const again = await book(env, slug, { service_ids: [cut.id], date: TUE, start_min: 720 });
  assert.equal(again.status, 409);
  assert.ok(env.DB.raw.prepare(`SELECT 1 FROM clients WHERE worker_id = ? AND name = 'Client One'`).get(worker.id));
});

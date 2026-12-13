import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, services, setWorker, HOUR, DAY } from './helpers.js';

const MON = '2026-12-14';
const TUE = '2026-12-15';

async function scene() {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  setWorker(env, worker.id, { paid_until: '2027-12-31' });
  const [cut] = await services(env, client); // Haircut US$2,000
  const add = async (date, start_min, name, phone) => (await call(env, 'POST', '/api/appointments', { client, body: { client_name: name, client_phone: phone, service_ids: [cut.id], date, start_min } })).data.appointment;
  return { env, client, worker, cut, add };
}

test('mark paid in cash or transfer, partly or in full', async () => {
  const { env, client, add } = await scene();
  const a = await add(MON, 600, 'Ana', '8765550201');
  assert.equal(a.total_cents, 200000);
  const part = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { amount_cents: 50000, method: 'cash' } });
  assert.equal(part.status, 200);
  assert.equal(part.data.appointment.paid_cents, 50000);
  assert.equal(part.data.appointment.owed_cents, 150000);
  const rest = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'transfer', mark_done: true } });
  assert.equal(rest.data.payment.amount_cents, 150000);
  assert.equal(rest.data.appointment.paid_cents, 200000);
  // Paid before the 10:00 start: paying early is fine, but the visit is not done yet.
  assert.equal(rest.data.appointment.status, 'booked');
  assert.equal(rest.data.appointment.receipt_ready, true);
  env.__now += 2 * HOUR + 45 * 60000; // 10:45, the visit is over
  assert.equal((await call(env, 'POST', `/api/appointments/${a.id}/status`, { client, body: { status: 'done' } })).data.appointment.status, 'done');
  const again = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash' } });
  assert.equal(again.status, 400);
  const cheque = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cheque', amount_cents: 1 } });
  assert.equal(cheque.status, 400);
});

test('card is recorded like cash and transfer (the worker\'s own card machine; FullChair takes no card)', async () => {
  const { env, client, add } = await scene();
  const a = await add(MON, 600, 'Kai', '8765550211');
  const r = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'card', mark_done: true } });
  assert.equal(r.status, 200);
  assert.equal(r.data.payment.method, 'card');
  assert.equal(r.data.appointment.paid_cents, 200000);
  const b = await add(MON, 720, 'Lee', '8765550212');
  await call(env, 'POST', `/api/appointments/${b.id}/pay`, { client, body: { method: 'cash', amount_cents: 50000 } });
  await call(env, 'POST', `/api/appointments/${b.id}/pay`, { client, body: { method: 'card' } });
  const m = (await call(env, 'GET', `/api/money?date=${MON}`, { client })).data;
  assert.deepEqual(m.week.by_method, { cash: 50000, transfer: 0, card: 350000, cashapp: 0, zelle: 0 });
  assert.ok(m.recent.some((p) => p.method === 'card'));
  // The database itself only accepts the five methods.
  assert.throws(() => env.DB.raw.prepare(`INSERT INTO payments (id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date) VALUES ('x', ?, ?, 'c', 1, 'crypto', 0, ?)`).run(r.data.appointment.worker_id, a.id, MON), /CHECK/);
});

test('cannot overpay or pay for a cancelled booking; a payment can be undone', async () => {
  const { env, client, add } = await scene();
  const a = await add(MON, 600, 'Ben', '8765550202');
  assert.equal((await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { amount_cents: 999999, method: 'cash' } })).status, 400);
  const p = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash' } });
  const undo = await call(env, 'DELETE', `/api/payments/${p.data.payment.id}`, { client });
  assert.equal(undo.status, 200);
  const after = await call(env, 'GET', `/api/appointments/${a.id}`, { client });
  assert.equal(after.data.appointment.paid_cents, 0);
  const b = await add(MON, 720, 'Cy', '8765550203');
  await call(env, 'POST', `/api/appointments/${b.id}/status`, { client, body: { status: 'cancelled' } });
  assert.equal((await call(env, 'POST', `/api/appointments/${b.id}/pay`, { client, body: { method: 'cash' } })).status, 400);
});

test('who owes: arrived or done visits not fully paid, grouped by client', async () => {
  const { env, client, add } = await scene();
  const a = await add(MON, 540, 'Dee', '8765550204');
  const b = await add(MON, 660, 'Dee', '8765550204');
  const c = await add(MON, 780, 'Eli', '8765550205');
  const d = await add(MON, 900, 'Fay', '8765550206'); // still booked: not owing yet
  env.__now += 12 * HOUR; // Monday evening, after all four visits
  for (const x of [a, b, c]) await call(env, 'POST', `/api/appointments/${x.id}/status`, { client, body: { status: 'done' } });
  await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { amount_cents: 120000, method: 'cash' } });
  await call(env, 'POST', `/api/appointments/${c.id}/pay`, { client, body: { method: 'transfer' } });
  const m = (await call(env, 'GET', '/api/money', { client })).data;
  assert.equal(m.owing.total_cents, 80000 + 200000);
  assert.equal(m.owing.clients.length, 1);
  assert.equal(m.owing.clients[0].client_name, 'Dee');
  assert.equal(m.owing.clients[0].visits.length, 2);
  assert.ok(d);
  const dee = (await call(env, 'GET', '/api/clients', { client })).data.clients.find((x) => x.name === 'Dee');
  assert.equal(dee.owed_cents, 280000);
});

test('daily and weekly totals of money made, split by cash, transfer and card', async () => {
  const { env, client, add } = await scene();
  const a = await add(MON, 540, 'Gus', '8765550207');
  const b = await add(MON, 660, 'Hal', '8765550208');
  await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash' } });
  await call(env, 'POST', `/api/appointments/${b.id}/pay`, { client, body: { method: 'transfer', amount_cents: 150000 } });
  env.__now += DAY;
  const c = await add(TUE, 600, 'Ivy', '8765550209');
  await call(env, 'POST', `/api/appointments/${c.id}/pay`, { client, body: { method: 'cash' } });
  const m = (await call(env, 'GET', '/api/money', { client })).data;
  assert.equal(m.date, TUE);
  assert.equal(m.today.total_cents, 200000);
  assert.equal(m.week.total_cents, 550000);
  assert.equal(m.week.from, MON);
  assert.deepEqual(m.week.by_method, { cash: 400000, transfer: 150000, card: 0, cashapp: 0, zelle: 0 });
  assert.equal(m.week.days[0].total_cents, 350000);
  assert.equal(m.week.days[1].total_cents, 200000);
  assert.equal(m.month.total_cents, 550000);
  const monday = (await call(env, 'GET', `/api/money?date=${MON}`, { client })).data;
  assert.equal(monday.today.total_cents, 350000);
  // Next Monday starts a new week.
  env.__now += 6 * DAY;
  const next = (await call(env, 'GET', '/api/money', { client })).data;
  assert.equal(next.week.total_cents, 0);
  assert.equal(next.month.total_cents, 550000);
});

test('Today screen: order, who is next, minutes until them, and totals', async () => {
  const { env, client, add } = await scene();
  const late = await add(MON, 900, 'Late One', '8765550210');
  const early = await add(MON, 600, 'Early One', '8765550211');
  await add('2026-12-15', 600, 'Tomorrow One', '8765550212');
  env.__now += HOUR; // 9:00 AM
  const t = (await call(env, 'GET', '/api/today', { client })).data;
  assert.equal(t.date, MON);
  assert.deepEqual(t.appointments.map((a) => a.client_name), ['Early One', 'Late One']);
  assert.equal(t.next.id, early.id);
  assert.equal(t.next.minutes_until, 60);
  assert.equal(t.tomorrow.length, 1);
  assert.equal(t.reminders_to_send, 1);
  assert.match(t.tomorrow[0].reminder_link, /^https:\/\/wa\.me\/18765550212\?text=/);
  assert.match(decodeURIComponent(t.tomorrow[0].reminder_link), /tomorrow at 10:00 AM/);
  await call(env, 'POST', `/api/appointments/${early.id}/status`, { client, body: { status: 'arrived' } });
  const t2 = (await call(env, 'GET', '/api/today', { client })).data;
  assert.equal(t2.in_chair, early.id);
  assert.equal(t2.next.id, late.id);
  env.__now += 6 * HOUR + 15 * 60000; // 3:15 PM
  await call(env, 'POST', `/api/appointments/${early.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  await call(env, 'POST', `/api/appointments/${late.id}/status`, { client, body: { status: 'no_show' } });
  const t3 = (await call(env, 'GET', '/api/today', { client })).data;
  assert.equal(t3.totals.done, 1);
  assert.equal(t3.totals.no_shows, 1);
  assert.equal(t3.totals.paid_today_cents, 200000);
  assert.equal(t3.next, null);
});

test('worker dashboard: bookings, money, clients, no-shows and busiest days', async () => {
  const { env, client, add } = await scene();
  // Two Mondays and one Tuesday of work.
  const a = await add(MON, 540, 'Jo', '8765550213');
  const b = await add(MON, 660, 'Kai', '8765550214');
  const c = await add('2026-12-15', 540, 'Jo', '8765550213');
  env.__now += 12 * HOUR; // Monday evening
  await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  await call(env, 'POST', `/api/appointments/${b.id}/status`, { client, body: { status: 'no_show' } });
  env.__now += 7 * DAY;
  await call(env, 'POST', `/api/appointments/${c.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  const d = await add('2026-12-21', 600, 'Lu', '8765550215');
  await call(env, 'POST', `/api/appointments/${d.id}/status`, { client, body: { status: 'done' } });
  const s = (await call(env, 'GET', '/api/stats?days=30', { client })).data;
  assert.equal(s.bookings, 4);
  assert.equal(s.counts.done, 3);
  assert.equal(s.counts.no_show, 1);
  assert.equal(s.no_show_rate, 25);
  assert.equal(s.revenue_cents, 400000);
  assert.equal(s.total_clients, 3);
  assert.equal(s.busiest_days[0].name, 'Monday');
  assert.equal(s.busiest_days[0].bookings, 3);
  assert.equal(s.sources.manual, 4);
  assert.equal(s.top_services[0].name, 'Haircut');
  assert.equal((await call(env, 'GET', '/api/stats?days=2', { client })).status, 400);
});

test('client card: visits, what they had, what they paid, what they owe, notes', async () => {
  const { env, client, add } = await scene();
  const a = await add(MON, 540, 'Mo', '8765550216');
  env.__now += 2 * HOUR; // 10:00, after the 9:00 start
  await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash', amount_cents: 150000, mark_done: true } });
  const id = a.client_id;
  const upd = await call(env, 'PATCH', `/api/clients/${id}`, { client, body: { notes: 'Low fade, number 1 on the sides' } });
  assert.equal(upd.status, 200);
  const c = (await call(env, 'GET', `/api/clients/${id}`, { client })).data;
  assert.equal(c.client.notes, 'Low fade, number 1 on the sides');
  assert.equal(c.totals.visits, 1);
  assert.equal(c.totals.spent_cents, 150000);
  assert.equal(c.totals.owed_cents, 50000);
  assert.equal(c.visits[0].services[0].name, 'Haircut');
  assert.equal(c.whatsapp_link, 'https://wa.me/18765550216');
  const search = (await call(env, 'GET', '/api/clients?q=mo', { client })).data.clients;
  assert.equal(search.length, 1);
  const byPhone = (await call(env, 'GET', '/api/clients?q=550216', { client })).data.clients;
  assert.equal(byPhone.length, 1);
  const dup = await call(env, 'POST', '/api/clients', { client, body: { name: 'Other', phone: '8765550216' } });
  assert.equal(dup.status, 409);
});

test('Cash App and Zelle are recorded like cash, and show on the receipt', async () => {
  const { env, client, add } = await scene();
  const a = await add(MON, 600, 'Zed', '2125550301');
  const b = await add(MON, 720, 'Cass', '2125550302');
  const z = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'zelle' } });
  assert.equal(z.status, 200);
  assert.equal(z.data.payment.method, 'zelle');
  await call(env, 'POST', `/api/appointments/${b.id}/pay`, { client, body: { method: 'cashapp', amount_cents: 100000 } });
  await call(env, 'POST', `/api/appointments/${b.id}/pay`, { client, body: { method: 'cash' } });
  const m = (await call(env, 'GET', `/api/money?date=${MON}`, { client })).data;
  assert.deepEqual(m.week.by_method, { cash: 100000, transfer: 0, card: 0, cashapp: 100000, zelle: 200000 });
  const r = (await call(env, 'GET', `/api/appointments/${b.id}/receipt`, { client })).data.receipt;
  assert.match(r.text, /by Cash App and cash/);
  assert.equal((await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'venmo', amount_cents: 1 } })).status, 400);
});

test('a visit counts as done only from its start time; paying early is fine', async () => {
  const { env, client, add } = await scene(); // Monday 8:00 AM
  const a = await add(TUE, 600, 'Early Payer', '2125550303');
  const paid = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.appointment.paid_cents, 200000);
  assert.equal(paid.data.appointment.status, 'booked'); // not done before it starts
  assert.equal(paid.data.appointment.can_finish, false);
  assert.equal((await call(env, 'POST', `/api/appointments/${a.id}/status`, { client, body: { status: 'done' } })).data.code, 'too_early');
  // Even if a visit is marked done some other way, the counts ignore it until its start time.
  env.DB.raw.prepare(`UPDATE appointments SET status = 'done' WHERE id = ?`).run(a.id);
  const card = (await call(env, 'GET', `/api/clients/${a.client_id}`, { client })).data;
  assert.equal(card.totals.visits, 0);
  assert.equal((await call(env, 'GET', '/api/clients', { client })).data.clients.find((c) => c.id === a.client_id).visits, 0);
  env.__now += 26 * HOUR; // Tuesday 10:00
  assert.equal((await call(env, 'GET', `/api/clients/${a.client_id}`, { client })).data.totals.visits, 1);
});

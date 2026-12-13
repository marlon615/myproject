// Receipts: ready once a visit is Done and Paid, filled from the booking, one tap into the worker's own WhatsApp,
// and sent by itself through the WhatsApp API once the worker's number is connected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, services, scheduled, setWorker, HOUR, DAY } from './helpers.js';
import { receiptText, methodWords, receiptReady } from '../src/lib/receipt.js';

const MON = '2026-12-14';

function fakeMeta({ fail = false } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null });
    if (fail) return new Response(JSON.stringify({ error: { message: 'Template not approved yet' } }), { status: 400 });
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.' + calls.length }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetch };
}

async function scene(extra = {}) {
  const env = makeEnv(extra);
  // A shop outside the US (Jamaican dollars), which still works the same way.
  const { client, worker } = await signup(env, { business_name: 'Sharp Cuts Studio', country: 'JM', timezone: 'America/Jamaica', location: 'Shop 4, Main Road' });
  setWorker(env, worker.id, { paid_until: '2027-12-31' });
  env.__now += 12 * HOUR; // Monday 8 PM: every visit below has started
  const list = await services(env, client);
  const cut = list.find((s) => s.name === 'Haircut');
  const beard = list.find((s) => s.name === 'Beard trim');
  const add = async (start_min, name, phone, ids = [cut.id]) => (await call(env, 'POST', '/api/appointments', { client, body: { client_name: name, client_phone: phone, service_ids: ids, date: MON, start_min } })).data.appointment;
  const connect = () => env.DB.raw.prepare(`INSERT INTO channels (worker_id, kind, external_id, display, access_token, connected_at) VALUES (?, 'whatsapp', '1111', '+1 876', 'TOKEN', 0)`).run(worker.id);
  return { env, client, worker, cut, beard, add, connect };
}

test('receipt wording comes straight from the booking', () => {
  const w = { business_name: 'Sharp Cuts', slug: 'sharp-cuts', currency: 'JMD' };
  const a = {
    id: 'ab12cd34ef56', client_name: 'Tia Brown', date: '2026-12-14', start_min: 600, total_cents: 300000, paid_cents: 300000,
    services: [{ name: 'Haircut', price_cents: 200000 }, { name: 'Beard trim', price_cents: 100000 }],
  };
  const text = receiptText(w, a, [{ method: 'cash' }, { method: 'card' }], 'https://x.test');
  assert.equal(text, [
    'Receipt from Sharp Cuts',
    'No. AB12CD34',
    '',
    'Client: Tia Brown',
    'Date: Monday, December 14 at 10:00 AM',
    '',
    'Haircut: US$2,000',
    'Beard trim: US$1,000',
    'Total: US$3,000',
    'Paid: US$3,000 by cash and card',
    '',
    'Thank you for coming! Book your next visit: https://x.test/b/sharp-cuts',
  ].join('\n'));
  assert.equal(methodWords([{ method: 'transfer' }, { method: 'transfer' }]), 'transfer');
  assert.equal(methodWords([{ method: 'cash' }, { method: 'transfer' }, { method: 'card' }]), 'cash, transfer and card');
  assert.equal(receiptReady({ status: 'done', paid_cents: 1, total_cents: 2 }), false);
  assert.equal(receiptReady({ status: 'arrived', paid_cents: 2, total_cents: 2 }), true); // paid in full early is fine
  assert.equal(receiptReady({ status: 'cancelled', paid_cents: 2, total_cents: 2 }), false);
  assert.equal(receiptReady({ status: 'done', paid_cents: 2, total_cents: 2 }), true);
  // The shop address is on the receipt.
  const withAddress = receiptText({ ...w, location: '12 Main St, Brooklyn' }, a, [{ method: 'zelle' }], 'https://x.test');
  assert.match(withAddress, /^Receipt from Sharp Cuts\nNo\. AB12CD34\nAddress: 12 Main St, Brooklyn\n/);
  assert.match(withAddress, /by Zelle/);
});

test('Send receipt shows only once the visit is Done and Paid, and opens in the worker\'s own WhatsApp', async () => {
  const { env, client, cut, beard, add } = await scene();
  const a = await add(600, 'Tia Brown', '8765550401', [cut.id, beard.id]);
  assert.equal(a.receipt_ready, false);
  let r = (await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).data.receipt;
  assert.equal(r.ready, false);

  await call(env, 'POST', `/api/appointments/${a.id}/status`, { client, body: { status: 'done' } });
  const paid = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'card' } });
  assert.equal(paid.data.appointment.receipt_ready, true);

  r = (await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).data.receipt;
  assert.equal(r.ready, true);
  assert.match(r.text, /^Receipt from Sharp Cuts Studio\n/);
  assert.match(r.text, /Client: Tia Brown/);
  assert.match(r.text, /Haircut: US\$2,000\nBeard trim: US\$1,000\nTotal: US\$3,000\nPaid: US\$3,000 by card/);
  assert.match(r.text, /Date: Monday, December 14 at 10:00 AM/);
  assert.match(r.text, /Address: Shop 4, Main Road/);
  assert.ok(r.whatsapp_link.startsWith('https://wa.me/18765550401?text='));
  assert.equal(decodeURIComponent(r.whatsapp_link.split('?text=')[1]), r.text);
  // Send by text: the phone's own Messages app with the same receipt.
  assert.ok(r.sms_link.startsWith('sms:+18765550401?&body='));
  assert.equal(decodeURIComponent(r.sms_link.split('&body=')[1]), r.text);
  assert.equal(r.can_send_from_app, false);
  assert.equal(r.auto, false);
  assert.equal(r.sent_at, null);

  // Sending from FullChair needs the WhatsApp API.
  const send = await call(env, 'POST', `/api/appointments/${a.id}/receipt/send`, { client, body: {} });
  assert.equal(send.status, 409);
  assert.equal(send.data.code, 'whatsapp_not_connected');

  // Opening it in their own WhatsApp is noted, so it's never sent again automatically.
  assert.equal((await call(env, 'POST', `/api/appointments/${a.id}/receipt/opened`, { client, body: {} })).status, 200);
  r = (await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).data.receipt;
  assert.equal(r.sent_via, 'manual');
  assert.ok(r.sent_at);
});

test('paying in parts: the receipt waits for the last payment and lists every way they paid', async () => {
  const { env, client, add } = await scene();
  const a = await add(600, 'Uma', '8765550402');
  await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash', amount_cents: 50000, mark_done: true } });
  let r = (await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).data.receipt;
  assert.equal(r.ready, false);
  await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'transfer' } });
  r = (await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).data.receipt;
  assert.equal(r.ready, true);
  assert.match(r.text, /Paid: US\$2,000 by cash and transfer/);
});

test('with WhatsApp connected: the receipt goes by itself the moment the visit is Done and Paid, once', async () => {
  const meta = fakeMeta();
  const { env, client, worker, add, connect } = await scene({ __fetch: meta.fetch });
  connect();
  const a = await add(600, 'Val Green', '8765550403');
  await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  assert.equal(meta.calls.length, 1);
  const body = meta.calls[0].body;
  assert.equal(meta.calls[0].url, 'https://graph.facebook.com/v23.0/1111/messages');
  assert.equal(body.to, '18765550403');
  assert.equal(body.template.name, 'visit_receipt');
  assert.deepEqual(body.template.components[0].parameters.map((p) => p.text),
    ['Val', worker.business_name, 'Haircut', 'Monday, December 14 at 10:00 AM', 'US$2,000', 'US$2,000 by cash']);
  const r = (await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).data.receipt;
  assert.equal(r.sent_via, 'whatsapp_api');
  assert.equal(r.auto, true);
  // The cron never sends it a second time.
  const s = await scheduled(env);
  assert.equal(s.receipts.sent, 0);
  assert.equal(meta.calls.length, 1);
  // The worker can send it again on purpose.
  assert.equal((await call(env, 'POST', `/api/appointments/${a.id}/receipt/send`, { client, body: {} })).data.code, 'already_sent');
  assert.equal((await call(env, 'POST', `/api/appointments/${a.id}/receipt/send`, { client, body: { again: true } })).status, 200);
  assert.equal(meta.calls.length, 2);
});

test('Done after paying also sends it; never to partner, friend or family; off when the worker switches it off', async () => {
  const meta = fakeMeta();
  const { env, client, worker, add, connect } = await scene({ __fetch: meta.fetch });
  connect();
  const a = await add(600, 'Wes', '8765550404');
  await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'transfer' } });
  assert.equal(meta.calls.length, 0); // paid but not done yet
  await call(env, 'POST', `/api/appointments/${a.id}/status`, { client, body: { status: 'done' } });
  assert.equal(meta.calls.length, 1);

  const fam = await add(720, 'Xia', '8765550405');
  env.DB.raw.prepare(`UPDATE clients SET relation = 'family' WHERE id = ?`).run(fam.client_id);
  await call(env, 'POST', `/api/appointments/${fam.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  assert.equal(meta.calls.length, 1);

  const off = await call(env, 'PATCH', '/api/me', { client, body: { auto_receipts: false } });
  assert.equal(off.status, 200);
  assert.equal(off.data.worker.auto_receipts, 0);
  const b = await add(840, 'Yan', '8765550406');
  await call(env, 'POST', `/api/appointments/${b.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  assert.equal(meta.calls.length, 1);
  // The worker can still send that one from FullChair by tapping.
  assert.equal((await call(env, 'POST', `/api/appointments/${b.id}/receipt/send`, { client, body: {} })).status, 200);
  assert.equal(meta.calls.length, 2);
  assert.ok(worker);
});

test('a refused send never blocks Mark paid, and the cron tries again later', async () => {
  let fail = true;
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    if (fail) return new Response(JSON.stringify({ error: { message: 'Template not approved yet' } }), { status: 400 });
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.ok' }] }), { status: 200 });
  };
  const { env, client, add, connect } = await scene({ __fetch: fetch });
  connect();
  const a = await add(600, 'Zed', '8765550407');
  const paid = await call(env, 'POST', `/api/appointments/${a.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  assert.equal(paid.status, 200);
  assert.equal(calls.length, 1);
  let r = (await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).data.receipt;
  assert.equal(r.sent_at, null);
  fail = false;
  env.__now += HOUR;
  const s = await scheduled(env);
  assert.equal(s.receipts.sent, 1);
  r = (await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).data.receipt;
  assert.equal(r.sent_via, 'whatsapp_api');
  // Old visits are left alone: nothing is sent for a visit paid more than a day ago.
  const b = await add(720, 'Abe', '8765550408');
  fail = true;
  await call(env, 'POST', `/api/appointments/${b.id}/pay`, { client, body: { method: 'cash', mark_done: true } });
  fail = false;
  env.__now += 2 * DAY;
  assert.equal((await scheduled(env)).receipts.sent, 0);
});

test('a receipt belongs to its own worker only', async () => {
  const { env, client, add } = await scene();
  const a = await add(600, 'Bo', '8765550409');
  const other = await signup(env);
  assert.equal((await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client: other.client })).status, 404);
  assert.equal((await call(env, 'POST', `/api/appointments/${a.id}/receipt/opened`, { client: other.client, body: {} })).status, 404);
  assert.equal((await call(env, 'GET', `/api/appointments/${a.id}/receipt`, { client })).status, 200);
});

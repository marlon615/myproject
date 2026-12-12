import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, services, scheduled, setWorker, HOUR, DAY } from './helpers.js';
import { reminderText, whenWords, serviceNames } from '../src/lib/reminders.js';
import { rebookMessage } from '../src/lib/rebook.js';

const TUE = '2026-12-15';

function fakeMeta() {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.' + calls.length }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetch };
}

async function scene(extra = {}) {
  const env = makeEnv(extra);
  const { client, worker } = await signup(env);
  setWorker(env, worker.id, { paid_until: '2027-12-31' }); // paid up, so moving the clock forward never locks the account
  const [cut, , beard] = await services(env, client);
  const add = async (date, start_min, name, phone, ids = [cut.id]) => (await call(env, 'POST', '/api/appointments', { client, body: { client_name: name, client_phone: phone, service_ids: ids, date, start_min } })).data.appointment;
  return { env, client, worker, cut, beard, add };
}

test('reminder wording', () => {
  const w = { business_name: 'Sharp Cuts', timezone: 'America/Jamaica' };
  const now = Date.UTC(2026, 11, 14, 13);
  assert.equal(whenWords(w, '2026-12-14', now), 'today');
  assert.equal(whenWords(w, '2026-12-15', now), 'tomorrow');
  assert.equal(whenWords(w, '2026-12-18', now), 'on Friday, December 18');
  assert.equal(serviceNames([{ name: 'Hair' }, { name: 'Makeup' }, { name: 'Lashes' }]), 'Hair, Makeup and Lashes');
  const text = reminderText(w, { client_name: 'Tia Brown', services: [{ name: 'Haircut' }], date: '2026-12-15', start_min: 630, manage_token: 'abc' }, 'https://x.test', now);
  assert.equal(text, 'Hi Tia, this is a reminder from Sharp Cuts: your Haircut is tomorrow at 10:30 AM. Need to change it? https://x.test/c/abc');
});

test('without WhatsApp API: the worker taps Remind and marks it sent', async () => {
  const { env, client, add } = await scene();
  const a = await add(TUE, 600, 'Uma', '8765550301');
  const t = (await call(env, 'GET', '/api/today', { client })).data;
  assert.equal(t.reminders_to_send, 1);
  await call(env, 'POST', `/api/appointments/${a.id}/reminded`, { client, body: {} });
  assert.equal((await call(env, 'GET', '/api/today', { client })).data.reminders_to_send, 0);
  // The cron sends nothing for a worker with no WhatsApp connection.
  const r = await scheduled(env);
  assert.equal(r.reminders.checked, 0);
});

test('with WhatsApp connected: the cron sends each due reminder once', async () => {
  const meta = fakeMeta();
  const { env, worker, add } = await scene({ __fetch: meta.fetch });
  env.DB.raw.prepare(`INSERT INTO channels (worker_id, kind, external_id, display, access_token, connected_at) VALUES (?, 'whatsapp', '1111', '+1 876', 'TOKEN', 0)`).run(worker.id);
  await add(TUE, 600, 'Val Green', '8765550302');            // 26 hours away: not yet due (24h window)
  await add('2026-12-14', 900, 'Wes', '8765550303');         // today 3 PM: due
  const blocked = await add('2026-12-14', 960, 'Xia', '8765550304');
  env.DB.raw.prepare(`UPDATE clients SET relation = 'blocked' WHERE id = ?`).run(blocked.client_id);
  const r1 = await scheduled(env);
  assert.equal(r1.reminders.sent, 1);
  assert.equal(meta.calls.length, 1);
  const body = meta.calls[0].body;
  assert.equal(meta.calls[0].url, 'https://graph.facebook.com/v23.0/1111/messages');
  assert.equal(meta.calls[0].init.headers.authorization, 'Bearer TOKEN');
  assert.equal(body.type, 'template');
  assert.equal(body.to, '18765550303');
  assert.equal(body.template.name, 'appointment_reminder');
  assert.deepEqual(body.template.components[0].parameters.map((p) => p.text), ['Wes', worker.business_name, 'Haircut', 'Monday, December 14 at 3:00 PM']);
  const r2 = await scheduled(env);
  assert.equal(r2.reminders.sent, 0); // never twice
  env.__now += 3 * HOUR; // now 11 AM Monday: Tuesday 10 AM is within 24h
  const r3 = await scheduled(env);
  assert.equal(r3.reminders.sent, 1);
  assert.equal(meta.calls.at(-1).body.to, '18765550302');
});

test('a failed send is tried again on the next run; switched-off accounts send nothing', async () => {
  let fail = true;
  const sent = [];
  const fetch = async (url, init) => {
    if (fail) return new Response(JSON.stringify({ error: { message: 'Template not approved' } }), { status: 400 });
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ messages: [{ id: 'ok' }] }), { status: 200 });
  };
  const { env, worker, add } = await scene({ __fetch: fetch });
  env.DB.raw.prepare(`INSERT INTO channels (worker_id, kind, external_id, display, access_token, connected_at) VALUES (?, 'whatsapp', '2222', '', 'T', 0)`).run(worker.id);
  await add('2026-12-14', 900, 'Yan', '8765550305');
  const r1 = await scheduled(env);
  assert.equal(r1.reminders.sent, 0);
  assert.equal(r1.reminders.errors.length, 1);
  fail = false;
  assert.equal((await scheduled(env)).reminders.sent, 1);
  await add('2026-12-14', 1020, 'Zed', '8765550306');
  setWorker(env, worker.id, { status: 'off' });
  assert.equal((await scheduled(env)).reminders.sent, 0);
});

test('rebook nudge: regulars whose usual gap has passed, ready to send from WhatsApp in one tap', async () => {
  const { env, client, worker, add } = await scene();
  // Haircut rebooks every 3 weeks. Two visits make a regular.
  const v1 = await add('2026-12-14', 540, 'Ray Brown', '8765550310');
  const v2 = await add('2026-12-14', 660, 'One Timer', '8765550311');
  env.__now += 4 * HOUR; // noon: both visits have started
  await call(env, 'POST', `/api/appointments/${v1.id}/status`, { client, body: { status: 'done' } });
  await call(env, 'POST', `/api/appointments/${v2.id}/status`, { client, body: { status: 'done' } });
  env.__now += 7 * DAY;
  const v3 = await add('2026-12-21', 540, 'Ray Brown', '8765550310');
  await call(env, 'POST', `/api/appointments/${v3.id}/status`, { client, body: { status: 'done' } });
  assert.equal((await call(env, 'GET', '/api/rebook', { client })).data.nudges.length, 0); // too soon
  env.__now += 21 * DAY; // 3 weeks after the last visit
  const list = (await call(env, 'GET', '/api/rebook', { client })).data.nudges;
  assert.equal(list.length, 1);
  const n = list[0];
  assert.equal(n.client_name, 'Ray Brown');
  assert.equal(n.weeks, 3);
  assert.equal(n.message, rebookMessage(worker, { name: 'Ray Brown' }, 'Haircut', 3, `https://fullchair.test/b/${worker.slug}`));
  assert.match(n.message, /^Hi Ray, it's .* It's been 3 weeks since your last haircut\./);
  assert.ok(n.wa_link.startsWith('https://wa.me/18765550310?text=Hi%20Ray'));
  await call(env, 'POST', `/api/rebook/${n.client_id}/sent`, { client, body: {} });
  assert.equal((await call(env, 'GET', '/api/rebook', { client })).data.nudges.length, 0); // not twice for the same visit
  assert.equal((await call(env, 'GET', '/api/today', { client })).data.rebook_count, 0);
});

test('no rebook nudge for people already booked, or marked friend or family', async () => {
  const { env, client, add } = await scene();
  const visits = [];
  for (const start of [540, 660]) visits.push(await add('2026-12-14', start, 'Sam', '8765550320'));
  env.__now += 4 * HOUR; // noon: both visits have started
  for (const v of visits) await call(env, 'POST', `/api/appointments/${v.id}/status`, { client, body: { status: 'done' } });
  env.__now += 22 * DAY;
  assert.equal((await call(env, 'GET', '/api/rebook', { client })).data.nudges.length, 1);
  const future = await add('2027-01-08', 600, 'Sam', '8765550320');
  assert.equal((await call(env, 'GET', '/api/rebook', { client })).data.nudges.length, 0);
  await call(env, 'POST', `/api/appointments/${future.id}/status`, { client, body: { status: 'cancelled' } });
  assert.equal((await call(env, 'GET', '/api/rebook', { client })).data.nudges.length, 1);
  await call(env, 'PATCH', `/api/clients/${future.client_id}`, { client, body: { relation: 'family' } });
  assert.equal((await call(env, 'GET', '/api/rebook', { client })).data.nudges.length, 0);
});

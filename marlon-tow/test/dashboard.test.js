import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, sync, makeJob, addPeople, newId, DAY, HOUR } from './helpers.js';

test('Boss dashboard: tows today, held, money collected, money owed and each driver\'s jobs', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const dan = await addPeople(env, client, { name: 'Dan Driver', role: 'driver' });
  const sue = await addPeople(env, client, { name: 'Sue Driver', role: 'driver' });
  // Dan: an impound job, held in our yard, paid in part by card. Sue: a crash job still on the road.
  const a = await makeJob(env, dan.client, { plate: 'DAN 1' });
  await sync(env, dan.client, { kind: 'job.dropoff', data: { id: a.id, place_id: me.places[0].id } });
  await sync(env, dan.client, { kind: 'payment.create', data: { id: newId('p'), job_id: a.id, amount_minor: 10000, method: 'card' } });
  await makeJob(env, sue.client, { type: 'crash', plate: 'SUE 1' });
  // Yesterday's (Sunday's) paid job counts in the month, not today or this week (weeks start Monday).
  env.__now -= DAY;
  const old = await makeJob(env, client, { plate: 'OLD 1' });
  await sync(env, client, { kind: 'job.dropoff', data: { id: old.id, dropoff_location: 'Owner\'s house' } });
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: old.id, method: 'cash' } });
  env.__now += DAY;

  const d = (await call(env, 'GET', '/api/dashboard', { client })).data;
  assert.equal(d.today, '2026-12-14');
  assert.deepEqual(d.tows, { total: 2, impound: 1, crash: 1, on_the_road: 1 });
  assert.equal(d.held.total, 1);
  assert.equal(d.held.yard, 1);
  assert.equal(d.held.storage, 3500);
  assert.equal(d.collected.today.total, 10000);
  assert.equal(d.collected.week.total, 10000);
  assert.equal(d.collected.month.total, 10000 + 20000); // Sunday job gets the after-hours charge by default
  assert.equal(d.last7.at(-1).total, 10000);
  assert.equal(d.last7.at(-2).total, 20000);
  assert.equal(d.owed.total, 15000 + 3500 - 10000 + 20000);
  assert.equal(d.owed.count, 2);
  const byName = Object.fromEntries(d.drivers.map((x) => [x.name, x.jobs.length]));
  assert.equal(byName['Dan Driver'], 1);
  assert.equal(byName['Sue Driver'], 1);
  // Drivers can't see the boss dashboard or the money page.
  assert.equal((await call(env, 'GET', '/api/dashboard', { client: dan.client })).status, 403);
  assert.equal((await call(env, 'GET', '/api/money', { client: dan.client })).status, 403);
  // Drivers can see the yard.
  assert.equal((await call(env, 'GET', '/api/yard', { client: dan.client })).data.total, 1);
});

test('Money page: totals by payment method, void receipts left out, date range checked', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client);
  const [c1] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 4000, method: 'cash' } });
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 6000, method: 'transfer' } });
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 1000, method: 'cash' } });
  await call(env, 'POST', `/api/payments/${c1.payment.id}/void`, { client, body: { reason: 'Typo' } });
  const m = (await call(env, 'GET', '/api/money', { client })).data;
  assert.equal(m.total, 7000);
  assert.deepEqual(m.by_method, { transfer: 6000, cash: 1000 });
  assert.equal(m.receipts.length, 3);
  assert.equal(m.receipts.find((r) => r.id === c1.payment.id).void, true);
  assert.equal(m.owed.total, 15000 - 7000);
  assert.equal((await call(env, 'GET', '/api/money?from=2026-12-20&to=2026-12-01', { client })).status, 400);
  assert.equal((await call(env, 'GET', '/api/money?from=2026-11-01&to=2026-11-30', { client })).data.total, 0);
});

test('Dashboard days follow the company\'s own time zone (Jamaica)', async () => {
  const env = makeEnv();
  const { client } = await signup(env, { country: 'JM', timezone: 'America/Jamaica' });
  env.__now = Date.UTC(2026, 11, 15, 3, 0); // 10 PM Monday in Jamaica, already Tuesday in London
  await makeJob(env, client);
  const d = (await call(env, 'GET', '/api/dashboard', { client })).data;
  assert.equal(d.today, '2026-12-14');
  assert.equal(d.tows.total, 1);
  env.__now += 3 * HOUR; // 1 AM Tuesday in Jamaica
  assert.equal((await call(env, 'GET', '/api/dashboard', { client })).data.tows.total, 0);
});

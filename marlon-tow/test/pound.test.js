import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, sync, makeJob, newId, DAY, setRow } from './helpers.js';

async function setupPound(env) {
  const { client, me } = await signup(env);
  const add = await call(env, 'POST', '/api/places', { client, body: { kind: 'pound', name: 'City Pound', address: '1 Lot Rd', daily_fee_minor: 2000 } });
  assert.equal(add.status, 201);
  const link = await call(env, 'POST', `/api/places/${add.data.id}/link`, { client, body: {} });
  assert.match(link.data.link, /^https:\/\/tow\.test\/pound\/[a-f0-9]{48}$/);
  const token = link.data.link.split('/pound/')[1];
  const pound = { ip: '10.50.0.1' };
  assert.equal((await call(env, 'POST', '/api/pound/open', { client: pound, body: { token } })).status, 200);
  return { client, me, placeId: add.data.id, pound, token };
}

async function towToPound(env, client, placeId, data = {}) {
  const j = await makeJob(env, client, { plate: 'PX 4421', officer_name: 'Sgt Brown', owner_phone: '555-0100', ...data });
  const [d] = await sync(env, client, { kind: 'job.dropoff', data: { id: j.id, place_id: placeId } });
  assert.ok(d.ok, d.error);
  return d.job;
}

test('Pound link: open it once, see vehicles held there, find by receipt, job number or plate', async () => {
  const env = makeEnv();
  const { client, placeId, pound } = await setupPound(env);
  const j = await towToPound(env, client, placeId);
  const me = (await call(env, 'GET', '/api/pound/me', { client: pound })).data;
  assert.equal(me.place.name, 'City Pound');
  assert.equal(me.held.length, 1);
  assert.equal(me.held[0].plate, 'PX 4421');
  assert.equal(me.held[0].paid_in_full, false);
  assert.equal(me.held[0].owner_phone, undefined, 'pound does not see the owner\'s phone');
  const [p] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id } });
  for (const q of ['R-00001', 'r1', '1', 'J-00001', 'px-4421', 'PX4421']) {
    const f = (await call(env, 'GET', `/api/pound/find?q=${encodeURIComponent(q)}`, { client: pound })).data;
    assert.equal(f.jobs.length, 1, q);
    assert.equal(f.jobs[0].paid_in_full, true, q);
  }
  assert.equal((await call(env, 'GET', '/api/pound/find?q=R-00099', { client: pound })).data.jobs.length, 0);
  // Scanning the receipt QR while signed in to the pound link says it's for this pound.
  const v = (await call(env, 'GET', `/api/v/${p.payment.verify_url.split('/v/')[1]}`, { client: pound })).data;
  assert.equal(v.pound_here, true);
  assert.equal(v.job.id, j.id);
});

test('Pound can\'t release an unpaid vehicle; records its fee; releases once paid', async () => {
  const env = makeEnv();
  const { client, placeId, pound } = await setupPound(env);
  const j = await towToPound(env, client, placeId);
  const refused = await call(env, 'POST', `/api/pound/jobs/${j.id}/release`, { client: pound, body: { released_to: 'Owner' } });
  assert.equal(refused.status, 400);
  assert.equal(refused.data.code, 'not_paid');
  env.__now += 2 * DAY + 1;
  const detail = (await call(env, 'GET', `/api/pound/jobs/${j.id}`, { client: pound })).data;
  assert.deepEqual(detail.suggested_fee, { days: 3, amount: 6000 });
  assert.equal(detail.here, true);
  assert.equal((await call(env, 'POST', `/api/pound/jobs/${j.id}/fee`, { client: pound, body: { amount_minor: 6000, method: 'card', ref: 'CP-88' } })).status, 200);
  assert.equal((await call(env, 'POST', `/api/pound/jobs/${j.id}/fee`, { client: pound, body: { amount_minor: -1 } })).status, 400);
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id } });
  const ok = await call(env, 'POST', `/api/pound/jobs/${j.id}/release`, { client: pound, body: { released_to: 'Owner' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.job.status, 'released');
  assert.equal(ok.data.job.released_by, 'City Pound');
  assert.equal(ok.data.job.pound_fee_minor, 6000);
  const boss = (await call(env, 'GET', `/api/jobs/${j.id}`, { client })).data.job;
  assert.equal(boss.pound_fee_ref, 'CP-88');
  assert.equal((await call(env, 'POST', `/api/pound/jobs/${j.id}/release`, { client: pound, body: {} })).status, 400);
  const me = (await call(env, 'GET', '/api/pound/me', { client: pound })).data;
  assert.equal(me.held.length, 0);
  assert.equal(me.released.length, 1);
});

test('Pound link security: other pounds, other companies, new link, switched-off company', async () => {
  const env = makeEnv();
  const { client, placeId, pound, token } = await setupPound(env);
  const j = await towToPound(env, client, placeId);
  // A second pound of the same company can look but can't act on another pound's vehicle.
  const p2 = await call(env, 'POST', '/api/places', { client, body: { kind: 'pound', name: 'North Pound' } });
  const l2 = (await call(env, 'POST', `/api/places/${p2.data.id}/link`, { client, body: {} })).data.link.split('/pound/')[1];
  const north = { ip: '10.50.0.2' };
  await call(env, 'POST', '/api/pound/open', { client: north, body: { token: l2 } });
  assert.equal((await call(env, 'POST', `/api/pound/jobs/${j.id}/fee`, { client: north, body: { amount_minor: 1 } })).status, 403);
  assert.equal((await call(env, 'GET', '/api/pound/me', { client: north })).data.held.length, 0);
  // Another company's pound sees nothing of ours.
  const other = await setupPound(env);
  assert.equal((await call(env, 'GET', `/api/pound/jobs/${j.id}`, { client: other.pound })).status, 404);
  assert.equal((await call(env, 'GET', '/api/pound/find?q=PX4421', { client: other.pound })).data.jobs.length, 0);
  // Pound session can't use company APIs.
  assert.equal((await call(env, 'GET', '/api/jobs', { client: pound })).status, 401);
  // A new link signs the old phone out and the old link stops working.
  await call(env, 'POST', `/api/places/${placeId}/link`, { client, body: {} });
  assert.equal((await call(env, 'GET', '/api/pound/me', { client: pound })).status, 401);
  assert.equal((await call(env, 'POST', '/api/pound/open', { client: { ip: '10.50.0.9' }, body: { token } })).status, 410);
  assert.equal((await call(env, 'POST', '/api/pound/open', { client: { ip: '10.50.0.9' }, body: { token: 'nope' } })).status, 400);
  // Company switched off: the pound link stops.
  setRow(env, 'companies', other.me.company.id, { status: 'off' });
  assert.equal((await call(env, 'GET', '/api/pound/me', { client: other.pound })).status, 403);
});

test('A pound the driver typed in (not on the list) still shows as held and can be paid', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client, { pound_name: 'Eastside Impound Lot' });
  const [d] = await sync(env, client, { kind: 'job.dropoff', data: { id: j.id, dropoff_location: 'Eastside Impound Lot, 9 Rail St', held_kind: 'pound' } });
  assert.equal(d.job.status, 'held');
  assert.equal(d.job.held_kind, 'pound');
  const y = (await call(env, 'GET', '/api/yard', { client })).data;
  assert.equal(y.groups[0].name, 'Eastside Impound Lot');
  assert.equal(y.storage, 0, 'no storage at someone else\'s pound');
});

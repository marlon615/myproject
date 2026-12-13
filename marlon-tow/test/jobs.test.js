import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, sync, makeJob, newId, addPeople, HOUR, DAY } from './helpers.js';

test('Police impound job with only the required fields: type, plate and pickup', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client, { plate: 'abc 123' });
  assert.equal(j.job_no_text, 'J-00001');
  assert.equal(j.type, 'impound');
  assert.equal(j.type_label, 'Police impound');
  assert.equal(j.plate, 'ABC 123');
  assert.equal(j.status, 'towing');
  assert.equal(j.picked_up_at, env.__now);
  assert.equal(j.bill.total, 15000); // US starting impound price, no distance yet
});

test('Police impound keeps officer, badge, station, reason and pound', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client, {
    officer_name: 'Sgt Brown', badge_no: '4411', police_station: 'Central', reason: 'No insurance', pound_name: 'City Pound', pound_address: '1 Pound Rd',
    make: 'Toyota', model: 'Corolla', colour: 'Black', owner_name: 'Sam', truck_id: null,
  });
  const full = (await call(env, 'GET', `/api/jobs/${j.id}`, { client })).data.job;
  for (const [k, v] of Object.entries({ officer_name: 'Sgt Brown', badge_no: '4411', police_station: 'Central', reason: 'No insurance', pound_name: 'City Pound', pound_address: '1 Pound Rd' })) assert.equal(full[k], v);
  assert.equal(full.vehicle, 'ABC 123 · Black Toyota Corolla');
});

test('Crash recovery keeps crash location, owner, insurance and where it is taken', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client, { type: 'crash', plate: null, vehicle_desc: 'Red pickup, no plate', crash_location: 'Hwy 2 mile 14', owner_name: 'Kim', insurance_company: 'Guardian', claim_no: 'C-77', taken_to: "Kim's Body Shop" });
  assert.equal(j.type, 'crash');
  assert.equal(j.vehicle, 'Red pickup, no plate');
  assert.equal(j.bill.total, 20000);
  assert.equal(j.insurance_company, 'Guardian');
  assert.equal(j.taken_to, "Kim's Body Shop");
});

test('Only job type, pickup and plate or description are required; everything else is optional', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const [noPickup, noVehicle, noType, gpsOnly, descOnly] = await sync(env, client,
    { kind: 'job.create', data: { id: newId('a'), type: 'impound', plate: 'X1' } },
    { kind: 'job.create', data: { id: newId('b'), type: 'crash', pickup_location: 'Main St' } },
    { kind: 'job.create', data: { id: newId('c'), plate: 'X1', pickup_location: 'Main St' } },
    { kind: 'job.create', data: { id: newId('d'), type: 'crash', plate: 'X2', pickup_lat: 18.0179, pickup_lng: -76.8099 } },
    { kind: 'job.create', data: { id: newId('e'), type: 'crash', colour: 'Blue', pickup_location: 'Main St' } });
  assert.equal(noPickup.ok, false);
  assert.match(noPickup.error, /Pickup location/);
  assert.equal(noVehicle.ok, false);
  assert.match(noVehicle.error, /plate/);
  assert.equal(noType.ok, false);
  assert.match(noType.error, /job type/);
  assert.equal(gpsOnly.ok, true);
  assert.equal(gpsOnly.job.pickup_location, 'GPS 18.01790, -76.80990');
  assert.equal(descOnly.ok, true);
});

test('After-hours charge is added by itself outside opening hours and at weekends', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const day = await makeJob(env, client);
  assert.equal(day.extras.after_hours, undefined);
  const night = await makeJob(env, client, { picked_up_at: env.__now - 12 * HOUR }); // Sunday 10 PM New York
  assert.equal(night.extras.after_hours, 1);
  assert.ok(night.bill.lines.some((l) => l.code === 'after_hours' && l.amount === 5000));
  await call(env, 'PATCH', '/api/company', { client, body: { weekends_after_hours: true } });
  const sat = await makeJob(env, client, { picked_up_at: env.__now - 2 * DAY + HOUR }); // Saturday 11 AM
  assert.equal(sat.extras.after_hours, 1);
  const chosen = await makeJob(env, client, { picked_up_at: env.__now - 12 * HOUR, extras: {} }); // driver unticked it
  assert.deepEqual(chosen.extras, {});
});

test('Offline sync: the same change sent twice makes one job, and a refused change is not retried forever', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const op = { op_id: newId('op'), kind: 'job.create', data: { id: newId('job'), type: 'impound', plate: 'DUP 1', pickup_location: 'A' } };
  const [a] = await sync(env, client, op);
  const [b] = await sync(env, client, op);
  assert.equal(a.job.job_no, 1);
  assert.equal(b.repeated, true);
  assert.equal(b.job.job_no, 1);
  const same = await sync(env, client, { kind: 'job.create', data: { ...op.data } }); // new op, same job id
  assert.equal(same[0].job.job_no, 1);
  const count = env.DB.raw.prepare('SELECT COUNT(*) AS n FROM jobs').get().n;
  assert.equal(count, 1);
  const badOp = { op_id: newId('op'), kind: 'job.create', data: { id: newId('job'), type: 'impound' } };
  const [r1] = await sync(env, client, badOp);
  const [r2] = await sync(env, client, badOp);
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, false);
  assert.equal(r2.repeated, true);
});

test('A driver offline all day: create, drop off and take payment sent together in order', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const d = await addPeople(env, client, { name: 'Dana' });
  const id = newId('job');
  const res = await sync(env, d.client,
    { kind: 'job.create', data: { id, type: 'crash', plate: 'OFF 1', pickup_location: 'Bridge', picked_up_at: env.__now - 3 * HOUR } },
    { kind: 'job.dropoff', data: { id, dropoff_location: "Owner's home", dropped_at: env.__now - 2 * HOUR, distance_x100: 1000, distance_source: 'estimate' } },
    { kind: 'payment.create', data: { id: newId('pay'), job_id: id, amount_minor: 22000, method: 'cash', paid_at: env.__now - 2 * HOUR } });
  assert.deepEqual(res.map((r) => r.ok), [true, true, true]);
  assert.equal(res[0].job.driver_id, d.id);
  assert.equal(res[1].job.status, 'delivered');
  assert.equal(res[2].payment.receipt_no_text, 'R-00001');
  assert.equal(res[2].job.bill.balance, 0); // 200 crash + (10-5) mi x 4 = 220
  assert.equal(res[2].job.closed, 1);
  assert.ok(me);
});

test('Drivers see and change only their own jobs; boss-only screens are closed to drivers', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const a = await addPeople(env, client, { name: 'Ann' });
  const b = await addPeople(env, client, { name: 'Bob' });
  const ja = await makeJob(env, a.client, { plate: 'ANN1' });
  await makeJob(env, b.client, { plate: 'BOB1' });
  const list = (await call(env, 'GET', '/api/jobs?view=all', { client: a.client })).data.jobs;
  assert.deepEqual(list.map((j) => j.plate), ['ANN1']);
  const [upd] = await sync(env, b.client, { kind: 'job.update', data: { id: ja.id, notes: 'not mine' } });
  assert.equal(upd.ok, false);
  assert.match(upd.error, /another driver/);
  for (const p of ['/api/dashboard', '/api/money', '/api/billing']) assert.equal((await call(env, 'GET', p, { client: a.client })).status, 403, p);
  assert.equal((await call(env, 'POST', `/api/jobs/${ja.id}/release`, { client: a.client, body: {} })).status, 403);
  const bossList = (await call(env, 'GET', '/api/jobs?view=all', { client })).data.jobs;
  assert.equal(bossList.length, 2);
});

test('Change job details, type and extras; type is locked once paid', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client);
  const [u] = await sync(env, client, { kind: 'job.update', data: { id: j.id, type: 'crash', extras: { winching: 2, no_key: 1, bogus: 3 }, notes: 'Rear wheels locked' } });
  assert.equal(u.ok, true);
  assert.equal(u.job.type, 'crash');
  assert.deepEqual(u.job.extras, { winching: 2, no_key: 1 });
  assert.equal(u.job.bill.total, 20000 + 15000 + 5000);
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 1000 } });
  const [t] = await sync(env, client, { kind: 'job.update', data: { id: j.id, type: 'impound' } });
  assert.equal(t.ok, false);
  const [clr] = await sync(env, client, { kind: 'job.update', data: { id: j.id, plate: '' } });
  assert.equal(clr.ok, false); // would leave no plate or description
});

test('Search finds jobs by plate, owner, job number and receipt number', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  await makeJob(env, client, { plate: 'ZZZ 999', owner_name: 'Marsha' });
  const j2 = await makeJob(env, client, { plate: 'QQ 1' });
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j2.id, amount_minor: 500 } });
  const q = async (s) => (await call(env, 'GET', `/api/jobs?view=all&q=${encodeURIComponent(s)}`, { client })).data.jobs.map((j) => j.plate);
  assert.deepEqual(await q('zzz'), ['ZZZ 999']);
  assert.deepEqual(await q('marsha'), ['ZZZ 999']);
  assert.deepEqual(await q('J-00002'), ['QQ 1']);
  assert.deepEqual(await q('R-00001'), ['QQ 1']);
});

test('Cancel a job (not when paid); a cancelled job is not owed', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client);
  const r = await call(env, 'POST', `/api/jobs/${j.id}/cancel`, { client, body: { reason: 'Owner arrived' } });
  assert.equal(r.data.job.status, 'cancelled');
  const owed = (await call(env, 'GET', '/api/money', { client })).data.owed;
  assert.equal(owed.total, 0);
  const paid = await makeJob(env, client);
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: paid.id, amount_minor: 500 } });
  assert.equal((await call(env, 'POST', `/api/jobs/${paid.id}/cancel`, { client, body: {} })).status, 400);
});

test('Damage photos: upload, view, sent twice only stored once, wrong type refused', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const pid = newId('ph');
  const up = await call(env, 'PUT', `/api/jobs/${j.id}/photos/${pid}`, { client, body: jpeg, headers: { 'content-type': 'image/jpeg' } });
  assert.equal(up.status, 201);
  const again = await call(env, 'PUT', `/api/jobs/${j.id}/photos/${pid}`, { client, body: jpeg, headers: { 'content-type': 'image/jpeg' } });
  assert.equal(again.data.repeated, true);
  const got = await call(env, 'GET', `/api/photos/${pid}`, { client, raw: true });
  assert.equal(got.status, 200);
  assert.deepEqual([...got.data], [...jpeg]);
  const full = (await call(env, 'GET', `/api/jobs/${j.id}`, { client })).data;
  assert.equal(full.photos.length, 1);
  const bad = await call(env, 'PUT', `/api/jobs/${j.id}/photos/${newId('ph')}`, { client, body: 'hello', headers: { 'content-type': 'text/plain' } });
  assert.equal(bad.status, 400);
  const other = await signup(env);
  assert.equal((await call(env, 'GET', `/api/photos/${pid}`, { client: other.client })).status, 404);
});

test('Damage photos with no R2 bucket are kept in the database', async () => {
  const env = makeEnv();
  delete env.PHOTOS;
  const { client } = await signup(env);
  const j = await makeJob(env, client);
  const jpeg = new Uint8Array(300 * 1024).map((_, i) => i % 251);
  jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
  const pid = newId('ph');
  assert.equal((await call(env, 'PUT', `/api/jobs/${j.id}/photos/${pid}`, { client, body: jpeg, headers: { 'content-type': 'image/jpeg' } })).status, 201);
  assert.equal((await call(env, 'PUT', `/api/jobs/${j.id}/photos/${pid}`, { client, body: jpeg, headers: { 'content-type': 'image/jpeg' } })).data.repeated, true);
  const got = await call(env, 'GET', `/api/photos/${pid}`, { client, raw: true });
  assert.equal(got.status, 200);
  assert.equal(got.data.length, jpeg.length);
  assert.ok(got.data.every((b, i) => b === jpeg[i]));
  const big = new Uint8Array(2 * 1024 * 1024);
  assert.equal((await call(env, 'PUT', `/api/jobs/${j.id}/photos/${newId('ph')}`, { client, body: big, headers: { 'content-type': 'image/jpeg' } })).status, 413);
  const other = await signup(env);
  assert.equal((await call(env, 'GET', `/api/photos/${pid}`, { client: other.client })).status, 404);
});

test('Signature is saved with the job and shown only on the job page', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const sig = 'data:image/png;base64,iVBORw0KGgo=';
  const j = await makeJob(env, client, { signature: sig, signed_by: 'Officer Lee' });
  assert.equal(j.signature, undefined);
  assert.equal(j.has_signature, true);
  const full = (await call(env, 'GET', `/api/jobs/${j.id}`, { client })).data.job;
  assert.equal(full.signature, sig);
  const [bad] = await sync(env, client, { kind: 'job.update', data: { id: j.id, signature: 'javascript:alert(1)' } });
  assert.equal(bad.ok, false);
});

test('A company never sees another company\'s jobs', async () => {
  const env = makeEnv();
  const a = await signup(env);
  const b = await signup(env);
  const j = await makeJob(env, a.client);
  assert.equal((await call(env, 'GET', `/api/jobs/${j.id}`, { client: b.client })).status, 404);
  const [r] = await sync(env, b.client, { kind: 'job.create', data: { id: j.id, type: 'impound', plate: 'X', pickup_location: 'Y' } });
  assert.equal(r.ok, false);
  const [p] = await sync(env, b.client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 100 } });
  assert.equal(p.ok, false);
});

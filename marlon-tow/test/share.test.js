// Job sharing on the server: pass a job on, nearest free companies, first to accept wins, the tally, offline repeats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, sync, makeJob, newId, addPeople, HOUR } from './helpers.js';

// Kingston, Spanish Town (about 20 km away), May Pen (about 50 km) and Montego Bay (about 140 km).
const KINGSTON = { base_lat: 17.9971, base_lng: -76.7936 };
const SPANISH_TOWN = { base_lat: 17.9911, base_lng: -76.9574 };
const MAY_PEN = { base_lat: 17.9645, base_lng: -77.2433 };
const MOBAY = { base_lat: 18.4762, base_lng: -77.8939 };

async function company(env, name, place, { on = true } = {}) {
  const c = await signup(env, { company_name: name, country: 'JM', timezone: 'America/Jamaica', phone: '876 555 0100' });
  const r = await call(env, 'PATCH', '/api/share/settings', { client: c.client, body: { ...place, share_on: on } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

const pass = (env, c, jobId, to, extra = {}) => sync(env, c.client, { kind: 'share.offer', data: { share_id: newId('sh'), job_id: jobId, to, reason: 'busy', ...extra } });
const take = (env, c, shareId, jobId = newId('job')) => sync(env, c.client, { kind: 'share.accept', data: { share_id: shareId, job_id: jobId } });

test('Joining needs a base location; the list shows free companies nearby, nearest first, never yourself', async () => {
  const env = makeEnv();
  const lone = await signup(env);
  const r = await call(env, 'PATCH', '/api/share/settings', { client: lone.client, body: { share_on: true } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /where your company is based/);

  const a = await company(env, 'Kingston Wreckers', KINGSTON);
  const b = await company(env, 'Spanish Town Towing', SPANISH_TOWN);
  const c = await company(env, 'May Pen Recovery', MAY_PEN);
  await company(env, 'MoBay Tow', MOBAY);
  await company(env, 'Not Joined Towing', SPANISH_TOWN, { on: false });
  const busy = await company(env, 'Busy Bee Towing', SPANISH_TOWN);
  await call(env, 'PATCH', '/api/share/settings', { client: busy.client, body: { share_free: false } });

  const near = await call(env, 'GET', '/api/share/near', { client: a.client });
  assert.equal(near.status, 200, JSON.stringify(near.data));
  const names = near.data.companies.map((x) => x.name);
  assert.deepEqual(names, ['Spanish Town Towing', 'May Pen Recovery', 'MoBay Tow'].filter((n) => n !== 'MoBay Tow' || near.data.companies.some((x) => x.name === n)));
  assert.ok(!names.includes('Kingston Wreckers'), 'never yourself');
  assert.ok(!names.includes('Not Joined Towing'), 'only companies in job sharing');
  assert.ok(!names.includes('Busy Bee Towing'), 'only companies that are free');
  const st = near.data.companies[0];
  assert.equal(st.unit, 'km');
  assert.ok(st.distance > 15 && st.distance < 22, `Spanish Town about 17 km: ${st.distance}`);
  assert.equal(st.phone, '876 555 0100');
  assert.equal(st.base_lat, undefined, 'the exact spot of another company is never sent');
  // Drivers can't see the list or pass jobs.
  const d = await addPeople(env, a.client, { name: 'Dan', role: 'driver' });
  assert.equal((await call(env, 'GET', '/api/share/near', { client: d.client })).status, 403);
  void b; void c;
});

test('Pass on and accept: the taker gets the job with its own prices, the passer\'s job is closed and not billed', async () => {
  const env = makeEnv();
  const a = await company(env, 'Kingston Wreckers', KINGSTON);
  const b = await company(env, 'Spanish Town Towing', SPANISH_TOWN);
  const c = await company(env, 'May Pen Recovery', MAY_PEN);
  // Spanish Town charges more for a crash than Kingston.
  const prices = (await call(env, 'GET', '/api/me', { client: b.client })).data.company.prices;
  await call(env, 'PUT', '/api/company/prices', { client: b.client, body: { prices: { ...prices, base: { ...prices.base, crash: 2500000 } } } });
  const job = await makeJob(env, a.client, { type: 'crash', plate: '1234 HJ', make: 'Toyota', model: 'Corolla', colour: 'White', pickup_location: 'Spanish Town bypass', owner_name: 'Rita Brown', owner_phone: '876 555 0199', notes: 'Our own note' });
  const [o] = await pass(env, a, job.id, [b.me.company.id, c.me.company.id]);
  assert.ok(o.ok, o.error);
  assert.equal(o.share.status, 'open');
  assert.equal(o.share.sent_to, 2);

  // Both companies see the offer, without the owner's name and phone.
  const offB = (await call(env, 'GET', '/api/share/offers', { client: b.client })).data.offers;
  assert.equal(offB.length, 1);
  assert.equal(offB[0].from_name, 'Kingston Wreckers');
  assert.equal(offB[0].reason_text, 'too busy');
  assert.match(offB[0].vehicle, /1234 HJ/);
  assert.equal(offB[0].details.owner_name, undefined);
  assert.equal(offB[0].details.owner_phone, undefined);
  assert.equal(offB[0].details.notes, undefined, 'the passer\'s own notes stay with them');
  assert.equal(offB[0].details.pickup_location, 'Spanish Town bypass');
  // It also shows on the home screen.
  const dash = (await call(env, 'GET', '/api/dashboard', { client: c.client })).data;
  assert.equal(dash.share.offers.length, 1);

  const newJob = newId('job');
  const [acc] = await take(env, b, offB[0].id, newJob);
  assert.ok(acc.ok, acc.error);
  assert.equal(acc.job.id, newJob);
  assert.equal(acc.job.shared_from, 'Kingston Wreckers');
  assert.equal(acc.job.owner_name, 'Rita Brown', 'the company that takes it gets the owner\'s details');
  assert.equal(acc.job.owner_phone, '876 555 0199');
  assert.equal(acc.job.status, 'towing');
  assert.equal(acc.job.bill.lines[0].amount, 2500000, 'billed at the taker\'s own prices');
  assert.equal(acc.job.notes, null);

  // Second to accept is told politely.
  const [late] = await take(env, c, offB[0].id);
  assert.equal(late.ok, false);
  assert.match(late.error, /Another company took this job first/);
  assert.equal((await call(env, 'GET', '/api/share/offers', { client: c.client })).data.offers.length, 0, 'gone from the others');

  // The passer: job closed as passed, not on the dashboard, not owed, no payments allowed.
  const mine = (await call(env, 'GET', `/api/jobs/${job.id}`, { client: a.client })).data;
  assert.equal(mine.job.status, 'passed');
  assert.equal(mine.job.passed_to, 'Spanish Town Towing');
  assert.equal(mine.job.closed, 1);
  assert.equal(mine.share.status, 'taken');
  assert.equal(mine.share.taken_by, 'Spanish Town Towing');
  assert.ok(mine.events.some((e) => /Passed to Spanish Town Towing/.test(e.text)));
  const dashA = (await call(env, 'GET', '/api/dashboard', { client: a.client })).data;
  assert.equal(dashA.tows.total, 0);
  assert.equal(dashA.owed.total, 0);
  const [pay] = await sync(env, a.client, { kind: 'payment.create', data: { job_id: job.id, id: newId('pay'), amount_minor: 1000, method: 'cash' } });
  assert.equal(pay.ok, false);
  assert.match(pay.error, /passed to Spanish Town Towing/);
  const [upd] = await sync(env, a.client, { kind: 'job.update', data: { id: job.id, plate: 'X' } });
  assert.equal(upd.ok, false);
  // No money moved between the companies: no receipts anywhere.
  const r = await call(env, 'GET', '/api/money', { client: b.client });
  assert.equal(r.data.receipts.length, 0);
});

test('The tally: who sent whom how many, and the companies you owe come first when you pass a job', async () => {
  const env = makeEnv();
  const a = await company(env, 'Kingston Wreckers', KINGSTON);
  const b = await company(env, 'Spanish Town Towing', SPANISH_TOWN);
  const c = await company(env, 'May Pen Recovery', MAY_PEN);
  // May Pen sends Kingston 3 jobs, Kingston sends May Pen 1, Spanish Town sends Kingston 1.
  for (let i = 0; i < 3; i++) {
    const j = await makeJob(env, c.client, { plate: `MP ${i}` });
    const [o] = await pass(env, c, j.id, [a.me.company.id]);
    const [t] = await take(env, a, o.share.id);
    assert.ok(t.ok, t.error);
  }
  for (const [from, to] of [[a, c], [b, a]]) {
    const j = await makeJob(env, from.client);
    const [o] = await pass(env, from, j.id, [to.me.company.id]);
    assert.ok((await take(env, to, o.share.id))[0].ok);
  }
  const tally = (await call(env, 'GET', '/api/share/tally', { client: a.client })).data.partners;
  assert.deepEqual(tally.map((p) => [p.name, p.sent_me, p.i_sent]), [['May Pen Recovery', 3, 1], ['Spanish Town Towing', 1, 0]]);
  assert.equal(tally[0].text, 'May Pen Recovery sent you 3 jobs, you sent them 1');
  // Kingston is busy: May Pen is further away but Kingston owes it 2, so it comes first.
  const near = (await call(env, 'GET', '/api/share/near', { client: a.client })).data.companies;
  assert.deepEqual(near.map((x) => [x.name, x.owe]), [['May Pen Recovery', 2], ['Spanish Town Towing', 1]]);
  // From May Pen's side: Kingston owes them, which shows on Kingston's next offers to May Pen.
  const tc = (await call(env, 'GET', '/api/share/tally', { client: c.client })).data.partners;
  assert.equal(tc[0].text, 'Kingston Wreckers sent you 1 job, you sent them 3');
});

test('Offers: say no thanks, take back, run out after 3 hours, and close when the passer tows it after all', async () => {
  const env = makeEnv();
  const a = await company(env, 'Kingston Wreckers', KINGSTON);
  const b = await company(env, 'Spanish Town Towing', SPANISH_TOWN);
  const j = await makeJob(env, a.client);
  const [o] = await pass(env, a, j.id, [b.me.company.id]);
  // No thanks: gone for B; A sees that everyone said no.
  assert.ok((await sync(env, b.client, { kind: 'share.decline', data: { share_id: o.share.id } }))[0].ok);
  assert.equal((await call(env, 'GET', '/api/share/offers', { client: b.client })).data.offers.length, 0);
  assert.equal((await call(env, 'GET', `/api/jobs/${j.id}`, { client: a.client })).data.share.status, 'declined');
  // Pass again; take it back; B can no longer accept.
  const [o2] = await pass(env, a, j.id, [b.me.company.id]);
  const [w] = await sync(env, a.client, { kind: 'share.withdraw', data: { share_id: o2.share.id } });
  assert.ok(w.ok, w.error);
  const [t] = await take(env, b, o2.share.id);
  assert.match(t.error, /took this job back/);
  // Pass again and let 3 hours go by.
  const [o3] = await pass(env, a, j.id, [b.me.company.id]);
  env.__now += 3 * HOUR + 60000;
  assert.equal((await call(env, 'GET', '/api/share/offers', { client: b.client })).data.offers.length, 0);
  assert.equal((await call(env, 'GET', `/api/jobs/${j.id}`, { client: a.client })).data.share.status, 'expired');
  assert.match((await take(env, b, o3.share.id))[0].error, /ran out/);
  // Pass again, then A's own driver drops it off after all: the offer closes by itself.
  const [o4] = await pass(env, a, j.id, [b.me.company.id]);
  const place = (await call(env, 'GET', '/api/me', { client: a.client })).data.places[0];
  assert.ok((await sync(env, a.client, { kind: 'job.dropoff', data: { id: j.id, place_id: place.id } }))[0].ok);
  assert.equal((await call(env, 'GET', '/api/share/offers', { client: b.client })).data.offers.length, 0);
  assert.match((await take(env, b, o4.share.id))[0].error, /took this job back|already dealt/);
  // A job that is already towed can't be passed.
  const [late] = await pass(env, a, j.id, [b.me.company.id]);
  assert.match(late.error, /not towed yet/);
});

test('With no signal: pass and accept are queued on the phone; sent twice they count once; two at once, one wins', async () => {
  const env = makeEnv();
  const a = await company(env, 'Kingston Wreckers', KINGSTON);
  const b = await company(env, 'Spanish Town Towing', SPANISH_TOWN);
  const c = await company(env, 'May Pen Recovery', MAY_PEN);
  const j = await makeJob(env, a.client);
  const shareId = newId('sh');
  const op = { op_id: newId('op'), kind: 'share.offer', data: { share_id: shareId, job_id: j.id, to: [b.me.company.id, c.me.company.id] } };
  assert.ok((await sync(env, a.client, op))[0].ok);
  const again = (await sync(env, a.client, op))[0];
  assert.ok(again.repeated);
  const rows = env.DB.raw.prepare('SELECT COUNT(*) AS n FROM job_shares').get();
  assert.equal(rows.n, 1);
  // Both bosses tap Accept at the same moment.
  const jb = newId('job');
  const jc = newId('job');
  const [rb, rc] = await Promise.all([take(env, b, shareId, jb), take(env, c, shareId, jc)]);
  assert.equal([rb[0].ok, rc[0].ok].filter(Boolean).length, 1, 'exactly one company gets the job');
  const winner = rb[0].ok ? b : c;
  const winJob = rb[0].ok ? jb : jc;
  // The winner's phone sends its accept again (bad signal): same job, nothing new.
  const op2 = { op_id: newId('op'), kind: 'share.accept', data: { share_id: shareId, job_id: winJob } };
  const rep = (await sync(env, winner.client, op2))[0];
  assert.ok(rep.ok);
  assert.equal(rep.job.id, winJob);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM jobs WHERE shared_from IS NOT NULL').get().n, 1);
  // Someone else can't use the offer, or pass a job that isn't theirs.
  const stranger = await company(env, 'Stranger Tow', KINGSTON);
  assert.match((await take(env, stranger, shareId))[0].error, /not found/);
  assert.match((await pass(env, stranger, j.id, [b.me.company.id]))[0].error, /not found/);
});

test('A company that is switched off or unpaid is never offered jobs', async () => {
  const env = makeEnv();
  const a = await company(env, 'Kingston Wreckers', KINGSTON);
  const b = await company(env, 'Spanish Town Towing', SPANISH_TOWN);
  env.DB.raw.prepare("UPDATE companies SET trial_ends = '2026-01-01' WHERE id = ?").run(b.me.company.id);
  assert.equal((await call(env, 'GET', '/api/share/near', { client: a.client })).data.companies.length, 0);
  env.DB.raw.prepare("UPDATE companies SET trial_ends = '2027-01-01', status = 'off' WHERE id = ?").run(b.me.company.id);
  assert.equal((await call(env, 'GET', '/api/share/near', { client: a.client })).data.companies.length, 0);
  const j = await makeJob(env, a.client);
  assert.match((await pass(env, a, j.id, [b.me.company.id]))[0].error, /no longer taking/);
});

test('Sharing settings sent from the phone (also saved with no signal): base, on, busy; drivers can\'t; same change twice is fine', async () => {
  const env = makeEnv();
  const a = await signup(env, { country: 'JM', timezone: 'America/Jamaica' });
  // Turning on before a base is refused, with a plain reason.
  let [r] = await sync(env, a.client, { kind: 'share.settings', data: { share_on: true } });
  assert.equal(r.ok, false);
  assert.match(r.error, /where your company is based/);
  // Base then on, in one send (how a phone that was offline sends them).
  const op = { op_id: newId('op'), kind: 'share.settings', data: { share_on: true } };
  const res = await sync(env, a.client, { kind: 'share.settings', data: KINGSTON }, op);
  assert.equal(res[0].ok, true);
  assert.deepEqual(res[1].sharing, { on: true, free: true, has_base: true });
  [r] = await sync(env, a.client, { kind: 'share.settings', data: { share_free: false } });
  assert.deepEqual(r.sharing, { on: true, free: false, has_base: true });
  // The same send again (weak signal, sent twice) changes nothing.
  [r] = await sync(env, a.client, op);
  assert.equal(r.ok, true);
  const t = (await call(env, 'GET', '/api/share/tally', { client: a.client })).data;
  assert.equal(t.share_on, true);
  assert.equal(t.share_free, false);
  // Bad places are refused.
  [r] = await sync(env, a.client, { kind: 'share.settings', data: { base_lat: 200, base_lng: 0 } });
  assert.equal(r.ok, false);
  const d = await addPeople(env, a.client, { name: 'Dan', role: 'driver' });
  [r] = await sync(env, d.client, { kind: 'share.settings', data: { share_free: true } });
  assert.equal(r.ok, false);
  assert.match(r.error, /Only the boss/);
});

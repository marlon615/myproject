// Live truck tracking, the proof pack PDF and the new plan prices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeEnv, call, signup, sync, makeJob, newId, addPeople, root, HOUR } from './helpers.js';
import { jpegInfo } from '../src/lib/proof.js';

const fx = (n) => new Uint8Array(readFileSync(join(root, 'test', 'fixtures', n)));
const hasPoppler = (() => { try { execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();
/** Check a PDF with a real PDF reader (poppler): pages, the text in it, and the pictures in it. */
function readPdf(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'mt-proof-'));
  const f = join(dir, 'p.pdf');
  writeFileSync(f, bytes);
  const info = execFileSync('pdfinfo', [f], { encoding: 'utf8' });
  const text = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' });
  const images = execFileSync('pdfimages', ['-list', f], { encoding: 'utf8' }).trim().split('\n').slice(2).filter(Boolean);
  if (process.env.KEEP_PDF) writeFileSync(process.env.KEEP_PDF, bytes);
  return { pages: Number(/Pages:\s+(\d+)/.exec(info)[1]), text, images };
}

test('Tracking: a driver on a job sends points (also late, from no signal); the boss sees each truck, its job and its trail', async () => {
  const env = makeEnv();
  const { client: boss } = await signup(env);
  const d = await addPeople(env, boss, { name: 'Dwayne Brown', role: 'driver' });
  const j = await makeJob(env, d.client, { plate: '1234 HJ', make: 'Toyota', model: 'Corolla', pickup_location: 'Spanish Town' });
  const t0 = env.__now - 40 * 60000;
  // 40 minutes of points saved on the phone with no signal, sent in one go when signal came back.
  const points = Array.from({ length: 9 }, (_, i) => ({ lat: 17.99 + i * 0.002, lng: -76.95 + i * 0.01, acc: 12, at: t0 + i * 5 * 60000, job_id: j.id }));
  const r = await call(env, 'POST', '/api/location', { client: d.client, body: { points } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.kept, 9);
  // Sent again (the answer was lost): kept once.
  await call(env, 'POST', '/api/location', { client: d.client, body: { points } });
  // Bad points are skipped, not fatal: off the map, in the future, a day old, 0,0.
  const bad = await call(env, 'POST', '/api/location', { client: d.client, body: { points: [{ lat: 95, lng: 0, at: env.__now }, { lat: 18, lng: -76, at: env.__now + HOUR }, { lat: 18, lng: -76, at: env.__now - 30 * HOUR }, { lat: 0, lng: 0, at: env.__now }, 'x'] } });
  assert.equal(bad.data.kept, 0);
  assert.equal(bad.data.skipped, 5);

  const m = await call(env, 'GET', '/api/tracking', { client: boss });
  assert.equal(m.status, 200);
  assert.equal(m.data.trucks.length, 1);
  const t = m.data.trucks[0];
  assert.equal(t.name, 'Dwayne Brown');
  assert.equal(t.mins_ago, 0);
  assert.equal(t.trail.length, 9, 'the same points sent twice are kept once');
  assert.ok(Math.abs(t.lat - 18.006) < 1e-6);
  assert.equal(t.job.id, j.id);
  assert.match(t.job.vehicle, /1234 HJ/);
  // Drivers can't see the map; another company sees nothing of ours.
  assert.equal((await call(env, 'GET', '/api/tracking', { client: d.client })).status, 403);
  const other = await signup(env);
  assert.equal((await call(env, 'GET', '/api/tracking', { client: other.client })).data.trucks.length, 0);
  // Another company's job id is never linked to our points.
  const theirs = await makeJob(env, other.client);
  await call(env, 'POST', '/api/location', { client: d.client, body: { points: [{ lat: 18.1, lng: -76.8, at: env.__now + 1000, job_id: theirs.id }] } });
  const row = env.DB.raw.prepare('SELECT job_id FROM locations WHERE lat = 18.1').get();
  assert.equal(row.job_id, null);
  // After 12 hours the truck drops off the map; after 30 days the points are removed.
  env.__now += 13 * HOUR;
  assert.equal((await call(env, 'GET', '/api/tracking', { client: boss })).data.trucks.length, 0);
  env.DB.raw.prepare('UPDATE locations SET at = at - ?').run(31 * 24 * HOUR);
  const fresh = await call(env, 'POST', '/api/location', { client: d.client, body: { points: [{ lat: 18.2, lng: -76.8, at: env.__now }] } });
  assert.equal(fresh.status, 200);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM locations').get().n, 1);
  // Too many at once is refused plainly.
  const many = await call(env, 'POST', '/api/location', { client: d.client, body: { points: Array.from({ length: 301 }, () => ({ lat: 18, lng: -76, at: env.__now })) } });
  assert.equal(many.status, 400);
});

test('jpegInfo reads size and colour of normal, grey and progressive JPEGs; refuses anything else', () => {
  assert.deepEqual(jpegInfo(fx('car.jpg')), { w: 480, h: 320, cs: 'DeviceRGB' });
  assert.deepEqual(jpegInfo(fx('car-grey.jpg')), { w: 480, h: 320, cs: 'DeviceGray' });
  assert.deepEqual(jpegInfo(fx('car-progressive.jpg')), { w: 480, h: 320, cs: 'DeviceRGB' });
  assert.equal(jpegInfo(fx('car.png')), null);
  assert.equal(jpegInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null);
  assert.equal(jpegInfo(new Uint8Array([])), null);
});

test('Proof pack: one PDF with the vehicle, places, times, police details, bill, history and every photo', { skip: !hasPoppler && 'needs poppler' }, async () => {
  const env = makeEnv();
  const { client } = await signup(env, { company_name: 'Kingston Wreckers', country: 'JM', timezone: 'America/Jamaica' });
  const prices = (await call(env, 'GET', '/api/me', { client })).data.company.prices;
  await call(env, 'PUT', '/api/company/prices', { client, body: { prices: { ...prices, base: { ...prices.base, impound: 1500000 } } } });
  const j = await makeJob(env, client, {
    type: 'impound', plate: '1234 HJ', make: 'Toyota', model: 'Corolla', colour: 'White', pickup_location: 'Spanish Town bypass', pickup_lat: 17.9911, pickup_lng: -76.9574,
    officer_name: 'Cpl Brown', badge_no: '4471', police_station: 'Spanish Town Police', reason: 'No insurance', owner_name: 'Rita Brown', owner_phone: '876 555 0199',
  });
  const add = async (name, type) => {
    const r = await call(env, 'PUT', `/api/jobs/${j.id}/photos/${newId('ph')}`, { client, body: fx(name), headers: { 'content-type': type } });
    assert.ok(r.status === 201, JSON.stringify(r.data));
    env.__now += 60000;
  };
  await add('car.jpg', 'image/jpeg');
  await add('car-grey.jpg', 'image/jpeg');
  await add('car-progressive.jpg', 'image/jpeg');
  await add('car.png', 'image/png');
  await add('car.jpg', 'image/jpeg');
  const r = await call(env, 'GET', `/api/jobs/${j.id}/proof.pdf`, { client, raw: true });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition'), /proof-of-tow-J-00001\.pdf/);
  const pdf = readPdf(r.data);
  assert.equal(pdf.pages, 3, 'details page, then two photos to a page, with no page left over');
  for (const s of ['PROOF OF TOW', 'Kingston Wreckers', 'Job J-00001', '1234 HJ', 'White Toyota Corolla', 'Spanish Town bypass', 'GPS 17.99110, -76.95740',
    'Cpl Brown, badge 4471', 'Spanish Town Police', 'No insurance', 'Rita Brown', 'Total', 'Still owed', 'What happened, in order', 'Photos (5)',
    'Photo 1 of 5', 'Photo 5 of 5', '1 photo is not in this PDF']) assert.ok(pdf.text.includes(s), `missing "${s}"`);
  assert.ok(!pdf.text.includes('876 555 0199'), 'the owner\'s phone number is not printed');
  assert.equal(pdf.images.length, 4, 'four JPEG photos in the file');
  assert.ok(pdf.images.every((l) => /\bjpeg\b/.test(l)), 'kept as JPEG');
  // Drivers can make it too; other companies can't.
  const d = await addPeople(env, client, { name: 'Dan', role: 'driver' });
  assert.equal((await call(env, 'GET', `/api/jobs/${j.id}/proof.pdf`, { client: d.client, raw: true })).status, 200);
  const other = await signup(env);
  assert.equal((await call(env, 'GET', `/api/jobs/${j.id}/proof.pdf`, { client: other.client, raw: true })).status, 404);
});

test('Proof pack with no photos and a long history still makes a clean PDF on more pages', { skip: !hasPoppler && 'needs poppler' }, async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client, { type: 'crash', insurance_company: 'Guardian General', claim_no: 'GG-2231', crash_details: 'Front end damage. '.repeat(30) });
  for (let i = 0; i < 70; i++) env.DB.raw.prepare('INSERT INTO job_events (job_id, at, who, text) VALUES (?, ?, ?, ?)').run(j.id, env.__now + i, 'Pat', `Note ${i}: checked the vehicle again`);
  const r = await call(env, 'GET', `/api/jobs/${j.id}/proof.pdf`, { client, raw: true });
  const pdf = readPdf(r.data);
  assert.ok(pdf.pages >= 2);
  assert.ok(pdf.text.includes('Guardian General') && pdf.text.includes('GG-2231') && pdf.text.includes('Note 69'));
  assert.ok(!pdf.text.includes('Photos ('));
  assert.equal(pdf.images.length, 0);
});

test('New plan prices: Solo $34, Fleet $90, Enterprise $235 a month', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const b = await call(env, 'GET', '/api/billing', { client });
  assert.deepEqual(b.data.plans.map((p) => [p.id, p.price_usd_cents]), [['solo', 3400], ['fleet', 9000], ['enterprise', 23500]]);
});

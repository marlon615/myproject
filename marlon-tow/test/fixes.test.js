// The December 14 fixes, checked on the server side: delete a wrong job, how they paid, the signature on the
// receipt PDF, reading the car from a photo, and the first-time setup flag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { makeEnv, call, signup, sync, makeJob, newId, addPeople } from './helpers.js';
import { tidyCar } from '../src/api/vision.js';
import { signatureImage } from '../src/lib/pdf.js';

/** A real PNG like a signature pad makes: transparent, with a dark scribble across the middle. */
function signaturePng(w = 300, h = 100, blank = false) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const ink = !blank && Math.abs(y - (50 + Math.round(20 * Math.sin(x / 15)))) < 3;
      const o = y * (w * 4 + 1) + 1 + x * 4;
      raw[o] = 17; raw[o + 1] = 17; raw[o + 2] = 17; raw[o + 3] = ink ? 255 : 0;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return 'data:image/png;base64,' + png.toString('base64');
}

/** Render page 1 of a PDF to grey pixels. */
function renderPdf(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'mt-sig-'));
  writeFileSync(join(dir, 'r.pdf'), bytes);
  execFileSync('pdftoppm', ['-gray', '-r', '72', '-f', '1', '-l', '1', join(dir, 'r.pdf'), join(dir, 'p')]);
  const buf = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.pgm'))));
  const head = buf.toString('latin1', 0, 50).split(/\s+/);
  const w = Number(head[1]); const h = Number(head[2]);
  return { w, h, px: buf.subarray(buf.length - w * h) };
}

test('Delete a wrong job: boss only, removes its photos and history; refused once it has a receipt', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const driver = await addPeople(env, client, { name: 'Dan Driver', role: 'driver' });
  const j = await makeJob(env, client, { plate: '1234HJ' });
  const photo = await call(env, 'PUT', `/api/jobs/${j.id}/photos/${newId('ph')}`, { client, body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), headers: { 'content-type': 'image/jpeg' } });
  assert.equal(photo.status, 201, JSON.stringify(photo.data));
  assert.equal((await call(env, 'DELETE', `/api/jobs/${j.id}`, { client: driver.client })).status, 403, 'drivers cannot delete');
  const del = await call(env, 'DELETE', `/api/jobs/${j.id}`, { client });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal((await call(env, 'GET', `/api/jobs/${j.id}`, { client })).status, 404);
  for (const t of ['photos', 'job_events', 'payments']) {
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE job_id = ?`).bind(j.id).first();
    assert.equal(n.n, 0, `${t} removed`);
  }
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM photo_data').first()).n, 0, 'photo bytes removed');
  assert.equal(env.PHOTOS.store.size, 0, 'photo file removed');
  assert.equal((await call(env, 'DELETE', `/api/jobs/${j.id}`, { client })).status, 404, 'deleting twice is harmless');

  const paid = await makeJob(env, client, { plate: 'PAID 1' });
  await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: paid.id, amount_minor: 1000, method: 'cash' } });
  const refused = await call(env, 'DELETE', `/api/jobs/${paid.id}`, { client });
  assert.equal(refused.status, 400);
  assert.match(refused.data.error, /Void the receipt first/);
});

test('Paying asks how they paid: no payment type, no receipt; the older app\'s queued payments still go in as cash', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const j = await makeJob(env, client, {});
  await sync(env, client, { kind: 'job.dropoff', data: { id: j.id, place_id: me.places[0].id } });
  const r = await call(env, 'POST', `/api/jobs/${j.id}/release`, { client, body: { payment: { id: newId('p') } } });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'method_needed');
  assert.match(r.data.error, /cash, bank transfer or card/);
  const ok = await call(env, 'POST', `/api/jobs/${j.id}/release`, { client, body: { payment: { id: newId('p'), method: 'transfer' } } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.payment.method, 'transfer');
  const j2 = await makeJob(env, client, {});
  const [old] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j2.id, amount_minor: 500 } });
  assert.ok(old.ok, old.error);
  assert.equal(old.payment.method, 'cash');
});

test('The customer signature goes on the receipt PDF, drawn where it says Customer signature', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const j = await makeJob(env, client, {});
  const sig = signaturePng();
  const [p] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 5000, method: 'card', payer_name: 'Rita Owner', signature: sig, signed_by: 'Rita Owner' } });
  assert.ok(p.ok, p.error);
  const row = await env.DB.prepare('SELECT signature, signed_by FROM payments WHERE id = ?').bind(p.payment.id).first();
  assert.equal(row.signature, sig);
  assert.equal(row.signed_by, 'Rita Owner');
  const pdf = await call(env, 'GET', `/api/payments/${p.payment.id}/pdf`, { client, raw: true });
  assert.equal(pdf.status, 200);
  const bytes = pdf.data;
  const text = Buffer.from(bytes).toString('latin1');
  assert.match(text, /\/Subtype \/Image/);
  assert.match(text, /\/Im1 Do/);
  const hex = (s) => Buffer.from(s, 'latin1').toString('hex');
  assert.ok(text.includes(hex('Customer signature')), 'label on the receipt');
  assert.ok(text.includes(hex('Rita Owner')));
  // The picture really shows: dark ink pixels in the PDF (pdftoppm draws it like a printer would).
  const { px } = renderPdf(bytes);
  const before = renderPdf(Buffer.from(text.replace('/Im1 Do', '/Im1 Do'.replace('Do', 'n ')), 'latin1')).px; // same PDF without drawing the picture
  let extraInk = 0;
  for (let i = 0; i < px.length; i++) if (px[i] < 100 && before[i] > 200) extraInk++;
  assert.ok(extraInk > 100, `signature ink drawn (${extraInk} pixels)`);
  // A blank pad is not a signature.
  assert.equal(await signatureImage(signaturePng(300, 100, true)), null);
  assert.equal(await signatureImage('data:image/jpeg;base64,AAAA'), null);
  // No signature: no picture in the PDF.
  const [p2] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: (await makeJob(env, client, {})).id, amount_minor: 100, method: 'cash' } });
  const pdf2 = Buffer.from((await call(env, 'GET', `/api/payments/${p2.payment.id}/pdf`, { client, raw: true })).data).toString('latin1');
  assert.doesNotMatch(pdf2, /\/Subtype \/Image/);
});

test('Car photo: reads plate, make, model and colour; with no key it says so and the driver types them', async () => {
  const env = makeEnv();
  const { client } = await signup(env);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const none = await call(env, 'POST', '/api/vision/car', { client, body: jpeg, headers: { 'content-type': 'image/jpeg' } });
  assert.equal(none.status, 200);
  assert.deepEqual(none.data, { available: false });
  let seen = null;
  env.__ai = async (b64, type) => { seen = { b64, type }; return { plate: 'pk-4421 ', make: 'toyota', model: 'Corolla', colour: 'silver' }; };
  const r = await call(env, 'POST', '/api/vision/car', { client, body: jpeg, headers: { 'content-type': 'image/jpeg' } });
  assert.deepEqual(r.data, { available: true, found: true, plate: 'PK-4421', make: 'Toyota', model: 'Corolla', colour: 'Silver' });
  assert.equal(seen.type, 'image/jpeg');
  assert.deepEqual([...Buffer.from(seen.b64, 'base64')], [...jpeg], 'the photo itself is sent');
  env.__ai = async () => ({ plate: null, make: null, model: null, colour: null });
  assert.deepEqual((await call(env, 'POST', '/api/vision/car', { client, body: jpeg, headers: { 'content-type': 'image/jpeg' } })).data, { available: true, found: false, plate: null, make: null, model: null, colour: null });
  env.__ai = async () => { throw new Error('overloaded'); };
  assert.deepEqual((await call(env, 'POST', '/api/vision/car', { client, body: jpeg, headers: { 'content-type': 'image/jpeg' } })).data, { available: false });
  assert.equal((await call(env, 'POST', '/api/vision/car', { client, body: 'hello', headers: { 'content-type': 'text/plain' } })).status, 400);
  assert.equal((await call(env, 'POST', '/api/vision/car', { body: jpeg, headers: { 'content-type': 'image/jpeg' } })).status, 401, 'signed-in people only');
  assert.deepEqual(tidyCar({ plate: 'null', make: '', model: 'hilux', colour: 'dark blue' }), { plate: null, make: null, model: 'hilux', colour: 'Dark Blue' });
});

test('First-time setup: a new company starts with the guide; once done it stays done', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  assert.equal(me.company.setup_done, 0);
  assert.equal(me.company.country, 'US');
  assert.equal(me.company.currency, 'USD');
  assert.equal(me.company.unit, 'mi');
  assert.equal((await call(env, 'PATCH', '/api/company', { client, body: { setup_done: true } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/me', { client })).data.company.setup_done, 1);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jsQR from 'jsqr';
import { makeEnv, call, signup, sync, makeJob, newId, DAY, HOUR } from './helpers.js';

async function heldJob(env, client, me, data = {}) {
  const j = await makeJob(env, client, data);
  const [d] = await sync(env, client, { kind: 'job.dropoff', data: { id: j.id, place_id: me.places[0].id } });
  assert.ok(d.ok, d.error);
  return d.job;
}

/** Turn a PDF into a grey picture and read the QR code on it. */
function readQr(pdfBytes) {
  const dir = mkdtempSync(join(tmpdir(), 'mt-pdf-'));
  writeFileSync(join(dir, 'r.pdf'), pdfBytes);
  execFileSync('pdftoppm', ['-gray', '-r', '150', '-f', '1', '-l', '1', join(dir, 'r.pdf'), join(dir, 'p')]);
  const file = readdirSync(dir).find((f) => f.endsWith('.pgm'));
  const buf = readFileSync(join(dir, file));
  // PGM header: P5\n<w> <h>\n255\n
  const head = buf.toString('latin1', 0, 50).split(/\s+/);
  const w = Number(head[1]); const h = Number(head[2]);
  const start = buf.length - w * h;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { const v = buf[start + i]; rgba.set([v, v, v, 255], i * 4); }
  return jsQR(rgba, w, h)?.data ?? null;
}

test('Paying makes a receipt with its own number, a check code and a PDF with a working QR code', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const j = await heldJob(env, client, me, { owner_name: 'Jane Driver' });
  const [p1] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 5000, method: 'card' } });
  const [p2] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 1000 } });
  assert.equal(p1.payment.receipt_no_text, 'R-00001');
  assert.equal(p2.payment.receipt_no_text, 'R-00002');
  assert.match(p1.payment.verify_url, /^https:\/\/tow\.test\/v\/[a-f0-9]{24}$/);
  assert.notEqual(p1.payment.verify_url, p2.payment.verify_url);
  assert.equal(p1.payment.payer_name, 'Jane Driver');

  const pdf = await call(env, 'GET', `/api/payments/${p1.payment.id}/pdf`, { client, raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  const raw = Buffer.from(pdf.data).toString('latin1');
  assert.ok(raw.startsWith('%PDF-1.'));
  assert.match(raw, /%%EOF\s*$/);
  // Text is written as hex strings; read it back the way a PDF reader would.
  const text = [...raw.matchAll(/<([0-9a-f]+)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join('\n');
  assert.match(text, /No\. R-00001/);
  assert.match(text, /Ace Towing/);
  assert.match(text, /Balance still owed/);
  assert.match(text, /\$135\.00/);
  if (existsSync('/usr/bin/pdftoppm')) assert.equal(readQr(pdf.data), p1.payment.verify_url);

  // Anyone with the QR can open the public PDF, but a made-up code finds nothing.
  const token = p1.payment.verify_url.split('/v/')[1];
  assert.equal((await call(env, 'GET', `/v/${token}/pdf`, { raw: true })).status, 200);
  assert.equal((await call(env, 'GET', `/api/v/${'0'.repeat(24)}`)).status, 404);
  const other = await signup(env);
  assert.equal((await call(env, 'GET', `/api/payments/${p1.payment.id}/pdf`, { client: other.client })).status, 404);
});

test('The receipt check shows paid or not paid, and void receipts show as void', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const j = await heldJob(env, client, me);
  const [part] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id, amount_minor: 5000 } });
  const token = part.payment.verify_url.split('/v/')[1];
  let v = (await call(env, 'GET', `/api/v/${token}`)).data;
  assert.equal(v.now.paid_in_full, false);
  assert.equal(v.now.balance, 15000 + 3500 - 5000);
  assert.equal(v.job.id, undefined, 'strangers do not get the job id');
  assert.equal(v.pound_here, false);
  const [rest] = await sync(env, client, { kind: 'payment.create', data: { id: newId('p'), job_id: j.id } });
  assert.equal(rest.payment.amount_minor, 13500);
  v = (await call(env, 'GET', `/api/v/${token}`)).data;
  assert.equal(v.now.paid_in_full, true);
  assert.equal(v.receipt.newer_receipts, 1);
  assert.equal((await call(env, 'POST', `/api/payments/${rest.payment.id}/void`, { client, body: { reason: 'Wrong amount' } })).status, 200);
  const v2 = (await call(env, 'GET', `/api/v/${rest.payment.verify_url.split('/v/')[1]}`)).data;
  assert.equal(v2.receipt.void, true);
  assert.equal(v2.now.paid_in_full, false);
  assert.equal((await call(env, 'POST', `/api/payments/${rest.payment.id}/void`, { client, body: {} })).status, 400);
});

test('Release and pay: needs the full bill, freezes storage, and makes one receipt', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const j = await heldJob(env, client, me);
  env.__now += 3 * DAY + HOUR; // 4 started days
  const short = await call(env, 'POST', `/api/jobs/${j.id}/release`, { client, body: { payment: { id: newId('p'), amount_minor: 100 } } });
  assert.equal(short.status, 400);
  assert.equal(short.data.code, 'not_paid');
  const noPay = await call(env, 'POST', `/api/jobs/${j.id}/release`, { client, body: {} });
  assert.equal(noPay.status, 400);
  const r = await call(env, 'POST', `/api/jobs/${j.id}/release`, { client, body: { released_to: 'Jane Driver', payment: { id: newId('p'), method: 'cash' } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.payment.amount_minor, 15000 + 4 * 3500);
  assert.equal(r.data.job.status, 'released');
  assert.ok(r.data.job.closed);
  env.__now += 10 * DAY;
  const later = (await call(env, 'GET', `/api/jobs/${j.id}`, { client })).data.job;
  assert.equal(later.bill.storage.days, 4, 'storage stops at release');
  assert.equal(later.bill.balance, 0);
  assert.equal((await call(env, 'POST', `/api/jobs/${j.id}/release`, { client, body: {} })).status, 400);
});

test('The boss can approve release before full payment (insurance pays later)', async () => {
  const env = makeEnv();
  const { client, me } = await signup(env);
  const j = await heldJob(env, client, me, { type: 'crash', insurance_company: 'Guardian' });
  assert.equal((await call(env, 'POST', `/api/jobs/${j.id}/approve-release`, { client, body: { approved: true, note: 'Insurance pays' } })).status, 200);
  const r = await call(env, 'POST', `/api/jobs/${j.id}/release`, { client, body: { released_to: 'Guardian assessor' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.job.status, 'released');
  assert.equal(r.data.job.bill.balance, 20000 + 3500);
  const dash = (await call(env, 'GET', '/api/dashboard', { client })).data;
  assert.equal(dash.owed.total, 23500, 'still owed after release');
});

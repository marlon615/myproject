// The station phone with no signal: records wait in the outbox and send themselves when signal is back.
// Also: the QR stickers can be read back by the scanner the app uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi, envWithStore } from '../src/index.js';
import { memStore } from '../src/lib/store-mem.js';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.navigator ??= { onLine: true };
const { useLocal, ApiError } = await import('../public/common.js');
const { StationData } = await import('../public/sync.js');

test('offline: a reading and a whole delivery wait on the phone, then send themselves', async () => {
  const env = envWithStore({ STORE: memStore(), APP_URL: '', DEMO: 'on' });
  let online = true;
  useLocal(async (method, path, body, key) => {
    if (!online) throw new ApiError(0, "You're offline right now.");
    const res = await handleApi(new Request('https://x.invalid' + path, { method, headers: { 'content-type': 'application/json', 'x-key': key }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: res.status, data: await res.json() };
  });
  const D = new StationData('demo-station-2');
  await D.sync();
  assert.equal(D.station.name, 'Riverside Fuel Stop');
  const tanks = D.tanks();
  assert.equal(tanks.length, 2);

  online = false;
  const rid = D.put('reading', { tank_id: tanks[0].id, litres: 12000, source: 'typed' });
  const photo = await D.addPhoto('data:image/jpeg;base64,AAAA');
  const did = D.put('delivery', { status: 'done', started_at: Date.now() - 1000, finished_at: Date.now(), ticket: { compartments: [{ no: 1, fuel: tanks[0].fuel, litres: 5000 }], photo_id: photo }, drops: [{ compartment_no: 1, tank_id: tanks[0].id }], dips: { [tanks[0].id]: { before: { litres: 12000 }, after: { litres: 16700 }, sold_during: 0 } } });
  await D.sync();
  assert.equal(D.pending, 3, 'reading, delivery and photo wait on the phone');
  assert.ok(D.lastError, 'the phone knows it is offline');
  assert.equal(D.doc(rid).litres, 12000, 'saved on the phone straight away');

  // The app is closed and opened again while still offline: nothing is lost.
  const D2 = new StationData('demo-station-2');
  assert.equal(D2.pending, 3);

  online = true;
  await D2.sync();
  assert.equal(D2.pending, 0, 'everything sent');
  assert.equal((await env.STORE.doc(rid)).data.litres, 12000);
  const saved = await env.STORE.doc(did);
  assert.equal(saved.data.result.status, 'short');
  assert.equal(saved.data.result.short_litres, 300);
  assert.ok(D2.doc(did).report_token, 'the proof report link comes back to the phone');
  assert.ok(await env.STORE.photo(photo), 'the photo arrived');
});

test('QR stickers: what the app prints, the scanner reads back', async () => {
  const { qrMatrix } = await import('../public/shared/qr.js');
  const { default: jsQR } = await import('../public/vendor/jsqr.js');
  for (const text of ['FUELTANK:st_demo1-t1-qr', 'FUELTANK:k3j9x0a8b7c6d5e4']) {
    const m = qrMatrix(text);
    const cell = 6, quiet = 4, n = m.length + quiet * 2, size = n * cell;
    const px = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let r = 0; r < m.length; r++) for (let c = 0; c < m.length; c++) if (m[r][c]) {
      for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) { const i = (((r + quiet) * cell + y) * size + (c + quiet) * cell + x) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
    }
    assert.equal(jsQR(px, size, size)?.data, text);
  }
});

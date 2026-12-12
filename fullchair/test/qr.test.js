// "Show my QR" (the booking link as a printable QR code) and prices on the client booking page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import jsQR from 'jsqr';
import { qrMatrix, drawQr, drawQrCard, qrFileName } from '../public/qr.js';
import { money } from '../public/common.js';
import { makeEnv, call, signup, services } from './helpers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = (f) => readFileSync(join(root, 'public', f), 'utf8');

/** A small stand-in for a browser canvas: paints filled rectangles into RGBA pixels (text is skipped). */
function fakeCanvas() {
  const c = {
    width: 0, height: 0, data: null,
    getContext() {
      if (!c.data || c.data.length !== c.width * c.height * 4) c.data = new Uint8ClampedArray(c.width * c.height * 4).fill(255);
      let fill = [0, 0, 0];
      return {
        textAlign: '', textBaseline: '', font: '',
        set fillStyle(v) { const hex = String(v).replace('#', ''); fill = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)); },
        measureText: (t) => ({ width: String(t).length * 10 }),
        fillText() {},
        fillRect(x, y, w, h) {
          const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
          const x1 = Math.min(c.width, Math.round(x + w)), y1 = Math.min(c.height, Math.round(y + h));
          for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
            const i = (yy * c.width + xx) * 4;
            c.data[i] = fill[0]; c.data[i + 1] = fill[1]; c.data[i + 2] = fill[2]; c.data[i + 3] = 255;
          }
        },
      };
    },
  };
  return c;
}

test('the QR code scans back to the exact booking link', () => {
  for (const url of [
    'https://fullchair.marlon615.workers.dev/b/sharp-cuts',
    'https://fullchair.test/b/the-very-long-business-name-for-a-salon-on-hope-road-kingston-2',
  ]) {
    const matrix = qrMatrix(url);
    assert.ok(matrix.length >= 21 && matrix.length % 4 === 1, 'a real QR size');
    const canvas = fakeCanvas();
    canvas.width = 400; canvas.height = 400;
    drawQr(canvas.getContext('2d'), matrix, 0, 0, 400);
    const found = jsQR(canvas.data, 400, 400);
    assert.ok(found, `scans: ${url}`);
    assert.equal(found.data, url);
  }
});

test('the printable QR card is big, white, and scans to the booking link', () => {
  const url = 'https://fullchair.test/b/sharp-cuts';
  const canvas = drawQrCard(fakeCanvas(), { url, businessName: 'Sharp Cuts Barbershop' });
  assert.equal(canvas.width, 1200);
  assert.equal(canvas.height, 1600);
  assert.deepEqual([...canvas.data.slice(0, 4)], [255, 255, 255, 255], 'white paper background');
  const found = jsQR(canvas.data, canvas.width, canvas.height);
  assert.ok(found, 'the card scans');
  assert.equal(found.data, url);
  assert.equal(qrFileName('sharp-cuts'), 'fullchair-qr-sharp-cuts.png');
  assert.equal(qrFileName('a/../b'), 'fullchair-qr-ab.png');
});

test('Show my QR is one tap away and downloads a picture to print', () => {
  const app = pub('app.js');
  assert.match(app, /qr: qrView/, 'the #/qr screen exists');
  assert.ok((app.match(/'#\/qr'/g) || []).length >= 3, 'buttons on Today, More and the booking link screen');
  assert.match(app, /'Show my QR'/);
  assert.match(app, /Download to print/);
  assert.match(app, /canvas\.toBlob/);
  assert.match(app, /download: fileName/);
  assert.match(app, /import\('\/qr\.js'\)/, 'the QR code is only loaded when opened');
  // Made on the phone itself, never by an outside QR service.
  for (const code of [pub('qr.js'), app]) assert.doesNotMatch(code, /qrserver|chart\.googleapis|quickchart|goqr/i);
  const sw = pub('sw.js');
  assert.match(sw, /'\/qr\.js'/);
  assert.match(sw, /'\/vendor\/qrcode\.js'/);
});

test('the QR files are served from our own site as JavaScript', async () => {
  const env = makeEnv();
  for (const path of ['/qr.js', '/vendor/qrcode.js']) {
    const r = await call(env, 'GET', path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), /javascript/);
  }
  assert.match(pub('vendor/qrcode.js'), /Licensed under the MIT license/);
});

test('the booking page shows every service price to the client, including a free one', async () => {
  const env = makeEnv();
  const { client, worker } = await signup(env);
  const add = await call(env, 'POST', '/api/services', { client, body: { name: 'Free consultation', duration_min: 15, price_cents: 0 } });
  assert.equal(add.status, 201);
  const own = await services(env, client);
  const p = await call(env, 'GET', `/api/public/${worker.slug}`);
  assert.equal(p.status, 200);
  assert.equal(p.data.services.length, own.filter((s) => s.active !== 0).length);
  for (const s of p.data.services) assert.equal(typeof s.price_cents, 'number', `${s.name} has a price`);
  assert.equal(p.data.services.find((s) => s.name === 'Free consultation').price_cents, 0);
  assert.ok(p.data.services.some((s) => s.price_cents > 0));

  // Every service row on the page prints its price, and a free service shows J$0 (not blank).
  const book = pub('book.js');
  assert.match(book, /prof\.services\.map\(\(s\) =>[\s\S]{0,900}money\(s\.price_cents, cur\)/);
  assert.equal(money(0, 'JMD'), 'J$0');
  assert.equal(money(450000, 'JMD'), 'J$4,500');
  assert.equal(money(2550, 'USD'), 'US$25.50');
});

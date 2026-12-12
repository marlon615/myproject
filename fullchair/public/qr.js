// "Show my QR": the worker's booking link as a big QR code, and a print-ready card to download.
// The QR code is made on the phone itself with a vendored MIT library (no outside service).
import qrcode from './vendor/qrcode.js';

/** The QR code as a square grid of true (dark) / false (light) modules. */
export function qrMatrix(text) {
  const q = qrcode(0, 'M'); // smallest size that fits; medium error correction survives a scuffed print
  q.addData(String(text), 'Byte');
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
}

/** Draw the matrix into a square area of a 2D canvas context, with the 4-module quiet zone scanners need. */
export function drawQr(ctx, matrix, x, y, size) {
  const n = matrix.length + 8;
  const cell = size / n;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c]) ctx.fillRect(Math.floor(x + (c + 4) * cell), Math.floor(y + (r + 4) * cell), Math.ceil(cell), Math.ceil(cell));
    }
  }
}

function fitText(ctx, text, maxWidth, size, weight) {
  let s = size;
  do {
    ctx.font = `${weight} ${s}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
    if (ctx.measureText(text).width <= maxWidth) break;
    s -= 2;
  } while (s > 18);
  return s;
}

/**
 * A print-ready card (1200 x 1600, white, prints well on any printer):
 * business name, "Scan to book", the QR code, the link written out, and "Booking by FullChair".
 */
export function drawQrCard(canvas, { url, businessName }) {
  const W = 1200, H = 1600, pad = 100;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = '#111111';
  fitText(ctx, businessName, W - pad * 2, 76, 800);
  ctx.fillText(businessName, W / 2, 190);

  ctx.fillStyle = '#9a7a3a';
  fitText(ctx, 'Scan to book your next visit', W - pad * 2, 48, 600);
  ctx.fillText('Scan to book your next visit', W / 2, 270);

  const qrSize = 900;
  drawQr(ctx, qrMatrix(url), (W - qrSize) / 2, 330, qrSize);

  const shown = url.replace(/^https?:\/\//, '');
  ctx.fillStyle = '#333333';
  fitText(ctx, shown, W - pad * 2, 40, 500);
  ctx.fillText(shown, W / 2, 1330);

  ctx.fillStyle = '#888888';
  fitText(ctx, 'Point your phone camera at the code', W - pad * 2, 34, 400);
  ctx.fillText('Point your phone camera at the code', W / 2, 1400);

  ctx.fillStyle = '#b08d4a';
  ctx.font = '600 30px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  ctx.fillText('Booking by FullChair', W / 2, 1520);
  return canvas;
}

export function qrFileName(slug) {
  return `fullchair-qr-${String(slug || 'booking').replace(/[^a-z0-9-]/gi, '')}.png`;
}

// Table QR cards, made on the device with a vendored MIT library (no outside service).
import qrcode from '../vendor/qrcode.js';

export function qrMatrix(text) {
  const q = qrcode(0, 'M');
  q.addData(String(text), 'Byte');
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
}

export function drawQr(ctx, matrix, x, y, size) {
  const n = matrix.length + 8, cell = size / n;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(x, y, size, size);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < matrix.length; r++) for (let c = 0; c < matrix.length; c++) {
    if (matrix[r][c]) ctx.fillRect(Math.floor(x + (c + 4) * cell), Math.floor(y + (r + 4) * cell), Math.ceil(cell), Math.ceil(cell));
  }
}

function fit(ctx, text, max, size, weight) {
  let s = size;
  do { ctx.font = `${weight} ${s}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`; if (ctx.measureText(text).width <= max) break; s -= 2; } while (s > 16);
}

/** One table card (800 x 1100): restaurant name, table number, "Scan for the menu", the code, and the free-treat line. */
export function drawTableCard(canvas, { url, name, table, treat }) {
  const W = 800, H = 1100;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#2b211b'; fit(ctx, name, W - 120, 60, 800); ctx.fillText(name, W / 2, 110);
  ctx.fillStyle = '#b4532a'; fit(ctx, `Table ${table}`, W - 120, 46, 700); ctx.fillText(`Table ${table}`, W / 2, 175);
  drawQr(ctx, qrMatrix(url), 120, 215, 560);
  ctx.fillStyle = '#2b211b'; fit(ctx, 'Scan for the menu and to order', W - 100, 40, 700); ctx.fillText('Scan for the menu and to order', W / 2, 850);
  if (treat) { ctx.fillStyle = '#6f625a'; fit(ctx, treat, W - 100, 32, 500); ctx.fillText(treat, W / 2, 910); }
  ctx.fillStyle = '#9a8f88'; ctx.font = '500 24px system-ui, sans-serif'; ctx.fillText('Point your phone camera at the code', W / 2, 1030);
  return canvas;
}

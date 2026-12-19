// QR codes made on the device with a vendored MIT library (no outside service).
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

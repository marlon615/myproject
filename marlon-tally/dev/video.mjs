// Makes fake camera videos (y4m) for the headless browser test: a close-up of one tin (set-up photo) and a shelf row.
import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const W = 640, H = 480;
function tin(ctx, x, y, w, h, kind = 'betty') {
  ctx.save(); ctx.translate(x, y);
  const g = ctx.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#9aa'); g.addColorStop(0.4, '#eef'); g.addColorStop(1, '#889');
  ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(0, 0, w, h, w * 0.08); ctx.fill();
  if (kind === 'betty') {
    ctx.fillStyle = '#1d4ed8'; ctx.fillRect(0, h * 0.25, w, h * 0.5);
    ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.round(w * 0.24)}px sans-serif`; ctx.textAlign = 'center'; ctx.fillText('BETTY', w / 2, h * 0.47);
    ctx.fillStyle = '#facc15'; ctx.font = `bold ${Math.round(w * 0.14)}px sans-serif`; ctx.fillText('MILK', w / 2, h * 0.64);
    ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(w * 0.8, h * 0.18, w * 0.1, 0, 7); ctx.fill();
  } else {
    ctx.fillStyle = '#166534'; ctx.fillRect(0, h * 0.2, w, h * 0.6);
    ctx.fillStyle = '#fde047'; ctx.font = `bold ${Math.round(w * 0.2)}px sans-serif`; ctx.textAlign = 'center'; ctx.fillText('GINGER', w / 2, h * 0.5);
  }
  ctx.restore();
}
function frameToYuv(cv) {
  const { data } = cv.getContext('2d').getImageData(0, 0, W, H);
  const Y = Buffer.alloc(W * H), U = Buffer.alloc(W * H / 4), V = Buffer.alloc(W * H / 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
    Y[y * W + x] = Math.max(0, Math.min(255, 0.299 * r + 0.587 * g + 0.114 * b));
    if (!(y & 1) && !(x & 1)) { const j = (y >> 1) * (W >> 1) + (x >> 1); U[j] = Math.max(0, Math.min(255, 128 - 0.168736 * r - 0.331264 * g + 0.5 * b)); V[j] = Math.max(0, Math.min(255, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b)); }
  }
  return Buffer.concat([Buffer.from('FRAME\n'), Y, U, V]);
}
function video(file, draw, frames = 30) {
  const parts = [Buffer.from(`YUV4MPEG2 W${W} H${H} F15:1 Ip A1:1 C420jpeg\n`)];
  for (let f = 0; f < frames; f++) { const cv = createCanvas(W, H); draw(cv.getContext('2d'), f); parts.push(frameToYuv(cv)); }
  writeFileSync(file, Buffer.concat(parts));
}
const bg = (ctx) => { ctx.fillStyle = '#b8ad98'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#5b3d22'; ctx.fillRect(0, H * 0.82, W, 24); };
// Close-up of one tin, as the set-up screen asks (product in the middle box).
export { tin, bg, W, H };
if (process.argv[1]?.endsWith('video.mjs')) {
video('/tmp/closeup.y4m', (ctx, f) => { bg(ctx); tin(ctx, 120 - 200, 150, 150, 210, 'ginger'); tin(ctx, 245 + (f % 3), 100, 150, 230); });
// A shelf row seen from the front: 6 Betty tins, then 3 ginger beer.
video('/tmp/row.y4m', (ctx, f) => { bg(ctx); const j = f % 4 - 2; for (let i = 0; i < 6; i++) tin(ctx, 18 + i * 66 + j, 230, 60, 85); for (let i = 0; i < 3; i++) tin(ctx, 430 + i * 66 + j, 230, 60, 85, 'ginger'); });
console.log('ok');
}

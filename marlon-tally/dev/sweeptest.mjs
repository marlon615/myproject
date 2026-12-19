import { createCanvas } from '@napi-rs/canvas';
import { Sweep, grey, SWEEP } from '../public/shared/sweep.js';
let S = Number(process.env.MC_SEED || 3); const R = () => { S = (S * 1664525 + 1013904223) >>> 0; return S / 4294967296; };
let ok = 0, tot = 0, items = 0, errs = 0;
for (let t = 0; t < 12; t++) {
  const deep = 3 + Math.floor(R() * 14), pitch = 50 + R() * 40, lanes = 3;
  const L = Math.max(Math.round(deep * pitch + 200), 560); // the shelf runs on past the row, so the camera always has room to move
  const world = createCanvas(lanes * pitch + 40, L), c = world.getContext('2d');
  c.fillStyle = '#3a2d1f'; c.fillRect(0, 0, world.width, L);
  for (let i = 0; i < deep; i++) for (let j = 0; j < lanes; j++) {
    const cx = 20 + pitch * (j + 0.5), cy = 100 + pitch * (i + 0.5);
    c.fillStyle = '#c8c8c8'; c.beginPath(); c.arc(cx, cy, pitch * 0.46, 0, 7); c.fill();
    c.fillStyle = '#e8e8e8'; c.beginPath(); c.arc(cx, cy, pitch * 0.36, 0, 7); c.fill();
    c.fillStyle = '#999'; c.fillRect(cx - 6, cy - pitch * 0.25, 12, 6);
  }
  // camera: 300x400 view, moves from front (bottom) to back (top) with uneven speed
  const vw = Math.min(world.width, 300), vh = 400, cam = createCanvas(SWEEP.w, SWEEP.h), cc = cam.getContext('2d');
  const sw = new Sweep();
  let y = L - vh; const x = (world.width - vw) / 2;
  while (y > 0) {
    cc.drawImage(world, x + (R() - 0.5) * 4, y, vw, vh, 0, 0, SWEEP.w, SWEEP.h);
    sw.add(grey(cc.getImageData(0, 0, SWEEP.w, SWEEP.h).data));
    const step = 8 + R() * 22; if (process.env.TRUE) (globalThis.TR ||= []).push(Math.round(step * SWEEP.h / vh * 10) / 10); y -= step;
  }
  const r = sw.result(); tot++; r.travel = Math.round(sw.cum.y); r.trueTravel = Math.round((L - vh - y) * SWEEP.h / vh); if (r.n === deep) ok++; items += deep; errs += Math.abs(r.n - deep);
  if (process.env.TRUE && t === +process.env.TRUE) { const b = sw.best(); console.log('way', b.ax, b.sg, sw.tracks.map((k) => k.ax + k.sg + ':' + k.cost.toFixed(1)).join(' ')); console.log('true', globalThis.TR.join(' ')); console.log('est ', b.moves.slice(1).map((m) => m.dy + '/' + m.dx).join(' ')); }
  globalThis.TR = [];
  console.log('deep', deep, 'got', r.n, 'byLength', r.byLength, 'pitch', r.pitch, 'travel', r.travel, 'true', r.trueTravel, 'truePitch', Math.round(pitch * SWEEP.h / vh), r.sure ? 'sure' : '');
}
console.log('exact', ok, '/', tot, 'items', items, 'off by', errs);

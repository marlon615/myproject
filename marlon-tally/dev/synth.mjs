import { createCanvas } from '@napi-rs/canvas';
import * as tf from '@tensorflow/tfjs-node';
import { teach, count, packFace, unpackFace } from '../public/shared/vision2.js';
let SEED = Number(process.env.MC_SEED || 7); const R = () => { SEED = (SEED * 1664525 + 1013904223) >>> 0; return SEED / 4294967296; };
const rnd = (a, b) => a + R() * (b - a);
const DESIGNS = [
  { id: 'ginger', name: 'GINGER BEER', bg: '#1e7a3c', fg: '#f4d03f', shape: 'can' },
  { id: 'cola', name: 'COLA', bg: '#c0392b', fg: '#ffffff', shape: 'can' },
  { id: 'lemon', name: 'LEMON LIME', bg: '#f1c40f', fg: '#27ae60', shape: 'can' },
  { id: 'water', name: 'SPRING', bg: '#d6eaf8', fg: '#2e86c1', shape: 'bottle' },
  { id: 'punch', name: 'PUNCH', bg: '#8e44ad', fg: '#f39c12', shape: 'bottle' },
  { id: 'crackers', name: 'CRACKERS', bg: '#e67e22', fg: '#5d2e0c', shape: 'box' },
  { id: 'soap', name: 'SOAP', bg: '#ffffff', fg: '#e91e63', shape: 'box' },
  { id: 'oil', name: 'MOTOR OIL', bg: '#212f3d', fg: '#f7dc6f', shape: 'bottle' },
];
const DIMS = { can: [60, 112], bottle: [48, 150], box: [90, 120] };
function drawItem(ctx, d, x, y, s, light = 1) {
  const [w0, h0] = DIMS[d.shape]; const w = w0 * s, h = h0 * s;
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = d.bg; ctx.beginPath(); ctx.roundRect(0, 0, w, h, d.shape === 'box' ? 3 : w * 0.2); ctx.fill();
  ctx.fillStyle = d.fg; ctx.fillRect(0, h * 0.35, w, h * 0.08);
  ctx.beginPath(); ctx.arc(w / 2, h * 0.22, w * 0.18, 0, 7); ctx.fill();
  ctx.font = `bold ${Math.round(w * 0.2)}px sans-serif`; ctx.textAlign = 'center';
  ctx.fillText(d.name.split(' ')[0], w / 2, h * 0.62);
  if (d.name.split(' ')[1]) ctx.fillText(d.name.split(' ')[1], w / 2, h * 0.75);
  ctx.fillStyle = `rgba(0,0,0,${0.25 * (1 - light) + 0.05})`; ctx.fillRect(0, 0, w, h);
  ctx.restore(); return [w, h];
}
const toTensor = (cv) => { const { data, width, height } = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height); const rgb = new Uint8Array(width * height * 3); for (let i = 0, j = 0; i < data.length; i += 4) { rgb[j++] = data[i]; rgb[j++] = data[i + 1]; rgb[j++] = data[i + 2]; } return tf.tensor3d(rgb, [height, width, 3], 'int32'); };
function teachPhoto(d) {
  const cv = createCanvas(720, 960), ctx = cv.getContext('2d');
  ctx.fillStyle = '#9a8b78'; ctx.fillRect(0, 0, 720, 960);
  // neighbours partly in view
  drawItem(ctx, DESIGNS[(DESIGNS.indexOf(d) + 1) % 8], -40, 300, 3);
  const s = 4.5 * (DIMS.can[1] / DIMS[d.shape][1]); const [w, h] = DIMS[d.shape].map((v) => v * s);
  const x = 360 - w / 2, y = 480 - h / 2; drawItem(ctx, d, x, y, s);
  return { t: toTensor(cv), box: { x: x / 720, y: y / 960, w: w / 720, h: h / 960 } };
}
function shelf(seed) {
  const W = 1280, H = 960, cv = createCanvas(W, H), ctx = cv.getContext('2d');
  ctx.fillStyle = '#d8d2c4'; ctx.fillRect(0, 0, W, H);
  const truth = {}; const s = rnd(0.9, 1.5); const light = rnd(0.6, 1);
  let y = 40;
  while (y < H - 100) {
    let x = rnd(5, 40); let rowH = 0;
    while (x < W - 60) {
      const d = DESIGNS[Math.floor(R() * DESIGNS.length)]; const n = 1 + Math.floor(R() * 5);
      for (let i = 0; i < n; i++) {
        const si = s * rnd(0.97, 1.03); const [w, h] = DIMS[d.shape].map((v) => v * si);
        if (x + w > W - 5) break;
        drawItem(ctx, d, x, y + (150 * s - h), si, light); truth[d.id] = (truth[d.id] || 0) + 1; x += w + rnd(2, 10); rowH = Math.max(rowH, h);
      }
      x += rnd(5, 25);
    }
    y += 150 * s + 10; ctx.fillStyle = '#6e4b2a'; ctx.fillRect(0, y - 8, W, 14); y += 20;
  }
  return { t: toTensor(cv), truth, cv };
}
const model = await tf.loadGraphModel('file:///home/user/model/model.json');
const products = [];
for (const d of DESIGNS) { const p = teachPhoto(d); const r = await teach(tf, model, p.t, p.box, (process.env.MC_FW || "3,6").split(",").map(Number)); products.push({ id: d.id, faces: r.faces.map((f) => unpackFace(packFace(f))), colours: process.env.NOCOL ? [] : [r.colour] }); }
if (process.env.DBG) {
  for (const d of DESIGNS.slice(0,4)) { const p = teachPhoto(d); const r = await count(tf, model, p.t, products, {threshold:0, margin:-1}); console.log('self', d.id, JSON.stringify(Object.fromEntries(Object.entries(r.counts).map(([k,v])=>[k,v.n+'@'+v.best.toFixed(2)])))); }
  const sh = shelf(9); const r = await count(tf, model, sh.t, products, {threshold:0, margin:-1});
  console.log('truth', JSON.stringify(sh.truth)); console.log(JSON.stringify(Object.fromEntries(Object.entries(r.counts).map(([k,v])=>[k,v.n+'@'+v.best.toFixed(2)]))));
  process.exit(0);
}
const opts = JSON.parse(process.argv[2] || '{}');
if (process.env.ONLY) { const want = process.env.ONLY.split(',').map(Number); for (let i = 0; i < 8; i++) { const sh = shelf(i); if (!want.includes(i)) continue; const r = await count(tf, model, sh.t, products, opts); console.log(i, JSON.stringify(sh.truth), JSON.stringify(Object.fromEntries(Object.entries(r.counts).map(([k,v])=>[k,v.n+'@'+(v.best||0).toFixed(2)])))); if (process.env.SAVE) { const c2 = sh.cv.getContext('2d'); c2.lineWidth = 3; c2.font = 'bold 16px sans-serif'; for (const f of r.found) { c2.strokeStyle = '#ff00ff'; c2.strokeRect(f.box.x * sh.cv.width, f.box.y * sh.cv.height, f.box.w * sh.cv.width, f.box.h * sh.cv.height); c2.fillStyle = '#000'; c2.fillText(f.id.slice(0,3) + ' ' + f.score.toFixed(2), f.box.x * sh.cv.width + 2, f.box.y * sh.cv.height + 16); } (await import('fs')).writeFileSync('/tmp/shelf'+i+'.png', sh.cv.toBuffer('image/png')); } } process.exit(0); }
let err = 0, tot = 0, exact = 0, lines = 0;
for (let i = 0; i < 8; i++) {
  const sh = shelf(i); const r = await count(tf, model, sh.t, products, opts);
  if (i === 0) { const fs = await import('fs'); fs.writeFileSync('/tmp/shelf0.png', sh.cv.toBuffer('image/png')); }
  const ids = new Set([...Object.keys(sh.truth), ...Object.keys(r.counts)]);
  const row = [];
  for (const id of ids) { const t = sh.truth[id] || 0, c = r.counts[id]?.n || 0; err += Math.abs(t - c); tot += t; lines++; if (t === c) exact++; row.push(`${id}:${c}/${t}`); }
  console.log(i, r.ms + 'ms', row.join(' '));
}
console.log('abs error', err, 'of', tot, 'exact lines', exact, '/', lines);

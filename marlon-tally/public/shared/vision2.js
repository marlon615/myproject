// Marlon Tally's on-phone product finder. Runs MobileNet V2 (TensorFlow.js) on the phone itself: no cloud,
// no monthly AI bill, works offline once the model is saved on the phone.
// Set-up: each product's photo is turned into its "face": a small grid of feature vectors (what each part of the
// label looks like). Counting: the shelf photo is turned into the same kind of grid, each likely product's face is
// slid over it at several sizes, and every place that matches well enough is one item. Overlaps are merged.
// It counts what the camera can see: items hidden behind the front row are not counted.
export const FEATURE_NODE = 'module_apply_default/MobilenetV2/expanded_conv_13/expand/Relu6';
const RAW = 576;      // vectors from the model
export const DIM = 256; // kept after a fixed projection (smaller, faster, smaller to store)
export const CELL = 16; // pixels per grid cell
export const FACE_WIDTHS = [3, 6]; // stored face widths in cells (height follows the shape). 11 tested: no better, 3x bigger to store
export const SETTINGS = {
  longSide: 1280,                             // shelf photo long side before counting (1280 finds small items far better than 960)
  sizes: [2, 3, 4, 5, 6, 7, 8, 10, 12, 14],  // product widths tried, in cells
  threshold: 0.22,                            // how alike a place must be to count (0 to 1)
  sureAt: 0.4,                                // above this the line is marked sure
  overlap: 0.3,
  spacing: 0.75,                              // two finds closer than this share of an item's width are one item
  colourMin: 0.45,                            // a find's colours must match the set-up photo's this much (0 to 1)
  shortlist: 30,                              // products tried in full per photo
};
const r32 = (v) => Math.max(32, Math.round(v / 32) * 32);

// Fixed random projection 576 -> 128 (same on every phone: seeded).
let PROJ = null;
function proj(tf) {
  if (PROJ) return PROJ;
  let s = 20261217;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const m = new Float32Array(RAW * DIM);
  for (let i = 0; i < m.length; i += 2) { // Box-Muller
    const u = Math.max(rnd(), 1e-9), v = rnd(), r = Math.sqrt(-2 * Math.log(u));
    m[i] = r * Math.cos(2 * Math.PI * v); if (i + 1 < m.length) m[i + 1] = r * Math.sin(2 * Math.PI * v);
  }
  PROJ = tf.keep(tf.tensor2d(m, [RAW, DIM]));
  return PROJ;
}

function feats(tf, model, img, w, h) {
  const P = proj(tf);
  return tf.tidy(() => {
    const x = tf.image.resizeBilinear(img.toFloat(), [h, w]).div(255).expandDims(0);
    const f0 = model.execute(x, FEATURE_NODE).squeeze([0]).sqrt();
    const [rows, cols] = f0.shape;
    let f = f0.sub(f0.mean([0, 1], true)).reshape([rows * cols, RAW]); if (DIM !== RAW) f = f.matMul(P); f = f.reshape([rows, cols, DIM]);
    f = f.div(f.norm('euclidean', 2, true).add(1e-6));
    return tf.keep(f);
  });
}

// ---------- colour check ----------
// A product's colours: a small histogram of hues (12 bins) plus 3 grey levels, taken from the middle of the item
// (where the label is). Two different products that look alike in shape (two silver tins) usually differ here.
export const COLOUR_BINS = 15;
function colourOf(px, W, H, box) {
  const h = new Float32Array(COLOUR_BINS);
  const x0 = (box.x + box.w * 0.2) * W, y0 = (box.y + box.h * 0.2) * H, bw = box.w * 0.6 * W, bh = box.h * 0.6 * H;
  const N = 20;
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
    const x = Math.min(W - 1, Math.max(0, Math.round(x0 + (b + 0.5) * bw / N))), y = Math.min(H - 1, Math.max(0, Math.round(y0 + (a + 0.5) * bh / N)));
    const i = (y * W + x) * 3, r = px[i] / 255, g = px[i + 1] / 255, bl = px[i + 2] / 255;
    const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl), d = mx - mn;
    if (mx < 0.12 || d / (mx || 1) < 0.25) { h[12 + (mx < 0.4 ? 0 : mx < 0.75 ? 1 : 2)]++; continue; }
    let hue = mx === r ? ((g - bl) / d) % 6 : mx === g ? (bl - r) / d + 2 : (r - g) / d + 4;
    hue = ((hue * 60) + 360) % 360;
    // soft bins: a colour near the edge of two hue bins counts in both, so a small light change can't flip it
    const f = hue / 30 - 0.5, lo = Math.floor(f), t = f - lo;
    h[(lo + 12) % 12] += 1 - t; h[(lo + 1) % 12] += t;
  }
  for (let i = 0; i < h.length; i++) h[i] /= N * N;
  return h;
}
// Lighting changes how bright greys look, so all greys count as one colour.
const colourMatch = (a, b) => { let s = Math.min(a[12] + a[13] + a[14], b[12] + b[13] + b[14]); for (let i = 0; i < 12; i++) s += Math.min(a[i], b[i]); return s; };
export function packColour(c) { return `0x${COLOUR_BINS}:` + btoa(String.fromCharCode(...Array.from(c, (v) => Math.round(v * 255)))); }
export function unpackColour(str) { const s = atob(String(str).split(':')[1]); return Float32Array.from(s, (ch) => ch.charCodeAt(0) / 255); }
export const isColour = (str) => String(str).startsWith('0x');

/** Turns a set-up photo into the product's faces (one per stored width). box: where the product is, 0..1. */
export async function teach(tf, model, img, box, widths = FACE_WIDTHS) {
  const H = img.shape[0], W = img.shape[1];
  const aspect = (box.h * H) / (box.w * W);
  const faces = [];
  for (const fw of widths) {
    const hk = Math.max(1, Math.round(fw * aspect));
    const scale = (fw * CELL) / (box.w * W);
    let w = r32(W * scale + CELL), h = r32(H * scale + CELL);
    const f = feats(tf, model, img, w, h);
    const t = tf.tidy(() => {
      const fr = f.shape[0], fc = f.shape[1];
      const crop = tf.image.cropAndResize(f.expandDims(0), [[box.y * h / CELL / fr, box.x * w / CELL / fc, (box.y + box.h) * h / CELL / fr, (box.x + box.w) * w / CELL / fc]], [0], [hk, fw]).squeeze([0]);
      return crop.div(crop.norm('euclidean', 2, true).add(1e-6));
    });
    const data = await t.data();
    t.dispose(); f.dispose();
    faces.push({ w: fw, h: hk, data: new Float32Array(data) });
  }
  const colour = colourOf(await img.data(), W, H, box);
  return { faces, aspect, colour };
}

/** A face stored small: one signed byte per number, base64. */
export function packFace(face) {
  const b = new Uint8Array(face.data.length);
  for (let i = 0; i < b.length; i++) b[i] = (Math.max(-127, Math.min(127, Math.round(face.data[i] * 400))) + 256) % 256;
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  return `${face.w}x${face.h}:` + btoa(s);
}
export function unpackFace(str) {
  const [dims, b64] = String(str).split(':');
  const [w, h] = dims.split('x').map(Number);
  const s = atob(b64);
  const data = new Float32Array(s.length);
  for (let i = 0; i < s.length; i++) data[i] = ((s.charCodeAt(i) << 24) >> 24) / 400;
  return { w, h, data };
}

function meansOf(tf, faces) {
  const means = new Float32Array(faces.length * DIM);
  faces.forEach(({ fc }, j) => {
    for (let a = 0; a < fc.w * fc.h; a++) for (let d = 0; d < DIM; d++) means[j * DIM + d] += fc.data[a * DIM + d];
  });
  return tf.tidy(() => { const m = tf.tensor2d(means, [faces.length, DIM]); return tf.keep(m.div(m.norm('euclidean', 1, true).add(1e-6))); });
}

/** Work done once per product list (not once per photo): each face's average look. Pass the result as opts.prepared. */
export function prepare(tf, products) {
  const faces = [];
  products.forEach((p, pi) => (p.faces || []).forEach((fc) => faces.push({ pi, fc })));
  return { faces: faces.length, means: faces.length ? meansOf(tf, faces) : null, dispose() { this.means?.dispose(); } };
}

const iou = (a, b) => { const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h); const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1); return i / (a.w * a.h + b.w * b.h - i); };
const inside = (p, b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
const centre = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/**
 * Counts products in a shelf photo (tensor [h, w, 3], 0-255).
 * products: [{ id, faces: [{w, h, data}] }]  (one face per set-up photo)
 * Returns { found: [{id, box, score}], counts: {id: {n, sure}}, ms }.
 */
export async function count(tf, model, img, products, opts = {}) {
  const S = { ...SETTINGS, ...opts };
  const t0 = Date.now();
  const H = img.shape[0], W = img.shape[1];
  const sc = S.longSide / Math.max(H, W);
  const f = feats(tf, model, img, r32(W * sc), r32(H * sc));
  const [rows, cols] = f.shape;
  const faces = [];
  products.forEach((p, pi) => (p.faces || []).forEach((fc) => faces.push({ pi, fc })));
  if (!faces.length) { f.dispose(); return { found: [], counts: {}, ms: Date.now() - t0 }; }

  // Shortlist: compare every face's average look with every grid cell; keep the products that show up most.
  let pick = faces;
  if (faces.length > S.shortlist) {
    const mn = S.prepared?.faces === faces.length ? S.prepared.means : meansOf(tf, faces);
    const top = tf.tidy(() => {
      const sim = tf.matMul(f.reshape([rows * cols, DIM]), mn, false, true); // cells x faces
      return tf.topk(sim.transpose(), 5).values.mean(1); // each face: its 5 best cells
    });
    if (!S.prepared) mn.dispose();
    const v = await top.data(); top.dispose();
    const order = [...v.keys()].sort((a, b) => v[b] - v[a]).slice(0, S.shortlist);
    pick = order.map((j) => faces[j]);
  }

  // Each face resized to each width; faces of the same size share one convolution.
  const groups = new Map();
  const byProduct = new Map();
  for (const it of pick) { if (!byProduct.has(it.pi)) byProduct.set(it.pi, []); byProduct.get(it.pi).push(it.fc); }
  for (const [pi, list] of byProduct) for (const k of S.sizes) {
    // the stored face closest in size to this width (each set-up photo's faces are all used)
    const photos = new Map();
    for (const fc of list) { const key = fc.photo ?? 0; if (!photos.has(key)) photos.set(key, []); photos.get(key).push(fc); }
    for (const set of photos.values()) {
      const fc = set.reduce((a, b) => (Math.abs(Math.log(b.w / k)) < Math.abs(Math.log(a.w / k)) ? b : a));
      const aspect = fc.h / fc.w;
      {
      const hk = Math.max(1, Math.round(k * aspect));
      if (hk > rows || k > cols) continue;
      const key = hk + 'x' + k;
      if (!groups.has(key)) groups.set(key, { hk, k, list: [] });
      groups.get(key).list.push({ pi, fc });
      }
    }
  }
  const cands = [];
  for (const g of groups.values()) {
    const n = g.list.length, area = g.hk * g.k;
    const out = tf.tidy(() => {
      const kernels = g.list.map(({ fc }) => {
        const t = tf.tensor3d(fc.data, [fc.h, fc.w, DIM]);
        const rz = tf.image.resizeBilinear(t, [g.hk, g.k], true);
        return rz.div(rz.norm('euclidean', 2, true).add(1e-6)).div(area);
      });
      const kern = tf.stack(kernels, 3); // [hk, k, DIM, n]
      return tf.conv2d(f.expandDims(0), kern, 1, 'valid').squeeze([0]);
    });
    const v = await out.data();
    const [orows, ocols] = out.shape; out.dispose();
    for (let r = 0; r < orows; r++) for (let c = 0; c < ocols; c++) for (let j = 0; j < n; j++) {
      const s = v[(r * ocols + c) * n + j];
      if (s >= S.threshold) cands.push({ p: g.list[j].pi, score: s, box: { x: c / cols, y: r / rows, w: g.k / cols, h: g.hk / rows } });
    }
  }
  f.dispose();
  cands.sort((a, b) => b.score - a.score);
  // Colours: a find must look like the product's set-up photo in colour too (if the product has colours stored).
  const px = products.some((p) => p.colours?.length) ? await img.data() : null;
  const near = (a, b) => {
    const ca = centre(a), cb = centre(b);
    return Math.abs(ca.x - cb.x) < S.spacing * Math.max(a.w, b.w) && Math.abs(ca.y - cb.y) < S.spacing * Math.max(a.h, b.h);
  };
  const kept = [];
  for (const c of cands) {
    const cc = centre(c.box);
    if (kept.some((k) => iou(k.box, c.box) > S.overlap || inside(cc, k.box) || inside(centre(k.box), c.box) || near(k.box, c.box))) continue;
    const cols = products[c.p].colours;
    if (px && cols?.length) {
      const here = colourOf(px, W, H, c.box);
      c.colour = Math.max(...cols.map((k) => colourMatch(here, k)));
      if (c.colour < S.colourMin) continue;
    }
    kept.push(c);
  }
  const counts = {};
  for (const k of kept) {
    const id = products[k.p].id;
    const e = counts[id] || (counts[id] = { n: 0, sure: true });
    e.n++;
    if (k.score < S.sureAt) e.sure = false;
  }
  return { found: kept.map((k) => ({ id: products[k.p].id, box: k.box, score: +k.score.toFixed(3) })), counts, ms: Date.now() - t0 };
}

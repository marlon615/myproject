// The camera engine, loaded in the background by the counting page: TensorFlow.js, the product finder and the
// over-the-top counter. Everything runs on the phone; nothing is sent anywhere while it looks.
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-core/dist/public/chained_ops/register_all_chained_ops'; // tensor.toFloat() etc., used by the finder
import '@tensorflow/tfjs-backend-webgl';
import '@tensorflow/tfjs-backend-cpu';
import { loadGraphModel } from '@tensorflow/tfjs-converter';
import { teach, count, prepare, packFace, unpackFace, packColour, unpackColour, isColour, SETTINGS } from './shared/vision2.js';
import { Sweep, SWEEP, grey } from './shared/sweep.js';

let model = null;
let ready = null;
let backend = '';

/** Load the model once (about 14 MB the first time, then kept on the phone). */
export function load(onProgress) {
  if (ready) return ready;
  ready = (async () => {
    for (const b of ['webgl', 'cpu']) {
      try { if (await tf.setBackend(b)) { backend = b; break; } } catch { /* next */ }
    }
    await tf.ready();
    model = await loadGraphModel('/m/model.json', { onProgress });
    // Warm up so the first real look is fast.
    const t0 = performance.now();
    tf.tidy(() => model.execute(tf.zeros([1, 224, 224, 3]), 'module_apply_default/MobilenetV2/expanded_conv_13/expand/Relu6'));
    return { backend, warmMs: Math.round(performance.now() - t0) };
  })();
  ready.catch(() => { ready = null; });
  return ready;
}

// ---------- products ----------
let products = [];
let prepared = null;

/** products: [{ id, name, faces: [[packed, packed, packed], ...] }] (one list per set-up photo) */
export function setProducts(list) {
  products = list.filter((p) => p.faces?.length).map((p) => ({
    id: p.id,
    faces: p.faces.flatMap((photo, i) => photo.filter((s) => !isColour(s)).map((s) => ({ ...unpackFace(s), photo: i }))),
    colours: p.faces.flatMap((photo) => photo.filter(isColour).map(unpackColour)),
  }));
  prepared?.dispose();
  prepared = model && products.length ? prepare(tf, products) : null;
  return products.length;
}

function frame(video, longSide) {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) return null;
  return tf.tidy(() => {
    const t = tf.browser.fromPixels(video);
    const sc = longSide / Math.max(w, h);
    return sc < 1 ? tf.image.resizeBilinear(t, [Math.round(h * sc), Math.round(w * sc)]).toInt() : t;
  });
}

/**
 * Step 1, the front: which product is this, and how many are in the front row.
 * Returns { id, across, score, boxes, ms } or null.
 */
export async function lookFront(video, { longSide = 640 } = {}) {
  if (!model || !products.length) return null;
  if (!prepared) prepared = prepare(tf, products);
  const img = frame(video, longSide);
  if (!img) return null;
  try {
    const r = await count(tf, model, img, products, { longSide, prepared });
    let best = null;
    for (const [id, c] of Object.entries(r.counts)) {
      const top = Math.max(...r.found.filter((f) => f.id === id).map((f) => f.score));
      if (!best || c.n > best.across || (c.n === best.across && top > best.score)) best = { id, across: c.n, score: top, sure: c.sure };
    }
    if (!best) return { id: null, ms: r.ms };
    return { ...best, boxes: r.found.filter((f) => f.id === best.id).map((f) => f.box), ms: r.ms };
  } finally { img.dispose(); }
}

// ---------- step 2: over the top ----------
const small = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(SWEEP.w, SWEEP.h) : Object.assign(document.createElement('canvas'), { width: SWEEP.w, height: SWEEP.h });
const sctx = small.getContext('2d', { willReadFrequently: true });
let sweep = null;
export function sweepStart() { sweep = new Sweep(); }
/** Add the current video frame; returns the running result { n, sure, pitch }. */
export function sweepAdd(video) {
  if (!sweep) sweepStart();
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return null;
  // Portrait crop of the frame's middle, shrunk.
  const ar = SWEEP.w / SWEEP.h;
  let cw = w, ch = Math.round(w / ar);
  if (ch > h) { ch = h; cw = Math.round(h * ar); }
  sctx.drawImage(video, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, SWEEP.w, SWEEP.h);
  sweep.add(grey(sctx.getImageData(0, 0, SWEEP.w, SWEEP.h).data));
  return sweep.lines.length >= 6 ? sweep.result() : { n: 0, sure: false };
}
export function sweepResult() { return sweep && sweep.lines.length >= 6 ? sweep.result() : { n: 0, sure: false }; }
export function sweepFrames() { return sweep ? sweep.lines.length : 0; }

// ---------- set-up: teaching a product's look ----------
/** box: where the one product is in the picture (0..1). Returns the packed faces for the server. */
export async function teachFrom(source, box) {
  await load();
  const img = tf.tidy(() => {
    const t = tf.browser.fromPixels(source);
    const [h, w] = t.shape; const sc = 960 / Math.max(h, w);
    return sc < 1 ? tf.image.resizeBilinear(t, [Math.round(h * sc), Math.round(w * sc)]).toInt() : t;
  });
  try {
    const r = await teach(tf, model, img, box);
    return [...r.faces.map(packFace), packColour(r.colour)];
  } finally { img.dispose(); }
}

export function info() { return { backend, settings: SETTINGS, products: products.length }; }

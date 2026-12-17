// Counting how deep a row goes: the worker moves the phone over the tops of the row, from front to back.
// Each video frame is shrunk to a small grey picture. How far the picture moved since the last frame is measured
// (block matching), and a thin band across the middle of each frame is laid down at that place, building one long
// strip of the row's tops, like a scanner. Can tops and caps repeat along the strip; the repeats are counted.
export const SWEEP = { w: 96, h: 128, maxShift: 14, minPitch: 5, maxPitch: 70 };

/** Grey picture (Uint8Array w*h) from RGBA pixels already drawn at SWEEP.w x SWEEP.h. */
export function grey(rgba, w = SWEEP.w, h = SWEEP.h) {
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return g;
}

/** How far (dx, dy) the picture moved from a to b. */
export function shift(a, b, w = SWEEP.w, h = SWEEP.h, max = SWEEP.maxShift) {
  let best = Infinity, bx = 0, by = 0;
  const x0 = max, x1 = w - max, y0 = max, y1 = h - max;
  for (let dy = -max; dy <= max; dy++) for (let dx = -max; dx <= max; dx += 1) {
    let s = 0;
    for (let y = y0; y < y1; y += 3) {
      const ra = y * w, rb = (y + dy) * w + dx;
      for (let x = x0; x < x1; x += 3) { const d = a[ra + x] - b[rb + x]; s += d < 0 ? -d : d; }
      if (s >= best) break;
    }
    if (s < best) { best = s; bx = dx; by = dy; }
  }
  return { dx: -bx, dy: -by };
}

export class Sweep {
  constructor() { this.prev = null; this.pos = 0; this.axis = null; this.cum = { x: 0, y: 0 }; this.lines = []; }
  /** Add one frame (grey picture). */
  add(g) {
    const { w, h } = SWEEP;
    if (this.prev) {
      const s = shift(this.prev, g);
      this.cum.x += s.dx; this.cum.y += s.dy;
      this.lines.push({ s, band: this.band(g) });
    } else this.lines.push({ s: { dx: 0, dy: 0 }, band: this.band(g) });
    this.prev = g;
    return this.lines.length;
  }
  band(g) {
    const { w, h } = SWEEP;
    const col = new Float32Array(h), row = new Float32Array(w);
    for (let y = 0; y < h; y++) for (let x = Math.floor(w * 0.3); x < Math.floor(w * 0.7); x++) col[y] += g[y * w + x];
    for (let x = 0; x < w; x++) for (let y = Math.floor(h * 0.3); y < Math.floor(h * 0.7); y++) row[x] += g[y * w + x];
    return { col, row };
  }
  /** The long strip of the row, along the way the phone moved. */
  strip() {
    const alongY = Math.abs(this.cum.y) >= Math.abs(this.cum.x);
    const { w, h } = SWEEP;
    const n = alongY ? h : w;
    const total = Math.abs(alongY ? this.cum.y : this.cum.x) + n + 2;
    const sum = new Float32Array(total), cnt = new Float32Array(total);
    const sign = Math.sign(alongY ? this.cum.y : this.cum.x) || 1;
    let p = sign > 0 ? 0 : total - n - 1;
    for (const { s, band } of this.lines) {
      p += sign > 0 ? (alongY ? s.dy : s.dx) : (alongY ? s.dy : s.dx);
      const v = alongY ? band.col : band.row;
      // moving forward makes the picture slide the other way: lay each line where it sits on the strip
      for (let i = 0; i < n; i++) { const k = Math.round(p) + (sign > 0 ? -i + n - 1 : i); if (k >= 0 && k < total) { sum[k] += v[i]; cnt[k]++; } }
    }
    const out = [];
    for (let i = 0; i < total; i++) if (cnt[i]) out.push(sum[i] / cnt[i]);
    return out;
  }
  /** How many items deep, from the repeats in the strip. */
  result() {
    const s = this.strip();
    return countRepeats(s);
  }
}

/** Repeating bumps in a line of numbers: the spacing (from self-similarity), then the bumps at that spacing. */
export function countRepeats(sig) {
  const n = sig.length;
  if (n < 20) return { n: 0, pitch: 0, sure: false };
  // remove slow light changes
  const k = 25, d = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let j = Math.max(0, i - k); j <= Math.min(n - 1, i + k); j++) { s += sig[j]; c++; } d[i] = sig[i] - s / c; }
  let e0 = 0; for (let i = 0; i < n; i++) e0 += d[i] * d[i];
  let bestP = 0, bestR = 0;
  const ac = [];
  for (let p = SWEEP.minPitch; p <= Math.min(SWEEP.maxPitch, Math.floor(n / 2)); p++) {
    let s = 0; for (let i = 0; i + p < n; i++) s += d[i] * d[i + p];
    ac[p] = s / (e0 || 1);
  }
  for (let p = SWEEP.minPitch + 1; p < ac.length - 1; p++) if (ac[p] > ac[p - 1] && ac[p] >= ac[p + 1] && ac[p] > bestR) { bestR = ac[p]; bestP = p; }
  if (!bestP) return { n: 0, pitch: 0, sure: false };
  // where the row is: the stretch where the strip is busy (tops), not the plain shelf or back wall
  const en = new Float32Array(n); const h2 = Math.floor(bestP / 2);
  for (let i = 0; i < n; i++) { let s2 = 0, c = 0; for (let j = Math.max(0, i - h2); j <= Math.min(n - 1, i + h2); j++) { s2 += Math.abs(d[j]); c++; } en[i] = s2 / c; }
  let mx = 0; for (let i = 0; i < n; i++) mx = Math.max(mx, en[i]);
  let a = 0, b = n - 1; while (a < n && en[a] < mx * 0.35) a++; while (b > a && en[b] < mx * 0.35) b--;
  const byLength = Math.max(0, Math.round((b - a + 1) / bestP));
  // count bumps at least 0.6 spacing apart, inside the row, big enough
  const sm = new Float32Array(n); const r = Math.max(1, Math.floor(bestP / 4));
  for (let i = 0; i < n; i++) { let s2 = 0, c = 0; for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) { s2 += d[j]; c++; } sm[i] = s2 / c; }
  let top = 0; for (let i = a; i <= b; i++) top = Math.max(top, sm[i]);
  const gap = Math.floor(bestP * 0.6);
  let peaks = 0, last = -Infinity;
  for (let i = Math.max(1, a); i < Math.min(n - 1, b + 1); i++) if (sm[i] > top * 0.3 && sm[i] >= sm[i - 1] && sm[i] > sm[i + 1] && i - last >= gap) { peaks++; last = i; }
  return { n: peaks, pitch: bestP, byLength, sure: bestR > 0.35 && Math.abs(peaks - byLength) <= 1 };
}

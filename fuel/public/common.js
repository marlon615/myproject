// Helpers for every screen: building elements, talking to the server (or the in-page demo), the offline outbox,
// photos, a toast, and small formatters.
import { APP_NAME } from './shared/brand.js';
export { APP_NAME };

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Build an element: h('div', { class: 'card', onclick }, 'text', child). Text is always text, never markup. */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only ever our own fixed markup
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(3)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
/** Append children, flattening lists and skipping empty values (append() alone would print them as text). */
export function put(el, ...kids) {
  for (const kid of kids.flat(5)) if (kid !== null && kid !== undefined && kid !== false && kid !== '') el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class ApiError extends Error { constructor(status, message, data) { super(message); this.status = status; this.data = data; } }

// The demo runs the real server code inside the page (public/local.js); everything else goes to the server.
let local = null;
export function useLocal(fn) { local = fn; }
export const isLocal = () => Boolean(local);

export async function api(method, path, body, key) {
  if (local) {
    const { status, data } = await local(method, path, body, key);
    if (status >= 400) throw new ApiError(status, data?.error || 'Something went wrong.', data);
    return data;
  }
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['x-key'] = key;
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "You're offline right now. Everything is saved on this phone and will send itself.");
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'Something went wrong. Please try again.', data);
  return data;
}

let toastTimer;
export function toast(text, kind = '') {
  let t = $('#toast');
  if (!t) { t = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(t); }
  t.textContent = text;
  t.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 3600);
}

export const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* blocked */ } },
};

/** Keys from private links arrive after "#key=" so they never reach server logs; keep them on this device. */
export function linkKey(name) {
  const m = location.hash.match(/key=([^&]+)/);
  if (m) { store.set(name, decodeURIComponent(m[1])); try { history.replaceState(null, '', location.pathname); } catch { /* demo frame */ } }
  return store.get(name);
}

export function randomId(prefix = '', n = 16) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return prefix + [...a].map((b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
}

// ---------- photos ----------
/** Shrink a photo on the phone before it is saved or sent (long side 1400 px, JPEG). */
export async function shrinkPhoto(file, max = 1400, quality = 0.72) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let out = c.toDataURL('image/jpeg', quality);
    if (out.length > 1_100_000) out = c.toDataURL('image/jpeg', 0.5);
    return out;
  } finally { URL.revokeObjectURL(url); }
}

/** A "take a photo" button that hands back the shrunk photo as a data URL. */
export function photoButton(label, onPhoto, { capture = true, cls = 'btn-soft' } = {}) {
  const input = h('input', { type: 'file', accept: 'image/*', class: 'hidden', ...(capture ? { capture: 'environment' } : {}) });
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try { onPhoto(await shrinkPhoto(f), f); } catch { toast('That photo could not be opened. Please try again.', 'bad'); }
  });
  const b = h('button', { type: 'button', class: cls, onclick: () => input.click() }, label);
  return h('span', { class: 'photo-btn' }, b, input);
}

// Photos waiting to be sent are kept in IndexedDB (they are too big for ordinary storage). Falls back to memory.
const mem = new Map();
function idb() {
  return new Promise((ok) => {
    try {
      const r = indexedDB.open('fuel-photos', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('p');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ok(null);
    } catch { ok(null); }
  });
}
async function tx(mode, fn) {
  const db = await idb();
  if (!db) return fn(null);
  return new Promise((ok) => { const t = db.transaction('p', mode); const s = t.objectStore('p'); const out = fn(s); t.oncomplete = () => ok(out?.result ?? out); t.onerror = () => ok(null); });
}
export const photoStore = {
  async put(id, data) { mem.set(id, data); await tx('readwrite', (s) => s && s.put(data, id)); },
  async get(id) { if (mem.has(id)) return mem.get(id); const r = await tx('readonly', (s) => s && s.get(id)); return r || null; },
  async del(id) { mem.delete(id); await tx('readwrite', (s) => s && s.delete(id)); },
  async keys() { const r = await tx('readonly', (s) => s && s.getAllKeys()); return Array.isArray(r) ? r : [...mem.keys()]; },
};

/** Show a saved photo: from this phone first, else from the server (with the link's key). */
export async function photoSrc(id, key, reportToken) {
  if (!id) return null;
  const here = await photoStore.get(id);
  if (here) return here;
  try {
    const r = reportToken ? await api('GET', `/api/report/${reportToken}/photo/${encodeURIComponent(id)}`) : await api('GET', `/api/photos/${encodeURIComponent(id)}`, undefined, key);
    return r.data;
  } catch { return null; }
}

export function imgFor(id, key, reportToken, alt = 'Photo') {
  const img = h('img', { alt, class: 'thumb', loading: 'lazy' });
  photoSrc(id, key, reportToken).then((src) => { if (src) img.src = src; else img.replaceWith(h('span', { class: 'muted small' }, 'Photo not available offline')); });
  img.addEventListener('click', () => { if (img.src) openPhoto(img.src, alt); });
  return img;
}

export function openPhoto(src, alt) {
  const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) bg.remove(); } },
    h('div', { class: 'modal' }, h('img', { src, alt, style: { width: '100%', borderRadius: '12px' } }), h('button', { class: 'btn-plain btn-block', onclick: () => bg.remove() }, 'Close')));
  document.body.append(bg);
}

// ---------- dialogs (built into the page; the demo frame does not allow browser pop-ups) ----------
export function ask(title, text, { yes = 'Yes', no = 'Cancel', danger = false } = {}) {
  return new Promise((ok) => {
    const done = (v) => { bg.remove(); ok(v); };
    const bg = h('div', { class: 'modal-bg' }, h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      h('h2', {}, title), text ? h('p', { class: 'muted' }, text) : null,
      h('div', { class: 'row end' }, h('button', { class: 'btn-plain', onclick: () => done(false) }, no), h('button', { class: danger ? 'btn-bad' : '', onclick: () => done(true) }, yes))));
    document.body.append(bg);
  });
}

export function sheet(title, ...kids) {
  const bg = h('div', { class: 'modal-bg' });
  const close = () => bg.remove();
  bg.append(h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'row between' }, h('h2', {}, title), h('button', { class: 'btn-plain btn-small', onclick: close, 'aria-label': 'Close' }, 'Close')), ...kids));
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  document.body.append(bg);
  return { close, el: bg };
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied.'); return true; } catch { toast('Press and hold to copy it.'); return false; }
}

export function timeAgo(ms, now = Date.now()) {
  const m = Math.max(0, Math.round((now - ms) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hr = Math.floor(m / 60);
  if (hr < 24) return `${hr} hr ago`;
  return `${Math.floor(hr / 24)} days ago`;
}

export function registerSW() {
  if (isLocal() || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/public/sw.js', { scope: '/' }).catch(() => {});
}

/** Offline bar at the top of the screen. */
export function watchOnline() {
  const bar = h('div', { class: 'offline-bar hidden', role: 'status' }, "You're offline. Keep working: everything is saved on this phone and sends itself when signal is back.");
  document.body.prepend(bar);
  const set = () => bar.classList.toggle('hidden', navigator.onLine !== false || isLocal());
  addEventListener('online', set); addEventListener('offline', set); set();
}

/** A small, pleasant chime made in the browser (no sound files). */
export function chime() {
  try {
    const C = window.AudioContext || window.webkitAudioContext;
    const ctx = chime.ctx || (chime.ctx = new C());
    [740, 988].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.18); o.stop(ctx.currentTime + i * 0.18 + 0.55);
    });
  } catch { /* sound not allowed yet */ }
}

/** Open a WhatsApp or email link. In the demo frame it opens outside the page. */
export function openLink(url) {
  const a = h('a', { href: url, target: '_blank', rel: 'noopener' });
  document.body.append(a); a.click(); a.remove();
}

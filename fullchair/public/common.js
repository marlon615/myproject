// Shared helpers for every FullChair page: DOM building, API calls, money and time formats, sheets and toasts.
// No innerHTML with data: everything shown is built as text nodes, so names typed by clients can't inject code.

export function h(tag, attrs, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs != null && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') throw new Error('html not allowed');
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false || k === true) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export function mount(target, ...kids) {
  target.replaceChildren();
  append(target, kids);
  return target;
}

// ---------- API ----------
export class ApiError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

export async function api(method, path, body) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError('No connection. Check your internet and try again.', 0, 'offline');
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) throw new ApiError(data.error || 'Something went wrong. Please try again.', res.status, data.code);
  return data;
}

// ---------- money ----------
import { CURRENCY_SYMBOL as SYMBOL } from './countries.js';
/** Money is always shown in US dollars (US$), whatever the shop's country. */
export function money(cents, _currency = 'USD', { exact = false } = {}) {
  const v = (cents || 0) / 100;
  const whole = Number.isInteger(v) && !exact;
  const n = v.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  return `${SYMBOL.USD}${n}`;
}
export function toCents(text) {
  const v = Number(String(text || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(v) ? Math.round(v * 100) : 0;
}
export function centsToInput(c) {
  return c ? String(c / 100).replace(/\.0+$/, '') : '';
}

// ---------- time ----------
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));

export function parseDate(d) {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day));
}
export function weekday(d) { return parseDate(d).getUTCDay(); }
export function addDays(d, n) {
  const x = parseDate(d);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
export function fmtDate(d, { long = false, year = false } = {}) {
  const x = parseDate(d);
  const s = long ? `${DAYS[x.getUTCDay()]}, ${MONTHS[x.getUTCMonth()]} ${x.getUTCDate()}` : `${DAYS_SHORT[x.getUTCDay()]} ${x.getUTCDate()} ${MONTHS_SHORT[x.getUTCMonth()]}`;
  return year ? `${s}, ${x.getUTCFullYear()}` : s;
}
export function fmtTime(min) {
  const h24 = Math.floor(min / 60) % 24;
  const m = min % 60;
  const h = h24 % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${h24 < 12 ? 'AM' : 'PM'}`;
}
export function fmtLen(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m} min`;
}
export function fmtUntil(min) {
  if (min <= 0) return 'now';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}
export function minToInput(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
export function inputToMin(v) {
  const [hh, mm] = String(v || '').split(':').map(Number);
  return Number.isFinite(hh) && Number.isFinite(mm) ? hh * 60 + mm : null;
}
export function localToday(tz) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
export function ago(ms) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
export function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || '?';
}
export function phonePretty(p) {
  if (!p) return '';
  const d = String(p).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) return `+1 ${d.slice(1, 4)}-${d.slice(4, 7)}-${d.slice(7)}`;
  return '+' + d;
}

// ---------- feedback ----------
let toastTimer;
export function toast(msg, kind = '') {
  let el = document.querySelector('.toast');
  if (!el) { el = h('div.toast', { role: 'status', 'aria-live': 'polite' }); document.body.append(el); }
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = msg;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

let openSheet = null;
export function sheet(build) {
  closeSheet();
  const scrim = h('div.scrim', { onclick: () => closeSheet() });
  const box = h('div.sheet', { role: 'dialog', 'aria-modal': 'true' }, h('div.grab'));
  const body = h('div');
  box.append(body);
  document.body.append(scrim, box);
  document.body.style.overflow = 'hidden';
  openSheet = { scrim, box };
  const close = () => closeSheet();
  const content = build(close, body);
  if (content) mount(body, content);
  requestAnimationFrame(() => { scrim.classList.add('show'); box.classList.add('show'); });
  return { close, body, scrim };
}
export function closeSheet() {
  if (!openSheet) return;
  const { scrim, box } = openSheet;
  openSheet = null;
  scrim.classList.remove('show');
  box.classList.remove('show');
  document.body.style.overflow = '';
  setTimeout(() => { scrim.remove(); box.remove(); }, 260);
}
export function confirmSheet(title, text, okLabel = 'Yes', kind = 'primary') {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); closeSheet(); } };
    const s = sheet(() => h('div.stack',
      h('h2', title),
      text ? h('p.muted', text) : null,
      h('div.btns', h('button.btn', { onclick: () => finish(false) }, 'Cancel'), h(`button.btn.${kind}`, { onclick: () => finish(true) }, okLabel))));
    s.scrim.addEventListener('click', () => finish(false));
  });
}

/** Run an async action from a button: disables it, shows errors as a toast. */
export async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    return await fn();
  } catch (e) {
    toast(e.message || 'Something went wrong', 'bad');
    return undefined;
  } finally {
    if (btn) btn.disabled = false;
  }
}

export function field(label, input, hint) {
  return h('label.field', h('span', label), input, hint ? h('p.hint', hint) : null);
}
export function input(attrs) { return h('input.input', attrs); }
export function select(options, value, attrs = {}) {
  return h('select.input', attrs, options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value) }, label)));
}
export function toggle(checked, onchange) {
  const box = h('input', { type: 'checkbox', checked });
  box.addEventListener('change', () => onchange(box.checked, box));
  return h('label.switch', box, h('i'));
}
export function spinner() { return h('div.spinner', { 'aria-label': 'Loading' }); }

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    const t = h('textarea', { style: { position: 'fixed', opacity: '0' } }, text);
    document.body.append(t);
    t.select();
    document.execCommand('copy');
    t.remove();
    toast('Copied');
  }
}

export function waShare(text) {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function registerSW() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

// Small inline icons (stroke style), built as SVG nodes.
const ICONS = {
  today: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  calendar: 'M4 7h16M8 3v4m8-4v4M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z',
  clients: 'M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM21 19v-1a4 4 0 0 0-3-3.8M16 4.2a3 3 0 0 1 0 5.6',
  money: 'M3 7h18v10H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 10v.01M18 14v.01',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4l2-2ZM10 20a2 2 0 0 0 4 0',
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', name === 'more' ? '3' : '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[name] || '');
  svg.append(p);
  return svg;
}

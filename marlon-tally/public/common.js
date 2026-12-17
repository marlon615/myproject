// Helpers every page uses: talking to the server, money and dates, sheets, toasts, sharing, QR codes.
import { formatMoney, fractionDigits, parseMoney, moneyInput } from './shared/core.js';
import qrcode from './vendor/qrcode.js';

export { formatMoney, fractionDigits, parseMoney, moneyInput };

export class ApiError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

export const API_TIMEOUT_MS = 8000;

/**
 * Call the server. Throws ApiError with the server's plain-words message, or status 0 when offline or when the
 * answer does not come within 8 seconds (weak signal), so no screen ever waits for ever.
 */
export async function api(method, path, body, { timeoutMs = API_TIMEOUT_MS } = {}) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl?.abort(); }, timeoutMs);
  const late = () => new ApiError(0, 'Weak signal. Try again.', 'timeout');
  try {
    let res;
    try {
      res = await fetch(path, {
        method,
        headers: body !== undefined ? { 'content-type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
        signal: ctl?.signal,
      });
    } catch {
      if (timedOut) throw late();
      throw new ApiError(0, 'No connection. Check your signal and try again.', 'offline');
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json().catch(() => ({})) : {};
    if (timedOut) throw late();
    if (!res.ok) throw new ApiError(res.status, data.error || `Something went wrong (${res.status})`, data.code);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

let toastTimer;
export function toast(msg, bad = false) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), bad ? 4500 : 2600);
}

/** A bottom sheet. Returns { el, close }. onClose runs when it is closed in any way. */
export function sheet(html, { onClose } = {}) {
  const veil = document.createElement('div');
  veil.className = 'veil';
  veil.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  const close = () => { if (!veil.isConnected) return; veil.remove(); document.body.style.overflow = ''; onClose?.(); };
  veil.addEventListener('click', (e) => { if (e.target === veil) close(); });
  veil.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  document.body.appendChild(veil);
  document.body.style.overflow = 'hidden';
  return { el: veil.querySelector('.sheet'), close };
}

export function confirmSheet(title, text, { yes = 'Yes', danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const s = sheet(`<h2>${esc(title)}</h2><p class="soft">${esc(text)}</p>
      <div class="btns"><button class="btn" data-close>Not now</button><button class="btn ${danger ? 'danger' : 'primary'}" id="cs-yes">${esc(yes)}</button></div>`,
    { onClose: () => { if (!answered) resolve(false); } });
    s.el.querySelector('#cs-yes').onclick = () => { answered = true; s.close(); resolve(true); };
  });
}

// ---------- dates ----------
export function fmtTime(ms, tz) {
  if (!ms) return '';
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
}
export function fmtDate(ms, tz) {
  if (!ms) return '';
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(ms));
}
export function fmtWhen(ms, tz) {
  if (!ms) return '';
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const same = d.format(new Date(ms)) === d.format(new Date());
  if (same) return 'Today ' + fmtTime(ms, tz);
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
}
export function ago(ms) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
/** ms -> value for <input type="datetime-local"> in the phone's own time. */
export function toLocalInput(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fromLocalInput(v) {
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
}
export function minToTime(m) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(m / 60) % 24)}:${p(m % 60)}`;
}
export function timeToMin(v) {
  const [h, m] = String(v || '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

// ---------- ids ----------
export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '');
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// ---------- sharing ----------
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); return true; } catch { /* fall through */ }
  const t = document.createElement('textarea');
  t.value = text; document.body.appendChild(t); t.select();
  try { document.execCommand('copy'); toast('Copied'); } catch { toast('Copy failed. Press and hold to copy.', true); }
  t.remove();
  return false;
}

export function waUrl(phoneDigits, text) {
  return phoneDigits ? `https://wa.me/${phoneDigits}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/** Share a file (a receipt PDF) to WhatsApp, email or any app; falls back to opening it. */
export async function shareFile(url, filename, text) {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error();
    const blob = await res.blob();
    const file = new File([blob], filename, { type: blob.type || 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: filename, text });
      return 'shared';
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return 'downloaded';
  } catch (e) {
    if (e?.name === 'AbortError') return 'cancelled';
    window.open(url, '_blank');
    return 'opened';
  }
}

/** Share a link (driver sign-in link, pound link): the phone's share menu, else copy. */
export async function shareLink(url, text) {
  if (navigator.share) {
    try { await navigator.share({ text: `${text}\n${url}` }); return; } catch (e) { if (e?.name === 'AbortError') return; }
  }
  await copyText(url);
}

// ---------- QR ----------
/** A QR code as an <svg> string (sharp at any size, prints well). */
export function qrSvg(text, size = 220) {
  const q = qrcode(0, 'M');
  q.addData(String(text), 'Byte');
  q.make();
  const n = q.getModuleCount();
  const total = n + 8;
  let path = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) path += `M${c + 4} ${r + 4}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${total}" height="${total}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

export function moneyField(name, label, minor, currency, { required = false, hint = '' } = {}) {
  const d = fractionDigits(currency);
  return `<label class="f"><span>${esc(label)}${required ? ' <b>*</b>' : ''}</span>
    <input name="${name}" inputmode="${d ? 'decimal' : 'numeric'}" autocomplete="off" placeholder="${d ? '0.' + '0'.repeat(d) : '0'}" value="${esc(moneyInput(minor, currency))}">${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
}

export function registerSw() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
}

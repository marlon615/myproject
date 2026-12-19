// Pieces of screen used in more than one place: tank gauges, fuel chips, the delivery record (also the proof
// report), the signature pad, the QR scan, the sticker sheet and the questions and answers.
import { h, imgFor, toast, sheet } from './common.js';
import { fmtVol, fmtMoney, fmtNum, fuelName, fuelByCode, fmtDateTime, resultHeadline, settingsWith } from './shared/core.js';
import { qrMatrix, drawQr } from './shared/qr.js';
import { FAQ } from './shared/faq.js';
import { APP_NAME } from './shared/brand.js';

export function fuelChip(s, code) {
  const f = fuelByCode(s, code);
  return h('span', { class: 'fuel', style: { '--fc': f?.color || '#667' } }, fuelName(s, code));
}

export function pill(text, kind = '') { return h('span', { class: `pill ${kind}` }, text); }

export const STATUS = {
  ok: ['Matches', 'ok'], short: ['Short', 'bad'], over: ['More than ticket', 'warn'], incomplete: ['Not finished', 'warn'],
  out_soon: ['Order now', 'bad'], low: ['Low', 'warn'], unknown: ['No reading', ''],
};

/** One tank: name, fuel, a level bar and the forecast line. */
export function tankCard(s, tank, fc, { onClick } = {}) {
  const pct = Math.max(0, Math.min(100, fc.pct ?? 0));
  const [label, kind] = STATUS[fc.status] || ['', ''];
  return h('div', { class: `tank ${fc.status}`, onclick: onClick, role: onClick ? 'button' : null, tabindex: onClick ? '0' : null },
    h('div', { class: 'row between' }, h('div', {}, h('b', {}, tank.name), ' ', fuelChip(s, tank.fuel)), fc.status !== 'ok' && label ? pill(label, kind) : null),
    h('div', { class: 'gauge', 'aria-label': `${fmtNum(pct)}% full` }, h('i', { style: { width: pct + '%', background: fuelByCode(s, tank.fuel)?.color || 'var(--brand)' } })),
    h('div', { class: 'row between small' }, h('span', {}, fc.litres_now !== null ? `${fmtVol(fc.litres_now, s.unit)} of ${fmtVol(tank.capacity, s.unit)}` : 'No reading yet'), h('span', { class: 'muted' }, fc.litres_now !== null ? `${fmtNum(pct)}%` : '')),
    h('div', { class: `msg ${fc.status}` }, fc.message),
    fc.per_day ? h('div', { class: 'small muted' }, `Sells about ${fmtVol(fc.per_day, s.unit)} a day`) : null);
}

export function resultBanner(s, res) {
  if (!res) return null;
  const big = res.status === 'short' ? [`Short ${fmtVol(res.short_litres, s.unit)}`, `Worth ${fmtMoney(res.short_money, s.currency)}`]
    : res.status === 'ok' ? ['All there', `${fmtVol(res.measured_total, s.unit)} delivered, matches the ticket`]
      : res.status === 'over' ? ['More than the ticket', `${fmtVol(res.measured_total, s.unit)} measured, ticket says ${fmtVol(res.ticket_total, s.unit)}`]
        : ['Not finished', 'Some readings are missing'];
  return h('div', { class: `result ${res.status}` }, h('div', { class: 'big' }, big[0]), h('div', {}, big[1]));
}

/** The full delivery record. Used by the station, the owner and the public proof report. */
export function deliveryRecord(s0, d, tanks, { key, reportToken, station } = {}) {
  const s = settingsWith(s0);
  const res = d.result;
  const tz = s.timezone;
  const tankName = (id) => tanks.find((t) => t.id === id)?.name || 'Tank';
  const box = h('div', { class: 'record' });
  box.append(resultBanner(s, res));
  box.append(h('div', { class: 'card' },
    h('h3', {}, 'Delivery'),
    rows([
      ['Station', station ? `${station.name}${station.address ? ', ' + station.address : ''}` : null],
      ['When', fmtDateTime(d.finished_at || d.started_at, tz)],
      ['Fuel company', d.supplier_name], ['Driver', d.driver_name], ['Truck', d.truck_no],
      ['Ticket no.', d.ticket?.number], ['Seals', (d.ticket?.seals || []).join(', ')],
      ['Ticket read', d.ticket?.read_by === 'ai' ? 'From the photo, checked by the manager' : 'Typed by the manager'],
      ['Settle wait', d.settle_skipped ? 'Skipped' : d.settle_minutes ? `${d.settle_minutes} minutes` : null],
    ])));
  if (res?.tanks?.length) {
    box.append(h('div', { class: 'card' }, h('h3', {}, 'Tank by tank'),
      h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, ['Tank', 'Ticket', 'Before', 'After', 'Sold during', 'Delivered', 'Difference'].map((x) => h('th', {}, x)))),
        h('tbody', {}, res.tanks.map((l) => h('tr', { class: l.status },
          h('td', {}, h('b', {}, l.tank_name), h('br'), fuelChip(s, l.fuel)),
          h('td', {}, fmtVol(l.expected, s.unit)), h('td', {}, l.before !== null ? fmtVol(l.before, s.unit) : '-'), h('td', {}, l.after !== null ? fmtVol(l.after, s.unit) : '-'),
          h('td', {}, fmtVol(l.sold_during, s.unit)), h('td', {}, l.measured !== null ? fmtVol(l.measured, s.unit) : '-'),
          h('td', {}, l.diff === null ? '-' : h('b', { class: l.status === 'short' ? 'bad-t' : l.status === 'over' ? 'warn-t' : 'ok-t' }, `${l.diff > 0 ? '+' : ''}${fmtVol(l.diff, s.unit)}`, l.status === 'short' ? h('div', { class: 'small' }, fmtMoney(l.short_money, s.currency)) : null))))))),
      h('p', { class: 'small muted' }, `Delivered = after-dip minus before-dip plus what the pumps sold during the drop. Differences up to ${fmtNum(s.tolerance_pct, 1)}% (and never less than ${fmtVol(s.tolerance_min, s.unit)}) count as matching, because a stick dip is not exact to the litre.`)));
  }
  if (d.ticket?.compartments?.length) {
    box.append(h('div', { class: 'card' }, h('h3', {}, 'Ticket compartments'),
      h('ul', { class: 'plain' }, d.ticket.compartments.map((c) => {
        const drop = (d.drops || []).find((x) => String(x.compartment_no) === String(c.no));
        return h('li', {}, h('b', {}, `Compartment ${c.no}: `), fuelChip(s, c.fuel), ` ${fmtVol(c.litres, s.unit)}`, drop ? h('span', { class: 'muted' }, ` into ${tankName(drop.tank_id)}${drop.scanned ? ' (sticker scanned, fuel matched)' : ' (picked by hand, fuel matched)'}`) : null);
      }))));
  }
  if (res?.order_gaps?.length) {
    box.append(h('div', { class: 'card warnbox' }, h('h3', {}, 'Different from the order'), res.order_gaps.map((g) => h('p', {}, `${fuelName(s, g.fuel)}: ordered ${fmtVol(g.ordered, s.unit)}, ticket says ${fmtVol(g.on_ticket, s.unit)}.`))));
  }
  const pics = [];
  if (d.ticket?.photo_id) pics.push(['Delivery ticket', d.ticket.photo_id]);
  for (const [tid, v] of Object.entries(d.dips || {})) for (const k of ['before', 'after']) if (v?.[k]?.photo_id) pics.push([`${tankName(tid)} ${k}-dip`, v[k].photo_id]);
  for (const p of d.photos || []) pics.push(['Photo', p]);
  if (pics.length) box.append(h('div', { class: 'card' }, h('h3', {}, 'Photos'), h('div', { class: 'thumbs' }, pics.map(([label, id]) => h('figure', {}, imgFor(id, key, reportToken, label), h('figcaption', {}, label))))));
  const sig = d.signatures || {};
  if (sig.driver || sig.manager) {
    box.append(h('div', { class: 'card' }, h('h3', {}, 'Signed'), h('div', { class: 'sigs' }, ['driver', 'manager'].filter((k) => sig[k]).map((k) => h('div', { class: 'sig' },
      sig[k].photo_id ? imgFor(sig[k].photo_id, key, reportToken, `${k} signature`) : h('div', { class: 'sigline' }, sig[k].name),
      h('div', {}, h('b', {}, sig[k].name || ''), h('div', { class: 'small muted' }, `${k === 'driver' ? 'Driver' : 'Station manager'}${sig[k].at ? ', ' + fmtDateTime(sig[k].at, tz) : ''}`)))))));
  }
  if (d.notes) box.append(h('div', { class: 'card' }, h('h3', {}, 'Notes'), h('p', {}, d.notes)));
  return box;
}

function rows(list) {
  return h('dl', { class: 'kv' }, list.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))]));
}

export function deliveryRow(s, d, onClick) {
  const res = d.result;
  const [label, kind] = STATUS[d.status === 'done' ? res?.status || 'incomplete' : 'incomplete'] || ['', ''];
  return h('button', { class: 'listrow', onclick: onClick },
    h('div', { class: 'grow' }, h('b', {}, fmtDateTime(d.finished_at || d.started_at, s.timezone)), h('div', { class: 'small muted' }, [d.supplier_name, d.ticket?.number ? `ticket ${d.ticket.number}` : null].filter(Boolean).join(' · ')),
      h('div', { class: 'small' }, d.status === 'done' ? resultHeadline(res, s) : 'In progress: tap to carry on')),
    pill(d.status === 'done' ? label : 'In progress', d.status === 'done' ? kind : 'warn'));
}

// ---------- signature pad ----------
export function signaturePad() {
  const c = h('canvas', { class: 'sigpad', width: 600, height: 220, 'aria-label': 'Sign here with your finger' });
  let ctx = null;
  try { ctx = c.getContext?.('2d') || null; } catch { ctx = null; }
  if (!ctx) {
    // A device that can't draw: the person types their full name as their signature instead.
    const inp = h('input', { placeholder: 'Type your full name to sign', 'aria-label': 'Type your full name to sign', class: 'typed-sig' });
    return { el: h('div', { class: 'sigwrap' }, inp), used: () => inp.value.trim().length >= 2, image: () => null, typed: () => inp.value.trim() };
  }
  let drawing = false, used = false;
  ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
  const pos = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * (c.width / (r.width || c.width)), (e.clientY - r.top) * (c.height / (r.height || c.height))]; };
  c.addEventListener('pointerdown', (e) => { drawing = true; used = true; c.setPointerCapture?.(e.pointerId); const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); e.preventDefault(); });
  c.addEventListener('pointermove', (e) => { if (!drawing) return; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); e.preventDefault(); });
  const stop = () => { drawing = false; };
  c.addEventListener('pointerup', stop); c.addEventListener('pointercancel', stop);
  const wrap = h('div', { class: 'sigwrap' }, c, h('button', { type: 'button', class: 'btn-plain btn-small', onclick: () => { ctx.clearRect(0, 0, c.width, c.height); used = false; } }, 'Clear'));
  return { el: wrap, used: () => used, image: () => { if (!used) return null; const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; const x = o.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, o.width, o.height); x.drawImage(c, 0, 0); return o.toDataURL('image/png'); }, typed: () => '' };
}

// ---------- QR stickers on each fill pipe ----------
export const qrText = (tank) => `FUELTANK:${tank.qr}`;

/** Read a sticker from a photo (works on every phone, including iPhones, and inside the demo). */
export async function readQrFromPhoto(dataUrl) {
  const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = dataUrl; });
  if ('BarcodeDetector' in window) {
    try { const found = await new window.BarcodeDetector({ formats: ['qr_code'] }).detect(img); if (found[0]?.rawValue) return found[0].rawValue; } catch { /* try the other way */ }
  }
  const { default: jsQR } = await import('./vendor/jsqr.js');
  for (const max of [1000, 700, 1400]) {
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, c.width, c.height);
    const r = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
    if (r?.data) return r.data;
  }
  return null;
}

/** One sticker (600 x 760): fuel colour band, the code, tank name and fuel. */
export function drawSticker(canvas, s, tank, stationName) {
  const W = 600, H = 760;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const f = fuelByCode(s, tank.fuel);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = f?.color || '#333'; ctx.fillRect(0, 0, W, 130);
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = '800 64px system-ui, sans-serif'; ctx.fillText(fuelName(s, tank.fuel).toUpperCase(), W / 2, 90);
  drawQr(ctx, qrMatrix(qrText(tank)), 80, 150, 440);
  ctx.fillStyle = '#111'; ctx.font = '800 48px system-ui, sans-serif'; ctx.fillText(tank.name, W / 2, 650);
  ctx.fillStyle = '#555'; ctx.font = '500 26px system-ui, sans-serif'; ctx.fillText(`${stationName} · scan before you connect`, W / 2, 705, W - 40);
  ctx.strokeStyle = f?.color || '#333'; ctx.lineWidth = 10; ctx.strokeRect(5, 5, W - 10, H - 10);
  return canvas;
}

export function stickerSheet(s, tanks, stationName) {
  const items = tanks.map((t) => {
    const c = document.createElement('canvas');
    let img;
    try { drawSticker(c, s, t, stationName); img = h('img', { src: c.toDataURL('image/png'), alt: `Sticker for ${t.name}`, class: 'sticker' }); } catch { img = h('div', { class: 'sticker muted' }, `${t.name}: sticker can't be drawn on this device`); }
    return h('figure', {}, img, h('figcaption', {}, `${t.name}, ${fuelName(s, t.fuel)}`));
  });
  return sheet('QR stickers for the fill pipes',
    h('p', { class: 'muted' }, 'Print these, or save each picture and have it printed as a weatherproof sticker. Stick each one on the cap or the box of its tank\'s fill pipe. Before the driver connects, scan the sticker: if the fuel in that truck compartment is not right for that tank, the app says STOP.'),
    h('div', { class: 'stickers' }, items),
    h('p', { class: 'small muted' }, 'Tip: press and hold a sticker to save or share it. On a computer, right-click it and save, or print this page.'));
}

// ---------- questions and answers ----------
export function faqView(filter) {
  const groups = [...new Set(FAQ.map((f) => f.group))];
  const search = h('input', { type: 'search', placeholder: 'Search the questions', 'aria-label': 'Search the questions' });
  const list = h('div', {});
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...groups.map((g) => {
      const items = FAQ.filter((f) => f.group === g && (!filter || f.for.includes(filter) || f.for.includes('all')) && (!q || (f.q + ' ' + f.a).toLowerCase().includes(q)));
      if (!items.length) return null;
      return h('section', { class: 'faq-group' }, h('h3', {}, g), items.map((f) => h('details', { class: 'q' }, h('summary', {}, f.q.replaceAll('{{APP}}', APP_NAME)), h('p', {}, f.a.replaceAll('{{APP}}', APP_NAME)))));
    }).filter(Boolean));
    if (!list.children.length) list.append(h('p', { class: 'muted' }, 'No question matches that. Try another word.'));
  };
  search.addEventListener('input', draw);
  draw();
  return h('div', { class: 'faq' }, search, list);
}

export function emptyState(icon, title, text, ...actions) {
  return h('div', { class: 'empty' }, h('div', { class: 'ic', 'aria-hidden': 'true' }, icon), h('h3', {}, title), text ? h('p', { class: 'muted' }, text) : null, ...actions);
}

export function copyBox(label, text) {
  const inp = h('input', { readonly: true, value: text, onclick: (e) => e.target.select() });
  return h('div', { class: 'copybox' }, h('label', {}, label), h('div', { class: 'row nowrap' }, inp, h('button', { type: 'button', class: 'btn-small', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { inp.select(); toast('Press and hold to copy.'); } } }, 'Copy')));
}

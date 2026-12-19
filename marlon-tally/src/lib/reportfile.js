// The finished stock-take report as a PDF and as a spreadsheet (CSV), for the boss and the accountant.
import { Page, buildPdf, pdfMoney } from './pdfcore.js';
import { APP_NAME, fmtDate, LOSS_REASONS } from '../../public/shared/core.js';

const W = 612, H = 792, M = 40;
const GREY = [0.42, 0.42, 0.47], RED = [0.72, 0.13, 0.13], GREEN = [0.1, 0.45, 0.25], INK = [0.08, 0.09, 0.12];

function money(rep, v) { return pdfMoney(v, rep.store.currency); }
function signed(rep, v) { return v > 0 ? '+' + money(rep, v) : v < 0 ? '-' + money(rep, -v) : money(rep, 0); }

/** rep: from buildReport (one store) */
export function reportPdf(rep) {
  const pages = [];
  let p, y;
  const newPage = () => {
    p = new Page(); pages.push(p); y = H - M;
    p.text(M, y, `${rep.store.name}  -  ${rep.count.name}`, { size: 9, color: GREY, maxW: 400 });
    p.text(W - M, y, `${APP_NAME}`, { size: 9, color: GREY, align: 'right' });
    y -= 22;
  };
  const need = (h) => { if (y - h < M + 20) newPage(); };
  newPage();
  const t = rep.totals;
  p.text(M, y, 'Stock take report', { size: 20, bold: true, color: INK }); y -= 20;
  const when = rep.count.approved_at ? `Approved ${fmtDate(rep.count.approved_at, rep.store.timezone)}` : `Not approved yet (started ${fmtDate(rep.count.started_at, rep.store.timezone)})`;
  p.text(M, y, when, { size: 10, color: GREY }); y -= 28;

  const boxes = [
    ['Stock value at cost', money(rep, t.value)],
    ['Items counted', t.items.toLocaleString('en-US')],
    ['Missing stock', rep.hasExpected ? money(rep, t.missing_value) : 'No earlier figures'],
    ['Loss', rep.hasExpected ? `${t.loss_pct}%` : '-'],
  ];
  const bw = (W - 2 * M - 30) / 4;
  boxes.forEach(([label, val], i) => {
    const x = M + i * (bw + 10);
    p.rect(x, y - 46, bw, 52, [0.95, 0.96, 0.98]);
    p.text(x + 8, y - 10, label, { size: 8, color: GREY, maxW: bw - 16 });
    p.text(x + 8, y - 32, val, { size: 14, bold: true, color: i === 2 && t.missing_value ? RED : INK, maxW: bw - 16 });
  });
  y -= 70;
  if (t.retail_value) { p.text(M, y, `Value at selling price: ${money(rep, t.retail_value)}`, { size: 10 }); y -= 14; }
  if (rep.hasExpected) { p.text(M, y, `Extra stock found: ${money(rep, t.extra_value)}    Net difference: ${signed(rep, t.net_value)}`, { size: 10 }); y -= 14; }
  if (t.no_cost) { p.text(M, y, `${t.no_cost} products have no cost price, so they add nothing to the money figures.`, { size: 9, color: RED }); y -= 14; }
  y -= 10;

  const reasons = Object.entries(rep.byReason);
  if (reasons.length) {
    need(30 + reasons.length * 14);
    p.text(M, y, 'Losses by reason', { size: 12, bold: true }); y -= 16;
    for (const [k, v] of reasons) {
      p.text(M, y, LOSS_REASONS[k] || 'No reason given', { size: 10 });
      p.text(M + 300, y, `${v.units} items`, { size: 10, align: 'right' });
      p.text(W - M, y, money(rep, v.value), { size: 10, align: 'right', color: RED });
      y -= 14;
    }
    y -= 10;
  }

  const table = (title, rows, cols) => {
    if (!rows.length) return;
    need(50);
    p.text(M, y, title, { size: 12, bold: true }); y -= 16;
    const head = () => {
      cols.forEach((c) => p.text(c.right ? c.x : c.x, y, c.h, { size: 8, bold: true, color: GREY, align: c.right ? 'right' : 'left' }));
      y -= 5; p.line(M, y, W - M, y); y -= 11;
    };
    head();
    for (const r of rows) {
      if (y < M + 30) { newPage(); p.text(M, y, `${title} (continued)`, { size: 10, bold: true }); y -= 14; head(); }
      cols.forEach((c) => {
        const v = c.v(r);
        p.text(c.x, y, v, { size: 9, align: c.right ? 'right' : 'left', maxW: c.w, color: c.color ? c.color(r) : INK });
      });
      y -= 13;
    }
    y -= 10;
  };

  if (rep.hasExpected) {
    table('Missing stock', rep.missing, [
      { h: 'Product', x: M, w: 220, v: (r) => r.name },
      { h: 'Should be', x: M + 290, right: true, v: (r) => String(r.expected) },
      { h: 'Counted', x: M + 345, right: true, v: (r) => String(r.final) },
      { h: 'Short', x: M + 395, right: true, v: (r) => String(-r.diff), color: () => RED },
      { h: 'Reason', x: M + 405, w: 80, v: (r) => (r.reason ? LOSS_REASONS[r.reason] : '') },
      { h: 'Cost', x: W - M, right: true, v: (r) => money(rep, -r.diff_value), color: () => RED },
    ]);
  }
  table('Reorder list', rep.reorder, [
    { h: 'Product', x: M, w: 260, v: (r) => r.name },
    { h: 'Barcode', x: M + 270, w: 110, v: (r) => r.barcode },
    { h: 'On shelf', x: M + 430, right: true, v: (r) => String(r.final) },
    { h: 'Order', x: W - M, right: true, v: (r) => String(r.order_qty || '') },
  ]);
  table('All stock', rep.rows, [
    { h: 'Product', x: M, w: 200, v: (r) => r.name },
    { h: 'Barcode', x: M + 205, w: 85, v: (r) => r.barcode },
    { h: 'Counted', x: M + 335, right: true, v: (r) => String(r.final) },
    { h: 'Diff', x: M + 375, right: true, v: (r) => (r.diff === null ? '' : r.diff > 0 ? '+' + r.diff : String(r.diff)), color: (r) => (r.diff < 0 ? RED : r.diff > 0 ? GREEN : INK) },
    { h: 'Unit cost', x: M + 445, right: true, v: (r) => (r.unit_cost ? money(rep, r.unit_cost) : '-') },
    { h: 'Value', x: W - M, right: true, v: (r) => money(rep, r.value) },
  ]);
  pages.forEach((pg, i) => pg.text(W - M, 24, `Page ${i + 1} of ${pages.length}`, { size: 8, color: GREY, align: 'right' }));
  return buildPdf(pages, `${rep.store.name} - ${rep.count.name}`);
}

function cell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s; // no formulas from product names
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const dollars = (c) => (c === null || c === undefined ? '' : (c / 100).toFixed(2));

export function reportCsv(rep) {
  const out = [];
  out.push(['Store', rep.store.name], ['Stock take', rep.count.name], ['Currency', rep.store.currency],
    ['Stock value at cost', dollars(rep.totals.value)], ['Missing stock value', dollars(rep.totals.missing_value)], ['Loss %', rep.totals.loss_pct], []);
  out.push(['Product', 'Barcode', 'Category', 'Should be', 'Counted', 'Difference', 'Unit cost', 'Difference value', 'Stock value', 'Selling price', 'Reason', 'Note', 'Reorder']);
  for (const r of rep.rows) {
    out.push([r.name, r.barcode, r.category, r.expected, r.final, r.diff, dollars(r.unit_cost || null), dollars(r.diff_value), dollars(r.value), dollars(r.sell_price || null),
      r.reason ? LOSS_REASONS[r.reason] : '', r.note, r.reorder ? r.order_qty : '']);
  }
  return '\ufeff' + out.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Power Dashboard: every store's latest approved stock take, side by side, in one file. */
export function chainCsv(chainName, stores) {
  const out = [['Power Dashboard', chainName], [], ['Store', 'Stock take', 'Approved', 'Items', 'Stock value at cost', 'Missing stock value', 'Extra stock value', 'Loss %', 'Currency']];
  for (const s of stores) {
    const t = s.last?.totals;
    out.push([s.name, s.last?.name || 'None yet', s.last?.approved_at ? new Date(s.last.approved_at).toISOString().slice(0, 10) : '', t?.items ?? '', dollars(t?.value ?? null), dollars(t?.missing_value ?? null), dollars(t?.extra_value ?? null), t?.loss_pct ?? '', s.currency]);
  }
  return '\ufeff' + out.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function chainPdf(chainName, stores, combined) {
  const p = new Page();
  let y = H - M;
  p.text(M, y, `${APP_NAME} Power Dashboard`, { size: 9, color: GREY }); y -= 26;
  p.text(M, y, chainName, { size: 20, bold: true }); y -= 18;
  p.text(M, y, `${stores.length} stores. Latest approved stock take at each store.`, { size: 10, color: GREY }); y -= 28;
  const cur = stores[0]?.currency || 'USD';
  const m = (v) => pdfMoney(v, cur);
  p.text(M, y, `All stores: stock value ${m(combined.value)}, missing ${m(combined.missing_value)}, loss ${combined.loss_pct}%`, { size: 11, bold: true }); y -= 24;
  const cols = [['Store', M, 'l'], ['Approved', M + 210, 'l'], ['Stock value', M + 360, 'r'], ['Missing', M + 450, 'r'], ['Loss', W - M, 'r']];
  cols.forEach(([h, x, a]) => p.text(x, y, h, { size: 8, bold: true, color: GREY, align: a === 'r' ? 'right' : 'left' }));
  y -= 5; p.line(M, y, W - M, y); y -= 12;
  for (const s of stores) {
    if (y < M + 20) break;
    const t = s.last?.totals;
    p.text(M, y, s.name, { size: 9, maxW: 200 });
    p.text(M + 210, y, s.last?.approved_at ? fmtDate(s.last.approved_at, s.timezone).split(',').slice(0, 2).join(',') : 'None yet', { size: 9 });
    p.text(M + 360, y, t ? pdfMoney(t.value, s.currency) : '-', { size: 9, align: 'right' });
    p.text(M + 450, y, t ? pdfMoney(t.missing_value, s.currency) : '-', { size: 9, align: 'right', color: RED });
    p.text(W - M, y, t ? `${t.loss_pct}%` : '-', { size: 9, align: 'right' });
    y -= 14;
  }
  return buildPdf([p], `${chainName} - Power Dashboard`);
}

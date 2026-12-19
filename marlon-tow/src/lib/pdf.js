// A receipt as a one-page PDF, written by hand (no library): text, lines and the QR code drawn as squares.
// Uses the PDF built-in Helvetica fonts, which cover Latin letters (English, Spanish, French, Portuguese...).
// Letters outside that set print as "?"; the receipt web page shows every language.
import qrcode from '../../public/vendor/qrcode.js';
import { formatMoney, jobNo, receiptNo, vehicleName, JOB_TYPES, PAY_METHODS, APP_NAME, COMPANY } from '../../public/shared/core.js';

const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

const WIN = { '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f };

/** Text -> WinAnsi byte codes. Characters the built-in fonts can't show become "?". */
export function winAnsi(text) {
  const out = [];
  for (const ch of String(text ?? '').replace(/[   ]/g, ' ')) {
    const c = ch.codePointAt(0);
    if (c >= 0x20 && c <= 0x7e) out.push(c);
    else if (c >= 0xa0 && c <= 0xff) out.push(c);
    else if (WIN[ch]) out.push(WIN[ch]);
    else if (c === 0x0a || c === 0x09) out.push(0x20);
    else out.push(0x3f);
  }
  return out;
}

function canShow(text) {
  return !winAnsi(text).includes(0x3f) || String(text).includes('?');
}

/** Money that the PDF fonts can show: "$1,250.00", or "INR 1,250.00" where the symbol isn't in the font. */
export function pdfMoney(minor, currency) {
  const s = formatMoney(minor, currency);
  if (canShow(s)) return s;
  const d = s.replace(/[^\d.,\-]/g, '');
  return `${currency} ${d}`;
}

export function textWidth(text, size, bold) {
  const widths = bold ? W_BOLD : W_REG;
  let w = 0;
  for (const c of winAnsi(text)) w += c >= 32 && c <= 126 ? widths[c - 32] : 556;
  return (w * size) / 1000;
}

export function hex(text) {
  return '<' + winAnsi(text).map((c) => c.toString(16).padStart(2, '0')).join('') + '>';
}

/** Cut text so it fits a width, adding "..." if it was too long. */
function fit(text, size, bold, maxW) {
  let t = String(text ?? '');
  if (textWidth(t, size, bold) <= maxW) return t;
  while (t.length > 1 && textWidth(t + '...', size, bold) > maxW) t = t.slice(0, -1);
  return t + '...';
}

export class Page {
  constructor() { this.ops = []; }
  text(x, y, text, { size = 10, bold = false, color = [0.1, 0.1, 0.12], align = 'left', maxW = null } = {}) {
    let t = maxW ? fit(text, size, bold, maxW) : String(text ?? '');
    const w = textWidth(t, size, bold);
    const x0 = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    this.ops.push(`BT ${color.map((c) => c.toFixed(3)).join(' ')} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x0.toFixed(2)} ${y.toFixed(2)} Td ${hex(t)} Tj ET`);
  }
  line(x1, y1, x2, y2, { width = 0.6, color = [0.82, 0.82, 0.85] } = {}) {
    this.ops.push(`${color.map((c) => c.toFixed(3)).join(' ')} RG ${width} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }
  rect(x, y, w, h, color) {
    this.ops.push(`${color.map((c) => c.toFixed(3)).join(' ')} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  }
  qr(x, y, size, data) {
    const q = qrcode(0, 'M');
    q.addData(String(data), 'Byte');
    q.make();
    const n = q.getModuleCount();
    const cell = size / (n + 8);
    this.rect(x, y, size, size, [1, 1, 1]);
    const ops = ['0 0 0 rg'];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (q.isDark(r, c)) ops.push(`${(x + (c + 4) * cell).toFixed(2)} ${(y + size - (r + 5) * cell).toFixed(2)} ${cell.toFixed(3)} ${cell.toFixed(3)} re`);
      }
    }
    ops.push('f');
    this.ops.push(ops.join('\n'));
  }
}

function buildPdf(page, width, height, title, image = null) {
  const content = page.ops.join('\n');
  const xobj = image ? ' /XObject << /Im1 8 0 R >>' : '';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >>${xobj} >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title ${hex(title)} /Producer ${hex(`${APP_NAME} - ${COMPANY}`)} >>`,
  ];
  // The signature picture: grey, squeezed (Flate), its bytes written as they are.
  if (image) objs.push({ head: `<< /Type /XObject /Subtype /Image /Width ${image.w} /Height ${image.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.data.length} >>\nstream\n`, data: image.data, tail: '\nendstream' });
  const out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  // Everything in the file is plain ASCII except the binary marker line (4 bytes as written below) and the picture.
  const parts = [];
  let size = 0;
  const push = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff; parts.push(b); size += b.length; };
  const pushBytes = (b) => { parts.push(b); size += b.length; };
  push(out);
  objs.forEach((o, i) => {
    offsets.push(size);
    if (typeof o === 'string') { push(`${i + 1} 0 obj\n${o}\nendobj\n`); return; }
    push(`${i + 1} 0 obj\n${o.head}`); pushBytes(o.data); push(`${o.tail}\nendobj\n`);
  });
  const xref = size;
  push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
  for (const off of offsets) push(`${String(off).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const b of parts) { bytes.set(b, at); at += b.length; }
  return bytes;
}

async function streamAll(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/**
 * A signature picture (PNG data URL from the phone's signature pad) made ready for the PDF:
 * read the PNG, lay it on white paper, turn it grey and squeeze it. Null if it can't be read.
 */
export async function signatureImage(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) return null;
  const png = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (png.length < 33 || sig.some((v, i) => png[i] !== v)) return null;
  const dv = new DataView(png.buffer);
  let pos = 8;
  let w = 0; let h = 0; let depth = 0; let ctype = 0; let interlace = 0;
  const idat = [];
  while (pos + 8 <= png.length) {
    const len = dv.getUint32(pos);
    const type = String.fromCharCode(...png.subarray(pos + 4, pos + 8));
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = dv.getUint32(pos + 8); h = dv.getUint32(pos + 12); depth = png[pos + 16]; ctype = png[pos + 17]; interlace = png[pos + 20]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
  if (!w || !h || depth !== 8 || !channels || interlace || w > 4000 || h > 4000 || !idat.length) return null;
  const joined = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  let o = 0;
  for (const d of idat) { joined.set(d, o); o += d.length; }
  const raw = await streamAll(joined, new DecompressionStream('deflate'));
  const stride = w * channels;
  if (raw.length < h * (stride + 1)) return null;
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = px.subarray(y * stride, (y + 1) * stride);
    const prev = y ? px.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 0xff;
    }
  }
  const grey = new Uint8Array(w * h);
  let ink = 0;
  for (let i = 0; i < w * h; i++) {
    const q = i * channels;
    const lum = channels >= 3 ? (px[q] * 299 + px[q + 1] * 587 + px[q + 2] * 114) / 1000 : px[q];
    const alpha = channels === 4 ? px[q + 3] : channels === 2 ? px[q + 1] : 255;
    const v = Math.round((lum * alpha + 255 * (255 - alpha)) / 255);
    grey[i] = v;
    if (v < 160) ink++;
  }
  if (!ink) return null; // a blank pad: nothing to print
  return { w, h, data: await streamAll(grey, new CompressionStream('deflate')) };
}

export function when(ms, tz) {
  if (!ms) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms)).replace(/[  ]/g, ' ');
}

export const LETTER = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'PR', 'GT', 'CR', 'DO', 'SV', 'PA']);

/**
 * The receipt PDF. bill is the bill as it stood when this payment was made.
 */
export function receiptPdf({ company, job, payment, bill, verifyUrl, signature = null }) {
  const letter = LETTER.has(company.country);
  const W = letter ? 612 : 595;
  const H = letter ? 792 : 842;
  const M = 48;
  const cur = company.currency;
  const p = new Page();
  const ink = [0.08, 0.09, 0.11];
  const soft = [0.42, 0.44, 0.48];
  const accent = [0.95, 0.62, 0.07];

  // Header band
  p.rect(0, H - 8, W, 8, accent);
  let y = H - 58;
  p.text(M, y, company.name, { size: 20, bold: true, color: ink, maxW: W - 2 * M - 190 });
  p.text(W - M, y, 'RECEIPT', { size: 20, bold: true, color: ink, align: 'right' });
  y -= 18;
  const contact = [company.address, company.phone, company.email].filter(Boolean);
  let cy = y;
  for (const c of contact) { p.text(M, cy, c, { size: 9.5, color: soft, maxW: W - 2 * M - 200 }); cy -= 13; }
  p.text(W - M, y, `No. ${receiptNo(payment.receipt_no)}`, { size: 11, bold: true, color: ink, align: 'right' });
  p.text(W - M, y - 14, when(payment.paid_at, company.timezone), { size: 9.5, color: soft, align: 'right' });
  if (payment.void) p.text(W - M, y - 30, 'VOID', { size: 14, bold: true, color: [0.8, 0.1, 0.1], align: 'right' });
  y = Math.min(cy, y - 30) - 14;
  p.line(M, y, W - M, y);

  // Vehicle and job
  y -= 22;
  p.text(M, y, `${JOB_TYPES[job.type]}  ·  Job ${jobNo(job.job_no)}`.replace('·', '-'), { size: 11, bold: true, color: ink });
  y -= 18;
  const rows = [
    ['Vehicle', vehicleName(job).replace(' · ', ' - ')],
    job.vin ? ['VIN', job.vin] : null,
    ['Picked up', `${job.pickup_location}  (${when(job.picked_up_at, company.timezone)})`],
    job.dropped_at ? ['Taken to', `${job.dropoff_location || ''}  (${when(job.dropped_at, company.timezone)})`] : null,
  ];
  if (job.type === 'impound') {
    if (job.police_station || job.officer_name) rows.push(['Police', [job.officer_name, job.badge_no ? `badge ${job.badge_no}` : null, job.police_station].filter(Boolean).join(', ')]);
    if (job.reason) rows.push(['Reason', job.reason]);
    if (job.pound_name && job.held_kind === 'pound') rows.push(['Pound', [job.pound_name, job.pound_address].filter(Boolean).join(', ')]);
  } else {
    if (job.owner_name) rows.push(['Owner / driver', job.owner_name]);
    if (job.insurance_company) rows.push(['Insurance', [job.insurance_company, job.claim_no ? `claim ${job.claim_no}` : null].filter(Boolean).join(', ')]);
  }
  if (job.released_at) rows.push(['Released', `${when(job.released_at, company.timezone)}${job.released_to ? ` to ${job.released_to}` : ''}`]);
  for (const r of rows.filter(Boolean)) {
    p.text(M, y, r[0], { size: 9.5, color: soft });
    p.text(M + 92, y, r[1], { size: 9.5, color: ink, maxW: W - 2 * M - 92 });
    y -= 15;
  }

  // Bill
  y -= 12;
  p.rect(M, y - 6, W - 2 * M, 22, [0.95, 0.95, 0.96]);
  p.text(M + 8, y + 2, 'Description', { size: 9.5, bold: true, color: ink });
  p.text(W - M - 8, y + 2, 'Amount', { size: 9.5, bold: true, color: ink, align: 'right' });
  y -= 24;
  for (const l of bill.lines) {
    const label = l.qty && l.qty !== 1 && l.code !== 'distance' && l.code !== 'storage' ? `${l.label} x ${l.qty}` : l.label;
    p.text(M + 8, y, label, { size: 10, color: ink, maxW: W - 2 * M - 140 });
    p.text(W - M - 8, y, pdfMoney(l.amount, cur), { size: 10, color: ink, align: 'right' });
    y -= 16;
  }
  p.line(M, y + 6, W - M, y + 6);
  y -= 8;
  const totals = [];
  if (bill.tax) { totals.push(['Subtotal', bill.subtotal]); totals.push([`${bill.tax_label} ${(bill.tax_bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`, bill.tax]); }
  totals.push(['Total', bill.total, true]);
  totals.push(['Paid with this receipt', payment.amount_minor, true]);
  totals.push([`Paid by ${PAY_METHODS[payment.method] || payment.method}${payment.payer_name ? ` - ${payment.payer_name}` : ''}`, null]);
  totals.push(['Total paid so far', bill.paid]);
  totals.push([bill.balance > 0 ? 'Balance still owed' : bill.balance < 0 ? 'Overpaid' : 'Balance', Math.abs(bill.balance), true]);
  const tx = W - M - 220;
  for (const [label, amount, bold] of totals) {
    p.text(tx, y, label, { size: 10, bold: !!bold, color: amount === null ? soft : ink, maxW: 150 });
    if (amount !== null) p.text(W - M - 8, y, pdfMoney(amount, cur), { size: 10, bold: !!bold, color: ink, align: 'right' });
    y -= 16;
  }

  // Paid stamp and QR
  const qrSize = 118;
  const qy = y - qrSize - 6;
  p.qr(M, qy, qrSize, verifyUrl);
  p.text(M + qrSize + 10, qy + qrSize - 28, payment.void ? 'This receipt was voided.' : bill.balance <= 0 ? 'PAID IN FULL' : 'PART PAYMENT', { size: 14, bold: true, color: payment.void ? [0.8, 0.1, 0.1] : bill.balance <= 0 ? [0.05, 0.55, 0.25] : [0.75, 0.45, 0.0] });
  p.text(M + qrSize + 10, qy + qrSize - 46, 'Scan the code to check this receipt is real.', { size: 9.5, color: soft });
  p.text(M + qrSize + 10, qy + qrSize - 60, 'Pounds: check it before releasing the vehicle.', { size: 9.5, color: soft });
  p.text(M + qrSize + 10, qy + qrSize - 78, verifyUrl.replace(/^https?:\/\//, ''), { size: 8.5, color: soft, maxW: W - 2 * M - qrSize - 10 });
  y = qy - 20;
  if (company.receipt_note) { p.text(M, y, company.receipt_note, { size: 9.5, color: ink, maxW: W - 2 * M }); y -= 14; }

  // The customer's signature, kept inside the page above the footer.
  if (signature) {
    let sw = 190;
    let sh = (signature.h / signature.w) * sw;
    const room = y - 18 - 74; // leave space for the name and the footer line
    if (sh > 80) { sw *= 80 / sh; sh = 80; }
    if (sh > room) { sw *= Math.max(room, 20) / sh; sh = Math.max(room, 20); }
    y -= 8;
    p.text(M, y, 'Customer signature', { size: 9.5, bold: true, color: ink });
    const top = y - 6;
    p.ops.push(`q ${sw.toFixed(2)} 0 0 ${sh.toFixed(2)} ${M.toFixed(2)} ${(top - sh).toFixed(2)} cm /Im1 Do Q`);
    p.line(M, top - sh - 2, M + 220, top - sh - 2, { color: [0.55, 0.55, 0.6] });
    if (signature.by) p.text(M, top - sh - 14, signature.by, { size: 9, color: soft, maxW: 220 });
  }

  p.line(M, 52, W - M, 52);
  p.text(M, 38, `${APP_NAME} by ${COMPANY}`, { size: 8.5, color: soft });
  p.text(W - M, 38, `Receipt ${receiptNo(payment.receipt_no)}`, { size: 8.5, color: soft, align: 'right' });
  return buildPdf(p, W, H, `Receipt ${receiptNo(payment.receipt_no)} - ${company.name}`, signature);
}

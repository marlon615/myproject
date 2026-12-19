// The proof pack: a neat PDF made from what the app already has on a job (vehicle, plate, places, times, GPS,
// police or insurance details, the bill, the signature, the history and every photo), to send to an insurer or the
// car owner. Written by hand like the receipt (no library). Photos are put in as they are (JPEG), so the file
// stays small and the photos keep their quality.
import { Page, hex, when, pdfMoney, textWidth, LETTER } from './pdf.js';
import { jobNo, vehicleName, JOB_TYPES, PAY_METHODS, APP_NAME, COMPANY } from '../../public/shared/core.js';

/** Width, height and colours of a JPEG, read from its header. Null if it isn't a JPEG the PDF can show. */
export function jpegInfo(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const m = bytes[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const h = (bytes[i + 5] << 8) | bytes[i + 6];
      const w = (bytes[i + 7] << 8) | bytes[i + 8];
      const comps = bytes[i + 9];
      if (!w || !h || (comps !== 1 && comps !== 3)) return null; // CMYK JPEGs print with wrong colours: left out
      return { w, h, cs: comps === 1 ? 'DeviceGray' : 'DeviceRGB' };
    }
    if (m === 0xd9 || m === 0xda) return null;
    i += 2 + len;
  }
  return null;
}

/** Many pages, each with its own pictures. images: [{ name, w, h, cs, filter, data }] shared across pages. */
function buildDoc(pages, W, H, title, images) {
  // Objects: 1 catalog, 2 pages, 3 info, 4 font, 5 bold font, then images, then a page and its content per page.
  const objs = [];
  const add = (o) => { objs.push(o); return objs.length; };
  const catalog = add(null);
  const pagesObj = add(null);
  const info = add(`<< /Title ${hex(title)} /Producer ${hex(`${APP_NAME} - ${COMPANY}`)} >>`);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const imgRef = new Map();
  for (const im of images) {
    imgRef.set(im.name, add({ head: `<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /${im.cs} /BitsPerComponent 8 /Filter /${im.filter} /Length ${im.data.length} >>\nstream\n`, data: im.data, tail: '\nendstream' }));
  }
  const kids = [];
  for (const pg of pages) {
    const content = pg.page.ops.join('\n');
    const c = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const xo = pg.images.length ? ` /XObject << ${pg.images.map((n) => `/${n} ${imgRef.get(n)} 0 R`).join(' ')} >>` : '';
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xo} >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  const parts = [];
  let size = 0;
  const push = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff; parts.push(b); size += b.length; };
  const pushBytes = (b) => { parts.push(b); size += b.length; };
  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(size);
    if (typeof o === 'string') { push(`${i + 1} 0 obj\n${o}\nendobj\n`); return; }
    push(`${i + 1} 0 obj\n${o.head}`); pushBytes(o.data); push(`${o.tail}\nendobj\n`);
  });
  const xref = size;
  push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
  for (const off of offsets) push(`${String(off).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const b of parts) { out.set(b, at); at += b.length; }
  return out;
}

/** Split text into lines that fit a width. */
function wrap(text, size, bold, maxW) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, size, bold) <= maxW || !cur) cur = next;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

const gps = (lat, lng) => (lat != null && lng != null ? `GPS ${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}` : null);

/**
 * job: the job row; bill: computeBill(...); photos: [{ id, created_at, bytes, content_type }] in order;
 * events: [{ at, who, text }]; payments: [{ receipt_no, amount_minor, method, paid_at, void }]; signature: from signatureImage.
 */
export function proofPdf({ company, job, bill, photos, events, payments, signature = null, madeAt, by }) {
  const letter = LETTER.has(company.country);
  const W = letter ? 612 : 595;
  const H = letter ? 792 : 842;
  const M = 48;
  const tz = company.timezone;
  const cur = company.currency;
  const ink = [0.08, 0.09, 0.11];
  const soft = [0.42, 0.44, 0.48];
  const accent = [0.95, 0.62, 0.07];
  const no = job.job_no ? jobNo(job.job_no) : 'Not numbered';
  const pages = [];
  const images = [];
  let p;
  let y;
  let pageImages;
  const footer = () => {
    p.line(M, 40, W - M, 40);
    p.text(M, 28, `${APP_NAME} by ${COMPANY}  -  made ${when(madeAt, tz)}`, { size: 8, color: soft, maxW: W - 2 * M - 120 });
    p.text(W - M, 28, `Job ${no}  -  page ${pages.length}`, { size: 8, color: soft, align: 'right' });
  };
  const newPage = () => {
    if (p) footer();
    p = new Page();
    pageImages = [];
    pages.push({ page: p, images: pageImages });
    p.rect(0, H - 8, W, 8, accent);
    y = H - 40;
    if (pages.length > 1) {
      p.text(M, y, `${company.name}  -  Proof of tow, job ${no}`, { size: 9.5, bold: true, color: soft, maxW: W - 2 * M });
      y -= 24;
    }
  };
  const room = (need) => { if (y - need < 60) newPage(); };
  const heading = (t) => { room(40); y -= 10; p.text(M, y, t, { size: 12, bold: true, color: ink }); y -= 6; p.line(M, y, W - M, y); y -= 16; };
  const filled = (list) => list.filter((r) => r && r[1] !== null && r[1] !== undefined && r[1] !== '');
  const section = (title, list) => { if (filled(list).length) { heading(title); rows(list); } };
  const rows = (list) => {
    for (const [k, v] of filled(list)) {
      const lines = wrap(v, 10, false, W - 2 * M - 120);
      room(14 * lines.length + 2);
      p.text(M, y, k, { size: 9.5, color: soft, maxW: 112 });
      for (const l of lines) { p.text(M + 120, y, l, { size: 10, color: ink }); y -= 14; }
      y -= 2;
    }
  };

  // ---- page 1: who, what, when, where ----
  newPage();
  y = H - 58;
  p.text(M, y, company.name, { size: 20, bold: true, color: ink, maxW: W - 2 * M - 200 });
  p.text(W - M, y, 'PROOF OF TOW', { size: 18, bold: true, color: ink, align: 'right' });
  y -= 17;
  let cy = y;
  for (const c of [company.address, company.phone, company.email].filter(Boolean)) { p.text(M, cy, c, { size: 9.5, color: soft, maxW: W - 2 * M - 210 }); cy -= 13; }
  p.text(W - M, y, `Job ${no}`, { size: 11, bold: true, color: ink, align: 'right' });
  p.text(W - M, y - 14, JOB_TYPES[job.type] || 'Tow', { size: 9.5, color: soft, align: 'right' });
  p.text(W - M, y - 28, `Made ${when(madeAt, tz)}`, { size: 9.5, color: soft, align: 'right' });
  y = Math.min(cy, y - 40) - 6;

  section('Vehicle', [
    ['Plate', job.plate || 'No plate'],
    ['Vehicle', [job.colour, job.make, job.model].filter(Boolean).join(' ') || job.vehicle_desc],
    ['Description', job.vehicle_desc && (job.make || job.model) ? job.vehicle_desc : null],
    ['VIN', job.vin],
  ]);

  const unit = company.unit || 'mi';
  section('Places and times', [
    ['Picked up', when(job.picked_up_at, tz)],
    ['Pickup place', job.pickup_location],
    ['Pickup GPS', gps(job.pickup_lat, job.pickup_lng)],
    ['Dropped off', job.dropped_at ? when(job.dropped_at, tz) : (job.status === 'towing' ? 'Still on the road' : null)],
    ['Taken to', job.dropoff_location || job.taken_to],
    ['Distance towed', job.distance_x100 != null ? `${job.distance_x100 / 100} ${unit}${job.distance_source === 'estimate' ? ' (estimate)' : ''}` : null],
    ['Held since', job.storage_from ? when(job.storage_from, tz) : null],
    ['Released', job.released_at ? `${when(job.released_at, tz)}${job.released_to ? ` to ${job.released_to}` : ''}` : null],
    ['Driver', job.driver_name], ['Truck', job.truck_name],
    ['Passed on by', job.shared_from],
  ]);

  if (job.type === 'impound') {
    section('Police', [
      ['Officer', [job.officer_name, job.badge_no ? `badge ${job.badge_no}` : null].filter(Boolean).join(', ')],
      ['Station', job.police_station], ['Reason', job.reason],
      ['Pound', [job.pound_name, job.pound_address].filter(Boolean).join(', ')],
    ]);
  } else {
    section('Crash and insurance', [
      ['Crash at', job.crash_location], ['Insurance', job.insurance_company], ['Claim number', job.claim_no],
      ['Owner or driver', job.owner_name], ['What happened', job.crash_details],
    ]);
  }
  if (job.type === 'impound' && job.owner_name) rows([['Owner or driver', job.owner_name]]);

  heading('Bill');
  for (const l of bill.lines) {
    room(16);
    const label = l.qty && l.qty !== 1 && l.code !== 'distance' && l.code !== 'storage' ? `${l.label} x ${l.qty}` : l.label;
    p.text(M, y, label, { size: 10, color: ink, maxW: W - 2 * M - 120 });
    p.text(W - M, y, pdfMoney(l.amount, cur), { size: 10, color: ink, align: 'right' });
    y -= 15;
  }
  if (bill.tax) { room(16); p.text(M, y, `${bill.tax_label} ${(bill.tax_bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`, { size: 10, color: ink }); p.text(W - M, y, pdfMoney(bill.tax, cur), { size: 10, color: ink, align: 'right' }); y -= 15; }
  room(48);
  p.line(M, y + 8, W - M, y + 8);
  p.text(M, y - 4, 'Total', { size: 10.5, bold: true, color: ink }); p.text(W - M, y - 4, pdfMoney(bill.total, cur), { size: 10.5, bold: true, color: ink, align: 'right' }); y -= 18;
  p.text(M, y - 4, 'Paid', { size: 10, color: ink }); p.text(W - M, y - 4, pdfMoney(bill.paid, cur), { size: 10, color: ink, align: 'right' }); y -= 16;
  p.text(M, y - 4, bill.balance > 0 ? 'Still owed' : 'Balance', { size: 10, bold: true, color: ink }); p.text(W - M, y - 4, pdfMoney(Math.max(0, bill.balance), cur), { size: 10, bold: true, color: ink, align: 'right' }); y -= 22;
  const live = payments.filter((x) => !x.void);
  if (live.length) {
    rows(live.map((x) => [`Receipt R-${String(x.receipt_no).padStart(5, '0')}`, `${pdfMoney(x.amount_minor, cur)} ${PAY_METHODS[x.method] || x.method}, ${when(x.paid_at, tz)}`]));
  }

  if (signature) {
    let sw = 190;
    let sh = (signature.h / signature.w) * sw;
    if (sh > 80) { sw *= 80 / sh; sh = 80; }
    heading('Signature');
    room(sh + 30);
    images.push({ name: 'Sig', w: signature.w, h: signature.h, cs: 'DeviceGray', filter: 'FlateDecode', data: signature.data });
    pageImages.push('Sig');
    p.ops.push(`q ${sw.toFixed(2)} 0 0 ${sh.toFixed(2)} ${M.toFixed(2)} ${(y - sh).toFixed(2)} cm /Sig Do Q`);
    y -= sh + 6;
    p.line(M, y, M + 220, y, { color: [0.55, 0.55, 0.6] });
    y -= 12;
    if (job.signed_by) { p.text(M, y, job.signed_by, { size: 9, color: soft, maxW: 220 }); y -= 12; }
  }

  if (events.length) {
    heading('What happened, in order');
    for (const e of events) {
      const lines = wrap(e.text, 9.5, false, W - 2 * M - 150);
      room(13 * lines.length + 3);
      p.text(M, y, when(e.at, tz), { size: 9, color: soft, maxW: 140 });
      for (const l of lines) { p.text(M + 150, y, l, { size: 9.5, color: ink }); y -= 13; }
      y -= 3;
    }
  }

  // ---- photos: two to a page, each as large as fits, with when it was taken ----
  const shown = photos.map((ph) => ({ ...ph, info: ph.bytes ? jpegInfo(ph.bytes) : null }));
  const ok = shown.filter((x) => x.info);
  if (shown.length) {
    newPage();
    p.text(M, y, `Photos (${shown.length})`, { size: 14, bold: true, color: ink });
    y -= 22;
    const skipped = shown.filter((x) => !x.info);
    if (skipped.length) {
      p.text(M, y + 4, `${skipped.length} photo${skipped.length === 1 ? ' is' : 's are'} not in this PDF (a picture type it can't hold). ${skipped.length === 1 ? 'It is' : 'They are'} on the job in ${APP_NAME}.`, { size: 9.5, color: soft, maxW: W - 2 * M });
      y -= 16;
    }
    const boxW = W - 2 * M;
    const boxH = (y - 60 - 60) / 2;
    let slot = 0;
    ok.forEach((ph, n) => {
      if (slot === 2) { newPage(); slot = 0; }
      const name = `P${n + 1}`;
      images.push({ name, w: ph.info.w, h: ph.info.h, cs: ph.info.cs, filter: 'DCTDecode', data: ph.bytes });
      pageImages.push(name);
      const scale = Math.min(boxW / ph.info.w, boxH / ph.info.h);
      const dw = ph.info.w * scale;
      const dh = ph.info.h * scale;
      const top = y;
      p.ops.push(`q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${(M + (boxW - dw) / 2).toFixed(2)} ${(top - dh).toFixed(2)} cm /${name} Do Q`);
      p.text(M, top - dh - 14, `Photo ${shown.indexOf(ph) + 1} of ${shown.length}  -  added ${when(ph.created_at, tz)}`, { size: 9, color: soft });
      y = top - dh - 34;
      slot++;
    });
  }
  footer();
  return buildDoc(pages, W, H, `Proof of tow ${no} - ${vehicleName(job).replace(' · ', ' - ')} - ${company.name}`, images);
}

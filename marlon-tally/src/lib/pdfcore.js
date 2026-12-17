// PDF pages written by hand (no library): text, lines and boxes.
// Uses the PDF built-in Helvetica fonts, which cover Latin letters (English, Spanish, French, Portuguese...).
// Letters outside that set print as "?"; the receipt web page shows every language.
import { formatMoney, APP_NAME, COMPANY } from '../../public/shared/core.js';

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

}


export { fit };

/** A PDF with one or more pages (A4/Letter-ish 612 x 792). */
export function buildPdf(pages, title, width = 612, height = 792) {
  const n = pages.length;
  // 1 catalog, 2 pages, 3 font, 4 bold font, 5 info, then (page, content) pairs
  const kids = pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${n} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title ${hex(title)} /Producer ${hex(`${APP_NAME} - ${COMPANY}`)} >>`,
  ];
  pages.forEach((p, i) => {
    const content = p.ops.join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}

/**
 * Spreadsheets on the phone, no library: read a sales file (CSV or Excel .xlsx) into rows, find its columns, and write
 * reports as real Excel files (.xlsx).
 */
// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────────
export function parseCsv(text) {
  text = text.replace(/^﻿/, "");
  const first = text.split(/\r?\n/, 1)[0] || "", sep = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim()));
}
async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function unzip(buf) {
  const u = new Uint8Array(buf), v = new DataView(buf), files = {};
  let e = u.length - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("This isn't an Excel (.xlsx) file.");
  let p = v.getUint32(e + 16, true);
  for (let i = 0, n = v.getUint16(e + 10, true); i < n; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u.subarray(p + 46, p + 46 + nl));
    const start = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
    files[name] = { method, data: u.subarray(start, start + size) };
    p += 46 + nl + xl + cl;
  }
  return { files, read: async (name) => { const f = files[name]; if (!f) return null; return new TextDecoder().decode(f.method === 8 ? await inflate(f.data) : f.data); } };
}
export async function parseXlsx(buf) {
  const z = await unzip(buf), xml = (t) => new DOMParser().parseFromString(t, "application/xml");
  const ss = await z.read("xl/sharedStrings.xml");
  const strings = ss ? [...xml(ss).getElementsByTagName("si")].map((si) => [...si.getElementsByTagName("t")].map((t) => t.textContent).join("")) : [];
  const sheet = Object.keys(z.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)))[0];
  if (!sheet) throw new Error("No sheet found in this Excel file.");
  const col = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  return [...xml(await z.read(sheet)).getElementsByTagName("row")].map((r) => {
    const out = [];
    for (const c of r.getElementsByTagName("c")) {
      const t = c.getAttribute("t"), vEl = c.getElementsByTagName("v")[0];
      out[col(c.getAttribute("r") || "A1")] = t === "s" ? strings[+vEl?.textContent] ?? "" : t === "inlineStr" ? c.getElementsByTagName("t")[0]?.textContent ?? "" : vEl?.textContent ?? "";
    }
    return Array.from(out, (x) => x ?? "");
  }).filter((r) => r.some((c) => String(c).trim()));
}
export async function readSheet(file) {
  const buf = await file.arrayBuffer(), u = new Uint8Array(buf);
  if (u[0] === 0x50 && u[1] === 0x4b) return parseXlsx(buf);
  if (/\.xls$/i.test(file.name)) throw new Error("Old .xls files can't be read: open it and save as .xlsx or CSV.");
  return parseCsv(new TextDecoder().decode(u));
}
const HEADS = { sku: /^(sku|item ?code|product ?code|code|plu|ref(erence)?)$/i, barcode: /^(barcode|upc|ean|gtin|bar ?code)$/i, name: /^(item|items|item ?name|product|product ?name|name|description|desc)$/i,
  qty: /^(qty|quantity|sold|units|units ?sold|qty ?sold|quantity ?sold|count|amount sold)$/i, price: /^(price|unit ?price|selling ?price|sale ?price)$/i };
/** Finds which column is which (by its heading). Returns { map, rows } with rows as { sku, barcode, name, qty, price }. */
export function mapColumns(table) {
  const head = (table[0] || []).map((h) => String(h).trim()), map = {};
  for (const [k, re] of Object.entries(HEADS)) { const i = head.findIndex((h) => re.test(h)); if (i >= 0) map[k] = i; }
  if (map.qty === undefined || (map.name === undefined && map.sku === undefined && map.barcode === undefined)) return { map, rows: [], error: "The first row needs headings: an item name, SKU or barcode column, and a quantity column (Qty / Quantity / Sold)." };
  const rows = table.slice(1).map((r) => ({ sku: map.sku !== undefined ? String(r[map.sku] ?? "").trim() : "", barcode: map.barcode !== undefined ? String(r[map.barcode] ?? "").trim() : "",
    name: map.name !== undefined ? String(r[map.name] ?? "").trim() : "", qty: Number(String(r[map.qty] ?? "").replace(/[, ]/g, "")), price: map.price !== undefined ? String(r[map.price] ?? "").replace(/[$, ]/g, "") : "" }))
    .filter((r) => r.qty > 0 && (r.sku || r.barcode || r.name));
  return { map, rows, heads: head };
}

// ── Writing Excel (.xlsx): a stored (uncompressed) zip of the minimum XML parts ───────────────────────────────────
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = enc.encode(text), nm = enc.encode(name), crc = crc32(data), h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true);
    parts.push(new Uint8Array(h.buffer), nm, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nm);
    off += 30 + nm.length + data.length;
  }
  const size = central.reduce((t, a) => t + a.length, 0), e = new DataView(new ArrayBuffer(22)), n = Object.keys(files).length;
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, n, true); e.setUint16(10, n, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
const x = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
/** sheets: [{ name, rows: [[cell, …], …] }] (numbers stay numbers; the first row is bold headings). */
export function xlsxBlob(sheets) {
  const colName = (i) => { let s = ""; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${x(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`,
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${s.rows.map((r, ri) =>
      `<row r="${ri + 1}">${r.map((c, ci) => { const ref = `${colName(ci)}${ri + 1}`, st = ri === 0 ? ' s="1"' : "";
        return typeof c === "number" && Number.isFinite(c) ? `<c r="${ref}"${st}><v>${c}</v></c>` : c === null || c === undefined || c === "" ? "" : `<c r="${ref}" t="inlineStr"${st}><is><t>${x(c)}</t></is></c>`; }).join("")}</row>`).join("")}</sheetData></worksheet>`;
  });
  return zip(files);
}

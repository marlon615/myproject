// Reads a till's product list (Excel or CSV) on the boss's own computer, and guesses which column is which.
import * as XLSX from 'xlsx';

const GUESS = {
  name: /^(product|item|description|desc|name|product name|item name|item description)$/i,
  barcode: /^(barcode|upc|ean|plu|sku|code|item code|product code|bar code|upc code)$/i,
  unit_cost: /^(cost|unit cost|cost price|avg cost|average cost|last cost|buy price)$/i,
  sell_price: /^(price|retail|retail price|sell price|selling price|unit price|sale price)$/i,
  on_hand: /^(qty|quantity|on hand|onhand|stock|in stock|qoh|qty on hand|quantity on hand|count|stock qty)$/i,
  category: /^(category|department|dept|group|class)$/i,
  reorder_level: /^(reorder|reorder level|reorder point|min|minimum|min qty)$/i,
};

export async function readFile(file) {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', raw: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: false });
  // The header is the first row with at least two filled cells.
  const hi = rows.findIndex((r) => r.filter((c) => String(c).trim()).length >= 2);
  if (hi < 0) return { headers: [], rows: [], map: {} };
  const headers = rows[hi].map((h) => String(h).trim());
  const body = rows.slice(hi + 1).filter((r) => r.some((c) => String(c).trim()));
  const map = {};
  headers.forEach((h, i) => { for (const [k, re] of Object.entries(GUESS)) if (map[k] === undefined && re.test(h.replace(/[_#.]/g, ' ').replace(/\s+/g, ' ').trim())) map[k] = i; });
  return { headers, rows: body, map };
}

/** Rows ready for the server, using the boss's choice of columns. */
export function toProducts(rows, map) {
  const out = [];
  for (const r of rows) {
    const o = {};
    for (const [k, i] of Object.entries(map)) if (i !== undefined && i !== '' && i !== null) o[k] = String(r[i] ?? '').trim();
    if (!o.name) continue;
    if (o.barcode) o.barcode = o.barcode.replace(/\.0+$/, '').replace(/\s+/g, '');
    for (const k of ['on_hand', 'reorder_level']) if (o[k] !== undefined) { const n = Number(String(o[k]).replace(/[, ]/g, '')); o[k] = Number.isFinite(n) && n >= 0 ? Math.round(n) : ''; }
    out.push(o);
  }
  return out;
}

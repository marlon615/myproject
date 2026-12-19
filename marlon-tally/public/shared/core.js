// Shared by the server and the pages: names, money, and the stock-take sums.
export const APP_NAME = 'Marlon Tally';
export const COMPANY = 'M. D. Williams Enterprise';
export const TEAM = 'The Marlon Team';

/** Prices and limits. The owner dashboard can change them; these are the starting values. */
export const DEFAULT_PRICES = {
  store_monthly: 9900,       // US cents: one store, its boss dashboard and its counting links
  links_included: 5,         // counting links in the store package
  extra_link_monthly: 1000,  // each extra counting link
  power_min_stores: 5,       // a Power Dashboard is for chains with this many stores or more
};

/** When a line needs a second look. The boss can change these in Settings. */
export const DEFAULT_RULES = {
  recount_pct: 10,        // off by more than this share of what should be there
  recount_units: 3,       // and by at least this many items
  recount_value: 2500,    // or off by this much money (cents) or more
};

export const LOSS_REASONS = {
  theft: 'Theft or missing',
  damage: 'Damaged',
  expired: 'Expired',
  count_error: 'Counting mistake',
  received: 'Delivery not entered',
  other: 'Other',
};

export const METHODS = { camera: 'Camera', sweep: 'Camera, front and over the top', scan: 'Barcode scan', tap: 'Typed in' };

export function formatMoney(cents, currency = 'USD') {
  const v = (Number(cents) || 0) / 100;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 2 }).format(v);
  } catch {
    return `${currency} ${v.toFixed(2)}`;
  }
}

/** "12.50" or "$12.50" -> 1250 cents. Null if empty, NaN if not a number. */
export function parseMoney(text) {
  if (text === null || text === undefined) return null;
  const s = String(text).replace(/[^0-9.\-]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

export const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/**
 * The whole after-count job, worked out from the count:
 * products: [{ id, name, barcode, category, unit_cost, sell_price, reorder_level, reorder_to }]
 * expected: { productId: qty }   (what should be there: the till list, or the last count)
 * counted:  { productId: qty }   (sum of every line added)
 * decisions: { productId: { final_qty?, reason?, note? } }  (the boss's recount answers and loss reasons)
 * Returns rows for every product plus totals, the missing list, the recount list and the reorder list.
 */
export function stockReport({ products, expected = {}, counted = {}, decisions = {}, rules = DEFAULT_RULES, hasExpected = true }) {
  const rows = [];
  for (const p of products) {
    const exp = expected[p.id] ?? null;
    const raw = counted[p.id] ?? 0;
    const d = decisions[p.id] || {};
    const final = Number.isInteger(d.final_qty) ? d.final_qty : raw;
    if (exp === null && !counted[p.id] && !Number.isInteger(d.final_qty)) continue; // never stocked and not seen
    const cost = p.unit_cost || 0;
    const diff = exp === null ? null : final - exp;
    const diffValue = diff === null ? null : diff * cost;
    const notCounted = exp > 0 && !(p.id in counted) && !Number.isInteger(d.final_qty);
    const off = diff !== null && diff !== 0 && (
      (Math.abs(diff) >= rules.recount_units && Math.abs(diff) * 100 >= rules.recount_pct * Math.max(1, exp)) ||
      (cost && Math.abs(diffValue) >= rules.recount_value));
    const reorder = p.reorder_level !== null && p.reorder_level !== undefined && final <= p.reorder_level;
    const target = p.reorder_to || (p.reorder_level ? p.reorder_level * 2 : 0);
    rows.push({
      id: p.id, name: p.name, barcode: p.barcode || '', category: p.category || '',
      expected: exp, counted: raw, final, diff, unit_cost: cost, sell_price: p.sell_price || 0,
      diff_value: diffValue, value: final * cost, retail_value: final * (p.sell_price || 0),
      not_counted: notCounted, recount: (off || notCounted) && !Number.isInteger(d.final_qty) && !d.reason,
      reason: d.reason || null, note: d.note || '', checked: Number.isInteger(d.final_qty),
      reorder, order_qty: reorder ? Math.max(0, target - final) : 0,
      no_cost: !cost,
    });
  }
  rows.sort((a, b) => (a.diff_value ?? 0) - (b.diff_value ?? 0) || a.name.localeCompare(b.name));
  const t = { items: 0, value: 0, retail_value: 0, expected_value: 0, missing_units: 0, missing_value: 0, extra_units: 0, extra_value: 0, lines: rows.length, no_cost: 0 };
  const byReason = {};
  for (const r of rows) {
    t.items += r.final; t.value += r.value; t.retail_value += r.retail_value;
    if (r.expected !== null) t.expected_value += r.expected * r.unit_cost;
    if (r.no_cost) t.no_cost++;
    if (r.diff < 0) {
      t.missing_units -= r.diff; t.missing_value -= r.diff_value;
      const k = r.reason || 'not_given';
      byReason[k] = byReason[k] || { units: 0, value: 0 };
      byReason[k].units -= r.diff; byReason[k].value -= r.diff_value;
    }
    if (r.diff > 0) { t.extra_units += r.diff; t.extra_value += r.diff_value; }
  }
  t.net_value = t.extra_value - t.missing_value;
  t.loss_pct = pct(t.missing_value, t.expected_value);
  return {
    rows, totals: t, byReason, hasExpected,
    missing: rows.filter((r) => r.diff < 0),
    recount: rows.filter((r) => r.recount),
    reorder: rows.filter((r) => r.reorder).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export function fmtDate(ms, tz = 'America/New_York') {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function fractionDigits(currency = 'USD') {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits; } catch { return 2; }
}
/** cents -> "12.50" for a text box ('' when empty). */
export function moneyInput(cents, currency = 'USD') {
  if (cents === null || cents === undefined || cents === '') return '';
  return (cents / 100).toFixed(fractionDigits(currency));
}

/** Just the day, like "Dec 17", for narrow tables. */
export function fmtDay(ms, tz = 'America/New_York') {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' }).format(new Date(ms)); }
  catch { return new Date(ms).toISOString().slice(5, 10); }
}

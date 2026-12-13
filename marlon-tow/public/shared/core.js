// Shared by the phone app and the server: money, time zones, phone numbers, prices and the bill.
// Keeping one copy means the bill a driver sees offline is the same bill the server charges.

export const APP_NAME = 'Marlon Tow';
export const COMPANY = 'M. D. Williams Enterprise';
export const DAY_MS = 86400000;

export const JOB_TYPES = {
  impound: 'Police impound',
  crash: 'Crash recovery',
};
export const PAY_METHODS = {
  cash: 'Cash',
  card: 'Card',
  transfer: 'Bank transfer',
  cheque: 'Cheque',
  insurance: 'Insurance',
  other: 'Other',
};

// ---------- money ----------
const digitsCache = new Map();
/** How many decimal places a currency uses: 2 for USD, 0 for JPY, 3 for KWD. */
export function fractionDigits(currency) {
  if (!digitsCache.has(currency)) {
    let d = 2;
    try { d = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits; } catch { /* unknown code: 2 */ }
    digitsCache.set(currency, d);
  }
  return digitsCache.get(currency);
}

/** 12345 (minor units) in USD -> "$123.45". */
export function formatMoney(minor, currency, locale) {
  const d = fractionDigits(currency);
  const value = (Number(minor) || 0) / 10 ** d;
  try {
    return new Intl.NumberFormat(locale || 'en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: d, maximumFractionDigits: d }).format(value);
  } catch {
    return `${currency} ${value.toFixed(d)}`;
  }
}

/** "1,234.5" -> 123450 (minor units). Returns null for empty or not a number. */
export function parseMoney(text, currency) {
  if (text === null || text === undefined) return null;
  const s = String(text).replace(/[^\d.\-]/g, '');
  if (!s || s === '-' || s === '.') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10 ** fractionDigits(currency));
}

/** Minor units -> plain number text for an input box: 12345 -> "123.45". */
export function moneyInput(minor, currency) {
  if (minor === null || minor === undefined) return '';
  const d = fractionDigits(currency);
  return (minor / 10 ** d).toFixed(d);
}

// ---------- time ----------
const fmtCache = new Map();
function partsIn(tz, ms) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return p;
}

/** Local date (YYYY-MM-DD), minutes after midnight and weekday (0 = Sunday) in a time zone. */
export function localParts(tz, ms) {
  const p = partsIn(tz, ms);
  const hour = Number(p.hour) % 24;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: hour * 60 + Number(p.minute),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
  };
}

export function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week that holds this date. */
export function weekStart(date) {
  const wd = new Date(date + 'T00:00:00Z').getUTCDay();
  return addDays(date, -((wd + 6) % 7));
}

export function monthStart(date) {
  return date.slice(0, 8) + '01';
}

/** Is a pickup time outside the company's normal hours (late night, early morning or the weekend)? */
export function isAfterHours(company, ms) {
  const { minutes, weekday } = localParts(company.timezone, ms);
  if (company.weekends_after_hours && (weekday === 0 || weekday === 6)) return true;
  const open = company.open_min ?? 420;
  const close = company.close_min ?? 1080;
  return minutes < open || minutes >= close;
}

// ---------- phone numbers ----------
/**
 * A number typed the local way -> international digits for WhatsApp (no plus sign).
 * "+44 7700 900123" stays as is; "07700 900123" in the UK -> 447700900123;
 * "876 555 1234" in Jamaica -> 18765551234; "(212) 555-0100" in the US -> 12125550100.
 */
export function intlPhone(raw, dial) {
  if (!raw) return null;
  const text = String(raw).trim();
  let d = text.replace(/[^\d]/g, '');
  if (!d) return null;
  if (text.startsWith('+')) return d.length >= 8 && d.length <= 15 ? d : null;
  if (d.startsWith('00')) { d = d.slice(2); return d.length >= 8 && d.length <= 15 ? d : null; }
  if (dial === '1') {
    if (d.length === 10) d = '1' + d;
    else if (d.length === 7) return null; // area code needed
    return d.length === 11 && d.startsWith('1') ? d : null;
  }
  if (d.startsWith(dial) && d.length > dial.length + 6) return d.length <= 15 ? d : null;
  d = dial + d.replace(/^0+/, '');
  return d.length >= 8 && d.length <= 15 ? d : null;
}

// ---------- prices ----------
export const BUILT_IN_EXTRAS = [
  { code: 'winching', label: 'Winching' },
  { code: 'no_key', label: 'No key / dollies' },
  { code: 'after_hours', label: 'After hours' },
];

/** Starting price list. US companies start with typical US prices; everyone else sets their own. */
export function defaultPrices(country) {
  const us = country === 'US';
  return {
    base: { impound: us ? 15000 : 0, crash: us ? 20000 : 0 },
    per_unit: us ? 400 : 0,
    included_units: us ? 5 : 0,
    storage_day: us ? 3500 : 0,
    storage_free_days: 0,
    extras: [
      { code: 'winching', label: 'Winching', amount: us ? 7500 : 0 },
      { code: 'no_key', label: 'No key / dollies', amount: us ? 5000 : 0 },
      { code: 'after_hours', label: 'After hours', amount: us ? 5000 : 0 },
    ],
  };
}

const nonNeg = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

/** Clean a price list sent by the boss. Throws a message for bad input. */
export function cleanPrices(p) {
  if (!p || typeof p !== 'object') throw new Error('Prices are missing');
  const max = 10 ** 12;
  const num = (v, name) => {
    if (v === undefined || v === null || v === '') return 0;
    if (!Number.isInteger(v) || v < 0 || v > max) throw new Error(`${name} must be zero or more`);
    return v;
  };
  const extras = [];
  const seen = new Set();
  for (const e of Array.isArray(p.extras) ? p.extras : []) {
    const label = String(e?.label || '').trim().slice(0, 60);
    if (!label) continue;
    let code = String(e.code || '').trim().slice(0, 40) || 'x_' + label.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 30);
    while (seen.has(code)) code += '_';
    seen.add(code);
    extras.push({ code, label, amount: num(e.amount, label) });
  }
  if (extras.length > 30) throw new Error('Up to 30 extras');
  return {
    base: { impound: num(p.base?.impound, 'Police impound price'), crash: num(p.base?.crash, 'Crash recovery price') },
    per_unit: num(p.per_unit, 'Price per distance'),
    included_units: num(p.included_units, 'Free distance'),
    storage_day: num(p.storage_day, 'Storage per day'),
    storage_free_days: num(p.storage_free_days, 'Free storage days'),
    extras,
  };
}

// ---------- the bill ----------
/** Days a vehicle has been held: every started 24 hours counts as a day, and the first day counts at once. */
export function daysHeld(from, until) {
  if (!from || !until || until <= from) return from ? 1 : 0;
  return Math.max(1, Math.ceil((until - from) / DAY_MS));
}

/**
 * The bill for a job. Prices come from the job's own snapshot.
 * job: { type, prices_json|prices, extras_json|extras, distance_x100, storage_from, storage_until, adjust_minor, adjust_note, paid_minor }
 * company: { tax_bp, tax_label, unit }
 */
export function computeBill(job, company, now) {
  const prices = job.prices || (typeof job.prices_json === 'string' ? JSON.parse(job.prices_json) : job.prices_json) || defaultPrices('');
  const extras = job.extras || (typeof job.extras_json === 'string' ? JSON.parse(job.extras_json || '{}') : job.extras_json) || {};
  const unit = company.unit || 'mi';
  const lines = [];
  const base = nonNeg(prices.base?.[job.type]);
  lines.push({ code: 'base', label: JOB_TYPES[job.type] || 'Tow', qty: 1, unit_minor: base, amount: base });

  const dist = (Number(job.distance_x100) || 0) / 100;
  const included = nonNeg(prices.included_units);
  const charged = Math.max(0, dist - included);
  if (dist > 0 || prices.per_unit > 0) {
    const amount = Math.round(charged * nonNeg(prices.per_unit));
    const label = `Distance ${trimNum(dist)} ${unit}` + (included ? ` (first ${included} ${unit} included)` : '');
    lines.push({ code: 'distance', label, qty: trimNum(charged), unit_minor: nonNeg(prices.per_unit), amount });
  }

  for (const e of prices.extras || []) {
    const qty = Number(extras[e.code]) || 0;
    if (qty > 0) lines.push({ code: e.code, label: e.label, qty, unit_minor: nonNeg(e.amount), amount: qty * nonNeg(e.amount) });
  }

  let storage = null;
  if (job.storage_from) {
    const until = job.storage_until || now;
    const days = daysHeld(job.storage_from, until);
    const free = nonNeg(prices.storage_free_days);
    const chargeDays = Math.max(0, days - free);
    const amount = chargeDays * nonNeg(prices.storage_day);
    storage = { days, free_days: free, charge_days: chargeDays, rate: nonNeg(prices.storage_day), amount, from: job.storage_from, until, frozen: !!job.storage_until };
    lines.push({ code: 'storage', label: `Storage ${days} day${days === 1 ? '' : 's'}` + (free ? ` (${free} free)` : ''), qty: chargeDays, unit_minor: storage.rate, amount });
  }

  if (job.adjust_minor) lines.push({ code: 'adjust', label: job.adjust_note || (job.adjust_minor < 0 ? 'Discount' : 'Adjustment'), qty: 1, unit_minor: job.adjust_minor, amount: job.adjust_minor });

  const subtotal = lines.reduce((a, l) => a + l.amount, 0);
  const taxBp = nonNeg(company.tax_bp);
  const tax = taxBp ? Math.round((Math.max(0, subtotal) * taxBp) / 10000) : 0;
  const total = subtotal + tax;
  const paid = Number(job.paid_minor) || 0;
  return {
    lines, subtotal, tax, tax_label: company.tax_label || 'Tax', tax_bp: taxBp, total, paid,
    balance: total - paid, storage, unit,
  };
}

function trimNum(n) {
  return Math.round(n * 100) / 100;
}

/** Straight-line distance between two GPS points, in the company's unit. */
export function straightDistance(a, b, unit) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const R = unit === 'km' ? 6371 : 3958.8;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** A short name for the vehicle: "ABC123 · Black Toyota Corolla". */
export function vehicleName(j) {
  const desc = [j.colour, j.make, j.model].filter(Boolean).join(' ') || j.vehicle_desc || '';
  return [j.plate, desc].filter(Boolean).join(' · ') || 'Vehicle';
}

export function jobNo(n) {
  return 'J-' + String(n).padStart(5, '0');
}
export function receiptNo(n) {
  return 'R-' + String(n).padStart(5, '0');
}

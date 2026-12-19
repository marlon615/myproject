// The working heart of the app, shared by the phone and the server (plain JavaScript, no outside service).
// Everything is kept in litres inside; gallons are only for showing and typing.
//   - tank sizes and dips: stick depth to litres (round horizontal tanks, or the tank's own dip chart)
//   - run-out forecast from morning readings ("Diesel runs out Thursday. Order today.")
//   - a delivery's result: what the ticket says, what really went into each tank, shortage in litres and money
//   - the fuel-type check before the hose goes on (STOP on a mismatch)
//   - the order message that goes to the fuel company by WhatsApp or email

export const DAY = 86400000;
export const L_PER_GAL = 3.785411784;
export const CM_PER_IN = 2.54;

export const DEFAULT_FUELS = [
  { code: 'regular', name: 'Regular 87', color: '#d93b3b', aliases: ['87', 'regular', 'unleaded', 'ulg', 'e10 87', 'gasolene 87', 'gasoline 87', 'reg'] },
  { code: 'premium', name: 'Premium 90', color: '#2f6fd6', aliases: ['90', '91', '93', 'premium', 'super', 'e10 90', 'gasolene 90', 'gasoline 90', 'prem'] },
  { code: 'diesel', name: 'Diesel', color: '#e0a400', aliases: ['diesel', 'ulsd', 'ado', 'gasoil', 'gas oil', 'automotive diesel', 'ulsd 15'] },
  { code: 'kerosene', name: 'Kerosene', color: '#7b5cc4', aliases: ['kerosene', 'kero', 'dpk'] },
];

export const DEFAULT_SETTINGS = {
  unit: 'L', // 'L' or 'gal'
  dip_unit: 'cm', // 'cm' or 'in'
  currency: '$',
  tolerance_pct: 0.5, // a difference smaller than this share of the delivery counts as matching
  tolerance_min: 40, // ...and never less than this many litres (a stick dip is not exact)
  settle_minutes: 15,
  low_pct: 25,
  lead_days: 2,
  fill_pct: 90,
  timezone: 'America/New_York',
  fuels: DEFAULT_FUELS,
  prices: { regular: 1.12, premium: 1.24, diesel: 1.18, kerosene: 1.05 }, // cost per litre, set by the owner
  email_alerts: true, // shortage alerts by email to alert_emails (no text messages)
  alert_emails: [],
};

export function settingsWith(s) {
  const out = { ...DEFAULT_SETTINGS, ...(s || {}) };
  out.fuels = Array.isArray(out.fuels) && out.fuels.length ? out.fuels : DEFAULT_FUELS;
  out.prices = { ...(out.prices || {}) };
  out.alert_emails = Array.isArray(out.alert_emails) ? out.alert_emails : [];
  return out;
}

// ---------- numbers and units ----------
const round = (n, d = 0) => { const f = 10 ** d; return Math.round((Number(n) || 0) * f) / f; };
export const toUnit = (litres, unit) => (unit === 'gal' ? litres / L_PER_GAL : litres);
export const fromUnit = (v, unit) => (unit === 'gal' ? Number(v) * L_PER_GAL : Number(v));
export const unitWord = (unit) => (unit === 'gal' ? 'gal' : 'L');

export function fmtNum(n, d = 0) {
  return (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
/** "9,000 L" or "2,378 gal". */
export function fmtVol(litres, unit = 'L') {
  return `${fmtNum(round(toUnit(litres, unit)))} ${unitWord(unit)}`;
}
export function fmtMoney(n, cur = '$') {
  const v = Number(n) || 0;
  return `${v < 0 ? '-' : ''}${cur}${fmtNum(Math.abs(v), 2)}`;
}
/** Price per litre or per gallon, as shown to the owner. */
export const pricePerUnit = (perLitre, unit) => (unit === 'gal' ? perLitre * L_PER_GAL : perLitre);
export const pricePerLitre = (perUnit, unit) => (unit === 'gal' ? perUnit / L_PER_GAL : perUnit);

// ---------- fuel types ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

export function fuelByCode(settings, code) {
  return (settings.fuels || DEFAULT_FUELS).find((f) => f.code === code) || null;
}
export const fuelName = (settings, code) => fuelByCode(settings, code)?.name || code || 'Fuel';

/** Turn what a ticket or a driver says ("ULSD", "E10 87", "gas oil") into one of the station's fuel codes, or null. */
export function matchFuel(text, settings) {
  const t = norm(text);
  if (!t) return null;
  const fuels = settings.fuels || DEFAULT_FUELS;
  for (const f of fuels) if (norm(f.name) === t || f.code === t) return f.code;
  let best = null, bestLen = 0;
  for (const f of fuels) {
    for (const a of [f.name, f.code, ...(f.aliases || [])]) {
      const n = norm(a);
      if (!n) continue;
      const re = new RegExp(`(^| )${n.replace(/ /g, ' ')}( |$)`);
      if (re.test(t) && n.length > bestLen) { best = f.code; bestLen = n.length; }
    }
  }
  return best;
}

/**
 * The check before the hose goes on. Returns { ok, reason } and never guesses: an unknown fuel is a stop too.
 */
export function checkDrop(compartmentFuel, tank) {
  if (!tank) return { ok: false, reason: 'no_tank' };
  if (!compartmentFuel) return { ok: false, reason: 'unknown_fuel' };
  if (compartmentFuel !== tank.fuel) return { ok: false, reason: 'mismatch' };
  return { ok: true, reason: 'match' };
}

// ---------- tanks and dips ----------
/** Litres in a horizontal round tank (the usual underground tank) at a given depth. */
export function cylinderLitres(diameterCm, lengthCm, depthCm) {
  const D = Number(diameterCm), L = Number(lengthCm);
  if (!(D > 0) || !(L > 0)) return null;
  const r = D / 2;
  const h = Math.min(Math.max(Number(depthCm) || 0, 0), D);
  const area = r * r * Math.acos((r - h) / r) - (r - h) * Math.sqrt(Math.max(0, 2 * r * h - h * h)); // cm²
  return (area * L) / 1000; // cm³ to litres
}

/** Litres from the tank's own dip chart: [[depth_cm, litres], ...], read between the lines. */
export function chartLitres(chart, depthCm) {
  const rows = (chart || []).map(([d, l]) => [Number(d), Number(l)]).filter(([d, l]) => Number.isFinite(d) && Number.isFinite(l)).sort((a, b) => a[0] - b[0]);
  if (rows.length < 2) return null;
  const d = Number(depthCm);
  if (d <= rows[0][0]) return rows[0][1];
  for (let i = 1; i < rows.length; i++) {
    const [d1, l1] = rows[i];
    if (d <= d1) { const [d0, l0] = rows[i - 1]; return l0 + ((l1 - l0) * (d - d0)) / (d1 - d0 || 1); }
  }
  return rows[rows.length - 1][1];
}

/** Stick depth (cm) to litres for this tank, or null when the tank has no shape or chart set. */
export function dipToLitres(tank, depthCm) {
  if (tank?.chart?.length >= 2) return round(chartLitres(tank.chart, depthCm), 1);
  if (tank?.diameter_cm && tank?.length_cm) return round(cylinderLitres(tank.diameter_cm, tank.length_cm, depthCm), 1);
  return null;
}
export const canDip = (tank) => Boolean(tank?.chart?.length >= 2 || (tank?.diameter_cm && tank?.length_cm));

/** Parse a dip chart pasted as lines "120, 14350" (depth, litres). */
export function parseChart(text, dipUnit = 'cm', unit = 'L') {
  const rows = [];
  for (const line of String(text || '').split(/\n|;/)) {
    const nums = line.replace(/,(?=\d{3}\b)/g, '').match(/-?\d+(\.\d+)?/g);
    if (!nums || nums.length < 2) continue;
    const d = Number(nums[0]) * (dipUnit === 'in' ? CM_PER_IN : 1);
    rows.push([round(d, 2), round(fromUnit(Number(nums[1]), unit), 1)]);
  }
  return rows.sort((a, b) => a[0] - b[0]);
}

// ---------- dates ----------
export function localParts(ms, tz) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'long' }).formatToParts(new Date(ms));
  const g = (t) => p.find((x) => x.type === t)?.value;
  return { iso: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')), minute: Number(g('minute')), weekday: g('weekday') };
}
export const localISO = (ms, tz) => localParts(ms, tz).iso;
export function daysBetweenISO(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY); }
export function fmtDay(ms, tz) { return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(ms)); }
export function fmtTime(ms, tz) { return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(ms)); }
export function fmtDateTime(ms, tz) { return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms)); }

/** "today", "tomorrow", "Thursday", or "on Dec 28" for a moment, seen from now in the station's time zone. */
export function whenWords(ms, now, tz) {
  const d = daysBetweenISO(localISO(now, tz), localISO(ms, tz));
  if (d <= 0) return 'today';
  if (d === 1) return 'tomorrow';
  if (d < 7) return localParts(ms, tz).weekday;
  return 'on ' + new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' }).format(new Date(ms));
}

// ---------- the run-out forecast ----------
/**
 * How a tank is doing: litres now (estimated from the last reading and the usual daily use), daily use, days left,
 * the run-out moment and a plain message. Uses the morning readings and the litres that deliveries really added.
 */
export function forecastTank(tank, readings, deliveries, now, settingsIn) {
  const s = settingsWith(settingsIn);
  const rs = (readings || []).filter((r) => r.tank_id === tank.id && Number.isFinite(Number(r.litres))).sort((a, b) => a.at - b.at);
  const added = [];
  for (const d of deliveries || []) {
    if (d.status !== 'done' || !d.result) continue;
    for (const line of d.result.tanks || []) if (line.tank_id === tank.id && Number.isFinite(line.measured)) added.push({ at: d.finished_at || d.started_at, litres: line.measured });
  }
  const cap = Number(tank.capacity) || 0;
  const out = { tank_id: tank.id, fuel: tank.fuel, capacity: cap, last: rs[rs.length - 1] || null, per_day: null, litres_now: null, pct: null, days_left: null, runout_at: null, status: 'unknown', message: '' };
  if (!rs.length) { out.message = 'No reading yet. Add this morning\'s reading.'; return out; }

  // Daily use from the first reading of each day (a gauge may send many a day), pairs 12 hours to 4 days apart,
  // the last three weeks, newest first.
  const firstOfDay = [];
  let lastDay = null;
  for (const r of rs) { const day = localISO(r.at, s.timezone); if (day !== lastDay) { firstOfDay.push(r); lastDay = day; } }
  const pairs = [];
  for (let i = firstOfDay.length - 1; i > 0 && pairs.length < 10; i--) {
    const a = firstOfDay[i - 1], b = firstOfDay[i];
    const span = b.at - a.at;
    if (b.at < now - 21 * DAY) break;
    if (span < DAY / 2 || span > 4 * DAY) continue;
    const inBetween = added.filter((x) => x.at > a.at && x.at <= b.at).reduce((t, x) => t + x.litres, 0);
    const used = Number(a.litres) + inBetween - Number(b.litres);
    if (used < 0) continue; // a reading mistake or an unrecorded delivery: leave it out
    pairs.push({ used, days: span / DAY });
  }
  const last = rs[rs.length - 1];
  const addedSince = added.filter((x) => x.at > last.at).reduce((t, x) => t + x.litres, 0);
  if (pairs.length) {
    const used = pairs.reduce((t, p) => t + p.used, 0), days = pairs.reduce((t, p) => t + p.days, 0);
    out.per_day = days > 0 ? used / days : null;
  }
  const since = Math.max(0, now - last.at) / DAY;
  let est = Number(last.litres) + addedSince - (out.per_day ? out.per_day * since : 0);
  est = Math.max(0, cap ? Math.min(cap, est) : est);
  out.litres_now = round(est);
  out.pct = cap ? round((est / cap) * 100, 1) : null;
  const dead = Number(tank.dead_litres) || 0;
  if (out.per_day && out.per_day > 0) {
    out.days_left = round(Math.max(0, est - dead) / out.per_day, 1);
    out.runout_at = now + out.days_left * DAY;
  }
  const name = fuelName(s, tank.fuel);
  const tz = s.timezone;
  const soon = out.days_left !== null && out.days_left <= s.lead_days;
  const low = out.pct !== null && out.pct <= s.low_pct;
  if (out.days_left !== null && out.days_left < 0.5) { out.status = 'out_soon'; out.message = `${name} runs out today. Order now.`; }
  else if (soon) { out.status = 'out_soon'; out.message = `${name} runs out ${whenWords(out.runout_at, now, tz)}. Order today.`; }
  else if (low) { out.status = 'low'; out.message = out.runout_at ? `${name} is low. It runs out ${whenWords(out.runout_at, now, tz)}.` : `${name} is low (${fmtNum(out.pct)}% full).`; }
  else { out.status = 'ok'; out.message = out.runout_at ? `${name} lasts until ${whenWords(out.runout_at, now, tz).replace(/^on /, '')}.` : `${name} is ${fmtNum(out.pct ?? 0)}% full.`; }
  return out;
}

/** Litres to order so the tank is about fill_pct full when the truck comes (lead_days ahead), in steps of 500 L. */
export function suggestOrder(tank, fc, settingsIn) {
  const s = settingsWith(settingsIn);
  const cap = Number(tank.capacity) || 0;
  if (!cap || fc.litres_now === null) return 0;
  const atDelivery = Math.max(0, fc.litres_now - (fc.per_day || 0) * s.lead_days);
  const want = cap * (s.fill_pct / 100) - atDelivery;
  return Math.max(0, Math.floor(want / 500) * 500);
}

// ---------- a delivery's result ----------
/**
 * delivery: { ticket: { compartments: [{ no, fuel, litres }] }, drops: [{ compartment_no, tank_id }],
 *             dips: { [tank_id]: { before: { litres }, after: { litres }, sold_during } }, order_id }
 * Returns per tank: expected (ticket), measured (after - before + sold during the drop), difference, short litres and money,
 * plus totals and an overall status: ok, short, over, or incomplete.
 */
export function deliveryResult(delivery, tanks, settingsIn, order) {
  const s = settingsWith(settingsIn);
  const comps = delivery?.ticket?.compartments || [];
  const byNo = new Map(comps.map((c) => [String(c.no), c]));
  const tankById = new Map((tanks || []).map((t) => [t.id, t]));
  const expectedByTank = new Map();
  for (const d of delivery?.drops || []) {
    const c = byNo.get(String(d.compartment_no));
    if (!c || !d.tank_id) continue;
    expectedByTank.set(d.tank_id, (expectedByTank.get(d.tank_id) || 0) + (Number(c.litres) || 0));
  }
  const lines = [];
  let incomplete = false;
  for (const [tankId, expected] of expectedByTank) {
    const tank = tankById.get(tankId);
    const dip = delivery.dips?.[tankId] || {};
    const before = Number(dip.before?.litres), after = Number(dip.after?.litres);
    const sold = Number(dip.sold_during) || 0;
    const line = { tank_id: tankId, tank_name: tank?.name || 'Tank', fuel: tank?.fuel, expected: round(expected, 1), before: Number.isFinite(before) ? before : null, after: Number.isFinite(after) ? after : null, sold_during: sold, measured: null, diff: null, short_litres: 0, short_money: 0, tolerance: null, status: 'incomplete' };
    if (Number.isFinite(before) && Number.isFinite(after)) {
      line.measured = round(after - before + sold, 1);
      line.diff = round(line.measured - expected, 1);
      line.tolerance = round(Math.max((expected * s.tolerance_pct) / 100, s.tolerance_min), 1);
      if (line.diff < -line.tolerance) {
        line.status = 'short';
        line.short_litres = round(-line.diff, 1);
        line.short_money = round(line.short_litres * (Number(s.prices[line.fuel]) || 0), 2);
      } else if (line.diff > line.tolerance) line.status = 'over';
      else line.status = 'ok';
    } else incomplete = true;
    lines.push(line);
  }
  const ticketTotal = round(comps.reduce((t, c) => t + (Number(c.litres) || 0), 0), 1);
  const ordered = order?.lines ? round(order.lines.reduce((t, l) => t + (Number(l.litres) || 0), 0), 1) : null;
  const orderGaps = [];
  if (order?.lines) {
    for (const l of order.lines) {
      const onTicket = comps.filter((c) => c.fuel === l.fuel).reduce((t, c) => t + (Number(c.litres) || 0), 0);
      if (Math.abs(onTicket - Number(l.litres)) >= 1) orderGaps.push({ fuel: l.fuel, ordered: Number(l.litres), on_ticket: round(onTicket, 1) });
    }
  }
  const short = lines.filter((l) => l.status === 'short');
  const res = {
    tanks: lines,
    ticket_total: ticketTotal,
    measured_total: round(lines.reduce((t, l) => t + (l.measured || 0), 0), 1),
    ordered,
    order_gaps: orderGaps,
    short_litres: round(short.reduce((t, l) => t + l.short_litres, 0), 1),
    short_money: round(short.reduce((t, l) => t + l.short_money, 0), 2),
    status: !lines.length || incomplete ? 'incomplete' : short.length ? 'short' : lines.some((l) => l.status === 'over') ? 'over' : 'ok',
  };
  return res;
}

/** One line for a delivery, for lists and alerts. */
export function resultHeadline(res, s) {
  const st = settingsWith(s);
  if (!res) return 'Not finished';
  if (res.status === 'ok') return `All there: ${fmtVol(res.measured_total, st.unit)} delivered, matches the ticket.`;
  if (res.status === 'short') return `Short ${fmtVol(res.short_litres, st.unit)} (${fmtMoney(res.short_money, st.currency)}).`;
  if (res.status === 'over') return `More than the ticket: ${fmtVol(res.measured_total, st.unit)} measured, ticket says ${fmtVol(res.ticket_total, st.unit)}.`;
  return 'Not finished: some readings are missing.';
}

// ---------- the order ----------
export function orderMessage(order, station, settingsIn) {
  const s = settingsWith(settingsIn);
  const lines = (order.lines || []).filter((l) => Number(l.litres) > 0).map((l) => `${fuelName(s, l.fuel)}: ${fmtVol(l.litres, s.unit)}`);
  const when = order.date ? new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(order.date + 'T12:00:00Z')) : 'as soon as possible';
  return [
    `Fuel order from ${station.name}${station.address ? ` (${station.address})` : ''}`,
    `Order no. ${order.number || ''}`.trim(),
    '',
    ...lines,
    '',
    `Delivery: ${when}${order.time_of_day ? `, ${order.time_of_day}` : ''}`,
    order.note ? `Note: ${order.note}` : null,
    '',
    'Please confirm. Thank you.',
    order.by ? `${order.by}, ${station.name}` : station.name,
  ].filter((x) => x !== null).join('\n');
}

export function whatsappLink(phone, text) {
  const d = String(phone || '').replace(/\D/g, '');
  return `https://wa.me/${d}?text=${encodeURIComponent(text)}`;
}
export function emailLink(to, subject, text) {
  return `mailto:${encodeURIComponent(String(to || '')).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
}

// ---------- the shortage report text ----------
export function shortageMessage(delivery, station, settingsIn, reportUrl) {
  const s = settingsWith(settingsIn);
  const r = delivery.result || {};
  const tz = s.timezone;
  const lines = (r.tanks || []).filter((l) => l.status === 'short').map((l) => `${fuelName(s, l.fuel)} (${l.tank_name}): ticket ${fmtVol(l.expected, s.unit)}, measured ${fmtVol(l.measured, s.unit)}, short ${fmtVol(l.short_litres, s.unit)}`);
  return [
    `Delivery shortage at ${station.name}`,
    `Delivery on ${fmtDateTime(delivery.finished_at || delivery.started_at, tz)}${delivery.ticket?.number ? `, ticket no. ${delivery.ticket.number}` : ''}${delivery.truck_no ? `, truck ${delivery.truck_no}` : ''}`,
    '',
    ...lines,
    '',
    `Total short: ${fmtVol(r.short_litres, s.unit)}, worth ${fmtMoney(r.short_money, s.currency)}.`,
    'Tank readings before and after, the ticket photo and both signatures are in the report:',
    reportUrl || '',
    '',
    'Please credit or replace the missing fuel. Thank you.',
  ].join('\n').trim();
}

// ---------- the owner's numbers ----------
export function weekStartISO(now, tz) {
  const iso = localISO(now, tz);
  const wd = new Date(iso + 'T12:00:00Z').getUTCDay(); // 0 Sunday
  const back = (wd + 6) % 7; // weeks start on Monday
  return new Date(Date.parse(iso + 'T12:00:00Z') - back * DAY).toISOString().slice(0, 10);
}
export function monthStartISO(now, tz) { return localISO(now, tz).slice(0, 8) + '01'; }

/** Shortages and deliveries this week and this month, overall and per station. */
export function ownerTotals(deliveries, now, settingsIn) {
  const s = settingsWith(settingsIn);
  const tz = s.timezone;
  const wk = weekStartISO(now, tz), mo = monthStartISO(now, tz);
  const blank = () => ({ deliveries: 0, short_count: 0, short_litres: 0, short_money: 0, litres: 0 });
  const t = { week: blank(), month: blank(), by_station: {} };
  for (const d of deliveries || []) {
    if (d.status !== 'done' || !d.result) continue;
    const day = localISO(d.finished_at || d.started_at, tz);
    const add = (o) => { o.deliveries++; o.litres += d.result.measured_total || 0; if (d.result.status === 'short') { o.short_count++; o.short_litres += d.result.short_litres; o.short_money += d.result.short_money; } };
    if (day >= mo) { add(t.month); add((t.by_station[d.station_id] ||= blank())); }
    if (day >= wk) add(t.week);
  }
  for (const o of [t.week, t.month, ...Object.values(t.by_station)]) { o.short_litres = round(o.short_litres, 1); o.short_money = round(o.short_money, 2); o.litres = round(o.litres, 1); }
  return t;
}

// ---------- small helpers ----------
export function uid(prefix = '') {
  const a = new Uint8Array(12);
  globalThis.crypto.getRandomValues(a);
  return prefix + [...a].map((b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
}
export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

// Store helpers: prices, access (paid or not), and what each person may see.
import { DEFAULT_PRICES, DEFAULT_RULES } from '../../public/shared/core.js';
import { HttpError, nowMs } from './util.js';

export async function getPrices(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'prices'").first();
  let saved = {};
  try { saved = row ? JSON.parse(row.value) : {}; } catch { saved = {}; }
  return { ...DEFAULT_PRICES, ...saved };
}

export const GRACE_DAYS = 3;
export function today(env, tz = 'America/New_York') {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs(env)));
  } catch { return new Date(nowMs(env)).toISOString().slice(0, 10); }
}
export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/** Can the store use the app today? No free trial: a store works once it is paid. */
export function access(store, env) {
  if (store.status === 'off') return { usable: false, state: 'off' };
  if (store.status === 'unpaid' || !store.paid_until) return { usable: false, state: 'unpaid' };
  const t = today(env, store.timezone);
  if (store.paid_until >= t) return { usable: true, state: 'paid', paid_until: store.paid_until };
  if (addDays(store.paid_until, GRACE_DAYS) >= t) return { usable: true, state: 'due', paid_until: store.paid_until };
  return { usable: false, state: 'overdue', paid_until: store.paid_until };
}

export function rules(store) {
  try { return { ...DEFAULT_RULES, ...(store.rules ? JSON.parse(store.rules) : {}) }; } catch { return { ...DEFAULT_RULES }; }
}

export function linksAllowed(store, prices) {
  return prices.links_included + (store.extra_links || 0);
}

export function monthlyPrice(store, prices) {
  return prices.store_monthly + (store.extra_links || 0) * prices.extra_link_monthly;
}

export function bossOnly(user) {
  if (user.role !== 'boss') throw new HttpError(403, 'Only the boss can see this', 'forbidden');
}

export function parseJson(s, fallback) {
  try { return s ? JSON.parse(s) : fallback; } catch { return fallback; }
}

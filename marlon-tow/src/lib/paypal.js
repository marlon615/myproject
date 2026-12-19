// PayPal for the Marlon Tow plan, set up the same way as FullChair and Marlon Tally:
// - Marlon pastes the PayPal app's Client ID and Secret on the owner dashboard. Marlon Tow checks them with PayPal and
//   keeps them in the settings table, the Secret encrypted (AES-GCM, key made from OWNER_KEY).
// - The boss taps "Pay with PayPal" and picks how many months. Marlon Tow makes a PayPal order for the company's plan
//   price times the months, and the boss pays on PayPal's page (PayPal balance or a debit or credit card).
// - Back from PayPal, Marlon Tow takes the money itself and reads the result back from PayPal: only a completed
//   payment, for this company, of at least the price, counts. Each PayPal payment is counted once only.
//   A payment adds the months and opens the app straight away.
import { HttpError, bad, nowMs } from './util.js';
import { addDays } from '../../public/shared/core.js';

function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

const BASE = { live: 'https://api-m.paypal.com', sandbox: 'https://api-m.sandbox.paypal.com' };
export const MONTH_CHOICES = [1, 3, 6, 12];
const ORDER_ID = /^[A-Z0-9]{10,30}$/;

const doFetch = (env, url, init) => (env.__fetch || fetch)(url, init);

// ---------- settings ----------
async function getSetting(env, key) {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r ? r.value : null;
}
async function setSetting(env, key, value) {
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, String(value)).run();
}

// ---------- secret box (AES-GCM, key from OWNER_KEY) ----------
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function boxKey(env) {
  if (!env.OWNER_KEY || env.OWNER_KEY.length < 16) throw new HttpError(503, 'The owner key is not set up yet.', 'owner_key_missing');
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`marlon-tow-paypal-v1:${env.OWNER_KEY}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await boxKey(env), new TextEncoder().encode(text)));
  return `${b64(iv)}.${b64(ct)}`;
}
async function unseal(env, boxed) {
  try {
    const [iv, ct] = String(boxed).split('.');
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await boxKey(env), unb64(ct)));
  } catch {
    return null;
  }
}

/** The PayPal keys in use, or null. PAYPAL_CLIENT_ID / PAYPAL_SECRET Worker secrets, if set, win. */
export async function paypalConfig(env) {
  if (env.PAYPAL_CLIENT_ID && env.PAYPAL_SECRET) {
    return { clientId: env.PAYPAL_CLIENT_ID, secret: env.PAYPAL_SECRET, mode: env.PAYPAL_MODE === 'sandbox' ? 'sandbox' : 'live', from: 'secrets' };
  }
  let rows;
  try {
    rows = await Promise.all([getSetting(env, 'paypal_client_id'), getSetting(env, 'paypal_secret'), getSetting(env, 'paypal_mode')]);
  } catch {
    return null; // settings table not made yet (migration 0006 not run): treat as not connected
  }
  const [clientId, boxed, mode] = rows;
  if (!clientId || !boxed) return null;
  const secret = await unseal(env, boxed);
  return secret ? { clientId, secret, mode: mode === 'sandbox' ? 'sandbox' : 'live', from: 'dashboard' } : null;
}

// ---------- PayPal REST calls ----------
const tokens = new Map();
async function accessToken(env, cfg, { fresh = false } = {}) {
  const k = `${cfg.mode}:${cfg.clientId}:${cfg.secret.length}`;
  const t = tokens.get(k);
  if (!fresh && t && t.until > Date.now()) return t.token;
  let res;
  try {
    res = await doFetch(env, `${BASE[cfg.mode]}/v1/oauth2/token`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${cfg.clientId}:${cfg.secret}`)}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: 'grant_type=client_credentials',
    });
  } catch {
    throw new HttpError(502, 'PayPal could not be reached. Please try again in a minute.', 'paypal_auth');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new HttpError(res.status === 401 ? 400 : 502, res.status === 401
      ? `PayPal did not accept these keys. Check that you copied the ${cfg.mode === 'live' ? 'Live' : 'Sandbox'} Client ID and Secret.`
      : 'PayPal could not be reached. Please try again in a minute.', 'paypal_auth');
  }
  tokens.set(k, { token: data.access_token, until: Date.now() + Math.max(60, (Number(data.expires_in) || 3000) - 120) * 1000 });
  return data.access_token;
}

async function pp(env, cfg, method, path, body, { idem, allow = [] } = {}) {
  let token = await accessToken(env, cfg);
  const go = (tk) => doFetch(env, `${BASE[cfg.mode]}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${tk}`, accept: 'application/json', 'content-type': 'application/json',
      ...(idem ? { 'paypal-request-id': idem } : {}),
      ...(method === 'POST' ? { prefer: 'return=representation' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let res;
  try {
    res = await go(token);
    if (res.status === 401) { token = await accessToken(env, cfg, { fresh: true }); res = await go(token); }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'PayPal could not be reached. Please try again in a minute.', 'paypal_error');
  }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  if (!res.ok && !allow.includes(res.status)) {
    console.error('PayPal error', method, path, res.status, text.slice(0, 500));
    throw new HttpError(502, 'PayPal had a problem. Please try again in a minute.', 'paypal_error');
  }
  return { status: res.status, data };
}

// ---------- owner: connect / disconnect ----------
export async function connectPaypal(env, { clientId, secret, mode }) {
  const cfg = { clientId: String(clientId || '').trim(), secret: String(secret || '').trim(), mode: mode === 'sandbox' ? 'sandbox' : 'live' };
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(cfg.clientId)) throw bad('Paste the Client ID from your PayPal app');
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(cfg.secret)) throw bad('Paste the Secret from your PayPal app');
  await accessToken(env, cfg, { fresh: true }); // PayPal says yes to these keys, or this throws
  await setSetting(env, 'paypal_client_id', cfg.clientId);
  await setSetting(env, 'paypal_secret', await seal(env, cfg.secret));
  await setSetting(env, 'paypal_mode', cfg.mode);
  await setSetting(env, 'paypal_connected_at', String(nowMs(env)));
  return paypalStatus(env);
}

export async function disconnectPaypal(env) {
  await env.DB.prepare("DELETE FROM settings WHERE key LIKE 'paypal\\_%' ESCAPE '\\'").run();
}

export async function paypalStatus(env) {
  const cfg = await paypalConfig(env);
  if (!cfg) return { connected: false };
  const at = cfg.from === 'dashboard' ? await getSetting(env, 'paypal_connected_at') : null;
  return { connected: true, mode: cfg.mode, from: cfg.from, client_id_end: cfg.clientId.slice(-6), connected_at: at ? Number(at) : null };
}

// ---------- boss: pay ----------
const usd = (cents) => (cents / 100).toFixed(2);

async function planPrice(env, company) {
  const p = await env.DB.prepare('SELECT price_usd_cents, name FROM plans WHERE id = ?').bind(company.plan_id).first();
  if (!p || !(p.price_usd_cents > 0)) throw new HttpError(409, 'Your plan has no price yet. Please message Marlon Tow.', 'no_price');
  return p;
}

/** Make a PayPal order for `months` of this company's plan. Returns the PayPal page to send the boss to. */
export async function createOrder(env, company, months, baseUrl) {
  const cfg = await paypalConfig(env);
  if (!cfg) throw new HttpError(503, 'Paying online is not switched on yet. Please message Marlon Tow to pay.', 'paypal_not_ready');
  if (!MONTH_CHOICES.includes(months)) throw bad('Pick 1, 3, 6 or 12 months');
  const plan = await planPrice(env, company);
  const amount = plan.price_usd_cents * months;
  const { data } = await pp(env, cfg, 'POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: company.id,
      custom_id: `${company.id}:${months}`,
      description: `Marlon Tow ${plan.name} plan: ${String(company.name).slice(0, 50)}, ${months} month${months > 1 ? 's' : ''}`,
      amount: { currency_code: 'USD', value: usd(amount) },
    }],
    payment_source: { paypal: { experience_context: {
      brand_name: 'Marlon Tow', user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING',
      return_url: `${baseUrl}/app?paypal=done`, cancel_url: `${baseUrl}/app?paypal=cancel`,
    } } },
  }, { idem: `tow-${company.id}-${months}-${nowMs(env)}` });
  const link = (data.links || []).find((l) => l.rel === 'payer-action' || l.rel === 'approve');
  if (!data.id || !link || !/^https:\/\//.test(link.href)) throw new HttpError(502, 'The PayPal page did not open. Please try again.', 'paypal_error');
  return { url: link.href, order_id: data.id, amount_cents: amount, months };
}

/**
 * The boss is back from PayPal: take the money and open the app. Safe to call twice: PayPal's payment id is the
 * payment's id in Marlon Tow, so it is counted once only.
 */
export async function captureOrder(env, company, orderId, today) {
  const cfg = await paypalConfig(env);
  if (!cfg) throw new HttpError(503, 'Paying online is not switched on yet.', 'paypal_not_ready');
  if (!ORDER_ID.test(String(orderId || ''))) throw bad('This PayPal payment is not right', 'bad_order');
  const cap = await pp(env, cfg, 'POST', `/v2/checkout/orders/${orderId}/capture`, {}, { idem: `tow-cap-${orderId}`, allow: [404, 422] });
  if (cap.status === 404) throw new HttpError(404, 'PayPal does not know this payment', 'bad_order');
  // Read the order back from PayPal: what it says is what counts.
  const { data: order } = cap.status === 422 ? await pp(env, cfg, 'GET', `/v2/checkout/orders/${orderId}`) : cap;
  const unit = (order.purchase_units || [])[0] || {};
  const capture = (unit.payments?.captures || []).find((c) => c.status === 'COMPLETED');
  if (order.status !== 'COMPLETED' || !capture) {
    if (cap.status === 422) throw new HttpError(409, 'PayPal has not taken this payment. Please try paying again.', 'not_paid');
    throw new HttpError(409, 'PayPal is still checking this payment. It shows here once PayPal finishes.', 'not_paid');
  }
  const [companyId, m] = String(unit.custom_id || capture.custom_id || '').split(':');
  const months = Number(m);
  if (companyId !== company.id || !MONTH_CHOICES.includes(months)) throw new HttpError(403, 'This payment is for another company', 'wrong_company');
  const paid = Math.round(Number(capture.amount?.value) * 100);
  const due = (await planPrice(env, company)).price_usd_cents * months;
  if (capture.amount?.currency_code !== 'USD' || !(paid >= due)) throw new HttpError(400, 'The amount paid does not match the plan. Please message Marlon Tow.', 'amount_mismatch');
  return recordPayment(env, company.id, { id: `pp_${capture.id}`, months, amount: paid, note: `PayPal app ${capture.id}` }, today);
}

async function recordPayment(env, companyId, { id, months, amount, note }, today) {
  const c = await env.DB.prepare('SELECT paid_until, trial_ends, status FROM companies WHERE id = ?').bind(companyId).first();
  if (await env.DB.prepare('SELECT 1 FROM subscription_payments WHERE id = ?').bind(id).first()) {
    return { duplicate: true, months, paid_until: c.paid_until };
  }
  // Paid time starts after any paid time left, or after the free trial if it is still running, so no days are lost.
  let start = addDays(today, -1);
  if (c.paid_until && c.paid_until >= today) start = c.paid_until;
  else if (!c.paid_until && c.trial_ends >= today) start = c.trial_ends;
  const until = addMonths(start, months);
  const status = c.status === 'off' ? 'off' : 'active'; // a company Marlon switched off stays off
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO subscription_payments (id, company_id, amount_cents, months, method, note, paid_at) VALUES (?, ?, ?, ?, 'paypal', ?, ?)")
        .bind(id, companyId, amount, months, note, nowMs(env)),
      env.DB.prepare('UPDATE companies SET paid_until = ?, status = ? WHERE id = ?').bind(until, status, companyId),
    ]);
  } catch (e) {
    if (/UNIQUE|PRIMARY/i.test(String(e.message))) return { duplicate: true, months, paid_until: c.paid_until };
    throw e;
  }
  return { duplicate: false, months, paid_until: until, status };
}

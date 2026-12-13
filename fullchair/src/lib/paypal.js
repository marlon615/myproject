// PayPal monthly subscriptions for the FullChair plan (US$25 a month after the free trial).
//
// How it works:
// - The owner pastes the PayPal app's Client ID and Secret into the owner dashboard. They are kept in the
//   database encrypted (AES-GCM, key made from OWNER_KEY). PAYPAL_CLIENT_ID / PAYPAL_SECRET Worker secrets, if set,
//   are used instead.
// - On connect, FullChair makes its own PayPal product, the webhook that tells it about payments, and later the
//   monthly plans it needs. Their ids are kept in the settings table.
// - A barber taps "Pay with PayPal" on My plan. FullChair makes a PayPal subscription whose free trial covers the
//   days the barber still has free (the 14-day trial, or time already paid), then US$25 every month.
// - Payments are read back from PayPal itself (the subscription and its transactions), when the barber comes back
//   from PayPal, when PayPal's signed webhook arrives, and by the 10-minute cron for accounts close to their date.
//   Each PayPal payment id is counted once only. A payment extends paid_until by a month; when payments stop,
//   the account goes to grace and then pauses, which switches the booking link off.
import { HttpError, nowMs, randomId } from './util.js';
import { accessState } from './access.js';
import { addDays, daysBetween } from './time.js';
import { ownerToday } from './billing.js';

const BASE = { live: 'https://api-m.paypal.com', sandbox: 'https://api-m.sandbox.paypal.com' };
export const WEBHOOK_EVENTS = [
  'BILLING.SUBSCRIPTION.ACTIVATED', 'BILLING.SUBSCRIPTION.UPDATED', 'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.SUSPENDED', 'BILLING.SUBSCRIPTION.EXPIRED', 'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
  'PAYMENT.SALE.COMPLETED',
];
const SUB_ID = /^I-[A-Z0-9]{6,40}$/;

const doFetch = (env, url, init) => (env.__fetch || fetch)(url, init);

// ---------- settings ----------
export async function getSetting(env, key) {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r ? r.value : null;
}
export async function setSetting(env, key, value) {
  await env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(key, String(value), nowMs(env)).run();
}
async function delSettings(env, prefix) {
  await env.DB.prepare('DELETE FROM settings WHERE key LIKE ?').bind(`${prefix}%`).run();
}

// ---------- secret box (AES-GCM, key from OWNER_KEY) ----------
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function boxKey(env) {
  if (!env.OWNER_KEY || env.OWNER_KEY.length < 16) throw new HttpError(503, 'The owner key is not set up yet.', 'owner_key_missing');
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`fullchair-paypal-v1:${env.OWNER_KEY}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await boxKey(env), new TextEncoder().encode(text)));
  return `${b64(iv)}.${b64(ct)}`;
}
export async function unseal(env, boxed) {
  try {
    const [iv, ct] = String(boxed).split('.');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await boxKey(env), unb64(ct));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/** The PayPal keys in use, or null. */
export async function paypalConfig(env) {
  if (env.PAYPAL_CLIENT_ID && env.PAYPAL_SECRET) {
    return { clientId: env.PAYPAL_CLIENT_ID, secret: env.PAYPAL_SECRET, mode: env.PAYPAL_MODE === 'sandbox' ? 'sandbox' : 'live', from: 'secrets' };
  }
  const [clientId, boxed, mode] = await Promise.all([getSetting(env, 'paypal_client_id'), getSetting(env, 'paypal_secret'), getSetting(env, 'paypal_mode')]);
  if (!clientId || !boxed) return null;
  const secret = await unseal(env, boxed);
  if (!secret) return null;
  return { clientId, secret, mode: mode === 'sandbox' ? 'sandbox' : 'live', from: 'dashboard' };
}

// ---------- PayPal REST calls ----------
const tokens = new Map();
async function accessToken(env, cfg, { fresh = false } = {}) {
  const k = `${cfg.mode}:${cfg.clientId}`;
  const t = tokens.get(k);
  if (!fresh && t && t.until > Date.now()) return t.token;
  const res = await doFetch(env, `${BASE[cfg.mode]}/v1/oauth2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${btoa(`${cfg.clientId}:${cfg.secret}`)}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: 'grant_type=client_credentials',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new HttpError(res.status === 401 ? 400 : 502, res.status === 401
      ? `PayPal did not accept these keys. Check that you copied the ${cfg.mode === 'live' ? 'Live' : 'Sandbox'} Client ID and Secret.`
      : 'PayPal could not be reached. Please try again in a minute.', 'paypal_auth');
  }
  tokens.set(k, { token: data.access_token, until: Date.now() + Math.max(60, (Number(data.expires_in) || 3000) - 120) * 1000 });
  return data.access_token;
}

export async function pp(env, cfg, method, path, body, { idem, allow = [] } = {}) {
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
  let res = await go(token);
  if (res.status === 401) { token = await accessToken(env, cfg, { fresh: true }); res = await go(token); }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  if (!res.ok && !allow.includes(res.status)) {
    console.error('PayPal error', method, path, res.status, text.slice(0, 500));
    throw new HttpError(502, 'PayPal had a problem. Please try again in a minute.', 'paypal_error');
  }
  return { status: res.status, data };
}

// ---------- one-time setup: product + webhook ----------
export async function connectPaypal(env, baseUrl, { clientId, secret, mode }) {
  const cfg = { clientId: String(clientId || '').trim(), secret: String(secret || '').trim(), mode: mode === 'sandbox' ? 'sandbox' : 'live' };
  if (cfg.clientId.length < 20 || cfg.secret.length < 20 || /\s/.test(cfg.clientId + cfg.secret)) {
    throw new HttpError(400, 'Paste the whole Client ID and the whole Secret from your PayPal app.', 'paypal_keys');
  }
  await accessToken(env, cfg, { fresh: true }); // checks the keys
  const sameAccount = (await getSetting(env, 'paypal_client_id')) === cfg.clientId && (await getSetting(env, 'paypal_mode')) === cfg.mode;
  if (!sameAccount) await delSettings(env, 'paypal_'); // a different PayPal app: its own product, plans and webhook
  await setSetting(env, 'paypal_client_id', cfg.clientId);
  await setSetting(env, 'paypal_secret', await seal(env, cfg.secret));
  await setSetting(env, 'paypal_mode', cfg.mode);
  return ensureSetup(env, { ...cfg, from: 'dashboard' }, baseUrl);
}

export async function disconnectPaypal(env) {
  await delSettings(env, 'paypal_');
  tokens.clear();
}

export function webhookUrl(baseUrl) {
  return `${baseUrl}/webhooks/billing/paypal`;
}

export async function ensureSetup(env, cfg, baseUrl) {
  let productId = await getSetting(env, 'paypal_product_id');
  if (!productId) {
    const r = await pp(env, cfg, 'POST', '/v1/catalogs/products', {
      name: 'FullChair plan', type: 'SERVICE', category: 'SOFTWARE',
      description: 'FullChair booking app for anyone who works by appointment, by M. D. Williams Enterprise.',
    }, { idem: `fc-product-${cfg.clientId.slice(0, 12)}-${randomId(8)}` });
    productId = r.data.id;
    if (!productId) throw new HttpError(502, 'PayPal did not make the product. Please try again.', 'paypal_error');
    await setSetting(env, 'paypal_product_id', productId);
  }
  const url = webhookUrl(baseUrl);
  let webhookId = await getSetting(env, 'paypal_webhook_id');
  const list = await pp(env, cfg, 'GET', '/v1/notifications/webhooks');
  const hooks = Array.isArray(list.data.webhooks) ? list.data.webhooks : [];
  const mine = hooks.find((w) => w.url === url);
  if (mine) {
    webhookId = mine.id;
    const have = new Set((mine.event_types || []).map((e) => e.name));
    if (!have.has('*') && WEBHOOK_EVENTS.some((e) => !have.has(e))) {
      await pp(env, cfg, 'PATCH', `/v1/notifications/webhooks/${mine.id}`, [{ op: 'replace', path: '/event_types', value: WEBHOOK_EVENTS.map((name) => ({ name })) }]);
    }
  } else {
    const r = await pp(env, cfg, 'POST', '/v1/notifications/webhooks', { url, event_types: WEBHOOK_EVENTS.map((name) => ({ name })) });
    webhookId = r.data.id;
  }
  if (!webhookId) throw new HttpError(502, 'PayPal did not make the payment alerts. Please try again.', 'paypal_error');
  await setSetting(env, 'paypal_webhook_id', webhookId);
  await setSetting(env, 'paypal_connected_at', nowMs(env));
  return paypalStatus(env);
}

export async function paypalStatus(env) {
  const cfg = await paypalConfig(env);
  const [productId, webhookId, at] = await Promise.all([getSetting(env, 'paypal_product_id'), getSetting(env, 'paypal_webhook_id'), getSetting(env, 'paypal_connected_at')]);
  const boxed = await getSetting(env, 'paypal_secret');
  return {
    connected: !!(cfg && productId && webhookId),
    mode: cfg?.mode || null,
    from: cfg?.from || null,
    client_id_hint: cfg ? `${cfg.clientId.slice(0, 6)}…${cfg.clientId.slice(-4)}` : null,
    connected_at: at ? Number(at) : null,
    needs_keys_again: !cfg && !!boxed, // keys saved but can no longer be opened (owner key changed)
  };
}

// ---------- plans: one per price and free-days count, made when first needed ----------
export async function planFor(env, cfg, plan, freeDays) {
  const key = `paypal_plan_${plan.price_cents}_${plan.currency}_${freeDays}`;
  const have = await getSetting(env, key);
  if (have) return have;
  const productId = await getSetting(env, 'paypal_product_id');
  if (!productId) throw new HttpError(503, 'Paying online is coming soon. For now, message us on WhatsApp to pay.', 'billing_not_ready');
  const price = (plan.price_cents / 100).toFixed(2);
  const cycles = [];
  if (freeDays > 0) cycles.push({ frequency: { interval_unit: 'DAY', interval_count: freeDays }, tenure_type: 'TRIAL', sequence: 1, total_cycles: 1 });
  cycles.push({
    frequency: { interval_unit: 'MONTH', interval_count: 1 }, tenure_type: 'REGULAR', sequence: cycles.length + 1, total_cycles: 0,
    pricing_scheme: { fixed_price: { value: price, currency_code: plan.currency } },
  });
  const r = await pp(env, cfg, 'POST', '/v1/billing/plans', {
    product_id: productId,
    name: `FullChair ${plan.name} ${plan.currency} ${price} a month${freeDays ? `, ${freeDays} days free` : ''}`.slice(0, 127),
    description: `FullChair ${plan.name}: ${plan.currency} ${price} a month${freeDays ? ` after ${freeDays} free days` : ''}.`.slice(0, 127),
    status: 'ACTIVE',
    billing_cycles: cycles,
    payment_preferences: { auto_bill_outstanding: true, setup_fee_failure_action: 'CONTINUE', payment_failure_threshold: 2 },
  }, { idem: `fc-plan-${randomId(12)}` });
  if (!r.data.id) throw new HttpError(502, 'PayPal did not make the plan. Please try again.', 'paypal_error');
  await setSetting(env, key, r.data.id);
  return r.data.id;
}

/** Days the barber already has free (trial left, or time already paid). The first PayPal charge comes after them. */
export function freeDaysLeft(worker, today, env) {
  const a = accessState(worker, today, env);
  if (!['trial', 'active'].includes(a.state) || !a.until) return 0;
  return Math.min(365, Math.max(0, daysBetween(today, a.until) + 1));
}

const LIVE_STATES = ['APPROVAL_PENDING', 'APPROVED', 'ACTIVE'];

/**
 * What My plan needs to show PayPal's own buttons (PayPal and "Debit or Credit Card") on the page.
 * The Client ID is public by design (it goes in PayPal's script address); the Secret never leaves the server.
 * The plan is the US$25 monthly plan with the barber's remaining free days first, made once and reused.
 */
export async function buttonsSetup(env, worker) {
  const cfg = await paypalConfig(env);
  if (!cfg || !(await paypalProvider.ready(env))) throw new HttpError(503, 'Paying online is coming soon. For now, message us on WhatsApp to pay.', 'billing_not_ready');
  if (worker.paypal_sub_id && ['ACTIVE', 'APPROVED'].includes(worker.paypal_status)) {
    throw new HttpError(409, 'Your PayPal monthly payment is already on.', 'paypal_already_on');
  }
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(worker.plan).first();
  if (!plan) throw new HttpError(409, 'No plan found for this account', 'no_plan');
  const freeDays = freeDaysLeft(worker, ownerToday(env), env);
  const planId = await planFor(env, cfg, plan, freeDays);
  return {
    client_id: cfg.clientId,
    mode: cfg.mode,
    plan_id: planId,
    custom_id: worker.id,
    currency: plan.currency,
    free_days: freeDays,
  };
}

/**
 * The barber approved a subscription in PayPal's window on My plan. Never trusts the page: reads the subscription
 * from PayPal and only takes it when PayPal says it belongs to this barber.
 */
export async function approvedFromButtons(env, worker, subId) {
  if (!SUB_ID.test(String(subId || ''))) throw new HttpError(400, 'That is not a PayPal subscription id.', 'bad_subscription');
  const owner = await syncSubscription(env, String(subId), { expectWorker: worker.id });
  if (!owner) throw new HttpError(400, 'PayPal did not confirm this payment for your account. Please try again.', 'paypal_not_confirmed');
  return env.DB.prepare('SELECT paypal_sub_id, paypal_status, paypal_next_billing, paid_until FROM workers WHERE id = ?').bind(worker.id).first();
}

// ---------- provider used by checkout.js ----------
export const paypalProvider = {
  name: 'paypal',
  async ready(env) {
    const cfg = await paypalConfig(env);
    if (!cfg) return false;
    return !!(await getSetting(env, 'paypal_product_id')) && !!(await getSetting(env, 'paypal_webhook_id'));
  },

  async createCheckout(env, { worker, plan, baseUrl }) {
    const cfg = await paypalConfig(env);
    if (worker.paypal_sub_id && worker.paypal_status === 'ACTIVE') {
      throw new HttpError(409, 'Your PayPal monthly payment is already on.', 'paypal_already_on');
    }
    const today = ownerToday(env);
    const freeDays = freeDaysLeft(worker, today, env);
    const planId = await planFor(env, cfg, plan, freeDays);
    const r = await pp(env, cfg, 'POST', '/v1/billing/subscriptions', {
      plan_id: planId,
      custom_id: worker.id,
      application_context: {
        brand_name: 'FullChair',
        shipping_preference: 'NO_SHIPPING',
        user_action: 'SUBSCRIBE_NOW',
        // return_url gets the subscription id added below, once PayPal gives it.
        return_url: `${baseUrl}/connect/paypal/return`,
        cancel_url: `${baseUrl}/app#/billing`,
      },
    }, { idem: `fc-sub-${worker.id}-${randomId(10)}` });
    const sub = r.data;
    const approve = (sub.links || []).find((l) => l.rel === 'approve' || l.rel === 'payer-action');
    if (!sub.id || !approve) throw new HttpError(502, 'The PayPal page did not open. Please try again.', 'billing_error');
    // Not marked as read yet, so My plan checks PayPal as soon as the barber comes back.
    await env.DB.prepare('UPDATE workers SET paypal_sub_id = ?, paypal_status = ?, paypal_next_billing = NULL, paypal_synced_at = NULL WHERE id = ?')
      .bind(sub.id, sub.status || 'APPROVAL_PENDING', worker.id).run();
    return { url: approve.href, free_days: freeDays };
  },

  /** Signed webhook from PayPal. Never trusts the body alone: checks the signature with PayPal, then reads the subscription from PayPal. */
  async handleWebhook(env, request) {
    const cfg = await paypalConfig(env);
    const webhookId = await getSetting(env, 'paypal_webhook_id');
    if (!cfg || !webhookId) return;
    const raw = await request.text();
    let event;
    try { event = JSON.parse(raw); } catch { return; }
    const hd = (n) => request.headers.get(n) || '';
    if (!hd('paypal-transmission-sig')) return;
    const v = await pp(env, cfg, 'POST', '/v1/notifications/verify-webhook-signature', {
      auth_algo: hd('paypal-auth-algo'), cert_url: hd('paypal-cert-url'), transmission_id: hd('paypal-transmission-id'),
      transmission_sig: hd('paypal-transmission-sig'), transmission_time: hd('paypal-transmission-time'),
      webhook_id: webhookId, webhook_event: event,
    }, { allow: [400] });
    if (v.data.verification_status !== 'SUCCESS') { console.warn('PayPal webhook not verified', event?.event_type); return; }
    const type = String(event.event_type || '');
    const res = event.resource || {};
    const subId = type.startsWith('BILLING.SUBSCRIPTION.') ? res.id : res.billing_agreement_id;
    if (!subId || !SUB_ID.test(String(subId))) return;
    await syncSubscription(env, String(subId), { cfg });
  },
};

/**
 * Read a subscription and its payments from PayPal and bring FullChair up to date. Safe to run any number of times.
 * Returns the worker id it belongs to, or null.
 */
export async function syncSubscription(env, subId, { cfg, expectWorker } = {}) {
  if (!SUB_ID.test(String(subId || ''))) return null;
  cfg = cfg || (await paypalConfig(env));
  if (!cfg) return null;
  const { status, data: sub } = await pp(env, cfg, 'GET', `/v1/billing/subscriptions/${subId}`, undefined, { allow: [404] });
  if (status === 404 || !sub.id) return null;
  const worker = await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(String(sub.custom_id || '')).first();
  if (!worker || (expectWorker && worker.id !== expectWorker)) return null;
  const next = sub.billing_info?.next_billing_time ? String(sub.billing_info.next_billing_time).slice(0, 10) : null;
  // A newer live subscription replaces an old one; an old one finishing never overwrites a newer one.
  const isCurrent = !worker.paypal_sub_id || worker.paypal_sub_id === sub.id || LIVE_STATES.includes(sub.status);
  if (isCurrent) {
    if (worker.paypal_sub_id && worker.paypal_sub_id !== sub.id && LIVE_STATES.includes(sub.status)) {
      await cancelSubscription(env, cfg, worker.paypal_sub_id, 'Replaced by a new FullChair subscription').catch(() => {});
    }
    await env.DB.prepare('UPDATE workers SET paypal_sub_id = ?, paypal_status = ?, paypal_next_billing = ?, paypal_synced_at = ? WHERE id = ?')
      .bind(sub.id, String(sub.status || ''), next, nowMs(env), worker.id).run();
  }
  await recordPayments(env, cfg, sub, worker);
  return worker.id;
}

async function recordPayments(env, cfg, sub, worker) {
  const { confirmOnlinePayment } = await import('./checkout.js');
  const end = new Date(nowMs(env) + 86400000).toISOString().replace(/\.\d+Z$/, 'Z');
  const start = new Date(Math.max(nowMs(env) - 400 * 86400000, Date.parse(sub.create_time || 0) - 86400000 || 0)).toISOString().replace(/\.\d+Z$/, 'Z');
  const r = await pp(env, cfg, 'GET', `/v1/billing/subscriptions/${sub.id}/transactions?start_time=${start}&end_time=${end}`, undefined, { allow: [404, 422] });
  const txs = Array.isArray(r.data.transactions) ? r.data.transactions : [];
  txs.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  for (const t of txs) {
    if (String(t.status).toUpperCase() !== 'COMPLETED' || !t.id) continue;
    const gross = t.amount_with_breakdown?.gross_amount || {};
    const cents = Math.round(Number(gross.value) * 100);
    if (!Number.isInteger(cents) || cents <= 0) continue;
    const fresh = await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(worker.id).first();
    await confirmOnlinePayment(env, 'paypal', {
      reference: worker.id, provider_ref: `paypal:${t.id}`, amount_cents: cents, currency: String(gross.currency_code || ''), months: 1,
      subscription: true, note: `PayPal ${sub.id}`, worker: fresh,
    });
  }
}

export async function cancelSubscription(env, cfg, subId, reason = 'Stopped in FullChair') {
  cfg = cfg || (await paypalConfig(env));
  if (!cfg || !SUB_ID.test(String(subId || ''))) return;
  await pp(env, cfg, 'POST', `/v1/billing/subscriptions/${subId}/cancel`, { reason: reason.slice(0, 127) }, { allow: [422] });
}

/** Cron: check subscriptions of accounts whose paid time is about to end (or just ended), at most every 6 hours each. */
export async function syncDueSubscriptions(env, limit = 20) {
  if (!(await paypalProvider.ready(env))) return { checked: 0 };
  const today = ownerToday(env);
  const { results } = await env.DB.prepare(`SELECT id, paypal_sub_id FROM workers
    WHERE paypal_sub_id IS NOT NULL AND paypal_status IN ('ACTIVE', 'APPROVED', 'SUSPENDED')
      AND (paid_until IS NULL OR paid_until <= ?)
      AND (paypal_synced_at IS NULL OR paypal_synced_at < ?)
    ORDER BY paypal_synced_at LIMIT ?`).bind(addDays(today, 1), nowMs(env) - 6 * 3600000, limit).all();
  let checked = 0;
  for (const w of results) {
    try { await syncSubscription(env, w.paypal_sub_id); checked++; } catch (e) { console.error('PayPal sync failed', w.id, e.message); }
    await env.DB.prepare('UPDATE workers SET paypal_synced_at = ? WHERE id = ?').bind(nowMs(env), w.id).run();
  }
  return { checked };
}

// PayPal monthly subscriptions for the three plans. The owner pastes the PayPal app's Client ID and Secret on the owner
// page; the site then makes one product, one monthly plan per Marlon Tow plan, and a webhook, and keeps their ids.
// Nothing in a webhook is trusted as it comes: every payment and subscription is read back from PayPal first.
import { HttpError, PLANS, getSetting, setSetting, nowMs } from './util.js';

const BASE = { live: 'https://api-m.paypal.com', sandbox: 'https://api-m.sandbox.paypal.com' };
export const WEBHOOK_EVENTS = [
  'PAYMENT.SALE.COMPLETED',
  'BILLING.SUBSCRIPTION.ACTIVATED',
  'BILLING.SUBSCRIPTION.RE-ACTIVATED',
  'BILLING.SUBSCRIPTION.UPDATED',
  'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.SUSPENDED',
  'BILLING.SUBSCRIPTION.EXPIRED',
  'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
];

export async function paypalSettings(env) {
  const raw = await getSetting(env, 'paypal');
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    return s && s.client_id && s.secret && s.plans ? s : null;
  } catch {
    return null;
  }
}

const tokens = new Map(); // per Worker instance: client id -> { token, until }

async function token(env, s) {
  const cached = tokens.get(s.client_id + s.mode);
  if (cached && cached.until > nowMs(env) + 60000) return cached.token;
  const res = await fetch(BASE[s.mode] + '/v1/oauth2/token', {
    method: 'POST',
    headers: { authorization: 'Basic ' + btoa(`${s.client_id}:${s.secret}`), 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) {
    throw new HttpError(res.status === 401 ? 400 : 502,
      res.status === 401 ? 'PayPal did not accept that Client ID and Secret. Check that both come from the same app, and Live or Sandbox matches.' : 'PayPal could not be reached. Try again in a minute.',
      'paypal_auth');
  }
  const data = await res.json();
  tokens.set(s.client_id + s.mode, { token: data.access_token, until: nowMs(env) + (Number(data.expires_in) || 3000) * 1000 });
  return data.access_token;
}

export async function pp(env, s, method, path, body, extraHeaders = {}) {
  const res = await fetch(BASE[s.mode] + path, {
    method,
    headers: { authorization: 'Bearer ' + (await token(env, s)), 'content-type': 'application/json', accept: 'application/json', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { ok: res.ok, status: res.status, data };
}

/** Owner connects PayPal: check the keys, make the product, the three monthly plans and the webhook. */
export async function connect(env, { client_id, secret, mode }, site) {
  const s = { client_id, secret, mode, plans: {} };
  tokens.delete(client_id + mode);
  await token(env, s); // throws a plain message when the keys are wrong
  const old = await paypalSettings(env);
  const same = old && old.client_id === client_id && old.mode === mode;
  if (same && old.product_id) s.product_id = old.product_id;
  if (!s.product_id) {
    const p = await pp(env, s, 'POST', '/v1/catalogs/products', {
      name: 'Marlon Tow', description: 'Tow and wrecker company software by M. D. Williams Enterprise', type: 'SERVICE', category: 'SOFTWARE',
    });
    if (!p.ok) throw new HttpError(502, 'PayPal would not make the Marlon Tow product: ' + ppMessage(p), 'paypal_product');
    s.product_id = p.data.id;
  }
  for (const plan of PLANS) {
    const price = (plan.price_cents / 100).toFixed(2);
    if (same && old.plans?.[plan.id] && old.prices?.[plan.id] === price) {
      s.plans[plan.id] = old.plans[plan.id];
    } else {
      s.plans[plan.id] = await makePlan(env, s, plan, price);
    }
    s.prices = { ...(s.prices || {}), [plan.id]: price };
  }
  if (same) s.old_plans = { ...(old.old_plans || {}), ...oldIds(old, s) };
  // The webhook tells the site about each monthly payment and any cancel.
  const url = site + '/api/paypal/webhook';
  let webhookId = same && old.webhook_url === url ? old.webhook_id : null;
  if (!webhookId) {
    const w = await pp(env, s, 'POST', '/v1/notifications/webhooks', { url, event_types: WEBHOOK_EVENTS.map((name) => ({ name })) });
    if (w.ok) webhookId = w.data.id;
    else if (w.data?.name === 'WEBHOOK_URL_ALREADY_EXISTS') {
      const list = await pp(env, s, 'GET', '/v1/notifications/webhooks');
      webhookId = list.data?.webhooks?.find((x) => x.url === url)?.id || null;
    }
  }
  s.webhook_id = webhookId;
  s.webhook_url = url;
  s.connected_at = nowMs(env);
  await setSetting(env, 'paypal', JSON.stringify(s));
  return s;
}

async function makePlan(env, s, plan, price) {
  const r = await pp(env, s, 'POST', '/v1/billing/plans', {
    product_id: s.product_id,
    name: `Marlon Tow ${plan.name}`,
    description: `${plan.trucks}, unlimited drivers and tows, billed monthly`,
    status: 'ACTIVE',
    billing_cycles: [{
      frequency: { interval_unit: 'MONTH', interval_count: 1 },
      tenure_type: 'REGULAR', sequence: 1, total_cycles: 0,
      pricing_scheme: { fixed_price: { value: price, currency_code: 'USD' } },
    }],
    payment_preferences: { auto_bill_outstanding: true, setup_fee_failure_action: 'CONTINUE', payment_failure_threshold: 3 },
  });
  if (!r.ok) throw new HttpError(502, `PayPal would not make the ${plan.name} plan: ` + ppMessage(r), 'paypal_plan');
  return r.data.id;
}

/** PayPal plan ids that were replaced (old prices), so a sign-up that started on one is still recognised. */
function oldIds(before, after) {
  const out = {};
  for (const [id, pid] of Object.entries(before.plans || {})) if (pid && pid !== after.plans[id]) out[pid] = id;
  return out;
}

/**
 * When a plan's price changes (Dec 15: $34, $90, $235), PayPal is already connected with plans at the old prices.
 * A PayPal plan's price can't be changed for new sign-ups, so a new plan is made at the new price the first time it
 * is needed, and the owner does not have to connect PayPal again. Old subscriptions keep their own plan.
 */
export async function ensurePrices(env, s) {
  const changed = PLANS.filter((plan) => s.prices?.[plan.id] !== (plan.price_cents / 100).toFixed(2) || !s.plans?.[plan.id]);
  if (!changed.length) return s;
  const before = { plans: { ...s.plans } };
  for (const plan of changed) {
    const price = (plan.price_cents / 100).toFixed(2);
    s.plans[plan.id] = await makePlan(env, s, plan, price);
    s.prices = { ...(s.prices || {}), [plan.id]: price };
  }
  s.old_plans = { ...(s.old_plans || {}), ...oldIds(before, s) };
  await setSetting(env, 'paypal', JSON.stringify(s));
  return s;
}

/** Is this PayPal plan id one of ours for this Marlon Tow plan (now, or at an older price)? */
export function isOurPlan(s, planId, paypalPlanId) {
  return !!paypalPlanId && (s.plans?.[planId] === paypalPlanId || s.old_plans?.[paypalPlanId] === planId);
}

export function ppMessage(r) {
  const d = r.data || {};
  return d.details?.[0]?.description || d.message || d.error_description || `error ${r.status}`;
}

/** A subscription for one sign-up. The first payment is taken the day the free trial ends. */
export async function createSubscription(env, s, signup, site) {
  await ensurePrices(env, s);
  const body = {
    plan_id: s.plans[signup.plan],
    custom_id: signup.id,
    subscriber: { email_address: signup.email },
    application_context: {
      brand_name: 'Marlon Tow',
      shipping_preference: 'NO_SHIPPING',
      user_action: 'SUBSCRIBE_NOW',
      return_url: `${site}/start?s=${signup.id}&paypal=done`,
      cancel_url: `${site}/start?s=${signup.id}&paypal=cancelled`,
    },
  };
  // Trial still running: PayPal starts billing at noon UTC on the day it ends. PayPal needs a start time in the future.
  const start = Date.parse(signup.trial_ends + 'T12:00:00Z');
  if (start > nowMs(env) + 3600000) body.start_time = new Date(start).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const r = await pp(env, s, 'POST', '/v1/billing/subscriptions', body, { prefer: 'return=representation' });
  if (!r.ok) throw new HttpError(502, 'PayPal could not start the subscription: ' + ppMessage(r), 'paypal_sub');
  const approve = r.data.links?.find((l) => l.rel === 'approve')?.href;
  if (!approve || !/^https:\/\/(www\.)?(sandbox\.)?paypal\.com\//.test(approve)) throw new HttpError(502, 'PayPal did not send a payment page', 'paypal_sub');
  return { id: r.data.id, approve };
}

export const getSubscription = (env, s, id) => pp(env, s, 'GET', `/v1/billing/subscriptions/${encodeURIComponent(id)}`);
export const getSale = (env, s, id) => pp(env, s, 'GET', `/v1/payments/sale/${encodeURIComponent(id)}`);

/** PayPal's word for a subscription, in ours. */
export function subStatus(paypalStatus) {
  return ({ ACTIVE: 'active', APPROVED: 'active', APPROVAL_PENDING: 'pending', SUSPENDED: 'suspended', CANCELLED: 'cancelled', EXPIRED: 'expired' })[paypalStatus] || 'pending';
}

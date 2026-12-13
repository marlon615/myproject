// Paying the US$25 plan online. FullChair is ready for a payment provider; the provider itself is plugged in
// here once the owner picks one. Until then the "Pay now" button says online payment is coming, and the owner
// can still mark a payment by hand in the owner dashboard.
//
// A provider is an object with:
//   name: 'paypal' (for example)
//   ready(env): true once its keys are set as secrets
//   createCheckout(env, { worker, plan, months, amount_cents, currency, reference, returnUrl, cancelUrl }) -> { url }
//   readWebhook(env, request) -> null when the call is not a finished payment, or
//     { reference, provider_ref, amount_cents, currency, months }
//     It must check the provider's signature itself and return null for anything it cannot verify.
import { HttpError } from './util.js';
import { markSubscriptionPaid } from './billing.js';
import { paypalProvider } from './paypal.js';

const PROVIDERS = { paypal: paypalProvider };

export function registerProvider(p) {
  PROVIDERS[p.name] = p;
}

/**
 * The provider in use, or null when online payment is not switched on yet. PayPal is used once the owner has
 * connected it in the owner dashboard (BILLING_PROVIDER can name another provider).
 */
export async function billingProvider(env) {
  if (env.__billingProvider) return env.__billingProvider; // tests
  const p = PROVIDERS[env.BILLING_PROVIDER || 'paypal'];
  return p && (await p.ready(env)) ? p : null;
}

export async function startCheckout(env, worker, baseUrl, months = 1) {
  const provider = await billingProvider(env);
  if (!provider) throw new HttpError(503, 'Paying online is coming soon. For now, message us on WhatsApp to pay.', 'billing_not_ready');
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(worker.plan).first();
  if (!plan) throw new HttpError(409, 'No plan found for this account', 'no_plan');
  const r = await provider.createCheckout(env, {
    worker, plan, months,
    amount_cents: plan.price_cents * months,
    currency: plan.currency,
    reference: worker.id,
    returnUrl: `${baseUrl}/app#/billing?paid=1`,
    cancelUrl: `${baseUrl}/app#/billing`,
    baseUrl,
  });
  if (!r || typeof r.url !== 'string' || !/^https:\/\//.test(r.url)) throw new HttpError(502, 'The payment page did not open. Please try again.', 'billing_error');
  return { url: r.url, provider: provider.name };
}

/**
 * A payment the provider confirmed. Counted once only: the provider's own payment id is stored and a repeat
 * of the same id changes nothing. The amount must cover the plan.
 */
export async function confirmOnlinePayment(env, providerName, { reference, provider_ref, amount_cents, currency, months = 1, subscription = false, note = '', worker: given = null }) {
  if (!provider_ref) throw new HttpError(400, 'Missing payment id', 'bad_payment');
  const seen = await env.DB.prepare('SELECT id FROM subscription_payments WHERE provider_ref = ?').bind(String(provider_ref)).first();
  if (seen) return { duplicate: true, id: seen.id };
  const worker = given || (await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(String(reference || '')).first());
  if (!worker) throw new HttpError(404, 'Unknown account', 'unknown_worker');
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(worker.plan).first();
  const m = Number.isInteger(months) && months >= 1 && months <= 24 ? months : 1;
  // A monthly subscription keeps the price it was started at, even if the plan price changes later.
  if (subscription ? (!Number.isInteger(amount_cents) || amount_cents <= 0 || (plan && currency !== plan.currency))
    : (plan && (currency !== plan.currency || !Number.isInteger(amount_cents) || amount_cents < plan.price_cents * m))) {
    throw new HttpError(400, 'The amount paid does not match the plan', 'amount_mismatch');
  }
  try {
    const r = await markSubscriptionPaid(env, worker, { months: m, amount_cents, method: 'online', provider: providerName, provider_ref: String(provider_ref), note });
    return { duplicate: false, ...r };
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return { duplicate: true };
    throw e;
  }
}

/** POST /webhooks/billing/:provider */
export async function billingWebhook(ctx) {
  const { env, params, request } = ctx;
  const provider = await billingProvider(env);
  if (!provider || provider.name !== params.provider) throw new HttpError(404, 'Not found', 'not_found');
  if (provider.handleWebhook) {
    await provider.handleWebhook(env, request);
    return new Response('ok', { status: 200 });
  }
  const paid = await provider.readWebhook(env, request);
  if (!paid) return new Response('ok', { status: 200 });
  await confirmOnlinePayment(env, provider.name, paid);
  return new Response('ok', { status: 200 });
}

// Paying with PayPal: the boss pays for months of the Marlon Tow plan; Marlon connects PayPal on the owner dashboard.
import { HttpError, json, readJson, nowMs } from '../lib/util.js';
import { localParts } from '../../public/shared/core.js';
import { createOrder, captureOrder, connectPaypal, disconnectPaypal, paypalStatus } from '../lib/paypal.js';

export async function order({ request, env, company, baseUrl }) {
  const b = await readJson(request);
  return json(await createOrder(env, company, Number(b.months) || 1, baseUrl));
}

export async function capture({ request, env, company }) {
  const b = await readJson(request);
  const today = localParts(company.timezone, nowMs(env)).date;
  return json({ ok: true, ...(await captureOrder(env, company, b.order_id, today)) });
}

export async function ownerGet({ env, baseUrl }) {
  return json({ paypal: await paypalStatus(env), return_url: `${baseUrl}/app` });
}

export async function ownerConnect({ request, env }) {
  const b = await readJson(request);
  if (!b.client_id || !b.secret) throw new HttpError(400, 'Paste both the Client ID and the Secret', 'bad_request');
  return json({ paypal: await connectPaypal(env, { clientId: b.client_id, secret: b.secret, mode: b.mode }) });
}

export async function ownerDisconnect({ env }) {
  await disconnectPaypal(env);
  return json({ paypal: await paypalStatus(env) });
}

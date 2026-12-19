// Paying with PayPal: the boss pays for months of the store plan; Marlon connects PayPal on the owner dashboard.
import { HttpError, json, readJson } from '../lib/util.js';
import { bossOnly } from '../lib/store.js';
import { createOrder, captureOrder, connectPaypal, disconnectPaypal, paypalStatus } from '../lib/paypal.js';

export async function order({ request, env, user, store, baseUrl }) {
  bossOnly(user);
  const b = await readJson(request);
  return json(await createOrder(env, store, Number(b.months) || 1, baseUrl));
}

export async function capture({ request, env, user, store }) {
  bossOnly(user);
  const b = await readJson(request);
  return json({ ok: true, ...(await captureOrder(env, store, b.order_id)) });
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

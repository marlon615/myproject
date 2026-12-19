// Who is asking: private links carry a key (after # so it never reaches server logs); the phone sends it in x-key.
// Keys are kept only as SHA-256 hashes. The sample accounts are made the first time a demo key is used.
import { HttpError, sha256, sameKey } from './util.js';
import { seedDemo } from './demo.js';
import { DEMO_KEYS } from '../../public/shared/sample.js';

const isDemoKey = (k) => k === DEMO_KEYS.owner || k === DEMO_KEYS.fleet || k === DEMO_KEYS.driver || DEMO_KEYS.stations.includes(k);
const keyOf = (req) => String(req.headers.get('x-key') || '');

async function lookup(env, req, fn) {
  const key = keyOf(req);
  if (key.length < 8) return null;
  const h = await sha256(key);
  let r = await fn(h);
  if (!r && isDemoKey(key) && env.DEMO !== 'off') { await seedDemo(env); r = await fn(h); }
  return r;
}

export async function stationFromReq(env, req) {
  const st = await lookup(env, req, (h) => env.STORE.stationByKey(h));
  if (!st) throw new HttpError(401, 'That station link is not right. Please use the link you were given.');
  const acc = await env.STORE.account(st.account_id);
  if (!acc || acc.status !== 'active' || st.status !== 'active') throw new HttpError(403, 'This station is switched off. Please speak to the owner.');
  return { station: st, account: acc };
}

export async function ownerFromReq(env, req, kind = 'stations') {
  const acc = await lookup(env, req, (h) => env.STORE.accountByKey(h));
  if (!acc || acc.kind !== kind) throw new HttpError(401, 'That dashboard link is not right. Please use the link you were given.');
  if (acc.status !== 'active') throw new HttpError(403, 'This account is paused. Please contact The Marlon Team.');
  return acc;
}

/** The fuel company side is built but switched off until Marlon turns it on for that account. */
export async function fleetFromReq(env, req) {
  const acc = await ownerFromReq(env, req, 'fuel_company');
  if (!acc.fleet_on) throw new HttpError(403, 'The fuel company side is switched off for this account for now.', { off: true });
  return acc;
}

export async function driverFromReq(env, req) {
  const d = await lookup(env, req, (h) => env.STORE.driverByKey(h));
  if (!d || d.status !== 'active') throw new HttpError(401, 'That driver link is not right. Please ask the office for your link.');
  const acc = await env.STORE.account(d.account_id);
  if (!acc || acc.status !== 'active') throw new HttpError(403, 'This account is paused.');
  if (!acc.fleet_on) throw new HttpError(403, 'The driver side is switched off for now.', { off: true });
  return { driver: d, account: acc };
}

export function adminCheck(env, req) {
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 16 || !sameKey(keyOf(req), env.ADMIN_KEY)) throw new HttpError(401, 'That admin link is not right.');
}

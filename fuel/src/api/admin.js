// Marlon's own dashboard: every customer account, their links, pausing, switching the fuel company side on,
// linking a station to its fuel company, and the demo requests from the website.
import { HttpError, json, readJson, clean, nowMs, randomToken, sha256, cleanEmail, cleanPhone } from '../lib/util.js';
import { adminCheck } from '../lib/auth.js';
import { settingsWith } from '../../public/shared/core.js';

const ownerLink = (env, kind, key) => `${env.APP_URL || ''}/${kind === 'fuel_company' ? 'fleet' : 'owner'}#key=${key}`;

export async function list(req, env) {
  adminCheck(env, req);
  const accounts = await env.STORE.accounts();
  return json({ accounts: accounts.map(({ key_hash, settings, ...a }) => a) });
}

export async function create(req, env) {
  adminCheck(env, req);
  const b = await readJson(req);
  const name = clean(b.name, 80);
  if (name.length < 2) throw new HttpError(400, 'Please enter the business name.');
  const kind = b.kind === 'fuel_company' ? 'fuel_company' : 'stations';
  const key = randomToken(18);
  const tz = clean(b.timezone, 60);
  let timezone = 'America/New_York';
  try { if (tz) { new Intl.DateTimeFormat('en-US', { timeZone: tz }); timezone = tz; } } catch { /* keep the default */ }
  const acc = { id: 'acc_' + randomToken(9), kind, name, owner_name: clean(b.owner_name, 60), key_hash: await sha256(key), settings: settingsWith({ timezone, unit: b.unit === 'gal' ? 'gal' : 'L' }), fleet_on: false, created_at: nowMs(env) };
  await env.STORE.addAccount(acc);
  return json({ account: { id: acc.id, name, kind }, link: ownerLink(env, kind, key) }, 201);
}

export async function update(req, env, { id }) {
  adminCheck(env, req);
  const acc = await env.STORE.account(id);
  if (!acc) throw new HttpError(404, 'Not found.');
  const b = await readJson(req);
  const f = {};
  if (b.status !== undefined) f.status = b.status === 'paused' ? 'paused' : 'active';
  if (b.fleet_on !== undefined) { if (acc.kind !== 'fuel_company') throw new HttpError(400, 'Only a fuel company account has the fuel company side.'); f.fleet_on = !!b.fleet_on; }
  if (Object.keys(f).length) await env.STORE.updateAccount(acc.id, f);
  return json({ ok: true });
}

export async function newLink(req, env, { id }) {
  adminCheck(env, req);
  const acc = await env.STORE.account(id);
  if (!acc) throw new HttpError(404, 'Not found.');
  if (acc.is_demo) throw new HttpError(400, 'The sample accounts keep their sample links.');
  const key = randomToken(18);
  await env.STORE.updateAccount(acc.id, { key_hash: await sha256(key) });
  return json({ link: ownerLink(env, acc.kind, key) });
}

export async function stations(req, env, { id }) {
  adminCheck(env, req);
  const list = await env.STORE.stations(id);
  return json({ stations: list.map((s) => ({ id: s.id, name: s.name, address: s.address, fuel_company_id: s.fuel_company_id, status: s.status })) });
}

/** Link a station to the fuel company that supplies it, so orders and trucks show on both sides (when switched on). */
export async function linkSupplier(req, env) {
  adminCheck(env, req);
  const b = await readJson(req);
  const st = await env.STORE.station(clean(b.station_id, 60));
  if (!st) throw new HttpError(404, 'Station not found.');
  if (b.fuel_company_id) {
    const fc = await env.STORE.account(clean(b.fuel_company_id, 60));
    if (!fc || fc.kind !== 'fuel_company') throw new HttpError(400, 'That is not a fuel company account.');
    await env.STORE.updateStation(st.id, { fuel_company_id: fc.id });
  } else await env.STORE.updateStation(st.id, { fuel_company_id: null });
  return json({ ok: true });
}

export async function leads(req, env) {
  adminCheck(env, req);
  return json({ leads: await env.STORE.leads() });
}

// ---------- the website's demo request form (public) ----------
export async function addLead(req, env) {
  const b = await readJson(req, 20000);
  if (b.website) return json({ ok: true }); // a hidden field only robots fill in
  const name = clean(b.name, 80), email = cleanEmail(b.email), phone = cleanPhone(b.phone);
  if (name.length < 2) throw new HttpError(400, 'Please enter your name.');
  if (!email && !phone) throw new HttpError(400, 'Please give an email address or a phone number so we can reach you.');
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  const ipHash = await sha256('lead:' + ip);
  const now = nowMs(env);
  if ((await env.STORE.leadsFromIp(ipHash, now - 3600000)) >= 5) throw new HttpError(429, 'Thanks, we already have your request. We will be in touch.');
  await env.STORE.addLead({ name, business: clean(b.business, 100), role: clean(b.role, 40), email, phone, stations: clean(b.stations, 20), gauge: clean(b.gauge, 40), message: clean(b.message, 1000), ip_hash: ipHash, created_at: now });
  return json({ ok: true }, 201);
}

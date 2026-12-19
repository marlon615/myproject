// The owner's private dashboard: every station, every delivery, every shortage, low tanks and orders.
// The numbers are worked out on the owner's screen from these records (with the same code the stations use).
import { HttpError, json, readJson, clean, cleanPhone, cleanEmail, num, nowMs, randomToken, sha256, DAY } from '../lib/util.js';
import { ownerFromReq } from '../lib/auth.js';
import { publicStation, tripsForStation } from './station.js';
import { settingsWith, DEFAULT_FUELS } from '../../public/shared/core.js';
import { emailReady, alertAddresses, sendEmail } from '../lib/email.js';
import { APP_NAME, COMPANY } from '../lib/util.js';

const link = (env, path, key) => `${env.APP_URL || ''}/${path}#key=${key}`;

export async function data(req, env) {
  const acc = await ownerFromReq(env, req);
  const now = nowMs(env);
  const days = Math.min(400, Math.max(7, Number(new URL(req.url).searchParams.get('days')) || 62));
  const stations = await env.STORE.stations(acc.id);
  const docs = await env.STORE.accountDocs(acc.id, ['tank', 'reading', 'order', 'delivery', 'alert'], now - days * DAY);
  const trips = [];
  for (const st of stations) for (const t of await tripsForStation(env, st)) trips.push({ ...t, station_id: st.id });
  return json({
    account: { id: acc.id, name: acc.name, owner_name: acc.owner_name, settings: settingsWith(acc.settings), setup_done: !!acc.setup_done, is_demo: !!acc.is_demo },
    stations: stations.map(publicStation), docs, trips, email_ready: emailReady(env), server_time: now,
  });
}

/** A test email to the owner's own alert addresses, so they can see alerts will reach them. */
export async function testEmail(req, env) {
  const acc = await ownerFromReq(env, req);
  const to = alertAddresses(acc.settings);
  if (!to.length) throw new HttpError(400, 'Add an email address for alerts first, then save.');
  if (!emailReady(env)) return json({ status: 'held', reason: 'Email alerts need setting up by The Marlon Team before any email can go out.' });
  const r = await sendEmail(env, to, {
    subject: `${APP_NAME}: test of your shortage alerts`,
    text: `This is a test. When a delivery at one of your stations comes up short, an email like this reaches you straight away, with the station, the fuel, the litres and dollars short, and a link to the proof report.\n\n${APP_NAME} · ${COMPANY}`,
    html: `<p>This is a test.</p><p>When a delivery at one of your stations comes up short, an email reaches you straight away, with the station, the fuel, the litres and dollars short, and a link to the proof report.</p><p style="color:#5b6b77;font-size:13px">${APP_NAME} · ${COMPANY}</p>`,
  });
  return json(r);
}

export function tidySettings(s, old) {
  const o = settingsWith(old);
  const out = { ...o };
  if (s.unit !== undefined) out.unit = s.unit === 'gal' ? 'gal' : 'L';
  if (s.dip_unit !== undefined) out.dip_unit = s.dip_unit === 'in' ? 'in' : 'cm';
  if (s.currency !== undefined) out.currency = clean(s.currency, 4) || '$';
  for (const [k, lo, hi] of [['tolerance_pct', 0, 5], ['tolerance_min', 0, 1000], ['settle_minutes', 0, 120], ['low_pct', 5, 80], ['lead_days', 0, 14], ['fill_pct', 50, 98]]) {
    if (s[k] !== undefined) { const n = num(s[k], lo, hi); if (n === null) throw new HttpError(400, `Please check ${k.replace(/_/g, ' ')}.`); out[k] = n; }
  }
  if (s.timezone !== undefined) { try { new Intl.DateTimeFormat('en-US', { timeZone: s.timezone }); out.timezone = s.timezone; } catch { throw new HttpError(400, 'Please pick a time zone.'); } }
  if (Array.isArray(s.fuels)) {
    const fuels = s.fuels.slice(0, 12).map((f) => ({ code: clean(f.code, 30).toLowerCase().replace(/[^a-z0-9_]/g, '') || clean(f.name, 30).toLowerCase().replace(/[^a-z0-9]+/g, '_'), name: clean(f.name, 30), color: /^#[0-9a-f]{6}$/i.test(f.color) ? f.color : '#555555', aliases: (Array.isArray(f.aliases) ? f.aliases : []).map((a) => clean(a, 30)).filter(Boolean).slice(0, 12) })).filter((f) => f.name && f.code);
    out.fuels = fuels.length ? fuels : DEFAULT_FUELS;
  }
  if (s.email_alerts !== undefined) out.email_alerts = s.email_alerts !== false;
  if (s.alert_emails !== undefined) {
    const list = (Array.isArray(s.alert_emails) ? s.alert_emails : String(s.alert_emails).split(/[\s,;]+/)).map((e) => String(e).trim()).filter(Boolean);
    const bad = list.find((e) => !cleanEmail(e));
    if (bad) throw new HttpError(400, `That email address doesn't look right: ${clean(bad, 60)}`);
    if (list.length > 5) throw new HttpError(400, 'Up to 5 email addresses for alerts.');
    out.alert_emails = [...new Set(list.map(cleanEmail))];
  }
  if (s.prices && typeof s.prices === 'object') {
    out.prices = { ...o.prices };
    for (const [k, v] of Object.entries(s.prices)) { const n = num(v, 0, 100); if (n !== null) out.prices[clean(k, 30)] = n; }
  }
  return out;
}

export async function update(req, env) {
  const acc = await ownerFromReq(env, req);
  const b = await readJson(req);
  const f = {};
  if (b.name !== undefined) { f.name = clean(b.name, 80); if (f.name.length < 2) throw new HttpError(400, 'Please enter your business name.'); }
  if (b.owner_name !== undefined) f.owner_name = clean(b.owner_name, 60);
  if (b.settings) f.settings = tidySettings(b.settings, acc.settings);
  if (b.setup_done !== undefined) f.setup_done = !!b.setup_done;
  if (Object.keys(f).length) await env.STORE.updateAccount(acc.id, f);
  const a = await env.STORE.account(acc.id);
  return json({ account: { id: a.id, name: a.name, owner_name: a.owner_name, settings: settingsWith(a.settings), setup_done: !!a.setup_done } });
}

export async function addStation(req, env) {
  const acc = await ownerFromReq(env, req);
  const b = await readJson(req);
  const name = clean(b.name, 80);
  if (name.length < 2) throw new HttpError(400, 'Please enter the station name.');
  if ((await env.STORE.stations(acc.id)).length >= 200) throw new HttpError(400, 'That is the most stations for one account. Please contact The Marlon Team.');
  const key = randomToken(18);
  const st = { id: 'st_' + randomToken(9), account_id: acc.id, name, address: clean(b.address, 160), key_hash: await sha256(key), supplier: { name: clean(b.supplier?.name, 80), whatsapp: cleanPhone(b.supplier?.whatsapp), email: cleanEmail(b.supplier?.email) }, created_at: nowMs(env) };
  await env.STORE.addStation(st);
  return json({ station: publicStation(await env.STORE.station(st.id)), link: link(env, 'station', key) }, 201);
}

async function ownStation(env, acc, id) {
  const st = await env.STORE.station(id);
  if (!st || st.account_id !== acc.id) throw new HttpError(404, 'Station not found.');
  return st;
}

export async function updateStation(req, env, { id }) {
  const acc = await ownerFromReq(env, req);
  const st = await ownStation(env, acc, id);
  const b = await readJson(req);
  const f = {};
  if (b.name !== undefined) { f.name = clean(b.name, 80); if (f.name.length < 2) throw new HttpError(400, 'Please enter the station name.'); }
  if (b.address !== undefined) f.address = clean(b.address, 160);
  if (b.status !== undefined) f.status = b.status === 'paused' ? 'paused' : 'active';
  if (b.supplier !== undefined) f.supplier = { ...st.supplier, name: clean(b.supplier?.name, 80), whatsapp: cleanPhone(b.supplier?.whatsapp), email: cleanEmail(b.supplier?.email) };
  if (Object.keys(f).length) await env.STORE.updateStation(st.id, f);
  return json({ station: publicStation(await env.STORE.station(st.id)) });
}

export async function stationLink(req, env, { id }) {
  const acc = await ownerFromReq(env, req);
  const st = await ownStation(env, acc, id);
  if (acc.is_demo && st.id.startsWith('st_demo')) throw new HttpError(400, 'Sample stations keep their sample links.');
  const key = randomToken(18);
  await env.STORE.updateStation(st.id, { key_hash: await sha256(key) });
  return json({ link: link(env, 'station', key) });
}

export async function alertSeen(req, env, { id }) {
  const acc = await ownerFromReq(env, req);
  const d = await env.STORE.doc(id);
  if (!d || d.account_id !== acc.id || d.kind !== 'alert') throw new HttpError(404, 'Not found.');
  await env.STORE.putDoc({ ...d, data: { ...d.data, seen: true }, updated_at: nowMs(env) });
  return json({ ok: true });
}

// The station manager's app talks to these. The phone keeps everything itself and sends it here when it has signal,
// so the server takes whole documents (tank, reading, order, delivery, alert) and checks every one.
import { HttpError, json, readJson, clean, cleanPhone, cleanEmail, num, nowMs, randomToken, sha256, DAY } from '../lib/util.js';
import { stationFromReq } from '../lib/auth.js';
import { deliveryResult, settingsWith } from '../../public/shared/core.js';
import { readPhoto } from '../lib/vision.js';
import { shortageAlert } from '../lib/email.js';

const KINDS = new Set(['tank', 'reading', 'order', 'delivery', 'alert']);
const MAX_DOC = 60000;
const MAX_PHOTO = 1_200_000;

export function publicStation(st) {
  return { id: st.id, name: st.name, address: st.address, supplier: st.supplier || {}, setup_done: !!st.setup_done, lat: st.lat, lng: st.lng, has_atg: !!st.atg_key_hash, fuel_company_id: st.fuel_company_id || null, status: st.status };
}

/** Active trucks heading to this station (only when its fuel company is on the app and switched on). */
export async function tripsForStation(env, st) {
  if (!st.fuel_company_id) return [];
  const fc = await env.STORE.account(st.fuel_company_id);
  if (!fc || !fc.fleet_on || fc.status !== 'active') return [];
  const drivers = new Map((await env.STORE.drivers(fc.id)).map((d) => [d.id, d]));
  return (await env.STORE.stationTrips(st.id)).map((t) => ({
    id: t.id, status: t.status, company: fc.name.replace(/ \(sample\)$/, ''), driver: drivers.get(t.driver_id)?.name || '', truck: drivers.get(t.driver_id)?.truck || '',
    ticket: t.data.ticket || null, loaded_at: t.data.loaded_at || null, left_at: t.data.left_at || null, order_id: t.order_id, lat: t.lat, lng: t.lng, loc_at: t.loc_at,
  }));
}

async function supplierOnApp(env, st) {
  if (!st.fuel_company_id) return false;
  const fc = await env.STORE.account(st.fuel_company_id);
  return Boolean(fc && fc.fleet_on && fc.status === 'active');
}

export async function state(req, env) {
  const { station, account } = await stationFromReq(env, req);
  const since = Number(new URL(req.url).searchParams.get('since')) || 0;
  const docs = await env.STORE.stationDocs(station.id, since);
  return json({
    station: publicStation(station),
    account: { name: account.name, settings: settingsWith(account.settings), is_demo: !!account.is_demo },
    docs, trips: await tripsForStation(env, station), supplier_on_app: await supplierOnApp(env, station), server_time: nowMs(env),
  });
}

function tidy(kind, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'A record could not be read.');
  const size = JSON.stringify(data).length;
  if (size > MAX_DOC) throw new HttpError(413, 'A record is too big. Photos must be sent on their own.');
  if (kind === 'tank') {
    const cap = num(data.capacity, 100, 500000);
    if (!clean(data.name, 40) || !cap || !clean(data.fuel, 30)) throw new HttpError(400, 'Each tank needs a name, a fuel type and a size.');
    return { ...data, name: clean(data.name, 40), fuel: clean(data.fuel, 30), capacity: cap, diameter_cm: num(data.diameter_cm, 30, 1000), length_cm: num(data.length_cm, 30, 5000), dead_litres: num(data.dead_litres, 0, cap) || 0, chart: Array.isArray(data.chart) ? data.chart.slice(0, 400).map((r) => [Number(r[0]), Number(r[1])]).filter((r) => r.every(Number.isFinite)) : [], atg_no: num(data.atg_no, 0, 99) };
  }
  if (kind === 'reading') {
    if (!clean(data.tank_id, 60) || num(data.litres, 0, 500000) === null) throw new HttpError(400, 'A tank reading needs a tank and the litres.');
    return { ...data, litres: Number(data.litres) };
  }
  return data;
}

export async function sync(req, env) {
  const { station, account } = await stationFromReq(env, req);
  const body = await readJson(req, 2_000_000);
  const incoming = Array.isArray(body.docs) ? body.docs.slice(0, 500) : [];
  const now = nowMs(env);
  const order = { tank: 0, order: 1, reading: 2, delivery: 3, alert: 4 };
  incoming.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  const settings = settingsWith(account.settings);
  const saved = [], skipped = [], results = {};
  for (const d of incoming) {
    const id = clean(d.id, 80);
    if (!id || !KINDS.has(d.kind)) { skipped.push(id); continue; }
    const old = await env.STORE.doc(id);
    if (old && (old.station_id !== station.id || old.kind !== d.kind)) { skipped.push(id); continue; }
    const updated = Math.min(Number(d.updated_at) || now, now + 5 * 60000);
    if (old && old.updated_at >= updated) { saved.push(id); continue; } // the server already has this or newer
    if (old && old.kind === 'delivery' && old.data.status === 'done') { skipped.push(id); continue; } // a signed delivery is proof: it never changes
    const data = d.deleted ? (old?.data || {}) : tidy(d.kind, d.data);
    let at = Number(d.at) || now;
    if (d.kind === 'delivery' && data.status === 'done' && !d.deleted) {
      const tanks = (await env.STORE.stationDocs(station.id, 0)).filter((x) => x.kind === 'tank' && !x.deleted).map((x) => ({ id: x.id, ...x.data }));
      const ord = data.order_id ? await env.STORE.doc(data.order_id) : null;
      data.result = deliveryResult(data, tanks, settings, ord && ord.station_id === station.id ? ord.data : null);
      at = Number(data.finished_at) || at;
      if (data.result.status === 'short' || data.result.status === 'over') {
        let rep = await env.STORE.reportFor(id);
        if (!rep) { rep = { token: randomToken(18), delivery_id: id, station_id: station.id, account_id: account.id, created_at: now }; await env.STORE.addReport(rep); rep = await env.STORE.reportFor(id); }
        data.report_token = rep.token;
        if (data.result.status === 'short' && !(await env.STORE.doc(id + '_alert'))) {
          // The owner hears about it once: on the dashboard, and by email to the alert addresses in Settings.
          const email = await shortageAlert(env, { account, station, delivery: { ...data, finished_at: at }, reportToken: data.report_token });
          await env.STORE.putDoc({ id: id + '_alert', account_id: account.id, station_id: station.id, kind: 'alert', data: { type: 'shortage', delivery_id: id, seen: false, email: { ...email, at: nowMs(env) } }, at, updated_at: now, deleted: false });
        }
      }
      if (data.trip_id) {
        const trip = await env.STORE.trip(data.trip_id);
        if (trip && trip.station_id === station.id) await env.STORE.updateTrip(trip.id, { status: 'done', updated_at: now });
      }
      if (ord && ord.station_id === station.id && ord.data.status !== 'delivered') await env.STORE.putDoc({ ...ord, data: { ...ord.data, status: 'delivered', delivery_id: id }, updated_at: now });
      results[id] = { result: data.result, report_token: data.report_token || null };
    }
    await env.STORE.putDoc({ id, account_id: account.id, station_id: station.id, kind: d.kind, data, at, updated_at: updated, deleted: !!d.deleted });
    saved.push(id);
  }
  return json({ saved, skipped, results, server_time: now });
}

export async function putPhoto(req, env) {
  const { station, account } = await stationFromReq(env, req);
  const b = await readJson(req, MAX_PHOTO + 2000);
  const id = clean(b.id, 80);
  if (!id || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(String(b.data || '')) || b.data.length > MAX_PHOTO) throw new HttpError(400, 'That photo could not be saved. Please take it again.');
  const old = await env.STORE.photo(id);
  if (old && old.station_id !== station.id) throw new HttpError(409, 'That photo id is taken.');
  await env.STORE.putPhoto({ id, station_id: station.id, account_id: account.id, data: b.data, created_at: nowMs(env) });
  return json({ ok: true, id });
}

/** A photo, for the station that took it or its owner (or the fuel company's driver for a trip photo). */
export async function getPhoto(req, env, { id }) {
  const p = await env.STORE.photo(id);
  const key = String(req.headers.get('x-key') || '');
  if (!p || key.length < 8) throw new HttpError(404, 'Photo not found.');
  const h = await sha256(key);
  const st = await env.STORE.stationByKey(h);
  const acc = st ? null : await env.STORE.accountByKey(h);
  const drv = st || acc ? null : await env.STORE.driverByKey(h);
  const ok = (st && st.id === p.station_id) || (acc && acc.id === p.account_id) || (drv && drv.account_id === p.account_id);
  if (!ok) throw new HttpError(404, 'Photo not found.');
  return json({ id: p.id, data: p.data }, 200, { 'cache-control': 'private, max-age=86400' });
}

export async function read(req, env) {
  const { station, account } = await stationFromReq(env, req);
  const b = await readJson(req, MAX_PHOTO + 2000);
  if (!['ticket', 'dip'].includes(b.kind)) throw new HttpError(400, 'Unknown photo kind.');
  if (!env.ANTHROPIC_API_KEY) return json({ reader: false });
  const n = await env.STORE.bumpAi(station.id, Math.floor(nowMs(env) / 3600000));
  if (n > 60) return json({ reader: false, busy: true });
  const out = await readPhoto(env, b.kind, b.image, settingsWith(account.settings));
  return json(out ? { reader: true, read: out } : { reader: true, read: null });
}

export async function profile(req, env) {
  const { station } = await stationFromReq(env, req);
  const b = await readJson(req);
  const f = {};
  if (b.name !== undefined) { f.name = clean(b.name, 80); if (f.name.length < 2) throw new HttpError(400, 'Please enter the station name.'); }
  if (b.address !== undefined) f.address = clean(b.address, 160);
  if (b.supplier !== undefined) f.supplier = { name: clean(b.supplier?.name, 80), whatsapp: cleanPhone(b.supplier?.whatsapp), email: cleanEmail(b.supplier?.email), contact: clean(b.supplier?.contact, 60) };
  if (b.setup_done !== undefined) f.setup_done = !!b.setup_done;
  if (b.lat !== undefined && b.lng !== undefined) { f.lat = num(b.lat, -90, 90); f.lng = num(b.lng, -180, 180); }
  if (Object.keys(f).length) await env.STORE.updateStation(station.id, f);
  return json({ station: publicStation(await env.STORE.station(station.id)) });
}

/** A key for a tank gauge bridge at this station. Shown once. */
export async function atgKey(req, env) {
  const { station } = await stationFromReq(env, req);
  const key = randomToken(24);
  await env.STORE.updateStation(station.id, { atg_key_hash: await sha256(key) });
  return json({ key, url: `${env.APP_URL || ''}/api/atg/readings` });
}

export const RECENT = 62 * DAY;

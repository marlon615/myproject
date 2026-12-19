// The fuel company side: the company's dashboard and each driver's own link. Built and working, but switched off
// for every account until Marlon turns it on (accounts.fleet_on). Nothing here can be reached while it is off.
import { HttpError, json, readJson, clean, num, nowMs, randomToken, sha256, DAY } from '../lib/util.js';
import { fleetFromReq, driverFromReq } from '../lib/auth.js';
import { settingsWith } from '../../public/shared/core.js';
import { readPhoto } from '../lib/vision.js';

const STATUSES = ['loading', 'on_way', 'arrived', 'done', 'cancelled'];
const link = (env, key) => `${env.APP_URL || ''}/driver#key=${key}`;

// ---------- the fuel company's dashboard ----------
export async function data(req, env) {
  const acc = await fleetFromReq(env, req);
  const now = nowMs(env);
  const stations = await env.STORE.stationsSuppliedBy(acc.id);
  const orders = await env.STORE.ordersForSupplier(acc.id, now - 21 * DAY);
  return json({
    account: { id: acc.id, name: acc.name, settings: settingsWith(acc.settings), is_demo: !!acc.is_demo },
    drivers: await env.STORE.drivers(acc.id),
    trips: await env.STORE.accountTrips(acc.id, now - 14 * DAY),
    stations: stations.map((s) => ({ id: s.id, name: s.name, address: s.address, lat: s.lat, lng: s.lng })),
    orders: orders.map((o) => ({ id: o.id, station_id: o.station_id, at: o.at, ...o.data })),
    server_time: now,
  });
}

export async function addDriver(req, env) {
  const acc = await fleetFromReq(env, req);
  const b = await readJson(req);
  const name = clean(b.name, 60);
  if (name.length < 2) throw new HttpError(400, "Please enter the driver's name.");
  const key = randomToken(18);
  const d = { id: 'drv_' + randomToken(9), account_id: acc.id, name, truck: clean(b.truck, 30), key_hash: await sha256(key), created_at: nowMs(env) };
  await env.STORE.addDriver(d);
  return json({ driver: { id: d.id, name, truck: d.truck, status: 'active' }, link: link(env, key) }, 201);
}

export async function driverLink(req, env, { id }) {
  const acc = await fleetFromReq(env, req);
  const d = (await env.STORE.drivers(acc.id)).find((x) => x.id === id);
  if (!d) throw new HttpError(404, 'Driver not found.');
  if (acc.is_demo) throw new HttpError(400, 'The sample driver keeps the sample link.');
  const key = randomToken(18);
  await env.STORE.updateDriver(d.id, { key_hash: await sha256(key) });
  return json({ link: link(env, key) });
}

export async function updateDriver(req, env, { id }) {
  const acc = await fleetFromReq(env, req);
  const d = (await env.STORE.drivers(acc.id)).find((x) => x.id === id);
  if (!d) throw new HttpError(404, 'Driver not found.');
  const b = await readJson(req);
  const f = {};
  if (b.status !== undefined) f.status = b.status === 'off' ? 'off' : 'active';
  if (b.truck !== undefined) f.truck = clean(b.truck, 30);
  if (b.name !== undefined && clean(b.name, 60).length >= 2) f.name = clean(b.name, 60);
  if (Object.keys(f).length) await env.STORE.updateDriver(d.id, f);
  return json({ ok: true });
}

/** Give a station's order to a driver: it shows on the driver's phone as a trip. */
export async function assign(req, env, { id }) {
  const acc = await fleetFromReq(env, req);
  const b = await readJson(req);
  const order = await env.STORE.doc(id);
  const st = order && (await env.STORE.station(order.station_id));
  if (!order || order.kind !== 'order' || !st || st.fuel_company_id !== acc.id) throw new HttpError(404, 'Order not found.');
  const driver = (await env.STORE.drivers(acc.id)).find((x) => x.id === b.driver_id && x.status === 'active');
  if (!driver) throw new HttpError(400, 'Please pick a driver.');
  const now = nowMs(env);
  const t = { id: 'trip_' + randomToken(9), account_id: acc.id, driver_id: driver.id, station_id: st.id, order_id: order.id, status: 'loading', data: { order_lines: order.data.lines || [] }, created_at: now, updated_at: now };
  await env.STORE.addTrip(t);
  await env.STORE.putDoc({ ...order, data: { ...order.data, status: 'assigned', driver: driver.name }, updated_at: now });
  return json({ trip: await env.STORE.trip(t.id) }, 201);
}

// ---------- the driver's own link ----------
export async function driverState(req, env) {
  const { driver, account } = await driverFromReq(env, req);
  const now = nowMs(env);
  const stations = await env.STORE.stationsSuppliedBy(account.id);
  return json({
    driver: { id: driver.id, name: driver.name, truck: driver.truck }, company: account.name.replace(/ \(sample\)$/, ''),
    settings: settingsWith(account.settings), trips: await env.STORE.driverTrips(driver.id, now - 2 * DAY),
    stations: stations.map((s) => ({ id: s.id, name: s.name, address: s.address, lat: s.lat, lng: s.lng })), server_time: now,
  });
}

function tidyTripData(old, b) {
  const data = { ...old };
  if (b.ticket) data.ticket = { number: clean(b.ticket.number, 40), depot: clean(b.ticket.depot, 80), seals: (b.ticket.seals || []).map((s) => clean(s, 30)).filter(Boolean).slice(0, 20), photo_id: clean(b.ticket.photo_id, 80) || null, read_by: b.ticket.read_by === 'ai' ? 'ai' : 'hand', compartments: (b.ticket.compartments || []).slice(0, 12).map((c, i) => ({ no: Number(c.no) || i + 1, fuel: clean(c.fuel, 30), litres: num(c.litres, 0, 100000) || 0 })) };
  if (b.station_name !== undefined) data.station_name = clean(b.station_name, 80);
  if (b.drop) data.drop = { person: clean(b.drop.person, 60), photos: (b.drop.photos || []).map((p) => clean(p, 80)).slice(0, 12), signature_photo_id: clean(b.drop.signature_photo_id, 80) || null, notes: clean(b.drop.notes, 300), litres: (b.drop.litres || []).slice(0, 12).map((x) => num(x, 0, 100000) || 0), at: Number(b.drop.at) || null };
  if (JSON.stringify(data).length > 60000) throw new HttpError(413, 'That is too much to save at once.');
  return data;
}

export async function newTrip(req, env) {
  const { driver, account } = await driverFromReq(env, req);
  const b = await readJson(req);
  const now = nowMs(env);
  let stationId = null;
  if (b.station_id) {
    const st = await env.STORE.station(b.station_id);
    if (!st || st.fuel_company_id !== account.id) throw new HttpError(400, 'That station is not one of yours on the app.');
    stationId = st.id;
  } else if (clean(b.station_name, 80).length < 2) throw new HttpError(400, 'Please pick the station or type its name.');
  const t = { id: 'trip_' + randomToken(9), account_id: account.id, driver_id: driver.id, station_id: stationId, order_id: null, status: 'loading', data: tidyTripData({}, b), created_at: now, updated_at: now };
  await env.STORE.addTrip(t);
  return json({ trip: await env.STORE.trip(t.id) }, 201);
}

async function ownTrip(env, driver, id) {
  const t = await env.STORE.trip(id);
  if (!t || t.driver_id !== driver.id) throw new HttpError(404, 'Trip not found.');
  return t;
}

export async function updateTrip(req, env, { id }) {
  const { driver } = await driverFromReq(env, req);
  const t = await ownTrip(env, driver, id);
  const b = await readJson(req);
  const now = nowMs(env);
  const f = { data: tidyTripData(t.data, b), updated_at: now };
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) throw new HttpError(400, 'Unknown trip status.');
    f.status = b.status;
    if (b.status === 'on_way') { f.data.left_at = now; f.data.loaded_at = f.data.loaded_at || now; }
    if (b.status === 'arrived') f.data.arrived_at = now;
    if (b.status === 'done') f.data.done_at = now;
    if (t.order_id && ['on_way', 'arrived'].includes(b.status)) {
      const o = await env.STORE.doc(t.order_id);
      if (o) await env.STORE.putDoc({ ...o, data: { ...o.data, status: b.status }, updated_at: now });
    }
  }
  await env.STORE.updateTrip(t.id, f);
  return json({ trip: await env.STORE.trip(t.id) });
}

/** Where the truck is, sent every 30 seconds or so while the driver's app is open. */
export async function location(req, env, { id }) {
  const { driver } = await driverFromReq(env, req);
  const t = await ownTrip(env, driver, id);
  const b = await readJson(req);
  const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
  if (lat === null || lng === null) throw new HttpError(400, 'Location could not be read.');
  if (!['loading', 'on_way', 'arrived'].includes(t.status)) return json({ ok: false });
  await env.STORE.updateTrip(t.id, { lat, lng, loc_at: nowMs(env), updated_at: nowMs(env) });
  return json({ ok: true });
}

export async function driverPhoto(req, env) {
  const { driver, account } = await driverFromReq(env, req);
  const b = await readJson(req, 1_210_000);
  const id = clean(b.id, 80);
  if (!id || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(String(b.data || '')) || b.data.length > 1_200_000) throw new HttpError(400, 'That photo could not be saved. Please take it again.');
  const old = await env.STORE.photo(id);
  if (old && old.account_id !== account.id) throw new HttpError(409, 'That photo id is taken.');
  await env.STORE.putPhoto({ id, station_id: 'driver:' + driver.id, account_id: account.id, data: b.data, created_at: nowMs(env) });
  return json({ ok: true, id });
}

export async function driverRead(req, env) {
  const { driver, account } = await driverFromReq(env, req);
  const b = await readJson(req, 1_210_000);
  if (!env.ANTHROPIC_API_KEY) return json({ reader: false });
  const n = await env.STORE.bumpAi('driver:' + driver.id, Math.floor(nowMs(env) / 3600000));
  if (n > 60) return json({ reader: false, busy: true });
  const out = await readPhoto(env, 'ticket', b.image, settingsWith(account.settings));
  return json({ reader: true, read: out });
}

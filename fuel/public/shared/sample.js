// Sample data for the demo: one owner with three stations, a month of morning readings, deliveries (three of them
// short), orders, and a fuel company with a driver on the way. Made the same way every time from "now".
// Every name, number and address here is made up for the demo.
import { DAY, deliveryResult, localISO, settingsWith } from './core.js';

export const DEMO_KEYS = { owner: 'demo-owner', stations: ['demo-station', 'demo-station-2', 'demo-station-3'], fleet: 'demo-fleet', driver: 'demo-driver' };

function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const SIZES = { 30000: [260, 565], 25000: [250, 509], 20000: [240, 442] };

export function buildSample(now) {
  const settings = settingsWith({ timezone: 'America/New_York', alert_emails: ['owner@harborpointfuels.example'] });
  const tz = settings.timezone;
  const R = rng(20261219);
  const acc = { id: 'acc_demo', kind: 'stations', name: 'Harbor Point Fuels (sample)', owner_name: 'Sample Owner', settings, setup_done: 1, is_demo: 1, created_at: now - 40 * DAY };
  const fleet = { id: 'acc_demo_fleet', kind: 'fuel_company', name: 'Coastal Petroleum (sample)', owner_name: 'Sample Dispatcher', settings, fleet_on: 1, setup_done: 1, is_demo: 1, created_at: now - 40 * DAY };
  const supplier = { name: 'Coastal Petroleum', whatsapp: '15555550123', email: 'orders@coastal-petroleum.example', contact: 'Dispatch' };
  const plan = [
    { id: 'st_demo1', name: 'Northgate Service Station', address: '1200 Northgate Road', lat: 40.7356, lng: -74.1724, manager: 'Kim (manager)', tanks: [['regular', 30000, 3150], ['premium', 20000, 1050], ['diesel', 25000, 2350]] },
    { id: 'st_demo2', name: 'Riverside Fuel Stop', address: '48 River Street', lat: 40.7448, lng: -74.0324, manager: 'Dee (manager)', tanks: [['regular', 25000, 2600], ['diesel', 25000, 2900]] },
    { id: 'st_demo3', name: 'Hillcrest Gas & Go', address: '9 Hillcrest Avenue', lat: 40.8257, lng: -74.2090, manager: 'Sam (manager)', tanks: [['regular', 20000, 2000], ['premium', 20000, 700], ['diesel', 20000, 1300]] },
  ];
  const stations = [], docs = [];
  const put = (station, kind, data, at, id) => docs.push({ id, account_id: acc.id, station_id: station.id, kind, data, at, updated_at: at, deleted: false });
  const todayISO = localISO(now, tz);
  const morning = (daysAgo) => Date.parse(new Date(Date.parse(todayISO + 'T00:00:00Z') - daysAgo * DAY).toISOString().slice(0, 10) + 'T11:30:00Z'); // 6:30 AM New York
  let orderNo = 1000, ticketNo = 52100;
  const shortPlan = { st_demo1: [[2, 5], [9, 13]], st_demo2: [[6, 12]], st_demo3: [[16, 22]] }; // windows (days ago) with one short delivery each

  plan.forEach((p, si) => {
    const station = { id: p.id, account_id: acc.id, name: p.name, address: p.address, supplier, fuel_company_id: si < 2 ? fleet.id : null, lat: p.lat, lng: p.lng, status: 'active', setup_done: 1, created_at: now - 40 * DAY };
    stations.push(station);
    const tanks = p.tanks.map(([fuel, cap, use], i) => {
      const [dia, len] = SIZES[cap];
      const t = { id: `${p.id}_t${i + 1}`, name: `Tank ${i + 1}`, fuel, capacity: cap, diameter_cm: dia, length_cm: len, chart: [], dead_litres: Math.round(cap * 0.03), read_by: 'dip', qr: `${p.id}-t${i + 1}-qr`, atg_no: i + 1, sort: i, use };
      put(station, 'tank', { ...t, use: undefined }, station.created_at, t.id);
      return t;
    });
    // Start each tank part full, then walk forward a day at a time.
    const level = new Map(tanks.map((t, i) => [t.id, t.capacity * (0.55 + 0.1 * i)]));
    let deliveryCount = 0;
    const usedWindows = new Set();
    for (let ago = 30; ago >= 0; ago--) {
      const at = morning(ago);
      if (at > now) break;
      for (const t of tanks) put(station, 'reading', { tank_id: t.id, litres: Math.round(level.get(t.id)), source: 'dip', by: p.manager }, at, `${t.id}_r${ago}`);
      // Who needs fuel today (under 35%), but never in the last 2 days (so today shows a real warning).
      const need = tanks.filter((t) => level.get(t.id) / t.capacity < 0.35 && ago >= 2);
      const usedBy = (t, frac) => t.use * frac * (0.85 + R() * 0.3);
      if (need.length) {
        deliveryCount++;
        const dAt = at + 4.5 * 3600000; // 11 AM
        const comps = [];
        let no = 1;
        for (const t of need) {
          const room = t.capacity * 0.9 - (level.get(t.id) - usedBy(t, 4.5 / 24));
          let left = Math.floor(room / 5000) * 5000;
          while (left > 0 && no <= 6) { const l = Math.min(5000, left); comps.push({ no: no++, fuel: t.fuel, litres: l, tank_id: t.id }); left -= l; }
        }
        const orderId = `${p.id}_o${deliveryCount}`;
        const order = { number: `FO-${++orderNo}`, lines: need.map((t) => ({ fuel: t.fuel, litres: comps.filter((c) => c.tank_id === t.id).reduce((s, c) => s + c.litres, 0) })), date: localISO(dAt, tz), time_of_day: 'morning', status: 'delivered', sent_via: 'whatsapp', by: p.manager };
        put(station, 'order', order, at - 2 * DAY, orderId);
        const win = shortPlan[p.id].find(([a, b]) => ago >= a && ago <= b && !usedWindows.has(a));
        if (win) usedWindows.add(win[0]);
        const isShort = Boolean(win);
        const dips = {};
        const shortTank = need[need.length - 1];
        for (const t of need) {
          const before = Math.round(level.get(t.id) - usedBy(t, 4.5 / 24));
          const sold = Math.round(40 + R() * 60);
          const onTicket = comps.filter((c) => c.tank_id === t.id).reduce((s, c) => s + c.litres, 0);
          const lost = isShort && t === shortTank ? 160 + Math.round(R() * 180) : Math.round((R() - 0.5) * 30);
          const after = before + onTicket - lost - sold;
          dips[t.id] = { before: { litres: before, source: 'dip', at: dAt }, after: { litres: after, source: 'dip', at: dAt + 40 * 60000 }, sold_during: sold };
          level.set(t.id, after + sold - usedBy(t, (24 - 4.5 - 0.7) / 24) - sold);
        }
        const delivery = {
          status: 'done', started_at: dAt, finished_at: dAt + 45 * 60000, order_id: orderId, supplier_name: supplier.name, driver_name: 'Andre B.', truck_no: 'T-14',
          ticket: { number: String(++ticketNo), time: dAt - 2 * 3600000, seals: comps.map((c, i) => `S${88410 + ticketNo * 3 + i}`), compartments: comps.map(({ tank_id, ...c }) => c), read_by: 'hand' },
          drops: comps.map((c) => ({ compartment_no: c.no, tank_id: c.tank_id, scanned: true, at: dAt + 10 * 60000 })),
          dips, settle_minutes: 15, settle_skipped: false,
          signatures: { driver: { name: 'Andre B.', at: dAt + 44 * 60000 }, manager: { name: p.manager, at: dAt + 45 * 60000 } },
          photos: [], by: p.manager,
        };
        delivery.result = deliveryResult(delivery, tanks, settings, order);
        const did = `${p.id}_d${deliveryCount}`;
        put(station, 'delivery', delivery, delivery.finished_at, did);
        if (delivery.result.status === 'short') put(station, 'alert', { type: 'shortage', delivery_id: did, seen: ago > 7 }, delivery.finished_at, `${did}_alert`);
      } else {
        for (const t of tanks) level.set(t.id, Math.max(0, level.get(t.id) - usedBy(t, 1)));
      }
    }
    // Make today's picture: diesel at Northgate runs out in about 2 days, Riverside has an order out for tomorrow.
    if (p.id === 'st_demo2') put(station, 'order', { number: `FO-${++orderNo}`, lines: [{ fuel: 'regular', litres: 15000 }], date: localISO(now + DAY, tz), time_of_day: 'morning', status: 'sent', sent_via: 'app', by: p.manager }, now - 5 * 3600000, `${p.id}_o_open`);
  });

  // Fix Northgate's diesel so the warning shows: roughly 2 days left this morning.
  const dz = docs.filter((d) => d.kind === 'reading' && d.data.tank_id === 'st_demo1_t3').sort((a, b) => a.at - b.at);
  if (dz.length >= 3) {
    const last = dz[dz.length - 1], prev = dz[dz.length - 2], prev2 = dz[dz.length - 3];
    last.data.litres = 4600; prev.data.litres = 6950; prev2.data.litres = 9300;
  }

  const driver = { id: 'drv_demo', account_id: fleet.id, name: 'Andre B.', truck: 'T-14', status: 'active', created_at: now - 30 * DAY };
  const trips = [{
    id: 'trip_demo1', account_id: fleet.id, driver_id: driver.id, station_id: 'st_demo1', order_id: null, status: 'on_way',
    data: { loaded_at: now - 50 * 60000, left_at: now - 35 * 60000, ticket: { number: '52188', compartments: [{ no: 1, fuel: 'regular', litres: 5000 }, { no: 2, fuel: 'regular', litres: 5000 }, { no: 3, fuel: 'premium', litres: 5000 }], seals: ['S99101', 'S99102', 'S99103'], read_by: 'hand' }, depot: 'Port terminal' },
    lat: 40.7050, lng: -74.1300, loc_at: now - 60000, created_at: now - 60 * 60000, updated_at: now - 60000,
  }];
  return { accounts: [acc, fleet], stations, docs, drivers: [driver], trips, settings };
}

// The whole server, from the station's phone, the owner, the fuel company, the driver, the tank gauge, the website
// and Marlon's own dashboard. Every test runs twice: on the real database (SQLite like D1) and on the in-memory
// store the in-page demo uses, so both behave the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, NOW, DAY } from './helpers.js';

const ST = 'demo-station', OWN = 'demo-owner', FLEET = 'demo-fleet', DRV = 'demo-driver', ADMIN = 'admin-key-for-tests-0123456789';
const JPEG = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');

for (const store of ['d1', 'mem']) {
  const t = (name, fn) => test(`[${store}] ${name}`, fn);

  t('pages: website, app, report page, demo; the name is filled in; tests and notes are not served', async () => {
    const env = makeEnv({ store });
    const home = await call(env, 'GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.data, /<title>Fuel/);
    assert.doesNotMatch(home.data, /\{\{APP\}\}/);
    assert.doesNotMatch(home.data, /Jamaica/i);
    for (const p of ['/station', '/owner', '/fleet', '/driver', '/admin', '/demo', '/report/abc']) assert.equal((await call(env, 'GET', p)).status, 200, p);
    assert.equal((await call(env, 'GET', '/public/app.js')).status, 200);
    assert.equal((await call(env, 'GET', '/src/index.js')).status, 200); // the demo runs this in the browser
    for (const p of ['/test/flow.test.js', '/README.md', '/wrangler.toml', '/migrations/0001_init.sql', '/package.json', '/dev/server.mjs']) assert.equal((await call(env, 'GET', p)).status, 404, p);
    assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  });

  t('station: sample data loads; a wrong link is refused', async () => {
    const env = makeEnv({ store });
    const r = await call(env, 'GET', '/api/station/state', { key: ST });
    assert.equal(r.status, 200);
    assert.equal(r.data.station.name, 'Northgate Service Station');
    assert.equal(r.data.docs.filter((d) => d.kind === 'tank').length, 3);
    assert.ok(r.data.docs.filter((d) => d.kind === 'reading').length >= 60);
    assert.equal(r.data.trips.length, 1); // the sample truck on its way
    assert.equal(r.data.supplier_on_app, true);
    assert.equal((await call(env, 'GET', '/api/station/state', { key: 'not-a-real-key-123' })).status, 401);
    assert.equal((await call(env, 'GET', '/api/station/state')).status, 401);
  });

  t('station: a short delivery is worked out by the server, gets a proof report and an owner alert, and can never change', async () => {
    const env = makeEnv({ store });
    await call(env, 'GET', '/api/station/state', { key: ST });
    await call(env, 'POST', '/api/station/photos', { key: ST, body: { id: 'p_ticket1', data: JPEG } });
    const delivery = {
      status: 'done', started_at: NOW - 3600000, finished_at: NOW, supplier_name: 'Coastal Petroleum', driver_name: 'Andre', truck_no: 'T-14', by: 'Kim',
      ticket: { number: '9001', compartments: [{ no: 1, fuel: 'diesel', litres: 10000 }], photo_id: 'p_ticket1' },
      drops: [{ compartment_no: 1, tank_id: 'st_demo1_t3', scanned: true }],
      dips: { st_demo1_t3: { before: { litres: 4000 }, after: { litres: 13600 }, sold_during: 50 } },
      signatures: { driver: { name: 'Andre' }, manager: { name: 'Kim' } },
      result: { status: 'ok', short_litres: 0 }, // a phone can't decide the result: the server works it out again
    };
    const r = await call(env, 'POST', '/api/station/sync', { key: ST, body: { docs: [{ id: 'd_test1', kind: 'delivery', data: delivery, at: NOW, updated_at: NOW }] } });
    assert.equal(r.status, 200);
    const res = r.data.results.d_test1;
    assert.equal(res.result.status, 'short');
    assert.equal(res.result.short_litres, 350); // 13,600 - 4,000 + 50 = 9,650 of 10,000
    assert.equal(res.result.short_money, 413); // 350 x 1.18
    assert.ok(res.report_token.length > 16);
    // Owner sees it and the alert.
    const o = await call(env, 'GET', '/api/owner/data', { key: OWN });
    assert.ok(o.data.docs.some((d) => d.id === 'd_test1' && d.data.result.status === 'short'));
    const alert = o.data.docs.find((d) => d.id === 'd_test1_alert');
    assert.equal(alert.data.seen, false);
    assert.equal((await call(env, 'POST', `/api/owner/alerts/${alert.id}/seen`, { key: OWN })).status, 200);
    // The public report shows it, with only the photos that belong to it.
    const rep = await call(env, 'GET', `/api/report/${res.report_token}`);
    assert.equal(rep.status, 200);
    assert.equal(rep.data.station.name, 'Northgate Service Station');
    assert.equal(rep.data.delivery.result.short_litres, 350);
    assert.equal(rep.data.delivery.received_by, 'Kim');
    assert.equal((await call(env, 'GET', `/api/report/${res.report_token}/photo/p_ticket1`)).data.data, JPEG);
    await call(env, 'POST', '/api/station/photos', { key: ST, body: { id: 'p_other', data: JPEG } });
    assert.equal((await call(env, 'GET', `/api/report/${res.report_token}/photo/p_other`)).status, 404);
    assert.equal((await call(env, 'GET', '/api/report/nope')).status, 404);
    // Signed means final: a later change is refused and the record stays as it was.
    const change = { ...delivery, dips: { st_demo1_t3: { before: { litres: 4000 }, after: { litres: 14000 } } } };
    const r2 = await call(env, 'POST', '/api/station/sync', { key: ST, body: { docs: [{ id: 'd_test1', kind: 'delivery', data: change, at: NOW, updated_at: NOW + 1000 }] } });
    assert.deepEqual(r2.data.skipped, ['d_test1']);
    const again = await call(env, 'GET', `/api/report/${res.report_token}`);
    assert.equal(again.data.delivery.result.short_litres, 350);
    // The order it belonged to is marked delivered when linked.
  });

  t('station: tanks, readings, orders; bad records refused; an older copy never overwrites a newer one', async () => {
    const env = makeEnv({ store });
    const tank = { name: 'Tank 9', fuel: 'kerosene', capacity: 10000, diameter_cm: 200, length_cm: 320, read_by: 'dip', qr: 'abc' };
    let r = await call(env, 'POST', '/api/station/sync', { key: ST, body: { docs: [
      { id: 't_new', kind: 'tank', data: tank, updated_at: NOW },
      { id: 'r_new', kind: 'reading', data: { tank_id: 't_new', litres: 5000 }, at: NOW, updated_at: NOW },
      { id: 'o_new', kind: 'order', data: { number: 'FO-1', lines: [{ fuel: 'kerosene', litres: 4000 }], status: 'sent' }, at: NOW, updated_at: NOW },
      { id: 'x_bad', kind: 'payment', data: {}, updated_at: NOW },
    ] } });
    assert.deepEqual(r.data.saved.sort(), ['o_new', 'r_new', 't_new']);
    assert.deepEqual(r.data.skipped, ['x_bad']);
    assert.equal((await call(env, 'POST', '/api/station/sync', { key: ST, body: { docs: [{ id: 't_bad', kind: 'tank', data: { name: '', capacity: 5 }, updated_at: NOW }] } })).status, 400);
    r = await call(env, 'POST', '/api/station/sync', { key: ST, body: { docs: [{ id: 'o_new', kind: 'order', data: { number: 'FO-1', lines: [], status: 'old' }, at: NOW, updated_at: NOW - 5000 }] } });
    const st = await call(env, 'GET', '/api/station/state', { key: ST });
    assert.equal(st.data.docs.find((d) => d.id === 'o_new').data.status, 'sent');
    // Another station can't touch this station's records.
    const other = await call(env, 'POST', '/api/station/sync', { key: 'demo-station-2', body: { docs: [{ id: 'o_new', kind: 'order', data: { status: 'cancelled' }, updated_at: NOW + 99999 }] } });
    assert.deepEqual(other.data.skipped, ['o_new']);
    // Only new changes come back with "since".
    const since = await call(env, 'GET', `/api/station/state?since=${NOW - 1}`, { key: ST });
    assert.deepEqual(since.data.docs.map((d) => d.id).sort(), ['o_new', 'r_new', 't_new']);
  });

  t('photos: only the station, its owner, or its fuel company can open them; sizes and formats are checked', async () => {
    const env = makeEnv({ store });
    await call(env, 'GET', '/api/station/state', { key: ST });
    assert.equal((await call(env, 'POST', '/api/station/photos', { key: ST, body: { id: 'p1', data: JPEG } })).status, 200);
    assert.equal((await call(env, 'POST', '/api/station/photos', { key: ST, body: { id: 'p2', data: 'data:text/html;base64,PGgxPg==' } })).status, 400);
    assert.equal((await call(env, 'GET', '/api/photos/p1', { key: ST })).data.data, JPEG);
    assert.equal((await call(env, 'GET', '/api/photos/p1', { key: OWN })).status, 200);
    assert.equal((await call(env, 'GET', '/api/photos/p1', { key: 'demo-station-2' })).status, 404);
    assert.equal((await call(env, 'GET', '/api/photos/p1')).status, 404);
    assert.equal((await call(env, 'POST', '/api/station/photos', { key: 'demo-station-2', body: { id: 'p1', data: JPEG } })).status, 409);
  });

  t('photo reading: off without a key; with a key the reply is checked and tidied; the hourly limit holds', async () => {
    let env = makeEnv({ store });
    assert.deepEqual((await call(env, 'POST', '/api/station/read', { key: ST, body: { kind: 'ticket', image: JPEG } })).data, { reader: false });
    let calls = 0;
    env = makeEnv({ store, ANTHROPIC_API_KEY: 'test', __fetch: async (url, init) => {
      calls++;
      const body = JSON.parse(init.body);
      assert.equal(body.messages[0].content[0].type, 'image');
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Here: {"ticket_number":"T-55","volume_unit":"L","compartments":[{"no":1,"product":"ULSD","volume":9500}],"seals":["S9"],"readable":true}' }] }), { status: 200 });
    } });
    const r = await call(env, 'POST', '/api/station/read', { key: ST, body: { kind: 'ticket', image: JPEG } });
    assert.equal(r.data.read.number, 'T-55');
    assert.deepEqual(r.data.read.compartments[0], { no: 1, product: 'ULSD', fuel: 'diesel', litres: 9500 });
    for (let i = 0; i < 60; i++) await call(env, 'POST', '/api/station/read', { key: ST, body: { kind: 'dip', image: JPEG } });
    assert.equal((await call(env, 'POST', '/api/station/read', { key: ST, body: { kind: 'dip', image: JPEG } })).data.busy, true);
    assert.equal(calls, 60);
  });

  t('owner: dashboard data, settings, adding a station, new links stop old ones, pausing', async () => {
    const env = makeEnv({ store });
    const d = await call(env, 'GET', '/api/owner/data', { key: OWN });
    assert.equal(d.status, 200);
    assert.equal(d.data.stations.length, 3);
    assert.ok(d.data.docs.filter((x) => x.kind === 'delivery').length >= 20);
    assert.equal((await call(env, 'GET', '/api/owner/data', { key: ST })).status, 401); // a station link is not the owner's
    const s = await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { unit: 'gal', tolerance_pct: 0.3, prices: { diesel: 1.3 } } } });
    assert.equal(s.data.account.settings.unit, 'gal');
    assert.equal(s.data.account.settings.prices.diesel, 1.3);
    assert.equal(s.data.account.settings.prices.regular, 1.12);
    assert.equal((await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { low_pct: 500 } } })).status, 400);
    // New station and its manager link.
    const add = await call(env, 'POST', '/api/owner/stations', { key: OWN, body: { name: 'Bayview Station', address: '2 Bay Road' } });
    assert.equal(add.status, 201);
    const key1 = add.data.link.split('#key=')[1];
    assert.match(add.data.link, /^https:\/\/fuel\.test\/station#key=/);
    assert.equal((await call(env, 'GET', '/api/station/state', { key: key1 })).data.station.name, 'Bayview Station');
    // Prices come from the owner: the station sees them, in gallons now.
    assert.equal((await call(env, 'GET', '/api/station/state', { key: key1 })).data.account.settings.unit, 'gal');
    const ln = await call(env, 'POST', `/api/owner/stations/${add.data.station.id}/link`, { key: OWN });
    const key2 = ln.data.link.split('#key=')[1];
    assert.equal((await call(env, 'GET', '/api/station/state', { key: key1 })).status, 401);
    assert.equal((await call(env, 'GET', '/api/station/state', { key: key2 })).status, 200);
    await call(env, 'PATCH', `/api/owner/stations/${add.data.station.id}`, { key: OWN, body: { status: 'paused' } });
    assert.equal((await call(env, 'GET', '/api/station/state', { key: key2 })).status, 403);
    assert.equal((await call(env, 'PATCH', '/api/owner/stations/st_demo_other', { key: OWN, body: { name: 'x' } })).status, 404);
  });

  t('fuel company side: switched off by default for new accounts; works once Marlon switches it on', async () => {
    const env = makeEnv({ store });
    const fc = await call(env, 'POST', '/api/admin/accounts', { key: ADMIN, body: { kind: 'fuel_company', name: 'Blue Line Fuels' } });
    const fcKey = fc.data.link.split('#key=')[1];
    assert.match(fc.data.link, /\/fleet#key=/);
    const off = await call(env, 'GET', '/api/fleet/data', { key: fcKey });
    assert.equal(off.status, 403);
    assert.equal(off.data.off, true);
    assert.equal((await call(env, 'PATCH', `/api/admin/accounts/${fc.data.account.id}`, { key: ADMIN, body: { fleet_on: true } })).status, 200);
    assert.equal((await call(env, 'GET', '/api/fleet/data', { key: fcKey })).status, 200);
    const drv = await call(env, 'POST', '/api/fleet/drivers', { key: fcKey, body: { name: 'Pat', truck: 'B-2' } });
    const dKey = drv.data.link.split('#key=')[1];
    assert.equal((await call(env, 'GET', '/api/driver/state', { key: dKey })).data.driver.name, 'Pat');
    await call(env, 'PATCH', `/api/admin/accounts/${fc.data.account.id}`, { key: ADMIN, body: { fleet_on: false } });
    assert.equal((await call(env, 'GET', '/api/driver/state', { key: dKey })).status, 403);
    // Station owner accounts have no fuel company switch.
    const so = await call(env, 'POST', '/api/admin/accounts', { key: ADMIN, body: { kind: 'stations', name: 'Some Stations' } });
    assert.equal((await call(env, 'PATCH', `/api/admin/accounts/${so.data.account.id}`, { key: ADMIN, body: { fleet_on: true } })).status, 400);
  });

  t('fuel company and driver: order to driver, loaded and leaving, the station sees the truck and where it is, the drop closes the trip', async () => {
    const env = makeEnv({ store });
    await call(env, 'GET', '/api/station/state', { key: ST });
    await call(env, 'POST', '/api/station/sync', { key: ST, body: { docs: [{ id: 'o_fl', kind: 'order', data: { number: 'FO-9', lines: [{ fuel: 'diesel', litres: 10000 }], status: 'sent', sent_via: 'app' }, at: NOW, updated_at: NOW }] } });
    const f = await call(env, 'GET', '/api/fleet/data', { key: FLEET });
    assert.ok(f.data.orders.some((o) => o.id === 'o_fl'));
    const a = await call(env, 'POST', '/api/fleet/orders/o_fl/assign', { key: FLEET, body: { driver_id: 'drv_demo' } });
    assert.equal(a.status, 201);
    const tripId = a.data.trip.id;
    const ds = await call(env, 'GET', '/api/driver/state', { key: DRV });
    assert.ok(ds.data.trips.some((x) => x.id === tripId));
    await call(env, 'PATCH', `/api/driver/trips/${tripId}`, { key: DRV, body: { ticket: { number: 'L-1', compartments: [{ no: 1, fuel: 'diesel', litres: 10000 }] } } });
    await call(env, 'PATCH', `/api/driver/trips/${tripId}`, { key: DRV, body: { status: 'on_way' } });
    assert.equal((await call(env, 'POST', `/api/driver/trips/${tripId}/location`, { key: DRV, body: { lat: 40.7, lng: -74.1 } })).data.ok, true);
    assert.equal((await call(env, 'POST', `/api/driver/trips/${tripId}/location`, { key: DRV, body: { lat: 400, lng: 0 } })).status, 400);
    const st = await call(env, 'GET', '/api/station/state', { key: ST });
    const trip = st.data.trips.find((x) => x.id === tripId);
    assert.equal(trip.status, 'on_way');
    assert.equal(trip.lat, 40.7);
    assert.equal(trip.ticket.compartments[0].litres, 10000);
    assert.equal(st.data.docs.find((d) => d.id === 'o_fl').data.status, 'on_way');
    // The station records the delivery linked to the trip: the trip and the order close.
    const del = { status: 'done', started_at: NOW, finished_at: NOW + 1, trip_id: tripId, order_id: 'o_fl', ticket: { compartments: [{ no: 1, fuel: 'diesel', litres: 10000 }] }, drops: [{ compartment_no: 1, tank_id: 'st_demo1_t3' }], dips: { st_demo1_t3: { before: { litres: 4000 }, after: { litres: 14000 } } } };
    const sy = await call(env, 'POST', '/api/station/sync', { key: ST, body: { docs: [{ id: 'd_fl', kind: 'delivery', data: del, at: NOW, updated_at: NOW + 1 }] } });
    assert.equal(sy.data.results.d_fl.result.status, 'ok');
    assert.equal(sy.data.results.d_fl.report_token, null); // a matching delivery needs no shortage report
    const st2 = await call(env, 'GET', '/api/station/state', { key: ST });
    assert.equal(st2.data.trips.some((x) => x.id === tripId), false);
    assert.equal(st2.data.docs.find((d) => d.id === 'o_fl').data.status, 'delivered');
    // A trip to a station not on the app: the driver records the drop alone.
    const solo = await call(env, 'POST', '/api/driver/trips', { key: DRV, body: { station_name: 'Corner Gas' } });
    const done = await call(env, 'PATCH', `/api/driver/trips/${solo.data.trip.id}`, { key: DRV, body: { status: 'done', drop: { person: 'Lee', litres: [5000], photos: ['p_x'] } } });
    assert.equal(done.data.trip.status, 'done');
    assert.equal(done.data.trip.data.drop.person, 'Lee');
    // A driver can't reach a station that isn't the company's.
    assert.equal((await call(env, 'POST', '/api/driver/trips', { key: DRV, body: { station_id: 'st_demo3' } })).status, 400);
  });

  t('tank gauge: a Veeder-Root report becomes readings for the linked tanks', async () => {
    const env = makeEnv({ store });
    await call(env, 'GET', '/api/station/state', { key: ST });
    const k = await call(env, 'POST', '/api/station/atg-key', { key: ST });
    assert.ok(k.data.key.length >= 24);
    const hex = (f) => { const dv = new DataView(new ArrayBuffer(4)); dv.setFloat32(0, f); return dv.getUint32(0).toString(16).padStart(8, '0'); };
    const tank = (n, v) => String(n).padStart(2, '0') + '10000' + '07' + [v, v, 100, 40, 0, 75, 0].map(hex).join('');
    const raw = '\u0001i20100' + '2612191030' + tank(1, 9000) + tank(3, 6000) + tank(7, 10) + '&&ABCD\u0003';
    const r = await call(env, 'POST', '/api/atg/readings?make=veeder-root&unit=L', { key: k.data.key, body: raw, raw: true, headers: { 'content-type': 'text/plain', origin: 'https://elsewhere.example' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.saved.map((x) => x.tank), ['Tank 1', 'Tank 3']);
    assert.deepEqual(r.data.unmatched, [7]);
    assert.equal((await call(env, 'POST', '/api/atg/readings?make=veeder-root', { key: 'wrong-key-wrong-key-wrong', body: raw, raw: true })).status, 401);
    assert.equal((await call(env, 'POST', '/api/atg/readings?make=nope', { key: k.data.key, body: raw, raw: true })).status, 400);
    const st = await call(env, 'GET', `/api/station/state?since=${NOW - 1}`, { key: ST });
    assert.equal(st.data.docs.filter((d) => d.kind === 'reading' && d.data.source === 'atg').length, 2);
    assert.equal(st.data.station.has_atg, true);
  });

  t('website demo requests: saved for Marlon, robots ignored, one person can not flood it', async () => {
    const env = makeEnv({ store });
    assert.equal((await call(env, 'POST', '/api/leads', { body: { name: 'A' } })).status, 400);
    assert.equal((await call(env, 'POST', '/api/leads', { body: { name: 'Ana Ruiz' } })).status, 400); // needs a way to reach them
    assert.equal((await call(env, 'POST', '/api/leads', { body: { name: 'Robot', email: 'r@x.co', website: 'spam' } })).status, 200);
    for (let i = 0; i < 5; i++) assert.equal((await call(env, 'POST', '/api/leads', { body: { name: 'Ana Ruiz', email: 'ana@example.com', business: 'Ruiz Fuels', stations: '4', gauge: 'Veeder-Root' } })).status, 201);
    assert.equal((await call(env, 'POST', '/api/leads', { body: { name: 'Ana Ruiz', email: 'ana@example.com' } })).status, 429);
    const l = await call(env, 'GET', '/api/admin/leads', { key: ADMIN });
    assert.equal(l.data.leads.length, 5);
    assert.equal(l.data.leads[0].business, 'Ruiz Fuels');
    assert.equal(l.data.leads[0].ip_hash, undefined);
    assert.equal((await call(env, 'GET', '/api/admin/leads', { key: 'short' })).status, 401);
    assert.equal((await call(env, 'POST', '/api/leads', { body: { name: 'X Y', email: 'x@y.co' }, headers: { origin: 'https://evil.example' } })).status, 403);
  });

  t('Marlon: customers list, owner links, pausing, linking a station to its fuel company', async () => {
    const env = makeEnv({ store });
    await call(env, 'GET', '/api/owner/data', { key: OWN });
    const a = await call(env, 'GET', '/api/admin/accounts', { key: ADMIN });
    assert.equal(a.data.accounts.length, 2);
    assert.equal(a.data.accounts.find((x) => x.id === 'acc_demo').station_count, 3);
    assert.equal(a.data.accounts[0].key_hash, undefined);
    const c = await call(env, 'POST', '/api/admin/accounts', { key: ADMIN, body: { name: 'Hill Stations', timezone: 'Not/AZone' } });
    const k = c.data.link.split('#key=')[1];
    assert.equal((await call(env, 'GET', '/api/owner/data', { key: k })).data.account.settings.timezone, 'America/New_York');
    await call(env, 'PATCH', `/api/admin/accounts/${c.data.account.id}`, { key: ADMIN, body: { status: 'paused' } });
    assert.equal((await call(env, 'GET', '/api/owner/data', { key: k })).status, 403);
    assert.equal((await call(env, 'POST', '/api/admin/link-supplier', { key: ADMIN, body: { station_id: 'st_demo3', fuel_company_id: 'acc_demo_fleet' } })).status, 200);
    assert.ok((await call(env, 'GET', '/api/fleet/data', { key: FLEET })).data.stations.some((s) => s.id === 'st_demo3'));
    assert.equal((await call(env, 'POST', '/api/admin/link-supplier', { key: ADMIN, body: { station_id: 'st_demo3', fuel_company_id: 'acc_demo' } })).status, 400);
    assert.equal((await call(env, 'GET', '/api/admin/accounts', { key: 'admin-key-for-tests-WRONG56789' })).status, 401);
    assert.equal((await call(env, 'GET', '/api/admin/accounts', { key: ADMIN })).status, 200);
    const none = makeEnv({ store, ADMIN_KEY: '' });
    assert.equal((await call(none, 'GET', '/api/admin/accounts', { key: '' })).status, 401);
  });

  t('shortage email: sent once to each alert address with the facts and the report link; held with no email service; off when switched off', async () => {
    const short = (id) => ({ docs: [{ id, kind: 'delivery', at: NOW, updated_at: NOW, data: {
      status: 'done', started_at: NOW - 3600000, finished_at: NOW, supplier_name: 'Coastal Petroleum', driver_name: 'Andre', ticket: { number: 'T-77', compartments: [{ no: 1, fuel: 'diesel', litres: 10000 }] },
      drops: [{ compartment_no: 1, tank_id: 'st_demo1_t3' }], dips: { st_demo1_t3: { before: { litres: 4000 }, after: { litres: 13650 } } }, by: 'Kim' } }] });
    // 1. With the email service set up: one email per address, the right facts, and only once.
    const sent = [];
    let env = makeEnv({ store, RESEND_API_KEY: 're_test', EMAIL_FROM: 'Fuel alerts <alerts@fuel.test>', __fetch: async (url, init) => { sent.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) }); return new Response('{"id":"x"}', { status: 200 }); } });
    await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { alert_emails: 'boss@example.com, partner@example.com' } } });
    const r = await call(env, 'POST', '/api/station/sync', { key: ST, body: short('d_mail1') });
    assert.equal(r.data.results.d_mail1.result.short_litres, 350);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent.map((m) => m.body.to[0]).sort(), ['boss@example.com', 'partner@example.com']);
    assert.equal(sent[0].url, 'https://api.resend.com/emails');
    assert.equal(sent[0].auth, 'Bearer re_test');
    assert.equal(sent[0].body.from, 'Fuel alerts <alerts@fuel.test>');
    assert.equal(sent[0].body.subject, 'Short delivery at Northgate Service Station: 350 L of Diesel ($413.00)');
    assert.match(sent[0].body.text, /Short: 350 L, worth \$413\.00\./);
    assert.match(sent[0].body.text, /Ticket no\.: T-77/);
    assert.ok(sent[0].body.text.includes(`https://fuel.test/report/${r.data.results.d_mail1.report_token}`));
    assert.ok(sent[0].body.html.includes('Open the proof report'));
    assert.doesNotMatch(sent[0].body.text + sent[0].body.html, /jamaica/i);
    const alert = (await call(env, 'GET', '/api/owner/data', { key: OWN })).data.docs.find((d) => d.id === 'd_mail1_alert');
    assert.equal(alert.data.email.status, 'sent');
    assert.equal(alert.data.email.sent, 2);
    await call(env, 'POST', '/api/station/sync', { key: ST, body: { docs: [{ ...short('d_mail1').docs[0], updated_at: NOW + 5 }] } });
    assert.equal(sent.length, 2, 'a delivery sent again never emails again');
    assert.equal((await call(env, 'POST', '/api/owner/test-email', { key: OWN })).data.status, 'sent');
    assert.equal(sent.length, 4);
    // 2. No email service yet: nothing breaks, the alert is held, the dashboard knows.
    env = makeEnv({ store });
    await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { alert_emails: ['boss@example.com'] } } });
    const r2 = await call(env, 'POST', '/api/station/sync', { key: ST, body: short('d_mail2') });
    assert.equal(r2.status, 200);
    const o2 = await call(env, 'GET', '/api/owner/data', { key: OWN });
    assert.equal(o2.data.email_ready, false);
    assert.equal(o2.data.docs.find((d) => d.id === 'd_mail2_alert').data.email.status, 'held');
    assert.equal((await call(env, 'POST', '/api/owner/test-email', { key: OWN })).data.status, 'held');
    // 3. Switched off, or no address: no email, the dashboard alert still there.
    const sent3 = [];
    env = makeEnv({ store, RESEND_API_KEY: 're_test', EMAIL_FROM: 'a@b.co', __fetch: async (u, i) => { sent3.push(i); return new Response('{}', { status: 200 }); } });
    await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { alert_emails: ['boss@example.com'], email_alerts: false } } });
    await call(env, 'POST', '/api/station/sync', { key: ST, body: short('d_mail3') });
    await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { alert_emails: [], email_alerts: true } } });
    await call(env, 'POST', '/api/station/sync', { key: ST, body: short('d_mail4') });
    assert.equal(sent3.length, 0);
    const o3 = (await call(env, 'GET', '/api/owner/data', { key: OWN })).data.docs;
    assert.equal(o3.find((d) => d.id === 'd_mail3_alert').data.email.status, 'off');
    assert.equal(o3.find((d) => d.id === 'd_mail4_alert').data.email.status, 'no_address');
    // 4. The email service failing never loses the delivery.
    env = makeEnv({ store, RESEND_API_KEY: 're_test', EMAIL_FROM: 'a@b.co', __fetch: async () => { throw new Error('down'); } });
    await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { alert_emails: ['boss@example.com'] } } });
    const r5 = await call(env, 'POST', '/api/station/sync', { key: ST, body: short('d_mail5') });
    assert.deepEqual(r5.data.saved, ['d_mail5']);
    assert.equal((await call(env, 'GET', '/api/owner/data', { key: OWN })).data.docs.find((d) => d.id === 'd_mail5_alert').data.email.status, 'failed');
    // Bad addresses are refused; more than 5 are refused.
    assert.equal((await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { alert_emails: 'not-an-email' } } })).status, 400);
    assert.equal((await call(env, 'PATCH', '/api/owner/account', { key: OWN, body: { settings: { alert_emails: ['a@b.co', 'c@d.co', 'e@f.co', 'g@h.co', 'i@j.co', 'k@l.co'] } } })).status, 400);
  });

  t('demo can be switched off on the live site', async () => {
    const env = makeEnv({ store, DEMO: 'off' });
    assert.equal((await call(env, 'GET', '/api/station/state', { key: ST })).status, 401);
    assert.equal((await call(env, 'GET', '/api/owner/data', { key: OWN })).status, 401);
  });
}

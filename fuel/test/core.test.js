// The maths and checks the whole app depends on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../public/shared/core.js';
import { parseVeederRoot, parseJson } from '../src/lib/atg.js';
import { tidyTicket, tidyDip } from '../src/lib/vision.js';
import { buildSample } from '../public/shared/sample.js';
import { NOW, DAY } from './helpers.js';

const S = C.settingsWith({ timezone: 'America/New_York' });
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

test('round tank: empty, half, full and a known depth', () => {
  near(C.cylinderLitres(260, 565, 0), 0, 0.01);
  near(C.cylinderLitres(260, 565, 260), Math.PI * 130 * 130 * 565 / 1000, 0.5, 'full');
  near(C.cylinderLitres(260, 565, 130), Math.PI * 130 * 130 * 565 / 2000, 0.5, 'half');
  // A 1 cm slice at the middle of this tank is about 147 L (width 260 cm x length 565 cm).
  near(C.cylinderLitres(260, 565, 131) - C.cylinderLitres(260, 565, 130), 146.9, 0.5, 'one centimetre in the middle');
  assert.equal(C.cylinderLitres(0, 565, 10), null);
});

test('dip chart: reads between the marks and stops at the ends', () => {
  const chart = [[0, 0], [10, 400], [20, 1100], [200, 30000]];
  assert.equal(C.chartLitres(chart, 15), 750);
  assert.equal(C.chartLitres(chart, 250), 30000);
  assert.equal(C.dipToLitres({ chart }, 10), 400);
  assert.deepEqual(C.parseChart('10, 400\n20, 1,100\n0,0', 'cm', 'L'), [[0, 0], [10, 400], [20, 1100]]);
  assert.deepEqual(C.parseChart('4, 100', 'in', 'gal'), [[10.16, 378.5]]);
});

test('fuel names from tickets match the station fuel types, never guessing', () => {
  assert.equal(C.matchFuel('ULSD', S), 'diesel');
  assert.equal(C.matchFuel('Automotive Diesel Oil', S), 'diesel');
  assert.equal(C.matchFuel('E10 87', S), 'regular');
  assert.equal(C.matchFuel('Premium 90', S), 'premium');
  assert.equal(C.matchFuel('jet A1', S), null);
  assert.deepEqual(C.checkDrop('diesel', { fuel: 'diesel' }), { ok: true, reason: 'match' });
  assert.deepEqual(C.checkDrop('premium', { fuel: 'regular' }), { ok: false, reason: 'mismatch' });
  assert.deepEqual(C.checkDrop(null, { fuel: 'regular' }), { ok: false, reason: 'unknown_fuel' });
  assert.deepEqual(C.checkDrop('regular', null), { ok: false, reason: 'no_tank' });
});

const tanks = [{ id: 't1', name: 'Tank 1', fuel: 'regular', capacity: 30000 }, { id: 't2', name: 'Tank 2', fuel: 'diesel', capacity: 25000 }];
const base = () => ({
  ticket: { compartments: [{ no: 1, fuel: 'regular', litres: 5000 }, { no: 2, fuel: 'regular', litres: 5000 }, { no: 3, fuel: 'diesel', litres: 6000 }] },
  drops: [{ compartment_no: 1, tank_id: 't1' }, { compartment_no: 2, tank_id: 't1' }, { compartment_no: 3, tank_id: 't2' }],
  dips: { t1: { before: { litres: 8000 }, after: { litres: 17990 }, sold_during: 0 }, t2: { before: { litres: 4000 }, after: { litres: 10000 } } },
});

test('a delivery that matches is green, within the allowance', () => {
  const r = C.deliveryResult(base(), tanks, S);
  assert.equal(r.status, 'ok');
  assert.equal(r.ticket_total, 16000);
  assert.equal(r.tanks[0].expected, 10000);
  assert.equal(r.tanks[0].diff, -10);
  assert.equal(r.short_litres, 0);
});

test('a short delivery shows litres and dollars per tank and in total', () => {
  const d = base();
  d.dips.t1.after.litres = 17700; // 300 L short of 10,000
  d.dips.t2.after.litres = 9800; // 200 L short of 6,000
  const r = C.deliveryResult(d, tanks, S);
  assert.equal(r.status, 'short');
  assert.equal(r.tanks[0].short_litres, 300);
  assert.equal(r.tanks[0].short_money, 336); // 300 x 1.12
  assert.equal(r.tanks[1].short_litres, 200);
  assert.equal(r.tanks[1].short_money, 236); // 200 x 1.18
  assert.equal(r.short_litres, 500);
  assert.equal(r.short_money, 572);
});

test('litres sold during the drop are added back; allowance is the larger of % and minimum', () => {
  const d = base();
  d.dips.t1.after.litres = 17700; d.dips.t1.sold_during = 290;
  assert.equal(C.deliveryResult(d, tanks, S).tanks[0].status, 'ok');
  assert.equal(C.deliveryResult(d, tanks, S).tanks[0].tolerance, 50); // 0.5% of 10,000
  const small = { ticket: { compartments: [{ no: 1, fuel: 'diesel', litres: 1000 }] }, drops: [{ compartment_no: 1, tank_id: 't2' }], dips: { t2: { before: { litres: 100 }, after: { litres: 1065 } } } };
  const r = C.deliveryResult(small, tanks, S);
  assert.equal(r.tanks[0].tolerance, 40); // the minimum wins on a small drop
  assert.equal(r.tanks[0].status, 'ok');
  small.dips.t2.after.litres = 1055;
  assert.equal(C.deliveryResult(small, tanks, S).status, 'short');
});

test('more than the ticket, missing readings, and the order check', () => {
  const d = base();
  d.dips.t2.after.litres = 10300;
  assert.equal(C.deliveryResult(d, tanks, S).status, 'over');
  delete d.dips.t2.after;
  assert.equal(C.deliveryResult(d, tanks, S).status, 'incomplete');
  const r = C.deliveryResult(base(), tanks, S, { lines: [{ fuel: 'regular', litres: 10000 }, { fuel: 'diesel', litres: 7000 }] });
  assert.equal(r.ordered, 17000);
  assert.deepEqual(r.order_gaps, [{ fuel: 'diesel', ordered: 7000, on_ticket: 6000 }]);
});

test('run-out forecast: daily use, days left and the plain message', () => {
  const t = { id: 't2', fuel: 'diesel', capacity: 25000 };
  const morning = (ago) => NOW - ago * DAY - 3.5 * 3600000; // 6:30 AM New York
  const readings = [0, 1, 2, 3].map((ago) => ({ tank_id: 't2', litres: 3000 + ago * 2000, at: morning(ago) }));
  const fc = C.forecastTank(t, readings, [], NOW, S);
  near(fc.per_day, 2000, 1, 'per day');
  assert.equal(fc.status, 'out_soon');
  assert.match(fc.message, /^Diesel runs out (today|tomorrow|Sunday)\. Order (today|now)\.$/);
  // A delivery between two readings is counted as fuel added, not as negative use.
  const withDelivery = [...readings, { tank_id: 't2', litres: 13000, at: morning(-1) }];
  const del = [{ status: 'done', finished_at: NOW + 2 * 3600000, result: { tanks: [{ tank_id: 't2', measured: 12000 }] } }];
  const fc2 = C.forecastTank(t, withDelivery, del, NOW + DAY, S);
  near(fc2.per_day, 2000, 1, 'use stays the same after a delivery');
  assert.equal(fc2.status, 'ok');
  // Many readings a day from a gauge: only the first of each day is used for daily use.
  const gauge = [];
  for (let ago = 3; ago >= 0; ago--) for (let hr = 0; hr < 24; hr += 2) gauge.push({ tank_id: 't2', litres: 20000 - (3 - ago) * 1200 - hr * 50, at: morning(ago) + hr * 3600000 });
  near(C.forecastTank(t, gauge.filter((g) => g.at <= NOW), [], NOW, S).per_day, 1200, 1, 'gauge readings');
  assert.equal(C.forecastTank(t, [], [], NOW, S).status, 'unknown');
});

test('suggested order fills to about 90% in steps of 500', () => {
  const t = { capacity: 25000 };
  // At delivery in 2 days: 5,000 - 2 x 2,000 = 1,000 left; 90% of 25,000 = 22,500; 22,500 - 1,000 = 21,500.
  assert.equal(C.suggestOrder(t, { litres_now: 5000, per_day: 2000 }, S), 21500);
  assert.equal(C.suggestOrder(t, { litres_now: 24000, per_day: 100 }, S), 0);
  assert.equal(C.suggestOrder(t, { litres_now: 5300, per_day: 0 }, S), 17000); // 22,500 - 5,300 = 17,200, down to 17,000
});

test('order and shortage messages read cleanly', () => {
  const msg = C.orderMessage({ number: 'FO-1', lines: [{ fuel: 'diesel', litres: 9000 }, { fuel: 'regular', litres: 0 }], date: '2026-12-22', time_of_day: 'morning', by: 'Kim' }, { name: 'Northgate', address: '1 Road' }, S);
  assert.match(msg, /Fuel order from Northgate \(1 Road\)/);
  assert.match(msg, /Diesel: 9,000 L/);
  assert.doesNotMatch(msg, /Regular/);
  assert.match(msg, /Delivery: Tuesday, December 22, morning/);
  assert.equal(C.whatsappLink('+1 (555) 555-0123', 'hi there'), 'https://wa.me/15555550123?text=hi%20there');
  assert.match(C.emailLink('a@b.co', 'S', 'B'), /^mailto:a@b.co\?subject=S&body=B$/);
});

test('gallons and money formatting', () => {
  assert.equal(C.fmtVol(3785.411784, 'gal'), '1,000 gal');
  assert.equal(C.fmtMoney(1234.5), '$1,234.50');
  near(C.pricePerLitre(C.pricePerUnit(1.12, 'gal'), 'gal'), 1.12, 1e-9);
});

test('owner totals: this week and this month', () => {
  const dels = [
    { status: 'done', station_id: 'a', finished_at: NOW - DAY, result: { status: 'short', short_litres: 300, short_money: 336, measured_total: 9700 } },
    { status: 'done', station_id: 'a', finished_at: NOW - 10 * DAY, result: { status: 'short', short_litres: 100, short_money: 118, measured_total: 4900 } },
    { status: 'done', station_id: 'b', finished_at: NOW - 2 * DAY, result: { status: 'ok', short_litres: 0, short_money: 0, measured_total: 5000 } },
    { status: 'in_progress', station_id: 'b', started_at: NOW },
  ];
  const t = C.ownerTotals(dels, NOW, S);
  assert.deepEqual([t.week.deliveries, t.week.short_litres, t.week.short_money], [2, 300, 336]);
  assert.deepEqual([t.month.deliveries, t.month.short_count, t.month.short_money], [3, 2, 454]);
  assert.equal(t.by_station.a.short_money, 454);
});

const hex = (f) => { const dv = new DataView(new ArrayBuffer(4)); dv.setFloat32(0, f); return dv.getUint32(0).toString(16).toUpperCase().padStart(8, '0'); };
test('Veeder-Root in-tank inventory report is read into litres per tank', () => {
  const tank = (n, p, vals) => String(n).padStart(2, '0') + p + '0000' + vals.length.toString(16).padStart(2, '0').toUpperCase() + vals.map(hex).join('');
  const raw = '\u0001i201002612191030' + tank(1, '1', [2500, 2480, 5400, 48.2, 0.1, 78.5, 0]) + tank(2, '3', [1200.5, 1190, 4800, 30.1, 0, 77]) + '&&FB01\u0003';
  const r = parseVeederRoot(raw, { volume_unit: 'gal' });
  assert.equal(r.stamp, '2612191030');
  assert.equal(r.tanks.length, 2);
  assert.equal(r.tanks[0].tank_no, 1);
  near(r.tanks[0].litres, 2500 * C.L_PER_GAL, 0.1);
  near(r.tanks[1].litres, 1200.5 * C.L_PER_GAL, 0.1);
  near(r.tanks[0].temperature, 78.5, 0.01);
  assert.throws(() => parseVeederRoot('hello'), /not a Veeder-Root/);
  assert.deepEqual(parseJson({ tanks: [{ tank_no: 1, litres: 900 }, { tank_no: 'x', litres: 1 }] }).tanks, [{ tank_no: 1, litres: 900 }]);
});

test('photo readings are tidied: fuel matched, gallons turned into litres, unsure sticks left empty', () => {
  const t = tidyTicket({ ticket_number: 'A-77', volume_unit: 'gal', compartments: [{ no: 1, product: 'ULSD', volume: 2000 }, { no: 2, product: 'mystery', volume: 'x' }], seals: ['S1'] }, S);
  assert.equal(t.number, 'A-77');
  assert.equal(t.compartments[0].fuel, 'diesel');
  near(t.compartments[0].litres, 7570.8, 0.1);
  assert.equal(t.compartments[1].fuel, null);
  assert.equal(t.compartments[1].litres, null);
  assert.deepEqual(tidyDip({ depth: 40, unit: 'in', confident: true }), { depth_cm: 101.6, confident: true });
  assert.deepEqual(tidyDip({ depth: 40, unit: 'cm', confident: false }), { depth_cm: null, confident: false });
});

test('sample data: three stations, four short deliveries in the month, Northgate diesel says order today', () => {
  const s = buildSample(NOW);
  const dels = s.docs.filter((d) => d.kind === 'delivery').map((d) => ({ ...d.data, station_id: d.station_id }));
  assert.equal(s.stations.length, 3);
  assert.equal(dels.filter((d) => d.result.status === 'short').length, 4);
  const t = s.docs.find((d) => d.id === 'st_demo1_t3');
  const fc = C.forecastTank({ id: t.id, ...t.data }, s.docs.filter((d) => d.kind === 'reading').map((d) => ({ ...d.data, at: d.at })), dels.filter((d) => d.station_id === 'st_demo1'), NOW, s.settings);
  assert.equal(fc.status, 'out_soon');
  assert.match(fc.message, /^Diesel runs out .*\. Order (today|now)\.$/);
});

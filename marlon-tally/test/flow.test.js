// The whole stock take, from sign-up to the accountant's link, through the real Worker on a test database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signup, markPaid, addCounter, lineId } from './helpers.js';

async function store(env) {
  const { client: boss, me } = await signup(env);
  await markPaid(env, me.store.id);
  const imp = await call(env, 'POST', '/api/products/import', { client: boss, body: { rows: [
    { name: 'Betty Tin Milk', barcode: '0123456789012', unit_cost: 150, sell_price: 250, on_hand: 20, reorder_level: 20, reorder_to: 30 },
    { name: 'Ginger Beer', barcode: '0222222222222', unit_cost: 100, sell_price: 180, on_hand: 15 },
    { name: 'Rice 1kg', unit_cost: 300, on_hand: 8 },
  ] } });
  assert.equal(imp.status, 200, JSON.stringify(imp.data));
  assert.equal(imp.data.added, 3);
  const { products } = (await call(env, 'GET', '/api/products', { client: boss })).data;
  const by = Object.fromEntries(products.map((p) => [p.name, p]));
  return { boss, me, by };
}

test('no free trial: an unpaid store can set up products but cannot count', async () => {
  const env = makeEnv();
  const { client: boss, me } = await signup(env);
  assert.equal(me.access.state, 'unpaid');
  assert.equal(me.billing.monthly, 9900);
  assert.equal((await call(env, 'POST', '/api/products', { client: boss, body: { name: 'Soap' } })).status, 201);
  const r = await call(env, 'POST', '/api/counts', { client: boss, body: {} });
  assert.equal(r.status, 402);
});

test('only the boss starts a stock take', async () => {
  const env = makeEnv();
  const { client: boss, me } = await signup(env);
  await markPaid(env, me.store.id);
  const a = await addCounter(env, boss, 'Andre');
  assert.equal((await call(env, 'POST', '/api/counts', { client: a.client, body: {} })).status, 403);
});

test('5 counting links come with the package, the 6th needs an extra link', async () => {
  const env = makeEnv();
  const { client: boss, me } = await signup(env);
  const owner = await markPaid(env, me.store.id);
  for (let i = 0; i < 5; i++) await addCounter(env, boss, `Worker ${i}`);
  const sixth = await call(env, 'POST', '/api/team', { client: boss, body: { name: 'Six' } });
  assert.equal(sixth.status, 402);
  await call(env, 'PATCH', `/api/owner/stores/${me.store.id}`, { client: owner, body: { extra_links: 1 } });
  assert.equal((await call(env, 'POST', '/api/team', { client: boss, body: { name: 'Six' } })).status, 201);
});

test('the full stock take: count, recount, reasons, approve, report, accountant link', async () => {
  const env = makeEnv();
  const { boss, by } = await store(env);
  const a = await addCounter(env, boss, 'Andre');
  const b = await addCounter(env, boss, 'Bree');

  // Staff never see cost prices or stock numbers.
  const staffList = (await call(env, 'GET', '/api/products', { client: a.client })).data.products[0];
  assert.equal(staffList.unit_cost, undefined);
  assert.equal(staffList.on_hand, undefined);

  const start = await call(env, 'POST', '/api/counts', { client: boss, body: {} });
  assert.equal(start.status, 201);
  const id = start.data.id;
  const again0 = await call(env, 'POST', '/api/counts', { client: a.client, body: {} });
  assert.equal(again0.data.id, id, 'a worker only ever joins the open count');

  const photo = 'data:image/jpeg;base64,' + Buffer.from('fakejpeg').toString('base64');
  const milk1 = { id: lineId(), product_id: by['Betty Tin Milk'].id, qty: 12, across: 6, deep: 2, method: 'sweep', photo, boxes: [{ x: 0.1, y: 0.1, w: 0.1, h: 0.2 }] };
  // Sent twice (bad signal): kept once.
  for (let i = 0; i < 2; i++) assert.equal((await call(env, 'POST', `/api/counts/${id}/lines`, { client: a.client, body: { lines: [milk1] } })).status, 200);
  await call(env, 'POST', `/api/counts/${id}/lines`, { client: b.client, body: { lines: [
    { id: lineId(), product_id: by['Betty Tin Milk'].id, qty: 6, method: 'front' },
    { id: lineId(), product_id: by['Ginger Beer'].id, qty: 12, method: 'tap' },
  ] } });
  await call(env, 'POST', `/api/counts/${id}/done`, { client: a.client });

  // Staff cannot open the report or the photo.
  assert.equal((await call(env, 'GET', `/api/counts/${id}/report`, { client: a.client })).status, 403);
  assert.equal((await call(env, 'GET', `/api/counts/${id}/photos/${milk1.id}`, { client: a.client })).status, 403);

  assert.equal((await call(env, 'POST', `/api/counts/${id}/finish`, { client: boss })).status, 200);
  assert.equal((await call(env, 'POST', `/api/counts/${id}/lines`, { client: a.client, body: { lines: [{ id: lineId(), product_id: by['Rice 1kg'].id, qty: 1 }] } })).status, 409, 'closed counts take no more lines');

  let rep = (await call(env, 'GET', `/api/counts/${id}/report`, { client: boss })).data;
  const row = (n) => rep.rows.find((r) => r.name === n);
  assert.equal(row('Betty Tin Milk').counted, 18, 'both people\'s lines add up');
  assert.equal(row('Betty Tin Milk').diff, -2);
  assert.equal(row('Ginger Beer').diff, -3);
  assert.equal(row('Rice 1kg').not_counted, true);
  assert.equal(rep.totals.missing_value, 2 * 150 + 3 * 100 + 8 * 300);
  assert.equal(rep.totals.value, 18 * 150 + 12 * 100);
  assert.ok(rep.recount.some((r) => r.name === 'Ginger Beer'));
  assert.deepEqual(rep.people.map((p) => p.name).sort(), ['Andre', 'Bree']);
  assert.ok(rep.people.find((p) => p.name === 'Andre').done_at);

  // The shelf photo, with boxes, for the boss.
  const ph = await call(env, 'GET', `/api/counts/${id}/photos/${milk1.id}`, { client: boss });
  assert.equal(ph.status, 200);
  assert.equal(ph.data.data, photo);
  assert.equal(ph.data.boxes.length, 1);

  env.__now += 60000;
  // Ask for a recount of ginger beer: the count opens again, and only the new lines count for it.
  await call(env, 'POST', `/api/counts/${id}/decide`, { client: boss, body: { product_id: by['Ginger Beer'].id, recount: true } });
  env.__now += 60000;
  const cur = (await call(env, 'GET', '/api/counts/current', { client: b.client })).data;
  assert.equal(cur.recount.length, 1);
  await call(env, 'POST', `/api/counts/${id}/lines`, { client: b.client, body: { lines: [{ id: lineId(), product_id: by['Ginger Beer'].id, qty: 14, method: 'front' }] } });
  await call(env, 'POST', `/api/counts/${id}/finish`, { client: boss });
  // Reasons for what is missing; rice was on the floor in the back: the boss types the checked number.
  await call(env, 'POST', `/api/counts/${id}/decide`, { client: boss, body: { product_id: by['Ginger Beer'].id, reason: 'theft' } });
  await call(env, 'POST', `/api/counts/${id}/decide`, { client: boss, body: { product_id: by['Betty Tin Milk'].id, reason: 'damage' } });
  await call(env, 'POST', `/api/counts/${id}/decide`, { client: boss, body: { product_id: by['Rice 1kg'].id, final_qty: 8, note: 'Back room' } });
  rep = (await call(env, 'GET', `/api/counts/${id}/report`, { client: boss })).data;
  assert.equal(row('Ginger Beer').counted, 14);
  assert.equal(rep.totals.missing_value, 2 * 150 + 1 * 100);
  assert.equal(rep.byReason.theft.value, 100);
  assert.equal(rep.byReason.damage.value, 300);
  assert.equal(rep.recount.length, 0);
  assert.deepEqual(rep.reorder.map((r) => [r.name, r.order_qty]), [['Betty Tin Milk', 12]]);

  const ap = await call(env, 'POST', `/api/counts/${id}/approve`, { client: boss, body: {} });
  assert.equal(ap.status, 200, JSON.stringify(ap.data));
  // Stock numbers now match the count; the next count is checked against them.
  const after = (await call(env, 'GET', '/api/products', { client: boss })).data.products;
  assert.equal(after.find((p) => p.name === 'Ginger Beer').on_hand, 14);

  // Cost price changes later don't change an approved report.
  await call(env, 'PATCH', `/api/products/${by['Betty Tin Milk'].id}`, { client: boss, body: { unit_cost: 999 } });
  const again = (await call(env, 'GET', `/api/counts/${id}/report`, { client: boss })).data;
  assert.equal(again.totals.value, rep.totals.value);

  // Files and the accountant's link.
  const pdf = await call(env, 'GET', `/files/counts/${id}.pdf`, { client: boss, raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(pdf.data.slice(0, 5)).toString(), '%PDF-');
  const csv = await call(env, 'GET', `/files/counts/${id}.csv`, { client: boss });
  assert.match(csv.data, /Betty Tin Milk/);
  assert.equal((await call(env, 'GET', `/files/counts/${id}.pdf`, { client: a.client })).status, 403);
  const sh = await call(env, 'POST', `/api/counts/${id}/share`, { client: boss });
  const token = sh.data.link.split('/r/')[1];
  const pub = await call(env, 'GET', `/r/${token}/data`, {});
  assert.equal(pub.status, 200);
  assert.equal(pub.data.totals.value, rep.totals.value);
  assert.equal((await call(env, 'GET', `/r/${'0'.repeat(40)}/data`, {})).status, 404);
});

test('the Power Dashboard: Marlon links stores, it switches on at 5', async () => {
  const env = makeEnv();
  const owner = {};
  await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } });
  const ch = await call(env, 'POST', '/api/owner/chains', { client: owner, body: { name: 'SSS Chain', boss_name: 'Chris', email: 'chain@example.com', password: 'chain-pass-123' } });
  assert.equal(ch.status, 201);
  const stores = [];
  for (let i = 0; i < 5; i++) { const s = await signup(env); await markPaid(env, s.me.store.id); stores.push(s); }
  const chainBoss = {};
  assert.equal((await call(env, 'POST', '/api/auth/login', { client: chainBoss, body: { email: 'chain@example.com', password: 'chain-pass-123' } })).status, 200);
  for (let i = 0; i < 4; i++) await call(env, 'POST', `/api/owner/chains/${ch.data.id}/stores`, { client: owner, body: { store_id: stores[i].me.store.id } });
  let ov = (await call(env, 'GET', '/api/chain', { client: chainBoss })).data;
  assert.equal(ov.power.on, false);
  assert.equal((await call(env, 'GET', '/files/chain.pdf', { client: chainBoss })).status, 403);
  await call(env, 'POST', `/api/owner/chains/${ch.data.id}/stores`, { client: owner, body: { store_id: stores[4].me.store.id } });
  ov = (await call(env, 'GET', '/api/chain', { client: chainBoss })).data;
  assert.equal(ov.power.on, true);
  assert.equal(ov.stores.length, 5);
  assert.equal((await call(env, 'GET', '/files/chain.pdf', { client: chainBoss, raw: true })).status, 200);
  // A chain boss can't see a store outside their chain, and store bosses can't open the chain.
  const other = await signup(env);
  assert.equal((await call(env, 'GET', `/api/chain/stores/${other.me.store.id}/counts`, { client: chainBoss })).status, 404);
  assert.notEqual((await call(env, 'GET', '/api/chain', { client: stores[0].client })).status, 200);
});

test('prices are set on the owner dashboard and show on the website', async () => {
  const env = makeEnv();
  const owner = {};
  assert.equal((await call(env, 'GET', '/api/owner/overview', { client: owner })).status, 401);
  await call(env, 'POST', '/api/owner/login', { client: owner, body: { key: env.OWNER_KEY } });
  let home = await call(env, 'GET', '/');
  assert.match(home.data, /\$99 <small>a month/);
  assert.match(home.data, /Extra counting links are \$10 a month each/);
  await call(env, 'PUT', '/api/owner/prices', { client: owner, body: { store_monthly: 12900 } });
  home = await call(env, 'GET', '/');
  assert.match(home.data, /\$129 <small>a month/);
});

test('the website demo is watch only: its page and pictures, and no way in to the app', async () => {
  const env = makeEnv();
  const home = await call(env, 'GET', '/');
  assert.match(home.data, /href="\/demo"/);
  const demo = await call(env, 'GET', '/demo');
  assert.equal(demo.status, 200);
  assert.match(demo.data, /watch only/);
  assert.doesNotMatch(demo.data, /\/api\/|getUserMedia|<input|<form/);
  const js = (await import('node:fs')).readFileSync(new URL('../public/demo.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /fetch\(|getUserMedia|localStorage|\/api\//);
  for (const n of ['1-name', '4-over', '5-total', '10-reports']) assert.equal((await call(env, 'GET', `/demo/${n}.webp`)).status, 200);
});

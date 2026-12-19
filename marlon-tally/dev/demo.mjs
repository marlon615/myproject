// Fills the local app with a realistic demo: a main store with a camera count plus two workers' counts, losses with
// reasons, and four more stores with approved stock takes under one Power Dashboard. Dev only.
import { readFileSync, writeFileSync } from 'node:fs';
const BASE = 'http://localhost:8787';
const st = JSON.parse(readFileSync('/tmp/seed.json', 'utf8'));
async function api(method, path, body, cookie) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', origin: BASE, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); const data = await r.json().catch(() => null);
  if (r.status >= 400) console.log(method, path, r.status, JSON.stringify(data));
  return { status: r.status, data, cookie: sc ? sc.split(';')[0] : null };
}
const rid = () => Math.random().toString(36).slice(2, 14);
import { CATALOG } from './catalog.mjs';
const o = (await api('POST', '/api/owner/login', { key: 'owner-key-for-tests-0123456789' })).cookie;

async function fillStore(boss, storeName, shrink, approve, mainCount) {
  if (!mainCount) await api('POST', '/api/products/import', { rows: CATALOG.map(([name, c, s, n]) => ({ name, unit_cost: c, sell_price: s, on_hand: n })) }, boss);
  const prods = (await api('GET', '/api/products', null, boss)).data.products;
  let cid = mainCount;
  if (!cid) cid = (await api('POST', '/api/counts', {}, boss)).data.count?.id || (await api('GET', '/api/counts', null, boss)).data.counts[0].id;
  else await api('POST', `/api/counts/${cid}/reopen`, {}, boss);
  // two workers on their own phones
  const team = (await api('GET', '/api/team', null, boss)).data;
  const workers = [];
  if (mainCount) workers.push((await api('POST', '/api/auth/link', { token: st.link.split('/c/')[1] })).cookie);
  for (const name of mainCount ? ['Keisha'] : ['Andre', 'Keisha']) {
    const made = await api('POST', '/api/team', { name, can_setup: name === 'Andre' }, boss);
    const token = made.data?.link?.split('/c/')[1];
    if (token) workers.push((await api('POST', '/api/auth/link', { token })).cookie);
  }
  const lines = prods.filter((p) => !/Betty/.test(p.name)).map((p, i) => {
    const exp = p.on_hand || 0;
    let qty = exp - (shrink[p.name] ?? 0);
    return { id: rid() + rid(), product_id: p.id, qty: Math.max(qty, 0), method: i % 3 ? 'camera' : 'sweep', across: 6, deep: Math.max(1, Math.round(qty / 6)) };
  });
  const half = Math.ceil(lines.length / 2);
  await api('POST', `/api/counts/${cid}/lines`, { lines: lines.slice(0, half) }, workers[0] || boss);
  await api('POST', `/api/counts/${cid}/lines`, { lines: lines.slice(half) }, workers[1] || boss);
  await api('POST', `/api/counts/${cid}/finish`, {}, boss);
  const byName = Object.fromEntries(prods.map((p) => [p.name, p.id]));
  for (const [n, reason] of Object.entries(approve.reasons || {})) if (byName[n]) await api('POST', `/api/counts/${cid}/decide`, { product_id: byName[n], reason }, boss);
  if (approve.done) await api('POST', `/api/counts/${cid}/approve`, { anyway: true }, boss);
  return cid;
}

// main store: Betty from the camera, the rest from two workers; waits for the boss's check
const betty = (await api('GET', '/api/products', null, st.boss)).data.products.find((p) => /Betty/.test(p.name));
await api('PATCH', `/api/products/${betty.id}`, { unit_cost: 185, sell_price: 280 }, st.boss);
const counts = (await api('GET', '/api/counts', null, st.boss)).data.counts;
const main = await fillStore(st.boss, 'Corner Mart', { 'Ginger Beer 355ml': 6, 'Corned Beef 340g': 4, 'Cornflakes 500g': 2, 'Sardines in Tomato': -3 }, { reasons: { 'Ginger Beer 355ml': 'theft', 'Cornflakes 500g': 'damage' } }, counts[0].id);

const email = `dana${Date.now()}@example.com`;
const ch = await api('POST', '/api/owner/chains', { name: 'Corner Mart Group', boss_name: 'Dana', email, password: 'correct-horse-9' }, o);
await api('POST', `/api/owner/chains/${ch.data.id}/stores`, { store_id: st.storeId }, o);
const shrinks = [{ 'Cooking Oil 1L': 3, 'Bottled Water 500ml': 12 }, { 'Corned Beef 340g': 2 }, { 'Ginger Beer 355ml': 9, 'Orange Juice 1L': 2, 'Flour 2kg': 1 }, { 'Peanut Butter 450g': 1 }];
const names = ['Corner Mart Downtown', 'Corner Mart Mall', 'Corner Mart Plaza', 'Corner Mart East'];
for (let i = 0; i < 4; i++) {
  const s = await api('POST', '/api/auth/signup', { store: names[i], name: 'Boss', email: `b${Date.now()}${i}@example.com`, password: 'correct-horse-9' });
  const me = (await api('GET', '/api/me', null, s.cookie)).data;
  await api('PATCH', `/api/owner/stores/${me.store.id}`, { months: 1, status: 'active' }, o);
  await fillStore(s.cookie, names[i], shrinks[i], { done: true, reasons: Object.fromEntries(Object.keys(shrinks[i]).map((k) => [k, 'theft'])) });
  await api('POST', `/api/owner/chains/${ch.data.id}/stores`, { store_id: me.store.id }, o);
}
const chainCookie = (await api('POST', '/api/auth/login', { email, password: 'correct-horse-9' })).cookie;
writeFileSync('/tmp/demo.json', JSON.stringify({ main, owner: o, chain: chainCookie, boss: st.boss }));
console.log('demo ready', main);

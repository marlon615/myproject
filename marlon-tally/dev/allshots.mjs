// Seeds a chain and a finished stock take, then screenshots the boss, report, owner and Power screens at phone size.
import { readFileSync, writeFileSync } from 'node:fs';
const BASE = 'http://localhost:8787';
const st = JSON.parse(readFileSync('/tmp/seed.json', 'utf8'));
async function api(method, path, body, cookie) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', origin: BASE, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  const data = await r.json().catch(() => null);
  if (r.status >= 400) console.log(method, path, r.status, JSON.stringify(data));
  return { status: r.status, data, cookie: sc ? sc.split(';')[0] : null };
}
const counts = (await api('GET', '/api/counts', null, st.boss)).data.counts;
const cid = counts[0].id;
const o = (await api('POST', '/api/owner/login', { key: 'owner-key-for-tests-0123456789' })).cookie;
await api('POST', `/api/counts/${cid}/finish`, {}, st.boss);
const ch = await api('POST', '/api/owner/chains', { name: 'Corner Mart Group', boss_name: 'Dana', email: `dana${Date.now()}@example.com`, password: 'correct-horse-9' }, o);
const chainEmail = JSON.parse(readFileSync('/tmp/seed.json', 'utf8'));
await api('POST', `/api/owner/chains/${ch.data.id}/stores`, { store_id: st.storeId }, o);
for (const n of ['Corner Mart Downtown', 'Corner Mart Mall', 'Corner Mart Plaza', 'Corner Mart East']) {
  const s = await api('POST', '/api/auth/signup', { store: n, name: 'Boss', email: `b${Date.now()}${Math.random().toString(36).slice(2, 6)}@example.com`, password: 'correct-horse-9' });
  const me = (await api('GET', '/api/me', null, s.cookie)).data;
  await api('PATCH', `/api/owner/stores/${me.store.id}`, { months: 1, status: 'active' }, o);
  await api('POST', '/api/products/import', { rows: [{ name: 'Ginger Beer', unit_cost: 100, on_hand: 20 }, { name: 'Rice 1kg', unit_cost: 300, on_hand: 10 }] }, s.cookie);
  await api('POST', `/api/owner/chains/${ch.data.id}/stores`, { store_id: me.store.id }, o);
}
writeFileSync('/tmp/seed2.json', JSON.stringify({ cid, owner: o, chainId: ch.data.id }));
console.log('count', cid, 'chain', ch.status, ch.data);

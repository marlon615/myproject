import { chromium } from '/home/user/pw/node_modules/playwright-core/index.mjs';
import { readFileSync } from 'node:fs';
const BASE = 'http://localhost:8787';
const st = JSON.parse(readFileSync('/tmp/seed.json', 'utf8'));
const s2 = JSON.parse(readFileSync('/tmp/seed2.json', 'utf8'));
async function api(method, path, body, cookie) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', origin: BASE, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); const data = await r.json().catch(() => null);
  if (r.status >= 400) console.log(method, path, r.status, JSON.stringify(data));
  return { status: r.status, data, cookie: sc ? sc.split(';')[0] : null };
}
// chain boss with a known login, all five stores linked to it
const email = `dana${Date.now()}@example.com`;
const ch = await api('POST', '/api/owner/chains', { name: 'Corner Mart Group', boss_name: 'Dana', email, password: 'correct-horse-9' }, s2.owner);
const ov = (await api('GET', '/api/owner/overview', null, s2.owner)).data;
for (const s of ov.stores) await api('POST', `/api/owner/chains/${ch.data.id}/stores`, { store_id: s.id }, s2.owner);
const chainCookie = (await api('POST', '/api/auth/login', { email, password: 'correct-horse-9' })).cookie;
const b = await chromium.launch({ executablePath: '/home/user/pw/chrome-headless-shell-linux64/chrome-headless-shell' });
const errors = [];
async function shot(file, url, cookie, { full = true, wait = 2000, act } = {}) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
  if (cookie) { const [n, v] = cookie.split('='); await ctx.addCookies([{ name: n, value: v, url: BASE }]); }
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(file + ': ' + e.message));
  await p.goto(BASE + url); await p.waitForTimeout(wait);
  if (act) await act(p);
  await p.screenshot({ path: `/tmp/shots/${file}.png`, fullPage: full });
  await ctx.close();
}
await shot('review', `/app#/count/${s2.cid}`, st.boss);
await api('POST', `/api/counts/${s2.cid}/approve`, {}, st.boss);
const share = await api('POST', `/api/counts/${s2.cid}/share`, {}, st.boss);
if (share.data?.link) await shot('report', share.data.link.replace(/^https?:\/\/[^/]+/, ''), null);
await shot('owner', '/owner', s2.owner);
await shot('power', '/power', chainCookie);
for (const [f, u] of [['boss-home', '/app#/'], ['boss-products', '/app#/products'], ['boss-team', '/app#/team'], ['boss-history', '/app#/history'], ['boss-welcome', '/app#/welcome']]) await shot(f, u, st.boss);
await shot('site', '/', null);
console.log(errors.length ? errors.join('\n') : 'no page errors');
await b.close();

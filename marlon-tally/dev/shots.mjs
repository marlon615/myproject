// Screenshots of every main screen, phone and computer sizes.
import { chromium } from '/home/user/pw/node_modules/playwright-core/index.mjs';
import { readFileSync } from 'node:fs';
const BASE = 'http://localhost:8787';
const st = JSON.parse(readFileSync('/tmp/seed.json', 'utf8'));
const [name, value] = st.boss.split('=');
const b = await chromium.launch({ executablePath: '/home/user/pw/chrome-headless-shell-linux64/chrome-headless-shell' });
const errors = [];
async function shot(file, url, { w = 390, h = 844, full = false, cookie = false, wait = 1200, act } = {}) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: w < 600 });
  if (cookie) await ctx.addCookies([{ name, value, url: BASE }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(file + ': ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(file + ' console: ' + m.text().slice(0, 160)); });
  await p.goto(BASE + url); await p.waitForTimeout(wait);
  if (act) await act(p);
  await p.screenshot({ path: `/tmp/shots/${file}.png`, fullPage: full });
  await ctx.close();
}
const which = process.argv[2] || 'all';
if (which === 'all' || which === 'site') {
  await shot('site-phone', '/', { full: true });
  await shot('site-desktop', '/', { w: 1280, h: 800, full: true });
}
if (which === 'all' || which === 'app') {
  for (const [f, u] of [['app-home', '/app#/'], ['app-guide', '/app#/welcome'], ['app-products', '/app#/products'], ['app-team', '/app#/team'], ['app-settings', '/app#/settings'], ['app-reports', '/app#/history']]) await shot(f, u, { cookie: true, full: true });
  await shot('app-login', '/app');
  await shot('app-home-desktop', '/app#/', { cookie: true, w: 1280, h: 800 });
}
if (which.startsWith('review:')) {
  const id = which.split(':')[1];
  await shot('app-review', `/app#/count/${id}`, { cookie: true, full: true, wait: 2000 });
  await shot('app-review-line', `/app#/count/${id}`, { cookie: true, wait: 2000, act: async (p) => { await p.locator('tbody tr, .row, [data-line]').first().click().catch(() => {}); await p.waitForTimeout(800); } });
}
console.log(errors.length ? errors.join('\n') : 'no page errors');
await b.close();

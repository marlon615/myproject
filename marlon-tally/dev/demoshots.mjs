import { chromium } from '/home/user/pw/node_modules/playwright-core/index.mjs';
import { readFileSync } from 'node:fs';
const BASE = 'http://localhost:8787';
const d = JSON.parse(readFileSync('/tmp/demo.json', 'utf8'));
const b = await chromium.launch({ executablePath: '/home/user/pw/chrome-headless-shell-linux64/chrome-headless-shell' });
const errors = [];
async function page(cookie) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  if (cookie) { const [n, v] = cookie.split('='); await ctx.addCookies([{ name: n, value: v, url: BASE }]); }
  const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(e.message)); return p;
}
const snap = (p, f) => p.screenshot({ path: `/tmp/shots/${f}.png` });
// website
let p = await page();
await p.goto(BASE + '/'); await p.waitForTimeout(1500); await snap(p, 'site-1-top');
for (const [i, id] of [['2', 'how'], ['3', 'after'], ['4', 'price'], ['5', 'power'], ['6', 'faq']]) {
  await p.evaluate((id) => window.scrollTo(0, document.getElementById(id).getBoundingClientRect().top + window.scrollY - 64), id); await p.waitForTimeout(500); await snap(p, `site-${i}-${id}`);
}
// boss dashboard
p = await page(d.boss);
for (const [f, u] of [['boss-1-home', '/app#/'], ['boss-5-products', '/app#/products'], ['boss-6-team', '/app#/team'], ['boss-8-guide', '/app#/welcome']]) { await p.goto(BASE + u); await p.waitForTimeout(1800); await snap(p, f); }
await p.goto(BASE + `/app#/count/${d.main}`); await p.waitForTimeout(2000); await snap(p, 'boss-2-check');
await p.getByText(/^All/).first().click().catch(() => {}); await p.waitForTimeout(600);
await p.evaluate(() => window.scrollBy(0, 640)); await p.waitForTimeout(400); await snap(p, 'boss-3-lines');
await p.getByText('Betty Tin Milk').first().click(); await p.waitForTimeout(800);
await p.locator('[data-photo]').first().click(); await p.waitForTimeout(1500); await snap(p, 'boss-4-shelf-photo');
p = await page(d.boss); await p.goto(BASE + '/app#/history'); await p.waitForTimeout(1500); await snap(p, 'boss-7-reports');
// owner and power
p = await page(d.owner); await p.goto(BASE + '/owner'); await p.waitForTimeout(1800); await snap(p, 'owner-1');
await p.evaluate(() => window.scrollBy(0, 800)); await p.waitForTimeout(400); await snap(p, 'owner-2');
p = await page(d.chain); await p.goto(BASE + '/power'); await p.waitForTimeout(1800); await snap(p, 'power-1');
await p.evaluate(() => window.scrollBy(0, 760)); await p.waitForTimeout(400); await snap(p, 'power-2');
console.log(errors.length ? errors.join('\n') : 'no page errors');
await b.close();

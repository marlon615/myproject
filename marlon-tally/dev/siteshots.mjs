import { chromium } from '/home/user/pw/node_modules/playwright-core/index.mjs';
const BASE = 'http://localhost:8787';
const b = await chromium.launch({ executablePath: '/home/user/pw/chrome-headless-shell-linux64/chrome-headless-shell' });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
const p = await ctx.newPage(); p.on('pageerror', (e) => console.log('ERR', e.message));
await p.goto(BASE + '/'); await p.waitForTimeout(1500); await p.screenshot({ path: '/tmp/shots/site-1-top.png' });
for (const [i, id] of [['2', 'how'], ['3', 'after'], ['4', 'price'], ['5', 'power'], ['6', 'faq']]) {
  if (id === 'faq') await p.evaluate(() => { const d = [...document.querySelectorAll('#faq details')].find((x) => /How many people/.test(x.textContent)); d.open = true; });
  await p.evaluate((id) => window.scrollTo(0, document.getElementById(id).getBoundingClientRect().top + window.scrollY - 64), id);
  if (id === 'faq') await p.evaluate(() => window.scrollBy(0, 420));
  await p.waitForTimeout(500); await p.screenshot({ path: `/tmp/shots/site-${i}-${id}.png` });
}
await b.close();

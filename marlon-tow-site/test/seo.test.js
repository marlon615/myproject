// Search pages (scripts/seo-pages.cjs): each one loads, has its own title, description, canonical address,
// structured data and links to start the trial; the sitemap and robots.txt list them; no phone-only wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeEnv, call } from './helpers.js';

const { PAGES } = createRequire(import.meta.url)('../scripts/seo-pages.cjs');
const SITE = 'https://marlon-tow-site.marlon615.workers.dev';

test('search pages load with their own title, description, canonical, structured data and trial links', async () => {
  const env = makeEnv();
  const titles = new Set();
  assert.ok(PAGES.length >= 5);
  for (const p of PAGES) {
    const r = await call(env, 'GET', '/' + p.slug);
    assert.equal(r.status, 200, p.slug);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    const title = r.data.match(/<title>([^<]+)<\/title>/)[1];
    assert.ok(!titles.has(title), 'titles must differ: ' + title); titles.add(title);
    assert.ok(title.length <= 75, `${p.slug} title is ${title.length} characters`);
    assert.match(r.data, new RegExp(`<link rel="canonical" href="${SITE}/${p.slug}">`));
    assert.match(r.data, /<meta name="description" content="[^"]{60,170}">/);
    const ld = JSON.parse(r.data.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
    assert.deepEqual(ld['@graph'].map((x) => x['@type']), ['Organization', 'SoftwareApplication', 'FAQPage', 'BreadcrumbList']);
    assert.match(r.data, /href="\/start"/);
    assert.equal((r.data.match(/<h1>/g) || []).length, 1);
    assert.doesNotMatch(r.data, /phone only|only on (?:your |a )?phone|any phone\b|Marlon Williams|founder|video call|meeting/i, p.slug);
    assert.match(r.data, /any computer, laptop, tablet or phone/);
    const red = await call(env, 'GET', `/${p.slug}.html`);
    assert.equal(red.status, 301);
  }
});

test('sitemap and robots list the search pages; home links to them and has a canonical address', async () => {
  const env = makeEnv();
  const sm = await call(env, 'GET', '/sitemap.xml');
  assert.equal(sm.status, 200);
  assert.match(sm.headers.get('content-type'), /xml/);
  for (const p of PAGES) assert.match(sm.data, new RegExp(`<loc>${SITE}/${p.slug}</loc>`));
  assert.doesNotMatch(sm.data, /\/owner|\/pay</);
  const rb = await call(env, 'GET', '/robots.txt');
  assert.match(rb.data, new RegExp(`Sitemap: ${SITE}/sitemap.xml`));
  assert.match(rb.data, /Disallow: \/owner/);
  const home = await call(env, 'GET', '/');
  assert.match(home.data, new RegExp(`<link rel="canonical" href="${SITE}/">`));
  JSON.parse(home.data.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  for (const p of PAGES) assert.match(home.data, new RegExp(`href="/${p.slug}"`));
});

// Search pages (scripts/seo-pages.cjs): each one loads with placeholders filled, its own title, description,
// canonical address and structured data, and the free-trial button; the sitemap and robots.txt list them;
// nothing reads as phone-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeEnv, call } from './helpers.js';

const { PAGES, SITE } = createRequire(import.meta.url)('../scripts/seo-pages.cjs');
const PHONE_ONLY = /any phone\b|built for your phone|only on (?:your |a )?phone|from your phone|on your phone\./i;

test('search pages load with placeholders filled, their own title, canonical, structured data and trial button', async () => {
  const env = makeEnv();
  const titles = new Set();
  assert.ok(PAGES.length >= 5);
  for (const p of PAGES) {
    const r = await call(env, 'GET', '/' + p.slug);
    assert.equal(r.status, 200, p.slug);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.doesNotMatch(r.data, /__[A-Z_]+__/, p.slug);
    const title = r.data.match(/<title>([^<]+)<\/title>/)[1];
    assert.ok(!titles.has(title), 'titles must differ'); titles.add(title);
    assert.match(r.data, new RegExp(`<link rel="canonical" href="${SITE}/${p.slug}">`));
    assert.match(r.data, /<meta name="description" content="[^"]{60,170}">/);
    const ld = JSON.parse(r.data.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
    assert.deepEqual(ld['@graph'].map((x) => x['@type']), ['Organization', 'SoftwareApplication', 'FAQPage', 'BreadcrumbList']);
    assert.match(r.data, /href="\/#signup"/);
    assert.match(r.data, /any computer, laptop, tablet or phone/);
    assert.doesNotMatch(r.data, PHONE_ONLY, p.slug);
    assert.doesNotMatch(r.data, /founder|video call|meeting/i);
    assert.equal((r.data.match(/<h1>/g) || []).length, 1);
    assert.match(r.data, /\/visit\.js/);
  }
  const other = await call(env, 'GET', '/not-a-page');
  assert.notEqual(other.status, 200);
});

test('sitemap, robots and home page point Google at the search pages; home has no phone-only wording', async () => {
  const env = makeEnv();
  const sm = await call(env, 'GET', '/sitemap.xml');
  assert.equal(sm.status, 200);
  for (const p of PAGES) assert.match(sm.data, new RegExp(`<loc>${SITE}/${p.slug}</loc>`));
  const rb = await call(env, 'GET', '/robots.txt');
  assert.match(rb.data, new RegExp(`Sitemap: ${SITE}/sitemap.xml`));
  assert.match(rb.data, /Disallow: \/owner/);
  const home = await call(env, 'GET', '/');
  assert.match(home.data, new RegExp(`<link rel="canonical" href="${SITE}/">`));
  JSON.parse(home.data.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  for (const slug of ['appointment-booking-app', 'instagram-booking-link']) assert.match(home.data, new RegExp(`href="/${slug}"`));
  // The trade pages are reached from the general page, so the home page stays for every kind of work.
  const general = await call(env, 'GET', '/appointment-booking-app');
  for (const p of PAGES) if (p.slug !== 'appointment-booking-app') assert.match(general.data, new RegExp(`href="/${p.slug}"`));
  assert.doesNotMatch(home.data, PHONE_ONLY);
});

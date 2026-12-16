// Pages, install files, and checks that tie the phone screens to the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, signup } from './helpers.js';
import { routes } from '../src/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = (f) => readFileSync(join(root, 'public', f), 'utf8');
const HTML = ['index.html', 'app.html', 'book.html', 'owner.html', 'terms.html', 'privacy.html'];
const JS = ['common.js', 'countries.js', 'home.js', 'app.js', 'book.js', 'owner.js', 'sw.js', 'qr.js'];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'dist', '.wrangler', '.git'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

test('landing page carries the FullChair name and company, with no placeholders left', async () => {
  const env = makeEnv();
  const r = await call(env, 'GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.data, /<title>FullChair: /);
  assert.match(r.data, /M\. D\. Williams Enterprise/);
  assert.match(r.data, /© 2026 FullChair/);
  assert.doesNotMatch(r.data, /__[A-Z_]+__/);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' https:\/\/connect\.facebook\.net/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('every page is served with placeholders filled', async () => {
  const env = makeEnv();
  const { worker } = await signup(env, { business_name: 'Kim & Co <Studio>' });
  const pages = ['/', '/app', '/app/anything', `/b/${worker.slug}`, '/c/' + 'a'.repeat(32), '/owner'];
  for (const p of pages) {
    const r = await call(env, 'GET', p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.doesNotMatch(r.data, /__[A-Z_]+__/, p);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
});

test('booking page title names the business, safely escaped', async () => {
  const env = makeEnv();
  const { worker } = await signup(env, { business_name: 'Kim & Co <Studio>' });
  const r = await call(env, 'GET', `/b/${worker.slug}`);
  assert.match(r.data, /<title>Book with Kim &amp; Co &lt;Studio&gt;<\/title>/);
  assert.doesNotMatch(r.data, /<Studio>/);
  assert.match(r.data, /Booking by <b>FullChair<\/b> · M\. D\. Williams Enterprise/);
  const unknown = await call(env, 'GET', '/b/no-such-shop');
  assert.match(unknown.data, /<title>FullChair<\/title>/);
});

test('owner page is hidden from search engines; worker pages are not', async () => {
  const env = makeEnv();
  const owner = await call(env, 'GET', '/owner');
  assert.equal(owner.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(owner.data, /noindex/);
  const home = await call(env, 'GET', '/');
  assert.equal(home.headers.get('x-robots-tag'), null);
});

test('manifest makes the app installable with real icons', async () => {
  const env = makeEnv();
  const r = await call(env, 'GET', '/manifest.webmanifest');
  assert.equal(r.status, 200);
  const m = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  assert.equal(m.name, 'FullChair');
  assert.equal(m.short_name, 'FullChair');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/app');
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  for (const icon of m.icons) {
    const res = await env.ASSETS.fetch(new Request('https://fullchair.test' + icon.src));
    assert.equal(res.status, 200, icon.src);
    const buf = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([...buf.slice(1, 4)], [0x50, 0x4e, 0x47], `${icon.src} is a PNG`);
  }
  const owner = await call(env, 'GET', '/manifest.webmanifest?owner=1');
  const om = typeof owner.data === 'string' ? JSON.parse(owner.data) : owner.data;
  assert.equal(om.start_url, '/owner');
});

test('health check and .html addresses', async () => {
  const env = makeEnv();
  const h = await call(env, 'GET', '/health');
  assert.deepEqual(h.data, { ok: true, app: 'FullChair' });
  const r = await call(env, 'GET', '/app.html');
  assert.equal(r.status, 302);
  const sw = await call(env, 'GET', '/sw.js');
  assert.equal(sw.status, 200);
});

test('every file a page links to exists', () => {
  for (const f of HTML) {
    const html = pub(f);
    const refs = [...html.matchAll(/(?:src|href)="(\/[^"?#]*)/g)].map((m) => m[1]).filter((p) => p !== '/' && !p.startsWith('/b/') && p !== '/manifest.webmanifest');
    for (const ref of refs) assert.ok(existsSync(join(root, 'public', ref)) || existsSync(join(root, 'public', ref + '.html')), `${f} links to ${ref}`);
  }
  const sw = pub('sw.js');
  for (const ref of [...sw.matchAll(/'(\/[a-z0-9/.-]+\.(?:js|css|png))'/g)].map((m) => m[1])) {
    assert.ok(existsSync(join(root, 'public', ref)), `sw.js caches ${ref}`);
  }
});

test('pages run no inline script, so the strict security policy holds', () => {
  for (const f of HTML) {
    const html = pub(f);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      // Structured data for Google is a data block the browser never runs, so the security policy is untouched.
      if (/type="application\/ld\+json"/.test(m[1])) { JSON.parse(m[2]); continue; }
      assert.match(m[1], /\bsrc="/, `${f} has an inline script`);
      assert.equal(m[2].trim(), '', `${f} has inline script code`);
    }
    assert.doesNotMatch(html, /\son[a-z]+="/i, `${f} has an inline event handler`);
  }
});

test('screens never write raw HTML, so names typed by clients cannot inject code', () => {
  for (const f of JS) {
    const code = pub(f);
    assert.doesNotMatch(code, /\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|document\.write\(/, f);
    assert.doesNotMatch(code, /\beval\(|new Function\(/, f);
  }
});

test('every name a screen imports from the shared file exists', () => {
  const common = pub('common.js');
  const exported = new Set([...common.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm)].map((m) => m[1]));
  for (const f of ['home.js', 'app.js', 'book.js', 'owner.js']) {
    const m = /import\s*\{([^}]+)\}\s*from\s*'\/common\.js'/.exec(pub(f));
    assert.ok(m, `${f} imports common.js`);
    const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    for (const n of names) assert.ok(exported.has(n), `${f} imports ${n}, which common.js does not export`);
  }
});

test('every server call the screens make has a matching route', () => {
  let count = 0;
  for (const f of ['home.js', 'app.js', 'book.js', 'owner.js']) {
    const code = pub(f);
    for (const m of code.matchAll(/api\('(GET|POST|PATCH|PUT|DELETE)',\s*[`'](\/api\/[^`'?]*)/g)) {
      const path = m[2].replace(/\$\{[^}]+\}/g, 'x1');
      const hit = routes.match(m[1], path);
      assert.ok(hit && !hit.methodNotAllowed, `${f}: ${m[1]} ${m[2]} has no route`);
      count++;
    }
  }
  assert.ok(count > 60, `expected many calls, found ${count}`);
});

test('WhatsApp connect screen uses the official Embedded Signup with coexistence', () => {
  const app = pub('app.js');
  assert.match(app, /https:\/\/connect\.facebook\.net\/en_US\/sdk\.js/);
  assert.match(app, /featureType: 'whatsapp_business_app_onboarding'/);
  assert.match(app, /WA_EMBEDDED_SIGNUP/);
  assert.match(app, /response_type: 'code'/);
});

test('no personal names anywhere in the app', () => {
  const files = walk(root).filter((p) => /\.(js|html|css|sql|toml|json|md)$/.test(p) && !p.endsWith('package-lock.json'));
  assert.ok(files.length > 30);
  // The owner's first name, stored encoded so this test file does not contain it either.
  const NAME = new RegExp(`\\b${Buffer.from('TWFybG9u', 'base64').toString()}\\b`, 'i');
  for (const p of files) {
    const text = readFileSync(p, 'utf8');
    assert.doesNotMatch(text, NAME, p);
    assert.doesNotMatch(text, /@gmail\.com|@yahoo\.com|@hotmail\.com/i, `${p} has a personal email address`);
  }
});

test('the app is called FullChair everywhere', () => {
  for (const f of HTML) assert.match(pub(f), /__APP_NAME__|FullChair/, f);
  assert.match(pub('app.js'), /FullChair · M\. D\. Williams Enterprise/);
  assert.match(readFileSync(join(root, 'wrangler.toml'), 'utf8'), /^name = "fullchair"/m);
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name, 'fullchair');
});

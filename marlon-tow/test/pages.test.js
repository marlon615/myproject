import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { routes } from '../src/index.js';
import { makeEnv, call, root } from './helpers.js';

const pub = join(root, 'public');
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = walk(pub);
const js = files.filter((f) => f.endsWith('.js'));
const html = files.filter((f) => f.endsWith('.html'));

test('Every page opens, with the strict security header and no Marlon Tow placeholders left', async () => {
  const env = makeEnv();
  const pages = {
    '/': 'Marlon Tow', '/app': 'app.js', '/app/anything': 'app.js', [`/join/${'a'.repeat(48)}`]: 'app.js',
    '/pound': 'pound.js', [`/pound/${'b'.repeat(48)}`]: 'pound.js', [`/v/${'c'.repeat(24)}`]: 'verify.js', '/owner': 'owner.js',
  };
  for (const [path, needle] of Object.entries(pages)) {
    const r = await call(env, 'GET', path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), /text\/html/, path);
    assert.ok(r.data.includes(needle), `${path} has ${needle}`);
    assert.ok(!r.data.includes('__APP_NAME__') && !r.data.includes('__COMPANY__'), path);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'(;|$)/, path);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/, path);
  }
  assert.equal((await call(env, 'GET', '/owner')).headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal((await call(env, 'GET', '/')).headers.get('x-robots-tag'), null);
  assert.equal((await call(env, 'GET', '/nope')).status, 404);
  assert.equal((await call(env, 'GET', '/join/short')).status, 404);
  assert.equal((await call(env, 'GET', '/api/nope')).status, 404);
  assert.equal((await call(env, 'DELETE', '/api/me')).status, 405);
});

test('Phone app install files: manifest, icons, offline worker never cached by the browser', async () => {
  const env = makeEnv();
  const m = await call(env, 'GET', '/manifest.webmanifest?app=app');
  assert.equal(m.status, 200);
  assert.equal(m.data.start_url, '/app');
  assert.equal(m.data.display, 'standalone');
  for (const i of m.data.icons) assert.ok(existsSync(join(pub, i.src)), i.src);
  assert.equal((await call(env, 'GET', '/manifest.webmanifest?app=pound')).data.start_url, '/pound');
  const sw = await call(env, 'GET', '/sw.js');
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get('cache-control'), 'no-cache');
  // Every file the offline worker keeps must exist.
  const shell = /const SHELL = \[([\s\S]*?)\];/.exec(readFileSync(join(pub, 'sw.js'), 'utf8'))[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  for (const p of shell) {
    const r = await call(env, 'GET', p);
    assert.equal(r.status, 200, `offline file ${p}`);
  }
  // Every script file in the app is in the offline list, so the driver app opens with no signal.
  const appFiles = ['/app.js', '/common.js', '/offline.js', ...readdirSync(join(pub, 'app')).map((f) => '/app/' + f), '/shared/core.js', '/shared/countries.js', '/vendor/qrcode.js'];
  for (const f of appFiles) assert.ok(shell.includes(f), `${f} is kept offline`);
});

test('Every API call the pages make has a matching server route', () => {
  const calls = new Set();
  for (const f of js) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/api\('([A-Z]+)',\s*([`'])(\/api\/[^`'?]*)/g)) calls.add(`${m[1]} ${m[3]}`);
    for (const m of src.matchAll(/fetch\(([`'])(\/api\/[^`'?]*)[`'?][^{]*\{\s*method:\s*'([A-Z]+)'/g)) calls.add(`${m[3]} ${m[2]}`);
  }
  assert.ok(calls.size > 40, `found ${calls.size} calls`);
  for (const c of calls) {
    const [method, path] = c.split(' ');
    const sample = path.replace(/\$\{[^}]+\}/g, 'x1');
    const m = routes.match(method, sample);
    assert.ok(m && !m.methodNotAllowed, `no route for ${c}`);
  }
});

test('Every import in the pages points to a real file and real names', async () => {
  for (const f of js) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/import\s+(?:\{([^}]*)\}|\*\s+as\s+\w+|\w+)\s+from\s+'([^']+)'/g)) {
      const target = resolve(dirname(f), m[2]);
      assert.ok(existsSync(target), `${f} imports ${m[2]}`);
      if (m[1]) {
        const mod = await import(target).catch(() => null);
        if (!mod) continue; // browser-only module (uses window); the names are checked by node --check and the click-through
        for (const name of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
          assert.ok(name in mod, `${m[2]} exports ${name} (used in ${f})`);
        }
      }
    }
  }
});

test('No inline scripts or inline event handlers (they would be blocked by the security header)', () => {
  for (const f of html) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      assert.match(m[1], /src=/, `${f} has an inline script`);
      assert.equal(m[2].trim(), '', `${f} has inline script code`);
    }
    assert.doesNotMatch(src, /\son[a-z]+\s*=/i, `${f} has an inline handler`);
  }
  for (const f of js) assert.doesNotMatch(readFileSync(f, 'utf8'), /\son(click|change|input|submit|load)\s*=\s*["']/, `${f} writes an inline handler`);
});

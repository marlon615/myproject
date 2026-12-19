// The deployed entry point serves the packed web files itself (no Cloudflare static upload needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { makeEnv } from './helpers.js';

test('packed build: every page and file is served from inside the Worker', async () => {
  execFileSync(process.execPath, [new URL('../scripts/pack-assets.cjs', import.meta.url).pathname]);
  const { default: worker, ASSETS } = await import('../src/packed.js');
  const env = makeEnv();
  delete env.ASSETS;
  for (const [path, want] of [['/', /src="\/b\/home\.[a-f0-9]{12}\.js"/], ['/app', /src="\/b\/app\.[a-f0-9]{12}\.js"/], ['/owner', /owner\.js/], ['/pound', /pound\.js/]]) {
    const r = await worker.fetch(new Request('https://tow.test' + path), env, { waitUntil() {} });
    assert.equal(r.status, 200, path);
    assert.match(await r.text(), want);
  }
  // The app and the front page each load one bundled, minified file, kept by the phone for good.
  const appHtml = await (await worker.fetch(new Request('https://tow.test/app'), env, { waitUntil() {} })).text();
  assert.equal([...appHtml.matchAll(/<script/g)].length, 1, 'one script on the app page');
  const bundlePath = /src="(\/b\/app\.[a-f0-9]{12}\.js)"/.exec(appHtml)[1];
  const bundle = await worker.fetch(new Request('https://tow.test' + bundlePath), env, {});
  assert.equal(bundle.status, 200);
  assert.match(bundle.headers.get('cache-control'), /immutable/);
  const code = await bundle.text();
  assert.doesNotMatch(code, /^import |\bimport\s*\{[^}]*\}\s*from\s*['"]\./m, 'no imports left: everything is in the one file');
  const sources = ['app.js', 'common.js', 'offline.js', 'app/state.js', 'app/jobs.js', 'app/boss.js', 'app/settings.js', 'app/setup.js', 'app/share.js', 'app/track.js', 'app/proof.js', 'app/voice.js', 'shared/core.js', 'shared/countries.js', 'shared/speech.js', 'vendor/qrcode.js']
    .reduce((n, f) => n + readFileSync(new URL('../public/' + f, import.meta.url)).length, 0);
  assert.ok(code.length < sources * 0.7, `minified: ${code.length} bytes from ${sources}`);
  assert.doesNotMatch(code, /^\s*\/\/ /m, 'no comments left');
  const js = await worker.fetch(new Request('https://tow.test/offline.js'), env, {});
  assert.equal(js.status, 200);
  assert.equal(await js.text(), readFileSync(new URL('../public/offline.js', import.meta.url), 'utf8'));
  const png = await worker.fetch(new Request('https://tow.test/icons/icon-192.png'), env, {});
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.deepEqual(new Uint8Array(await png.arrayBuffer()), new Uint8Array(readFileSync(new URL('../public/icons/icon-192.png', import.meta.url))));
  const etag = png.headers.get('etag');
  assert.equal((await ASSETS.fetch(new Request('https://tow.test/icons/icon-192.png', { headers: { 'if-none-match': etag } }))).status, 304);
  assert.equal((await worker.fetch(new Request('https://tow.test/nope.js'), env, {})).status, 404);
  assert.equal((await ASSETS.fetch(new Request('https://tow.test/__proto__'))).status, 404);
  assert.equal((await worker.fetch(new Request('https://tow.test/api/me'), env, {})).status, 401);
});

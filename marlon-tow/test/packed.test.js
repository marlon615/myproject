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
  for (const [path, want] of [['/', /<html/i], ['/app', /app\.js/], ['/owner', /owner\.js/], ['/pound', /pound\.js/]]) {
    const r = await worker.fetch(new Request('https://tow.test' + path), env, { waitUntil() {} });
    assert.equal(r.status, 200, path);
    assert.match(await r.text(), want);
  }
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

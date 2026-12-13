// The website on the front page: every section is there, it only promises what the app does,
// "coming soon" parts follow the real settings, and the demo video is served so phones can play it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, call } from './helpers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const AI_ON = { ANTHROPIC_API_KEY: 'test-key', META_APP_ID: '1', META_APP_SECRET: 's', META_CONFIG_ID: 'c' };

test('website: every section is there, with working links and no placeholders left', async () => {
  const home = (await call(makeEnv(), 'GET', '/')).data;
  for (const id of ['demo', 'how', 'features', 'clients', 'soon', 'pricing', 'faq', 'auth']) assert.match(home, new RegExp(`id="${id}"`), id);
  for (const href of ['#features', '#how', '#pricing', '#faq']) assert.match(home, new RegExp(`href="${href}"`), href);
  assert.ok((home.match(/data-auth="signup"/g) || []).length >= 3, 'sign-up buttons');
  assert.match(home, /data-auth="login"/);
  assert.ok((home.match(/<details>/g) || []).length >= 8, 'FAQ');
  assert.match(home, /First 14 days free/);
  assert.match(home, /Clients pay you, not us/);
  assert.match(home, /property="og:title"/);
  assert.doesNotMatch(home, /__[A-Z_]+__/);
});

test('website: AI replies show as coming soon until they really work, then move into the features', async () => {
  const off = (await call(makeEnv(), 'GET', '/')).data;
  assert.match(off, /On the way/);
  assert.match(off, /<h3>AI booking replies<\/h3><p>[^<]*Meta approves/);
  assert.match(off, /Reminders and receipts that send by themselves/);
  assert.doesNotMatch(off, /<article class="feature"><div class="ico">💬/);
  const on = (await call(makeEnv(AI_ON), 'GET', '/')).data;
  assert.match(on, /<article class="feature"><div class="ico">💬<\/div><h3>AI booking replies<\/h3>/);
  assert.doesNotMatch(on, /Meta approves/);
  assert.doesNotMatch(on, /send by themselves/);
  assert.match(on, /Pay for your plan online/);
});

test('website: no meeting invites, no personal names, no Jamaica text', async () => {
  const text = (await call(makeEnv(), 'GET', '/')).data.replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(text, /video call|zoom|book a demo|schedule a call|meeting|Jamaica|Kingston|876|JMD/i);
  // The owner's first name, stored encoded so this file does not contain it either.
  assert.doesNotMatch(text, new RegExp(`\\b${Buffer.from('TWFybG9u', 'base64').toString()}\\b`, 'i'));
});

test('website: the demo video is built in, small, and served in pieces for phones', async () => {
  const mp4 = join(root, 'public', 'media', 'fullchair-demo.mp4');
  const size = statSync(mp4).size;
  assert.ok(size < 1.2 * 1024 * 1024, `demo is ${size} bytes`);
  assert.ok(statSync(join(root, 'public', 'media', 'fullchair-demo-poster.jpg')).size < 150 * 1024);
  execFileSync(process.execPath, [join(root, 'scripts', 'pack-assets.cjs')], { stdio: 'ignore' });
  const worker = (await import('../src/packed.js')).default;
  const env = makeEnv();
  const go = (headers = {}) => worker.fetch(new Request('https://fullchair.example/media/fullchair-demo.mp4', { headers }), env, { waitUntil() {} });
  const whole = await go();
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  assert.equal((await whole.arrayBuffer()).byteLength, size);
  const file = readFileSync(mp4);
  const part = await go({ range: 'bytes=0-1' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-1/${size}`);
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [file[0], file[1]]);
  const tail = await go({ range: 'bytes=-10' });
  assert.equal(tail.status, 206);
  assert.equal(tail.headers.get('content-range'), `bytes ${size - 10}-${size - 1}/${size}`);
  const open = await go({ range: `bytes=${size - 5}-` });
  assert.equal((await open.arrayBuffer()).byteLength, 5);
  assert.equal((await go({ range: `bytes=${size + 10}-` })).status, 416);
  const poster = await worker.fetch(new Request('https://fullchair.example/media/fullchair-demo-poster.jpg'), env, { waitUntil() {} });
  assert.equal(poster.status, 200);
  assert.equal(poster.headers.get('content-type'), 'image/jpeg');
  const css = await worker.fetch(new Request('https://fullchair.example/ui.css', { headers: { range: 'bytes=0-1' } }), env, { waitUntil() {} });
  assert.equal(css.status, 200, 'only media is served in pieces');
});

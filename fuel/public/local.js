// The demo: the real server code runs inside this page, with sample data kept in memory.
// Nothing leaves the page, nothing is sent to anyone, and closing the page resets it.
import { handleApi } from '../src/index.js';
import { memStore } from '../src/lib/store-mem.js';

const env = { STORE: memStore(), APP_URL: '', DEMO: 'on' };

export async function localApi(method, path, body, key) {
  const headers = { 'content-type': 'application/json' };
  if (key) headers['x-key'] = key;
  const req = new Request('https://demo.invalid' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await handleApi(req, env);
  const data = await res.json();
  return { status: res.status, data };
}

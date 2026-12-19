/**
 * The deployed entry point: the app in index.js, with the files from public/ served from inside the Worker as
 * env.ASSETS (packed by scripts/pack-assets.cjs). Behaves like the assets binding with html_handling and
 * not_found_handling "none": an exact path or a 404.
 */
import app from './index.js';
import { FILES, BUNDLES } from './assets.generated.js';

const bytes = (b64) => {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};
const decoded = new Map();
const body = (path, f) => {
  if (f.text !== undefined) return f.text;
  if (!decoded.has(path)) decoded.set(path, bytes(f.b64));
  return decoded.get(path);
};

export const ASSETS = {
  async fetch(input) {
    const req = input instanceof Request ? input : new Request(input);
    let path;
    try { path = decodeURIComponent(new URL(req.url).pathname); } catch { path = ''; }
    const f = Object.prototype.hasOwnProperty.call(FILES, path) ? FILES[path] : null;
    if (!f) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    // Bundles have their content hash in the name, so the phone can keep them for good.
    const headers = { 'content-type': f.type, etag: f.etag, 'cache-control': f.immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate' };
    if (req.headers.get('if-none-match') === f.etag) return new Response(null, { status: 304, headers });
    return new Response(req.method === 'HEAD' ? null : body(path, f), { headers });
  },
  bundles: BUNDLES,
};
const withAssets = (env) => Object.create(env, { ASSETS: { value: ASSETS } });

export default {
  fetch: (request, env, exec) => app.fetch(request, withAssets(env), exec),
  scheduled: (event, env, exec) => app.scheduled(event, withAssets(env), exec),
};

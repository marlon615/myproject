/**
 * The deployed entry point: the app in index.js, with the files from public/ served from inside the Worker as
 * env.ASSETS (packed by scripts/pack-assets.cjs). Behaves like the assets binding with html_handling and
 * not_found_handling "none": an exact path or a 404.
 */
import app from './index.js';
import { FILES } from './assets.generated.js';

const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const ASSETS = {
  async fetch(input) {
    const req = input instanceof Request ? input : new Request(input);
    const f = FILES[decodeURIComponent(new URL(req.url).pathname)];
    if (!f) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    const headers = { 'content-type': f.type, etag: f.etag, 'cache-control': 'public, max-age=0, must-revalidate' };
    if (req.headers.get('if-none-match') === f.etag) return new Response(null, { status: 304, headers });
    return new Response(req.method === 'HEAD' ? null : (f.text ?? bytes(f.b64)), { headers });
  },
};
const withAssets = (env) => Object.create(env, { ASSETS: { value: ASSETS } });

export default {
  fetch: (request, env, exec) => app.fetch(request, withAssets(env), exec),
  scheduled: (event, env, exec) => app.scheduled(event, withAssets(env), exec),
};

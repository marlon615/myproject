/**
 * The deployed entry point: the site in index.js, with the files from public/ served from inside the Worker as
 * env.ASSETS (packed by scripts/pack-assets.cjs), the same way Marlon Tow and FullChair are deployed.
 */
import site from './index.js';
import { FILES } from './assets.generated.js';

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
    // Pages always check for a newer copy; styles, scripts and pictures are versioned in the page (?v=) and kept a day.
    const page = f.type.startsWith('text/html');
    const headers = { 'content-type': f.type, etag: f.etag, 'cache-control': page ? 'public, max-age=0, must-revalidate' : 'public, max-age=86400' };
    if (req.headers.get('if-none-match') === f.etag) return new Response(null, { status: 304, headers });
    return new Response(req.method === 'HEAD' ? null : body(path, f), { headers });
  },
};
const withAssets = (env) => Object.create(env, { ASSETS: { value: ASSETS } });

export default {
  fetch: (request, env, exec) => site.fetch(request, withAssets(env), exec),
  scheduled: (event, env, exec) => site.scheduled(event, withAssets(env), exec),
};

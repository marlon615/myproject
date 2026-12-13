/**
 * The deployed entry point: the app in index.js, with the files from public/ served from inside the Worker as
 * env.ASSETS (packed by scripts/pack-assets.cjs). Behaves like the assets binding with html_handling and
 * not_found_handling "none": an exact path or a 404.
 */
import app from './index.js';
import { FILES } from './assets.generated.js';

// A plain loop: about ten times faster than Uint8Array.from with a callback, which matters for the video.
const bytes = (b64) => {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};
// Decoded once per file and kept, so a big file (the demo video) isn't decoded again on every request.
const decoded = new Map();
const body = (path, f) => {
  if (f.text !== undefined) return f.text;
  if (!decoded.has(path)) decoded.set(path, bytes(f.b64));
  return decoded.get(path);
};
const plain = (status, text, extra = {}) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...extra } });

const ASSETS = {
  async fetch(input) {
    const req = input instanceof Request ? input : new Request(input);
    const path = decodeURIComponent(new URL(req.url).pathname);
    const f = FILES[path];
    if (!f) return plain(404, 'Not found');
    const media = path.startsWith('/media/');
    const headers = { 'content-type': f.type, etag: f.etag,
      'cache-control': media ? 'public, max-age=86400' : 'public, max-age=0, must-revalidate' };
    if (media) headers['accept-ranges'] = 'bytes';
    if (req.headers.get('if-none-match') === f.etag) return new Response(null, { status: 304, headers });
    const data = body(path, f);
    const range = media && req.headers.get('range');
    if (range) {
      // Phones (iPhone Safari above all) ask for video in pieces and won't play it without these answers.
      const size = data.length;
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      let start, end;
      if (m && (m[1] || m[2])) {
        if (m[1]) { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
        else { start = Math.max(0, size - Number(m[2])); end = size - 1; }
      }
      if (start === undefined || start > end || start >= size) {
        return plain(416, 'Range not satisfiable', { 'content-range': `bytes */${size}` });
      }
      return new Response(req.method === 'HEAD' ? null : data.subarray(start, end + 1), { status: 206,
        headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } });
    }
    return new Response(req.method === 'HEAD' ? null : data, { headers });
  },
};
const withAssets = (env) => Object.create(env, { ASSETS: { value: ASSETS } });

export default {
  fetch: (request, env, exec) => app.fetch(request, withAssets(env), exec),
  scheduled: (event, env, exec) => app.scheduled(event, withAssets(env), exec),
};

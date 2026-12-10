/**
 * Serves the offline invoice app from files packed into this Worker (see scripts/build-worker.cjs).
 * Behaves like Cloudflare static hosting: "/" → index.html, "/v" → v.html, "/x.html" redirects to "/x",
 * _headers rules applied, ETag revalidation, friendly 404 page.
 */
import { FILES, RULES } from "./assets.generated.js";
import { ordersApi } from "./orders.js";

export { OrdersHub } from "./orders.js"; // shop order links (worker/orders.js)

const bodies = new Map(); // decoded binary bodies, made once per isolate
const bodyOf = (path, f) => {
  if (f.text !== undefined) return f.text;
  if (!bodies.has(path)) bodies.set(path, Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)));
  return bodies.get(path);
};
const matches = (pattern, path) => (pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : pattern === path);

function respond(request, path, f, status = 200) {
  const headers = new Headers({ "Content-Type": f.type, "Cache-Control": "no-cache", ETag: f.etag });
  for (const r of RULES) if (matches(r.pattern, path)) for (const [k, v] of Object.entries(r.headers)) headers.set(k, v);
  if (status === 200 && request.headers.get("If-None-Match") === f.etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : bodyOf(path, f), { status, headers });
}

export default {
  async fetch(request, env) {
    const apiPath = new URL(request.url).pathname;
    if (apiPath.startsWith("/api/")) return ordersApi(request, env, apiPath); // shop order links
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    const url = new URL(request.url);
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { path = url.pathname; }
    // Canonical URLs: "/index.html" → "/", "/v.html" → "/v".
    if (/\/index\.html$/.test(path)) return Response.redirect(new URL(path.replace(/index\.html$/, "") + url.search, url), 307);
    if (/\.html$/.test(path) && path !== "/404.html") return Response.redirect(new URL(path.replace(/\.html$/, "") + url.search, url), 307);
    const key = path.endsWith("/") ? path + "index.html" : FILES[path] ? path : FILES[path + ".html"] ? path + ".html" : null;
    if (key && FILES[key]) return respond(request, path, FILES[key]);
    return respond(request, path, FILES["/404.html"], 404);
  },
};

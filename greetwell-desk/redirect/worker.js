// The app's first web address now points to its new one: every page, link and webhook goes to greetwell-desk
// with the same path and query (browsers keep the #part), so old links and bookmarks keep working.
const TARGET = "https://greetwell-desk.marlon615.workers.dev";
export default {
  fetch(req) {
    const u = new URL(req.url);
    // 308 keeps POST bodies (webhooks still arrive); 301 for pages.
    return new Response(null, { status: req.method === "GET" || req.method === "HEAD" ? 301 : 308, headers: { Location: TARGET + u.pathname + u.search, "Cache-Control": "no-store" } });
  },
};

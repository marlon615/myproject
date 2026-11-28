// Tests for the Nov 28 fixes: quotes kept between nights (so 3 separate leads can build up), the exact robots.txt
// reason in the log, and the read-only Scout summary used by the 6 a.m. Night Agent report.
// Run: node tests/fixes.test.cjs
let failed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  — ${detail}` : ""}`); if (!ok) failed++; };
const fakeKV = () => { const m = new Map(); return { m, get: async (k, t) => (m.has(k) ? (t === "json" ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, typeof v === "string" ? v : JSON.stringify(v)); }, delete: async (k) => { m.delete(k); }, list: async () => ({ keys: [...m.keys()].map((name) => ({ name })) }) }; };

(async () => {
  const P = await import("../src/pipeline.js");
  const I = await import("../src/scout-summary.js");
  const kv = fakeKV();
  const q = (n, url, date) => ({ id: `c${n}`, date, quote: `We still copy every delivery order into a spreadsheet by hand (${n})`, who: `poster ${n}`, where: "Hacker News", pays: "unknown", kind: "post", origin: "Hacker News", sources: [url] });

  // Night 1: two quotes about the same problem, not enough for an idea (needs 3 separate leads).
  const n1 = { id: "2026-11-29", startedAt: "2026-11-29T06:00:00.000Z", log: [], complaints: [q(1, "https://news.ycombinator.com/item?id=1", "2026-11-29"), q(2, "https://news.ycombinator.com/item?id=2", "2026-11-29")], problems: [], updates: [] };
  await P.savePool(kv, n1);
  const pool = JSON.parse(kv.m.get("evidence-pool"));
  check(pool.length === 2 && pool.every((c) => c.sources.length && c.date === "2026-11-29"), "quotes that didn't make an idea are kept for later nights", `${pool.length} kept`);

  // Night 2: one more quote. Merged with the kept ones, the grouping step now sees 3 separate leads.
  const n2 = { id: "2026-11-30", startedAt: "2026-11-30T06:00:00.000Z", log: [], complaints: [q(1, "https://news.ycombinator.com/item?id=3", "2026-11-30")] };
  const added = await P.mergePool(kv, n2);
  const urls = new Set(n2.complaints.flatMap((c) => c.sources));
  check(added === 2 && n2.complaints.length === 3 && urls.size === 3 && n2.complaints.filter((c) => c.carried).length === 2, "the next night groups kept quotes with its own: 3 separate leads, enough for an idea", `${n2.complaints.length} quotes, ${urls.size} links`);
  check(n2.log.some((l) => /Added 2 quotes kept from earlier nights/.test(l.msg)), "the report says how many kept quotes were added");

  // Once a kept quote is used in an idea, it leaves the pool; unused ones stay.
  n2.problems = [{ key: "p1", complaintIds: ["c1", "e1"] }]; n2.updates = [];
  await P.savePool(kv, n2);
  const pool2 = JSON.parse(kv.m.get("evidence-pool"));
  check(pool2.length === 1 && pool2[0].sources[0] === "https://news.ycombinator.com/item?id=2", "quotes used in an idea leave the pool; the rest stay", pool2.map((c) => c.sources[0]).join(", "));

  // Old quotes (over 21 days) and quotes already present tonight aren't added again.
  await kv.put("evidence-pool", JSON.stringify([q(9, "https://news.ycombinator.com/item?id=9", "2026-10-01"), q(3, "https://news.ycombinator.com/item?id=3", "2026-11-30")]));
  const n3 = { id: "2026-12-01", startedAt: "2026-12-01T06:00:00.000Z", log: [], complaints: [q(3, "https://news.ycombinator.com/item?id=3", "2026-12-01")] };
  check((await P.mergePool(kv, n3)) === 0, "quotes older than 21 days, or already found tonight, aren't added twice");

  // A night that didn't reach grouping keeps the pool as it was.
  await kv.put("evidence-pool", JSON.stringify(pool2));
  await P.savePool(kv, { id: "2026-12-02", complaints: [], problems: null });
  check(JSON.parse(kv.m.get("evidence-pool")).length === 1, "a night that stopped early doesn't wipe the kept quotes");

  // The Scout summary for the 6 a.m. report.
  const s0 = await I.scoutSummary(fakeKV(), "latest");
  check(s0.found === false && /No Scout report/.test(s0.why), "with no report saved, the summary says so plainly (never an empty answer)", s0.why);
  const kv2 = fakeKV();
  await kv2.put("index", JSON.stringify([{ id: "2026-11-30-test" }, { id: "2026-11-30" }]));
  await kv2.put("report:2026-11-30", JSON.stringify({ id: "2026-11-30", status: "done", texts: 180, sourcesNote: ["note"], dropped: [{ title: "x", why: "too broad" }],
    complaints: [{ quote: "q", who: "w", where: "Hacker News", pays: "unknown", sources: [{ url: "https://news.ycombinator.com/item?id=5" }] }],
    problems: [{ title: "Delivery order entry", buyer: "owners of bakeries with 2–10 delivery vans", product: "A phone app that…", price: 29, priceWhy: "Our estimate", total: 7.1, complaints: [{ quote: "q", who: "w", sources: [{ url: "https://news.ycombinator.com/item?id=5" }] }] }],
    log: [{ msg: "Fetched 180 new public texts" }] }));
  const s1 = await I.scoutSummary(kv2, "latest");
  check(s1.found && s1.id === "2026-11-30" && s1.ideas[0].buyer.startsWith("owners of bakeries") && s1.ideas[0].evidence[0].sources[0] === "https://news.ycombinator.com/item?id=5" && s1.texts === 180,
    "the summary gives the latest real night (test runs skipped): ideas with buyer, price and proof links", JSON.stringify(s1.ideas[0]).slice(0, 120));
  check(!JSON.stringify(s1).match(/passcode|session|auth/i), "the summary contains no passcode or session data");

  // The robots.txt reason is written to the log, once per site.
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (u) => (String(u).includes("blocked.example") ? new Response("User-agent: *\nDisallow: /\n", { status: 200 }) : new Response("nope", { status: 503 }));
  const st = { log: [] };
  const allow = P.__robotsAllowForTest;
  if (allow) {
    await allow(st, "https://blocked.example/api/x"); await allow(st, "https://blocked.example/api/y"); await allow(st, "https://down.example/api");
    check(st.log.filter((l) => /blocked\.example: its robots\.txt disallows "\/"/.test(l.msg)).length === 1 && st.log.some((l) => /down\.example: its robots\.txt couldn't be read \(the site answered 503\)/.test(l.msg)),
      "a robots.txt refusal is logged with the exact reason (disallowed, or the HTTP status), once per site", st.log.map((l) => l.msg).join(" | "));
  } else check(false, "robots check is reachable for tests");
  globalThis.fetch = origFetch;

  console.log(failed ? `\n${failed} check(s) failed` : "\nAll fix checks passed");
  process.exit(failed ? 1 : 0);
})();

import { getJSON } from "./util.js";
/** A night's Scout result, trimmed to what the 6 a.m. report needs. Never includes anything passcode-protected. */
export async function scoutSummary(kv, which) {
  const index = await getJSON(kv, "index", []);
  const id = which === "latest" ? (index.find((x) => !String(x.id).endsWith("-test"))?.id || null) : which;
  const r = id ? await getJSON(kv, `report:${id}`) : null;
  if (!r) return { id, found: false, why: id ? "No Scout report was saved for that night." : "No Scout report has been saved yet." };
  const src = (s) => (typeof s === "string" ? s : s?.url) || "";
  const ev = (c) => ({ quote: c.quote, who: c.who, where: c.where, pays: c.pays, sources: (c.sources || []).map(src).filter(Boolean).slice(0, 2) });
  return {
    id: r.id, found: true, status: r.status, stopped: r.stopped?.message || r.stopped || null, texts: r.texts, quotes: (r.complaints || []).length,
    notes: r.sourcesNote || [], dropped: r.dropped || [],
    ideas: (r.problems || []).slice(0, 5).map((p) => ({ title: p.title, buyer: p.buyer, product: p.product, price: p.price, priceWhy: p.priceWhy, score: p.total, evidence: (p.complaints || []).slice(0, 5).map(ev) })),
    updates: (r.updates || []).slice(0, 5).map((u) => ({ title: u.title, evidence: (u.complaints || []).slice(0, 3).map(ev) })),
    evidence: (r.complaints || []).slice(0, 15).map(ev),
    log: (r.log || []).slice(-25).map((l) => l.msg),
  };
}

// Website visits for the owner dashboard: how many people opened the FullChair website, the page they came in on,
// where they came from, and how many went on to start a free trial. Private and light: the visitor is a random number
// kept in their own browser, no cookies, no IP address stored, nothing from other companies.
import { ownerToday } from './billing.js';
import { addDays, monthStart, weekStart } from './time.js';
import { clientIp, rateLimit } from './auth.js';
import { json, nowMs, sha256Hex } from './util.js';

const PAGES = { '/': 'Home page', '/#signup': 'Sign-up form', '/#login': 'Log in', '/terms': 'Terms', '/privacy': 'Privacy' };
const BOTS = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|pingdom|monitor|curl|wget|python|node-fetch/i;

export function pageName(p) { return PAGES[p] || p; }

const SITES = {
  direct: 'Typed or shared link', google: 'Google', 'instagram.com': 'Instagram', instagram: 'Instagram', ig: 'Instagram',
  'facebook.com': 'Facebook', facebook: 'Facebook', fb: 'Facebook', whatsapp: 'WhatsApp', 'wa.me': 'WhatsApp', 'x.com': 'X',
  'twitter.com': 'X', 'tiktok.com': 'TikTok', tiktok: 'TikTok', 'youtube.com': 'YouTube', youtube: 'YouTube', 'linkedin.com': 'LinkedIn',
  'bing.com': 'Bing', 'duckduckgo.com': 'DuckDuckGo', email: 'Email', 'mail.google.com': 'Email',
};
/** A friendly name for a source, like Instagram for instagram.com. */
export function sourceName(s) { return SITES[s] || s; }

/** Turn a referrer or a ?utm_source into a short source name, like instagram.com or whatsapp. */
export function sourceOf(ref, src, ownHost) {
  const tag = String(src || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40);
  if (tag) return tag;
  try {
    const host = new URL(String(ref || '')).hostname.toLowerCase();
    if (!host || host === ownHost) return 'direct';
    const h = host.replace(/^(www|m|l|lm|mobile|web)\./, '');
    if (h === 't.co') return 'x.com';
    if (/(^|\.)google\./.test(h)) return 'google';
    return h.slice(0, 60);
  } catch {
    return 'direct';
  }
}

export async function recordVisit(ctx) {
  const { env, request, url } = ctx;
  const ok = json({ ok: true });
  if (BOTS.test(request.headers.get('user-agent') || '')) return ok;
  let b;
  try { b = await request.json(); } catch { return ok; }
  const visitor = String(b?.v || '');
  if (!/^[a-z0-9-]{16,64}$/i.test(visitor)) return ok;
  let page = String(b.page || '/').replace(/\/+$/, '') || '/';
  if (page === '/' && ['#signup', '#login'].includes(b.hash)) page += b.hash;
  if (!PAGES[page]) return ok;
  if (!(await rateLimit(env, `visit:${(await sha256Hex(`fc-visit:${clientIp(request)}`)).slice(0, 24)}`, 120, 3600000))) return ok;
  const source = sourceOf(b.ref, b.src, url.hostname);
  await env.DB.prepare(`INSERT INTO site_visits (visitor, day, entry_page, source, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(visitor, day) DO UPDATE SET pages = pages + 1`).bind(visitor, ownerToday(env), page, source, nowMs(env)).run();
  return ok;
}

/** Visitor numbers for today, this week (from Monday) and this month, plus entry pages, sources and the last 14 days. */
export async function visitStats(env) {
  const today = ownerToday(env);
  const wk = weekStart(today), mo = monthStart(today), d14 = addDays(today, -13);
  const from = [wk, mo, d14].sort()[0];
  const { results } = await env.DB.prepare(`SELECT v.visitor, v.day, v.entry_page, v.source,
      EXISTS (SELECT 1 FROM workers w WHERE w.signup_visitor = v.visitor) AS trial
    FROM site_visits v WHERE v.day >= ? ORDER BY v.day`).bind(from).all();
  const range = (start) => {
    const people = new Map();
    for (const r of results) if (r.day >= start && !people.has(r.visitor)) people.set(r.visitor, r);
    const list = [...people.values()];
    return { visitors: list.length, trials: list.filter((r) => r.trial).length, list };
  };
  const group = (list, key, name = (x) => x) => {
    const m = new Map();
    for (const r of list) {
      const k = name(r[key]);
      const g = m.get(k) || { name: k, visitors: 0, trials: 0 };
      g.visitors++; if (r.trial) g.trials++;
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.visitors - a.visitors).slice(0, 8);
  };
  const t = range(today), w = range(wk), m = range(mo);
  const days = Array.from({ length: 14 }, (_, i) => addDays(d14, i)).map((day) => ({
    day, visitors: new Set(results.filter((r) => r.day === day).map((r) => r.visitor)).size,
  }));
  return {
    today: { visitors: t.visitors, trials: t.trials },
    week: { visitors: w.visitors, trials: w.trials, from: wk },
    month: { visitors: m.visitors, trials: m.trials, from: mo },
    entry_pages: group(m.list, 'entry_page', pageName),
    sources: group(m.list, 'source', sourceName),
    days,
  };
}

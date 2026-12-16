// The Marlon Tow website (M. D. Williams Enterprise): the sales pages, free-trial sign-up with PayPal monthly
// payments, the PayPal webhook, and Marlon's private owner page. Its own Worker and its own database.
import {
  HttpError, bad, json, nowMs, randomId, randomToken, sha256Hex, timingSafeEqual, readJson, str, emailParam, clientIp,
  rateLimit, dateIn, addDays, PLANS, planById, getSetting, setSetting, siteUrl,
} from './util.js';
import { paypalSettings, connect, createSubscription, getSubscription, getSale, subStatus, ppMessage } from './paypal.js';
import { createAppAccount, appCountries, setAppPlan, markAppPaid, appOverview } from './app.js';

const PAGES = {
  '/': '/index.html', '/start': '/start.html', '/pay': '/pay.html', '/terms': '/terms.html', '/privacy': '/privacy.html', '/owner': '/owner.html',
  // Search pages (scripts/seo-pages.cjs).
  '/towing-software': '/towing-software.html', '/tow-truck-app': '/tow-truck-app.html', '/towing-invoice': '/towing-invoice.html',
  '/impound-yard-management': '/impound-yard-management.html', '/towing-software-jamaica': '/towing-software-jamaica.html',
};
const OWNER_COOKIE = 'mts_owner';
const OWNER_SESSION_MS = 12 * 3600000;

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: https://i.ytimg.com",
  "media-src 'self' https:", "frame-src https://www.youtube-nocookie.com https://player.vimeo.com", "connect-src 'self'",
  "font-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

function secure(res, { page = false } = {}) {
  const h = new Headers(res.headers);
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'strict-origin-when-cross-origin');
  h.set('strict-transport-security', 'max-age=31536000');
  h.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  if (page) {
    h.set('content-security-policy', CSP);
    h.set('x-frame-options', 'DENY');
  }
  return new Response(res.body, { status: res.status, headers: h });
}

export async function handleFetch(request, env, exec) {
  const url = new URL(request.url);
  try {
    if (url.pathname.startsWith('/api/')) return secure(await api(request, env, exec, url));
    let path = url.pathname.replace(/\/+$/, '') || '/';
    if (path.endsWith('.html')) {
      const clean = path === '/index.html' ? '/' : path.slice(0, -5);
      if (PAGES[clean]) return Response.redirect(url.origin + clean + url.search, 301);
    }
    const file = PAGES[path] || path;
    if (!env.ASSETS) return secure(new Response('Not found', { status: 404 }));
    const res = await env.ASSETS.fetch(new Request(url.origin + file, request));
    if (res.status === 404) {
      const nf = await env.ASSETS.fetch(new Request(url.origin + '/404.html'));
      return secure(new Response(nf.body, { status: 404, headers: nf.headers }), { page: true });
    }
    return secure(res, { page: !!PAGES[path] || file.endsWith('.html') });
  } catch (e) {
    if (e instanceof HttpError) return secure(json({ error: e.message, code: e.code }, e.status));
    console.error('server error', e && e.stack ? e.stack : e);
    return secure(json({ error: 'Something went wrong. Please try again.', code: 'server' }, 500));
  }
}

async function api(request, env, exec, url) {
  const m = request.method;
  const p = url.pathname;
  // Calls that change data must come from our own pages (PayPal's webhook comes from PayPal and is read back from PayPal).
  if (m !== 'GET' && m !== 'HEAD' && p !== '/api/paypal/webhook') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && origin !== siteUrl(env, request)) throw new HttpError(403, 'Cross-site request refused', 'origin');
  }
  if (m === 'GET' && p === '/api/config') return config(env);
  if (m === 'GET' && p === '/api/countries') return countries(env);
  if (m === 'POST' && p === '/api/signup') return signup(request, env);
  if (m === 'POST' && p === '/api/pay/start') return payStart(request, env);
  if (m === 'POST' && p === '/api/pay/confirm') return payConfirm(request, env);
  if (m === 'POST' && p === '/api/pay/find') return payFind(request, env);
  if (m === 'POST' && p === '/api/pay/status') return payStatus(request, env);
  if (m === 'POST' && p === '/api/paypal/webhook') return webhook(request, env, exec);
  if (m === 'POST' && p === '/api/owner/login') return ownerLogin(request, env);
  if (p.startsWith('/api/owner/')) {
    await ownerOnly(request, env);
    if (m === 'POST' && p === '/api/owner/logout') return ownerLogout(request, env);
    if (m === 'GET' && p === '/api/owner/overview') return ownerOverview(request, env);
    if (m === 'POST' && p === '/api/owner/paypal') return ownerPaypal(request, env);
    if (m === 'POST' && p === '/api/owner/paypal/off') return ownerPaypalOff(env);
    if (m === 'POST' && p === '/api/owner/video') return ownerVideo(request, env);
    const retry = /^\/api\/owner\/signups\/([a-z0-9]{8,40})\/retry$/.exec(p);
    if (m === 'POST' && retry) return ownerRetry(env, retry[1]);
  }
  throw new HttpError(404, 'Not found', 'not_found');
}

// ---------- public ----------

/** A demo video link the owner pasted: YouTube, Vimeo or an .mp4 file. Anything else is ignored. */
export function videoFrom(link) {
  if (!link) return null;
  let u;
  try { u = new URL(link, 'https://x.invalid'); } catch { return null; }
  if (u.origin === 'https://x.invalid') return /^\/media\/[\w.-]+\.(mp4|webm)$/.test(u.pathname) ? { kind: 'file', src: u.pathname } : null;
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^www\.|^m\./, '');
  let yt = null;
  if (host === 'youtu.be') yt = u.pathname.slice(1);
  else if (host === 'youtube.com') yt = u.searchParams.get('v') || (u.pathname.match(/^\/(shorts|embed|live)\/([\w-]+)/) || [])[2];
  if (yt && /^[\w-]{6,20}$/.test(yt)) return { kind: 'youtube', src: `https://www.youtube-nocookie.com/embed/${yt}?rel=0&modestbranding=1&playsinline=1` };
  if (host === 'vimeo.com' && /^\/\d{5,12}$/.test(u.pathname)) return { kind: 'vimeo', src: `https://player.vimeo.com/video${u.pathname}` };
  if (/\.(mp4|webm)$/i.test(u.pathname)) return { kind: 'file', src: u.href };
  return null;
}

async function config(env) {
  const [s, video] = await Promise.all([paypalSettings(env), getSetting(env, 'demo_video')]);
  return json({
    plans: PLANS.map(({ id, name, price_cents, trucks }) => ({ id, name, price_cents, trucks })),
    trial_days: Number(env.TRIAL_DAYS || 14),
    paypal: !!s,
    video: videoFrom(video),
    app_url: (env.APP_URL || '').replace(/\/+$/, ''),
  });
}

async function countries(env) {
  const data = await appCountries(env);
  if (!data) throw new HttpError(502, 'Countries could not be loaded', 'app_down');
  return json(data, 200, { 'cache-control': 'public, max-age=3600' });
}

async function signup(request, env) {
  const ip = clientIp(request);
  if (!(await rateLimit(env, 'signup:' + ip, 8, 3600000))) throw new HttpError(429, 'Too many sign-ups from here. Try again in an hour.', 'rate');
  const b = await readJson(request);
  const plan = planById(b.plan);
  if (!plan) throw bad('Pick a plan');
  const company = str(b.company_name, { field: 'Company name', required: true, max: 100 });
  const name = str(b.name, { field: 'Your name', required: true, max: 80 });
  const email = emailParam(b.email);
  const phone = str(b.phone, { field: 'Phone', max: 30 });
  const country = String(b.country || 'US').toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw bad('Pick your country');
  const password = typeof b.password === 'string' ? b.password : '';
  if (password.length < 8) throw bad('Password must be at least 8 characters');
  if (password.length > 200) throw bad('Password is too long');
  if (await env.DB.prepare('SELECT 1 FROM signups WHERE email = ?').bind(email).first()) {
    throw new HttpError(409, 'That email already has a Marlon Tow account. Log in instead.', 'email_taken');
  }
  const companyId = await createAppAccount(env, { company_name: company, name, email, password, country, phone }, ip);
  const now = nowMs(env);
  const id = randomId();
  const trialEnds = addDays(dateIn('America/New_York', now), Number(env.TRIAL_DAYS || 14));
  await env.DB.prepare(`INSERT INTO signups (id, company_name, contact_name, email, phone, country, plan, app_company_id, trial_ends, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, company, name, email, phone, country, plan.id, companyId, trialEnds, now, now).run();
  if (await setAppPlan(env, companyId, plan.id).catch(() => false)) {
    await env.DB.prepare('UPDATE signups SET plan_in_app = 1 WHERE id = ?').bind(id).run();
  }
  return json({ ok: true, signup_id: id, trial_ends: trialEnds, paypal: !!(await paypalSettings(env)) }, 201);
}

async function signupById(env, id) {
  if (typeof id !== 'string' || !/^[a-z0-9]{8,40}$/.test(id)) throw bad('This sign-up link is not valid');
  const row = await env.DB.prepare('SELECT * FROM signups WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'This sign-up was not found', 'not_found');
  return row;
}

function publicSignup(row) {
  const plan = planById(row.plan);
  return { id: row.id, plan: row.plan, plan_name: plan?.name, price_cents: plan?.price_cents, trial_ends: row.trial_ends, sub_status: row.sub_status, email: row.email };
}

async function payStart(request, env) {
  if (!(await rateLimit(env, 'pay:' + clientIp(request), 30, 3600000))) throw new HttpError(429, 'Too many tries. Wait a while and try again.', 'rate');
  const b = await readJson(request);
  const row = await signupById(env, b.signup_id);
  if (row.sub_status === 'active') return json({ ok: true, already: true, signup: publicSignup(row) });
  const s = await paypalSettings(env);
  if (!s) throw new HttpError(409, 'Online payment is not switched on yet. Your free trial has started; we will send you the payment link before it ends.', 'paypal_off');
  const sub = await createSubscription(env, s, row, siteUrl(env, request));
  await env.DB.prepare("UPDATE signups SET paypal_sub_id = ?, sub_status = 'pending', updated_at = ? WHERE id = ?").bind(sub.id, nowMs(env), row.id).run();
  return json({ ok: true, approve_url: sub.approve });
}

/** Back from PayPal: read the subscription from PayPal itself before calling it set up. */
async function payConfirm(request, env) {
  const b = await readJson(request);
  const row = await signupById(env, b.signup_id);
  const subId = String(b.subscription_id || row.paypal_sub_id || '');
  if (!/^I-[A-Z0-9]{6,30}$/.test(subId)) throw bad('PayPal did not send back a subscription');
  const s = await paypalSettings(env);
  if (!s) throw new HttpError(409, 'Online payment is not switched on', 'paypal_off');
  const r = await getSubscription(env, s, subId);
  if (!r.ok) throw new HttpError(502, 'PayPal could not be checked just now: ' + ppMessage(r), 'paypal_check');
  if (r.data.custom_id !== row.id || r.data.plan_id !== s.plans[row.plan]) throw new HttpError(400, 'That PayPal subscription is not for this sign-up', 'paypal_mismatch');
  const status = subStatus(r.data.status);
  await env.DB.prepare('UPDATE signups SET paypal_sub_id = ?, sub_status = ?, next_billing_at = ?, updated_at = ? WHERE id = ?')
    .bind(subId, status, r.data.billing_info?.next_billing_time || null, nowMs(env), row.id).run();
  return json({ ok: true, active: status === 'active', signup: publicSignup({ ...row, sub_status: status }) });
}

async function payStatus(request, env) {
  const b = await readJson(request);
  const row = await signupById(env, b.signup_id);
  return json({ ok: true, signup: publicSignup(row), paypal: !!(await paypalSettings(env)) });
}

/** "Set up payment" later: find a sign-up by its email. */
async function payFind(request, env) {
  if (!(await rateLimit(env, 'find:' + clientIp(request), 10, 3600000))) throw new HttpError(429, 'Too many tries. Wait an hour and try again.', 'rate');
  const b = await readJson(request);
  const email = emailParam(b.email);
  const row = await env.DB.prepare('SELECT * FROM signups WHERE email = ?').bind(email).first();
  if (!row) throw new HttpError(404, 'No Marlon Tow sign-up was found with that email.', 'not_found');
  return json({ ok: true, signup: publicSignup(row), paypal: !!(await paypalSettings(env)) });
}

// ---------- PayPal webhook ----------

async function webhook(request, env, exec) {
  let event;
  try { event = JSON.parse(await request.text()); } catch { return json({ ok: true, ignored: 'not json' }); }
  const s = await paypalSettings(env);
  if (!s || !event || typeof event !== 'object') return json({ ok: true, ignored: 'paypal off' });
  const type = String(event.event_type || '');
  const res = event.resource || {};
  if (type === 'PAYMENT.SALE.COMPLETED') {
    if (typeof res.id !== 'string' || !/^[A-Z0-9]{6,40}$/.test(res.id)) return json({ ok: true, ignored: 'no sale id' });
    const known = await env.DB.prepare('SELECT 1 FROM payments WHERE id = ?').bind(res.id).first();
    if (known) return json({ ok: true, duplicate: true });
    const sale = await getSale(env, s, res.id);
    if (!sale.ok) throw new HttpError(502, 'PayPal sale could not be read', 'paypal_check'); // PayPal retries later
    if (sale.data.state !== 'completed' || !sale.data.billing_agreement_id) return json({ ok: true, ignored: 'not a completed subscription payment' });
    const row = await env.DB.prepare('SELECT * FROM signups WHERE paypal_sub_id = ?').bind(sale.data.billing_agreement_id).first();
    if (!row) return json({ ok: true, ignored: 'unknown subscription' });
    const cents = Math.round(Number(sale.data.amount?.total || 0) * 100);
    const currency = String(sale.data.amount?.currency || 'USD');
    const now = nowMs(env);
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO payments (id, signup_id, amount_cents, currency, paid_at) VALUES (?, ?, ?, ?, ?)').bind(res.id, row.id, cents, currency, now),
      env.DB.prepare("UPDATE signups SET last_paid_at = ?, paid_total_cents = paid_total_cents + ?, sub_status = 'active', updated_at = ? WHERE id = ?").bind(now, cents, now, row.id),
    ]);
    if (row.app_company_id && (await markAppPaid(env, row.app_company_id, cents, `PayPal ${res.id}`).catch(() => false))) {
      await env.DB.prepare('UPDATE payments SET marked_in_app = 1 WHERE id = ?').bind(res.id).run();
    }
    return json({ ok: true });
  }
  if (type.startsWith('BILLING.SUBSCRIPTION.')) {
    if (typeof res.id !== 'string' || !/^I-[A-Z0-9]{6,30}$/.test(res.id)) return json({ ok: true, ignored: 'no subscription id' });
    const sub = await getSubscription(env, s, res.id);
    if (!sub.ok) throw new HttpError(502, 'PayPal subscription could not be read', 'paypal_check');
    const row = await env.DB.prepare('SELECT * FROM signups WHERE paypal_sub_id = ? OR id = ?').bind(res.id, String(sub.data.custom_id || '')).first();
    if (!row) return json({ ok: true, ignored: 'unknown subscription' });
    await env.DB.prepare('UPDATE signups SET paypal_sub_id = ?, sub_status = ?, next_billing_at = ?, updated_at = ? WHERE id = ?')
      .bind(res.id, subStatus(sub.data.status), sub.data.billing_info?.next_billing_time || null, nowMs(env), row.id).run();
    return json({ ok: true });
  }
  return json({ ok: true, ignored: type });
}

// ---------- owner ----------

function cookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}

async function ownerLogin(request, env) {
  if (!(await rateLimit(env, 'owner:' + clientIp(request), 10, 900000))) throw new HttpError(429, 'Too many tries. Wait 15 minutes.', 'rate');
  const key = env.OWNER_KEY || '';
  if (key.length < 16) throw new HttpError(503, 'The owner key is not set up yet', 'no_key');
  const b = await readJson(request);
  if (!timingSafeEqual(String(b.key || ''), key)) throw new HttpError(401, 'Wrong key', 'bad_key');
  const token = randomToken();
  await env.DB.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').bind(await sha256Hex(token), nowMs(env) + OWNER_SESSION_MS).run();
  return json({ ok: true }, 200, { 'set-cookie': `${OWNER_COOKIE}=${token}; Path=/; Max-Age=${OWNER_SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Strict` });
}

async function ownerOnly(request, env) {
  const token = cookie(request, OWNER_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new HttpError(401, 'Owner login needed', 'owner_login');
  const row = await env.DB.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).first();
  if (!row || row.expires_at < nowMs(env)) throw new HttpError(401, 'Owner login needed', 'owner_login');
}

async function ownerLogout(request, env) {
  const token = cookie(request, OWNER_COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  return json({ ok: true }, 200, { 'set-cookie': `${OWNER_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
}

/** Where each sign-up stands, in plain words for the owner page. */
export function standing(row, today) {
  if (['cancelled', 'suspended', 'expired'].includes(row.sub_status)) return 'stopped';
  if (row.sub_status === 'active' && row.last_paid_at) return 'paying';
  if (row.trial_ends >= today) return row.sub_status === 'active' ? 'trial_paypal' : 'trial';
  return row.sub_status === 'active' ? 'paying' : 'not_paying';
}

async function ownerOverview(request, env) {
  const now = nowMs(env);
  const today = dateIn(env.OWNER_TIMEZONE || 'America/Jamaica', now);
  const monthStart = Date.parse(today.slice(0, 8) + '01T00:00:00Z');
  const [rows, month, s, video, app] = await Promise.all([
    env.DB.prepare('SELECT * FROM signups ORDER BY created_at DESC').all(),
    env.DB.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM payments WHERE paid_at >= ?').bind(monthStart).first(),
    paypalSettings(env),
    getSetting(env, 'demo_video'),
    appOverview(env).catch(() => null),
  ]);
  const appById = new Map((app?.companies || []).map((c) => [c.id, c]));
  const list = rows.results.map((r) => {
    const plan = planById(r.plan);
    const a = appById.get(r.app_company_id);
    return {
      id: r.id, company_name: r.company_name, contact_name: r.contact_name, email: r.email, phone: r.phone, country: r.country,
      plan: r.plan, plan_name: plan?.name, price_cents: plan?.price_cents, trial_ends: r.trial_ends, sub_status: r.sub_status,
      standing: standing(r, today), next_billing_at: r.next_billing_at, last_paid_at: r.last_paid_at, paid_total_cents: r.paid_total_cents,
      created_at: r.created_at, plan_in_app: !!r.plan_in_app, has_paypal: !!r.paypal_sub_id,
      app: a ? { access: a.access, trucks: a.trucks, people: a.people, jobs_30d: a.jobs_30d, last_active_at: a.last_active_at } : null,
    };
  });
  const by = (k) => list.filter((c) => c.standing === k).length;
  const unmarked = await env.DB.prepare('SELECT COUNT(*) AS n FROM payments WHERE marked_in_app = 0').first();
  return json({
    today,
    totals: {
      signups: list.length,
      trial: by('trial') + by('trial_paypal'),
      trial_paypal: by('trial_paypal'),
      paying: by('paying'),
      not_paying: by('not_paying') + by('stopped'),
      monthly_cents: list.filter((c) => c.standing === 'paying').reduce((t, c) => t + (c.price_cents || 0), 0),
      collected_month_cents: month.total,
      collected_all_cents: list.reduce((t, c) => t + c.paid_total_cents, 0),
      plans: Object.fromEntries(PLANS.map((p) => [p.id, list.filter((c) => c.plan === p.id).length])),
    },
    signups: list,
    paypal: s ? { connected: true, mode: s.mode, client_id_end: s.client_id.slice(-6), webhook: !!s.webhook_id, connected_at: s.connected_at } : { connected: false },
    app_link: app !== null,
    app_owner_url: (env.APP_URL || '').replace(/\/+$/, '') + '/owner',
    unmarked_payments: unmarked.n,
    video_link: video,
  });
}

async function ownerPaypal(request, env) {
  const b = await readJson(request);
  const client_id = str(b.client_id, { field: 'Client ID', required: true, max: 200 });
  const secret = str(b.secret, { field: 'Secret', required: true, max: 200 });
  const mode = b.mode === 'sandbox' ? 'sandbox' : 'live';
  if (!/^[\w-]{20,200}$/.test(client_id) || !/^[\w-]{20,200}$/.test(secret)) throw bad('That does not look like a PayPal Client ID and Secret');
  const s = await connect(env, { client_id, secret, mode }, siteUrl(env, request));
  return json({ ok: true, mode: s.mode, webhook: !!s.webhook_id });
}

async function ownerPaypalOff(env) {
  await setSetting(env, 'paypal', null);
  return json({ ok: true });
}

async function ownerVideo(request, env) {
  const b = await readJson(request);
  const link = str(b.link, { field: 'Video link', max: 500 });
  if (link && !videoFrom(link)) throw bad('Paste a YouTube or Vimeo link, or a link to an .mp4 file');
  await setSetting(env, 'demo_video', link);
  return json({ ok: true, video: videoFrom(link) });
}

/** Try again to put the plan and any PayPal payments into the app, for when the app could not be reached at the time. */
async function ownerRetry(env, id) {
  const row = await signupById(env, id);
  let plan = !!row.plan_in_app;
  if (!plan && row.app_company_id && (await setAppPlan(env, row.app_company_id, row.plan).catch(() => false))) {
    plan = true;
    await env.DB.prepare('UPDATE signups SET plan_in_app = 1 WHERE id = ?').bind(row.id).run();
  }
  const pending = (await env.DB.prepare('SELECT * FROM payments WHERE signup_id = ? AND marked_in_app = 0 ORDER BY paid_at').bind(row.id).all()).results;
  let marked = 0;
  for (const p of pending) {
    if (row.app_company_id && (await markAppPaid(env, row.app_company_id, p.amount_cents, `PayPal ${p.id}`).catch(() => false))) {
      await env.DB.prepare('UPDATE payments SET marked_in_app = 1 WHERE id = ?').bind(p.id).run();
      marked++;
    }
  }
  return json({ ok: true, plan_in_app: plan, payments_marked: marked, payments_left: pending.length - marked });
}

async function scheduled(env) {
  const now = nowMs(env);
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
  await env.DB.prepare('DELETE FROM rate WHERE reset_at < ?').bind(now).run();
}

export default {
  fetch: (request, env, exec) => handleFetch(request, env, exec),
  scheduled: (event, env, exec) => exec.waitUntil(scheduled(env)),
};

// Talks to the Marlon Tow app through its own public and owner routes. The app's code is never changed by this site.
// In production env.APP is a service binding to the "marlon-tow" Worker (one Worker can't reliably fetch another
// Worker's workers.dev address). APP_OWNER_KEY is the app's own owner key, so the site can set a new company's plan and
// mark its PayPal payments paid, the same as Marlon would by hand on the app's owner dashboard.
import { HttpError } from './util.js';

function appOrigin(env) {
  return (env.APP_URL || 'https://marlon-tow.marlon615.workers.dev').replace(/\/+$/, '');
}

async function appFetch(env, method, path, { body, headers = {} } = {}) {
  const req = new Request(appOrigin(env) + path, {
    method,
    headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let res;
  try {
    res = env.APP ? await env.APP.fetch(req) : await fetch(req);
  } catch {
    throw new HttpError(502, 'The Marlon Tow app could not be reached. Try again in a minute.', 'app_down');
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, ok: res.ok, data, cookie: res.headers.get('set-cookie') };
}

/** Make the company and its boss login in the app. Returns the app's company id. */
export async function createAppAccount(env, { company_name, name, email, password, country, phone }, ip) {
  const r = await appFetch(env, 'POST', '/api/auth/signup', {
    body: { company_name, name, email, password, country, phone },
    headers: { 'cf-connecting-ip': ip },
  });
  if (r.ok && r.data?.company_id) return r.data.company_id;
  const msg = r.data?.error || r.data?.message;
  if (r.status === 409) throw new HttpError(409, 'That email already has a Marlon Tow account. Log in instead.', 'email_taken');
  if (r.status === 429) throw new HttpError(429, msg || 'Too many sign-ups from here. Try again in an hour.', 'rate');
  if (r.status === 400 && msg) throw new HttpError(400, msg, 'bad_request');
  throw new HttpError(502, 'The account could not be made just now. Try again in a minute.', 'app_error');
}

export async function appCountries(env) {
  const r = await appFetch(env, 'GET', '/api/countries');
  return r.ok ? r.data : null;
}

let ownerCookie = null; // the app owner session, kept for this Worker instance

async function ownerCall(env, method, path, body) {
  if (!env.APP_OWNER_KEY) return { ok: false, status: 0, data: null, skipped: true };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!ownerCookie) {
      const login = await appFetch(env, 'POST', '/api/owner/login', { body: { key: env.APP_OWNER_KEY } });
      if (!login.ok || !login.cookie) return { ok: false, status: login.status, data: login.data };
      ownerCookie = login.cookie.split(';')[0];
    }
    const r = await appFetch(env, method, path, { body, headers: { cookie: ownerCookie } });
    if (r.status === 401 || r.status === 403) { ownerCookie = null; continue; }
    return r;
  }
  return { ok: false, status: 401, data: null };
}

export const resetOwnerSession = () => { ownerCookie = null; };

/** Put the plan the customer picked on their company in the app. */
export async function setAppPlan(env, companyId, planId) {
  const r = await ownerCall(env, 'POST', `/api/owner/companies/${encodeURIComponent(companyId)}/plan`, { plan_id: planId });
  return r.ok;
}

/** Record one month paid in the app, so the company never gets paused while PayPal keeps paying. */
export async function markAppPaid(env, companyId, amountCents, note) {
  const r = await ownerCall(env, 'POST', `/api/owner/companies/${encodeURIComponent(companyId)}/paid`, {
    months: 1, amount_cents: amountCents, method: 'paypal', note,
  });
  return r.ok;
}

/** The app's owner overview, to show each sign-up's live state (trial, paid, paused) and how much they use it. */
export async function appOverview(env) {
  const r = await ownerCall(env, 'GET', '/api/owner/overview');
  return r.ok ? r.data : null;
}

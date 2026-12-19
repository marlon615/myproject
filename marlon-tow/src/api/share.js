// Job sharing for the phone app: nearby companies, offers sent to us, the tally, and our own sharing settings.
// Passing on, accepting, saying no and taking back go through /api/sync, so they also work with no signal.
import { nearby, offersFor, partners, jobPoint, cleanSharing, NEAR_KM, OFFER_TTL_MS } from '../lib/share.js';
import { json, nowMs, readJson, notFound } from '../lib/util.js';

/** Companies to pass a job to (or, with no job, near our base): the ones we owe first, then the nearest. */
export async function near({ env, url, company }) {
  const jobId = url.searchParams.get('job_id');
  let job = null;
  if (jobId) {
    job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ? AND company_id = ?').bind(jobId, company.id).first();
    if (!job) throw notFound('Job not found');
  }
  const from = jobPoint(job, company);
  return json({
    companies: await nearby(env, company, from, nowMs(env)),
    from: job && job.pickup_lat != null ? 'pickup' : 'base',
    share_on: !!company.share_on, has_base: company.base_lat != null,
    radius: company.unit === 'km' ? NEAR_KM : Math.round(NEAR_KM / 1.609344), unit: company.unit,
  });
}

export async function offers({ env, company }) {
  return json({ offers: await offersFor(env, company, nowMs(env)), ttl_ms: OFFER_TTL_MS });
}

export async function tally({ env, company }) {
  return json({
    partners: await partners(env, company),
    share_on: !!company.share_on, share_free: !!company.share_free, has_base: company.base_lat != null,
  });
}

export async function settings({ request, env, company }) {
  const set = cleanSharing(await readJson(request), company);
  const keys = Object.keys(set);
  if (keys.length) await env.DB.prepare(`UPDATE companies SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), company.id).run();
  const c = await env.DB.prepare('SELECT share_on, share_free, base_lat, base_lng FROM companies WHERE id = ?').bind(company.id).first();
  return json({ ok: true, share_on: !!c.share_on, share_free: !!c.share_free, has_base: c.base_lat != null });
}

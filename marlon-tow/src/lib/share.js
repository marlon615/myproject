// Job sharing: a busy (or too far) tow company passes a job to a nearby Marlon Tow company with one tap.
// Free: no money changes hands between companies. The company that takes the job tows it and bills the customer.
// A fair tally is kept between each pair of companies ("they sent you 3, you sent them 1") and the companies
// you owe a favour come first when you pass a job on. A nudge, not a bill.
import { localParts, straightDistance, vehicleName, jobNo, JOB_TYPES } from '../../public/shared/core.js';
import { accessState } from './access.js';
import { createJob, closeOpenSharesStmt } from './jobs.js';
import { HttpError, bad, notFound, nowMs, idParam, str } from './util.js';

export const OFFER_TTL_MS = 3 * 3600000; // an offer nobody took within 3 hours has run out
export const NEAR_KM = 150; // how far away a company can be and still count as nearby
export const MAX_LIST = 8;
const MAX_TARGETS = 10;
const REASONS = { busy: 'too busy', far: 'too far' };

// What travels with a passed job. The owner's name and phone go only to the company that takes it.
const DETAIL_FIELDS = [
  'type', 'plate', 'vehicle_desc', 'make', 'model', 'colour', 'vin', 'pickup_location', 'pickup_lat', 'pickup_lng',
  'officer_name', 'badge_no', 'police_station', 'reason', 'pound_name', 'pound_address',
  'crash_location', 'owner_name', 'owner_phone', 'insurance_company', 'claim_no', 'crash_details', 'taken_to',
];
const PRIVATE_FIELDS = ['owner_name', 'owner_phone', 'claim_no', 'vin'];

const forBoss = (user) => { if (user.role !== 'boss') throw new HttpError(403, 'Only the boss can pass on or take jobs', 'forbidden'); };
const where = (c) => (c.base_lat != null && c.base_lng != null ? { lat: c.base_lat, lng: c.base_lng } : null);
const round1 = (x) => Math.round(x * 10) / 10;

/** Jobs passed between this company and every other: { partnerId: { sent_me, i_sent } }. */
export async function tallyMap(env, companyId) {
  const rows = (await env.DB.prepare(`SELECT from_company_id AS f, taken_by_company_id AS t, COUNT(*) AS n FROM job_shares
    WHERE status = 'taken' AND (from_company_id = ? OR taken_by_company_id = ?) GROUP BY from_company_id, taken_by_company_id`)
    .bind(companyId, companyId).all()).results;
  const map = new Map();
  const get = (id) => { if (!map.has(id)) map.set(id, { sent_me: 0, i_sent: 0 }); return map.get(id); };
  for (const r of rows) {
    if (!r.t) continue;
    if (r.t === companyId) get(r.f).sent_me += r.n; else get(r.t).i_sent += r.n;
  }
  return map;
}

/** A tally line the way a person says it, e.g. "Ace sent you 3 jobs, you sent them 1". */
export function tallyText(name, t) {
  const jobs = (n) => `${n} job${n === 1 ? '' : 's'}`;
  if (!t || (!t.sent_me && !t.i_sent)) return `No jobs passed with ${name} yet`;
  return `${name} sent you ${jobs(t.sent_me)}, you sent them ${t.i_sent}`;
}

function usable(c, env, now) {
  const full = { ...c };
  return accessState(full, localParts(c.timezone || 'UTC', now).date, env).usable;
}

/**
 * Other Marlon Tow companies in job sharing that are free now, near `from`: the ones you owe a favour first
 * (most owed first), then the nearest. Each with its distance in this company's unit and the tally.
 */
export async function nearby(env, company, from, now) {
  if (!from) return [];
  const dLat = NEAR_KM / 111;
  const dLng = NEAR_KM / (111 * Math.max(0.2, Math.cos((from.lat * Math.PI) / 180)));
  const rows = (await env.DB.prepare(`SELECT id, name, phone, timezone, status, trial_ends, paid_until, base_lat, base_lng, share_free FROM companies
    WHERE share_on = 1 AND share_free = 1 AND status = 'active' AND id != ? AND base_lat BETWEEN ? AND ? AND base_lng BETWEEN ? AND ?`)
    .bind(company.id, from.lat - dLat, from.lat + dLat, from.lng - dLng, from.lng + dLng).all()).results;
  const tally = await tallyMap(env, company.id);
  const out = [];
  for (const c of rows) {
    const km = straightDistance(from, where(c), 'km');
    if (km == null || km > NEAR_KM || !usable(c, env, now)) continue;
    const t = tally.get(c.id) || { sent_me: 0, i_sent: 0 };
    out.push({
      id: c.id, name: c.name, phone: c.phone || null,
      distance: round1(company.unit === 'km' ? km : km / 1.609344), unit: company.unit, km,
      sent_me: t.sent_me, i_sent: t.i_sent, owe: Math.max(0, t.sent_me - t.i_sent),
    });
  }
  out.sort((a, b) => b.owe - a.owe || a.km - b.km || a.name.localeCompare(b.name));
  return out.slice(0, MAX_LIST).map(({ km, ...c }) => c);
}

/** Where to measure from for a job: its pickup GPS if the driver saved it, otherwise the company's base. */
export const jobPoint = (job, company) => (job && job.pickup_lat != null && job.pickup_lng != null ? { lat: job.pickup_lat, lng: job.pickup_lng } : where(company));


const expired = (s, now) => s.status === 'open' && now - s.created_at > OFFER_TTL_MS;

/** Pass a job on: offer it to one or more nearby companies. The first to accept gets it. */
export async function offer(env, company, user, d) {
  forBoss(user);
  const now = nowMs(env);
  const id = idParam(d.share_id, 'Offer id');
  const existing = await env.DB.prepare('SELECT * FROM job_shares WHERE id = ?').bind(id).first();
  if (existing) {
    if (existing.from_company_id !== company.id) throw bad('Offer id is taken');
    return existing;
  }
  if (!company.share_on) throw bad('Turn on job sharing first (More › Job sharing)', 'share_off');
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ? AND company_id = ?').bind(idParam(d.job_id, 'Job id'), company.id).first();
  if (!job) throw notFound('Job not found');
  if (job.status === 'passed') throw bad(`This job was already passed to ${job.passed_to || 'another company'}`);
  if (job.status !== 'towing') throw bad('Only a job that is not towed yet can be passed on');
  if (job.paid_minor > 0) throw bad('This job has a payment, so it stays with you');
  const to = [...new Set((Array.isArray(d.to) ? d.to : []).map(String))].filter((x) => x !== company.id).slice(0, MAX_TARGETS);
  if (!to.length) throw bad('Pick at least one company to pass it to');
  const marks = to.map(() => '?').join(', ');
  const ok = (await env.DB.prepare(`SELECT id FROM companies WHERE id IN (${marks}) AND share_on = 1 AND status = 'active'`).bind(...to).all()).results.map((r) => r.id);
  if (!ok.length) throw bad('Those companies are no longer taking passed jobs. Pick others.', 'no_targets');
  const details = {};
  for (const f of DETAIL_FIELDS) details[f] = job[f] ?? null;
  const reason = REASONS[d.reason] ? d.reason : null;
  await env.DB.batch([
    closeOpenSharesStmt(env, job.id),
    env.DB.prepare(`INSERT INTO job_shares (id, from_company_id, from_job_id, from_user, reason, details_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`).bind(id, company.id, job.id, user.name, reason, JSON.stringify(details), now),
    ...ok.map((cid) => env.DB.prepare('INSERT INTO job_share_targets (share_id, company_id) VALUES (?, ?)').bind(id, cid)),
    env.DB.prepare('INSERT INTO job_events (job_id, at, who, text) VALUES (?, ?, ?, ?)')
      .bind(job.id, now, user.name, `Offered to ${ok.length} nearby compan${ok.length === 1 ? 'y' : 'ies'}${reason ? ` (${REASONS[reason]})` : ''}`),
  ]);
  return env.DB.prepare('SELECT * FROM job_shares WHERE id = ?').bind(id).first();
}

/** Take back an offer nobody has accepted yet. */
export async function withdraw(env, company, user, d) {
  forBoss(user);
  const s = await env.DB.prepare('SELECT * FROM job_shares WHERE id = ? AND from_company_id = ?').bind(idParam(d.share_id, 'Offer id'), company.id).first();
  if (!s) throw notFound('Offer not found');
  if (s.status === 'taken') throw bad('Too late: another company already took this job');
  if (s.status === 'open') {
    const now = nowMs(env);
    await env.DB.batch([
      env.DB.prepare("UPDATE job_shares SET status = 'withdrawn' WHERE id = ? AND status = 'open'").bind(s.id),
      env.DB.prepare('INSERT INTO job_events (job_id, at, who, text) VALUES (?, ?, ?, ?)').bind(s.from_job_id, now, user.name, 'Offer taken back, the job stays with us'),
    ]);
  }
  return s;
}

async function targetRow(env, shareId, companyId) {
  return env.DB.prepare('SELECT * FROM job_share_targets WHERE share_id = ? AND company_id = ?').bind(shareId, companyId).first();
}

/** Say no thanks to an offer. */
export async function decline(env, company, user, d) {
  forBoss(user);
  const id = idParam(d.share_id, 'Offer id');
  const t = await targetRow(env, id, company.id);
  if (!t) throw notFound('Offer not found');
  if (!t.declined_at) await env.DB.prepare('UPDATE job_share_targets SET declined_at = ? WHERE share_id = ? AND company_id = ?').bind(nowMs(env), id, company.id).run();
  return { ok: true };
}

/**
 * Accept an offer: the first company to accept gets the job. A new job is made in this company with the vehicle and
 * pickup details and this company's own prices. The passing company's job is marked as passed and is not billed.
 * The new job's id is made on the phone, so a boss can accept with no signal and see the job at once.
 */
export async function accept(env, company, user, d) {
  forBoss(user);
  const now = nowMs(env);
  const id = idParam(d.share_id, 'Offer id');
  const jobId = idParam(d.job_id, 'Job id');
  const s = await env.DB.prepare('SELECT * FROM job_shares WHERE id = ?').bind(id).first();
  if (!s || !(await targetRow(env, id, company.id))) throw notFound('Offer not found');
  if (s.status === 'taken') {
    if (s.taken_by_company_id === company.id && s.taken_job_id === jobId) return env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(jobId).first();
    throw new HttpError(409, s.taken_by_company_id === company.id ? 'You already took this job' : 'Another company took this job first', 'taken');
  }
  const from = await env.DB.prepare('SELECT id, name FROM companies WHERE id = ?').bind(s.from_company_id).first();
  const fromName = from?.name || 'another company';
  if (s.status === 'withdrawn') throw new HttpError(409, `${fromName} took this job back`, 'withdrawn');
  if (expired(s, now)) throw new HttpError(409, 'This offer ran out (nobody took it within 3 hours)', 'expired');
  const theirs = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(s.from_job_id).first();
  if (!theirs || theirs.status !== 'towing' || theirs.paid_minor > 0) {
    await env.DB.prepare("UPDATE job_shares SET status = 'withdrawn' WHERE id = ? AND status = 'open'").bind(id).run();
    throw new HttpError(409, `${fromName} already dealt with this job`, 'withdrawn');
  }
  // First to accept wins: only one company can change the offer from open to taken.
  const won = await env.DB.prepare("UPDATE job_shares SET status = 'taken', taken_by_company_id = ?, taken_job_id = ?, taken_at = ? WHERE id = ? AND status = 'open' RETURNING id")
    .bind(company.id, jobId, now, id).first();
  if (!won) throw new HttpError(409, 'Another company took this job first', 'taken');
  let mine;
  try {
    const details = JSON.parse(s.details_json);
    mine = await createJob(env, company, user, { ...details, id: jobId, picked_up_at: now }, { sharedFrom: fromName });
  } catch (e) {
    await env.DB.prepare("UPDATE job_shares SET status = 'open', taken_by_company_id = NULL, taken_job_id = NULL, taken_at = NULL WHERE id = ?").bind(id).run();
    throw e;
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE jobs SET status = 'passed', closed = 1, passed_to = ?, updated_at = ? WHERE id = ? AND status = 'towing'").bind(company.name, now, theirs.id),
    env.DB.prepare('INSERT INTO job_events (job_id, at, who, text) VALUES (?, ?, ?, ?)')
      .bind(theirs.id, now, null, `Passed to ${company.name}. They tow it and bill the customer.`),
  ]);
  return mine;
}

/** Open offers sent to this company: newest first, without the owner's private details. */
export async function offersFor(env, company, now) {
  if (!company.share_on) return [];
  const rows = (await env.DB.prepare(`SELECT s.*, c.name AS from_name, c.phone AS from_phone, c.base_lat AS from_lat, c.base_lng AS from_lng FROM job_share_targets t
    JOIN job_shares s ON s.id = t.share_id JOIN companies c ON c.id = s.from_company_id
    WHERE t.company_id = ? AND t.declined_at IS NULL AND s.status = 'open' AND s.created_at > ? ORDER BY s.created_at DESC LIMIT 20`)
    .bind(company.id, now - OFFER_TTL_MS).all()).results;
  if (!rows.length) return [];
  const tally = await tallyMap(env, company.id);
  const me = where(company);
  return rows.map((s) => {
    const d = JSON.parse(s.details_json);
    const pub = { ...d };
    for (const f of PRIVATE_FIELDS) delete pub[f];
    const point = d.pickup_lat != null && d.pickup_lng != null ? { lat: d.pickup_lat, lng: d.pickup_lng } : (s.from_lat != null ? { lat: s.from_lat, lng: s.from_lng } : null);
    const km = straightDistance(me, point, 'km');
    const t = tally.get(s.from_company_id) || { sent_me: 0, i_sent: 0 };
    return {
      id: s.id, from_company_id: s.from_company_id, from_name: s.from_name, from_phone: s.from_phone, from_user: s.from_user,
      reason: s.reason, reason_text: REASONS[s.reason] || null, created_at: s.created_at, expires_at: s.created_at + OFFER_TTL_MS,
      details: pub, vehicle: vehicleName(d), type_label: JOB_TYPES[d.type],
      distance: km == null ? null : round1(company.unit === 'km' ? km : km / 1.609344), unit: company.unit,
      from_pickup: d.pickup_lat != null,
      sent_me: t.sent_me, i_sent: t.i_sent, they_owe: Math.max(0, t.i_sent - t.sent_me),
    };
  });
}

/** Where the last offer on a job stands, for the job page of the company that passed it. */
export async function shareState(env, jobId, now) {
  const s = await env.DB.prepare(`SELECT s.*, c.name AS taken_by_name FROM job_shares s LEFT JOIN companies c ON c.id = s.taken_by_company_id
    WHERE s.from_job_id = ? ORDER BY s.created_at DESC LIMIT 1`).bind(jobId).first();
  if (!s) return null;
  const t = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(CASE WHEN declined_at IS NOT NULL THEN 1 ELSE 0 END) AS declined FROM job_share_targets WHERE share_id = ?').bind(s.id).first();
  const status = expired(s, now) ? 'expired' : s.status === 'open' && t.n > 0 && t.declined === t.n ? 'declined' : s.status;
  return { id: s.id, status, sent_to: t.n, declined: t.declined || 0, created_at: s.created_at, expires_at: s.created_at + OFFER_TTL_MS, taken_by: s.taken_by_name || null, taken_at: s.taken_at };
}

/** Every company this one has passed jobs with, and the tally, the ones you owe first. */
export async function partners(env, company) {
  const tally = await tallyMap(env, company.id);
  if (!tally.size) return [];
  const ids = [...tally.keys()];
  const rows = (await env.DB.prepare(`SELECT id, name, phone FROM companies WHERE id IN (${ids.map(() => '?').join(', ')})`).bind(...ids).all()).results;
  const names = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => {
    const t = tally.get(id);
    const c = names.get(id) || { name: 'A company that left', phone: null };
    return { id, name: c.name, phone: c.phone, sent_me: t.sent_me, i_sent: t.i_sent, owe: t.sent_me - t.i_sent, text: tallyText(c.name, t) };
  }).sort((a, b) => b.owe - a.owe || a.name.localeCompare(b.name));
}

/** The company's own sharing settings: on or off, free or busy, and where it is based. */
export function cleanSharing(input, company) {
  const set = {};
  if (input.base_lat !== undefined || input.base_lng !== undefined) {
    const lat = Number(input.base_lat);
    const lng = Number(input.base_lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) throw bad('Location is not valid');
    set.base_lat = lat; set.base_lng = lng;
  }
  if (input.share_on !== undefined) {
    set.share_on = input.share_on ? 1 : 0;
    if (set.share_on && (set.base_lat ?? company.base_lat) == null) throw bad('Set where your company is based first, so nearby companies can be found', 'no_base');
  }
  if (input.share_free !== undefined) set.share_free = input.share_free ? 1 : 0;
  return set;
}

export { str, jobNo };

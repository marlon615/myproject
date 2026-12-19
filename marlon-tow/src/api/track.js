// Live truck tracking: while a driver has a job on the road, the phone sends where it is (queued with no signal),
// and the boss sees every truck on a map. Free OpenStreetMap map on the phone; no paid service.
import { json, nowMs, readJson, bad } from '../lib/util.js';
import { vehicleName } from '../../public/shared/core.js';

const KEEP_MS = 30 * 86400000; // points are kept 30 days
const MAX_POINTS = 300; // per send
const SEEN_MS = 12 * 3600000; // the map shows trucks seen in the last 12 hours
const TRAIL_MAX = 200; // points of today's trail per driver

const numOr = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

/** The phone sends the points it saved (newest last). Points that are too old, in the future or off the map are skipped. */
export async function send({ request, env, company, user }) {
  const b = await readJson(request);
  const pts = Array.isArray(b.points) ? b.points : null;
  if (!pts) throw bad('No points sent');
  if (pts.length > MAX_POINTS) throw bad(`Up to ${MAX_POINTS} points at a time`);
  const now = nowMs(env);
  // Only the company's own jobs and trucks are linked; anything else is kept as a bare point.
  const jobIds = [...new Set(pts.map((p) => p && p.job_id).filter((x) => typeof x === 'string' && x.length <= 64))];
  const mine = new Map();
  if (jobIds.length) {
    const rows = await env.DB.prepare(`SELECT id, truck_id FROM jobs WHERE company_id = ? AND id IN (${jobIds.map(() => '?').join(',')})`).bind(company.id, ...jobIds).all();
    for (const r of rows.results) mine.set(r.id, r.truck_id);
  }
  const stmts = [];
  let kept = 0;
  for (const p of pts) {
    if (!p || typeof p !== 'object') continue;
    const lat = numOr(p.lat, -90, 90);
    const lng = numOr(p.lng, -180, 180);
    const at = numOr(p.at, now - 24 * 3600000, now + 5 * 60000);
    if (lat === null || lng === null || at === null || (lat === 0 && lng === 0)) continue;
    const jobId = mine.has(p.job_id) ? p.job_id : null;
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO locations (company_id, user_id, job_id, truck_id, lat, lng, acc, speed, heading, at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(company.id, user.id, jobId, jobId ? mine.get(jobId) : null, lat, lng,
      numOr(p.acc, 0, 100000), numOr(p.speed, 0, 200), numOr(p.heading, 0, 360), Math.round(at), now));
    kept++;
  }
  stmts.push(env.DB.prepare('DELETE FROM locations WHERE company_id = ? AND at < ?').bind(company.id, now - KEEP_MS));
  await env.DB.batch(stmts);
  return json({ ok: true, kept, skipped: pts.length - kept });
}

/** Thin a trail to at most n points, keeping the first and last. */
function thin(points, n) {
  if (points.length <= n) return points;
  const step = (points.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => points[Math.round(i * step)]);
}

/** For the boss: the last place of every driver seen in the last 12 hours, their job on the road, and today's trail. */
export async function map({ env, company }) {
  const now = nowMs(env);
  const since = now - SEEN_MS;
  const last = (await env.DB.prepare(`SELECT l.*, u.name AS user_name, u.role AS role, t.name AS truck_name
      FROM locations l
      JOIN (SELECT user_id, MAX(at) AS m FROM locations WHERE company_id = ? AND at > ? GROUP BY user_id) x ON x.user_id = l.user_id AND x.m = l.at
      LEFT JOIN users u ON u.id = l.user_id LEFT JOIN trucks t ON t.id = l.truck_id
      WHERE l.company_id = ? ORDER BY l.at DESC`).bind(company.id, since, company.id).all()).results;
  const ids = last.map((l) => l.user_id);
  const trails = new Map(ids.map((id) => [id, []]));
  const jobs = new Map();
  if (ids.length) {
    const q = ids.map(() => '?').join(',');
    const pts = (await env.DB.prepare(`SELECT user_id, lat, lng, at FROM locations WHERE company_id = ? AND at > ? AND user_id IN (${q}) ORDER BY at`)
      .bind(company.id, since, ...ids).all()).results;
    for (const p of pts) trails.get(p.user_id)?.push([Math.round(p.lat * 1e5) / 1e5, Math.round(p.lng * 1e5) / 1e5, p.at]);
    const road = (await env.DB.prepare(`SELECT id, job_no, type, plate, make, model, colour, vehicle_desc, pickup_location, driver_id, created_by, picked_up_at
      FROM jobs WHERE company_id = ? AND status = 'towing' AND (driver_id IN (${q}) OR created_by IN (${q})) ORDER BY picked_up_at DESC`)
      .bind(company.id, ...ids, ...ids).all()).results;
    for (const j of road) {
      const who = ids.includes(j.driver_id) ? j.driver_id : j.created_by;
      if (!jobs.has(who)) jobs.set(who, { id: j.id, type: j.type, vehicle: vehicleName(j), pickup_location: j.pickup_location, picked_up_at: j.picked_up_at });
    }
  }
  return json({
    now,
    trucks: last.map((l) => ({
      user_id: l.user_id, name: l.user_name || 'Driver', role: l.role, truck_name: l.truck_name,
      lat: l.lat, lng: l.lng, acc: l.acc, speed: l.speed, heading: l.heading, at: l.at, mins_ago: Math.max(0, Math.round((now - l.at) / 60000)),
      job: jobs.get(l.user_id) || null,
      trail: thin(trails.get(l.user_id) || [], TRAIL_MAX),
    })),
  });
}

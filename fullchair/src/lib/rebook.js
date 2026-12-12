// Rebook nudges: regulars whose usual gap has passed and who have nothing booked.
import { addDays, localNow, zonedToUtc, daysBetween } from './time.js';
import { nowMs, waLink } from './util.js';

export function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'there';
}

export function rebookMessage(worker, client, serviceName, weeks, link) {
  return `Hi ${firstName(client.name)}, it's ${worker.business_name}. It's been ${weeks} weeks since your last ${serviceName.toLowerCase()}. Time for your next one? Pick a time that suits you here: ${link}`;
}

export async function rebookNudges(env, worker, baseUrl) {
  const now = nowMs(env);
  const today = localNow(worker.timezone, now).date;
  const { results: regulars } = await env.DB.prepare(`SELECT c.id, c.name, c.phone, c.last_nudged_at, COUNT(a.id) AS visits, MAX(a.date) AS last_date
    FROM clients c JOIN appointments a ON a.client_id = c.id AND a.status = 'done'
    WHERE c.worker_id = ? AND c.relation = 'client' AND c.phone IS NOT NULL
    GROUP BY c.id HAVING COUNT(a.id) >= ?`).bind(worker.id, worker.rebook_min_visits).all();
  if (!regulars.length) return [];

  const { results: future } = await env.DB.prepare(`SELECT DISTINCT client_id FROM appointments WHERE worker_id = ? AND date >= ? AND status = 'booked'`).bind(worker.id, today).all();
  const hasFuture = new Set(future.map((r) => r.client_id));

  const link = `${baseUrl}/b/${worker.slug}`;
  const out = [];
  for (const c of regulars) {
    if (hasFuture.has(c.id)) continue;
    const { results: svc } = await env.DB.prepare(`SELECT s.name, s.rebook_weeks, sv.rebook_weeks AS current_weeks FROM appointment_services s
      JOIN appointments a ON a.id = s.appointment_id
      LEFT JOIN services sv ON sv.id = s.service_id
      WHERE a.client_id = ? AND a.status = 'done' AND a.date = ? ORDER BY s.position`).bind(c.id, c.last_date).all();
    const withGap = svc.map((s) => ({ name: s.name, weeks: s.current_weeks ?? s.rebook_weeks })).filter((s) => s.weeks);
    if (!withGap.length) continue;
    const pick = withGap.sort((a, b) => a.weeks - b.weeks)[0];
    const dueDate = addDays(c.last_date, pick.weeks * 7);
    if (today < dueDate) continue;
    if (c.last_nudged_at && c.last_nudged_at >= zonedToUtc(worker.timezone, c.last_date, 0)) continue;
    const text = rebookMessage(worker, c, pick.name, pick.weeks, link);
    out.push({
      client_id: c.id, client_name: c.name, phone: c.phone, visits: c.visits, last_date: c.last_date,
      service: pick.name, weeks: pick.weeks, overdue_days: daysBetween(dueDate, today),
      message: text, wa_link: waLink(c.phone, text),
    });
  }
  return out.sort((a, b) => b.overdue_days - a.overdue_days);
}

export async function markNudged(env, workerId, clientId) {
  const r = await env.DB.prepare('UPDATE clients SET last_nudged_at = ? WHERE id = ? AND worker_id = ?').bind(nowMs(env), clientId, workerId).run();
  return r.meta.changes > 0;
}

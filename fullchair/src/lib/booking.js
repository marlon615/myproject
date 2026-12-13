// Bookings: loading a day's schedule, finding free times, creating bookings without double-booking.
import { computeSlots, withinWorkingTime } from './availability.js';
import { addDays, localNow, weekdayOf, zonedToUtc } from './time.js';
import { HttpError, bad, nowMs, randomId, randomToken } from './util.js';

export const ACTIVE_STATUSES = ['booked', 'arrived', 'done'];

export async function loadDay(env, workerId, date) {
  const wd = weekdayOf(date);
  const [hours, breaks, timeOff, appointments] = await Promise.all([
    env.DB.prepare('SELECT start_min, end_min FROM work_hours WHERE worker_id = ? AND weekday = ? ORDER BY start_min').bind(workerId, wd).all(),
    env.DB.prepare('SELECT start_min, end_min FROM breaks WHERE worker_id = ? AND weekday = ? ORDER BY start_min').bind(workerId, wd).all(),
    env.DB.prepare('SELECT start_min, end_min FROM time_off WHERE worker_id = ? AND date = ?').bind(workerId, date).all(),
    env.DB.prepare(`SELECT id, start_min, end_min FROM appointments WHERE worker_id = ? AND date = ? AND status IN ('booked','arrived','done') ORDER BY start_min`).bind(workerId, date).all(),
  ]);
  return { hours: hours.results, breaks: breaks.results, timeOff: timeOff.results, appointments: appointments.results };
}

/** Load services by id for a worker, in the order given. Throws if any is missing or switched off. */
export async function loadServices(env, workerId, ids, { includeInactive = false } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) throw bad('Pick at least one service');
  if (ids.length > 6) throw bad('Too many services in one booking');
  const unique = [...new Set(ids.map(String))];
  const placeholders = unique.map(() => '?').join(',');
  const { results } = await env.DB.prepare(`SELECT * FROM services WHERE worker_id = ? AND id IN (${placeholders})`).bind(workerId, ...unique).all();
  const byId = new Map(results.map((s) => [s.id, s]));
  const list = unique.map((id) => byId.get(id));
  if (list.some((s) => !s || (!includeInactive && !s.active))) throw bad('A chosen service is not available');
  return {
    services: list,
    duration: list.reduce((a, s) => a + s.duration_min, 0),
    price: list.reduce((a, s) => a + s.price_cents, 0),
  };
}

/** Earliest start minute allowed on a date for online booking. null = no limit, Infinity = closed. */
export function earliestFor(worker, date, nowMsValue) {
  const now = localNow(worker.timezone, nowMsValue);
  if (date < now.date) return Infinity;
  if (date > addDays(now.date, worker.booking_window_days)) return Infinity;
  const noticeAt = localNow(worker.timezone, nowMsValue + worker.min_notice_min * 60000);
  if (date < noticeAt.date) return Infinity;
  if (date === noticeAt.date) return noticeAt.minutes;
  return null;
}

export async function freeSlots(env, worker, date, duration) {
  const earliest = earliestFor(worker, date, nowMs(env));
  if (earliest === Infinity) return [];
  const day = await loadDay(env, worker.id, date);
  return computeSlots({ ...day, duration, buffer: worker.buffer_min, step: worker.slot_step_min, earliest });
}

/** Which of the next N days have at least one free slot. */
export async function openDays(env, worker, duration, days) {
  const today = localNow(worker.timezone, nowMs(env)).date;
  const count = Math.min(days ?? worker.booking_window_days, worker.booking_window_days) + 1;
  const out = [];
  for (let i = 0; i < count; i++) {
    const date = addDays(today, i);
    const slots = await freeSlots(env, worker, date, duration);
    out.push({ date, open: slots.length > 0, count: slots.length });
  }
  return out;
}

export async function findOrCreateClient(env, workerId, { name, phone = null, instagram_id = null, instagram_handle = null }) {
  let client = null;
  if (phone) client = await env.DB.prepare('SELECT * FROM clients WHERE worker_id = ? AND phone = ?').bind(workerId, phone).first();
  if (!client && instagram_id) client = await env.DB.prepare('SELECT * FROM clients WHERE worker_id = ? AND instagram_id = ?').bind(workerId, instagram_id).first();
  if (client) {
    const updates = [];
    const vals = [];
    if (phone && !client.phone) { updates.push('phone = ?'); vals.push(phone); }
    if (instagram_id && !client.instagram_id) { updates.push('instagram_id = ?'); vals.push(instagram_id); }
    if (instagram_handle && !client.instagram_handle) { updates.push('instagram_handle = ?'); vals.push(instagram_handle); }
    if (updates.length) {
      await env.DB.prepare(`UPDATE clients SET ${updates.join(', ')} WHERE id = ?`).bind(...vals, client.id).run();
      client = { ...client, phone: client.phone || phone, instagram_id: client.instagram_id || instagram_id };
    }
    return client;
  }
  const id = randomId();
  await env.DB.prepare('INSERT INTO clients (id, worker_id, name, phone, instagram_id, instagram_handle, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, workerId, name || 'Client', phone, instagram_id, instagram_handle, nowMs(env)).run();
  return env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first();
}

/** Delete a client that has no bookings and no conversation (used when their first booking fails). */
export async function removeIfUnused(env, clientId) {
  await env.DB.prepare(`DELETE FROM clients WHERE id = ? AND NOT EXISTS (SELECT 1 FROM appointments WHERE client_id = ?)
    AND NOT EXISTS (SELECT 1 FROM conversations WHERE client_id = ?)`).bind(clientId, clientId, clientId).run();
}

/**
 * Create a booking. The insert itself refuses to run if any other active booking overlaps
 * (buffer included), so two people can never take the same time, even at the same second.
 *
 * mode 'online' (booking link, AI): the start must be one of the free slots.
 * mode 'manual' (worker adds it): may be outside hours if force is set, but never over another client.
 */
export async function createBooking(env, worker, { clientId, serviceIds, date, start_min, source = 'link', note = '', mode = 'online', force = false }) {
  const { services, duration, price } = await loadServices(env, worker.id, serviceIds, { includeInactive: mode === 'manual' });
  if (!Number.isInteger(start_min) || start_min < 0 || start_min + duration > 1440) throw bad('That time does not fit in the day');
  const end_min = start_min + duration;

  if (mode === 'online') {
    const slots = await freeSlots(env, worker, date, duration);
    if (!slots.includes(start_min)) throw new HttpError(409, 'That time was just taken or is not available. Please pick another time.', 'slot_taken');
  } else if (!force) {
    const day = await loadDay(env, worker.id, date);
    if (!withinWorkingTime(day, start_min, end_min)) throw new HttpError(409, 'That time is outside your working hours or on a break.', 'outside_hours');
  }

  const id = randomId();
  const now = nowMs(env);
  const startAt = zonedToUtc(worker.timezone, date, start_min);
  const buffer = worker.buffer_min;
  const stmts = [
    env.DB.prepare(`INSERT INTO appointments (id, worker_id, client_id, date, start_min, end_min, start_at, total_cents, status, source, note, manage_token, created_at, updated_at, seen_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM appointments WHERE worker_id = ? AND date = ? AND status IN ('booked','arrived','done')
        AND start_min < ? AND end_min > ?
      )`).bind(id, worker.id, clientId, date, start_min, end_min, startAt, price, source, note || '', randomToken(16), now, now, source === 'manual' ? now : null,
      worker.id, date, end_min + buffer, start_min - buffer),
    ...services.map((s, i) => env.DB.prepare(`INSERT INTO appointment_services (appointment_id, service_id, name, duration_min, price_cents, rebook_weeks, position)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM appointments WHERE id = ?)`)
      .bind(id, s.id, s.name, s.duration_min, s.price_cents, s.rebook_weeks ?? null, i, id)),
  ];
  const results = await env.DB.batch(stmts);
  if (!results[0].meta.changes) throw new HttpError(409, 'That time overlaps another client. Please pick another time.', 'slot_taken');
  return getAppointment(env, worker.id, id);
}

export async function getAppointment(env, workerId, id) {
  const a = await env.DB.prepare(`SELECT a.*, c.name AS client_name, c.phone AS client_phone, c.instagram_handle AS client_instagram, c.relation AS client_relation
    FROM appointments a JOIN clients c ON c.id = a.client_id WHERE a.worker_id = ? AND a.id = ?`).bind(workerId, id).first();
  if (!a) return null;
  const { results } = await env.DB.prepare('SELECT service_id, name, duration_min, price_cents, rebook_weeks FROM appointment_services WHERE appointment_id = ? ORDER BY position').bind(id).all();
  return { ...a, services: results };
}

/** Attach services to a list of appointments in one query. */
export async function withServices(env, appts) {
  if (!appts.length) return appts;
  const ids = appts.map((a) => a.id);
  const out = new Map(ids.map((id) => [id, []]));
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT appointment_id, service_id, name, duration_min, price_cents FROM appointment_services WHERE appointment_id IN (${chunk.map(() => '?').join(',')}) ORDER BY position`).bind(...chunk).all();
    for (const r of results) out.get(r.appointment_id).push(r);
  }
  return appts.map((a) => ({ ...a, services: out.get(a.id) }));
}

export async function listAppointments(env, workerId, from, to) {
  const { results } = await env.DB.prepare(`SELECT a.*, c.name AS client_name, c.phone AS client_phone, c.instagram_handle AS client_instagram
    FROM appointments a JOIN clients c ON c.id = a.client_id
    WHERE a.worker_id = ? AND a.date >= ? AND a.date <= ? ORDER BY a.date, a.start_min`).bind(workerId, from, to).all();
  return withServices(env, results);
}

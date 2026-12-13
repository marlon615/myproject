// Public booking link (/b/:slug) and the client's own booking page (/c/:token). No login.
import { accessState } from '../lib/access.js';
import { clientIp, rateLimit } from '../lib/auth.js';
import { createBooking, findOrCreateClient, removeIfUnused, freeSlots, getAppointment, loadServices, openDays } from '../lib/booking.js';
import { addDays, fmtDate, fmtTime, localNow } from '../lib/time.js';
import { HttpError, APP_NAME, bad, notFound, json, readJson, str, int, dateParam, phoneParam, nowMs, cancelRuleText, mapsLink } from '../lib/util.js';
import { country, phoneExample } from '../../public/countries.js';
import { photoUrl } from './worker.js';
import { serviceNames } from '../lib/reminders.js';

const MAX_FUTURE_PER_PHONE = 3;

async function loadWorker(env, slug) {
  const w = await env.DB.prepare('SELECT * FROM workers WHERE slug = ?').bind(String(slug).toLowerCase()).first();
  if (!w) throw notFound('This booking link does not exist');
  return w;
}

function isOpen(env, w) {
  const today = localNow(w.timezone, nowMs(env)).date;
  return accessState(w, today, env).usable && !!w.accepting_bookings;
}

/** Services clients can book: only ones with a real price. A link with none is not live yet. */
async function pricedServices(env, w) {
  const { results } = await env.DB.prepare('SELECT id, name, duration_min, price_cents, description FROM services WHERE worker_id = ? AND active = 1 AND price_cents > 0 ORDER BY sort, created_at').bind(w.id).all();
  return results;
}

function serviceIdsParam(url) {
  return (url.searchParams.get('services') || '').split(',').map((s) => s.trim()).filter(Boolean);
}

export async function profile(ctx) {
  const { env, params } = ctx;
  const w = await loadWorker(env, params.slug);
  const open = isOpen(env, w);
  const c = country(w.country);
  const base = {
    slug: w.slug, business_name: w.business_name, trade: w.trade, trade_label: w.trade_label, bio: w.bio, location: w.location, instagram: w.instagram,
    map_url: mapsLink(w.location), photo_url: photoUrl(w.slug, w.photo_version),
    country: c.code, phone_example: phoneExample(c.code),
    currency: w.currency, timezone: w.timezone, open, contact_whatsapp: w.phone ? `https://wa.me/${w.phone}` : null,
    cancel_notice_hours: w.cancel_notice_hours, cancel_rule: cancelRuleText(w.cancel_notice_hours), booking_window_days: w.booking_window_days,
  };
  if (!open) return json({ worker: base, services: [] });
  const services = await pricedServices(env, w);
  // No priced services yet: the link is not live, so the page says booking opens soon.
  if (!services.length) return json({ worker: { ...base, open: false, not_ready: true }, services: [] });
  return json({ worker: base, services });
}

export async function days(ctx) {
  const { env, params, url } = ctx;
  const w = await loadWorker(env, params.slug);
  if (!isOpen(env, w)) return json({ days: [] });
  const { duration } = await loadServices(env, w.id, serviceIdsParam(url));
  return json({ duration, days: await openDays(env, w, duration) });
}

export async function slots(ctx) {
  const { env, params, url } = ctx;
  const w = await loadWorker(env, params.slug);
  const date = dateParam(url.searchParams.get('date'));
  if (!isOpen(env, w)) return json({ date, slots: [] });
  const { duration, price } = await loadServices(env, w.id, serviceIdsParam(url));
  return json({ date, duration, price_cents: price, slots: await freeSlots(env, w, date, duration) });
}

export async function book(ctx) {
  const { env, params, request } = ctx;
  const w = await loadWorker(env, params.slug);
  if (!isOpen(env, w)) throw new HttpError(403, 'Online booking is closed right now. Please message directly.', 'closed');
  const b = await readJson(request);
  // A hidden form field that people never fill in. Bots usually do.
  if (b.website) throw bad('Could not book');
  if (!(await rateLimit(env, `book:${clientIp(request)}`, 20, 3600000))) throw new HttpError(429, 'Too many bookings from this device. Please try again later.');
  const name = str(b.name, { field: 'Name', required: true, min: 2, max: 60 });
  const phone = phoneParam(b.phone, 'Mobile', w.country);
  const date = dateParam(b.date);
  const start_min = int(b.start_min, { field: 'Time', min: 0, max: 1439, required: true });
  if (!Array.isArray(b.service_ids) || !b.service_ids.length) throw bad('Pick at least one service');
  const priced = new Set((await pricedServices(env, w)).map((s) => s.id));
  if (!priced.size) throw new HttpError(403, 'Online booking opens soon. Please message directly.', 'not_ready');
  if (b.service_ids.some((id) => !priced.has(String(id)))) throw bad('That service cannot be booked online');
  const note = str(b.note, { field: 'Note', max: 300 }) || '';

  const existing = await env.DB.prepare('SELECT * FROM clients WHERE worker_id = ? AND phone = ?').bind(w.id, phone).first();
  if (existing?.relation === 'blocked') throw new HttpError(403, 'Online booking is not available for this number. Please message directly.', 'not_allowed');
  if (existing) {
    const today = localNow(w.timezone, nowMs(env)).date;
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE client_id = ? AND status = 'booked' AND date >= ?`).bind(existing.id, today).first();
    if (n.n >= MAX_FUTURE_PER_PHONE) throw new HttpError(409, `You already have ${n.n} upcoming bookings. Please message directly to book more.`, 'too_many');
  }
  const client = existing || (await findOrCreateClient(env, w.id, { name, phone }));
  let appt;
  try {
    appt = await createBooking(env, w, { clientId: client.id, serviceIds: b.service_ids, date, start_min, source: 'link', mode: 'online', note });
  } catch (e) {
    // A failed first booking must not leave an empty client card behind.
    if (!existing) await removeIfUnused(env, client.id);
    throw e;
  }
  return json({ booking: clientView(ctx, w, appt) }, 201);
}

function clientView(ctx, w, a) {
  const now = nowMs(ctx.env);
  const cancelBy = a.start_at - w.cancel_notice_hours * 3600000;
  return {
    token: a.manage_token, business_name: w.business_name, slug: w.slug, location: w.location, map_url: mapsLink(w.location),
    client_name: a.client_name, services: a.services.map((s) => ({ name: s.name, duration_min: s.duration_min, price_cents: s.price_cents })),
    service_text: serviceNames(a.services),
    date: a.date, start_min: a.start_min, end_min: a.end_min, date_text: fmtDate(a.date, true), time_text: fmtTime(a.start_min),
    total_cents: a.total_cents, currency: w.currency, status: a.status,
    can_cancel: a.status === 'booked' && now <= cancelBy,
    cancel_by: cancelBy, cancel_notice_hours: w.cancel_notice_hours, cancel_rule: cancelRuleText(w.cancel_notice_hours),
    cancel_by_text: w.cancel_notice_hours > 0 ? cancelByText(w, a) : null,
    manage_url: `${ctx.baseUrl}/c/${a.manage_token}`,
    ics_url: `${ctx.baseUrl}/api/manage/${a.manage_token}/ics`,
    contact_whatsapp: w.phone ? `https://wa.me/${w.phone}` : null,
  };
}

/** "Mon, Dec 14 at 11:00 AM": the last moment the client can cancel online, in the shop's time. */
function cancelByText(w, a) {
  let m = a.start_min - w.cancel_notice_hours * 60;
  let d = a.date;
  while (m < 0) { m += 1440; d = addDays(d, -1); }
  return `${fmtDate(d, true)} at ${fmtTime(m)}`;
}

/** GET /api/public/:slug/photo: the barber's photo or logo. */
export async function photo(ctx) {
  const { env, params } = ctx;
  const w = await env.DB.prepare('SELECT id FROM workers WHERE slug = ?').bind(String(params.slug).toLowerCase()).first();
  const p = w && (await env.DB.prepare('SELECT mime, data, updated_at FROM worker_photos WHERE worker_id = ?').bind(w.id).first());
  if (!p) throw notFound('No photo');
  const bin = Uint8Array.from(atob(p.data), (ch) => ch.charCodeAt(0));
  return new Response(bin, { headers: { 'content-type': p.mime, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
}

async function byToken(env, token) {
  if (!/^[a-f0-9]{32}$/.test(token)) throw notFound('Booking not found');
  const row = await env.DB.prepare('SELECT worker_id, id FROM appointments WHERE manage_token = ?').bind(token).first();
  if (!row) throw notFound('Booking not found');
  const w = await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(row.worker_id).first();
  return { w, a: await getAppointment(env, w.id, row.id) };
}

export async function manage(ctx) {
  const { w, a } = await byToken(ctx.env, ctx.params.token);
  return json({ booking: clientView(ctx, w, a) });
}

export async function cancel(ctx) {
  const { env, request } = ctx;
  if (!(await rateLimit(env, `cancel:${clientIp(request)}`, 20, 3600000))) throw new HttpError(429, 'Too many tries. Please wait a bit.');
  const { w, a } = await byToken(env, ctx.params.token);
  if (a.status === 'cancelled') return json({ booking: clientView(ctx, w, a) });
  if (a.status !== 'booked') throw new HttpError(409, 'This booking can no longer be cancelled online.', 'not_cancellable');
  const now = nowMs(env);
  if (now > a.start_at - w.cancel_notice_hours * 3600000) {
    throw new HttpError(409, `${cancelRuleText(w.cancel_notice_hours)} That time has passed, so please message ${w.business_name} directly.`, 'too_late');
  }
  await env.DB.prepare(`UPDATE appointments SET status = 'cancelled', cancelled_at = ?, updated_at = ?, seen_at = NULL, note = CASE WHEN note = '' THEN 'Cancelled by client' ELSE note || ' (cancelled by client)' END WHERE id = ? AND status = 'booked'`)
    .bind(now, now, a.id).run();
  return json({ booking: clientView(ctx, w, await getAppointment(env, w.id, a.id)) });
}

function icsDate(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function icsEscape(s) {
  return String(s).replace(/[\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
}

export async function ics(ctx) {
  const { w, a } = await byToken(ctx.env, ctx.params.token);
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//${APP_NAME}//Booking//EN`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${a.id}@fullchair`,
    `DTSTAMP:${icsDate(nowMs(ctx.env))}`,
    `DTSTART:${icsDate(a.start_at)}`,
    `DTEND:${icsDate(a.start_at + (a.end_min - a.start_min) * 60000)}`,
    `SUMMARY:${icsEscape(`${serviceNames(a.services)} with ${w.business_name}`)}`,
    w.location ? `LOCATION:${icsEscape(w.location)}` : null,
    `DESCRIPTION:${icsEscape(`Change or cancel: ${ctx.baseUrl}/c/${a.manage_token}`)}`,
    a.status === 'cancelled' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED',
    'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', 'DESCRIPTION:Appointment reminder', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean);
  return new Response(lines.join('\r\n') + '\r\n', {
    headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="appointment.ics"', 'cache-control': 'no-store' },
  });
}

export { addDays };

// Worker (business account) API. Every route here needs a signed-in worker.
import { accessState, trialDays } from '../lib/access.js';
import { createSession, destroySession, hashPassword, rateLimit, clientIp, validatePassword, verifyPassword } from '../lib/auth.js';
import { createBooking, getAppointment, listAppointments, loadDay, loadServices, findOrCreateClient, removeIfUnused, withServices, freeSlots } from '../lib/booking.js';
import { computeSlots } from '../lib/availability.js';
import { recordPayment, undoPayment, moneySummary, owing } from '../lib/money.js';
import { rebookNudges, markNudged } from '../lib/rebook.js';
import { reminderLink, reminderSmsLink } from '../lib/reminders.js';
import { receiptFor, receiptReady, sendDueReceipts, sendReceiptByApi, whatsappChannel } from '../lib/receipt.js';
import { workerStats } from '../lib/stats.js';
import { addDays, localNow, isValidTimeZone, daysBetween } from '../lib/time.js';
import {
  HttpError, bad, notFound, json, readJson, str, int, bool, dateParam, emailParam, phoneParam, normalizePhone,
  nowMs, randomId, slugify, waLink, formatMoney, planPrice,
} from '../lib/util.js';
import { billingProvider, startCheckout } from '../lib/checkout.js';
import { approvedFromButtons, buttonsSetup, cancelSubscription, freeDaysLeft, syncSubscription } from '../lib/paypal.js';
import { ownerToday } from '../lib/billing.js';
import { rebookWeeksFor } from '../lib/defaults.js';
import { TRADE_KEYS, OLD_TRADE_KEYS } from '../../public/trades.js';
import { aiReady, PLACEHOLDER_EMAIL_DOMAIN, isPlaceholderEmail } from '../lib/features.js';
import { DEFAULT_COUNTRY, isCountry, zoneFor } from '../../public/countries.js';

const RESERVED = new Set(['app', 'api', 'owner', 'admin', 'b', 'c', 'connect', 'webhooks', 'login', 'signup', 'help', 'fullchair', 'static', 'icons']);

export function publicWorker(w, env, today) {
  const { password_hash, ...rest } = w;
  return {
    ...rest,
    email: isPlaceholderEmail(w.email) ? '' : w.email,
    photo_url: photoUrl(w.slug, w.photo_version),
    access: accessState(w, today, env),
  };
}

function today(env, w) {
  return localNow(w.timezone, nowMs(env)).date;
}

async function uniqueSlug(env, base, excludeId = null) {
  let root = slugify(base) || 'book';
  if (RESERVED.has(root)) root += '-book';
  for (let i = 0; i < 50; i++) {
    const s = i === 0 ? root : `${root}-${i + 1}`;
    const row = await env.DB.prepare('SELECT id FROM workers WHERE slug = ?').bind(s).first();
    if (!row || row.id === excludeId) return s;
  }
  return `${root}-${randomId(4)}`;
}

// ---------- sign up / log in ----------
const MAX_PRICE_CENTS = 100000000;

/** Services typed on the sign-up screen. Rows without a price are skipped; at least one must have a real price. */
/** The kind of work: one of the listed keys, or "other" with the business's own words. */
function tradeParam(b, { required = false } = {}) {
  const key = b.trade === undefined || b.trade === null || b.trade === '' ? null : String(b.trade);
  if (!key) { if (required) throw bad('Pick the kind of work you do'); return null; }
  if (!TRADE_KEYS.includes(key) && !OLD_TRADE_KEYS.includes(key)) throw bad('Pick the kind of work you do');
  if (key !== 'other') return { trade: key, trade_label: null };
  const label = str(b.trade_label, { field: 'Kind of work', max: 40 });
  if (!label || label.length < 2) throw bad('Type the kind of work you do');
  return { trade: 'other', trade_label: label };
}

function signupServices(list, trade) {
  if (!Array.isArray(list)) throw bad('Add at least one service with its price');
  const out = [];
  for (const s of list.slice(0, 30)) {
    if (!s || typeof s !== 'object') continue;
    const name = typeof s.name === 'string' ? s.name.trim() : '';
    const price = s.price_cents === '' || s.price_cents === null || s.price_cents === undefined ? null : Number(s.price_cents);
    if (!name && price === null) continue;
    if (!name) throw bad('Each service needs a name');
    if (name.length > 60) throw bad('Service names can be up to 60 letters');
    if (price === null) continue; // left blank: not offered yet
    if (!Number.isInteger(price) || price < 1 || price > MAX_PRICE_CENTS) throw bad(`Enter a price for ${name}`);
    const duration_min = int(s.duration_min ?? 30, { field: `Length of ${name}`, min: 5, max: 720, required: true });
    out.push({ name, duration_min, price_cents: price, rebook_weeks: rebookWeeksFor(name, trade) });
  }
  if (!out.length) throw bad('Add at least one service with its price');
  return out;
}

function locationParam(v) {
  return str(v, { field: 'Business address', required: true, min: 3, max: 120 });
}

export async function signup(ctx) {
  const { env, request } = ctx;
  if (!(await rateLimit(env, `signup:${clientIp(request)}`, 10, 3600000))) throw new HttpError(429, 'Too many tries. Please wait a bit.');
  const b = await readJson(request);
  const business_name = str(b.business_name, { field: 'Business name', required: true, min: 2, max: 60 });
  const countryCode = isCountry(b.country) ? b.country : DEFAULT_COUNTRY;
  const phone = phoneParam(b.phone, 'WhatsApp', countryCode);
  const location = locationParam(b.location);
  // The sign-up page always asks; an older cached page that doesn't is saved as "Other".
  const { trade, trade_label } = tradeParam(b) || { trade: 'other', trade_label: null };
  const services = signupServices(b.services, trade);
  const password = validatePassword(b.password);
  let email = null;
  if (b.email !== undefined && b.email !== null && String(b.email).trim() !== '') email = emailParam(b.email);
  const timezone = zoneFor(countryCode, isValidTimeZone(b.timezone) ? b.timezone : null);
  const currency = 'USD';
  // The website visit number from this browser, so the owner can see which visits went on to a free trial.
  const visitor = /^[a-z0-9-]{16,64}$/i.test(String(b.visitor || '')) ? String(b.visitor) : null;
  if (await env.DB.prepare('SELECT 1 FROM workers WHERE phone = ?').bind(phone).first()) {
    throw new HttpError(409, 'An account with this WhatsApp number already exists. Log in instead.', 'phone_taken');
  }
  if (email && await env.DB.prepare('SELECT 1 FROM workers WHERE email = ?').bind(email).first()) {
    throw new HttpError(409, 'An account with this email already exists. Log in instead.', 'email_taken');
  }
  const slug = await uniqueSlug(env, b.slug || business_name);
  const id = randomId();
  const now = nowMs(env);
  const t = localNow(timezone, now).date;
  const trialEnd = trialDays(env) > 0 ? addDays(t, trialDays(env) - 1) : null;
  const stmts = [
    env.DB.prepare(`INSERT INTO workers (id, slug, business_name, email, phone, password_hash, trade, trade_label, location, country, timezone, currency, trial_ends, created_at, last_active_at, signup_visitor, setup_done)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
      .bind(id, slug, business_name, email || `${id}@${PLACEHOLDER_EMAIL_DOMAIN}`, phone, await hashPassword(password), trade, trade_label, location, countryCode, timezone, currency, trialEnd, now, now, visitor),
  ];
  // Sensible starting week: Monday to Saturday, 9 AM to 6 PM. The business changes it in Hours.
  for (let wd = 1; wd <= 6; wd++) stmts.push(env.DB.prepare('INSERT INTO work_hours (worker_id, weekday, start_min, end_min) VALUES (?, ?, 540, 1080)').bind(id, wd));
  services.forEach((s, i) => stmts.push(env.DB.prepare('INSERT INTO services (id, worker_id, name, duration_min, price_cents, rebook_weeks, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(randomId(), id, s.name, s.duration_min, s.price_cents, s.rebook_weeks, i, now)));
  await env.DB.batch(stmts);
  const cookie = await createSession(env, 'worker', id);
  const w = await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(id).first();
  return json({ worker: publicWorker(w, env, t) }, 201, { 'set-cookie': cookie });
}

/** Log in with the WhatsApp number (or the email, for accounts that have one) and the password. */
export async function login(ctx) {
  const { env, request } = ctx;
  const b = await readJson(request);
  const raw = String(b.login ?? b.phone ?? b.email ?? '').trim();
  if (!raw) throw bad('Enter your WhatsApp number');
  let rows;
  let key;
  if (raw.includes('@')) {
    key = emailParam(raw);
    rows = await env.DB.prepare('SELECT * FROM workers WHERE email = ?').bind(key).all();
  } else {
    key = normalizePhone(raw, isCountry(b.country) ? b.country : DEFAULT_COUNTRY);
    if (!key) throw new HttpError(401, 'WhatsApp number or password is wrong');
    rows = await env.DB.prepare('SELECT * FROM workers WHERE phone = ? ORDER BY created_at').bind(key).all();
  }
  if (!(await rateLimit(env, `login:${clientIp(request)}:${key}`, 8, 15 * 60000))) throw new HttpError(429, 'Too many tries. Please wait 15 minutes.');
  const password = String(b.password || '');
  let w = null;
  for (const row of rows.results || []) {
    if (await verifyPassword(password, row.password_hash)) { w = row; break; }
  }
  if (!w) throw new HttpError(401, raw.includes('@') ? 'Email or password is wrong' : 'WhatsApp number or password is wrong');
  const cookie = await createSession(env, 'worker', w.id);
  return json({ worker: publicWorker(w, env, today(env, w)) }, 200, { 'set-cookie': cookie });
}

export async function logout(ctx) {
  return json({ ok: true }, 200, { 'set-cookie': await destroySession(ctx.env, ctx.request, 'worker') });
}

// ---------- profile & settings ----------
export async function me(ctx) {
  const { env, worker } = ctx;
  const unread = await env.DB.prepare('SELECT id, kind, message, created_at FROM notices WHERE worker_id = ? AND read_at IS NULL ORDER BY created_at DESC').bind(worker.id).all();
  const priced = await env.DB.prepare('SELECT COUNT(*) AS n FROM services WHERE worker_id = ? AND active = 1 AND price_cents > 0').bind(worker.id).first();
  const unpriced = await env.DB.prepare('SELECT COUNT(*) AS n FROM services WHERE worker_id = ? AND active = 1 AND price_cents <= 0').bind(worker.id).first();
  return json({
    worker: publicWorker(worker, env, today(env, worker)),
    notices: unread.results,
    booking_url: `${ctx.baseUrl}/b/${worker.slug}`,
    link_live: priced.n > 0,
    unpriced_services: unpriced.n,
    ai_ready: aiReady(env),
  });
}

export async function updateMe(ctx) {
  const { env, worker, request } = ctx;
  const b = await readJson(request);
  const sets = {};
  const countryCode = 'country' in b ? b.country : worker.country;
  if ('country' in b) {
    if (!isCountry(b.country)) throw bad('Unknown country');
    sets.country = b.country;
    if (!('timezone' in b)) sets.timezone = zoneFor(b.country, isValidTimeZone(b.detected_timezone) ? b.detected_timezone : null);
  }
  if ('business_name' in b) sets.business_name = str(b.business_name, { field: 'Business name', required: true, min: 2, max: 60 });
  if ('phone' in b) {
    sets.phone = phoneParam(b.phone, 'WhatsApp', countryCode);
    const taken = await env.DB.prepare('SELECT 1 FROM workers WHERE phone = ? AND id != ?').bind(sets.phone, worker.id).first();
    if (taken) throw new HttpError(409, 'Another account already uses this WhatsApp number.', 'phone_taken');
  }
  if ('email' in b) {
    const e = String(b.email ?? '').trim();
    if (e) {
      sets.email = emailParam(e);
      const taken = await env.DB.prepare('SELECT 1 FROM workers WHERE email = ? AND id != ?').bind(sets.email, worker.id).first();
      if (taken) throw new HttpError(409, 'Another account already uses this email.', 'email_taken');
    } else {
      sets.email = `${worker.id}@${PLACEHOLDER_EMAIL_DOMAIN}`;
    }
  }
  if ('bio' in b) sets.bio = str(b.bio, { field: 'Bio', max: 400 }) || '';
  if ('location' in b) sets.location = locationParam(b.location);
  if ('instagram' in b) sets.instagram = (str(b.instagram, { field: 'Instagram', max: 60 }) || '').replace(/^@/, '');
  if ('trade' in b) { const t = tradeParam(b, { required: true }); sets.trade = t.trade; sets.trade_label = t.trade_label; }
  // The first-time setup guide is finished once and never comes back.
  if ('setup_done' in b) { if (b.setup_done !== true) throw bad('Setup can only be marked done'); sets.setup_done = 1; }
  if ('timezone' in b) { if (!isValidTimeZone(b.timezone)) throw bad('Unknown time zone'); sets.timezone = b.timezone; }
  // Money is always US dollars. An old app that still sends a currency is told so.
  if ('currency' in b && b.currency !== 'USD') throw bad('FullChair works in US dollars only');
  if ('buffer_min' in b) sets.buffer_min = int(b.buffer_min, { field: 'Breathing space', min: 0, max: 120, required: true });
  if ('slot_step_min' in b) { const v = int(b.slot_step_min, { field: 'Time steps', required: true }); if (![5, 10, 15, 20, 30, 60].includes(v)) throw bad('Time steps must be 5, 10, 15, 20, 30 or 60 minutes'); sets.slot_step_min = v; }
  if ('min_notice_min' in b) sets.min_notice_min = int(b.min_notice_min, { field: 'Notice', min: 0, max: 7 * 1440, required: true });
  if ('booking_window_days' in b) sets.booking_window_days = int(b.booking_window_days, { field: 'Booking window', min: 1, max: 180, required: true });
  if ('cancel_notice_hours' in b) sets.cancel_notice_hours = int(b.cancel_notice_hours, { field: 'Cancel notice', min: 0, max: 168, required: true });
  if ('reminder_hours' in b) sets.reminder_hours = int(b.reminder_hours, { field: 'Reminder time', min: 1, max: 72, required: true });
  if ('rebook_min_visits' in b) sets.rebook_min_visits = int(b.rebook_min_visits, { field: 'Regular visits', min: 1, max: 10, required: true });
  if ('accepting_bookings' in b) sets.accepting_bookings = bool(b.accepting_bookings) ? 1 : 0;
  if ('ai_enabled' in b) {
    const on = bool(b.ai_enabled);
    if (on && !aiReady(env)) throw new HttpError(409, 'AI booking replies are coming soon.', 'ai_coming_soon');
    sets.ai_enabled = on ? 1 : 0;
  }
  if ('auto_reminders' in b) sets.auto_reminders = bool(b.auto_reminders) ? 1 : 0;
  if ('auto_receipts' in b) sets.auto_receipts = bool(b.auto_receipts) ? 1 : 0;
  if ('slug' in b) {
    const s = slugify(b.slug);
    if (s.length < 3) throw bad('Link name must be at least 3 letters');
    if (RESERVED.has(s)) throw bad('That link name is taken');
    const taken = await env.DB.prepare('SELECT id FROM workers WHERE slug = ? AND id != ?').bind(s, worker.id).first();
    if (taken) throw new HttpError(409, 'That link name is taken');
    sets.slug = s;
  }
  const keys = Object.keys(sets);
  if (keys.length) await env.DB.prepare(`UPDATE workers SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => sets[k]), worker.id).run();
  const w = await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(worker.id).first();
  return json({ worker: publicWorker(w, env, today(env, w)), booking_url: `${ctx.baseUrl}/b/${w.slug}` });
}

// ---------- photo or logo ----------
const PHOTO_MAX_BYTES = 300 * 1024;

export async function putPhoto(ctx) {
  const { env, worker } = ctx;
  const b = await readJson(ctx.request);
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.data_url || ''));
  if (!m) throw bad('Choose a JPG, PNG or WebP picture');
  const bytes = Math.floor((m[2].length * 3) / 4);
  if (bytes > PHOTO_MAX_BYTES) throw bad('That picture is too big. Try a smaller one.');
  const now = nowMs(env);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO worker_photos (worker_id, mime, data, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(worker_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`).bind(worker.id, m[1], m[2], now),
    env.DB.prepare('UPDATE workers SET photo_version = ? WHERE id = ?').bind(now, worker.id),
  ]);
  return json({ ok: true, photo_url: photoUrl(worker.slug, now) });
}

export async function deletePhoto(ctx) {
  const { env, worker } = ctx;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM worker_photos WHERE worker_id = ?').bind(worker.id),
    env.DB.prepare('UPDATE workers SET photo_version = NULL WHERE id = ?').bind(worker.id),
  ]);
  return json({ ok: true });
}

export function photoUrl(slug, version) {
  return version ? `/api/public/${encodeURIComponent(slug)}/photo?v=${version}` : null;
}

export async function changePassword(ctx) {
  const { env, worker, request } = ctx;
  const b = await readJson(request);
  if (!(await verifyPassword(String(b.current || ''), worker.password_hash))) throw new HttpError(401, 'Current password is wrong');
  const pw = validatePassword(b.password);
  await env.DB.prepare('UPDATE workers SET password_hash = ? WHERE id = ?').bind(await hashPassword(pw), worker.id).run();
  return json({ ok: true });
}

// ---------- services ----------
export async function listServices(ctx) {
  const { results } = await ctx.env.DB.prepare('SELECT * FROM services WHERE worker_id = ? ORDER BY active DESC, sort, created_at').bind(ctx.worker.id).all();
  return json({ services: results });
}

function serviceFields(b, partial) {
  const f = {};
  if (!partial || 'name' in b) f.name = str(b.name, { field: 'Service name', required: true, max: 60 });
  if (!partial || 'duration_min' in b) f.duration_min = int(b.duration_min, { field: 'Length', min: 5, max: 720, required: true });
  if (!partial || 'price_cents' in b) {
    const price = b.price_cents === '' || b.price_cents === undefined || b.price_cents === null ? null : Number(b.price_cents);
    if (!Number.isInteger(price) || price < 1 || price > MAX_PRICE_CENTS) throw bad('Enter a price for this service');
    f.price_cents = price;
  }
  if (!partial || 'rebook_weeks' in b) f.rebook_weeks = int(b.rebook_weeks, { field: 'Rebook weeks', min: 1, max: 52 });
  if ('description' in b) f.description = str(b.description, { field: 'Description', max: 200 }) || '';
  if ('active' in b) f.active = bool(b.active) ? 1 : 0;
  return f;
}

export async function createService(ctx) {
  const { env, worker } = ctx;
  const f = serviceFields(await readJson(ctx.request), false);
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM services WHERE worker_id = ?').bind(worker.id).first();
  if (count.n >= 60) throw bad('You can have up to 60 services');
  const id = randomId();
  await env.DB.prepare('INSERT INTO services (id, worker_id, name, duration_min, price_cents, rebook_weeks, description, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, worker.id, f.name, f.duration_min, f.price_cents, f.rebook_weeks, f.description || '', count.n, nowMs(env)).run();
  return json({ service: await env.DB.prepare('SELECT * FROM services WHERE id = ?').bind(id).first() }, 201);
}

export async function updateService(ctx) {
  const { env, worker, params } = ctx;
  const f = serviceFields(await readJson(ctx.request), true);
  const keys = Object.keys(f);
  if (!keys.length) throw bad('Nothing to change');
  const r = await env.DB.prepare(`UPDATE services SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND worker_id = ?`).bind(...keys.map((k) => f[k]), params.id, worker.id).run();
  if (!r.meta.changes) throw notFound('Service not found');
  return json({ service: await env.DB.prepare('SELECT * FROM services WHERE id = ?').bind(params.id).first() });
}

export async function deleteService(ctx) {
  const { env, worker, params } = ctx;
  const used = await env.DB.prepare('SELECT 1 FROM appointment_services s JOIN appointments a ON a.id = s.appointment_id WHERE s.service_id = ? AND a.worker_id = ? LIMIT 1').bind(params.id, worker.id).first();
  const r = used
    ? await env.DB.prepare('UPDATE services SET active = 0 WHERE id = ? AND worker_id = ?').bind(params.id, worker.id).run()
    : await env.DB.prepare('DELETE FROM services WHERE id = ? AND worker_id = ?').bind(params.id, worker.id).run();
  if (!r.meta.changes) throw notFound('Service not found');
  return json({ ok: true, hidden: !!used });
}

export async function reorderServices(ctx) {
  const { env, worker } = ctx;
  const b = await readJson(ctx.request);
  if (!Array.isArray(b.ids)) throw bad('ids must be a list');
  await env.DB.batch(b.ids.slice(0, 60).map((id, i) => env.DB.prepare('UPDATE services SET sort = ? WHERE id = ? AND worker_id = ?').bind(i, String(id), worker.id)));
  return json({ ok: true });
}

// ---------- hours, breaks, time off ----------
export async function getHours(ctx) {
  const { env, worker } = ctx;
  const [h, b] = await Promise.all([
    env.DB.prepare('SELECT weekday, start_min, end_min FROM work_hours WHERE worker_id = ? ORDER BY weekday, start_min').bind(worker.id).all(),
    env.DB.prepare('SELECT weekday, start_min, end_min, label FROM breaks WHERE worker_id = ? ORDER BY weekday, start_min').bind(worker.id).all(),
  ]);
  return json({ hours: h.results, breaks: b.results });
}

function validBlocks(list, field) {
  if (!Array.isArray(list)) throw bad(`${field} must be a list`);
  if (list.length > 100) throw bad(`Too many ${field}`);
  return list.map((x) => {
    const weekday = int(x.weekday, { field: 'Day', min: 0, max: 6, required: true });
    const start_min = int(x.start_min, { field: 'Start', min: 0, max: 1439, required: true });
    const end_min = int(x.end_min, { field: 'End', min: 1, max: 1440, required: true });
    if (end_min <= start_min) throw bad('End time must be after start time');
    return { weekday, start_min, end_min, label: str(x.label, { field: 'Label', max: 40 }) || 'Break' };
  });
}

export async function putHours(ctx) {
  const { env, worker } = ctx;
  const b = await readJson(ctx.request);
  const hours = validBlocks(b.hours || [], 'hours');
  const breaks = validBlocks(b.breaks || [], 'breaks');
  for (let wd = 0; wd < 7; wd++) {
    const day = hours.filter((h) => h.weekday === wd).sort((a, b2) => a.start_min - b2.start_min);
    for (let i = 1; i < day.length; i++) if (day[i].start_min < day[i - 1].end_min) throw bad('Working hours on the same day overlap');
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM work_hours WHERE worker_id = ?').bind(worker.id),
    env.DB.prepare('DELETE FROM breaks WHERE worker_id = ?').bind(worker.id),
    ...hours.map((h) => env.DB.prepare('INSERT INTO work_hours (worker_id, weekday, start_min, end_min) VALUES (?, ?, ?, ?)').bind(worker.id, h.weekday, h.start_min, h.end_min)),
    ...breaks.map((h) => env.DB.prepare('INSERT INTO breaks (worker_id, weekday, start_min, end_min, label) VALUES (?, ?, ?, ?, ?)').bind(worker.id, h.weekday, h.start_min, h.end_min, h.label)),
  ]);
  return getHours(ctx);
}

export async function listTimeOff(ctx) {
  const { env, worker } = ctx;
  const { results } = await env.DB.prepare('SELECT * FROM time_off WHERE worker_id = ? AND date >= ? ORDER BY date, start_min').bind(worker.id, addDays(today(env, worker), -1)).all();
  return json({ time_off: results });
}

export async function addTimeOff(ctx) {
  const { env, worker } = ctx;
  const b = await readJson(ctx.request);
  const date = dateParam(b.date);
  const all_day = b.all_day !== false && (b.start_min == null || b.end_min == null);
  const start_min = all_day ? 0 : int(b.start_min, { field: 'Start', min: 0, max: 1439, required: true });
  const end_min = all_day ? 1440 : int(b.end_min, { field: 'End', min: 1, max: 1440, required: true });
  if (end_min <= start_min) throw bad('End time must be after start time');
  const id = randomId();
  await env.DB.prepare('INSERT INTO time_off (id, worker_id, date, start_min, end_min, note) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, worker.id, date, start_min, end_min, str(b.note, { field: 'Note', max: 80 }) || '').run();
  const clash = await env.DB.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE worker_id = ? AND date = ? AND status IN ('booked','arrived') AND start_min < ? AND end_min > ?`)
    .bind(worker.id, date, end_min, start_min).first();
  return json({ id, existing_bookings_in_block: clash.n }, 201);
}

export async function deleteTimeOff(ctx) {
  const r = await ctx.env.DB.prepare('DELETE FROM time_off WHERE id = ? AND worker_id = ?').bind(ctx.params.id, ctx.worker.id).run();
  if (!r.meta.changes) throw notFound();
  return json({ ok: true });
}

// ---------- appointments ----------
function decorate(ctx, a) {
  const now = nowMs(ctx.env);
  return {
    ...a,
    owed_cents: Math.max(0, a.total_cents - a.paid_cents),
    reminder_link: a.status === 'booked' ? reminderLink(ctx.worker, a, ctx.baseUrl, now) : null,
    reminder_sms_link: a.status === 'booked' ? reminderSmsLink(ctx.worker, a, ctx.baseUrl, now) : null,
    receipt_ready: receiptReady(a),
    can_finish: now >= a.start_at,
    whatsapp_link: a.client_phone ? `https://wa.me/${a.client_phone}` : null,
    sms_link: a.client_phone ? `sms:+${a.client_phone}` : null,
  };
}

const UPCOMING_DAYS = 14;

/** Bookings and cancellations made by clients (online or by AI) that the barber has not seen yet. */
async function newBookings(env, worker, today) {
  const { results } = await env.DB.prepare(`SELECT a.*, c.name AS client_name, c.phone AS client_phone, c.instagram_handle AS client_instagram
    FROM appointments a JOIN clients c ON c.id = a.client_id
    WHERE a.worker_id = ? AND a.seen_at IS NULL AND a.source != 'manual' AND a.status IN ('booked', 'cancelled') AND a.date >= ?
    ORDER BY a.updated_at DESC LIMIT 20`).bind(worker.id, today).all();
  return withServices(env, results);
}

/** Changes whenever any booking of this barber is added or changed, so the app knows when to refresh. */
async function changeStamp(env, workerId) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), 0) AS t FROM appointments WHERE worker_id = ?').bind(workerId).first();
  return `${r.n}.${r.t}`;
}

/** A tiny check the app makes every few seconds: has anything changed, and how many new bookings are unseen. */
export async function pulse(ctx) {
  const { env, worker } = ctx;
  const today = localNow(worker.timezone, nowMs(env)).date;
  const [stamp, unseen] = await Promise.all([
    changeStamp(env, worker.id),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE worker_id = ? AND seen_at IS NULL AND source != 'manual' AND status IN ('booked', 'cancelled') AND date >= ?`).bind(worker.id, today).first(),
  ]);
  return json({ stamp, unseen: unseen.n }, 200, { 'cache-control': 'no-store' });
}

/** The barber has seen these new bookings (or all of them). */
export async function markSeen(ctx) {
  const { env, worker, request } = ctx;
  const b = await readJson(request);
  const now = nowMs(env);
  if (b.all === true) {
    await env.DB.prepare('UPDATE appointments SET seen_at = ? WHERE worker_id = ? AND seen_at IS NULL').bind(now, worker.id).run();
  } else {
    const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 50) : [];
    if (!ids.length) throw bad('Nothing to mark as seen');
    await env.DB.prepare(`UPDATE appointments SET seen_at = ? WHERE worker_id = ? AND seen_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).bind(now, worker.id, ...ids).run();
  }
  return json({ ok: true });
}

export async function todayView(ctx) {
  const { env, worker } = ctx;
  const now = nowMs(env);
  const local = localNow(worker.timezone, now);
  const tomorrow = addDays(local.date, 1);
  const [list, money, owed, nudges, fresh] = await Promise.all([
    listAppointments(env, worker.id, local.date, addDays(local.date, UPCOMING_DAYS)),
    env.DB.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total FROM payments WHERE worker_id = ? AND paid_date = ?').bind(worker.id, local.date).first(),
    owing(env, worker.id),
    rebookNudges(env, worker, ctx.baseUrl),
    newBookings(env, worker, local.date),
  ]);
  const todays = list.filter((a) => a.date === local.date && a.status !== 'cancelled').map((a) => decorate(ctx, a));
  const tomorrows = list.filter((a) => a.date === tomorrow && a.status === 'booked').map((a) => decorate(ctx, a));
  const inChair = todays.find((a) => a.status === 'arrived') || null;
  const next = todays.find((a) => a.status === 'booked' && a.start_min + 10 >= local.minutes) || null;
  const expected = todays.filter((a) => a.status !== 'no_show').reduce((s, a) => s + a.total_cents, 0);
  return json({
    date: local.date, now_min: local.minutes, server_now: now, currency: worker.currency,
    appointments: todays, tomorrow: tomorrows,
    in_chair: inChair ? inChair.id : null,
    next: next ? { id: next.id, start_min: next.start_min, minutes_until: next.start_min - local.minutes } : null,
    totals: {
      booked: todays.length, done: todays.filter((a) => a.status === 'done').length,
      no_shows: todays.filter((a) => a.status === 'no_show').length,
      paid_today_cents: money.total, expected_today_cents: expected, owed_cents: owed.total_cents,
    },
    // Bookings and cancellations clients made that the barber has not seen yet, on any day, newest first.
    new_bookings: fresh.map((a) => decorate(ctx, a)),
    // Everything booked after today, so a booking for next week shows on the first screen too.
    upcoming: list.filter((a) => a.date > local.date && a.status === 'booked').slice(0, 20).map((a) => decorate(ctx, a)),
    upcoming_days: UPCOMING_DAYS,
    stamp: await changeStamp(env, worker.id),
    reminders_to_send: tomorrows.filter((a) => !a.reminder_sent_at).length,
    rebook_count: nudges.length,
  });
}

export async function listAppts(ctx) {
  const { env, worker, url } = ctx;
  const t = today(env, worker);
  const from = url.searchParams.get('from') ? dateParam(url.searchParams.get('from'), 'from') : t;
  const to = url.searchParams.get('to') ? dateParam(url.searchParams.get('to'), 'to') : addDays(from, 6);
  if (daysBetween(from, to) > 62 || to < from) throw bad('Pick a range of up to 2 months');
  const list = await listAppointments(env, worker.id, from, to);
  const [timeOff] = await Promise.all([
    env.DB.prepare('SELECT * FROM time_off WHERE worker_id = ? AND date >= ? AND date <= ? ORDER BY date, start_min').bind(worker.id, from, to).all(),
  ]);
  return json({ from, to, appointments: list.map((a) => decorate(ctx, a)), time_off: timeOff.results });
}

export async function getAppt(ctx) {
  const a = await getAppointment(ctx.env, ctx.worker.id, ctx.params.id);
  if (!a) throw notFound('Booking not found');
  const { results: payments } = await ctx.env.DB.prepare('SELECT * FROM payments WHERE appointment_id = ? ORDER BY paid_at').bind(a.id).all();
  return json({ appointment: decorate(ctx, a), payments });
}

export async function workerSlots(ctx) {
  const { env, worker, url } = ctx;
  const date = dateParam(url.searchParams.get('date'));
  const ids = (url.searchParams.get('services') || '').split(',').filter(Boolean);
  const { duration } = await loadServices(env, worker.id, ids, { includeInactive: true });
  const local = localNow(worker.timezone, nowMs(env));
  const earliest = date < local.date ? Infinity : date === local.date ? local.minutes : null;
  const day = await loadDay(env, worker.id, date);
  const slots = computeSlots({ ...day, duration, buffer: worker.buffer_min, step: worker.slot_step_min, earliest });
  return json({ date, duration, slots });
}

export async function createAppt(ctx) {
  const { env, worker } = ctx;
  const b = await readJson(ctx.request);
  const date = dateParam(b.date);
  const start_min = int(b.start_min, { field: 'Start time', min: 0, max: 1439, required: true });
  let clientId = b.client_id ? String(b.client_id) : null;
  let newClient = false;
  if (clientId) {
    const c = await env.DB.prepare('SELECT id FROM clients WHERE id = ? AND worker_id = ?').bind(clientId, worker.id).first();
    if (!c) throw notFound('Client not found');
  } else {
    const name = str(b.client_name, { field: 'Client name', required: true, max: 60 });
    const phone = b.client_phone ? phoneParam(b.client_phone, 'Phone', worker.country) : null;
    const before = phone ? await env.DB.prepare('SELECT id FROM clients WHERE worker_id = ? AND phone = ?').bind(worker.id, phone).first() : null;
    clientId = (await findOrCreateClient(env, worker.id, { name, phone })).id;
    newClient = !before;
  }
  let appt;
  try {
    appt = await createBooking(env, worker, {
      clientId, serviceIds: b.service_ids, date, start_min, source: 'manual', mode: 'manual', force: bool(b.force),
      note: str(b.note, { field: 'Note', max: 300 }) || '',
    });
  } catch (e) {
    // A booking that did not go through must not leave an empty client card behind.
    if (newClient) await removeIfUnused(env, clientId);
    throw e;
  }
  return json({ appointment: decorate(ctx, appt) }, 201);
}

const TRANSITIONS = {
  booked: ['arrived', 'done', 'no_show', 'cancelled'],
  arrived: ['done', 'no_show', 'booked', 'cancelled'],
  done: ['arrived', 'booked'],
  no_show: ['booked'],
  cancelled: ['booked'],
};

export async function setStatus(ctx) {
  const { env, worker, params } = ctx;
  const b = await readJson(ctx.request);
  const status = String(b.status || '');
  const a = await env.DB.prepare('SELECT * FROM appointments WHERE id = ? AND worker_id = ?').bind(params.id, worker.id).first();
  if (!a) throw notFound('Booking not found');
  if (a.status === status) return json({ appointment: decorate(ctx, await getAppointment(env, worker.id, a.id)) });
  if (!TRANSITIONS[a.status]?.includes(status)) throw bad(`Can't change a ${a.status.replace('_', '-')} booking to ${status.replace('_', '-')}`);
  const now = nowMs(env);
  if (['done', 'no_show'].includes(status) && now < a.start_at) {
    throw new HttpError(409, status === 'done'
      ? 'This visit has not started yet, so it cannot be marked done. You can still mark it paid.'
      : 'This visit has not started yet, so it cannot be marked a no-show.', 'too_early');
  }
  const reviving = ['cancelled', 'no_show'].includes(a.status);
  // Any change the barber makes also means they have seen the booking.
  const stamp = ', seen_at = COALESCE(seen_at, ?)' + (status === 'arrived' ? ', arrived_at = ?' : status === 'done' ? ', done_at = ?' : status === 'cancelled' ? ', cancelled_at = ?' : '');
  const sql = reviving
    // Putting a cancelled or no-show booking back must not land on top of someone else.
    ? `UPDATE appointments SET status = ?, updated_at = ?${stamp} WHERE id = ? AND worker_id = ? AND NOT EXISTS (
        SELECT 1 FROM appointments o WHERE o.worker_id = ? AND o.date = ? AND o.id != ? AND o.status IN ('booked','arrived','done') AND o.start_min < ? AND o.end_min > ?)`
    : `UPDATE appointments SET status = ?, updated_at = ?${stamp} WHERE id = ? AND worker_id = ?`;
  const binds = [status, now, now, ...(stamp.includes('_at = ?') ? [now] : []), a.id, worker.id];
  if (reviving) binds.push(worker.id, a.date, a.id, a.end_min + worker.buffer_min, a.start_min - worker.buffer_min);
  const r = await env.DB.prepare(sql).bind(...binds).run();
  if (!r.meta.changes) throw new HttpError(409, 'Another client is booked in that time now, so this booking cannot be put back.', 'slot_taken');
  if (status === 'done') await autoReceipt(ctx, a.id);
  return json({ appointment: decorate(ctx, await getAppointment(env, worker.id, a.id)) });
}

/** Done and paid in full, with WhatsApp connected: the receipt goes by itself. Never blocks or fails the tap. */
async function autoReceipt(ctx, appointmentId) {
  const job = sendDueReceipts(ctx.env, { appointmentId }).catch(() => null);
  if (ctx.exec?.waitUntil) ctx.exec.waitUntil(job);
  else await job;
}

export async function updateAppt(ctx) {
  const { env, worker, params } = ctx;
  const b = await readJson(ctx.request);
  const note = str(b.note, { field: 'Note', max: 300 }) ?? '';
  const r = await env.DB.prepare('UPDATE appointments SET note = ?, updated_at = ? WHERE id = ? AND worker_id = ?').bind(note, nowMs(env), params.id, worker.id).run();
  if (!r.meta.changes) throw notFound('Booking not found');
  return json({ appointment: decorate(ctx, await getAppointment(env, worker.id, params.id)) });
}

export async function payAppt(ctx) {
  const { env, worker, params } = ctx;
  const b = await readJson(ctx.request);
  const a = await env.DB.prepare('SELECT * FROM appointments WHERE id = ? AND worker_id = ?').bind(params.id, worker.id).first();
  if (!a) throw notFound('Booking not found');
  const amount = b.amount_cents == null ? null : int(b.amount_cents, { field: 'Amount', min: 1, max: 100000000 });
  const payment = await recordPayment(env, worker, a, { amount_cents: amount, method: b.method || 'cash' });
  // Paying usually means the visit is over: move booked/arrived to done.
  if (bool(b.mark_done) && ['booked', 'arrived'].includes(a.status) && nowMs(env) >= a.start_at) {
    await env.DB.prepare(`UPDATE appointments SET status = 'done', done_at = ?, updated_at = ? WHERE id = ?`).bind(nowMs(env), nowMs(env), a.id).run();
  }
  await autoReceipt(ctx, a.id);
  return json({ payment, appointment: decorate(ctx, await getAppointment(env, worker.id, a.id)) });
}

export async function deletePayment(ctx) {
  const p = await undoPayment(ctx.env, ctx.worker, ctx.params.id);
  return json({ ok: true, appointment_id: p.appointment_id });
}

// ---------- receipts ----------
async function loadForReceipt(ctx) {
  const a = await getAppointment(ctx.env, ctx.worker.id, ctx.params.id);
  if (!a) throw notFound('Booking not found');
  return a;
}

export async function receipt(ctx) {
  const a = await loadForReceipt(ctx);
  return json({ receipt: await receiptFor(ctx.env, ctx.worker, a, ctx.baseUrl) });
}

/** Send now from FullChair through the worker's connected WhatsApp Business number. */
export async function sendReceipt(ctx) {
  const { env, worker } = ctx;
  const b = await readJson(ctx.request);
  const a = await loadForReceipt(ctx);
  if (!receiptReady(a)) throw new HttpError(400, 'Mark the visit done and paid in full first', 'not_ready');
  if (!a.client_phone) throw new HttpError(400, 'This client has no WhatsApp number saved', 'no_phone');
  const channel = await whatsappChannel(env, worker.id);
  if (!channel) throw new HttpError(409, 'Connect WhatsApp Business to send receipts from FullChair', 'whatsapp_not_connected');
  if (a.receipt_sent_at) {
    if (!bool(b.again)) throw new HttpError(409, 'This receipt was already sent', 'already_sent');
    await env.DB.prepare('UPDATE appointments SET receipt_sent_at = NULL, receipt_via = NULL WHERE id = ?').bind(a.id).run();
  }
  try {
    await sendReceiptByApi(env, worker, a, channel);
  } catch (e) {
    throw new HttpError(502, 'WhatsApp did not take the receipt. Try again, or send it from your own WhatsApp.', 'send_failed');
  }
  return json({ receipt: await receiptFor(env, worker, await getAppointment(env, worker.id, a.id), ctx.baseUrl) });
}

/** The worker opened the receipt in their own WhatsApp: note it so it isn't sent a second time automatically. */
export async function receiptOpened(ctx) {
  const a = await loadForReceipt(ctx);
  await ctx.env.DB.prepare(`UPDATE appointments SET receipt_sent_at = ?, receipt_via = 'manual' WHERE id = ? AND worker_id = ? AND receipt_sent_at IS NULL`).bind(nowMs(ctx.env), a.id, ctx.worker.id).run();
  return json({ ok: true });
}

export async function markReminded(ctx) {
  const r = await ctx.env.DB.prepare('UPDATE appointments SET reminder_sent_at = ? WHERE id = ? AND worker_id = ?').bind(nowMs(ctx.env), ctx.params.id, ctx.worker.id).run();
  if (!r.meta.changes) throw notFound();
  return json({ ok: true });
}

// ---------- money ----------
export async function money(ctx) {
  const d = ctx.url.searchParams.get('date');
  return json(await moneySummary(ctx.env, ctx.worker, d ? dateParam(d) : null));
}

// ---------- clients ----------
export async function listClients(ctx) {
  const { env, worker, url } = ctx;
  const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
  const rel = url.searchParams.get('relation');
  const where = ['c.worker_id = ?'];
  const binds = [worker.id];
  if (q) { where.push('(c.name LIKE ? OR c.phone LIKE ? OR c.instagram_handle LIKE ?)'); const like = `%${q.replace(/[%_]/g, '')}%`; binds.push(like, `%${q.replace(/\D/g, '') || '~'}%`, like); }
  if (rel === 'personal') where.push(`c.relation IN ('partner','friend','family','blocked')`);
  else if (['partner', 'friend', 'family', 'blocked'].includes(rel)) { where.push('c.relation = ?'); binds.push(rel); }
  else if (rel !== 'all') where.push(`c.relation = 'client'`);
  const { results } = await env.DB.prepare(`SELECT c.id, c.name, c.phone, c.instagram_handle, c.relation, c.notes,
      COUNT(CASE WHEN a.status = 'done' AND a.start_at <= ? THEN 1 END) AS visits,
      MAX(CASE WHEN a.status = 'done' AND a.start_at <= ? THEN a.date END) AS last_visit,
      MIN(CASE WHEN a.status = 'booked' AND a.date >= ? THEN a.date END) AS next_visit,
      COALESCE(SUM(CASE WHEN a.status IN ('arrived','done') THEN a.total_cents - a.paid_cents END), 0) AS owed_cents,
      COALESCE(SUM(a.paid_cents), 0) AS spent_cents,
      COUNT(CASE WHEN a.status = 'no_show' THEN 1 END) AS no_shows
    FROM clients c LEFT JOIN appointments a ON a.client_id = c.id
    WHERE ${where.join(' AND ')} GROUP BY c.id ORDER BY COALESCE(MAX(a.date), '') DESC, c.name LIMIT 500`).bind(nowMs(env), nowMs(env), today(env, worker), ...binds).all();
  return json({ clients: results });
}

export async function createClient(ctx) {
  const { env, worker } = ctx;
  const b = await readJson(ctx.request);
  const name = str(b.name, { field: 'Name', required: true, max: 60 });
  const phone = b.phone ? phoneParam(b.phone, 'Phone', worker.country) : null;
  if (phone && (await env.DB.prepare('SELECT 1 FROM clients WHERE worker_id = ? AND phone = ?').bind(worker.id, phone).first())) throw new HttpError(409, 'A client with this number already exists');
  const relation = ['client', 'partner', 'friend', 'family', 'blocked'].includes(b.relation) ? b.relation : 'client';
  const id = randomId();
  await env.DB.prepare('INSERT INTO clients (id, worker_id, name, phone, notes, relation, instagram_handle, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, worker.id, name, phone, str(b.notes, { field: 'Notes', max: 1000 }) || '', relation, (str(b.instagram_handle, { field: 'Instagram', max: 60 }) || '').replace(/^@/, '') || null, nowMs(env)).run();
  return json({ client: await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first() }, 201);
}

export async function getClient(ctx) {
  const { env, worker, params } = ctx;
  const c = await env.DB.prepare('SELECT * FROM clients WHERE id = ? AND worker_id = ?').bind(params.id, worker.id).first();
  if (!c) throw notFound('Client not found');
  const { results } = await env.DB.prepare('SELECT * FROM appointments WHERE client_id = ? AND worker_id = ? ORDER BY date DESC, start_min DESC LIMIT 200').bind(c.id, worker.id).all();
  const visits = await withServices(env, results);
  const now = nowMs(env);
  const done = visits.filter((v) => v.status === 'done' && v.start_at <= now);
  return json({
    client: c,
    visits: visits.map((v) => ({ ...v, owed_cents: ['arrived', 'done'].includes(v.status) ? Math.max(0, v.total_cents - v.paid_cents) : 0 })),
    totals: {
      visits: done.length,
      spent_cents: visits.reduce((s, v) => s + v.paid_cents, 0),
      owed_cents: visits.filter((v) => ['arrived', 'done'].includes(v.status)).reduce((s, v) => s + Math.max(0, v.total_cents - v.paid_cents), 0),
      no_shows: visits.filter((v) => v.status === 'no_show').length,
      first_visit: done.length ? done[done.length - 1].date : null,
    },
    whatsapp_link: c.phone ? `https://wa.me/${c.phone}` : null,
    sms_link: c.phone ? `sms:+${c.phone}` : null,
  });
}

export async function updateClient(ctx) {
  const { env, worker, params } = ctx;
  const b = await readJson(ctx.request);
  const sets = {};
  if ('name' in b) sets.name = str(b.name, { field: 'Name', required: true, max: 60 });
  if ('phone' in b) sets.phone = b.phone ? phoneParam(b.phone, 'Phone', worker.country) : null;
  if ('notes' in b) sets.notes = str(b.notes, { field: 'Notes', max: 1000 }) || '';
  if ('instagram_handle' in b) sets.instagram_handle = (str(b.instagram_handle, { field: 'Instagram', max: 60 }) || '').replace(/^@/, '') || null;
  if ('relation' in b) { if (!['client', 'partner', 'friend', 'family', 'blocked'].includes(b.relation)) throw bad('Unknown type'); sets.relation = b.relation; }
  const keys = Object.keys(sets);
  if (!keys.length) throw bad('Nothing to change');
  try {
    const r = await env.DB.prepare(`UPDATE clients SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND worker_id = ?`).bind(...keys.map((k) => sets[k]), params.id, worker.id).run();
    if (!r.meta.changes) throw notFound('Client not found');
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Another client already has this number');
    throw e;
  }
  return json({ client: await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(params.id).first() });
}

// ---------- rebook nudges ----------
export async function rebookList(ctx) {
  return json({ nudges: await rebookNudges(ctx.env, ctx.worker, ctx.baseUrl) });
}

export async function rebookSent(ctx) {
  if (!(await markNudged(ctx.env, ctx.worker.id, ctx.params.clientId))) throw notFound('Client not found');
  return json({ ok: true });
}

// ---------- stats ----------
export async function stats(ctx) {
  const d = int(ctx.url.searchParams.get('days') || 30, { field: 'days', min: 7, max: 365 });
  return json(await workerStats(ctx.env, ctx.worker, d));
}

// ---------- notices & billing ----------
export async function notices(ctx) {
  const { results } = await ctx.env.DB.prepare('SELECT * FROM notices WHERE worker_id = ? ORDER BY created_at DESC LIMIT 30').bind(ctx.worker.id).all();
  return json({ notices: results });
}

export async function readNotice(ctx) {
  await ctx.env.DB.prepare('UPDATE notices SET read_at = ? WHERE id = ? AND worker_id = ?').bind(nowMs(ctx.env), ctx.params.id, ctx.worker.id).run();
  return json({ ok: true });
}

/** My plan: the free trial, then US$25 a month, paid online once a payment provider is connected. */
export async function billing(ctx) {
  const { env } = ctx;
  let worker = ctx.worker;
  const provider = await billingProvider(env);
  // Coming back from PayPal (or a payment PayPal has not told us about yet): read it from PayPal, at most every 20 seconds.
  if (provider?.name === 'paypal' && worker.paypal_sub_id && worker.paypal_status !== 'CANCELLED' && worker.paypal_status !== 'EXPIRED'
    && (!worker.paypal_synced_at || nowMs(env) - worker.paypal_synced_at > 20000)) {
    try {
      await syncSubscription(env, worker.paypal_sub_id, { expectWorker: worker.id });
    } catch (e) { console.error('PayPal sync on My plan failed', e.message); }
    await env.DB.prepare('UPDATE workers SET paypal_synced_at = ? WHERE id = ?').bind(nowMs(env), worker.id).run();
    worker = await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(worker.id).first();
  }
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(worker.plan).first();
  const { results } = await env.DB.prepare('SELECT amount_cents, currency, method, provider, months, period_from, period_to, created_at FROM subscription_payments WHERE worker_id = ? ORDER BY created_at DESC LIMIT 24').bind(worker.id).all();
  const contact = env.OWNER_WHATSAPP ? normalizePhone(String(env.OWNER_WHATSAPP), 'US') : null;
  const ppOn = !!worker.paypal_sub_id && ['ACTIVE', 'APPROVED'].includes(worker.paypal_status);
  return json({
    plan: plan ? { id: plan.id, name: plan.name, price_cents: plan.price_cents, currency: plan.currency } : null,
    price_text: plan ? `${planPrice(plan.price_cents, plan.currency)} a month` : null,
    access: accessState(worker, today(env, worker), env),
    paid_until: worker.paid_until,
    trial_ends: worker.trial_ends,
    online_ready: !!provider,
    provider: provider ? provider.name : null,
    paypal: provider?.name === 'paypal' ? {
      on: ppOn,
      status: worker.paypal_status || null,
      next_payment: ppOn ? worker.paypal_next_billing : null,
      free_days: ppOn ? 0 : freeDaysLeft(worker, ownerToday(env), env),
    } : null,
    contact_whatsapp: contact ? `https://wa.me/${contact}?text=${encodeURIComponent(`Hi, I'd like to pay for my FullChair plan. My link name is ${worker.slug}.`)}` : null,
    history: results,
  });
}

export async function checkout(ctx) {
  const b = await readJson(ctx.request).catch(() => ({}));
  const months = int(b.months ?? 1, { field: 'Months', min: 1, max: 12 }) || 1;
  return json(await startCheckout(ctx.env, ctx.worker, ctx.baseUrl, months));
}

/** GET /api/billing/paypal/buttons: what the page needs to show PayPal's buttons (PayPal and Debit or Credit Card). */
export async function paypalButtons(ctx) {
  const provider = await billingProvider(ctx.env);
  if (provider?.name !== 'paypal') throw new HttpError(503, 'Paying online is coming soon. For now, message us on WhatsApp to pay.', 'billing_not_ready');
  return json(await buttonsSetup(ctx.env, ctx.worker));
}

/** POST /api/billing/paypal/approved: the barber finished in PayPal's window. Checked with PayPal before anything changes. */
export async function paypalApproved(ctx) {
  const b = await readJson(ctx.request).catch(() => ({}));
  const r = await approvedFromButtons(ctx.env, ctx.worker, b.subscription_id);
  return json({ ok: true, status: r?.paypal_status || null, next_payment: r?.paypal_next_billing || null, paid_until: r?.paid_until || null });
}

/** POST /api/billing/paypal/stop: the barber stops the PayPal monthly payment. Time already paid is kept. */
export async function stopPaypal(ctx) {
  const { env, worker } = ctx;
  if (!worker.paypal_sub_id || !['ACTIVE', 'APPROVED', 'SUSPENDED', 'APPROVAL_PENDING'].includes(worker.paypal_status)) throw bad('PayPal monthly payment is not on.', 'paypal_not_on');
  await cancelSubscription(env, null, worker.paypal_sub_id, 'Stopped by the barber in FullChair');
  await syncSubscription(env, worker.paypal_sub_id, { expectWorker: worker.id }).catch(() => {});
  await env.DB.prepare(`UPDATE workers SET paypal_status = 'CANCELLED', paypal_next_billing = NULL WHERE id = ? AND paypal_sub_id = ?`).bind(worker.id, worker.paypal_sub_id).run();
  return json({ ok: true });
}

/** GET /connect/paypal/return: PayPal sends the barber back here after they agree. Reads the subscription from PayPal. */
export async function paypalReturn(ctx) {
  const { env, url, request } = ctx;
  let subId = url.searchParams.get('subscription_id') || '';
  if (!/^I-[A-Z0-9]{6,40}$/.test(subId)) {
    const { readSession } = await import('../lib/auth.js');
    const s = await readSession(env, request, 'worker').catch(() => null);
    const w = s && (await env.DB.prepare('SELECT paypal_sub_id FROM workers WHERE id = ?').bind(s.worker_id).first());
    subId = w?.paypal_sub_id || '';
  }
  if (subId) await syncSubscription(env, subId).catch((e) => console.error('PayPal return sync failed', e.message));
  return new Response(null, { status: 302, headers: { location: `${ctx.baseUrl}/app#/billing?paid=1`, 'cache-control': 'no-store' } });
}

// ---------- activity tracking for the owner dashboard ----------
export async function touchActivity(env, worker) {
  const now = nowMs(env);
  const d = localNow(worker.timezone, now).date;
  const stmts = [env.DB.prepare('INSERT OR IGNORE INTO activity_days (worker_id, date) VALUES (?, ?)').bind(worker.id, d)];
  if (!worker.last_active_at || now - worker.last_active_at > 5 * 60000) stmts.push(env.DB.prepare('UPDATE workers SET last_active_at = ? WHERE id = ?').bind(now, worker.id));
  await env.DB.batch(stmts);
}

export { normalizePhone, freeSlots };

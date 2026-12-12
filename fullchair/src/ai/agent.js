// AI booking replies on WhatsApp Business and Instagram DMs.
//
// Hard rules, enforced in code (not left to the AI):
//  1. Never replies to anyone the worker marked partner, friend, family or blocked.
//  2. Only replies to booking messages (book, ask for free times, cancel, or the next step of a booking).
//     Anything else gets no reply at all, so the worker answers it personally.
//  3. Every reply is a fixed template below. The AI only reads messages; it never writes free text.
//  4. Stays quiet when the worker has replied to that chat themselves recently, or paused the AI for that chat.
//  5. Stays quiet when the AI is switched off or the account is not paid up.
import { accessState } from '../lib/access.js';
import { createBooking, freeSlots, findOrCreateClient, loadServices } from '../lib/booking.js';
import { nearest, spreadPick } from '../lib/availability.js';
import { addDays, fmtDate, fmtTime, localNow } from '../lib/time.js';
import { formatMoney, nowMs, normalizePhone, randomId } from '../lib/util.js';
import { firstName } from '../lib/rebook.js';
import { serviceNames } from '../lib/reminders.js';
import { understand } from './understand.js';

export const PERSONAL = ['partner', 'friend', 'family', 'blocked'];
const STATE_TTL = 3 * 3600 * 1000;
const PART_RANGES = { morning: [0, 720], afternoon: [720, 1020], evening: [1020, 1440] };

function humanPauseMs(env) {
  const h = Number(env.AI_HUMAN_PAUSE_HOURS);
  return (Number.isFinite(h) && h >= 0 ? h : 12) * 3600 * 1000;
}

async function findClientFor(env, workerId, channel, contactId) {
  if (channel === 'whatsapp') {
    const phone = normalizePhone('+' + contactId);
    return phone ? env.DB.prepare('SELECT * FROM clients WHERE worker_id = ? AND phone = ?').bind(workerId, phone).first() : null;
  }
  return env.DB.prepare('SELECT * FROM clients WHERE worker_id = ? AND instagram_id = ?').bind(workerId, contactId).first();
}

async function loadConversation(env, workerId, channel, contactId) {
  return env.DB.prepare('SELECT * FROM conversations WHERE worker_id = ? AND channel = ? AND contact_id = ?').bind(workerId, channel, contactId).first();
}

async function saveConversation(env, convo, patch) {
  const now = nowMs(env);
  const next = { ...convo, ...patch, updated_at: now };
  await env.DB.prepare(`INSERT INTO conversations (id, worker_id, channel, contact_id, contact_name, client_id, state, human_until, ai_paused, last_message, last_outcome, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(worker_id, channel, contact_id) DO UPDATE SET contact_name = excluded.contact_name, client_id = excluded.client_id, state = excluded.state,
      human_until = excluded.human_until, ai_paused = excluded.ai_paused, last_message = excluded.last_message, last_outcome = excluded.last_outcome, updated_at = excluded.updated_at`)
    .bind(next.id, next.worker_id, next.channel, next.contact_id, next.contact_name || '', next.client_id || null,
      typeof next.state === 'string' ? next.state : JSON.stringify(next.state || {}), next.human_until || 0, next.ai_paused || 0,
      (next.last_message || '').slice(0, 300), next.last_outcome || '', now).run();
  return next;
}

function filterPart(slots, part) {
  if (!part) return slots;
  const [a, b] = PART_RANGES[part];
  return slots.filter((s) => s >= a && s < b);
}

function offerText(worker, offers, services, lead) {
  const lines = offers.map((o, i) => `${i + 1}. ${fmtDate(o.date)} at ${fmtTime(o.start_min)}`);
  return `${lead || `Here are the next free times for ${serviceNames(services)} with ${worker.business_name}:`}\n${lines.join('\n')}\nReply with the number to book it.`;
}

function menuText(worker, services) {
  const lines = services.map((s, i) => `${i + 1}. ${s.name} (${s.duration_min} min${s.price_cents ? ', ' + formatMoney(s.price_cents, worker.currency) : ''})`);
  return `Hi! Which service would you like to book with ${worker.business_name}?\n${lines.join('\n')}\nReply with the number. For more than one, send the numbers together, like 1 and 3.`;
}

/** Find up to n offers on or after a date, honouring a wanted time or part of day when given. */
async function findOffers(env, worker, duration, { date, time_min, part, n = 3 }) {
  const today = localNow(worker.timezone, nowMs(env)).date;
  const start = date && date >= today ? date : today;
  const last = addDays(today, worker.booking_window_days);
  const offers = [];
  for (let d = start; d <= last && offers.length < n; d = addDays(d, 1)) {
    let slots = filterPart(await freeSlots(env, worker, d, duration), part);
    if (!slots.length) continue;
    if (time_min !== null && time_min !== undefined) slots = nearest(slots, time_min, n - offers.length);
    else if (d === start && date) slots = spreadPick(slots, n - offers.length);
    else slots = slots.slice(0, n - offers.length);
    for (const s of slots) offers.push({ date: d, start_min: s });
    if (date && offers.length) break; // a specific day was asked: show that day's options only
  }
  return offers;
}

/**
 * Handle one incoming message. Returns { reply: string|null, outcome } and never throws for normal flows.
 * deps.send(text) is called by the caller; this function only decides.
 */
export async function handleMessage(env, worker, { channel, contactId, contactName = '', text }) {
  const now = nowMs(env);
  const today = localNow(worker.timezone, now).date;

  if (!worker.ai_enabled) return { reply: null, outcome: 'ai_off' };
  if (!accessState(worker, today, env).usable) return { reply: null, outcome: 'account_off' };
  if (!worker.accepting_bookings) return { reply: null, outcome: 'not_accepting' };

  const client = await findClientFor(env, worker.id, channel, contactId);
  if (client && PERSONAL.includes(client.relation)) return { reply: null, outcome: 'personal_contact' };

  let convo = await loadConversation(env, worker.id, channel, contactId);
  if (!convo) convo = { id: randomId(), worker_id: worker.id, channel, contact_id: contactId, contact_name: contactName, client_id: client?.id || null, state: '{}', human_until: 0, ai_paused: 0 };
  if (contactName) convo.contact_name = contactName;
  if (convo.ai_paused) return { reply: null, outcome: 'paused_for_chat' };
  if (convo.human_until > now) return { reply: null, outcome: 'worker_replying' };
  if (typeof text !== 'string' || !text.trim()) return { reply: null, outcome: 'not_text' };

  let state = {};
  try { state = JSON.parse(convo.state || '{}'); } catch { state = {}; }
  if (state.at && now - state.at > STATE_TTL) state = {};

  const { results: services } = await env.DB.prepare('SELECT * FROM services WHERE worker_id = ? AND active = 1 ORDER BY sort, created_at').bind(worker.id).all();
  if (!services.length) return { reply: null, outcome: 'no_services' };

  const u = await understand(env, { text, worker, services, today, state, channel });

  const finish = async (reply, outcome, nextState = {}) => {
    await saveConversation(env, convo, {
      state: JSON.stringify(Object.keys(nextState).length ? { ...nextState, at: now } : {}),
      last_message: text, last_outcome: outcome, client_id: convo.client_id || client?.id || null,
    });
    return { reply, outcome };
  };

  // ----- answers to our own questions -----
  if (state.step === 'pick_service' && (u.intent === 'choice' || /\d/.test(text))) {
    const nums = (text.match(/\d{1,2}/g) || []).map(Number).filter((x) => x >= 1 && x <= services.length);
    if (nums.length) {
      state.service_ids = [...new Set(nums.map((x) => services[x - 1].id))];
      return plan(state);
    }
  }
  if (state.step === 'pick_slot' && (u.intent === 'choice' || (u.intent === 'yes' && state.offers?.length === 1))) {
    const idx = u.intent === 'yes' ? 0 : (u.choice || 0) - 1;
    const offer = state.offers?.[idx];
    if (offer) return book({ ...state, date: offer.date, start_min: offer.start_min });
  }
  if (state.step === 'need_name') {
    const name = (u.name || text).replace(/[^\p{L}\p{M}\s'.-]/gu, '').trim().slice(0, 60);
    if (name.length >= 2) return book({ ...state, name });
  }
  if (state.step === 'confirm_cancel') {
    if (u.intent === 'yes') {
      const r = await env.DB.prepare(`UPDATE appointments SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ? AND worker_id = ? AND status = 'booked'`)
        .bind(now, now, state.cancel_id, worker.id).run();
      return finish(r.meta.changes ? `Done, your booking with ${worker.business_name} is cancelled. Message anytime to book again.` : `That booking was already changed. ${worker.business_name} will get back to you.`, 'cancelled');
    }
    if (u.intent === 'no') return finish(`No problem, your booking stays as it is.`, 'cancel_kept');
  }

  // ----- fresh requests -----
  if (u.intent === 'cancel') {
    const me = client || (await findClientFor(env, worker.id, channel, contactId));
    if (!me) return finish(null, 'cancel_no_booking');
    const next = await env.DB.prepare(`SELECT a.* FROM appointments a WHERE a.worker_id = ? AND a.client_id = ? AND a.status = 'booked' AND a.start_at > ? ORDER BY a.start_at LIMIT 1`)
      .bind(worker.id, me.id, now).first();
    if (!next) return finish(`I can't find an upcoming booking for you with ${worker.business_name}. ${worker.business_name} will reply personally.`, 'cancel_none');
    const { results: svc } = await env.DB.prepare('SELECT name FROM appointment_services WHERE appointment_id = ? ORDER BY position').bind(next.id).all();
    return finish(`Do you want to cancel your ${serviceNames(svc)} on ${fmtDate(next.date)} at ${fmtTime(next.start_min)}? Reply YES to cancel or NO to keep it.`, 'cancel_asked',
      { step: 'confirm_cancel', cancel_id: next.id });
  }

  if (u.intent === 'book' || u.intent === 'availability' || (state.step && (u.service_ids.length || u.date || u.time_min !== null))) {
    const merged = {
      service_ids: u.service_ids.length ? u.service_ids : state.service_ids || [],
      date: u.date || (u.time_min !== null ? state.date : null) || null,
      time_min: u.time_min ?? null,
      part: u.part_of_day || null,
      name: u.name || state.name || null,
    };
    if (!merged.service_ids.length && services.length === 1) merged.service_ids = [services[0].id];
    return plan(merged);
  }

  // Not a booking message: stay silent so the worker can answer personally.
  return finish(null, 'not_booking', state.step ? state : {});

  // ----- helpers that close over the request -----
  async function plan(s) {
    if (!s.service_ids?.length) return finish(menuText(worker, services), 'asked_service', { ...s, step: 'pick_service' });
    let chosen;
    try { chosen = await loadServices(env, worker.id, s.service_ids); } catch { return finish(menuText(worker, services), 'asked_service', { step: 'pick_service' }); }
    const { duration } = chosen;

    if (s.date && s.time_min !== null && s.time_min !== undefined) {
      const slots = await freeSlots(env, worker, s.date, duration);
      if (slots.includes(s.time_min)) return book({ ...s, start_min: s.time_min });
      const offers = await findOffers(env, worker, duration, { date: s.date, time_min: s.time_min, part: null });
      if (offers.length) return finish(offerText(worker, offers, chosen.services, `${fmtTime(s.time_min)} on ${fmtDate(s.date)} is taken. The closest free times are:`), 'offered', { ...s, step: 'pick_slot', offers });
      const later = await findOffers(env, worker, duration, { date: addDays(s.date, 1), time_min: s.time_min, part: null });
      if (later.length) return finish(offerText(worker, later, chosen.services, `${fmtDate(s.date)} is fully booked. The next free times are:`), 'offered', { ...s, step: 'pick_slot', offers: later });
      return finish(`Sorry, there are no free times for ${serviceNames(chosen.services)} in the next ${worker.booking_window_days} days. ${worker.business_name} will reply personally.`, 'no_times');
    }
    const offers = await findOffers(env, worker, duration, { date: s.date, time_min: s.time_min, part: s.part, n: s.date ? 4 : 3 });
    if (offers.length) {
      const lead = s.date && offers[0].date === s.date ? `Free times on ${fmtDate(s.date)} for ${serviceNames(chosen.services)}:` : s.date ? `${fmtDate(s.date)} is fully booked. The next free times are:` : undefined;
      return finish(offerText(worker, offers, chosen.services, lead), 'offered', { ...s, step: 'pick_slot', offers });
    }
    return finish(`Sorry, there are no free times for ${serviceNames(chosen.services)} in the next ${worker.booking_window_days} days. ${worker.business_name} will reply personally.`, 'no_times');
  }

  async function book(s) {
    const name = s.name || convo.contact_name || client?.name || null;
    if (!name) return finish(`Almost done. What name should I put the booking under?`, 'asked_name', { ...s, step: 'need_name' });
    const identity = channel === 'whatsapp' ? { phone: normalizePhone('+' + contactId) } : { instagram_id: contactId };
    const me = client || (await findOrCreateClient(env, worker.id, { name, ...identity }));
    if (PERSONAL.includes(me.relation)) return finish(null, 'personal_contact');
    convo.client_id = me.id;
    try {
      const appt = await createBooking(env, worker, {
        clientId: me.id, serviceIds: s.service_ids, date: s.date, start_min: s.start_min,
        source: channel === 'whatsapp' ? 'ai_whatsapp' : 'ai_instagram', mode: 'online',
      });
      const base = env.APP_URL || '';
      return finish(`You're booked, ${firstName(name)}: ${serviceNames(appt.services)} with ${worker.business_name} on ${fmtDate(appt.date, true)} at ${fmtTime(appt.start_min)}. To change or cancel: ${base}/c/${appt.manage_token}`, 'booked');
    } catch (e) {
      if (e.status === 409) {
        const chosen = await loadServices(env, worker.id, s.service_ids);
        const offers = await findOffers(env, worker, chosen.duration, { date: s.date, time_min: s.start_min, part: null });
        if (offers.length) return finish(offerText(worker, offers, chosen.services, `Sorry, that time was just taken. The closest free times are:`), 'offered', { ...s, step: 'pick_slot', offers });
        return finish(`Sorry, that time was just taken and there are no other free times that day. ${worker.business_name} will reply personally.`, 'no_times');
      }
      throw e;
    }
  }
}

/** The worker typed a reply themselves in WhatsApp Business or Instagram: the AI steps back from that chat. */
export async function noteHumanReply(env, worker, channel, contactId) {
  const now = nowMs(env);
  let convo = await loadConversation(env, worker.id, channel, contactId);
  if (!convo) convo = { id: randomId(), worker_id: worker.id, channel, contact_id: contactId, state: '{}', ai_paused: 0 };
  await saveConversation(env, convo, { human_until: now + humanPauseMs(env), state: '{}', last_outcome: 'worker_replied' });
}

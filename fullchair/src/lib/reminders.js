// Appointment reminders.
// Without the WhatsApp API: the worker taps "Remind" and their own WhatsApp opens with the message ready.
// With the WhatsApp API connected: the cron job sends an approved template message automatically.
import { accessState } from './access.js';
import { addDays, fmtDate, fmtTime, localNow } from './time.js';
import { nowMs, smsLink, waLink } from './util.js';
import { firstName } from './rebook.js';
import { waSendTemplate } from '../messaging/meta.js';

export function whenWords(worker, date, nowMsValue) {
  const today = localNow(worker.timezone, nowMsValue).date;
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  return 'on ' + fmtDate(date, true);
}

export function serviceNames(services) {
  const names = services.map((s) => s.name);
  if (names.length <= 1) return names[0] || 'appointment';
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

export function reminderText(worker, appt, baseUrl, nowMsValue) {
  return `Hi ${firstName(appt.client_name)}, this is a reminder from ${worker.business_name}: your ${serviceNames(appt.services)} is ${whenWords(worker, appt.date, nowMsValue)} at ${fmtTime(appt.start_min)}. Need to change it? ${baseUrl}/c/${appt.manage_token}`;
}

export function reminderLink(worker, appt, baseUrl, nowMsValue) {
  if (!appt.client_phone) return null;
  return waLink(appt.client_phone, reminderText(worker, appt, baseUrl, nowMsValue));
}

/** The same reminder as a text message, for clients who do not use WhatsApp (most US clients). */
export function reminderSmsLink(worker, appt, baseUrl, nowMsValue) {
  if (!appt.client_phone) return null;
  return smsLink(appt.client_phone, reminderText(worker, appt, baseUrl, nowMsValue));
}

/** Cron: send due reminders through the WhatsApp API for workers who connected it. */
export async function sendDueReminders(env) {
  const now = nowMs(env);
  const { results } = await env.DB.prepare(`SELECT a.id, a.worker_id, a.date, a.start_min, a.start_at, c.name AS client_name, c.phone AS client_phone,
      w.business_name, w.timezone, w.reminder_hours, w.status, w.paid_until, w.trial_ends, ch.external_id, ch.access_token
    FROM appointments a
    JOIN workers w ON w.id = a.worker_id
    JOIN clients c ON c.id = a.client_id
    JOIN channels ch ON ch.worker_id = a.worker_id AND ch.kind = 'whatsapp' AND ch.status = 'connected'
    WHERE a.status = 'booked' AND a.reminder_sent_at IS NULL AND a.start_at > ? AND a.start_at <= ? + w.reminder_hours * 3600000
      AND w.auto_reminders = 1 AND c.phone IS NOT NULL AND c.relation != 'blocked'
    LIMIT 200`).bind(now, now).all();
  let sent = 0;
  const errors = [];
  for (const r of results) {
    const today = localNow(r.timezone, now).date;
    if (!accessState(r, today, env).usable) continue;
    // Claim it first so two cron runs never send twice.
    const claim = await env.DB.prepare('UPDATE appointments SET reminder_sent_at = ? WHERE id = ? AND reminder_sent_at IS NULL').bind(now, r.id).run();
    if (!claim.meta.changes) continue;
    try {
      const { results: svc } = await env.DB.prepare('SELECT name FROM appointment_services WHERE appointment_id = ? ORDER BY position').bind(r.id).all();
      await waSendTemplate(env, { external_id: r.external_id, access_token: r.access_token }, r.client_phone,
        env.WA_REMINDER_TEMPLATE || 'appointment_reminder', env.WA_TEMPLATE_LANG || 'en',
        [firstName(r.client_name), r.business_name, serviceNames(svc), `${fmtDate(r.date, true)} at ${fmtTime(r.start_min)}`]);
      sent++;
    } catch (e) {
      await env.DB.prepare('UPDATE appointments SET reminder_sent_at = NULL WHERE id = ?').bind(r.id).run();
      errors.push({ id: r.id, error: e.message });
    }
  }
  return { checked: results.length, sent, errors };
}

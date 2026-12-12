// Receipts for a finished, paid visit.
// Without the WhatsApp API: the worker taps "Send receipt" and their own WhatsApp opens with it ready.
// With the WhatsApp API connected: FullChair sends it by itself (an approved Utility template), right after
// the visit is Done and Paid, with the cron job as a safety net.
import { accessState } from './access.js';
import { fmtDate, fmtTime, localNow } from './time.js';
import { formatMoney, nowMs, smsLink, waLink } from './util.js';
import { firstName } from './rebook.js';
import { serviceNames } from './reminders.js';
import { waSendTemplate } from '../messaging/meta.js';

const METHOD_WORDS = { cash: 'cash', transfer: 'transfer', card: 'card', cashapp: 'Cash App', zelle: 'Zelle' };
const PERSONAL = ['partner', 'friend', 'family', 'blocked'];

/** A receipt is ready once the visit is paid in full. Paying before the visit starts is fine. */
export function receiptReady(a) {
  return ['booked', 'arrived', 'done'].includes(a.status) && a.paid_cents > 0 && a.paid_cents >= a.total_cents;
}

export function methodWords(payments) {
  const seen = [...new Set(payments.map((p) => METHOD_WORDS[p.method] || p.method))];
  if (seen.length <= 1) return seen[0] || '';
  return seen.slice(0, -1).join(', ') + ' and ' + seen[seen.length - 1];
}

export function receiptNumber(a) {
  return String(a.id).replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase();
}

/** The receipt as one WhatsApp message. Everything comes from the booking. */
export function receiptText(worker, a, payments, baseUrl) {
  const cur = worker.currency;
  const lines = [
    `Receipt from ${worker.business_name}`,
    `No. ${receiptNumber(a)}`,
    ...(worker.location ? [`Address: ${worker.location}`] : []),
    '',
    `Client: ${a.client_name}`,
    `Date: ${fmtDate(a.date, true)} at ${fmtTime(a.start_min)}`,
    '',
    ...a.services.map((s) => `${s.name}: ${formatMoney(s.price_cents, cur)}`),
    `Total: ${formatMoney(a.total_cents, cur)}`,
    `Paid: ${formatMoney(a.paid_cents, cur)}${payments.length ? ` by ${methodWords(payments)}` : ''}`,
    '',
    `Thank you for coming!${baseUrl ? ` Book your next visit: ${baseUrl}/b/${worker.slug}` : ''}`,
  ];
  return lines.join('\n');
}

export async function loadPayments(env, appointmentId) {
  const { results } = await env.DB.prepare('SELECT amount_cents, method, paid_date FROM payments WHERE appointment_id = ? ORDER BY paid_at').bind(appointmentId).all();
  return results;
}

export async function whatsappChannel(env, workerId) {
  return env.DB.prepare(`SELECT external_id, access_token FROM channels WHERE worker_id = ? AND kind = 'whatsapp' AND status = 'connected'`).bind(workerId).first();
}

/** Everything the "Send receipt" screen needs. */
export async function receiptFor(env, worker, a, baseUrl) {
  const payments = await loadPayments(env, a.id);
  const text = receiptText(worker, a, payments, baseUrl);
  const channel = await whatsappChannel(env, worker.id);
  return {
    ready: receiptReady(a),
    text,
    whatsapp_link: a.client_phone ? waLink(a.client_phone, text) : null,
    sms_link: a.client_phone ? smsLink(a.client_phone, text) : null,
    can_send_from_app: !!(channel && a.client_phone),
    auto: !!(channel && worker.auto_receipts),
    sent_at: a.receipt_sent_at || null,
    sent_via: a.receipt_via || null,
  };
}

/** The template's 6 numbered fields, in order. */
export function receiptParams(worker, a, payments) {
  const cur = worker.currency;
  return [
    firstName(a.client_name),
    worker.business_name,
    serviceNames(a.services),
    `${fmtDate(a.date, true)} at ${fmtTime(a.start_min)}`,
    formatMoney(a.total_cents, cur),
    `${formatMoney(a.paid_cents, cur)}${payments.length ? ` by ${methodWords(payments)}` : ''}`,
  ];
}

/** Send one receipt through the worker's connected WhatsApp. Claims it first so it never goes twice. */
export async function sendReceiptByApi(env, worker, a, channel) {
  const now = nowMs(env);
  const claim = await env.DB.prepare(`UPDATE appointments SET receipt_sent_at = ?, receipt_via = 'whatsapp_api' WHERE id = ? AND receipt_sent_at IS NULL`).bind(now, a.id).run();
  if (!claim.meta.changes) return false;
  try {
    const payments = await loadPayments(env, a.id);
    await waSendTemplate(env, channel, a.client_phone, env.WA_RECEIPT_TEMPLATE || 'visit_receipt', env.WA_TEMPLATE_LANG || 'en', receiptParams(worker, a, payments));
    return true;
  } catch (e) {
    await env.DB.prepare('UPDATE appointments SET receipt_sent_at = NULL, receipt_via = NULL WHERE id = ?').bind(a.id).run();
    throw e;
  }
}

/**
 * Automatic receipts: visits done and paid in full in the last 24 hours, for workers with WhatsApp connected and
 * automatic receipts on. Never to partner, friend or family. Pass appointmentId to send just that one (right after paying).
 */
export async function sendDueReceipts(env, { appointmentId } = {}) {
  const now = nowMs(env);
  const { results } = await env.DB.prepare(`SELECT a.id, a.worker_id, a.date, a.start_min, a.status, a.total_cents, a.paid_cents,
      c.name AS client_name, c.phone AS client_phone, c.relation AS client_relation,
      w.business_name, w.slug, w.location, w.currency, w.timezone, w.status AS worker_status, w.paid_until, w.trial_ends, ch.external_id, ch.access_token
    FROM appointments a
    JOIN workers w ON w.id = a.worker_id
    JOIN clients c ON c.id = a.client_id
    JOIN channels ch ON ch.worker_id = a.worker_id AND ch.kind = 'whatsapp' AND ch.status = 'connected'
    WHERE a.status = 'done' AND a.receipt_sent_at IS NULL AND a.paid_cents > 0 AND a.paid_cents >= a.total_cents
      AND a.updated_at >= ? AND w.auto_receipts = 1 AND c.phone IS NOT NULL ${appointmentId ? 'AND a.id = ?' : ''}
    LIMIT 200`).bind(...(appointmentId ? [now - 86400000, appointmentId] : [now - 86400000])).all();
  let sent = 0;
  const errors = [];
  for (const r of results) {
    if (PERSONAL.includes(r.client_relation)) continue;
    const today = localNow(r.timezone, now).date;
    if (!accessState({ status: r.worker_status, paid_until: r.paid_until, trial_ends: r.trial_ends }, today, env).usable) continue;
    const { results: services } = await env.DB.prepare('SELECT name, price_cents FROM appointment_services WHERE appointment_id = ? ORDER BY position').bind(r.id).all();
    const worker = { business_name: r.business_name, slug: r.slug, location: r.location, currency: r.currency };
    try {
      if (await sendReceiptByApi(env, worker, { ...r, services }, { external_id: r.external_id, access_token: r.access_token })) sent++;
    } catch (e) {
      errors.push({ id: r.id, error: e.message });
    }
  }
  return { checked: results.length, sent, errors };
}

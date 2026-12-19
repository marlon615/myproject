// Shortage alerts by email (no text messages). Sent through Resend with the RESEND_API_KEY secret and the
// EMAIL_FROM address (a domain verified with Resend). With either missing, nothing breaks: the alert is held,
// it still shows on the owner's dashboard, and the dashboard says email alerts need setting up.
import { settingsWith, fuelName, fmtVol, fmtMoney, fmtDateTime } from '../../public/shared/core.js';
import { APP_NAME, COMPANY } from './util.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const emailReady = (env) => Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);

export function alertAddresses(settings) {
  const s = settingsWith(settings);
  return (Array.isArray(s.alert_emails) ? s.alert_emails : []).filter(Boolean).slice(0, 5);
}

export function shortageEmail({ station, delivery, settings, reportUrl, business }) {
  const s = settingsWith(settings);
  const r = delivery.result;
  const short = (r.tanks || []).filter((l) => l.status === 'short');
  const fuels = [...new Set(short.map((l) => fuelName(s, l.fuel)))].join(' and ');
  const when = fmtDateTime(delivery.finished_at || delivery.started_at, s.timezone);
  const subject = `Short delivery at ${station.name}: ${fmtVol(r.short_litres, s.unit)} of ${fuels} (${fmtMoney(r.short_money, s.currency)})`;
  const rows = short.map((l) => [`${l.tank_name}, ${fuelName(s, l.fuel)}`, fmtVol(l.expected, s.unit), fmtVol(l.measured, s.unit), `${fmtVol(l.short_litres, s.unit)} · ${fmtMoney(l.short_money, s.currency)}`]);
  const facts = [['Station', `${station.name}${station.address ? ', ' + station.address : ''}`], ['Delivered', when], ['Fuel company', delivery.supplier_name], ['Driver', delivery.driver_name], ['Truck', delivery.truck_no], ['Ticket no.', delivery.ticket?.number], ['Received by', delivery.by]].filter(([, v]) => v);
  const text = [
    `A delivery at ${station.name} came up short.`,
    '',
    `Short: ${fmtVol(r.short_litres, s.unit)}, worth ${fmtMoney(r.short_money, s.currency)}.`,
    ...short.map((l) => `- ${l.tank_name} (${fuelName(s, l.fuel)}): ticket ${fmtVol(l.expected, s.unit)}, went in ${fmtVol(l.measured, s.unit)}, short ${fmtVol(l.short_litres, s.unit)} (${fmtMoney(l.short_money, s.currency)})`),
    '',
    ...facts.map(([k, v]) => `${k}: ${v}`),
    '',
    `The readings before and after, the ticket photo and the signatures are in the proof report: ${reportUrl}`,
    '',
    `${APP_NAME} · ${COMPANY}`,
  ].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f3f6f8;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#14212b">
<div style="max-width:620px;margin:0 auto;padding:22px 14px">
<div style="background:#b42318;color:#fff;border-radius:14px 14px 0 0;padding:18px 22px"><div style="font-size:14px;opacity:.9">${esc(business || '')}</div>
<div style="font-size:26px;font-weight:800;margin-top:4px">Short ${esc(fmtVol(r.short_litres, s.unit))} · ${esc(fmtMoney(r.short_money, s.currency))}</div>
<div style="font-size:15px;margin-top:4px">${esc(fuels)} at ${esc(station.name)}</div></div>
<div style="background:#fff;border:1px solid #dde4ea;border-top:0;border-radius:0 0 14px 14px;padding:20px 22px">
<table style="border-collapse:collapse;width:100%;font-size:14px;margin-bottom:16px"><tr>${['Tank', 'Ticket', 'Went in', 'Short'].map((h, i) => `<th style="text-align:${i ? 'right' : 'left'};color:#5b6b77;padding:6px;border-bottom:1px solid #dde4ea">${h}</th>`).join('')}</tr>
${rows.map((row) => `<tr>${row.map((c, i) => `<td style="text-align:${i ? 'right' : 'left'};padding:8px 6px;border-bottom:1px solid #eef2f5;${i === 3 ? 'color:#b42318;font-weight:700' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</table>
<table style="font-size:14px;border-collapse:collapse">${facts.map(([k, v]) => `<tr><td style="color:#5b6b77;padding:3px 14px 3px 0">${esc(k)}</td><td style="font-weight:600">${esc(v)}</td></tr>`).join('')}</table>
<p style="margin:20px 0 0"><a href="${esc(reportUrl)}" style="display:inline-block;background:#0b4a63;color:#fff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700">Open the proof report</a></p>
<p style="color:#5b6b77;font-size:13px;margin:14px 0 0">The report has the tank readings before and after, the ticket photo, which compartment went into which tank, and both signatures.</p>
</div><p style="color:#5b6b77;font-size:12px;margin:12px 4px">${esc(APP_NAME)} · ${esc(COMPANY)}. You get this because your address is set for shortage alerts in ${esc(APP_NAME)} (Settings › Email alerts).</p></div></body></html>`;
  return { subject, text, html };
}

/** Send one email to each address (nobody sees the other addresses). Returns { status, sent, reason }. */
export async function sendEmail(env, to, mail) {
  if (!emailReady(env)) return { status: 'held', sent: 0, reason: 'Email alerts need setting up.' };
  let sent = 0;
  const errors = [];
  for (const addr of [...new Set(to)].slice(0, 5)) {
    try {
      const res = await (env.__fetch || fetch)(env.EMAIL_URL || 'https://api.resend.com/emails', {
        method: 'POST', headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [addr], subject: mail.subject, text: mail.text, html: mail.html }),
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) sent++; else errors.push(String(res.status));
    } catch { errors.push('network'); }
  }
  return { status: sent === to.length ? 'sent' : sent ? 'partly_sent' : 'failed', sent, reason: errors.length ? `Not sent to ${errors.length} address${errors.length === 1 ? '' : 'es'} (${[...new Set(errors)].join(', ')}).` : '' };
}

/** The shortage alert for the owner. Never throws: the delivery is saved whatever happens to the email. */
export async function shortageAlert(env, { account, station, delivery, reportToken }) {
  const s = settingsWith(account.settings);
  if (s.email_alerts === false) return { status: 'off', sent: 0 };
  const to = alertAddresses(s);
  if (!to.length) return { status: 'no_address', sent: 0 };
  try {
    const mail = shortageEmail({ station, delivery, settings: s, reportUrl: `${env.APP_URL || ''}/report/${reportToken}`, business: account.name });
    return await sendEmail(env, to, mail);
  } catch { return { status: 'failed', sent: 0, reason: 'The email could not be made.' }; }
}

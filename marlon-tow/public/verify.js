// The page the receipt QR code opens: is this tow receipt real, and is the tow paid?
import { api, esc, fmtWhen, formatMoney } from './common.js';

async function start() {
  const main = document.getElementById('main');
  const m = /^\/v\/([a-f0-9]{24})\/?$/.exec(location.pathname);
  if (!m) { main.innerHTML = '<div class="big-status red"><div class="w">NOT FOUND</div></div>'; return; }
  let d;
  try {
    d = await api('GET', `/api/v/${m[1]}`);
  } catch (e) {
    main.innerHTML = e.status === 404
      ? `<div class="big-status red"><div class="w">RECEIPT NOT FOUND</div><div>${esc(e.message)}</div></div><p class="soft center">Do not release the vehicle. Call the tow company.</p>`
      : `<div class="empty"><div class="ic">📶</div><p>${esc(e.message)}</p></div>`;
    return;
  }
  const fmt = (x) => formatMoney(x, d.company.currency);
  const tz = d.company.timezone;
  const r = d.receipt;
  const j = d.job;
  let big;
  if (r.void) big = `<div class="big-status red"><div class="w">VOID RECEIPT</div><div>This receipt was cancelled by ${esc(d.company.name)}.</div></div>`;
  else if (j.status === 'released') big = `<div class="big-status green"><div class="w">RELEASED</div><div>${esc(fmtWhen(j.released_at, tz))}</div></div>`;
  else if (d.now.paid_in_full) big = `<div class="big-status green"><div class="w">TOW PAID ✓</div><div>Paid in full to ${esc(d.company.name)}</div></div>`;
  else if (d.now.release_approved) big = `<div class="big-status amber"><div class="w">RELEASE APPROVED</div><div>${esc(fmt(d.now.balance))} still owed, but the tow company approved release.</div></div>`;
  else big = `<div class="big-status red"><div class="w">NOT PAID IN FULL</div><div>${esc(fmt(d.now.balance))} still owed to ${esc(d.company.name)}</div></div>`;
  const vehicle = [j.plate, [j.colour, j.make, j.model].filter(Boolean).join(' ') || j.vehicle_desc].filter(Boolean).join(' · ');
  main.innerHTML = `${big}
    <div class="card"><h2>${esc(d.company.name)}</h2>
      <dl class="kv">
        <dt>Receipt</dt><dd><b>${esc(r.no)}</b></dd>
        <dt>Amount</dt><dd>${esc(fmt(r.amount_minor))} · ${esc(r.method)}</dd>
        <dt>Paid</dt><dd>${esc(fmtWhen(r.paid_at, tz))}</dd>
        <dt>Job</dt><dd>${esc(j.job_no)} · ${esc(j.type)}</dd>
        <dt>Vehicle</dt><dd>${esc(vehicle || 'Vehicle')}</dd>
        ${j.held_at ? `<dt>Held at</dt><dd>${esc(j.held_at)}</dd>` : ''}
        <dt>Bill now</dt><dd>${esc(fmt(d.now.total))} total, ${esc(fmt(d.now.paid))} paid</dd>
        ${d.company.phone ? `<dt>Phone</dt><dd><a href="tel:${esc(d.company.phone)}">${esc(d.company.phone)}</a></dd>` : ''}
      </dl></div>
    ${r.newer_receipts ? `<p class="soft">There ${r.newer_receipts === 1 ? 'is 1 later receipt' : `are ${r.newer_receipts} later receipts`} on this job. The status above counts them all.</p>` : ''}
    ${d.pound_here && j.id ? `<a class="btn primary block" href="/pound#/job/${esc(j.id)}">Open in pound check to release</a>` : ''}
    <a class="btn block mt" href="/v/${esc(m[1])}/pdf" target="_blank" rel="noopener">Open receipt PDF</a>
    <p class="foot">Checked live just now with Marlon Tow</p>`;
}
start();

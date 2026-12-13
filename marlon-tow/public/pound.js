// The pound's page: check a tow receipt (scan the QR or type the number), record the pound fee, release the vehicle.
import { api, esc, toast, sheet, confirmSheet, fmtWhen, formatMoney, parseMoney, moneyField, registerSw } from './common.js';
import { PAY_METHODS } from './shared/core.js';

const P = { me: null };
const fmt = (m) => formatMoney(m, P.me.company.currency);
const tz = () => P.me.company.timezone;
const app = () => document.getElementById('app');

function frame(title, body, back = false) {
  app().innerHTML = `<header class="top"><div class="in">${back ? '<button class="back" id="back" aria-label="Back">‹</button>' : '<span class="brand"><span class="dot">T</span></span>'}
    <div class="title">${esc(title)}</div><button class="sync ok" id="refresh" type="button">↻</button></div></header><main class="wrap" id="main">${body}</main>`;
  document.getElementById('back')?.addEventListener('click', () => { location.hash = ''; });
  document.getElementById('refresh').onclick = () => route();
  window.scrollTo(0, 0);
  return document.getElementById('main');
}

function statusBlock(j) {
  if (j.status === 'released') return `<div class="big-status green"><div class="w">RELEASED</div><div>${esc(fmtWhen(j.released_at, tz()))}${j.released_to ? ' to ' + esc(j.released_to) : ''}${j.released_by ? ' · by ' + esc(j.released_by) : ''}</div></div>`;
  if (j.status === 'cancelled') return '<div class="big-status red"><div class="w">JOB CANCELLED</div></div>';
  if (j.paid_in_full) return `<div class="big-status green"><div class="w">TOW PAID ✓</div><div>${esc(fmt(j.paid))} paid in full</div></div>`;
  if (j.release_approved) return `<div class="big-status amber"><div class="w">RELEASE APPROVED</div><div>The tow company approved release. ${esc(fmt(j.balance))} is still owed to them.</div></div>`;
  return `<div class="big-status red"><div class="w">NOT PAID</div><div>${esc(fmt(j.balance))} still owed to ${esc(P.me.company.name)}. Do not release.</div></div>`;
}

function row(j) {
  return `<a class="row" href="#/job/${esc(j.id)}"><div class="grow"><div class="t">${esc(j.vehicle)}</div><div class="s">${esc(j.job_no_text)} · ${j.days_held ? `${j.days_held} day${j.days_held === 1 ? '' : 's'} held` : esc(fmtWhen(j.dropped_at || j.picked_up_at, tz()))}</div></div>
    ${j.status === 'released' ? '<span class="badge green">Released</span>' : j.paid_in_full ? '<span class="badge green">Paid</span>' : j.release_approved ? '<span class="badge amber">Approved</span>' : '<span class="badge red">Not paid</span>'}<span class="chev">›</span></a>`;
}

async function home() {
  P.me = await api('GET', '/api/pound/me');
  const m = P.me;
  const main = frame(m.place.name, `
    <p class="soft">Receipt checks for <b>${esc(m.company.name)}</b>${m.company.phone ? ` · <a href="tel:${esc(m.company.phone)}">${esc(m.company.phone)}</a>` : ''}</p>
    <button class="btn primary block" id="scan">🔳 Scan receipt QR code</button>
    <form id="sf" class="inline mt"><input name="q" placeholder="Receipt no., job no. or plate" autocomplete="off" autocapitalize="characters"><button class="btn">Find</button></form>
    <div id="found"></div>
    <div class="section-title"><span>Held here</span><span>${m.held.length}</span></div>
    ${m.held.length ? `<div class="card tight">${m.held.map(row).join('')}</div>` : '<div class="card soft">No vehicles from this tow company are held here.</div>'}
    ${m.released.length ? `<div class="section-title">Released lately</div><div class="card tight">${m.released.map(row).join('')}</div>` : ''}
    <p class="foot">${esc(m.place.name)} · Marlon Tow pound check · <a href="#" id="out">Sign out</a></p>`);
  main.querySelector('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const q = e.target.elements.q.value.trim();
    if (!q) return;
    const r = await api('GET', '/api/pound/find?' + new URLSearchParams({ q }));
    const box = main.querySelector('#found');
    if (r.jobs.length === 1) { location.hash = `#/job/${r.jobs[0].id}`; return; }
    box.innerHTML = r.jobs.length ? `<div class="section-title">Found</div><div class="card tight">${r.jobs.map(row).join('')}</div>` : '<div class="banner red mt">Nothing found. Check the number, or call the tow company. A receipt that is not found may be fake.</div>';
  };
  main.querySelector('#scan').onclick = scan;
  main.querySelector('#out').onclick = async (e) => {
    e.preventDefault();
    if (!(await confirmSheet('Sign out?', 'You will need the pound link again to come back.', { yes: 'Sign out' }))) return;
    await api('POST', '/api/pound/logout', {});
    location.reload();
  };
}

async function jobPage(id) {
  P.me ||= await api('GET', '/api/pound/me');
  const r = await api('GET', `/api/pound/jobs/${encodeURIComponent(id)}`);
  const j = r.job;
  const cur = P.me.company.currency;
  const main = frame(j.job_no_text, `
    ${statusBlock(j)}
    ${!r.here ? '<div class="banner amber">This vehicle is listed at another pound, so it can only be checked here.</div>' : ''}
    <div class="card"><h2 class="mb0">${esc(j.vehicle)}</h2><p class="soft">${esc(j.type_label)}</p>
      <dl class="kv">${[
    ['Plate', j.plate], ['Vehicle', [j.colour, j.make, j.model].filter(Boolean).join(' ') || j.vehicle_desc], ['VIN', j.vin],
    ['Picked up', fmtWhen(j.picked_up_at, tz())], ['Brought in', j.dropped_at ? fmtWhen(j.dropped_at, tz()) : ''], ['Days held', j.days_held],
    ['Police', [j.police_station, j.officer_name, j.badge_no && `badge ${j.badge_no}`].filter(Boolean).join(', ')], ['Reason', j.reason], ['Owner', j.owner_name],
  ].filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>
    <div class="section-title">Tow receipts</div>
    <div class="card tight">${r.receipts.length ? r.receipts.map((x) => `<div class="row"><div class="grow"><div class="t">${esc(x.receipt_no_text)} · ${esc(fmt(x.amount_minor))}</div><div class="s">${esc(x.method)} · ${esc(fmtWhen(x.paid_at, tz()))}</div></div>${x.void ? '<span class="badge red">VOID</span>' : '<span class="badge green">OK</span>'}</div>`).join('') : '<p class="soft" style="padding:14px;margin:0">No payment yet.</p>'}</div>
    <div class="section-title">Pound fee</div>
    <div class="card">${j.pound_fee_at ? `<p>${esc(fmt(j.pound_fee_minor))} · ${esc(PAY_METHODS[j.pound_fee_method] || '')}${j.pound_fee_ref ? ' · receipt ' + esc(j.pound_fee_ref) : ''}<br><small>${esc(fmtWhen(j.pound_fee_at, tz()))}</small></p>` : '<p class="soft">Not recorded yet.</p>'}
      ${r.here && j.status === 'held' ? `<button class="btn block" id="fee">${j.pound_fee_at ? 'Change pound fee' : 'Record pound fee'}</button>` : ''}</div>
    ${r.here && j.status === 'held' ? `<button class="btn green block" id="rel" ${j.can_release ? '' : 'disabled'}>Release vehicle</button>
      ${j.can_release ? '' : '<p class="soft center mt">Release opens once the tow is paid in full, or the tow company approves it.</p>'}` : ''}`, true);
  main.querySelector('#fee')?.addEventListener('click', () => {
    const s = sheet(`<h2>Pound fee</h2>${r.suggested_fee ? `<p class="soft">${r.suggested_fee.days} day${r.suggested_fee.days === 1 ? '' : 's'} at the usual daily fee = ${esc(fmt(r.suggested_fee.amount))}</p>` : ''}
      <form id="ff">${moneyField('amount', 'Pound fee paid', j.pound_fee_minor ?? r.suggested_fee?.amount ?? null, cur, { required: true })}
      <label class="f"><span>How</span><select name="method">${Object.entries(PAY_METHODS).map(([k, l]) => `<option value="${k}" ${k === (j.pound_fee_method || 'cash') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label class="f"><span>Pound's own receipt number</span><input name="ref" value="${esc(j.pound_fee_ref || '')}"></label>
      <p class="err" id="ferr"></p><button class="btn primary block">Save fee</button></form>`);
    s.el.querySelector('#ff').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const amount = parseMoney(f.elements.amount.value, cur);
      if (amount === null) { s.el.querySelector('#ferr').textContent = 'Enter the fee (0 if none).'; return; }
      try {
        await api('POST', `/api/pound/jobs/${j.id}/fee`, { amount_minor: amount, method: f.elements.method.value, ref: f.elements.ref.value.trim() || null });
        s.close(); toast('Pound fee saved'); jobPage(id);
      } catch (err) { s.el.querySelector('#ferr').textContent = err.message; }
    };
  });
  main.querySelector('#rel')?.addEventListener('click', () => {
    const s = sheet(`<h2>Release ${esc(j.vehicle)}?</h2>
      ${!j.pound_fee_at ? '<div class="banner amber">The pound fee is not recorded yet.</div>' : ''}
      <form id="rf"><label class="f"><span>Released to</span><input name="to" value="${esc(j.owner_name || '')}" placeholder="Name of the person collecting"></label>
      <label class="f"><span>Note</span><input name="note" placeholder="ID checked"></label>
      <p class="err" id="rerr"></p><button class="btn green block">Release vehicle</button></form>`);
    s.el.querySelector('#rf').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('POST', `/api/pound/jobs/${j.id}/release`, { released_to: e.target.elements.to.value.trim() || null, release_note: e.target.elements.note.value.trim() || null });
        s.close(); toast('Released'); jobPage(id);
      } catch (err) { s.el.querySelector('#rerr').textContent = err.message; }
    };
  });
}

// ---------- QR scanning ----------
async function openScanned(text) {
  const m = /\/v\/([a-f0-9]{24})\b/.exec(text || '');
  if (!m) { toast('That QR code is not a Marlon Tow receipt', true); return; }
  try {
    const r = await api('GET', `/api/v/${m[1]}`);
    if (r.pound_here && r.job.id) location.hash = `#/job/${r.job.id}`;
    else location.href = `/v/${m[1]}`;
  } catch (e) { toast(e.message, true); }
}

async function scan() {
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
    sheet(`<h2>Scan with the phone camera</h2><p class="soft">Open the phone's own camera app and point it at the QR code on the receipt. It opens the receipt check. Or type the receipt number in the box.</p><button class="btn block" data-close>OK</button>`);
    return;
  }
  let stream;
  let stop = false;
  const s = sheet('<h2>Point at the QR code</h2><video id="v" playsinline muted style="width:100%;border-radius:14px;background:#000"></video><button class="btn block mt" data-close>Cancel</button>', {
    onClose: () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); },
  });
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch {
    s.close();
    toast('Camera not allowed. Use the phone camera app, or type the number.', true);
    return;
  }
  const v = s.el.querySelector('#v');
  v.srcObject = stream;
  await v.play().catch(() => {});
  const det = new window.BarcodeDetector({ formats: ['qr_code'] });
  const tick = async () => {
    if (stop) return;
    try {
      const codes = await det.detect(v);
      if (codes.length) { s.close(); openScanned(codes[0].rawValue); return; }
    } catch { /* keep trying */ }
    setTimeout(tick, 250);
  };
  tick();
}

// ---------- start ----------
async function route() {
  try {
    const m = /^#\/job\/([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (m) await jobPage(m[1]); else await home();
  } catch (e) {
    if (e.status === 401) {
      frame('Pound check', '<div class="empty"><div class="ic">🔗</div><h2>Open your pound link</h2><p>Open the pound check link the tow company sent you. It signs this phone in.</p></div>');
      return;
    }
    frame('Pound check', `<div class="empty"><div class="ic">⚠️</div><p>${esc(e.message)}</p><a class="btn" href="/pound">Back</a></div>`);
  }
}

async function start() {
  registerSw();
  const m = /^\/pound\/([a-f0-9]{32,64})\/?$/.exec(location.pathname);
  if (m) {
    try {
      await api('POST', '/api/pound/open', { token: m[1] });
      history.replaceState(null, '', '/pound');
    } catch (e) {
      history.replaceState(null, '', '/pound');
      frame('Pound check', `<div class="empty"><div class="ic">🔗</div><h2>This link did not work</h2><p>${esc(e.message)}</p></div>`);
      return;
    }
  }
  window.addEventListener('hashchange', route);
  await route();
}
start();

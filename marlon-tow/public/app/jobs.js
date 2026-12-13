// Jobs on the phone: the new-tow form (both job types), job lists, the job page, drop-off, payments and receipts.
import {
  api, esc, toast, sheet, confirmSheet, fmtWhen, fmtTime, toLocalInput, fromLocalInput, newId, waUrl, shareFile, copyText, qrSvg, moneyField,
  parseMoney, moneyInput,
} from '../common.js';
import { computeBill, intlPhone, straightDistance, vehicleName, JOB_TYPES, PAY_METHODS } from '../shared/core.js';
import { S, screen, go } from './state.js';

const STATUS = {
  towing: ['On the road', 'blue'], held: ['Held', 'amber'], delivered: ['Dropped off', ''], released: ['Released', 'green'], cancelled: ['Cancelled', 'red'],
};
const REASONS = ['Expired licence or registration', 'No insurance', 'Not fit for the road', 'Unlicensed driver', 'Abandoned', 'Illegal parking', 'Evidence hold'];

export function statusBadge(j) {
  const [t, c] = STATUS[j.status] || [j.status, ''];
  let s = `<span class="badge ${c}">${esc(j.status === 'held' && j.held_kind === 'pound' ? 'At pound' : j.status === 'held' ? 'In our yard' : t)}</span>`;
  if (j.pending) s += ' <span class="badge amber">Not sent yet</span>';
  return s;
}
export const typeIcon = (t) => (t === 'impound' ? '🚓' : '💥');

export function jobRow(j, { showBal = true } = {}) {
  const bal = j.bill?.balance || 0;
  const sub = [j.job_no_text, fmtWhen(j.picked_up_at, S.tz), j.driver_name].filter(Boolean).join(' · ');
  return `<a class="row" href="#/job/${esc(j.id)}">
    <div style="font-size:22px">${typeIcon(j.type)}</div>
    <div class="grow"><div class="t">${esc(j.vehicle || vehicleName(j))}</div><div class="s">${esc(sub)}</div><div>${statusBadge(j)}</div></div>
    ${showBal ? `<div class="r num">${bal > 0 ? `<div class="money-a">${esc(S.fmt(bal))}</div><div class="s">owed</div>` : j.status !== 'cancelled' && j.bill?.paid ? '<div class="money-g">Paid</div>' : ''}</div>` : ''}
    <span class="chev">›</span></a>`;
}

/** Jobs from the server, saved on the phone for offline, plus changes not sent yet. Offline: what the phone has. */
async function loadJobs(query) {
  let server = null;
  if (navigator.onLine) {
    try {
      server = (await api('GET', '/api/jobs?' + new URLSearchParams(query))).jobs;
      await S.off.saveServerJobs(server);
    } catch (e) { if (e.status !== 0) throw e; }
  }
  const local = await S.off.jobs();
  if (!server) return { jobs: local, offline: true };
  const byId = new Map(server.map((j) => [j.id, j]));
  for (const l of local) if (l.pending) byId.set(l.id, l); // show the phone's newer copy
  // New jobs made on this phone and not sent yet.
  for (const l of local) if (l.local && !byId.has(l.id)) byId.set(l.id, l);
  return { jobs: [...byId.values()].sort((a, b) => b.picked_up_at - a.picked_up_at), offline: false };
}

const isToday = (ms) => new Date(ms).toDateString() === new Date().toDateString();

// ---------- driver home ----------
export async function myJobs() {
  const main = screen({ title: `Hi ${S.user.name.split(' ')[0]}` });
  main.innerHTML = '<div class="spin">Loading…</div>';
  const { jobs, offline } = await loadJobs({ view: 'today' });
  const mine = jobs.filter((j) => j.status !== 'cancelled' && (j.driver_id === S.user.id || j.created_by === S.user.id || j.local));
  const road = mine.filter((j) => j.status === 'towing');
  const done = mine.filter((j) => j.status !== 'towing' && isToday(j.picked_up_at));
  main.innerHTML = `
    ${offline ? '<div class="banner amber">No signal. You can keep working: new jobs and payments are saved on this phone and sent later.</div>' : ''}
    <a class="btn primary block" href="#/new" style="padding:18px;font-size:18px">+ New tow</a>
    <div class="section-title"><span>On the road</span><span>${road.length}</span></div>
    ${road.length ? `<div class="card tight">${road.map((j) => jobRow(j)).join('')}</div>` : '<div class="card soft">Nothing on the truck right now.</div>'}
    <div class="section-title"><span>Done today</span><span>${done.length}</span></div>
    ${done.length ? `<div class="card tight">${done.map((j) => jobRow(j)).join('')}</div>` : '<div class="card soft">No finished jobs yet today.</div>'}`;
}

// ---------- job list and search ----------
const VIEWS = [['today', 'Today'], ['open', 'Open'], ['held', 'Held'], ['unpaid', 'Owed'], ['all', 'All']];
export async function list() {
  const main = screen({ title: S.boss ? 'Jobs' : 'Search jobs' });
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  let view = sessionStorage.getItem('mt-view') || 'today';
  main.innerHTML = `<input id="q" type="search" placeholder="Plate, owner, job or receipt number" autocomplete="off" value="${esc(params.get('q') || '')}">
    <div class="chips mt">${VIEWS.map(([k, l]) => `<button class="chip ${k === view ? 'on' : ''}" data-v="${k}">${l}</button>`).join('')}</div>
    <div id="res"><div class="spin">Loading…</div></div>`;
  const res = main.querySelector('#res');
  const q = main.querySelector('#q');
  let n = 0;
  const draw = async () => {
    const my = ++n;
    let { jobs, offline } = await loadJobs({ view, q: q.value.trim() });
    if (my !== n) return;
    if (offline) {
      const t = q.value.trim().toUpperCase();
      jobs = jobs.filter((j) => (view === 'today' ? isToday(j.picked_up_at) || j.status === 'towing'
        : view === 'open' ? ['towing', 'held'].includes(j.status) : view === 'held' ? j.status === 'held'
          : view === 'unpaid' ? j.bill?.balance > 0 && j.status !== 'cancelled' : true)
        && (!t || [j.plate, j.make, j.owner_name, j.vehicle_desc, j.job_no_text].some((x) => String(x || '').toUpperCase().includes(t))));
    }
    res.innerHTML = (offline ? '<p class="soft">No signal: showing jobs saved on this phone.</p>' : '')
      + (jobs.length ? `<div class="card tight">${jobs.map((j) => jobRow(j)).join('')}</div>` : '<div class="empty"><div class="ic">🔎</div>No jobs here.</div>');
  };
  for (const c of main.querySelectorAll('[data-v]')) {
    c.onclick = () => { view = c.dataset.v; sessionStorage.setItem('mt-view', view); main.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === c)); draw(); };
  }
  let t;
  q.oninput = () => { clearTimeout(t); t = setTimeout(draw, 300); };
  await draw();
}

// ---------- new tow ----------
export function pickType() {
  const main = screen({ title: 'New tow', back: '#/' });
  main.innerHTML = `<p class="soft">What kind of job is this?</p>
    <div class="types">
      <a class="type impound" href="#/new/impound"><span class="ic">🚓</span><span><span class="n">Police impound</span><br><small>Police stopped the vehicle. It goes to the pound.</small></span></a>
      <a class="type crash" href="#/new/crash"><span class="ic">💥</span><span><span class="n">Crash recovery</span><br><small>Collect a crashed vehicle.</small></span></a>
    </div>`;
}

function getPosition(timeout = 12000) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }), () => resolve(null), { enableHighAccuracy: true, timeout, maximumAge: 60000 });
  });
}

const val = (form, name) => (form.elements[name] ? form.elements[name].value.trim() : undefined);
const opt = (list, sel, empty) => `<option value="">${esc(empty)}</option>` + list.map((x) => `<option value="${esc(x.id)}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
const field = (name, label, v, { req = false, type = 'text', ph = '', extra = '', cls = '' } = {}) => `<label class="f"><span>${esc(label)}${req ? ' <b>*</b>' : ''}</span>
  <input name="${name}" type="${type}" class="${cls}" value="${esc(v ?? '')}" placeholder="${esc(ph)}" ${extra}></label>`;
const area = (name, label, v, ph = '') => `<label class="f"><span>${esc(label)}</span><textarea name="${name}" placeholder="${esc(ph)}">${esc(v ?? '')}</textarea></label>`;

function extrasBlock(j, prices) {
  const list = (prices?.extras || []);
  if (!list.length) return '';
  return `<div class="section-title">Extras</div><div class="card">${list.map((e) => `<label class="check"><input type="checkbox" name="x_${esc(e.code)}" ${j?.extras?.[e.code] ? 'checked' : ''}>
    <span class="grow">${esc(e.label)}${e.code === 'after_hours' ? ' <small>(ticked by itself outside your opening hours)</small>' : ''}</span><span class="soft num">${esc(S.fmt(e.amount))}</span></label>`).join('')}</div>`;
}

/** The form for a new job or for changing one. */
export function form(type, job = null) {
  const editing = !!job;
  const j = job || { type, picked_up_at: Date.now(), driver_id: S.boss ? '' : S.user.id };
  const t = j.type;
  const pounds = S.me.places.filter((p) => p.kind === 'pound');
  const prices = editing ? job.prices : S.company.prices;
  const main = screen({ title: editing ? `Change ${job.job_no_text}` : JOB_TYPES[t], back: editing ? `#/job/${job.id}` : '#/new', nav: false });
  main.innerHTML = `<form id="f" novalidate>
    <div class="banner ${t === 'impound' ? 'blue' : 'amber'}" style="display:flex;justify-content:space-between;align-items:center">${typeIcon(t)} ${esc(JOB_TYPES[t])}
      ${editing && !job.paid_minor ? `<button type="button" class="btn small ghost" id="switch">Change to ${t === 'impound' ? 'crash' : 'impound'}</button>` : ''}</div>
    <p class="soft">Only the <b style="color:var(--accent)">*</b> boxes are needed. Fill the rest now or later.</p>

    <div class="section-title">Vehicle</div>
    <div class="card">
      ${field('plate', 'Plate', j.plate, { cls: 'plate', ph: 'ABC 123', extra: 'autocapitalize="characters" autocomplete="off"' })}
      <div class="two">${field('make', 'Make', j.make, { ph: 'Toyota' })}${field('colour', 'Colour', j.colour, { ph: 'Black' })}</div>
      ${field('model', 'Model', j.model, { ph: 'Corolla' })}
      ${field('vehicle_desc', 'No plate? Describe it', j.vehicle_desc, { ph: 'Grey pickup, no plates' })}
      <small>Plate or a description is needed.</small>
    </div>

    <div class="section-title">Pickup</div>
    <div class="card">
      <label class="f"><span>Pickup location <b>*</b></span><div class="inline"><input name="pickup_location" value="${esc(j.pickup_location || '')}" placeholder="Street, town or landmark"><button type="button" class="btn small" id="gps">📍 Here</button></div><small id="gps-note">${j.pickup_lat != null ? 'GPS saved' : ''}</small></label>
      ${field('picked_up_at', 'Time picked up', toLocalInput(j.picked_up_at), { type: 'datetime-local' })}
      <div class="two">
        <label class="f"><span>Driver</span><select name="driver_id">${opt(S.me.team, j.driver_id, 'Not set')}</select></label>
        <label class="f"><span>Truck</span><select name="truck_id">${opt(S.me.trucks, j.truck_id, 'Not set')}</select></label>
      </div>
    </div>

    ${t === 'impound' ? `
    <div class="section-title">Police</div>
    <div class="card">
      <div class="two">${field('officer_name', 'Officer name', j.officer_name)}${field('badge_no', 'Badge number', j.badge_no)}</div>
      ${field('police_station', 'Police station', j.police_station)}
      <label class="f"><span>Reason</span><input name="reason" value="${esc(j.reason || '')}" list="reasons" placeholder="Pick or type"></label>
      <datalist id="reasons">${REASONS.map((r) => `<option value="${esc(r)}">`).join('')}</datalist>
      <div class="chips">${REASONS.slice(0, 4).map((r) => `<button type="button" class="chip" data-reason="${esc(r)}">${esc(r)}</button>`).join('')}</div>
      <label class="f mt"><span>Pound name</span><input name="pound_name" value="${esc(j.pound_name || '')}" list="pounds" placeholder="Where it goes"></label>
      <datalist id="pounds">${pounds.map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>
      ${field('pound_address', 'Pound address', j.pound_address)}
    </div>` : `
    <div class="section-title">Crash</div>
    <div class="card">
      ${field('crash_location', 'Crash location', j.crash_location, { ph: 'Same as pickup if empty' })}
      <div class="two">${field('owner_name', 'Owner or driver', j.owner_name)}${field('owner_phone', 'Their phone', j.owner_phone, { type: 'tel' })}</div>
      <div class="two">${field('insurance_company', 'Insurance company', j.insurance_company)}${field('claim_no', 'Claim number', j.claim_no)}</div>
      <label class="f"><span>Where it's taken</span><input name="taken_to" value="${esc(j.taken_to || '')}" list="places" placeholder="Our yard, body shop, owner's home"></label>
      <datalist id="places">${S.me.places.map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>
      ${area('crash_details', 'Crash details', j.crash_details, 'What happened, damage')}
    </div>`}

    <details class="more" ${editing ? 'open' : ''}><summary>+ Photos, extras, signature, notes</summary>
      ${t === 'impound' ? `<div class="card">${field('owner_name', 'Owner or driver', j.owner_name)}${field('owner_phone', 'Their phone', j.owner_phone, { type: 'tel' })}</div>` : ''}
      ${extrasBlock(j, prices)}
      ${editing ? '' : `<div class="section-title">Damage photos</div><div class="card"><div class="photos" id="photos"></div></div>`}
      <div class="section-title">Signature</div>
      <div class="card">${field('signed_by', 'Signed by', j.signed_by)}<div id="sigbox"></div></div>
      <div class="section-title">Other</div>
      <div class="card">${field('vin', 'VIN', j.vin, { extra: 'autocapitalize="characters"' })}${area('notes', 'Notes', j.notes)}</div>
    </details>
    <p class="err" id="err"></p>
    <div class="sticky-save"><button class="btn primary block" type="submit">${editing ? 'Save changes' : 'Save job'}</button></div>
  </form>`;

  const f = main.querySelector('#f');
  let gps = j.pickup_lat != null ? { lat: j.pickup_lat, lng: j.pickup_lng } : null;
  const note = main.querySelector('#gps-note');
  main.querySelector('#gps').onclick = async () => {
    note.textContent = 'Finding you…';
    const p = await getPosition();
    if (!p) { note.textContent = 'Could not get GPS. Type the place instead.'; return; }
    gps = p;
    if (!f.elements.pickup_location.value.trim()) f.elements.pickup_location.value = `GPS ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
    note.textContent = `GPS saved (about ${Math.round(p.acc)} m)`;
  };
  // Try GPS quietly for a new job, so distance can be worked out at drop-off.
  if (!editing) getPosition(20000).then((p) => { if (p && !gps) { gps = p; note.textContent = 'GPS saved'; } });
  for (const b of main.querySelectorAll('[data-reason]')) b.onclick = () => { f.elements.reason.value = b.dataset.reason; };
  main.querySelector('#switch')?.addEventListener('click', async () => {
    if (await confirmSheet('Change job type?', `This job becomes a ${t === 'impound' ? 'crash recovery' : 'police impound'} job and its price changes to match.`, { yes: 'Change type' })) {
      await S.off.enqueue('job.update', { id: job.id, type: t === 'impound' ? 'crash' : 'impound' });
      go(`#/job/${job.id}`);
    }
  });

  const photos = [];
  if (!editing) photoPicker(main.querySelector('#photos'), photos);
  const sig = signaturePad(main.querySelector('#sigbox'), j.signature);

  f.onsubmit = async (e) => {
    e.preventDefault();
    const err = main.querySelector('#err');
    err.textContent = '';
    const data = {};
    const names = ['plate', 'make', 'model', 'colour', 'vehicle_desc', 'pickup_location', 'officer_name', 'badge_no', 'police_station', 'reason', 'pound_name', 'pound_address',
      'crash_location', 'owner_name', 'owner_phone', 'insurance_company', 'claim_no', 'taken_to', 'crash_details', 'signed_by', 'vin', 'notes'];
    for (const n of names) { const v = val(f, n); if (v !== undefined) data[n] = v || null; }
    if (data.plate) data.plate = data.plate.toUpperCase();
    if (!data.pickup_location && !gps) { err.textContent = 'Add the pickup location, or tap 📍 Here.'; return; }
    if (!data.plate && !data.vehicle_desc && !data.make && !data.model && !data.colour) { err.textContent = 'Enter the plate, or describe the vehicle.'; return; }
    if (t === 'crash' && !data.crash_location && !editing) data.crash_location = data.pickup_location;
    data.picked_up_at = fromLocalInput(f.elements.picked_up_at.value) || Date.now();
    if (data.picked_up_at > Date.now() + 5 * 60000) { err.textContent = 'Pickup time is in the future.'; return; }
    data.driver_id = f.elements.driver_id.value || null;
    data.truck_id = f.elements.truck_id.value || null;
    if (gps) { data.pickup_lat = gps.lat; data.pickup_lng = gps.lng; }
    const extras = {};
    let anyExtraBox = false;
    for (const x of prices?.extras || []) { const box = f.elements['x_' + x.code]; if (box) { anyExtraBox = true; if (box.checked) extras[x.code] = 1; } }
    const sigVal = sig.value();
    if (editing) {
      const changes = { id: job.id };
      for (const [k, v] of Object.entries(data)) if ((job[k] ?? null) !== v) changes[k] = v;
      if (anyExtraBox && JSON.stringify(extras) !== JSON.stringify(Object.fromEntries(Object.entries(job.extras || {}).filter(([, n]) => n > 0)))) changes.extras = extras;
      if (sig.changed) changes.signature = sigVal;
      if (Object.keys(changes).length > 1) await S.off.enqueue('job.update', changes);
      toast('Saved');
      go(`#/job/${job.id}`);
      return;
    }
    const id = newId();
    // Extras: if the driver didn't open the extras, let the server tick "after hours" by itself.
    const extrasOpen = main.querySelector('details.more').open;
    await S.off.enqueue('job.create', { ...data, id, type: t, ...(extrasOpen ? { extras } : {}), ...(sigVal ? { signature: sigVal } : {}) });
    for (const p of photos) await S.off.addPhoto(id, p.blob);
    toast(navigator.onLine ? 'Job saved' : 'Saved on this phone. It sends when you have signal.');
    go(`#/job/${id}`);
  };
}

export async function edit(id) {
  const j = await fullJob(id);
  if (!j?.job) return go('#/jobs');
  form(j.job.type, j.job);
}

// ---------- photos and signature ----------
export async function compressImage(file, max = 1600, quality = 0.8) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
    if (blob) return blob;
  } catch { /* fall back to the original */ }
  return file;
}

function photoPicker(box, photos, onAdd) {
  const draw = () => {
    box.innerHTML = photos.map((p, i) => `<div class="ph"><img src="${p.url}" alt="Photo ${i + 1}"><button type="button" class="x" data-i="${i}" aria-label="Remove">✕</button></div>`).join('')
      + '<label class="add">📷<br>Add photo<input type="file" accept="image/*" capture="environment" multiple hidden></label>';
    for (const b of box.querySelectorAll('[data-i]')) b.onclick = () => { URL.revokeObjectURL(photos[b.dataset.i].url); photos.splice(Number(b.dataset.i), 1); draw(); };
    box.querySelector('input').onchange = async (e) => {
      for (const file of e.target.files) {
        const blob = await compressImage(file);
        if (blob.size > 6 * 1024 * 1024) { toast('That photo is too big', true); continue; }
        const p = { blob, url: URL.createObjectURL(blob) };
        if (onAdd) await onAdd(p); else photos.push(p);
      }
      draw();
    };
  };
  draw();
}

export function signaturePad(box, existing) {
  const state = { changed: false, data: existing || null };
  const drawExisting = () => {
    box.innerHTML = `<img class="sig-img" src="${esc(state.data)}" alt="Signature"><div class="btns"><button type="button" class="btn small" id="sig-redo">Sign again</button><button type="button" class="btn small danger" id="sig-clear">Remove</button></div>`;
    box.querySelector('#sig-redo').onclick = drawPad;
    box.querySelector('#sig-clear').onclick = () => { state.data = null; state.changed = true; drawPad(); };
  };
  const drawPad = () => {
    box.innerHTML = '<canvas class="sig" aria-label="Sign here"></canvas><div class="btns"><span class="soft" style="align-self:center">Sign with a finger</span><button type="button" class="btn small" id="sig-clear">Clear</button></div>';
    const c = box.querySelector('canvas');
    const r = c.getBoundingClientRect();
    c.width = Math.max(300, Math.round(r.width || 320));
    c.height = 190;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
    let down = false;
    let drew = false;
    const pos = (e) => { const b = c.getBoundingClientRect(); return [(e.clientX - b.left) * (c.width / b.width), (e.clientY - b.top) * (c.height / b.height)]; };
    c.onpointerdown = (e) => { down = true; c.setPointerCapture?.(e.pointerId); const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); };
    c.onpointermove = (e) => { if (!down) return; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); drew = true; };
    c.onpointerup = () => { if (!down) return; down = false; if (drew) { state.data = c.toDataURL('image/png'); state.changed = true; } };
    box.querySelector('#sig-clear').onclick = () => { ctx.clearRect(0, 0, c.width, c.height); drew = false; state.data = null; state.changed = !!existing; };
  };
  if (existing) drawExisting(); else drawPad();
  return { value: () => state.data, get changed() { return state.changed; } };
}

// ---------- job page ----------
async function fullJob(id) {
  let local = await S.off.job(id);
  if (navigator.onLine && !(local?.local && local.pending)) {
    try {
      const r = await api('GET', `/api/jobs/${encodeURIComponent(id)}`);
      await S.off.saveServerJobs([r.job]);
      local = await S.off.job(id); // server copy plus anything not sent yet
      return { ...r, job: local || r.job, online: true };
    } catch (e) {
      if (e.status !== 0 && e.status !== 404) throw e;
    }
  }
  return local ? { job: local, payments: [], photos: [], events: [], can_edit: true, online: false } : null;
}

function billCard(bill, { title = 'Bill' } = {}) {
  if (!bill) return '';
  return `<div class="card bill"><h3>${esc(title)}</h3>
    ${bill.lines.map((l) => `<div class="l"><span>${esc(l.label)}${l.qty > 1 && l.code !== 'distance' && l.code !== 'storage' ? ` × ${l.qty}` : ''}</span><span class="num">${esc(S.fmt(l.amount))}</span></div>`).join('')}
    ${bill.tax ? `<div class="l"><span>${esc(bill.tax_label)} ${bill.tax_bp / 100}%</span><span class="num">${esc(S.fmt(bill.tax))}</span></div>` : ''}
    <div class="l tot"><span>Total</span><span class="num">${esc(S.fmt(bill.total))}</span></div>
    ${bill.paid ? `<div class="l"><span>Paid</span><span class="num money-g">${esc(S.fmt(bill.paid))}</span></div>` : ''}
    <div class="l bal ${bill.balance <= 0 ? 'zero' : ''}"><span>${bill.balance < 0 ? 'Overpaid' : 'Still owed'}</span><span class="num">${esc(S.fmt(Math.abs(bill.balance)))}</span></div>
    ${bill.storage && !bill.storage.frozen ? `<small>Storage adds ${esc(S.fmt(bill.storage.rate))} a day while the vehicle is held.</small>` : ''}
  </div>`;
}

const kv = (pairs) => `<dl class="kv">${pairs.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;

export async function detail(id) {
  const main = screen({ title: 'Job', back: S.boss ? '#/jobs' : '#/' });
  main.innerHTML = '<div class="spin">Loading…</div>';
  const data = await fullJob(id);
  if (!data) {
    main.innerHTML = '<div class="empty"><div class="ic">❓</div>This job is not on this phone. Connect to the internet to see it.</div>';
    return;
  }
  const { job: j, payments, photos, events, can_edit: canEdit } = data;
  document.querySelector('.top .title').textContent = `${j.job_no_text} · ${j.type_label}`;
  const localPhotos = await S.off.localPhotos(j.id);
  const bill = j.bill;
  const bal = bill?.balance || 0;
  const live = j.status !== 'cancelled' && j.status !== 'released';
  const pendingPays = (j.pending_payments || []);
  const acts = [];
  if (canEdit && j.status === 'towing') acts.push('<button class="btn primary block" id="drop">Dropped off</button>');
  if (S.boss && j.status === 'held') acts.push(`<button class="btn green block" id="release">${bal > 0 ? `Release and pay ${esc(S.fmt(bal))}` : 'Release vehicle'}</button>`);
  if (canEdit && bal > 0 && j.status !== 'cancelled') acts.push(`<button class="btn ${j.status === 'towing' || (S.boss && j.status === 'held') ? '' : 'primary'} block" id="pay">${S.boss && j.status === 'held' ? 'Take part payment (keep holding)' : 'Take payment'}</button>`);
  if (canEdit && ['held', 'delivered'].includes(j.status) && !S.boss) acts.push('<button class="btn block ghost" id="drop">Change drop-off</button>');

  main.innerHTML = `
    ${data.online === false && !j.local ? '<div class="banner amber">No signal: showing the copy saved on this phone.</div>' : ''}
    ${j.local ? '<div class="banner amber">Saved on this phone. It gets its job number when it is sent.</div>' : ''}
    <div class="card">
      <div style="display:flex;gap:12px;align-items:center"><div style="font-size:34px">${typeIcon(j.type)}</div>
        <div class="grow" style="flex:1;min-width:0"><h2 class="mb0">${esc(j.vehicle)}</h2><div>${statusBadge(j)}${j.days_held ? ` <span class="badge">${j.days_held} day${j.days_held === 1 ? '' : 's'} held</span>` : ''}${j.release_approved && j.status === 'held' ? ' <span class="badge green">Release approved</span>' : ''}</div></div></div>
    </div>
    ${acts.length ? `<div>${acts.join('<div style="height:8px"></div>')}</div><div style="height:12px"></div>` : ''}
    ${billCard(bill)}
    ${pendingPays.length ? `<div class="banner amber">${pendingPays.map((p) => `${esc(S.fmt(p.amount_minor))} ${esc(PAY_METHODS[p.method] || '')} taken. The receipt is made when this phone is online.`).join('<br>')}</div>` : ''}
    ${payments.length ? `<div class="section-title">Receipts</div><div class="card tight">${payments.map((p) => `<button class="row" data-pay="${esc(p.id)}">
      <div class="grow"><div class="t">${esc(p.receipt_no_text)} · ${esc(S.fmt(p.amount_minor))}</div><div class="s">${esc(p.method_label)} · ${esc(fmtWhen(p.paid_at, S.tz))}${p.payer_name ? ' · ' + esc(p.payer_name) : ''}</div></div>
      ${p.void ? '<span class="badge red">Void</span>' : '<span class="badge green">QR</span>'}<span class="chev">›</span></button>`).join('')}</div>` : ''}

    <div class="section-title"><span>Details</span>${canEdit && live ? `<a href="#/job/${esc(j.id)}/edit">Change</a>` : ''}</div>
    <div class="card">${kv([
    ['Plate', j.plate], ['Vehicle', [j.colour, j.make, j.model].filter(Boolean).join(' ')], ['Description', j.vehicle_desc], ['VIN', j.vin],
    ['Picked up', fmtWhen(j.picked_up_at, S.tz)], ['From', j.pickup_location],
    ['Dropped off', j.dropped_at ? fmtWhen(j.dropped_at, S.tz) : null], ['To', j.dropoff_location],
    ['Distance', j.distance_x100 != null ? `${j.distance_x100 / 100} ${S.company.unit}${j.distance_source === 'estimate' ? ' (estimate)' : ''}` : null],
    ['Driver', j.driver_name || S.me.team.find((p) => p.id === j.driver_id)?.name], ['Truck', j.truck_name || S.me.trucks.find((t) => t.id === j.truck_id)?.name],
    ...(j.type === 'impound' ? [['Officer', [j.officer_name, j.badge_no && `badge ${j.badge_no}`].filter(Boolean).join(', ')], ['Station', j.police_station], ['Reason', j.reason], ['Pound', [j.pound_name, j.pound_address].filter(Boolean).join(', ')]]
      : [['Crash at', j.crash_location], ['Insurance', [j.insurance_company, j.claim_no && `claim ${j.claim_no}`].filter(Boolean).join(', ')], ['Taken to', j.taken_to], ['Crash details', j.crash_details]]),
    ['Owner or driver', [j.owner_name, j.owner_phone].filter(Boolean).join(', ')],
    ['Released', j.released_at ? `${fmtWhen(j.released_at, S.tz)}${j.released_to ? ' to ' + j.released_to : ''}${j.released_by && j.released_by !== 'company' ? ` by ${j.released_by}` : ''}` : null],
    ['Pound fee', j.pound_fee_minor ? S.fmt(j.pound_fee_minor) : null],
    ['Notes', j.notes],
  ])}</div>

    <div class="section-title">Photos</div>
    <div class="card"><div class="photos" id="photos">${photos.map((p) => `<a class="ph" href="/api/photos/${esc(p.id)}" target="_blank"><img src="/api/photos/${esc(p.id)}" alt="Damage photo" loading="lazy"></a>`).join('')}</div></div>

    ${j.signature ? `<div class="section-title">Signature</div><div class="card"><img class="sig-img" src="${esc(j.signature)}" alt="Signature">${j.signed_by ? `<p class="soft mt mb0">${esc(j.signed_by)}</p>` : ''}</div>` : ''}

    ${events.length ? `<div class="section-title">History</div><div class="card"><ul class="tl">${events.slice().reverse().map((e) => `<li><div>${esc(e.text)}</div><div class="when">${esc(fmtWhen(e.at, S.tz))}${e.who ? ' · ' + esc(e.who) : ''}</div></li>`).join('')}</ul></div>` : ''}

    ${S.boss && j.status !== 'cancelled' ? `<div class="section-title">Boss</div><div class="card">
      ${j.status === 'held' && bal > 0 ? `<button class="btn block" id="approve">${j.release_approved ? 'Take back release approval' : 'Approve release before full payment'}</button><div style="height:8px"></div>` : ''}
      ${j.status !== 'released' ? `<button class="btn block" id="adjust">Discount or extra charge</button><div style="height:8px"></div>` : ''}
      ${!j.paid_minor && !j.local ? '<button class="btn block danger" id="cancel">Cancel this job</button>' : ''}
    </div>` : ''}`;

  // Photos: the server's, the ones waiting on this phone, and add more.
  const box = main.querySelector('#photos');
  const waiting = localPhotos.map((p) => ({ url: URL.createObjectURL(p.blob) }));
  box.insertAdjacentHTML('beforeend', waiting.map((p) => `<div class="ph"><img src="${p.url}" alt="Photo waiting to send"><span class="p">Not sent yet</span></div>`).join(''));
  if (canEdit && j.status !== 'cancelled') {
    box.insertAdjacentHTML('beforeend', '<label class="add">📷<br>Add photo<input type="file" accept="image/*" capture="environment" multiple hidden></label>');
    box.querySelector('input').onchange = async (e) => {
      for (const file of e.target.files) {
        const blob = await compressImage(file);
        if (blob.size > 6 * 1024 * 1024) { toast('That photo is too big', true); continue; }
        await S.off.addPhoto(j.id, blob);
      }
      toast('Photo saved');
      await S.off.flush();
      detail(id);
    };
  }
  if (!box.innerHTML.trim()) box.outerHTML = '<p class="soft mb0">No photos.</p>';

  main.querySelector('#drop')?.addEventListener('click', () => dropSheet(j));
  main.querySelector('#pay')?.addEventListener('click', () => paySheet(j));
  main.querySelector('#release')?.addEventListener('click', () => releaseSheet(j));
  main.querySelector('#approve')?.addEventListener('click', () => approveSheet(j));
  main.querySelector('#adjust')?.addEventListener('click', () => adjustSheet(j));
  main.querySelector('#cancel')?.addEventListener('click', async () => {
    if (!(await confirmSheet('Cancel this job?', 'It stays in the history as cancelled and is not billed.', { yes: 'Cancel job', danger: true }))) return;
    await online(() => api('POST', `/api/jobs/${j.id}/cancel`, {}));
    toast('Job cancelled');
    detail(id);
  });
  for (const b of main.querySelectorAll('[data-pay]')) b.onclick = () => receiptSheet(payments.find((p) => p.id === b.dataset.pay), j);
}

/** Run an action that needs the internet, after sending anything this phone still holds. */
async function online(fn) {
  if (!navigator.onLine) { toast('This needs signal. Try again when you are online.', true); throw new Error('offline'); }
  await S.off.flush();
  try { return await fn(); } catch (e) { toast(e.message, true); throw e; }
}

// ---------- drop-off ----------
function dropSheet(j) {
  const places = S.me.places;
  const unit = S.company.unit;
  const s = sheet(`<h2>Where did it go?</h2>
    <form id="df">
      <div class="card tight">${places.map((p) => `<label class="check" style="padding:12px 14px"><input type="radio" name="place" value="${esc(p.id)}" ${j.place_id === p.id ? 'checked' : ''}><span class="grow"><b>${esc(p.name)}</b><br><small>${p.kind === 'yard' ? 'Our yard · storage adds up' : 'Pound'}${p.address ? ' · ' + esc(p.address) : ''}</small></span></label>`).join('')}
        <label class="check" style="padding:12px 14px"><input type="radio" name="place" value="" ${j.status !== 'towing' && !j.place_id ? 'checked' : ''}><span class="grow"><b>Somewhere else</b><br><small>Body shop, owner's home, another pound</small></span></label></div>
      <div id="else" class="hidden">${field('dropoff_location', 'Place', j.place_id ? '' : (j.dropoff_location || j.taken_to || j.pound_name || ''))}
        <label class="check"><input type="checkbox" name="is_pound" ${j.type === 'impound' ? 'checked' : ''}><span class="grow">It is a pound (it stays held until released)</span></label></div>
      ${field('dropped_at', 'Time dropped off', toLocalInput(Date.now()), { type: 'datetime-local' })}
      <label class="f"><span>Distance towed (${esc(unit)})</span><div class="inline"><input name="distance" inputmode="decimal" value="${j.distance_x100 != null ? j.distance_x100 / 100 : ''}" placeholder="0"><button type="button" class="btn small" id="est">📍 Work out</button></div><small id="est-note">The bill uses this. Leave empty if you don't charge by distance.</small></label>
      <p class="err" id="derr"></p>
      <button class="btn primary block" type="submit">Save drop-off</button>
    </form>`);
  const f = s.el.querySelector('#df');
  let source = j.distance_source || 'manual';
  let here = null;
  const toggle = () => s.el.querySelector('#else').classList.toggle('hidden', f.elements.place.value !== '');
  for (const r of f.querySelectorAll('[name=place]')) r.onchange = toggle;
  if (![...f.querySelectorAll('[name=place]')].some((r) => r.checked)) {
    const first = j.type === 'crash' ? f.querySelector('[name=place]') : places.find((p) => p.kind === 'pound') ? f.querySelector(`[value="${places.find((p) => p.kind === 'pound').id}"]`) : f.querySelector('[value=""]');
    if (first) first.checked = true;
  }
  toggle();
  f.elements.distance.oninput = () => { source = 'manual'; };
  s.el.querySelector('#est').onclick = async () => {
    const n = s.el.querySelector('#est-note');
    if (j.pickup_lat == null) { n.textContent = 'No GPS was saved at pickup, so type the distance.'; return; }
    n.textContent = 'Finding you…';
    here = await getPosition();
    if (!here) { n.textContent = 'Could not get GPS. Type the distance.'; return; }
    const straight = straightDistance({ lat: j.pickup_lat, lng: j.pickup_lng }, here, unit);
    const road = Math.round(straight * 1.3 * 10) / 10; // roads are about a third longer than a straight line
    f.elements.distance.value = road;
    source = 'estimate';
    n.textContent = `About ${road} ${unit} by road (straight line ${Math.round(straight * 10) / 10} ${unit}). Change it if you know better.`;
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const placeId = f.elements.place.value;
    const d = { id: j.id, dropped_at: fromLocalInput(f.elements.dropped_at.value) || Date.now() };
    if (d.dropped_at < j.picked_up_at) { s.el.querySelector('#derr').textContent = 'Drop-off time is before the pickup time.'; return; }
    if (placeId) d.place_id = placeId;
    else {
      d.dropoff_location = f.elements.dropoff_location.value.trim();
      if (!d.dropoff_location) { s.el.querySelector('#derr').textContent = 'Type where it was taken.'; return; }
      if (f.elements.is_pound.checked) d.held_kind = 'pound';
    }
    const dist = f.elements.distance.value.trim();
    if (dist) {
      const n = Number(dist.replace(',', '.'));
      if (!Number.isFinite(n) || n < 0) { s.el.querySelector('#derr').textContent = 'Distance must be a number.'; return; }
      d.distance_x100 = Math.round(n * 100);
      d.distance_source = source;
    }
    if (here) { d.dropoff_lat = here.lat; d.dropoff_lng = here.lng; }
    await S.off.enqueue('job.dropoff', d);
    s.close();
    toast('Drop-off saved');
    detail(j.id);
  };
}

// ---------- payment ----------
function methodChips(sel = 'cash') {
  return `<div class="chips" id="methods">${Object.entries(PAY_METHODS).map(([k, l]) => `<button type="button" class="chip ${k === sel ? 'on' : ''}" data-m="${k}">${esc(l)}</button>`).join('')}</div>`;
}
function wireChips(root) {
  let m = 'cash';
  for (const c of root.querySelectorAll('[data-m]')) c.onclick = () => { m = c.dataset.m; root.querySelectorAll('[data-m]').forEach((x) => x.classList.toggle('on', x === c)); };
  return () => m;
}

function paySheet(j) {
  const bal = j.bill.balance;
  const s = sheet(`<h2>Take payment</h2>
    <p class="soft">${esc(j.vehicle)} · still owed <b class="money-a">${esc(S.fmt(bal))}</b></p>
    <form id="pf">
      ${moneyField('amount', 'Amount paid', bal, S.cur, { required: true })}
      <label class="f"><span>How</span></label>${methodChips()}
      <div class="two mt">${field('payer_name', 'Paid by', j.owner_name || '')}${field('payer_phone', 'Their phone (for WhatsApp)', j.owner_phone || '', { type: 'tel' })}</div>
      <p class="err" id="perr"></p>
      <button class="btn green block" type="submit">Save payment and make receipt</button>
      <p class="soft center mt">Works with no signal. The receipt number and QR code come when the phone is online.</p>
    </form>`);
  const f = s.el.querySelector('#pf');
  const method = wireChips(s.el);
  f.onsubmit = async (e) => {
    e.preventDefault();
    const amount = parseMoney(f.elements.amount.value, S.cur);
    if (!amount || amount <= 0) { s.el.querySelector('#perr').textContent = 'Enter the amount paid.'; return; }
    if (amount > bal && !(await confirmSheet('More than the bill?', `${S.fmt(amount)} is more than the ${S.fmt(bal)} owed. Save it anyway?`, { yes: 'Save' }))) return;
    const pid = newId();
    await S.off.enqueue('payment.create', { id: pid, job_id: j.id, amount_minor: amount, method: method(), payer_name: f.elements.payer_name.value.trim() || null, payer_phone: f.elements.payer_phone.value.trim() || null, paid_at: Date.now() });
    s.close();
    await afterPayment(j.id, pid);
  };
}

async function afterPayment(jobId, paymentId) {
  if (navigator.onLine) await S.off.flush();
  const p = await S.off.getKv('payment:' + paymentId);
  await detail(jobId);
  if (p) receiptSheet(p, await S.off.job(jobId));
  else toast(navigator.onLine ? 'Payment saved' : 'Payment saved on this phone. The receipt comes when you are online.');
}

// ---------- release and pay (boss) ----------
function releaseSheet(j) {
  const now = Date.now();
  const frozen = computeBill({ ...j, storage_until: j.storage_from ? now : j.storage_until }, S.company, now);
  const bal = frozen.balance;
  const mustPay = bal > 0;
  const s = sheet(`<h2>${mustPay ? 'Release and pay' : 'Release vehicle'}</h2>
    <p class="soft">${esc(j.vehicle)}. Storage stops now.</p>
    ${billCard(frozen, { title: 'Final bill' })}
    <form id="rf">
      ${mustPay ? `${moneyField('amount', j.release_approved ? 'Amount paid now (release is approved, so part is fine)' : 'Amount paid', bal, S.cur, { required: true })}
      <label class="f"><span>How</span></label>${methodChips()}
      <div class="two mt">${field('payer_name', 'Paid by', j.owner_name || '')}${field('payer_phone', 'Their phone (for WhatsApp)', j.owner_phone || '', { type: 'tel' })}</div>` : ''}
      ${field('released_to', 'Released to', j.owner_name || '', { ph: 'Name of the person collecting' })}
      ${field('release_note', 'Note', '', { ph: 'ID seen, papers checked' })}
      <p class="err" id="rerr"></p>
      <button class="btn green block" type="submit">${mustPay ? `Release and pay ${esc(S.fmt(bal))}` : 'Release vehicle'}</button>
    </form>`);
  const f = s.el.querySelector('#rf');
  const method = mustPay ? wireChips(s.el) : null;
  const btn = f.querySelector('[type=submit]');
  if (mustPay) f.elements.amount.oninput = () => { const a = parseMoney(f.elements.amount.value, S.cur) || 0; btn.textContent = `Release and pay ${S.fmt(a)}`; };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const body = { released_to: f.elements.released_to.value.trim() || null, release_note: f.elements.release_note.value.trim() || null };
    if (mustPay) {
      const amount = parseMoney(f.elements.amount.value, S.cur);
      if (!amount || amount <= 0) { s.el.querySelector('#rerr').textContent = 'Enter the amount paid.'; return; }
      if (amount < bal && !j.release_approved) { s.el.querySelector('#rerr').textContent = `The full ${S.fmt(bal)} is needed, or approve release first.`; return; }
      body.payment = { id: newId(), amount_minor: amount, method: method(), payer_name: f.elements.payer_name.value.trim() || null, payer_phone: f.elements.payer_phone.value.trim() || null };
    }
    btn.disabled = true;
    try {
      const r = await online(() => api('POST', `/api/jobs/${j.id}/release`, body));
      s.close();
      toast('Vehicle released');
      await S.off.saveServerJobs([r.job]);
      await detail(j.id);
      if (r.payment) receiptSheet(r.payment, r.job);
    } catch { btn.disabled = false; }
  };
}

function approveSheet(j) {
  if (j.release_approved) {
    confirmSheet('Take back approval?', 'The vehicle can then only go once it is paid in full.', { yes: 'Take back' }).then(async (yes) => {
      if (!yes) return;
      await online(() => api('POST', `/api/jobs/${j.id}/approve-release`, { approved: false }));
      detail(j.id);
    });
    return;
  }
  const s = sheet(`<h2>Approve release before full payment?</h2>
    <p class="soft">Use this when insurance or an account pays later. The money stays on the owed list.</p>
    <form id="af">${field('note', 'Why', '', { ph: 'Insurance pays, claim 12345' })}<button class="btn primary block" type="submit">Approve release</button></form>`);
  s.el.querySelector('#af').onsubmit = async (e) => {
    e.preventDefault();
    await online(() => api('POST', `/api/jobs/${j.id}/approve-release`, { approved: true, note: e.target.elements.note.value.trim() || null }));
    s.close();
    toast('Release approved');
    detail(j.id);
  };
}

function adjustSheet(j) {
  const s = sheet(`<h2>Discount or extra charge</h2>
    <p class="soft">A minus amount is a discount. Set 0 to remove it.</p>
    <form id="jf">
      <label class="f"><span>Amount</span><input name="amount" inputmode="decimal" value="${esc(j.adjust_minor ? moneyInput(j.adjust_minor, S.cur) : '')}" placeholder="-20"></label>
      ${field('note', 'What for', j.adjust_note || '', { ph: 'Regular customer' })}
      <button class="btn primary block" type="submit">Save</button></form>`);
  s.el.querySelector('#jf').onsubmit = async (e) => {
    e.preventDefault();
    const raw = e.target.elements.amount.value.trim();
    const neg = raw.startsWith('-');
    const n = parseMoney(raw.replace('-', ''), S.cur) || 0;
    await S.off.enqueue('job.update', { id: j.id, adjust_minor: neg ? -n : n, adjust_note: e.target.elements.note.value.trim() || null });
    s.close();
    detail(j.id);
  };
}

// ---------- receipts ----------
export function receiptText(p, j) {
  return `Receipt ${p.receipt_no_text} from ${S.company.name}: ${S.fmt(p.amount_minor)} paid for ${j?.vehicle || 'the vehicle'}.\nCheck it or show it at the pound: ${p.verify_url}`;
}

export function receiptSheet(p, j) {
  if (!p) return;
  const phone = intlPhone(p.payer_phone || j?.owner_phone, S.company.dial);
  const s = sheet(`<h2>${p.void ? 'Void receipt' : 'Receipt'} ${esc(p.receipt_no_text)}</h2>
    ${p.void ? `<div class="banner red">This receipt was voided${p.void_reason ? ': ' + esc(p.void_reason) : ''}.</div>` : ''}
    <div class="center"><div class="qrbox">${qrSvg(p.verify_url, 200)}</div>
      <p class="mt"><b style="font-size:24px">${esc(S.fmt(p.amount_minor))}</b><br><span class="soft">${esc(p.method_label || PAY_METHODS[p.method] || '')} · ${esc(fmtWhen(p.paid_at, S.tz))}</span></p>
      <p class="soft">The pound scans this code to check the tow is paid.</p></div>
    <div class="btns"><a class="btn" href="${esc(p.pdf_url)}" target="_blank" rel="noopener">Open PDF</a><button class="btn" id="share">Share PDF</button></div>
    <a class="btn green block" id="wa" href="${esc(waUrl(phone, receiptText(p, j)))}" target="_blank" rel="noopener">WhatsApp${phone ? ' to ' + esc(p.payer_name || '+' + phone) : ''}</a>
    <div class="btns"><button class="btn" id="copy">Copy link</button>${S.boss && !p.void ? '<button class="btn danger" id="void">Void receipt</button>' : '<button class="btn" data-close>Done</button>'}</div>`);
  s.el.querySelector('#share').onclick = async () => {
    const r = await shareFile(p.pdf_url, `receipt-${p.receipt_no_text}.pdf`, receiptText(p, j));
    if (r === 'downloaded') toast('Receipt saved to the phone');
  };
  s.el.querySelector('#copy').onclick = () => copyText(p.verify_url);
  s.el.querySelector('#void')?.addEventListener('click', async () => {
    s.close();
    const v = sheet(`<h2>Void ${esc(p.receipt_no_text)}?</h2><p class="soft">Use this if the payment was a mistake. The pound will see it as void, and the money goes back on the owed list.</p>
      <form id="vf">${field('reason', 'Why', '', { ph: 'Card was declined' })}<button class="btn danger block" type="submit">Void receipt</button></form>`);
    v.el.querySelector('#vf').onsubmit = async (e) => {
      e.preventDefault();
      await online(() => api('POST', `/api/payments/${p.id}/void`, { reason: e.target.elements.reason.value.trim() || null }));
      v.close();
      toast('Receipt voided');
      detail(p.job_id);
    };
  });
}

export { fmtTime };

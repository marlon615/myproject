// Jobs on the phone: the new-tow form (both job types), job lists, the job page, drop-off, payments and receipts.
import {
  api, esc, toast, sheet, confirmSheet, fmtWhen, fmtTime, toLocalInput, fromLocalInput, newId, waUrl, copyText, qrSvg, moneyField,
  parseMoney, moneyInput,
} from '../common.js';
import { computeBill, intlPhone, isAfterHours, straightDistance, vehicleName, JOB_TYPES, PAY_METHODS } from '../shared/core.js';
import { S, screen, go } from './state.js';
import { jobShareCard, wireJobShare } from './share.js';
import { proofButton, wireProof } from './proof.js';
import { trackingBanner } from './track.js';
import { micCard, wireMic, wirePickType, storeVoice, takeVoice, fillForm, heardBanner } from './voice.js';

const STATUS = {
  towing: ['On the road', 'blue'], held: ['Held', 'amber'], delivered: ['Dropped off', ''], released: ['Released', 'green'], cancelled: ['Cancelled', 'red'],
  passed: ['Passed on', ''],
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
    ${road.length ? `<div id="track-note">${trackingBanner()}</div>` : ''}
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
  main.innerHTML = `${micCard('Say the car, plate, where from and where to. Or tap the kind of job below.')}
    <p class="soft">What kind of job is this?</p>
    <div class="types">
      <a class="type impound" href="#/new/impound"><span class="ic">🚓</span><span><span class="n">Police impound</span><br><small>Police stopped the vehicle. It goes to the pound.</small></span></a>
      <a class="type crash" href="#/new/crash"><span class="ic">💥</span><span><span class="n">Crash recovery</span><br><small>Collect a crashed vehicle.</small></span></a>
    </div>`;
  wirePickType(main, go);
}

// ---------- where the phone is ----------
let geoBusy = null;
/**
 * Where the phone is: { lat, lng, acc }, or { error: 'denied' } (location blocked for this site) or { error: 'off' }.
 * One request at a time (iPhone Safari drops a second one), precise first, then a quicker rough fix.
 */
export function getPosition(timeout = 12000) {
  if (geoBusy) return geoBusy;
  geoBusy = (async () => {
    if (!navigator.geolocation) return { error: 'off' };
    const once = (opts) => new Promise((resolve) => {
      const give = setTimeout(() => resolve({ error: 'off' }), opts.timeout + 20000); // a permission prompt left open
      try {
        navigator.geolocation.getCurrentPosition(
          (p) => { clearTimeout(give); resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }); },
          (e) => { clearTimeout(give); resolve({ error: e && e.code === 1 ? 'denied' : 'off' }); },
          opts,
        );
      } catch { clearTimeout(give); resolve({ error: 'off' }); }
    });
    let r = await once({ enableHighAccuracy: true, timeout, maximumAge: 120000 });
    if (r.error === 'off') r = await once({ enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
    return r;
  })().finally(() => { geoBusy = null; });
  return geoBusy;
}

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
/** What to tell the driver when GPS didn't work. */
export function gpsHelp(error) {
  if (error === 'denied') {
    return isIos()
      ? 'Location is blocked. On the iPhone open Settings › Privacy & Security › Location Services, make sure it is on, tap Safari Websites and pick While Using the App. Then in Safari tap aA › Website Settings › Location › Allow, and tap Here again. Or type the place.'
      : 'Location is blocked. Tap the lock or ⓘ beside the web address › Permissions › Location › Allow, then tap Here again. Or type the place.';
  }
  return 'Could not find you. Check that Location is on, then tap Here again, or type the place.';
}

const val = (form, name) => (form.elements[name] ? form.elements[name].value.trim() : undefined);
const opt = (list, sel, empty) => `<option value="">${esc(empty)}</option>` + list.map((x) => `<option value="${esc(x.id)}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
const field = (name, label, v, { req = false, type = 'text', ph = '', extra = '', cls = '' } = {}) => `<label class="f"><span>${esc(label)}${req ? ' <b>*</b>' : ''}</span>
  <input name="${name}" type="${type}" class="${cls}" value="${esc(v ?? '')}" placeholder="${esc(ph)}" ${extra}></label>`;
const area = (name, label, v, ph = '') => `<label class="f"><span>${esc(label)}</span><textarea name="${name}" placeholder="${esc(ph)}">${esc(v ?? '')}</textarea></label>`;

/** Extras as big tick boxes, always in sight. */
function extrasTiles(j, prices) {
  const list = (prices?.extras || []);
  if (!list.length) return '<p class="soft">No extras in your prices.</p>';
  return `<div class="tiles">${list.map((e) => `<label class="tile"><input type="checkbox" name="x_${esc(e.code)}" ${j?.extras?.[e.code] ? 'checked' : ''}>
    <span class="tk" aria-hidden="true"></span><span class="grow"><b>${esc(e.label)}</b>${e.code === 'after_hours' ? '<small>Ticked by itself outside your opening hours</small>' : ''}</span><span class="num">${esc(S.fmt(e.amount))}</span></label>`).join('')}</div>`;
}

function carCard(j, isNew) {
  return `<div class="card">
      ${field('plate', 'Plate', j.plate, { req: isNew, cls: 'plate', ph: 'ABC 123', extra: 'autocapitalize="characters" autocomplete="off" enterkeyhint="next"' })}
      <div class="two">${field('make', 'Make', j.make, { req: isNew, ph: 'Toyota', extra: 'enterkeyhint="next"' })}${field('model', 'Model', j.model, { ph: 'Corolla', extra: 'enterkeyhint="next"' })}</div>
      ${field('colour', 'Colour', j.colour, { ph: 'Black', extra: 'enterkeyhint="next"' })}
      ${field('vehicle_desc', 'No plate? Describe it', j.vehicle_desc, { ph: 'Grey pickup, no plates', extra: 'enterkeyhint="next"' })}
    </div>`;
}

function ownerCard(j, isNew) {
  return `<div class="card">
      ${field('owner_name', 'Owner or driver name', j.owner_name, { req: isNew, extra: 'autocomplete="off" enterkeyhint="next"' })}
      ${field('owner_phone', 'Their phone', j.owner_phone, { req: isNew, type: 'tel', extra: 'autocomplete="off" enterkeyhint="done"' })}
      ${isNew ? '<label class="check"><input type="checkbox" name="no_owner"><span class="grow">Owner not here (abandoned or parked)</span></label>' : ''}
    </div>`;
}

function pickupCard(j) {
  return `<div class="card">
      <label class="f"><span>Pickup location <b>*</b></span><div class="inline"><input name="pickup_location" value="${esc(j.pickup_location || '')}" placeholder="Street, town or landmark" enterkeyhint="done"><button type="button" class="btn small" id="gps">📍 Here</button></div><small id="gps-note">${j.pickup_lat != null ? 'GPS saved' : ''}</small></label>
    </div>`;
}

function whoCard(j) {
  return `<div class="card">
      ${field('picked_up_at', 'Time picked up', toLocalInput(j.picked_up_at), { type: 'datetime-local' })}
      <div class="two">
        <label class="f"><span>Driver</span><select name="driver_id">${opt(S.me.team, j.driver_id, 'Not set')}</select></label>
        <label class="f"><span>Truck</span><select name="truck_id">${opt(S.me.trucks, j.truck_id, 'Not set')}</select></label>
      </div>
    </div>`;
}

function typeCard(t, j) {
  const pounds = S.me.places.filter((p) => p.kind === 'pound');
  return t === 'impound' ? `
    <div class="section-title">Police (if you have it)</div>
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
    <div class="section-title">Crash (if you have it)</div>
    <div class="card">
      ${field('crash_location', 'Crash location', j.crash_location, { ph: 'Same as pickup if empty' })}
      <div class="two">${field('insurance_company', 'Insurance company', j.insurance_company)}${field('claim_no', 'Claim number', j.claim_no)}</div>
      <label class="f"><span>Where it's taken</span><input name="taken_to" value="${esc(j.taken_to || '')}" list="places" placeholder="Our yard, body shop, owner's home"></label>
      <datalist id="places">${S.me.places.map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>
      ${area('crash_details', 'Crash details', j.crash_details, 'What happened, damage')}
    </div>`;
}

function signOtherCards(j) {
  return `<div class="section-title">Signature</div>
    <div class="card">${field('signed_by', 'Signed by', j.signed_by)}<div id="sigbox"></div></div>
    <div class="section-title">Other</div>
    <div class="card">${field('vin', 'VIN', j.vin, { extra: 'autocapitalize="characters"' })}${area('notes', 'Notes', j.notes)}</div>`;
}

const TEXT_FIELDS = ['plate', 'make', 'model', 'colour', 'vehicle_desc', 'pickup_location', 'officer_name', 'badge_no', 'police_station', 'reason', 'pound_name', 'pound_address',
  'crash_location', 'owner_name', 'owner_phone', 'insurance_company', 'claim_no', 'taken_to', 'crash_details', 'signed_by', 'vin', 'notes'];

/** Read the boxes of the form. */
function readForm(f, prices) {
  const data = {};
  for (const n of TEXT_FIELDS) { const v = val(f, n); if (v !== undefined) data[n] = v || null; }
  if (data.plate) data.plate = data.plate.toUpperCase();
  data.picked_up_at = fromLocalInput(f.elements.picked_up_at.value) || Date.now();
  data.driver_id = f.elements.driver_id.value || null;
  data.truck_id = f.elements.truck_id.value || null;
  const extras = {};
  for (const x of prices?.extras || []) { const box = f.elements['x_' + x.code]; if (box?.checked) extras[x.code] = 1; }
  return { data, extras };
}

/** What a new job still needs before it can be saved: plate (or a description), the car, owner name and phone. */
function carMissing(f) {
  const v = (n) => val(f, n);
  const miss = [];
  if (!v('plate') && !v('vehicle_desc')) miss.push('plate');
  if (!v('make') && !v('model') && !v('vehicle_desc')) miss.push('make');
  if (!f.elements.no_owner?.checked) {
    if (!v('owner_name')) miss.push('owner_name');
    if (!v('owner_phone')) miss.push('owner_phone');
  }
  return miss;
}
const MISSING_TEXT = { plate: 'the plate', make: 'the make or model', owner_name: 'the owner or driver name', owner_phone: 'their phone', pickup_location: 'the pickup place' };

/** The form for a new job (three steps: car, extras, check) or for changing one (one page). */
export function form(type, job = null) {
  return job ? editForm(job) : newForm(type);
}

function wirePickup(main, f, j) {
  let gps = j.pickup_lat != null ? { lat: j.pickup_lat, lng: j.pickup_lng } : null;
  const note = main.querySelector('#gps-note');
  const btn = main.querySelector('#gps');
  btn.onclick = async () => {
    note.textContent = 'Finding you…';
    btn.disabled = true;
    const p = await getPosition();
    btn.disabled = false;
    if (p.error) { note.textContent = gpsHelp(p.error); note.classList.add('warn'); return; }
    note.classList.remove('warn');
    gps = p;
    if (!f.elements.pickup_location.value.trim()) f.elements.pickup_location.value = `GPS ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
    note.textContent = `GPS saved (about ${Math.round(p.acc)} m)`;
  };
  for (const b of main.querySelectorAll('[data-reason]')) b.onclick = () => { f.elements.reason.value = b.dataset.reason; };
  return { get gps() { return gps; }, set gps(p) { gps = p; note.textContent = 'GPS saved'; } };
}

function newForm(t) {
  const j = { type: t, picked_up_at: Date.now(), driver_id: S.boss ? '' : S.user.id };
  const prices = S.company.prices;
  if (isAfterHours(S.company, j.picked_up_at) && prices?.extras?.some((e) => e.code === 'after_hours')) j.extras = { after_hours: 1 };
  const id = newId(); // one id for this form: even if Save is sent twice, the office makes one job
  const main = screen({ title: JOB_TYPES[t], back: '#/new', nav: false });
  main.innerHTML = `<form id="f" novalidate>
    <div class="steps" role="tablist">
      <button type="button" class="on" data-go="1">1 · Car</button><button type="button" data-go="2">2 · Extras</button><button type="button" data-go="3">3 · Check</button>
    </div>
    <section data-step="1">
      ${micCard()}
      <label class="snap" id="snap"><span class="ic">📷</span><span><b>Photo of the car</b><small>Front or back, with the plate showing. It fills in the car for you and is the first damage photo.</small></span>
        <input type="file" accept="image/*" capture="environment" hidden></label>
      <p class="soft" id="snap-note"></p>
      ${carCard(j, true)}
      ${ownerCard(j, true)}
      ${pickupCard(j)}
      <p class="soft center">Fill the <b style="color:var(--accent)">*</b> boxes. When you close the keyboard, the extras come up.</p>
    </section>
    <section data-step="2" hidden>
      <div class="section-title">Extras</div>
      ${extrasTiles(j, prices)}
      <div class="section-title">Damage photos</div><div class="card"><div class="photos" id="photos"></div></div>
      ${typeCard(t, j)}
      <div class="section-title">Driver and time</div>
      ${whoCard(j)}
      ${signOtherCards(j)}
      <button type="button" class="btn primary block" id="to-check">Check job</button>
    </section>
    <section data-step="3" hidden>
      <div id="check"></div>
      <p class="err" id="err"></p>
      <div class="sticky-save"><button class="btn primary block" type="submit" id="save">Save job</button></div>
    </section>
  </form>`;

  const f = main.querySelector('#f');
  const pick = wirePickup(main, f, j);
  // Try GPS quietly, so the pickup place and the distance at drop-off fill themselves.
  getPosition(20000).then((p) => { if (p.lat != null && !pick.gps) { pick.gps = p; if (!f.elements.pickup_location.value.trim()) f.elements.pickup_location.value = `GPS ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`; } });

  const photos = [];
  const drawPhotos = photoPicker(main.querySelector('#photos'), photos);
  const sig = signaturePad(main.querySelector('#sigbox'), null);

  // Steps
  let step = 1;
  let advanced = false;
  const show = (n) => {
    step = n;
    for (const s of main.querySelectorAll('[data-step]')) s.hidden = Number(s.dataset.step) !== n;
    for (const b of main.querySelectorAll('[data-go]')) b.classList.toggle('on', Number(b.dataset.go) === n);
    if (n === 3) drawCheck();
    window.scrollTo(0, 0);
  };
  for (const b of main.querySelectorAll('[data-go]')) b.onclick = () => show(Number(b.dataset.go));
  main.querySelector('#to-check').onclick = () => show(3);

  // Move on to the extras by itself, once, when the must-have boxes are filled and the keyboard closes (never while typing).
  const typing = () => { const a = document.activeElement; return !!a && f.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'button'].includes(a.type))); };
  const tryAdvance = () => {
    if (step !== 1 || advanced || carMissing(f).length || !document.body.contains(f)) return;
    advanced = true;
    show(2);
    toast('Car done. Tick any extras.');
  };
  f.addEventListener('focusout', () => setTimeout(() => { if (!typing()) tryAdvance(); }, 120));
  f.elements.no_owner.addEventListener('change', () => { if (!typing()) tryAdvance(); });
  const vv = window.visualViewport;
  if (vv) {
    let tallest = vv.height;
    const onResize = () => {
      if (!document.body.contains(f)) { vv.removeEventListener('resize', onResize); return; }
      if (vv.height > tallest - 80) { // the keyboard went down (Android can hide it without leaving the box)
        tallest = Math.max(tallest, vv.height);
        if (step === 1 && !advanced && !carMissing(f).length) { document.activeElement?.blur?.(); tryAdvance(); }
      }
    };
    vv.addEventListener('resize', onResize);
  }
  // The after-hours tick follows the pickup time until the driver touches it.
  const ah = f.elements.x_after_hours;
  let ahTouched = false;
  ah?.addEventListener('change', () => { ahTouched = true; });
  f.elements.picked_up_at.addEventListener('change', () => {
    if (ah && !ahTouched) ah.checked = isAfterHours(S.company, fromLocalInput(f.elements.picked_up_at.value) || Date.now());
  });

  // The car photo: first damage photo, and it reads the plate, make, model and colour.
  const snapNote = main.querySelector('#snap-note');
  let filled = {};
  main.querySelector('#snap input').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    snapNote.textContent = 'Saving the photo…';
    const blob = await compressImage(file);
    if (blob.size > 6 * 1024 * 1024) { snapNote.textContent = 'That photo is too big. Try again.'; return; }
    if (photos.includes(photos.carPhoto)) photos.splice(photos.indexOf(photos.carPhoto), 1);
    photos.carPhoto = { blob, url: URL.createObjectURL(blob) };
    photos.unshift(photos.carPhoto);
    drawPhotos();
    main.querySelector('#snap').classList.add('done');
    if (!navigator.onLine) { snapNote.textContent = 'Photo saved. No signal to read it, so type the car details.'; return; }
    snapNote.textContent = 'Reading the car…';
    try {
      const small = await compressImage(file, 1024, 0.7);
      const r = await fetch('/api/vision/car', { method: 'POST', headers: { 'content-type': small.type || 'image/jpeg' }, body: small, credentials: 'same-origin' });
      const car = r.ok ? await r.json() : { available: false };
      if (!car.available) { snapNote.textContent = 'Photo saved. Type the car details.'; return; }
      if (!car.found) { snapNote.textContent = 'Photo saved. Could not read the car, so type it in.'; return; }
      const got = [];
      for (const k of ['plate', 'make', 'model', 'colour']) {
        const box = f.elements[k];
        // Fill empty boxes, or ones the last photo filled; never what the driver typed.
        if (car[k] && (!box.value.trim() || box.value === filled[k])) { box.value = car[k]; filled[k] = car[k]; got.push(k); }
      }
      snapNote.textContent = got.length ? 'Filled in from the photo. Check it and fix anything wrong.' : 'Photo saved.';
      for (const k of got) f.elements[k].classList.add('ai');
    } catch {
      snapNote.textContent = 'Photo saved. Type the car details.';
    }
  };

  // The check page: everything on the job, each box can be fixed right here.
  const check = main.querySelector('#check');
  const ROWS = [['plate', 'Plate'], ['make', 'Make'], ['model', 'Model'], ['colour', 'Colour'], ['vehicle_desc', 'Description'],
    ['owner_name', 'Owner or driver'], ['owner_phone', 'Their phone', 'tel'], ['pickup_location', 'Pickup'],
    ...(t === 'impound' ? [['officer_name', 'Officer'], ['badge_no', 'Badge'], ['police_station', 'Station'], ['reason', 'Reason'], ['pound_name', 'Pound'], ['pound_address', 'Pound address']]
      : [['crash_location', 'Crash at'], ['insurance_company', 'Insurance'], ['claim_no', 'Claim'], ['taken_to', 'Taken to'], ['crash_details', 'Crash details']]),
    ['vin', 'VIN'], ['notes', 'Notes']];
  const ALWAYS = new Set(['plate', 'make', 'model', 'colour', 'owner_name', 'owner_phone', 'pickup_location']);
  function drawCheck() {
    const miss = new Set([...carMissing(f), ...(!val(f, 'pickup_location') && !pick.gps ? ['pickup_location'] : [])]);
    const noOwner = f.elements.no_owner.checked;
    const rows = ROWS.filter(([n]) => (ALWAYS.has(n) && !(noOwner && n.startsWith('owner_'))) || val(f, n) || miss.has(n));
    const { data, extras } = readForm(f, prices);
    const bill = computeBill({ ...data, type: t, prices, extras, paid_minor: 0 }, S.company, Date.now());
    check.innerHTML = `${heardBanner(voice, t)}<div class="banner ${t === 'impound' ? 'blue' : 'amber'}">${typeIcon(t)} ${esc(JOB_TYPES[t])}. Check everything. Tap any box to fix it.</div>
      ${miss.size ? `<div class="banner red">Still needed: ${esc([...miss].map((m) => MISSING_TEXT[m]).join(', '))}</div>` : ''}
      <div class="card ck">${rows.map(([n, l, type]) => `<label class="ckrow ${miss.has(n) ? 'miss' : ''}"><span>${esc(l)}</span><input data-k="${n}" type="${type || 'text'}" value="${esc(f.elements[n].value)}" placeholder="${miss.has(n) ? 'Needed' : ''}"></label>`).join('')}
        <label class="ckrow"><span>Picked up</span><input data-k="picked_up_at" type="datetime-local" value="${esc(f.elements.picked_up_at.value)}"></label>
        <label class="ckrow"><span>Driver</span><select data-k="driver_id">${opt(S.me.team, f.elements.driver_id.value, 'Not set')}</select></label>
        <label class="ckrow"><span>Truck</span><select data-k="truck_id">${opt(S.me.trucks, f.elements.truck_id.value, 'Not set')}</select></label>
      </div>
      <div class="section-title">Extras</div>
      <div class="chips wrap">${(prices?.extras || []).map((e) => `<button type="button" class="chip ${extras[e.code] ? 'on' : ''}" data-x="${esc(e.code)}">${extras[e.code] ? '✓ ' : ''}${esc(e.label)}</button>`).join('') || '<span class="soft">None</span>'}</div>
      <div class="section-title">Photos and signature</div>
      <div class="card"><div class="photos">${photos.map((p, i) => `<div class="ph"><img src="${p.url}" alt="Photo ${i + 1}"></div>`).join('') || '<p class="soft mb0">No photos.</p>'}</div>
        <p class="soft mt mb0">${sig.value() ? `Signed${val(f, 'signed_by') ? ' by ' + esc(val(f, 'signed_by')) : ''} ✓` : 'Not signed.'} <a href="#" data-back2="2">Change</a></p></div>
      ${billCard(bill, { title: 'Bill so far' })}`;
    for (const el of check.querySelectorAll('[data-k]')) {
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
        f.elements[el.dataset.k].value = el.value;
        f.elements[el.dataset.k].dispatchEvent(new Event('change'));
      });
      el.addEventListener('change', () => { if (el.closest('.miss') && el.value.trim()) drawCheck(); });
    }
    for (const c of check.querySelectorAll('[data-x]')) {
      c.onclick = () => { const box = f.elements['x_' + c.dataset.x]; box.checked = !box.checked; if (c.dataset.x === 'after_hours') ahTouched = true; drawCheck(); };
    }
    check.querySelector('[data-back2]').onclick = (e) => { e.preventDefault(); show(2); };
    const sw = check.querySelector('#heard-switch');
    if (sw) sw.onclick = (e) => { e.preventDefault(); storeVoice({ text: voice.heard, result: { type: voice.type, fields: voice.fields, extras: voice.extras, no_owner: voice.no_owner } }); go(`#/new/${voice.type}`); };
  }

  // Talking job slip: what was said fills the boxes, then the Check page shows it all. Never saved without Save.
  let voice = null;
  const voiceFilled = {};
  const useVoice = (v) => {
    voice = v;
    fillForm(f, v, t, voiceFilled);
    advanced = true; // the driver is going straight to Check, don't jump to Extras later
    show(3);
  };
  wireMic(main, { type: t, onHeard: (got) => useVoice({ heard: got.text, type: got.result.type, fields: got.result.fields, extras: got.result.extras, no_owner: got.result.no_owner }) });
  const said = takeVoice();
  if (said) useVoice(said);

  // One Save. Locked while saving; one tap makes one job, then the job opens.
  let saving = false;
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (step !== 3) { document.activeElement?.blur?.(); tryAdvance(); return; } // the keyboard's Go button
    if (saving) return;
    const err = main.querySelector('#err');
    err.textContent = '';
    const miss = [...carMissing(f), ...(!val(f, 'pickup_location') && !pick.gps ? ['pickup_location'] : [])];
    if (miss.length) { err.textContent = `Add ${miss.map((m) => MISSING_TEXT[m]).join(', ')}.`; drawCheck(); return; }
    const { data, extras } = readForm(f, prices);
    if (data.picked_up_at > Date.now() + 5 * 60000) { err.textContent = 'Pickup time is in the future.'; return; }
    if (t === 'crash' && !data.crash_location) data.crash_location = data.pickup_location;
    if (pick.gps) { data.pickup_lat = pick.gps.lat; data.pickup_lng = pick.gps.lng; }
    const sigVal = sig.value();
    saving = true;
    const btn = main.querySelector('#save');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      await S.off.enqueue('job.create', { ...data, id, type: t, extras, ...(sigVal ? { signature: sigVal } : {}) });
      for (const p of photos) await S.off.addPhoto(id, p.blob);
    } catch (x) {
      saving = false; btn.disabled = false; btn.textContent = 'Save job';
      err.textContent = 'Could not save on this phone. Try again.';
      return;
    }
    toast(navigator.onLine ? 'Job saved' : 'Saved on this phone. It sends when you have signal.');
    // Open the new job in place of the form, so Back doesn't bring the form up again.
    sessionStorage.setItem('mt-in-app', '1');
    history.replaceState(null, '', `#/job/${id}`);
    S.reroute();
  };
}

function editForm(job) {
  const j = job;
  const t = j.type;
  const prices = job.prices;
  const main = screen({ title: `Change ${job.job_no_text}`, back: `#/job/${job.id}`, nav: false });
  main.innerHTML = `<form id="f" novalidate>
    <div class="banner ${t === 'impound' ? 'blue' : 'amber'}" style="display:flex;justify-content:space-between;align-items:center">${typeIcon(t)} ${esc(JOB_TYPES[t])}
      ${!job.paid_minor ? `<button type="button" class="btn small ghost" id="switch">Change to ${t === 'impound' ? 'crash' : 'impound'}</button>` : ''}</div>
    <div class="section-title">Vehicle</div>${carCard(j, false)}
    <div class="section-title">Owner or driver</div>${ownerCard(j, false)}
    <div class="section-title">Pickup</div>${pickupCard(j)}${whoCard(j)}
    <div class="section-title">Extras</div>${extrasTiles(j, prices)}
    ${typeCard(t, j)}
    ${signOtherCards(j)}
    <p class="err" id="err"></p>
    <div class="sticky-save"><button class="btn primary block" type="submit" id="save">Save changes</button></div>
  </form>`;
  const f = main.querySelector('#f');
  const pick = wirePickup(main, f, j);
  main.querySelector('#switch')?.addEventListener('click', async () => {
    if (await confirmSheet('Change job type?', `This job becomes a ${t === 'impound' ? 'crash recovery' : 'police impound'} job and its price changes to match.`, { yes: 'Change type' })) {
      await S.off.enqueue('job.update', { id: job.id, type: t === 'impound' ? 'crash' : 'impound' });
      go(`#/job/${job.id}`);
    }
  });
  const sig = signaturePad(main.querySelector('#sigbox'), j.signature);
  let saving = false;
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const err = main.querySelector('#err');
    err.textContent = '';
    const { data, extras } = readForm(f, prices);
    if (!data.pickup_location && !pick.gps) { err.textContent = 'Add the pickup location, or tap 📍 Here.'; return; }
    if (!data.plate && !data.vehicle_desc && !data.make && !data.model && !data.colour) { err.textContent = 'Enter the plate, or describe the vehicle.'; return; }
    if (data.picked_up_at > Date.now() + 5 * 60000) { err.textContent = 'Pickup time is in the future.'; return; }
    if (pick.gps) { data.pickup_lat = pick.gps.lat; data.pickup_lng = pick.gps.lng; }
    const changes = { id: job.id };
    for (const [k, v] of Object.entries(data)) if ((job[k] ?? null) !== v) changes[k] = v;
    if (JSON.stringify(extras) !== JSON.stringify(Object.fromEntries(Object.entries(job.extras || {}).filter(([, n]) => n > 0)))) changes.extras = extras;
    if (sig.changed) changes.signature = sig.value();
    saving = true;
    main.querySelector('#save').disabled = true;
    if (Object.keys(changes).length > 1) await S.off.enqueue('job.update', changes);
    toast('Saved');
    sessionStorage.setItem('mt-in-app', '1');
    history.replaceState(null, '', `#/job/${job.id}`);
    S.reroute();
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
  return draw;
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
      await S.off.saveServerJobs([S.boss ? { ...r.job, share: r.share || null } : r.job]);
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
  const live = !['cancelled', 'released', 'passed'].includes(j.status);
  const pendingPays = (j.pending_payments || []);
  const acts = [];
  if (canEdit && j.status === 'towing' && !(j.share && j.share.status === 'open')) acts.push('<button class="btn primary block" id="drop">Dropped off</button>');
  if (S.boss && j.status === 'held') acts.push(`<button class="btn green block" id="release">${bal > 0 ? `Release and pay ${esc(S.fmt(bal))}` : 'Release vehicle'}</button>`);
  if (canEdit && bal > 0 && !['cancelled', 'passed'].includes(j.status)) acts.push(`<button class="btn ${j.status === 'towing' || (S.boss && j.status === 'held') ? '' : 'primary'} block" id="pay">${S.boss && j.status === 'held' ? 'Take part payment (keep holding)' : 'Take payment'}</button>`);
  if (canEdit && ['held', 'delivered'].includes(j.status) && !S.boss) acts.push('<button class="btn block ghost" id="drop">Change drop-off</button>');

  main.innerHTML = `
    ${data.online === false && !j.local ? '<div class="banner amber">No signal: showing the copy saved on this phone.</div>' : ''}
    ${j.local ? '<div class="banner amber">Saved on this phone. It gets its job number when it is sent.</div>' : ''}
    <div class="card">
      <div style="display:flex;gap:12px;align-items:center"><div style="font-size:34px">${typeIcon(j.type)}</div>
        <div class="grow" style="flex:1;min-width:0"><h2 class="mb0">${esc(j.vehicle)}</h2><div>${statusBadge(j)}${j.shared_from ? ` <span class="badge blue">From ${esc(j.shared_from)}</span>` : ''}${j.days_held ? ` <span class="badge">${j.days_held} day${j.days_held === 1 ? '' : 's'} held</span>` : ''}${j.release_approved && j.status === 'held' ? ' <span class="badge green">Release approved</span>' : ''}</div></div></div>
    </div>
    ${acts.length ? `<div>${acts.join('<div style="height:8px"></div>')}</div><div style="height:12px"></div>` : ''}
    ${jobShareCard(j)}
    ${j.status === 'passed' ? '' : billCard(bill)}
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

    ${proofButton(j)}

    ${j.signature ? `<div class="section-title">Signature</div><div class="card"><img class="sig-img" src="${esc(j.signature)}" alt="Signature">${j.signed_by ? `<p class="soft mt mb0">${esc(j.signed_by)}</p>` : ''}</div>` : ''}

    ${events.length ? `<div class="section-title">History</div><div class="card"><ul class="tl">${events.slice().reverse().map((e) => `<li><div>${esc(e.text)}</div><div class="when">${esc(fmtWhen(e.at, S.tz))}${e.who ? ' · ' + esc(e.who) : ''}</div></li>`).join('')}</ul></div>` : ''}

    ${S.boss && !['cancelled', 'passed'].includes(j.status) ? `<div class="section-title">Boss</div><div class="card">
      ${j.status === 'held' && bal > 0 ? `<button class="btn block" id="approve">${j.release_approved ? 'Take back release approval' : 'Approve release before full payment'}</button><div style="height:8px"></div>` : ''}
      ${j.status !== 'released' ? `<button class="btn block" id="adjust">Discount or extra charge</button><div style="height:8px"></div>` : ''}
      ${!j.paid_minor && !j.local ? '<button class="btn block danger" id="cancel">Cancel this job</button><div style="height:8px"></div>' : ''}
      ${!j.paid_minor ? '<button class="btn block danger ghost" id="delete">Delete this job</button><small>For a job made by mistake. Cancel keeps it in the history; delete removes it.</small>' : ''}
    </div>` : ''}`;

  // Photos: the server's, the ones waiting on this phone, and add more.
  const box = main.querySelector('#photos');
  const waiting = localPhotos.map((p) => ({ url: URL.createObjectURL(p.blob) }));
  box.insertAdjacentHTML('beforeend', waiting.map((p) => `<div class="ph"><img src="${p.url}" alt="Photo waiting to send"><span class="p">Not sent yet</span></div>`).join(''));
  if (canEdit && !['cancelled', 'passed'].includes(j.status)) {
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

  wireJobShare(main, j, () => detail(id));
  wireProof(main, j);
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
  main.querySelector('#delete')?.addEventListener('click', async () => {
    if (!(await confirmSheet('Are you sure?', `Delete ${j.job_no_text} (${j.vehicle}) for good, with its photos and history. This can't be undone.`, { yes: 'Yes, delete job', danger: true }))) return;
    if (!j.local) {
      try { await online(() => api('DELETE', `/api/jobs/${encodeURIComponent(j.id)}`)); } catch { return; }
    }
    await S.off.removeJob(j.id);
    toast('Job deleted');
    sessionStorage.setItem('mt-in-app', '1');
    history.replaceState(null, '', S.boss ? '#/jobs' : '#/');
    S.reroute();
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
    if (here.error) { n.textContent = here.error === 'denied' ? gpsHelp('denied') : 'Could not get GPS. Type the distance.'; here = null; return; }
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
/** How they paid: three big buttons, none picked until the driver taps one. */
const ASK_METHODS = [['cash', '💵', 'Cash'], ['transfer', '🏦', 'Bank transfer'], ['card', '💳', 'Card']];
function methodChips() {
  return `<label class="f"><span>How did they pay? <b>*</b></span></label><div class="pay3" id="methods">${ASK_METHODS.map(([k, ic, l]) => `<button type="button" class="pm" data-m="${k}" aria-pressed="false"><span class="ic">${ic}</span>${esc(l)}</button>`).join('')}</div>`;
}
function wireChips(root) {
  let m = null;
  for (const c of root.querySelectorAll('[data-m]')) {
    c.onclick = () => {
      m = c.dataset.m;
      root.querySelectorAll('[data-m]').forEach((x) => { x.classList.toggle('on', x === c); x.setAttribute('aria-pressed', String(x === c)); });
    };
  }
  return () => m;
}
/** The customer signs when they pay; it goes on the receipt PDF. */
function paySignature(root, j) {
  return signaturePad(root.querySelector('#paysig'), j.signature || null);
}

function paySheet(j) {
  const bal = j.bill.balance;
  const s = sheet(`<h2>Take payment</h2>
    <p class="soft">${esc(j.vehicle)} · still owed <b class="money-a">${esc(S.fmt(bal))}</b></p>
    <form id="pf">
      ${moneyField('amount', 'Amount paid', bal, S.cur, { required: true })}
      ${methodChips()}
      <div class="two mt">${field('payer_name', 'Paid by', j.owner_name || '')}${field('payer_phone', 'Their phone (for WhatsApp)', j.owner_phone || '', { type: 'tel' })}</div>
      <label class="f"><span>Customer signs here (goes on the receipt)</span></label><div id="paysig"></div>
      <p class="err" id="perr"></p>
      <button class="btn green block" type="submit">Save payment and make receipt</button>
      <p class="soft center mt">Works with no signal. The receipt number and QR code come when the phone is online.</p>
    </form>`);
  const f = s.el.querySelector('#pf');
  const method = wireChips(s.el);
  const sig = paySignature(s.el, j);
  let saving = false;
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const amount = parseMoney(f.elements.amount.value, S.cur);
    if (!amount || amount <= 0) { s.el.querySelector('#perr').textContent = 'Enter the amount paid.'; return; }
    if (!method()) { s.el.querySelector('#perr').textContent = 'Tap how they paid: cash, bank transfer or card.'; return; }
    if (amount > bal && !(await confirmSheet('More than the bill?', `${S.fmt(amount)} is more than the ${S.fmt(bal)} owed. Save it anyway?`, { yes: 'Save' }))) return;
    saving = true;
    f.querySelector('[type=submit]').disabled = true;
    const pid = newId();
    const payer = f.elements.payer_name.value.trim() || null;
    await S.off.enqueue('payment.create', {
      id: pid, job_id: j.id, amount_minor: amount, method: method(), payer_name: payer, payer_phone: f.elements.payer_phone.value.trim() || null, paid_at: Date.now(),
      ...(sig.value() && sig.changed ? { signature: sig.value(), signed_by: payer } : {}),
    });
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
      ${methodChips()}
      <div class="two mt">${field('payer_name', 'Paid by', j.owner_name || '')}${field('payer_phone', 'Their phone (for WhatsApp)', j.owner_phone || '', { type: 'tel' })}</div>
      <label class="f"><span>Customer signs here (goes on the receipt)</span></label><div id="paysig"></div>` : ''}
      ${field('released_to', 'Released to', j.owner_name || '', { ph: 'Name of the person collecting' })}
      ${field('release_note', 'Note', '', { ph: 'ID seen, papers checked' })}
      <p class="err" id="rerr"></p>
      <button class="btn green block" type="submit">${mustPay ? `Release and pay ${esc(S.fmt(bal))}` : 'Release vehicle'}</button>
    </form>`);
  const f = s.el.querySelector('#rf');
  const method = mustPay ? wireChips(s.el) : null;
  const sig = mustPay ? paySignature(s.el, j) : null;
  const btn = f.querySelector('[type=submit]');
  if (mustPay) f.elements.amount.oninput = () => { const a = parseMoney(f.elements.amount.value, S.cur) || 0; btn.textContent = `Release and pay ${S.fmt(a)}`; };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const body = { released_to: f.elements.released_to.value.trim() || null, release_note: f.elements.release_note.value.trim() || null };
    if (mustPay) {
      const amount = parseMoney(f.elements.amount.value, S.cur);
      if (!amount || amount <= 0) { s.el.querySelector('#rerr').textContent = 'Enter the amount paid.'; return; }
      if (amount < bal && !j.release_approved) { s.el.querySelector('#rerr').textContent = `The full ${S.fmt(bal)} is needed, or approve release first.`; return; }
      if (!method()) { s.el.querySelector('#rerr').textContent = 'Tap how they paid: cash, bank transfer or card.'; return; }
      const payer = f.elements.payer_name.value.trim() || null;
      body.payment = {
        id: newId(), amount_minor: amount, method: method(), payer_name: payer, payer_phone: f.elements.payer_phone.value.trim() || null,
        ...(sig.value() && sig.changed ? { signature: sig.value(), signed_by: payer } : {}),
      };
    }
    if (btn.disabled) return;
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
  const name = `receipt-${p.receipt_no_text}.pdf`;
  const s = sheet(`<h2>${p.void ? 'Void receipt' : 'Receipt'} ${esc(p.receipt_no_text)}</h2>
    ${p.void ? `<div class="banner red">This receipt was voided${p.void_reason ? ': ' + esc(p.void_reason) : ''}.</div>` : ''}
    <div class="center"><div class="qrbox">${qrSvg(p.verify_url, 200)}</div>
      <p class="mt"><b style="font-size:24px">${esc(S.fmt(p.amount_minor))}</b><br><span class="soft">${esc(p.method_label || PAY_METHODS[p.method] || '')} · ${esc(fmtWhen(p.paid_at, S.tz))}</span></p>
      <p class="soft">The pound scans this code to check the tow is paid.</p></div>
    <button class="btn green block" id="wa">WhatsApp the receipt${p.payer_name ? ' to ' + esc(p.payer_name) : ''}</button>
    <p class="soft center" id="wa-note">Sends the receipt PDF with its QR code. Pick WhatsApp, then the customer.</p>
    <div class="btns"><a class="btn" href="${esc(p.pdf_url)}" target="_blank" rel="noopener">Open PDF</a><button class="btn" id="copy">Copy link</button></div>
    <div class="btns">${S.boss && !p.void ? '<button class="btn danger" id="void">Void receipt</button>' : ''}<button class="btn" data-close>Done</button></div>`);
  // Fetch the receipt PDF as soon as the receipt shows: a phone only lets a tap share a file it already has.
  let file = null;
  let failed = false;
  fetch(p.pdf_url, { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('no pdf'))))
    .then((b) => { file = new File([b], name, { type: 'application/pdf' }); })
    .catch(() => { failed = true; });
  const canShareFile = (f) => !!(f && navigator.canShare && navigator.share && navigator.canShare({ files: [f] }));
  const textLink = () => window.open(waUrl(phone, receiptText(p, j)), '_blank');
  s.el.querySelector('#wa').onclick = () => {
    if (file && canShareFile(file)) {
      navigator.share({ files: [file], title: name, text: `Receipt ${p.receipt_no_text} from ${S.company.name}: ${S.fmt(p.amount_minor)} paid.` })
        .catch((e) => { if (e?.name !== 'AbortError') textLink(); });
      return;
    }
    if (!file && !failed) { toast('Getting the receipt ready. Tap again in a moment.'); return; }
    // This phone can't hand a file to WhatsApp (most computers): send the receipt's check link as a message instead.
    textLink();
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

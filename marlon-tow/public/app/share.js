// Job sharing between Marlon Tow companies. A boss who is too busy or too far passes a job on; nearby companies that
// are free see it, and the first to take it tows it and bills the customer as normal. It is free: no money changes
// hands between companies. A tally ("Ace sent you 3 jobs, you sent them 1") puts the companies you owe first.
// Passing on, taking back, accepting, saying no and the settings are saved on the phone and sent when there is signal.
import { api, esc, toast, sheet, confirmSheet, fmtWhen, fmtTime, newId } from '../common.js';
import { S, screen, go } from './state.js';
import { getPosition, gpsHelp } from './jobs.js';

const REASONS = [['busy', 'Too busy'], ['far', 'Too far']];
const dist = (c) => (c.distance == null ? '' : `${c.distance} ${c.unit || S.company.unit} away`);

/** Sharing on or off, free or busy, base set: the last answer from the server, plus changes not sent yet. */
export async function sharingState() {
  let st = (await S.off.getKv('sharing').catch(() => null)) || null;
  for (const o of await pendingOps('share.settings')) {
    st = { ...(st || {}) };
    if (o.data.share_on !== undefined) st.on = !!o.data.share_on;
    if (o.data.share_free !== undefined) st.free = !!o.data.share_free;
    if (o.data.base_lat !== undefined) st.has_base = true;
  }
  return st;
}

async function pendingOps(kind) {
  const { db } = await import('../offline.js');
  return (await db.all('outbox')).filter((o) => o.kind === kind).sort((a, b) => a.seq - b.seq);
}

/** Offers this boss has already answered on this phone (accepted or said no), so they don't show again. */
async function answered() {
  const ids = new Set();
  for (const k of ['share.accept', 'share.decline']) for (const o of await pendingOps(k)) ids.add(o.data.share_id);
  for (const id of (await S.off.getKv('share-answered').catch(() => null)) || []) ids.add(id);
  return ids;
}
async function markAnswered(id) {
  const list = ((await S.off.getKv('share-answered').catch(() => null)) || []).filter((x) => x !== id).slice(-49);
  await S.off.setKv('share-answered', [...list, id]);
}

// ---------- passing a job on ----------

/** The job page's sharing card for the boss: pass on, or where the offer stands. */
export function jobShareCard(j) {
  if (!S.boss) return '';
  if (j.status === 'passed') {
    return `<div class="banner blue">Passed to ${esc(j.passed_to || 'another company')}. They tow it and bill the customer, so it is not on your bill or owed list.</div>`;
  }
  if (j.status !== 'towing' || j.paid_minor > 0) return '';
  const sh = j.share;
  if (sh && sh.status === 'open') {
    return `<div class="card share-on"><b>Offered to ${sh.sent_to} nearby compan${sh.sent_to === 1 ? 'y' : 'ies'}</b>
      <p class="soft mb0">The first one to say yes takes it. ${sh.declined ? `${sh.declined} said no. ` : ''}The offer runs out at ${esc(fmtTime(sh.expires_at, S.tz))}.${j.pending ? ' It goes out when this phone has signal.' : ''}</p>
      <div style="height:8px"></div><button class="btn block" id="share-back">Take back the offer</button></div>`;
  }
  const note = sh && ['expired', 'declined', 'withdrawn'].includes(sh.status)
    ? `<p class="soft">${sh.status === 'expired' ? 'Nobody took your last offer in time.' : sh.status === 'declined' ? 'Every company said no to your last offer.' : 'You took the last offer back.'}</p>` : '';
  return `${note}<button class="btn block ghost" id="share-pass">Too busy or too far? Pass it on</button>`;
}

export function wireJobShare(main, j, redraw) {
  main.querySelector('#share-pass')?.addEventListener('click', () => passSheet(j, redraw));
  main.querySelector('#share-back')?.addEventListener('click', async () => {
    if (!(await confirmSheet('Take back the offer?', 'The job stays with you. If a company already said yes, it is too late.', { yes: 'Take it back' }))) return;
    await S.off.enqueue('share.withdraw', { share_id: j.share.id, job_id: j.id });
    toast(navigator.onLine ? 'Offer taken back' : 'Saved. The offer is taken back when you have signal.');
    redraw();
  });
}

async function nearList(j) {
  const q = j.local ? '' : `?job_id=${encodeURIComponent(j.id)}`;
  try {
    const r = await api('GET', '/api/share/near' + q);
    await S.off.setKv('share-near', r);
    return { ...r, offline: false };
  } catch (e) {
    if (e.status !== 0 && e.status !== 404) throw e;
    const saved = await S.off.getKv('share-near').catch(() => null);
    return saved ? { ...saved, offline: true } : null;
  }
}

export async function passSheet(j, redraw) {
  const st = await sharingState();
  const s = sheet('<h2>Pass this job on</h2><div class="spin">Finding nearby companies…</div>');
  let r;
  try { r = await nearList(j); } catch (e) { s.el.querySelector('.spin').outerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const on = r ? r.share_on : st?.on;
  if (!on || !(r?.has_base ?? st?.has_base)) {
    s.el.innerHTML = `<div class="grab"></div><h2>Pass this job on</h2>
      <p>Turn on job sharing first. It is free: nearby Marlon Tow companies help each other with jobs, and the company that tows bills the customer.</p>
      <a class="btn primary block" href="#/settings/sharing" data-close>Turn on job sharing</a>`;
    return;
  }
  if (!r) {
    s.el.innerHTML = '<div class="grab"></div><h2>Pass this job on</h2><p>No signal, and this phone has no list of nearby companies yet. Try again when you are online.</p><button class="btn block" data-close>OK</button>';
    return;
  }
  const list = r.companies;
  const where = r.from === 'pickup' ? 'the pickup place' : 'your base';
  s.el.innerHTML = `<div class="grab"></div><h2>Pass this job on</h2>
    <p class="soft">${esc(j.vehicle)}. Free: the company that takes it tows it and bills the customer. They see the car and the place, not the owner's details, until they take it.</p>
    ${r.offline ? '<div class="banner amber">No signal: this list is from the last time you were online. The offer goes out when you have signal.</div>' : ''}
    <form id="pf">
      <div class="chips">${REASONS.map(([k, l], i) => `<label class="chip ${i === 0 ? 'on' : ''}"><input type="radio" name="reason" value="${k}" ${i === 0 ? 'checked' : ''} hidden>${l}</label>`).join('')}</div>
      <div class="section-title"><span>Send it to</span><span>near ${esc(where)}</span></div>
      ${list.length ? `<div class="card tight">${list.map((c, i) => `<label class="check" style="padding:12px 14px"><input type="checkbox" name="to" value="${esc(c.id)}" ${i < 3 ? 'checked' : ''}>
        <span class="grow"><b>${esc(c.name)}</b><br><small>${esc(dist(c))}${c.owe > 0 ? ` · you owe them: they sent you ${c.sent_me}, you sent ${c.i_sent}` : c.sent_me || c.i_sent ? ` · they sent you ${c.sent_me}, you sent ${c.i_sent}` : ''}</small></span></label>`).join('')}</div>
        <p class="soft">Companies you owe a favour are first. Tick as many as you like: the first to say yes gets it.</p>`
    : `<div class="card soft">No other Marlon Tow company within ${esc(r.radius)} ${esc(r.unit)} is taking jobs right now.</div>`}
      <p class="err" id="perr"></p>
      ${list.length ? '<button class="btn primary block" type="submit" id="pgo">Pass it on</button>' : '<button class="btn block" type="button" data-close>OK</button>'}
    </form>`;
  const f = s.el.querySelector('#pf');
  for (const chip of f.querySelectorAll('.chip')) chip.onclick = () => { for (const c of f.querySelectorAll('.chip')) c.classList.toggle('on', c === chip); };
  const count = () => { const n = f.querySelectorAll('input[name=to]:checked').length; const b = f.querySelector('#pgo'); if (b) b.textContent = n ? `Pass it on to ${n} compan${n === 1 ? 'y' : 'ies'}` : 'Pass it on'; };
  f.addEventListener('change', count);
  count();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const to = [...f.querySelectorAll('input[name=to]:checked')].map((x) => x.value);
    if (!to.length) { f.querySelector('#perr').textContent = 'Tick at least one company.'; return; }
    await S.off.enqueue('share.offer', { share_id: newId(), job_id: j.id, to, reason: f.elements.reason.value });
    s.close();
    toast(navigator.onLine ? 'Offer sent. You will see here when a company takes it.' : 'Saved. The offer goes out when you have signal.');
    redraw();
  };
}

// ---------- jobs offered to you ----------

/** Offers on the dashboard: from the dashboard numbers, without the ones already answered on this phone. */
export async function offersCard(d) {
  if (!S.boss || !d.share) return '';
  const st = (await sharingState()) || d.share;
  const done = await answered();
  const now = Date.now();
  const offers = (d.share.offers || []).filter((o) => !done.has(o.id) && o.expires_at > now);
  await S.off.setKv('sharing', { on: st.on ?? d.share.on, free: st.free ?? d.share.free, has_base: st.has_base ?? d.share.has_base }).catch(() => {});
  if (!(st.on ?? d.share.on)) return '';
  const free = st.free ?? d.share.free;
  return `<div class="section-title"><span>Jobs offered to you</span><button class="chip ${free ? 'on' : ''}" id="share-free" type="button">${free ? '● Free to take jobs' : '○ Busy: not taking jobs'}</button></div>
    ${offers.length ? offers.map((o) => `<div class="card offer" data-offer="${esc(o.id)}">
      <div class="t"><b>${o.details?.type === 'impound' ? '🚓' : '💥'} ${esc(o.vehicle)}</b>${o.details?.plate ? ` · ${esc(o.details.plate)}` : ''}</div>
      <div class="s">${esc(o.type_label || '')} · from ${esc(o.details?.pickup_location || 'see the details')}${o.distance != null ? ` · ${esc(o.distance)} ${esc(o.unit)} ${o.from_pickup ? 'from you' : 'from you (their base)'}` : ''}</div>
      <div class="s">${esc(o.from_name)} passed it on${o.reason_text ? ` (${esc(o.reason_text)})` : ''} · runs out ${esc(fmtTime(o.expires_at, S.tz))}</div>
      ${o.sent_me || o.i_sent ? `<div class="s">${esc(o.from_name)} sent you ${o.sent_me}, you sent them ${o.i_sent}${o.they_owe ? '. They owe you one.' : ''}</div>` : ''}
      <div class="btns"><button class="btn" data-no="${esc(o.id)}">No thanks</button><button class="btn primary" data-yes="${esc(o.id)}">Take this job</button></div>
    </div>`).join('') : `<div class="card soft">${free ? 'No jobs offered right now. Nearby companies can pass jobs to you.' : 'You are set to busy, so nobody passes jobs to you.'}</div>`}`;
}

export function wireOffers(main, d, redraw) {
  main.querySelector('#share-free')?.addEventListener('click', async () => {
    const st = (await sharingState()) || d.share;
    const free = !(st.free ?? d.share.free);
    await S.off.enqueue('share.settings', { share_free: free });
    toast(free ? 'You are free to take jobs' : 'Set to busy: nobody passes jobs to you');
    redraw();
  });
  for (const b of main.querySelectorAll('[data-no]')) b.onclick = async () => {
    await S.off.enqueue('share.decline', { share_id: b.dataset.no });
    await markAnswered(b.dataset.no);
    b.closest('.offer').remove();
  };
  for (const b of main.querySelectorAll('[data-yes]')) b.onclick = async () => {
    const o = d.share.offers.find((x) => x.id === b.dataset.yes);
    if (!o) return;
    b.disabled = true;
    await takeOffer(o);
  };
}

/** Take an offered job. With signal it is checked at once (another company may have been first); without, it is saved and sent later. */
export async function takeOffer(o) {
  const jobId = newId();
  const op = await S.off.enqueue('share.accept', {
    share_id: o.id, job_id: jobId, from_name: o.from_name,
    offer: { ...o.details, id: jobId },
  });
  await markAnswered(o.id);
  if (navigator.onLine) {
    await S.off.flush();
    const failed = (await S.off.status()).failed.find((f) => f.op_id === op.op_id);
    if (failed) {
      await S.off.dismissFailed(op.op_id);
      toast(failed.error || 'This job is no longer free', true);
      S.reroute();
      return;
    }
    toast(`The job is yours. ${o.from_name} can see you took it.`);
  } else {
    toast('Saved. It is sent when you have signal; if another company was first, you will see it here.');
  }
  go(`#/job/${jobId}`);
}

/** Check for new offers now and then, and say so once for each new one. */
let pollTimer = null;
export function startOfferWatch() {
  if (pollTimer || !S.boss) return;
  const check = async () => {
    if (!navigator.onLine || document.visibilityState !== 'visible' || !S.boss || S.locked) return;
    let r;
    try { r = await api('GET', '/api/share/offers'); } catch { return; }
    const seen = new Set((await S.off.getKv('share-seen').catch(() => null)) || []);
    const done = await answered();
    const fresh = r.offers.filter((o) => !seen.has(o.id) && !done.has(o.id));
    if (!fresh.length) return;
    await S.off.setKv('share-seen', [...seen, ...fresh.map((o) => o.id)].slice(-100));
    const o = fresh[0];
    toast(fresh.length === 1 ? `${o.from_name} offered you a job: ${o.vehicle}. See Home.` : `${fresh.length} jobs offered to you. See Home.`);
    if ((location.hash || '#/') === '#/' && !document.querySelector('.veil')) S.reroute();
  };
  pollTimer = setInterval(check, 45000);
  setTimeout(check, 4000);
}

// ---------- settings: More › Job sharing ----------

export async function settingsPage() {
  const main = screen({ title: 'Job sharing', back: '#/more' });
  main.innerHTML = '<div class="spin">Loading…</div>';
  let t;
  try {
    t = await api('GET', '/api/share/tally');
    await S.off.setKv('share-tally', t);
    await S.off.setKv('sharing', { on: t.share_on, free: t.share_free, has_base: t.has_base });
  } catch (e) {
    if (e.status !== 0) throw e;
    t = await S.off.getKv('share-tally');
  }
  const st = (await sharingState()) || (t ? { on: t.share_on, free: t.share_free, has_base: t.has_base } : { on: false, free: true, has_base: false });
  const partners = t?.partners || [];
  main.innerHTML = `
    ${!navigator.onLine ? '<div class="banner amber">No signal: changes are saved on this phone and sent when you have signal.</div>' : ''}
    <div class="card">
      <p class="mt0">When you are too busy or too far, pass a job to a nearby Marlon Tow company. When they are, they pass jobs to you.</p>
      <p class="soft mb0">It is free. No money changes hands between companies: the company that tows bills the customer as normal. Other companies only see your company name and phone. The owner's name and number go only to the company that takes the job.</p>
    </div>
    <div class="card tight">
      <label class="check" style="padding:14px"><input type="checkbox" id="s-on" ${st.on ? 'checked' : ''}><span class="grow"><b>Take part in job sharing</b><br><small>Pass jobs on and get jobs passed to you</small></span></label>
      <label class="check" style="padding:14px"><input type="checkbox" id="s-free" ${st.free !== false ? 'checked' : ''} ${st.on ? '' : 'disabled'}><span class="grow"><b>Free to take jobs now</b><br><small>Turn off when your trucks are all busy</small></span></label>
    </div>
    <div class="card">
      <b>Where your company is based</b>
      <p class="soft">${st.has_base ? 'Set. Nearby companies are found from here (and from the pickup place of each job).' : 'Not set yet. Needed so nearby companies can be found. Tap below while you are at your yard or office.'}</p>
      <button class="btn block" id="s-base">📍 ${st.has_base ? 'Set it again to where I am now' : 'Set it to where I am now'}</button>
      <p class="err" id="s-err"></p>
    </div>
    <div class="section-title"><span>Jobs passed between you and others</span></div>
    ${partners.length ? `<div class="card tight">${partners.map((p) => `<div class="row"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${esc(p.text)}${p.owe > 0 ? ' · you owe them one' : p.owe < 0 ? ' · they owe you one' : ''}</div></div>${p.phone ? `<a class="btn small" href="tel:${esc(p.phone)}">Call</a>` : ''}</div>`).join('')}</div>`
    : '<div class="card soft">No jobs passed yet.</div>'}`;
  const err = main.querySelector('#s-err');
  const save = async (data, msg) => {
    if (data.share_on && !st.has_base) { err.textContent = 'Set where your company is based first (the button above).'; main.querySelector('#s-on').checked = false; return; }
    await S.off.enqueue('share.settings', data);
    toast(navigator.onLine ? msg : 'Saved. It is sent when you have signal.');
    settingsPage();
  };
  main.querySelector('#s-on').onchange = (e) => save({ share_on: e.target.checked }, e.target.checked ? 'Job sharing is on' : 'Job sharing is off');
  main.querySelector('#s-free').onchange = (e) => save({ share_free: e.target.checked }, e.target.checked ? 'Free to take jobs' : 'Set to busy');
  main.querySelector('#s-base').onclick = async (e) => {
    e.target.disabled = true;
    err.textContent = '';
    const p = await getPosition();
    e.target.disabled = false;
    if (p.error) { err.textContent = gpsHelp(p.error).replace(/tap Here again/g, 'tap the button again').replace(/ Or type the place\./, ''); return; }
    st.has_base = true;
    await save({ base_lat: p.lat, base_lng: p.lng }, 'Base saved');
  };
}

export { fmtWhen };

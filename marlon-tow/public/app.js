// The phone app for bosses and drivers. Hash routes (#/new, #/job/<id> ...) so it works offline from one page.
import { api, ApiError, esc, toast, formatMoney, registerSw } from './common.js';
import { Offline, db, storageIsPersistent } from './offline.js';
import { S, screen, go } from './app/state.js';
import * as Jobs from './app/jobs.js';
import * as Boss from './app/boss.js';
import * as Cfg from './app/settings.js';
import * as Setup from './app/setup.js';
import * as Share from './app/share.js';
import * as Track from './app/track.js';
import { makeWaitingProofs } from './app/proof.js';

S.fmt = (minor) => formatMoney(minor, S.cur);

const NAV_BOSS = [
  ['#/', '▦', 'Home'], ['#/jobs', '☰', 'Jobs'], ['#/new', '+', 'New tow', 'plus'], ['#/yard', '⌂', 'Yard'], ['#/more', '⋯', 'More'],
];
const NAV_DRIVER = [
  ['#/', '◉', 'My jobs'], ['#/jobs', '☰', 'Search'], ['#/new', '+', 'New tow', 'plus'], ['#/yard', '⌂', 'Yard'], ['#/more', '⋯', 'More'],
];

function drawNav() {
  let nav = document.getElementById('nav');
  if (!nav) {
    nav = document.createElement('nav');
    nav.id = 'nav';
    nav.className = 'nav';
    document.body.appendChild(nav);
  }
  const items = S.boss ? NAV_BOSS : NAV_DRIVER;
  nav.innerHTML = `<div class="in">${items.map(([h, ic, label, cls]) => `<a href="${h}" class="${cls || ''}" data-h="${h}"><span class="ic">${ic}</span>${esc(label)}</a>`).join('')}</div>`;
}

function markNav() {
  const r = location.hash || '#/';
  const top = '#/' + (r.slice(2).split('/')[0] || '');
  for (const a of document.querySelectorAll('#nav a')) {
    const h = a.dataset.h;
    a.classList.toggle('on', h === top || (h === '#/more' && top === '#/settings') || (h === '#/jobs' && top === '#/job') || (h === '#/' && r === '#/'));
  }
}

// ---------- sync pill ----------
let lastStatus = null;
S.paintSync = () => {
  const el = document.getElementById('sync');
  if (!el || !lastStatus) return;
  const s = lastStatus;
  el.className = 'sync ' + (!s.online ? 'off' : s.pending ? 'wait' : 'ok');
  el.textContent = !s.online ? (s.pending ? `Offline · ${s.pending} to send` : 'Offline') : s.pending ? (s.flushing ? `Sending ${s.pending}…` : `${s.pending} to send`) : 'Saved ✓';
  el.onclick = () => syncSheet();
};

const FAILED_LABEL = {
  photo: 'A photo', 'job.create': 'A new job', 'job.update': 'A job change', 'job.dropoff': 'A drop-off', 'payment.create': 'A payment',
  'share.offer': 'Passing a job on', 'share.withdraw': 'Taking an offer back', 'share.accept': 'Taking a job', 'share.decline': 'Saying no to a job',
  'share.settings': 'A job sharing setting',
};

async function syncSheet() {
  const { sheet } = await import('./common.js');
  const s = await S.off.status();
  const failed = s.failed.map((f) => `<div class="row"><div class="grow"><div class="t">${esc(FAILED_LABEL[f.kind] || 'A change')} was not saved</div><div class="s">${esc(f.error || '')}</div></div><button class="btn small" data-dismiss="${esc(f.op_id)}">OK</button></div>`).join('');
  const sh = sheet(`<h2>${s.online ? 'Online' : 'No signal'}</h2>
    <p class="soft">${s.pending ? `${s.pending} change${s.pending === 1 ? '' : 's'} saved on this phone ${s.online ? 'and being sent now' : 'and will be sent by itself when you have signal'}.` : 'Everything on this phone is saved to the office.'}</p>
    ${failed ? `<div class="section-title">Not saved</div><div class="card tight">${failed}</div>` : ''}
    ${s.error ? `<p class="err">${esc(s.error)}</p>` : ''}
    <button class="btn block primary" id="sync-now" ${s.online ? '' : 'disabled'}>Send now</button>`);
  sh.el.querySelector('#sync-now').onclick = () => { S.off.flush(); sh.close(); };
  for (const b of sh.el.querySelectorAll('[data-dismiss]')) b.onclick = async () => { await S.off.dismissFailed(b.dataset.dismiss); b.closest('.row').remove(); };
}

// ---------- routes ----------
const ROUTES = [
  [/^#?\/?$/, () => (S.boss ? Boss.dashboard() : Jobs.myJobs())],
  [/^#\/jobs$/, () => Jobs.list()],
  [/^#\/new$/, () => Jobs.pickType()],
  [/^#\/new\/(impound|crash)$/, (m) => Jobs.form(m[1])],
  [/^#\/job\/([A-Za-z0-9_-]+)$/, (m) => Jobs.detail(m[1])],
  [/^#\/job\/([A-Za-z0-9_-]+)\/edit$/, (m) => Jobs.edit(m[1])],
  [/^#\/yard$/, () => Boss.yard()],
  [/^#\/money$/, () => Boss.money()],
  [/^#\/more$/, () => Cfg.more()],
  [/^#\/map$/, () => (S.boss ? Track.mapPage() : go('#/'))],
  [/^#\/settings\/sharing$/, () => (S.boss ? Share.settingsPage() : go('#/more'))],
  [/^#\/settings\/(company|prices|team|trucks|places|plan|account)$/, (m) => Cfg.page(m[1])],
  [/^#\/setup$/, () => Setup.welcome()],
  [/^#\/setup\/(prices|team|trucks)$/, (m) => Cfg.page(m[1], { guide: true })],
  [/^#\/setup\/done$/, () => Setup.done()],
];

let drawing = 0;
async function reroute() {
  const h = location.hash || '#/';
  S.route = h;
  markNav();
  if (S.locked && !/^#\/(settings\/(plan|account)|more)$/.test(h)) return lockedScreen();
  // A new boss's first visit: the setup guide (prices, drivers, trucks) comes first, once each time the app opens.
  if (Setup.needsSetup()) {
    sessionStorage.setItem('mt-setup-shown', '1');
    if (!h.startsWith('#/setup')) return go('#/setup');
  }
  if (!h.startsWith('#/setup')) Setup.hush();
  const n = ++drawing;
  for (const [re, fn] of ROUTES) {
    const m = re.exec(h);
    if (m) {
      try { await fn(m); } catch (e) { if (n === drawing) showError(e); }
      return;
    }
  }
  go('#/');
}
S.reroute = reroute;

function showError(e) {
  if (e instanceof ApiError && e.status === 401) return toLogin();
  if (e instanceof ApiError && e.status === 402) { S.locked = e.message; return lockedScreen(); }
  if (!(e instanceof ApiError && e.status === 0)) console.error(e);
  const main = screen({ title: 'Something went wrong', back: '#/' });
  main.innerHTML = `<div class="empty"><div class="ic">⚠️</div><p>${esc(e.message || 'Something went wrong')}</p><button class="btn primary" id="retry">Try again</button></div>`;
  main.querySelector('#retry').onclick = reroute;
}

function lockedScreen() {
  const main = screen({ title: 'App paused', nav: true });
  main.innerHTML = `<div class="banner red">${esc(S.locked)}</div>
    <p class="soft">Nothing is lost. Jobs and receipts are kept, and the app opens again as soon as the plan is paid.</p>
    ${S.boss ? '<a class="btn primary block" href="#/settings/plan">See plan and pay</a>' : '<p>Please tell your boss.</p>'}`;
}

function toLogin() {
  location.href = '/?login=1&next=' + encodeURIComponent('/app' + (location.hash || ''));
}

// ---------- start ----------
async function joinFromLink() {
  const m = /^\/join\/([a-f0-9]{32,64})\/?$/.exec(location.pathname);
  if (!m) return;
  const main = screen({ title: 'Signing you in', nav: false });
  main.innerHTML = '<div class="spin">Signing in…</div>';
  try {
    // A new person on this phone: clear what an earlier person left here.
    await db.clear().catch(() => {});
    const r = await api('POST', '/api/auth/join', { token: m[1] });
    history.replaceState(null, '', '/app#/');
    toast(`Welcome, ${r.name}`);
  } catch (e) {
    main.innerHTML = `<div class="empty"><div class="ic">🔗</div><h2>This link did not work</h2><p>${esc(e.message)}</p><a class="btn" href="/">Go to log in</a></div>`;
    throw new Error('stop');
  }
}

async function loadMe() {
  try {
    const me = await api('GET', '/api/me');
    const old = await S.off.getKv('me').catch(() => null);
    if (old && old.user.id !== me.user.id) await db.clear().catch(() => {}); // someone else signed in on this phone
    await S.off.setKv('me', me).catch(() => {});
    return me;
  } catch (e) {
    if (e.status === 0) {
      const me = await S.off.getKv('me').catch(() => null);
      if (me) return me;
    }
    throw e;
  }
}

S.refreshMe = async () => {
  try { S.me = await loadMe(); S.off.setContext(S.me); } catch { /* keep the old copy */ }
};

/** Details the server put in the page. Only trusted when fresh: an old copy of the page never carries them. */
function readBoot() {
  try {
    const el = document.getElementById('boot');
    if (!el) return null;
    const boot = JSON.parse(el.textContent);
    el.remove();
    return boot?.me?.user && Math.abs(Date.now() - boot.at) < 5 * 60000 ? boot : null;
  } catch {
    return null;
  }
}

/** "No connection / Try again", drawn in place of whatever was loading. */
function noConnection(message, retry) {
  const main = screen({ title: 'Marlon Tow', nav: false });
  main.innerHTML = `<div class="empty"><div class="ic">📶</div><h2>No connection</h2><p>${esc(message || 'Weak signal. Try again.')}</p><p class="soft">Connect once to sign in. After that the app works with no signal.</p><button class="btn primary" id="reload">Try again</button></div>`;
  main.querySelector('#reload').onclick = retry || (() => location.reload());
}

/**
 * Nothing may say "Loading" for more than 10 seconds: any spinner still on screen after 10 seconds is replaced by
 * "No connection / Try again".
 */
export const LOADING_LIMIT_MS = 10000;
function loadingWatchdog() {
  const seen = new WeakMap();
  return setInterval(() => {
    for (const el of document.querySelectorAll('.spin')) {
      if (!seen.has(el)) { seen.set(el, Date.now()); continue; }
      if (Date.now() - seen.get(el) < LOADING_LIMIT_MS - 1000) continue;
      const shell = el.closest('#main') === null; // the whole app is still loading (first screen)
      noConnection('Weak signal. Try again.', shell ? () => location.reload() : () => reroute());
      break;
    }
  }, 1000);
}

/** Draw the app for the signed-in person (from the phone's copy or the server). */
function begin() {
  S.off.setContext(S.me);
  S.locked = S.me.access.usable ? null : (S.me.access.state === 'off' ? 'This account is switched off. Please contact Marlon Tow.' : 'Your Marlon Tow plan payment is overdue, so the app is paused until it is paid.');
  drawNav();
}

async function start() {
  loadingWatchdog();
  try {
    registerSw();
    S.off = new Offline();
    S.off.onAuth = toLogin;
    S.off.onLocked = (msg) => { S.locked = msg; reroute(); };
    S.off.subscribe((st) => {
      const sent = lastStatus && lastStatus.pending > 0 && st.pending === 0 && st.online;
      lastStatus = st;
      S.paintSync();
      // Everything just reached the office: redraw a job page or list so it shows the job number and receipt.
      // Never redraw a form being filled in, or under an open sheet.
      if (sent && /^#(\/?|\/jobs|\/job\/[A-Za-z0-9_-]+|\/yard)$/.test(location.hash || '#/') && !document.querySelector('.veil')) reroute();
    });
  } catch (e) {
    noConnection(e?.message);
    return;
  }
  try {
    await joinFromLink();
  } catch { return; }
  if (location.pathname !== '/app') history.replaceState(null, '', '/app' + location.hash);

  // The server wrote the signed-in details into the page: draw straight away, no more waiting on weak signal.
  const boot = readBoot();
  const saved = await S.off.getKv('me').catch(() => null);
  if (boot) {
    if (saved && saved.user.id !== boot.me.user.id) await db.clear().catch(() => {}); // someone else signed in on this phone
    S.off.setKv('me', boot.me).catch(() => {});
    S.me = boot.me;
    S.boot = boot;
    begin();
  } else if (saved) {
    // Opened before on this phone: draw straight away from the phone's copy, then check with the server quietly.
    S.me = saved;
    begin();
    loadMe().then(async (fresh) => {
      const changed = fresh.user.id !== saved.user.id || fresh.access.usable !== saved.access.usable || fresh.user.role !== saved.user.role;
      S.me = fresh;
      begin();
      if (changed) await reroute();
    }).catch((e) => {
      if (e.status === 401) return toLogin();
      if (e.status === 402) { S.locked = e.message; reroute(); }
      // No signal: keep working from the phone's copy.
    });
  } else {
    try {
      S.me = await loadMe();
    } catch (e) {
      if (e.status === 401) return toLogin();
      noConnection(e.message);
      return;
    }
    begin();
  }
  window.addEventListener('hashchange', () => { sessionStorage.setItem('mt-in-app', '1'); reroute(); });
  window.addEventListener('online', () => { S.refreshMe(); Cfg.finishPaypal().then((h) => { if (h) reroute(); }).catch(() => {}); });
  // Back from PayPal's page: take the payment first, so the app opens straight away.
  await Cfg.paypalReturn().catch(() => {});
  try { await reroute(); } catch (e) { showError(e); }
  S.off.flush();
  // Live truck tracking (only while a job is on the road), offers from nearby companies, and proof packs asked for with no signal.
  Track.startTracking();
  Share.startOfferWatch();
  S.off.subscribe((st) => { if (st.online && !st.pending) makeWaitingProofs().catch(() => {}); });
  window.addEventListener('online', () => { setTimeout(() => makeWaitingProofs().catch(() => {}), 3000); });
  makeWaitingProofs().catch(() => {});
  storageIsPersistent().then((ok) => {
    if (!ok) toast('Private browsing: changes stay on this page until you close it. Open Marlon Tow in a normal tab to keep them.', true);
  }).catch(() => {});
}

start();

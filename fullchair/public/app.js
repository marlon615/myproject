// FullChair worker app. One page, hash routes, built for a phone on the home screen.
import {
  h, mount, api, money, toCents, centsToInput, fmtDate, fmtTime, fmtLen, fmtUntil, addDays, weekday, DAYS, DAYS_SHORT, MONTHS_SHORT,
  minToInput, inputToMin, ago, initials, phonePretty, toast, sheet, closeSheet, confirmSheet, busy, field, input, select, toggle,
  copyText, waShare, registerSW, icon, parseDate,
} from '/common.js';
import { COUNTRIES, CURRENCY_SYMBOL, country, allZones, phoneExample } from '/countries.js';
import { renderSubscriptionButtons } from '/paypal-buttons.js';
import * as guide from '/setup-guide.js';

const $top = document.getElementById('top');
const $view = document.getElementById('view');
const $tabs = document.getElementById('tabs');
const $fab = document.getElementById('fab');

const S = { me: null, bookingUrl: '', notices: [], today: null, timer: null, route: '', unseen: 0, stamp: null, viewStamp: null, pulseAt: 0 };
const cur = () => S.me?.currency || 'USD';
const m = (c) => money(c, cur());

const STATUS = {
  booked: ['Booked', 'info'], arrived: ['Here now', 'good'], done: ['Done', ''], no_show: ['No-show', 'bad'], cancelled: ['Cancelled', 'bad'],
};
const SOURCE = { link: 'Booking link', manual: 'Added by you', ai_whatsapp: 'AI on WhatsApp', ai_instagram: 'AI on Instagram' };
const RELATIONS = [['client', 'Client'], ['partner', 'Partner'], ['friend', 'Friend'], ['family', 'Family'], ['blocked', 'Blocked']];

// ---------- shell ----------
const TABS = [['today', 'Today', 'today'], ['schedule', 'Calendar', 'calendar'], ['clients', 'Clients', 'clients'], ['money', 'Money', 'money'], ['more', 'More', 'more']];

function renderTabs(active) {
  $tabs.classList.remove('hidden');
  mount($tabs, h('nav', TABS.map(([r, label, ic]) => {
    const badge = r === 'more' && S.notices.length ? h('span.badge', S.notices.length)
      : r === 'today' && S.unseen ? h('span.badge', S.unseen) : null;
    return h('a', { href: `#/${r}`, class: active === r ? 'on' : '', 'aria-label': label }, icon(ic), label, badge);
  })));
}

/** The business's photo or logo, or their initials until they add one. */
function meAvatar(cls = 'div.me-avatar') {
  const w = S.me || {};
  return w.photo_url
    ? h(cls, h('img', { src: w.photo_url, alt: '' }))
    : h(cls, initials(w.business_name || 'FC'));
}

function top(title, { sub, back, right } = {}) {
  const bell = h('button.me-btn', { 'aria-label': 'Photo, logo and settings', onclick: () => go('settings') }, meAvatar(), S.notices.length ? h('span.dot') : null);
  mount($top,
    back ? h('button.back', { onclick: () => (history.length > 1 ? history.back() : go(back)) }, 'Back') : null,
    h('div.row.between',
      h('div.grow', h('div.title.ellipsis', title), sub ? h('div.sub', sub) : null),
      right !== undefined ? right : bell));
}

function go(path) { location.hash = '#/' + path; }

function skeleton(n = 3) { return Array.from({ length: n }, () => h('div.skeleton')); }

function emptyState(emoji, text, action) {
  return h('div.empty', h('div.big', emoji), h('p', text), action ? h('div', { style: { marginTop: '14px' } }, action) : null);
}

// ---------- boot ----------
async function loadMe() {
  const r = await api('GET', '/api/me');
  S.me = r.worker;
  S.notices = r.notices || [];
  S.bookingUrl = r.booking_url;
  S.link_live = r.link_live !== false;
  S.unpriced = r.unpriced_services || 0;
  S.ai_ready = !!r.ai_ready;
  return r;
}

async function boot() {
  try {
    await loadMe();
  } catch (e) {
    if (e.status === 401) { location.replace('/#login'); return; }
    mount($view, h('div.empty', h('div.big', '📶'), h('p', e.message), h('button.btn', { style: { marginTop: '14px' }, onclick: () => location.reload() }, 'Try again')));
    return;
  }
  $fab.addEventListener('click', () => go('new'));
  window.addEventListener('hashchange', route);
  // New bookings reach the business right away: a quick check every 15 seconds while the app is open,
  // and the moment they come back to it.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pulseCheck(); });
  window.addEventListener('focus', () => pulseCheck());
  window.addEventListener('online', () => pulseCheck());
  setInterval(() => { if (!document.hidden) pulseCheck(); }, PULSE_MS);
  // A new business that has not finished setup gets the voice guide the first time the app opens in a session.
  if (guide.shouldOpenGuide(S.me) && !location.hash.startsWith('#/welcome')) history.replaceState(null, '', '#/welcome');
  route();
  registerSW();
}

// ---------- live updates ----------
const PULSE_MS = 15000;
const LIVE_ROUTES = ['', 'today', 'schedule'];

async function pulseCheck() {
  if (!S.me?.access?.usable || Date.now() - S.pulseAt < 3000) return;
  S.pulseAt = Date.now();
  let p;
  try { p = await api('GET', '/api/pulse'); } catch { return; }
  const more = p.unseen > S.unseen;
  setUnseen(p.unseen);
  S.stamp = p.stamp;
  if (more) {
    toast(p.unseen === 1 ? 'New booking from a client' : `${p.unseen} new bookings from clients`);
    if (navigator.vibrate) { try { navigator.vibrate(200); } catch { /* not allowed */ } }
  }
  const stale = S.viewStamp && p.stamp !== S.viewStamp;
  const todayOld = (S.route === '' || S.route === 'today') && S.todayAt && Date.now() - S.todayAt > 120000;
  if ((stale || todayOld) && LIVE_ROUTES.includes(S.route) && !busyScreen()) route({ soft: true });
}

/** Do not redraw under the owner's thumb: an open sheet or a box they are typing in waits for the next check. */
function busyScreen() {
  const el = document.activeElement;
  return !!document.querySelector('.sheet') || (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

function setUnseen(n) {
  const changed = n !== S.unseen;
  S.unseen = n;
  if (changed) renderTabs(TAB_OF[S.route] || 'more');
  try {
    if (n && navigator.setAppBadge) navigator.setAppBadge(n);
    else if (!n && navigator.clearAppBadge) navigator.clearAppBadge();
  } catch { /* the home screen badge is a bonus */ }
}

async function markSeen(body) {
  try { await api('POST', '/api/appointments/seen', body); } catch { /* tried again next time */ }
}

// ---------- router ----------
const ROUTES = {
  '': today, today, welcome, schedule, new: newBooking, clients, client: clientDetail, money: moneyView, more,
  dashboard, link: bookingLink, qr: qrView, services, hours, ai: aiReplies, chat: aiChat, rebook, billing, settings, notices, install,
};
const TAB_OF = { '': 'today', today: 'today', welcome: 'today', schedule: 'schedule', new: 'schedule', clients: 'clients', client: 'clients', money: 'money' };

async function route(opts) {
  const soft = !!opts?.soft;
  clearInterval(S.timer);
  if (!soft) closeSheet();
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  let name = parts[0] || '';
  const params = Object.fromEntries(new URLSearchParams(qs || ''));
  if (name === 'clients' && parts[1]) { name = 'client'; params.id = parts[1]; }
  if (name === 'ai' && parts[1]) { name = 'chat'; params.id = parts[1]; }
  S.route = name;
  const fn = ROUTES[name] || today;
  const locked = !S.me.access.usable;
  renderTabs(TAB_OF[name] || 'more');
  $fab.classList.toggle('hidden', locked || !['', 'today', 'schedule', 'clients'].includes(name));
  if (!soft) window.scrollTo(0, 0);
  if (locked && !['billing', 'settings', 'notices'].includes(name)) return lockedView();
  S.viewStamp = null;
  if (!soft) mount($view, ...skeleton());
  try {
    await fn(params);
    if (S.route === name) guide.decorate(name, { me: S.me, view: $view, go, onNext: setupNext });
  } catch (e) {
    if (e.status === 401) { location.replace('/#login'); return; }
    if (e.code === 'account_locked') { await loadMe().catch(() => {}); return lockedView(); }
    mount($view, emptyState('⚠️', e.message, h('button.btn', { onclick: () => route() }, 'Try again')));
  }
}

function accessBanner() {
  const a = S.me.access;
  if (a.state === 'trial') {
    const left = Math.max(0, Math.round((parseDate(a.until) - parseDate(new Date().toISOString().slice(0, 10))) / 86400000));
    if (left > 4) return null;
    return h('a.banner.info', { href: '#/billing' }, '⏳', h('div.grow', `Your free trial ends ${left <= 0 ? 'today' : `in ${left} day${left === 1 ? '' : 's'}`}. Tap to see how to pay.`));
  }
  if (a.state === 'grace') return h('a.banner.warn', { href: '#/billing' }, '⚠️', h('div.grow', `Your monthly fee is due. Your account stays on until ${fmtDate(a.until)}. Tap to see how to pay.`));
  return null;
}

function lockedView() {
  $fab.classList.add('hidden');
  top('Account paused', { right: null });
  const off = S.me.access.state === 'off';
  mount($view, h('div.stack',
    h('div.card.gold.stack',
      h('h2', off ? 'Your account is switched off' : 'Your monthly fee is due'),
      h('p.muted', off
        ? 'Your bookings and clients are safe. Contact us to switch your account back on.'
        : 'Your bookings and clients are safe. Your booking link and AI replies are paused until your fee is paid. Once we mark you paid, everything switches back on.'),
      h('a.btn.primary.block', { href: '#/billing' }, 'How to pay')),
    S.notices.length ? h('a.card.link', { href: '#/notices' }, h('div.row', '🔔', h('div.grow', `${S.notices.length} new notice${S.notices.length === 1 ? '' : 's'}`), h('span.chev', '›'))) : null,
    h('button.btn.ghost.block', { onclick: logout }, 'Log out')));
}

async function logout() {
  await api('POST', '/api/auth/logout').catch(() => {});
  location.replace('/');
}

// ---------- TODAY ----------
async function today() {
  const d = await api('GET', '/api/today');
  S.today = d;
  const loadedAt = Date.now();
  S.todayAt = loadedAt;
  S.viewStamp = d.stamp;
  S.stamp = d.stamp;
  setUnseen(d.new_bookings.length);
  top('Today', { sub: fmtDate(d.date, { long: true }) });

  const nowMin = () => d.now_min + Math.floor((Date.now() - loadedAt) / 60000);
  const inChair = d.appointments.find((a) => a.id === d.in_chair);
  const next = d.next && d.appointments.find((a) => a.id === d.next.id);

  const count = h('div.count');
  const tick = () => { if (next) count.textContent = fmtUntil(next.start_min - nowMin()); };
  tick();
  S.timer = setInterval(tick, 15000);

  let heroCard;
  if (inChair) {
    heroCard = h('div.card.gold.hero.stack-sm',
      h('div.when', 'With you now'),
      h('div.name', inChair.client_name),
      h('p.muted', serviceText(inChair), ' · ', `since ${fmtTime(inChair.start_min)}`),
      h('div.btns', { style: { marginTop: '12px' } },
        inChair.can_finish ? h('button.btn.good', { onclick: (e) => setStatus(e.currentTarget, inChair, 'done') }, '✓ Done') : null,
        inChair.owed_cents > 0 ? h('button.btn.primary', { onclick: () => paySheet(inChair, true) }, `Mark paid ${m(inChair.owed_cents)}`) : null),
      next ? h('p.small.muted', { style: { marginTop: '10px' } }, `Next: ${next.client_name} at ${fmtTime(next.start_min)}`) : null);
  } else if (next) {
    heroCard = h('div.card.gold.hero',
      h('div.row.between',
        h('div.grow',
          h('div.when', 'Next client'),
          h('div.name.ellipsis', next.client_name),
          h('p.muted', `${fmtTime(next.start_min)} · ${serviceText(next)}`)),
        h('div.right', count, h('div.small.muted', 'to go'))),
      h('div.btns', { style: { marginTop: '14px' } },
        h('button.btn.good', { onclick: (e) => setStatus(e.currentTarget, next, 'arrived') }, 'Arrived'),
        next.whatsapp_link ? h('a.btn.wa', { href: next.whatsapp_link, target: '_blank', rel: 'noopener' }, 'WhatsApp') : null));
  } else {
    const left = d.appointments.filter((a) => a.status === 'booked').length;
    heroCard = h('div.card.hero.stack-sm',
      h('div.when', left ? 'Up next' : 'All clear'),
      h('div.name', d.appointments.length ? (left ? 'Waiting on your next client' : 'No more clients today') : 'No bookings today yet'),
      h('p.muted', 'Share your booking link to fill your schedule.'),
      h('div.btns', { style: { marginTop: '10px' } },
        h('button.btn.primary', { onclick: () => shareLink() }, 'Share my booking link'),
        h('a.btn', { href: '#/qr' }, 'Show my QR')));
  }

  const t = d.totals;
  const stats = h('div.stats',
    stat(t.booked, 'Booked today'), stat(t.done, 'Done'),
    stat(m(t.paid_today_cents), 'Paid today', 'good'), stat(m(t.owed_cents), 'Owed to you', t.owed_cents ? 'warn' : ''));

  const list = d.appointments.length
    ? h('div', d.appointments.map((a) => apptCard(a, { next: next && a.id === next.id })))
    : emptyState('🗓️', 'No bookings today.', h('button.btn', { onclick: () => go('new') }, 'Add a booking'));

  const extras = [];
  if (d.reminders_to_send > 0) {
    extras.push(h('button.card.link.row', { style: { width: '100%', textAlign: 'left' }, onclick: () => remindersSheet(d.tomorrow) },
      h('div.avatar', '🔔'), h('div.grow', h('h3', `${d.reminders_to_send} reminder${d.reminders_to_send === 1 ? '' : 's'} for tomorrow`), h('p.small.muted', 'Send each one from your WhatsApp in one tap')), h('span.chev', '›')));
  }
  if (d.rebook_count > 0) {
    extras.push(h('a.card.link.row', { href: '#/rebook' },
      h('div.avatar', '↻'), h('div.grow', h('h3', `${d.rebook_count} regular${d.rebook_count === 1 ? ' is' : 's are'} due back`), h('p.small.muted', '"Time for your next visit" ready to send')), h('span.chev', '›')));
  }

  mount($view, h('div.stack',
    accessBanner(),
    S.me.accepting_bookings ? null : h('a.banner.warn', { href: '#/link' }, '⏸️', h('div.grow', 'Your booking link is paused. Tap to switch it back on.')),
    priceBanner(),
    newBookingsCard(d.new_bookings),
    heroCard, stats,
    extras.length ? h('div.stack', extras) : null,
    h('div.section-label', `Today's list`),
    list,
    h('div.section-label', `Coming up`),
    d.upcoming.length
      ? h('div', d.upcoming.map((a) => apptCard(a, { showDate: true, actions: false })))
      : h('p.small.muted', `Nothing booked in the next ${d.upcoming_days} days yet.`),
    h('a.btn.ghost.block', { href: '#/schedule', style: { marginTop: '10px' } }, 'Open the calendar')));
}

/** Bookings and cancellations clients made that the business has not seen yet, on any day. */
function newBookingsCard(list) {
  if (!list.length) return null;
  const when = (a) => `${fmtDate(a.date)} · ${fmtTime(a.start_min)}`;
  return h('div.card.gold.new-bookings.stack-sm',
    h('div.row.between',
      h('h3', list.length === 1 ? '🔔 New booking' : `🔔 ${list.length} new bookings`),
      h('button.btn.xs', { onclick: (e) => busy(e.currentTarget, async () => { await markSeen({ ids: list.map((a) => a.id) }); route({ soft: true }); }) }, 'Got it')),
    ...list.map((a) => h('button.nb-row', {
      onclick: async () => { await markSeen({ ids: [a.id] }); apptSheet(a.id); },
    },
      h('div.grow',
        h('div.who.ellipsis', a.client_name),
        h('div.small.muted', `${when(a)} · ${serviceText(a)}`)),
      a.status === 'cancelled' ? h('span.chip.bad', 'Cancelled by client') : h('span.chip.good', 'New'))));
}

function priceBanner() {
  if (!S.link_live) return h('a.banner.warn', { href: '#/services' }, '💲', h('div.grow', 'Your booking link is not live yet. Set your prices to open it.'));
  if (S.unpriced > 0) return h('a.banner.info', { href: '#/services' }, '💲', h('div.grow', `${S.unpriced} service${S.unpriced === 1 ? ' has' : 's have'} no price, so clients cannot book ${S.unpriced === 1 ? 'it' : 'them'} yet. Tap to set prices.`));
  return null;
}

function stat(v, l, cls = '') { return h('div.stat', h('div.v' + (cls ? '.' + cls : ''), v), h('div.l', l)); }

function serviceText(a) { return (a.services || []).map((s) => s.name).join(' + ') || 'Appointment'; }

function apptCard(a, { next = false, showDate = false, actions = true } = {}) {
  const [label, tone] = STATUS[a.status] || [a.status, ''];
  const acts = [];
  if (!actions) { /* a later day: tap the card for everything */ } else if (a.status === 'booked') {
    acts.push(h('button.btn.xs.good', { onclick: (e) => { e.stopPropagation(); setStatus(e.currentTarget, a, 'arrived'); } }, 'Arrived'));
    if (a.can_finish) {
      acts.push(h('button.btn.xs', { onclick: (e) => { e.stopPropagation(); setStatus(e.currentTarget, a, 'done'); } }, 'Done'));
      acts.push(h('button.btn.xs.bad', { onclick: (e) => { e.stopPropagation(); noShow(e.currentTarget, a); } }, 'No-show'));
    }
  } else if (a.status === 'arrived' && a.can_finish) {
    acts.push(h('button.btn.xs.good', { onclick: (e) => { e.stopPropagation(); setStatus(e.currentTarget, a, 'done'); } }, '✓ Done'));
  }
  if (actions && a.owed_cents > 0 && a.status !== 'cancelled' && a.status !== 'no_show') {
    acts.push(h('button.btn.xs.warn', { onclick: (e) => { e.stopPropagation(); paySheet(a, a.status !== 'done'); } }, `Mark paid ${m(a.owed_cents)}`));
  }
  if (actions && a.receipt_ready) {
    acts.push(h('button.btn.xs' + (a.receipt_sent_at ? '' : '.wa'), { onclick: (e) => { e.stopPropagation(); receiptSheet(a.id); } }, a.receipt_sent_at ? '🧾 Receipt sent' : '🧾 Send receipt'));
  }
  const paid = a.total_cents > 0 && a.paid_cents >= a.total_cents && a.status !== 'cancelled';
  return h('div.appt', { class: `${a.status}${next ? ' next' : ''}`, onclick: () => apptSheet(a.id), role: 'button', tabindex: 0 },
    h('div.time', h('div.t', fmtTime(a.start_min).replace(' ', ' ')), h('div.len', fmtLen(a.end_min - a.start_min)), showDate ? h('div.len', fmtDate(a.date)) : null),
    h('div.grow',
      h('div.row.between', h('div.who.ellipsis', a.client_name), h('span.chip' + (tone ? '.' + tone : ''), label)),
      h('div.what', serviceText(a)),
      h('div.row.small', { style: { marginTop: '4px' } },
        a.total_cents ? h('span' + (paid ? '.good' : '.muted'), paid ? `Paid ${m(a.paid_cents)}` : m(a.total_cents)) : null,
        a.source && a.source !== 'manual' ? h('span.faint', '· ' + SOURCE[a.source]) : null),
      a.note ? h('p.small.muted', { style: { marginTop: '4px' } }, '📝 ' + a.note) : null,
      acts.length ? h('div.acts', acts) : null));
}

async function setStatus(btn, a, status) {
  await busy(btn, async () => {
    const res = await api('POST', `/api/appointments/${a.id}/status`, { status });
    const msg = { arrived: `${a.client_name} is here`, done: 'Marked done', no_show: 'Marked no-show', booked: 'Booking put back', cancelled: 'Booking cancelled' }[status];
    if (!(status === 'done' && (a.owed_cents > 0 || res.appointment?.receipt_ready))) toast(msg);
    closeSheet();
    if (status === 'done' && a.owed_cents > 0) {
      setTimeout(() => paySheet({ ...a, status: 'done' }, false), 250);
    } else if (status === 'done' && res.appointment?.receipt_ready) {
      setTimeout(() => receiptSheet(a.id, 'Marked done ✓'), 250);
    }
    refresh();
  });
}

async function noShow(btn, a) {
  if (!(await confirmSheet(`Mark ${a.client_name} as a no-show?`, 'Their time opens up for other clients.', 'Mark no-show', 'bad'))) return;
  setStatus(btn, a, 'no_show');
}

function refresh() {
  if (['', 'today', 'schedule', 'client', 'money'].includes(S.route)) route();
}

const METHOD = { cash: 'Cash', card: 'Card', transfer: 'Transfer', cashapp: 'Cash App', zelle: 'Zelle' };

function paySheet(a, markDone) {
  sheet((close) => {
    const amount = input({ inputmode: 'decimal', value: centsToInput(a.owed_cents), placeholder: '0' });
    let method = 'cash';
    const seg = h('div.seg.grid', Object.entries(METHOD).map(([v, l]) => h('button', { type: 'button', class: v === method ? 'on' : '', onclick: (e) => { method = v; seg.querySelectorAll('button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); } }, l)));
    const done = markDone && ['booked', 'arrived'].includes(a.status) && a.can_finish !== false;
    let doneBox = done;
    const btn = h('button.btn.primary.block', {
      onclick: (e) => busy(e.currentTarget, async () => {
        const cents = toCents(amount.value);
        if (!cents) throw new Error('Enter the amount paid');
        const res = await api('POST', `/api/appointments/${a.id}/pay`, { amount_cents: cents, method, mark_done: doneBox });
        close();
        refresh();
        if (res.appointment?.receipt_ready) setTimeout(() => receiptSheet(a.id, `Paid ${m(cents)} ✓`), 250);
        else toast(`Paid ${m(cents)}`);
      }),
    }, 'Mark paid');
    return h('div.stack',
      h('h2', `${a.client_name} paid`),
      h('p.muted', `${serviceText(a)} · ${m(a.total_cents)}${a.paid_cents ? ` · already paid ${m(a.paid_cents)}` : ''}`),
      field(`Amount (${cur()})`, amount, 'Change it if they paid part, or gave a tip.'),
      seg,
      done ? h('div.row.between.card.tight', h('span', 'Also mark the visit done'), toggle(true, (v) => { doneBox = v; })) : null,
      btn);
  });
}

async function apptSheet(id) {
  const { appointment: a, payments } = await api('GET', `/api/appointments/${id}`);
  if (a.seen_at == null && a.source !== 'manual') markSeen({ ids: [a.id] }).then(() => pulseCheck());
  const [label, tone] = STATUS[a.status] || [a.status, ''];
  sheet((close) => {
    const note = h('textarea.input', { placeholder: 'Add a note for this visit', maxlength: 300 }, a.note || '');
    const acts = [];
    if (a.status === 'booked') {
      acts.push(h('button.btn.good', { onclick: (e) => setStatus(e.currentTarget, a, 'arrived') }, 'Arrived'));
      if (a.can_finish) {
        acts.push(h('button.btn', { onclick: (e) => setStatus(e.currentTarget, a, 'done') }, 'Done'));
        acts.push(h('button.btn.bad', { onclick: (e) => noShow(e.currentTarget, a) }, 'No-show'));
      }
    } else if (a.status === 'arrived') {
      if (a.can_finish) acts.push(h('button.btn.good', { onclick: (e) => setStatus(e.currentTarget, a, 'done') }, '✓ Done'));
      acts.push(h('button.btn', { onclick: (e) => setStatus(e.currentTarget, a, 'booked') }, 'Not arrived'));
    } else if (a.status === 'done') {
      acts.push(h('button.btn', { onclick: (e) => setStatus(e.currentTarget, a, 'arrived') }, 'Undo done'));
    } else if (a.status === 'no_show' || a.status === 'cancelled') {
      acts.push(h('button.btn', { onclick: (e) => setStatus(e.currentTarget, a, 'booked') }, 'Put booking back'));
    }
    const reminded = () => api('POST', `/api/appointments/${a.id}/reminded`).catch(() => {});
    const reminder = a.reminder_link
      ? h('div.btns',
        h('a.btn.wa', { href: a.reminder_link, target: '_blank', rel: 'noopener', onclick: reminded }, a.reminder_sent_at ? 'Remind again on WhatsApp' : 'Remind on WhatsApp'),
        a.reminder_sms_link ? h('a.btn', { href: a.reminder_sms_link, onclick: reminded }, 'Remind by text') : null)
      : null;
    return h('div.stack',
      h('div.row.between', h('h2.grow.ellipsis', a.client_name), h('span.chip' + (tone ? '.' + tone : ''), label)),
      h('p.muted', `${fmtDate(a.date, { long: true })} · ${fmtTime(a.start_min)} to ${fmtTime(a.end_min)}`),
      h('div.list',
        (a.services || []).map((s) => h('div.item', { style: { cursor: 'default' } }, h('div.grow', s.name, h('div.small.muted', fmtLen(s.duration_min))), h('div.num', m(s.price_cents)))),
        h('div.item', { style: { cursor: 'default' } }, h('div.grow.muted', 'Total'), h('div.num', m(a.total_cents))),
        h('div.item', { style: { cursor: 'default' } }, h('div.grow.muted', 'Paid'), h('div.num' + (a.owed_cents ? '' : '.good'), m(a.paid_cents)))),
      payments.length ? h('div.stack-sm', payments.map((p) => h('div.row.small.muted',
        h('div.grow', `${m(p.amount_cents)} ${(METHOD[p.method] || p.method).toLowerCase()} · ${fmtDate(p.paid_date)}`),
        h('button.btn.xs.ghost', { onclick: (e) => busy(e.currentTarget, async () => { if (!(await confirmSheet('Undo this payment?', `${m(p.amount_cents)} will be taken off.`, 'Undo payment', 'bad'))) return; await api('DELETE', `/api/payments/${p.id}`); toast('Payment removed'); refresh(); }) }, 'Undo')))) : null,
      a.owed_cents > 0 && !['cancelled', 'no_show'].includes(a.status) ? h('button.btn.primary.block', { onclick: () => paySheet(a, true) }, `Mark paid ${m(a.owed_cents)}`) : null,
      a.receipt_ready ? h('button.btn.wa.block', { onclick: () => receiptSheet(a.id) }, a.receipt_sent_at ? '🧾 Receipt sent · see or send again' : '🧾 Send receipt') : null,
      acts.length ? h('div.btns', acts) : null,
      a.can_finish || !['booked', 'arrived'].includes(a.status) ? null : h('p.small.muted', `Done and No-show open at ${fmtTime(a.start_min)}. You can mark it paid any time.`),
      reminder,
      h('div.btns',
        a.whatsapp_link ? h('a.btn.wa', { href: a.whatsapp_link, target: '_blank', rel: 'noopener' }, 'WhatsApp') : null,
        a.sms_link ? h('a.btn', { href: a.sms_link }, 'Text') : null,
        h('a.btn', { href: `#/clients/${a.client_id}`, onclick: close }, 'Client card')),
      field('Note', note),
      h('button.btn.sm', { onclick: (e) => busy(e.currentTarget, async () => { await api('PATCH', `/api/appointments/${a.id}`, { note: note.value }); toast('Note saved'); refresh(); }) }, 'Save note'),
      h('p.tiny.faint', `${SOURCE[a.source] || ''}${a.created_at ? ' · booked ' + ago(a.created_at) : ''}`),
      a.status === 'booked' ? h('button.btn.ghost.bad.block', { onclick: async (e) => { if (await confirmSheet('Cancel this booking?', 'The time opens up again. Let the client know on WhatsApp.', 'Cancel booking', 'bad')) setStatus(e.currentTarget, a, 'cancelled'); } }, 'Cancel booking') : null);
  });
}

async function receiptSheet(id, note = '') {
  let r;
  try { r = (await api('GET', `/api/appointments/${id}/receipt`)).receipt; } catch (e) { toast(e.message, 'bad'); return; }
  if (!r.ready) { toast('Mark the visit paid in full first'); return; }
  sheet((close) => {
    const status = r.sent_at
      ? h('p.small.good', r.sent_via === 'whatsapp_api' ? `✓ Sent on WhatsApp by FullChair ${ago(r.sent_at)}` : `✓ Opened in your WhatsApp ${ago(r.sent_at)}`)
      : r.auto ? h('p.small.muted', 'Sending by itself on WhatsApp…') : null;
    const fromApp = r.can_send_from_app
      ? h('button.btn' + (r.sent_at ? '' : '.primary') + '.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          await api('POST', `/api/appointments/${id}/receipt/send`, { again: !!r.sent_at });
          toast('Receipt sent on WhatsApp');
          close();
          refresh();
        }),
      }, r.sent_at ? 'Send again from FullChair' : 'Send from FullChair')
      : null;
    const own = r.whatsapp_link
      ? h('a.btn.wa.block', { href: r.whatsapp_link, target: '_blank', rel: 'noopener', onclick: () => { api('POST', `/api/appointments/${id}/receipt/opened`).catch(() => {}); setTimeout(() => { close(); refresh(); }, 400); } }, r.can_send_from_app ? 'Open in my WhatsApp' : 'Send on WhatsApp')
      : h('p.small.muted', 'No phone number on this client card. Copy the receipt and send it however you like.');
    const byText = r.sms_link
      ? h('a.btn.block', { href: r.sms_link, onclick: () => { api('POST', `/api/appointments/${id}/receipt/opened`).catch(() => {}); } }, '💬 Send by text')
      : null;
    return h('div.stack',
      note ? h('div.paid-note', note) : null,
      h('h2', '🧾 Receipt'),
      status,
      h('div.receipt', r.text),
      fromApp,
      own,
      byText,
      h('button.btn.block', { onclick: async () => { await copyText(r.text); toast('Receipt copied'); } }, 'Copy receipt'));
  });
}

function remindersSheet(list) {
  sheet(() => h('div.stack',
    h('h2', 'Reminders for tomorrow'),
    h('p.muted.small', 'Each button opens WhatsApp or your text messages with the reminder written for you. Just press send.'),
    h('div.list', list.filter((a) => a.reminder_link).map((a) => {
      const sent = h('span.chip' + (a.reminder_sent_at ? '.good' : ''), a.reminder_sent_at ? 'Sent' : fmtTime(a.start_min));
      const mark = () => { api('POST', `/api/appointments/${a.id}/reminded`).then(() => { sent.className = 'chip good'; sent.textContent = 'Sent'; }).catch(() => {}); };
      return h('div.item', { style: { cursor: 'default' } },
        h('div.avatar', initials(a.client_name)),
        h('div.grow', h('div', a.client_name, ' ', sent), h('div.small.muted', serviceText(a)),
          h('div.acts', h('a.btn.xs.wa', { href: a.reminder_link, target: '_blank', rel: 'noopener', onclick: mark }, 'WhatsApp'),
            a.reminder_sms_link ? h('a.btn.xs', { href: a.reminder_sms_link, onclick: mark }, 'Text') : null)));
    }))));
}

// ---------- WELCOME ----------
// The Next button on the services and link steps of the first-time setup guide.
async function setupNext(step, btn) {
  await busy(btn, async () => {
    if (step === 'services') {
      await loadMe().catch(() => {});
      if (!S.link_live || S.unpriced > 0) throw new Error('Give every service a price first');
    }
    guide.nextStep(step, go);
  });
}

async function welcome(params) {
  top('Welcome to FullChair', { sub: S.me.business_name });
  if (params.done) return guide.doneView({ api, loadMe, mount, view: $view, go });
  if (S.me.setup_done === 0) return mount($view, guide.welcomeView(S.me, go));
  await loadMe().catch(() => {});
  const steps = [
    ['💲', S.link_live && !S.unpriced ? '✓ Your prices are set' : 'Set your prices', 'Check each service and its price. Clients see these on your booking page.', 'services'],
    ['🔗', 'Share your link', 'Put it in your Instagram bio and WhatsApp status.', 'link'],
  ];
  mount($view, h('div.stack',
    h('div.card.gold.stack-sm', h('h2', 'You are set up.'), h('p.muted', `Your free trial runs until ${fmtDate(S.me.access.until || S.me.trial_ends || '')}. Two steps and clients can book you:`)),
    h('div.list', steps.map(([e, t, s, r]) => h('a.item', { href: `#/${r}` }, h('div.avatar', e), h('div.grow', h('div', t), h('div.small.muted', s)), h('span.chev', '›')))),
    h('a.btn.primary.block', { href: '#/today' }, 'Go to Today')));
}

// ---------- CALENDAR ----------
async function schedule(params) {
  const start = params.date || S.today?.date || new Date().toISOString().slice(0, 10);
  const first = addDays(start, -3);
  const days = Array.from({ length: 21 }, (_, i) => addDays(first, i));
  const sel = params.date || start;
  top('Calendar', { sub: fmtDate(sel, { long: true }) });
  const [r, p] = await Promise.all([
    api('GET', `/api/appointments?from=${first}&to=${days[days.length - 1]}`),
    api('GET', '/api/pulse').catch(() => null),
  ]);
  if (p) { S.viewStamp = p.stamp; S.stamp = p.stamp; setUnseen(p.unseen); }
  const byDay = new Map(days.map((d) => [d, []]));
  for (const a of r.appointments) if (byDay.has(a.date) && a.status !== 'cancelled') byDay.get(a.date).push(a);
  const strip = h('div.pick', days.map((d) => {
    const n = byDay.get(d).length;
    const x = parseDate(d);
    return h('button.day', { class: d === sel ? 'on' : '', onclick: () => go(`schedule?date=${d}`) },
      h('div.w', DAYS_SHORT[x.getUTCDay()]), h('div.d', x.getUTCDate()), h('div.m', MONTHS_SHORT[x.getUTCMonth()]), h('div.n', n ? `${n} booked` : ' '));
  }));
  const dayAppts = r.appointments.filter((a) => a.date === sel);
  const off = r.time_off.filter((t) => t.date === sel);
  const items = [
    ...dayAppts.map((a) => ({ start: a.start_min, el: apptCard(a) })),
    ...off.map((t) => ({ start: t.start_min, el: h('div.block-off', h('span', `🚫 ${t.end_min - t.start_min >= 1440 ? 'Day off' : `${fmtTime(t.start_min)} to ${fmtTime(t.end_min)}`}${t.note ? ' · ' + t.note : ''}`), h('button.btn.xs.ghost', { onclick: (e) => busy(e.currentTarget, async () => { await api('DELETE', `/api/time-off/${t.id}`); toast('Time off removed'); route(); }) }, 'Remove')) })),
  ].sort((a, b) => a.start - b.start);
  const paid = dayAppts.reduce((s, a) => s + a.paid_cents, 0);
  const active = dayAppts.filter((a) => !['cancelled', 'no_show'].includes(a.status));
  mount($view, h('div.stack',
    strip,
    h('div.row.between',
      h('div.small.muted', `${active.length} booking${active.length === 1 ? '' : 's'}${paid ? ` · ${m(paid)} paid` : ''}`),
      h('div.row', h('input.input', { type: 'date', value: sel, style: { minHeight: '36px', padding: '6px 10px', width: '150px' }, onchange: (e) => e.target.value && go(`schedule?date=${e.target.value}`) }))),
    items.length ? h('div', items.map((i) => i.el)) : emptyState('🗓️', 'Nothing booked on this day.'),
    h('div.btns', { style: { marginTop: '14px' } },
      h('a.btn', { href: `#/new?date=${sel}` }, 'Add booking'),
      h('button.btn', { onclick: () => timeOffSheet(sel) }, 'Block time off'))));
}

function timeOffSheet(date) {
  sheet((close) => {
    const d = input({ type: 'date', value: date });
    let allDay = true;
    const from = input({ type: 'time', value: '12:00' });
    const to = input({ type: 'time', value: '13:00' });
    const times = h('div.grid2.hidden', field('From', from), field('To', to));
    const note = input({ placeholder: 'e.g. Holiday, dentist', maxlength: 80 });
    return h('div.stack',
      h('h2', 'Block time off'),
      h('p.muted.small', 'Clients cannot book in this time. Bookings already made stay as they are.'),
      field('Date', d),
      h('div.row.between.card.tight', h('span', 'Whole day'), toggle(true, (v) => { allDay = v; times.classList.toggle('hidden', v); })),
      times, field('Note (only you see this)', note),
      h('button.btn.primary.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          const body = { date: d.value, note: note.value, all_day: allDay };
          if (!allDay) { body.start_min = inputToMin(from.value); body.end_min = inputToMin(to.value); }
          const r = await api('POST', '/api/time-off', body);
          toast('Time blocked');
          if (r.existing_bookings_in_block) toast(`Heads up: ${r.existing_bookings_in_block} booking${r.existing_bookings_in_block === 1 ? ' is' : 's are'} already in that time`);
          close();
          route();
        }),
      }, 'Block it'));
  });
}

// ---------- NEW BOOKING ----------
async function newBooking(params) {
  top('New booking', { back: 'today', right: null });
  const { services: all } = await api('GET', '/api/services');
  const svc = all.filter((s) => s.active);
  const st = { ids: [], date: params.date || S.today?.date || new Date().toISOString().slice(0, 10), start: null, client: null, force: false };
  if (params.client) {
    try { const c = await api('GET', `/api/clients/${params.client}`); st.client = c.client; } catch { /* ignore */ }
  }
  const svcBox = h('div.stack-sm');
  const dayBox = h('div');
  const timeBox = h('div');
  const clientBox = h('div.stack-sm');
  const note = h('textarea.input', { placeholder: 'Note (optional)', maxlength: 300, style: { minHeight: '60px' } });
  const err = h('div.err.hidden');
  const save = h('button.btn.primary.block', { onclick: (e) => submit(e.currentTarget) }, 'Book it');

  function drawServices() {
    const total = svc.filter((s) => st.ids.includes(s.id));
    mount(svcBox,
      svc.map((s) => h('div.check', {
        class: st.ids.includes(s.id) ? 'on' : '',
        onclick: () => { st.ids = st.ids.includes(s.id) ? st.ids.filter((x) => x !== s.id) : [...st.ids, s.id]; st.start = null; drawServices(); drawTimes(); },
      }, h('div.box', st.ids.includes(s.id) ? '✓' : ''), h('div.grow', s.name, h('div.small.muted', fmtLen(s.duration_min))), h('div.num.muted', m(s.price_cents)))),
      total.length > 1 ? h('p.small.gold', `Booked as one slot: ${fmtLen(total.reduce((a, s) => a + s.duration_min, 0))} · ${m(total.reduce((a, s) => a + s.price_cents, 0))}`) : null);
  }
  function drawDays() {
    const base = S.today?.date || new Date().toISOString().slice(0, 10);
    const days = Array.from({ length: 30 }, (_, i) => addDays(base, i));
    mount(dayBox, h('div.pick', days.map((d) => {
      const x = parseDate(d);
      return h('button.day', { class: d === st.date ? 'on' : '', onclick: () => { st.date = d; st.start = null; drawDays(); drawTimes(); } },
        h('div.w', DAYS_SHORT[x.getUTCDay()]), h('div.d', x.getUTCDate()), h('div.m', MONTHS_SHORT[x.getUTCMonth()]));
    })));
  }
  async function drawTimes() {
    if (!st.ids.length) { mount(timeBox, h('p.muted.small', 'Pick a service to see free times.')); return; }
    mount(timeBox, h('div.spinner'));
    try {
      const r = await api('GET', `/api/slots?date=${st.date}&services=${st.ids.join(',')}`);
      const other = input({ type: 'time', style: { maxWidth: '150px' } });
      other.addEventListener('change', () => { st.start = inputToMin(other.value); st.force = true; timeBox.querySelectorAll('.times button').forEach((b) => b.classList.remove('on')); });
      mount(timeBox,
        r.slots.length
          ? h('div.times', r.slots.map((t) => h('button', { class: st.start === t && !st.force ? 'on' : '', onclick: (e) => { st.start = t; st.force = false; other.value = ''; timeBox.querySelectorAll('.times button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); } }, fmtTime(t))))
          : h('p.muted.small', 'No free times on this day for that length.'),
        h('div.row', { style: { marginTop: '12px' } }, h('span.small.muted.grow', 'Fit someone in at another time:'), other));
    } catch (e) {
      mount(timeBox, h('p.bad.small', e.message));
    }
  }
  function drawClient() {
    if (st.client) {
      mount(clientBox, h('div.check.on', h('div.avatar', initials(st.client.name)), h('div.grow', st.client.name, h('div.small.muted', phonePretty(st.client.phone))), h('button.btn.xs', { onclick: () => { st.client = null; drawClient(); } }, 'Change')));
      return;
    }
    const q = input({ placeholder: 'Search your clients by name or number', autocomplete: 'off' });
    const results = h('div.list.hidden');
    const name = input({ placeholder: 'New client name', autocomplete: 'off' });
    const phone = input({ type: 'tel', placeholder: 'WhatsApp number (optional)' });
    st.newClient = { name, phone };
    let t;
    q.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        if (q.value.trim().length < 2) { results.classList.add('hidden'); return; }
        const r = await api('GET', `/api/clients?q=${encodeURIComponent(q.value.trim())}`).catch(() => ({ clients: [] }));
        mount(results, r.clients.slice(0, 6).map((c) => h('button.item', { onclick: () => { st.client = c; drawClient(); } }, h('div.avatar', initials(c.name)), h('div.grow', c.name, h('div.small.muted', phonePretty(c.phone) || 'No number')))));
        results.classList.toggle('hidden', !r.clients.length);
      }, 220);
    });
    mount(clientBox, q, results, h('p.small.muted.center', 'or'), name, phone);
  }
  async function submit(btn) {
    err.classList.add('hidden');
    const fail = (msg) => { err.textContent = msg; err.classList.remove('hidden'); };
    if (!st.ids.length) return fail('Pick at least one service.');
    if (st.start == null) return fail('Pick a time.');
    const body = { service_ids: st.ids, date: st.date, start_min: st.start, note: note.value, force: st.force };
    if (st.client) body.client_id = st.client.id;
    else {
      if (!st.newClient.name.value.trim()) return fail('Pick a client or type a new client name.');
      body.client_name = st.newClient.name.value;
      body.client_phone = st.newClient.phone.value;
    }
    await busy(btn, async () => {
      try {
        await api('POST', '/api/appointments', body);
      } catch (e) {
        if (e.code === 'outside_hours' && (await confirmSheet('Outside your hours', `${e.message} Book it anyway?`, 'Book anyway'))) {
          await api('POST', '/api/appointments', { ...body, force: true });
        } else throw e;
      }
      toast('Booked');
      go(st.date === S.today?.date ? 'today' : `schedule?date=${st.date}`);
    });
  }
  drawServices(); drawDays(); drawTimes(); drawClient();
  mount($view, h('div.stack',
    h('div.section-label', 'Service'), svcBox,
    h('div.section-label', 'Day'), dayBox,
    h('div.section-label', 'Time'), timeBox,
    h('div.section-label', 'Client'), clientBox,
    note, err, h('div.sticky-cta.over-tabs', save)));
}

// ---------- CLIENTS ----------
async function clients(params) {
  const tab = params.tab === 'personal' ? 'personal' : 'client';
  top('Clients');
  const q = input({ placeholder: 'Search name or number', value: params.q || '', type: 'search' });
  const box = h('div');
  const load = async () => {
    const qs = new URLSearchParams({ relation: tab === 'personal' ? 'personal' : 'client' });
    if (q.value.trim()) qs.set('q', q.value.trim());
    const r = await api('GET', `/api/clients?${qs}`);
    mount(box, r.clients.length
      ? h('div.list', r.clients.map((c) => h('a.item', { href: `#/clients/${c.id}` },
        h('div.avatar', initials(c.name)),
        h('div.grow',
          h('div.ellipsis', c.name),
          h('div.small.muted', tab === 'personal' ? relLabel(c.relation) : [`${c.visits} visit${c.visits === 1 ? '' : 's'}`, c.last_visit ? `last ${fmtDate(c.last_visit)}` : null, c.next_visit ? `next ${fmtDate(c.next_visit)}` : null].filter(Boolean).join(' · '))),
        c.owed_cents > 0 ? h('span.chip.warn', `owes ${m(c.owed_cents)}`) : null,
        h('span.chev', '›'))))
      : emptyState(tab === 'personal' ? '🛡️' : '👥', tab === 'personal'
        ? 'Nobody here yet. Add your partner, friends and family so the AI never answers them.'
        : q.value ? 'No clients match that.' : 'Your clients appear here after their first booking.'));
  };
  let t;
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 250); });
  const seg = h('div.seg',
    h('button', { class: tab === 'client' ? 'on' : '', onclick: () => go('clients') }, 'Clients'),
    h('button', { class: tab === 'personal' ? 'on' : '', onclick: () => go('clients?tab=personal') }, 'Friends & family'));
  mount($view, h('div.stack', seg, q,
    tab === 'personal' ? h('button.btn.block', { onclick: personalSheet }, '+ Add partner, friend or family') : h('button.btn.block', { onclick: newClientSheet }, '+ Add client'),
    box));
  await load();
}

function relLabel(r) { return (RELATIONS.find(([v]) => v === r) || [r, r])[1]; }

function newClientSheet() {
  sheet((close) => {
    const name = input({ placeholder: 'Name' });
    const phone = input({ type: 'tel', placeholder: 'WhatsApp number' });
    const notes = h('textarea.input', { placeholder: 'Notes (optional)' });
    return h('div.stack', h('h2', 'New client'), field('Name', name), field('WhatsApp number', phone), field('Notes', notes),
      h('button.btn.primary.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          const r = await api('POST', '/api/clients', { name: name.value, phone: phone.value, notes: notes.value });
          close();
          go(`clients/${r.client.id}`);
        }),
      }, 'Save client'));
  });
}

function personalSheet() {
  sheet((close) => {
    const name = input({ placeholder: 'Name' });
    const phone = input({ type: 'tel', placeholder: 'WhatsApp number' });
    const ig = input({ placeholder: '@instagram (optional)' });
    const rel = select(RELATIONS.slice(1), 'family');
    return h('div.stack', h('h2', 'Never auto-reply to this person'),
      h('p.muted.small', 'AI booking replies never answer anyone on this list. You keep chatting with them yourself as normal.'),
      field('Name', name), field('Who they are', rel), field('WhatsApp number', phone), field('Instagram', ig),
      h('button.btn.primary.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          await api('POST', '/api/ai/personal', { name: name.value, phone: phone.value, instagram_handle: ig.value, relation: rel.value });
          toast('Added. The AI will never reply to them.');
          close();
          if (S.route === 'clients') go('clients?tab=personal'); else route();
        }),
      }, 'Add'));
  });
}

async function clientDetail(params) {
  const r = await api('GET', `/api/clients/${params.id}`);
  const c = r.client;
  top(c.name, { back: 'clients', sub: [phonePretty(c.phone), c.instagram_handle ? '@' + c.instagram_handle : null].filter(Boolean).join(' · ') || null, right: null });
  const notes = h('textarea.input', { placeholder: 'Hair type, how they like it, allergies, anything to remember', maxlength: 1000 }, c.notes || '');
  const rel = select(RELATIONS, c.relation);
  rel.addEventListener('change', () => busy(rel, async () => { await api('PATCH', `/api/clients/${c.id}`, { relation: rel.value }); toast(rel.value === 'client' ? 'Marked as a client' : 'The AI will never reply to them'); }));
  const t = r.totals;
  mount($view, h('div.stack',
    h('div.btns',
      r.whatsapp_link ? h('a.btn.wa', { href: r.whatsapp_link, target: '_blank', rel: 'noopener' }, 'WhatsApp') : null,
      h('a.btn.primary', { href: `#/new?client=${c.id}` }, 'Book them in')),
    h('div.stats',
      stat(t.visits, 'Visits'), stat(m(t.spent_cents), 'Paid in total', 'good'),
      stat(m(t.owed_cents), 'Owes you', t.owed_cents ? 'warn' : ''), stat(t.no_shows, 'No-shows', t.no_shows ? 'bad' : '')),
    t.first_visit ? h('p.small.muted', `Client since ${fmtDate(t.first_visit, { year: true })}`) : null,
    field('Notes', notes),
    h('button.btn.sm', { onclick: (e) => busy(e.currentTarget, async () => { await api('PATCH', `/api/clients/${c.id}`, { notes: notes.value }); toast('Notes saved'); }) }, 'Save notes'),
    field('This person is', rel, 'Partner, friend, family and blocked people never get AI replies or rebook messages.'),
    h('div.section-label', 'Visits'),
    r.visits.length ? h('div', r.visits.map((v) => apptCard({ ...v, client_name: fmtDate(v.date, { long: true }), client_id: c.id }, { showDate: false }))) : emptyState('🗓️', 'No visits yet.'),
    h('button.btn.ghost.block', { onclick: () => editClientSheet(c) }, 'Edit name and number')));
}

function editClientSheet(c) {
  sheet((close) => {
    const name = input({ value: c.name });
    const phone = input({ type: 'tel', value: c.phone ? '+' + c.phone : '' });
    const ig = input({ value: c.instagram_handle ? '@' + c.instagram_handle : '' });
    return h('div.stack', h('h2', 'Edit client'), field('Name', name), field('WhatsApp number', phone), field('Instagram', ig),
      h('button.btn.primary.block', { onclick: (e) => busy(e.currentTarget, async () => { await api('PATCH', `/api/clients/${c.id}`, { name: name.value, phone: phone.value, instagram_handle: ig.value }); toast('Saved'); close(); route(); }) }, 'Save'));
  });
}

// ---------- MONEY ----------
async function moneyView() {
  const d = await api('GET', '/api/money');
  top('Money', { sub: 'Every payment, straight to you' });
  const max = Math.max(1, ...d.week.days.map((x) => x.total_cents));
  mount($view, h('div.stack',
    h('div.card.gold.stack-sm', h('div.card-title', 'Made today'), h('div.bigmoney', m(d.today.total_cents)), h('p.small.muted', `${d.today.count} payment${d.today.count === 1 ? '' : 's'}`)),
    h('div.stats.two',
      stat(m(d.week.total_cents), `This week (from ${fmtDate(d.week.from)})`, 'good'),
      stat(m(d.month.total_cents), 'This month', 'good')),
    h('div.card',
      h('div.card-title', 'This week'),
      h('div.bars', d.week.days.map((x) => h('div.bar', { class: x.date === d.date ? 'on' : '', title: m(x.total_cents) },
        h('i', { style: { height: `${Math.max(3, (x.total_cents / max) * 100)}%` } }), h('span', DAYS_SHORT[weekday(x.date)][0])))),
      h('div.row.between.small.muted', { style: { marginTop: '10px' } }, Object.entries(METHOD).map(([k, l]) => h('span', `${l} ${m(d.week.by_method[k] || 0)}`)))),
    h('div.section-label', `Who owes you · ${m(d.owing.total_cents)}`),
    d.owing.clients.length ? h('div.list', d.owing.clients.map((c) => h('div.item', { style: { cursor: 'default' } },
      h('div.avatar', initials(c.client_name)),
      h('a.grow', { href: `#/clients/${c.client_id}`, style: { color: 'inherit' } }, h('div', c.client_name), h('div.small.muted', c.visits.map((v) => fmtDate(v.date)).join(', '))),
      h('div.stack-sm.right',
        h('div.num.warn', m(c.owed_cents)),
        h('div.row', { style: { justifyContent: 'flex-end' } },
          c.client_phone ? h('a.btn.xs.wa', { href: `https://wa.me/${c.client_phone}?text=${encodeURIComponent(`Hi ${c.client_name.split(' ')[0]}, just a friendly note: ${m(c.owed_cents)} is still owing from your last visit. Thank you! ${S.me.business_name}`)}`, target: '_blank', rel: 'noopener' }, 'Remind') : null,
          h('button.btn.xs', { onclick: () => apptSheet(c.visits[0].id) }, 'Paid')))))) : h('div.card.center.muted', 'Nobody owes you. 🎉'),
    h('div.section-label', 'Latest payments'),
    d.recent.length ? h('div.list', d.recent.map((p) => h('button.item', { onclick: () => apptSheet(p.appointment_id) },
      h('div.grow', h('div', p.client_name), h('div.small.muted', `${fmtDate(p.paid_date)} · ${METHOD[p.method] || p.method}`)),
      h('div.num.good', m(p.amount_cents))))) : emptyState('💵', 'Payments you mark appear here.')));
}

// ---------- MORE ----------
async function more() {
  top('More', { sub: S.me.business_name });
  const a = S.me.access;
  const planText = { active: `Paid until ${fmtDate(a.until)}`, trial: `Free trial until ${fmtDate(a.until)}`, grace: `Fee due · on until ${fmtDate(a.until)}` }[a.state] || '';
  const item = (emoji, label, href, sub) => h('a.item', { href }, h('div.avatar', emoji), h('div.grow', h('div', label), sub ? h('div.small.muted', sub) : null), h('span.chev', '›'));
  mount($view, h('div.stack',
    accessBanner(),
    h('div.list',
      item('📊', 'My dashboard', '#/dashboard', 'Bookings, money, clients, no-shows, busiest days'),
      item('🔗', 'My booking link', '#/link', S.bookingUrl.replace(/^https?:\/\//, '')),
      item('▦', 'My QR code', '#/qr', 'Walk-ins scan it to book. Print it for the mirror or counter.'),
      item('💬', 'AI booking replies', '#/ai', S.ai_ready ? (S.me.ai_enabled ? 'On' : 'Off') : 'Coming soon'),
      item('↻', 'Rebook regulars', '#/rebook', '"Time for your next visit" messages')),
    h('div.list',
      item('🏷️', 'Services and prices', '#/services', S.unpriced ? `${S.unpriced} without a price` : 'What clients see and pay'),
      item('🕘', 'Hours, breaks and time off', '#/hours'),
      item('⚙️', 'Settings', '#/settings', 'Photo or logo, business address, country, booking rules, password'),
      item('🔔', 'Notices', '#/notices', S.notices.length ? `${S.notices.length} new` : null),
      item('📲', 'Add to home screen', '#/install'),
      item('🧾', 'My plan', '#/billing', planText)),
    h('button.btn.ghost.block', { onclick: logout }, 'Log out'),
    h('p.tiny.faint.center', 'FullChair · M. D. Williams Enterprise')));
}

// ---------- DASHBOARD ----------
async function dashboard(params) {
  const days = [7, 30, 90].includes(Number(params.days)) ? Number(params.days) : 30;
  top('My dashboard', { back: 'more', right: null });
  const s = await api('GET', `/api/stats?days=${days}`);
  const seg = h('div.seg', [7, 30, 90].map((n) => h('button', { class: n === days ? 'on' : '', onclick: () => go(`dashboard?days=${n}`) }, `${n} days`)));
  const maxDay = Math.max(1, ...s.weekday_counts);
  const maxRev = Math.max(1, ...s.revenue_series.map((x) => x.total_cents));
  const series = s.revenue_series.length > 31 ? s.revenue_series.filter((_, i) => i % Math.ceil(s.revenue_series.length / 30) === 0) : s.revenue_series;
  const busiest = s.busiest_days.filter((d) => d.bookings > 0);
  mount($view, h('div.stack',
    seg,
    h('div.stats',
      stat(s.bookings, 'Bookings'), stat(m(s.revenue_cents), 'Money made', 'good'),
      stat(s.total_clients, `Clients (${s.new_clients} new)`), stat(`${s.no_show_rate}%`, `No-shows (${s.counts.no_show})`, s.no_show_rate > 10 ? 'bad' : ''),
      stat(m(s.avg_ticket_cents), 'Average visit'), stat(s.counts.done, 'Visits done'),
      stat(s.upcoming, 'Booked ahead'), stat(s.peak_hour != null ? fmtTime(s.peak_hour * 60).replace(':00', '') : '-', 'Busiest hour')),
    h('div.card',
      h('div.card-title', 'Money made'),
      h('div.bars', { style: { gap: series.length > 14 ? '2px' : '6px' } }, series.map((x) => h('div.bar.on', { title: `${fmtDate(x.date)}: ${m(x.total_cents)}` }, h('i', { style: { height: `${Math.max(2, (x.total_cents / maxRev) * 100)}%` } }))))),
    h('div.card',
      h('div.card-title', 'Busiest days'),
      busiest.length ? h('p', h('b.gold', busiest[0].name), ` is your busiest day${busiest[1] ? `, then ${busiest[1].name}` : ''}.`) : h('p.muted', 'Not enough bookings yet.'),
      h('div.bars', { style: { marginTop: '10px' } }, [1, 2, 3, 4, 5, 6, 0].map((wd) => h('div.bar', { class: busiest[0] && wd === busiest[0].weekday ? 'on' : '' },
        h('i', { style: { height: `${Math.max(3, (s.weekday_counts[wd] / maxDay) * 100)}%` } }), h('span', DAYS_SHORT[wd]))))),
    s.top_services.length ? h('div.card',
      h('div.card-title', 'Top services'),
      h('div.stack-sm', s.top_services.slice(0, 6).map((t) => h('div',
        h('div.row.between.small', h('span', t.name), h('span.muted', `${t.n} booked · ${m(t.value || 0)}`)),
        h('div.meter', h('i', { style: { width: `${(t.n / s.top_services[0].n) * 100}%` } })))))) : null,
    h('div.card',
      h('div.card-title', 'Where bookings came from'),
      h('div.stack-sm', Object.entries(s.sources).map(([k, v]) => h('div.row.between.small', h('span', SOURCE[k] || k), h('span.num', v)))))));
}

// ---------- BOOKING LINK ----------
function shareText() {
  return `Book your next appointment with ${S.me.business_name} here: ${S.bookingUrl}`;
}
async function shareLink() {
  if (navigator.share) {
    try { await navigator.share({ title: `Book with ${S.me.business_name}`, text: `Book your next appointment with ${S.me.business_name}`, url: S.bookingUrl }); return; } catch { /* cancelled */ }
  }
  copyText(S.bookingUrl);
}

async function bookingLink() {
  top('My booking link', { back: 'more', right: null });
  const slug = input({ value: S.me.slug, autocapitalize: 'off', autocomplete: 'off', spellcheck: false });
  mount($view, h('div.stack',
    h('div.card.gold.stack',
      h('div.card-title', 'Your link'),
      h('div', { style: { fontSize: '20px', fontWeight: 750, wordBreak: 'break-all' } }, S.bookingUrl.replace(/^https?:\/\//, '')),
      h('div.btns',
        h('button.btn.primary', { onclick: () => copyText(S.bookingUrl) }, 'Copy'),
        h('button.btn', { onclick: shareLink }, 'Share'),
        h('a.btn', { href: S.bookingUrl, target: '_blank', rel: 'noopener' }, 'Open')),
      h('a.btn.block', { href: '#/qr' }, '▦ Show my QR')),
    h('div.card.stack-sm',
      h('h3', 'Where to put it'),
      h('p.small.muted', '1. Instagram: Edit profile, then Links, then paste it.'),
      h('p.small.muted', '2. WhatsApp status: post it with a nice photo of your work.'),
      h('p.small.muted', '3. WhatsApp Business: Business tools, then Profile, then Website.'),
      h('a.btn.wa.block', { href: waShare(shareText()), target: '_blank', rel: 'noopener', style: { marginTop: '10px' } }, 'Post it on WhatsApp')),
    h('div.card.row.between',
      h('div.grow', h('h3', 'Taking online bookings'), h('p.small.muted', 'Switch off to pause your link, for example on holiday.')),
      toggle(!!S.me.accepting_bookings, async (v, box) => { try { await saveMe({ accepting_bookings: v }); toast(v ? 'Your link is taking bookings' : 'Your link is paused'); } catch (e) { box.checked = !v; toast(e.message, 'bad'); } })),
    h('div.card.stack',
      h('h3', 'Change your link name'),
      field('Link name', slug, 'Letters, numbers and dashes. Your old link stops working if you change it.'),
      h('button.btn.sm', { onclick: (e) => busy(e.currentTarget, async () => { await saveMe({ slug: slug.value }); toast('Link changed'); route(); }) }, 'Save link name'))));
}

// ---------- QR CODE ----------
async function qrView() {
  top('My QR code', { back: 'link', right: null });
  const { drawQrCard, qrFileName } = await import('/qr.js');
  const canvas = drawQrCard(document.createElement('canvas'), { url: S.bookingUrl, businessName: S.me.business_name });
  canvas.className = 'qr-card';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `QR code for ${S.bookingUrl}`);
  const fileName = qrFileName(S.me.slug);
  const toBlob = () => new Promise((ok, bad) => canvas.toBlob((b) => (b ? ok(b) : bad(new Error('Could not make the picture'))), 'image/png'));
  async function download(btn) {
    await busy(btn, async () => {
      const blob = await toBlob();
      const href = URL.createObjectURL(blob);
      const a = h('a', { href, download: fileName });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 60000);
      toast('QR code saved. Print it for your mirror or counter.');
    });
  }
  async function share(btn) {
    await busy(btn, async () => {
      const blob = await toBlob();
      const file = new File([blob], fileName, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: `Book with ${S.me.business_name}` }); } catch { /* cancelled */ }
      } else {
        await download(btn);
      }
    });
  }
  mount($view, h('div.stack',
    h('div.qr-wrap', canvas),
    h('p.small.muted.center', 'Walk-ins point their phone camera at it and book their next visit. Hold your phone up, or print it.'),
    h('div.btns',
      h('button.btn.primary', { onclick: (e) => download(e.currentTarget) }, 'Download to print'),
      h('button.btn', { onclick: (e) => share(e.currentTarget) }, 'Share picture')),
    h('button.btn.ghost.block', { onclick: () => copyText(S.bookingUrl) }, 'Copy my link'),
    h('div.card.stack-sm',
      h('h3', 'Tips for printing'),
      h('p.small.muted', 'Print it at least 10 cm wide so it scans from a step away.'),
      h('p.small.muted', 'Stick it on the mirror, the counter or the door.'),
      h('p.small.muted', 'If you change your link name, download and print a new one.'))));
}

async function saveMe(body) {
  const r = await api('PATCH', '/api/me', body);
  S.me = r.worker;
  S.bookingUrl = r.booking_url;
  return r;
}

// ---------- SERVICES ----------
async function services() {
  top('Services and prices', { back: 'more', right: null });
  const { services: list } = await api('GET', '/api/services');
  const move = async (i, dir) => {
    const ids = list.map((s) => s.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await api('POST', '/api/services/order', { ids });
    route();
  };
  mount($view, h('div.stack',
    priceBanner(),
    h('p.small.muted', 'Tap a service to change its price. Clients can pick more than one service and book them as one longer slot.'),
    list.length ? h('div.list', list.map((s, i) => h('div.item', { style: { cursor: 'default', opacity: s.active ? 1 : 0.5 } },
      h('div.grow', { onclick: () => serviceSheet(s), style: { cursor: 'pointer' } },
        h('div', s.name, s.active ? null : h('span.chip', { style: { marginLeft: '8px' } }, 'Hidden'), s.active && !(s.price_cents > 0) ? h('span.chip.warn', { style: { marginLeft: '8px' } }, 'Needs a price') : null),
        h('div.small.muted', [fmtLen(s.duration_min), s.price_cents > 0 ? m(s.price_cents) : 'No price', s.rebook_weeks ? `rebook after ${s.rebook_weeks} week${s.rebook_weeks === 1 ? '' : 's'}` : null].filter(Boolean).join(' · '))),
      h('div.row', { style: { gap: '4px' } },
        h('button.btn.xs.ghost', { 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
        h('button.btn.xs.ghost', { 'aria-label': 'Move down', disabled: i === list.length - 1, onclick: () => move(i, 1) }, '↓'))))) : emptyState('🏷️', 'Add your first service.'),
    h('button.btn.primary.block', { onclick: () => serviceSheet(null) }, '+ Add a service')));
}

const LENGTHS = [10, 15, 20, 30, 40, 45, 50, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360, 420, 480];
function serviceSheet(s) {
  sheet((close) => {
    const name = input({ value: s?.name || '', placeholder: 'Service name', maxlength: 60 });
    const lens = LENGTHS.includes(s?.duration_min) || !s ? LENGTHS : [...LENGTHS, s.duration_min].sort((a, b) => a - b);
    const len = select(lens.map((n) => [n, fmtLen(n)]), s?.duration_min || 45);
    const price = input({ inputmode: 'decimal', value: centsToInput(s?.price_cents), placeholder: 'Your price', required: true });
    const rebook = select([['', 'No reminder'], ...[1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24].map((n) => [n, `${n} week${n === 1 ? '' : 's'}`])], s?.rebook_weeks ?? '');
    const desc = input({ value: s?.description || '', placeholder: 'Short description clients see (optional)', maxlength: 200 });
    let active = s ? !!s.active : true;
    return h('div.stack',
      h('h2', s ? 'Edit service' : 'New service'),
      field('Name', name), h('div.grid2', field('How long it takes', len), field(`Price (${CURRENCY_SYMBOL.USD})`, price)),
      field('Rebook nudge after', rebook, 'For regulars: when to suggest their next visit.'),
      field('Description', desc),
      s ? h('div.row.between.card.tight', h('span', 'Show on my booking link'), toggle(active, (v) => { active = v; })) : null,
      h('button.btn.primary.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          if (!(toCents(price.value) > 0)) throw new Error('Enter a price for this service');
          const body = { name: name.value, duration_min: Number(len.value), price_cents: toCents(price.value), rebook_weeks: rebook.value ? Number(rebook.value) : null, description: desc.value };
          if (s) await api('PATCH', `/api/services/${s.id}`, { ...body, active });
          else await api('POST', '/api/services', body);
          await loadMe().catch(() => {});
          toast('Saved');
          close();
          route();
        }),
      }, 'Save'),
      s ? h('button.btn.ghost.bad.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          if (!(await confirmSheet(`Delete ${s.name}?`, 'Past bookings keep their details.', 'Delete', 'bad'))) return;
          const r = await api('DELETE', `/api/services/${s.id}`);
          toast(r.hidden ? 'Hidden from your link (it has past bookings)' : 'Deleted');
          route();
        }),
      }, 'Delete service') : null);
  });
}

// ---------- HOURS ----------
async function hours() {
  top('Hours and breaks', { back: 'more', right: null });
  const inSetup = S.me.setup_done === 0 && !!guide.setupStep();
  const [hrs, off] = await Promise.all([api('GET', '/api/hours'), api('GET', '/api/time-off')]);
  const week = Array.from({ length: 7 }, (_, wd) => ({
    hours: hrs.hours.filter((x) => x.weekday === wd).map((x) => ({ ...x })),
    breaks: hrs.breaks.filter((x) => x.weekday === wd).map((x) => ({ ...x })),
  }));
  const box = h('div.stack');
  const timeRow = (list, i, redraw, label) => {
    const b = list[i];
    const fit = { flex: '1 1 0', minWidth: 0, width: 'auto', paddingLeft: '8px', paddingRight: '4px', fontSize: '15px' };
    const s = input({ type: 'time', value: minToInput(b.start_min), step: 300, style: fit });
    const e = input({ type: 'time', value: minToInput(b.end_min === 1440 ? 1439 : b.end_min), step: 300, style: fit });
    s.addEventListener('change', () => { b.start_min = inputToMin(s.value) ?? b.start_min; });
    e.addEventListener('change', () => { const v = inputToMin(e.value); b.end_min = v === 1439 ? 1440 : v ?? b.end_min; });
    return h('div.row', { style: { gap: '6px', flexWrap: 'nowrap' } }, h('span.small.muted', { style: { width: '40px', flex: 'none' } }, label), s, h('span.muted', 'to'), e,
      h('button.btn.xs.ghost', { 'aria-label': 'Remove', onclick: () => { list.splice(i, 1); redraw(); } }, '✕'));
  };
  const draw = () => mount(box, [1, 2, 3, 4, 5, 6, 0].map((wd) => {
    const day = week[wd];
    const redraw = () => draw();
    const open = day.hours.length > 0;
    return h('div.card.stack-sm', { style: { opacity: open ? 1 : 0.7 } },
      h('div.row.between', h('h3', DAYS[wd]),
        h('div.row', h('span.small.muted', open ? 'Open' : 'Closed'), toggle(open, (v) => {
          if (v) { day.hours = [{ weekday: wd, start_min: 540, end_min: 1080 }]; } else { day.hours = []; day.breaks = []; }
          redraw();
        }))),
      open ? [
        day.hours.map((_, i) => timeRow(day.hours, i, redraw, 'Open')),
        day.breaks.map((_, i) => timeRow(day.breaks, i, redraw, 'Break')),
        h('div.row',
          h('button.btn.xs', { onclick: () => { day.breaks.push({ weekday: wd, start_min: 780, end_min: 840, label: 'Lunch' }); redraw(); } }, '+ Break'),
          h('button.btn.xs.ghost', { onclick: () => { const last = day.hours[day.hours.length - 1]; day.hours.push({ weekday: wd, start_min: Math.min(1380, last.end_min + 60), end_min: Math.min(1440, last.end_min + 180) }); redraw(); } }, '+ Second shift'),
          h('button.btn.xs.ghost', { onclick: () => { const src = week[wd]; for (const t of [1, 2, 3, 4, 5, 6, 0]) if (t !== wd && week[t].hours.length) { week[t].hours = src.hours.map((x) => ({ ...x, weekday: t })); week[t].breaks = src.breaks.map((x) => ({ ...x, weekday: t })); } redraw(); toast('Copied to your other open days'); } }, 'Copy to open days')),
      ] : null);
  }));
  draw();
  const save = h('button.btn.primary.block', {
    onclick: (e) => busy(e.currentTarget, async () => {
      const all = week.flatMap((d) => d.hours);
      const brk = week.flatMap((d) => d.breaks);
      await api('PUT', '/api/hours', { hours: all, breaks: brk });
      if (inSetup) guide.nextStep('hours', go); else toast('Hours saved');
    }),
  }, inSetup ? 'Save hours and continue' : 'Save hours');
  mount($view, h('div.stack',
    h('p.small.muted', 'Clients can only book inside your open hours, never on a break or time off.'),
    box,
    h('div.sticky-cta.over-tabs', save),
    h('div.section-label', 'Time off coming up'),
    off.time_off.length ? h('div.list', off.time_off.map((t) => h('div.item', { style: { cursor: 'default' } },
      h('div.grow', h('div', fmtDate(t.date, { long: true })), h('div.small.muted', `${t.end_min - t.start_min >= 1440 ? 'Whole day' : `${fmtTime(t.start_min)} to ${fmtTime(t.end_min)}`}${t.note ? ' · ' + t.note : ''}`)),
      h('button.btn.xs.ghost', { onclick: (e) => busy(e.currentTarget, async () => { await api('DELETE', `/api/time-off/${t.id}`); toast('Removed'); route(); }) }, 'Remove')))) : h('p.small.muted', 'None. Add holidays and days off so nobody books them.'),
    h('button.btn.block', { onclick: () => timeOffSheet(S.today?.date || new Date().toISOString().slice(0, 10)) }, '+ Block time off')));
}

// ---------- AI REPLIES ----------
async function aiReplies(params) {
  top('AI booking replies', { back: 'more', right: null });
  const [ch, inbox] = await Promise.all([api('GET', '/api/channels'), api('GET', '/api/ai/conversations')]);
  const wa = ch.channels.find((c) => c.kind === 'whatsapp');
  const ig = ch.channels.find((c) => c.kind === 'instagram');
  const st = ch.setup;
  if (params.connected) toast(`${params.connected === 'instagram' ? 'Instagram' : 'WhatsApp'} connected`);
  if (params.error) toast({ expired: 'That took too long. Please try again.', cancelled: 'Connection cancelled.', taken: 'That account is already connected to another FullChair account.', failed: 'Could not connect. Please try again.' }[params.error] || 'Could not connect', 'bad');

  const connectCard = (kind) => {
    const c = kind === 'whatsapp' ? wa : ig;
    const ready = kind === 'whatsapp' ? st.whatsapp_ready : st.instagram_ready;
    const title = kind === 'whatsapp' ? 'WhatsApp Business' : 'Instagram DMs';
    const emoji = kind === 'whatsapp' ? '🟢' : '📸';
    let body;
    if (c) {
      body = h('div.row.between', h('div', h('span.chip.good', 'Connected'), ' ', h('span.small.muted', c.display)),
        h('button.btn.xs.ghost', { onclick: (e) => busy(e.currentTarget, async () => { if (!(await confirmSheet(`Disconnect ${title}?`, 'The AI stops answering there. Your messages stay in your own app.', 'Disconnect', 'bad'))) return; await api('DELETE', `/api/channels/${kind}`); toast('Disconnected'); route(); }) }, 'Disconnect'));
    } else if (!ready) {
      body = h('p.small.muted', 'Coming soon. This switches on as soon as Meta approves FullChair for business messaging.');
    } else if (kind === 'whatsapp') {
      body = h('div.stack-sm',
        h('p.small.muted', 'Keep your same number. You move it onto the WhatsApp Business app, then connect it here. You can still chat from your phone as normal.'),
        h('button.btn.wa.block', { onclick: (e) => connectWhatsApp(e.currentTarget, st) }, 'Connect WhatsApp Business'));
    } else {
      body = h('div.stack-sm',
        h('p.small.muted', 'Your Instagram must be a Business or Creator account.'),
        h('button.btn.block', { onclick: (e) => busy(e.currentTarget, async () => { const r = await api('POST', '/api/channels/instagram/start'); location.href = r.url; }) }, 'Connect Instagram'));
    }
    return h('div.card.stack-sm', h('div.row', h('div.avatar', emoji), h('h3.grow', title)), body);
  };

  const anyConnected = wa || ig;
  mount($view, h('div.stack',
    h('div.card.gold.stack-sm',
      h('h3', 'Books clients while you work'),
      h('p.small.muted', 'When a client messages to book, the AI offers your truly free times and books them in. It only answers booking messages. It never replies to partner, friends or family, never chats about anything else, and steps back as soon as you reply yourself.')),
    S.ai_ready
      ? h('div.card.row.between',
        h('div.grow', h('h3', 'AI replies'), h('p.small.muted', anyConnected ? (S.me.ai_enabled ? 'On. Answering booking messages.' : 'Off') : 'Connect WhatsApp or Instagram first')),
        toggle(!!S.me.ai_enabled, async (v, box) => { try { await saveMe({ ai_enabled: v }); toast(v ? 'AI replies are on' : 'AI replies are off'); } catch (e) { box.checked = !v; toast(e.message, 'bad'); } }))
      : h('div.card.row.between', h('div.grow', h('h3', 'AI replies'), h('p.small.muted', 'Not switched on yet. Your booking link, reminders and receipts all work without it.')), h('span.soon', 'Coming soon')),
    S.ai_ready ? connectCard('whatsapp') : null, S.ai_ready ? connectCard('instagram') : null,
    h('a.card.link.row', { href: '#/clients?tab=personal' }, h('div.avatar', '🛡️'), h('div.grow', h('h3', 'Never reply to these people'), h('p.small.muted', 'Partner, friends and family')), h('span.chev', '›')),
    h('div.section-label', `Chats · ${inbox.booked_by_ai_30d} booked by AI in 30 days`),
    inbox.conversations.length ? h('div.list', inbox.conversations.map((v) => h('a.item', { href: `#/ai/${v.id}` },
      h('div.avatar', v.channel === 'whatsapp' ? '🟢' : '📸'),
      h('div.grow',
        h('div.ellipsis', v.client_name || v.contact_name || (v.channel === 'whatsapp' ? phonePretty(v.contact_id) : 'Instagram user')),
        h('div.small.muted.ellipsis', v.last_message || '')),
      v.relation && v.relation !== 'client' ? h('span.chip', relLabel(v.relation)) : v.ai_paused ? h('span.chip.warn', 'AI paused') : v.worker_replying ? h('span.chip.info', 'You replied') : h('span.tiny.faint', ago(v.updated_at)))))
      : h('p.small.muted.center', 'Booking chats the AI handles show up here.'),
    h('details.card.small.muted', h('summary', 'Setup details'), h('div.stack-sm', { style: { marginTop: '10px' } },
      h('p', `Reader: ${st.ai_reader === 'claude' ? 'Claude AI' : 'built-in rules (AI key not set yet)'}`),
      h('p', 'Webhook: ', h('code', st.webhook_url)),
      h('p', 'Instagram redirect: ', h('code', st.instagram_redirect))))));
}

function loadFacebookSdk(appId, version) {
  return new Promise((resolve, reject) => {
    if (window.FB) return resolve(window.FB);
    window.fbAsyncInit = () => { window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version }); resolve(window.FB); };
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () => reject(new Error('Could not load Facebook. Check your connection.'));
    document.head.append(s);
  });
}

// WhatsApp Embedded Signup with "coexistence": the worker keeps using the WhatsApp Business app on the same number.
async function connectWhatsApp(btn, st) {
  await busy(btn, async () => {
    const FB = await loadFacebookSdk(st.meta_app_id, st.graph_version);
    const ids = {};
    const onMsg = (event) => {
      if (!/^https:\/\/(www|web|business)\.facebook\.com$/.test(event.origin)) return;
      try {
        const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (data?.type === 'WA_EMBEDDED_SIGNUP' && data.data) {
          if (data.data.phone_number_id) ids.phone_number_id = data.data.phone_number_id;
          if (data.data.waba_id) ids.waba_id = data.data.waba_id;
        }
      } catch { /* other messages */ }
    };
    window.addEventListener('message', onMsg);
    const code = await new Promise((resolve) => {
      FB.login((resp) => resolve(resp?.authResponse?.code || null), {
        config_id: st.meta_config_id,
        response_type: 'code',
        override_default_response_type: true,
        extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' },
      });
    });
    await new Promise((r) => setTimeout(r, 800));
    window.removeEventListener('message', onMsg);
    if (!code) throw new Error('WhatsApp connection was cancelled.');
    if (!ids.phone_number_id || !ids.waba_id) throw new Error('WhatsApp did not send the account details. Please try again.');
    await api('POST', '/api/channels/whatsapp', { code, ...ids });
    toast('WhatsApp Business connected');
    route();
  });
}

async function aiChat(params) {
  const inbox = await api('GET', '/api/ai/conversations');
  const v = inbox.conversations.find((c) => c.id === params.id);
  if (!v) throw new Error('Chat not found');
  const { messages } = await api('GET', `/api/ai/conversations/${v.id}/messages`);
  const name = v.client_name || v.contact_name || (v.channel === 'whatsapp' ? phonePretty(v.contact_id) : 'Instagram user');
  top(name, { back: 'ai', sub: v.channel === 'whatsapp' ? 'WhatsApp' : 'Instagram', right: null });
  const rel = select(RELATIONS, v.relation || 'client');
  rel.addEventListener('change', () => busy(rel, async () => { await api('PATCH', `/api/ai/conversations/${v.id}`, { relation: rel.value }); toast(rel.value === 'client' ? 'Saved' : 'The AI will never reply to them'); }));
  mount($view, h('div.stack',
    h('div.card.row.between', h('div.grow', h('h3', 'AI replies in this chat'), h('p.small.muted', v.worker_replying ? 'Paused for now because you replied yourself.' : 'Answers booking messages only.')),
      toggle(!v.ai_paused, async (on, box) => { try { await api('PATCH', `/api/ai/conversations/${v.id}`, { ai_paused: !on }); toast(on ? 'AI on for this chat' : 'AI paused for this chat'); } catch (e) { box.checked = !on; toast(e.message, 'bad'); } })),
    field('This person is', rel),
    h('div.section-label', 'Latest messages'),
    messages.length ? h('div.bubbles', messages.map((x) => h('div.bubble', { class: x.direction === 'in' ? 'in' : x.direction === 'echo' ? 'echo' : 'out' },
      x.body || (x.direction === 'echo' ? 'You replied from your phone' : '(no text)'),
      h('div.meta', `${x.direction === 'out' ? 'AI · ' : x.direction === 'echo' ? 'You · ' : ''}${ago(x.created_at)}`)))) : h('p.muted.small', 'No messages kept.'),
    v.client_id ? h('a.btn.block', { href: `#/clients/${v.client_id}` }, 'Open client card') : null));
}

// ---------- REBOOK ----------
async function rebook() {
  top('Rebook regulars', { back: 'more', right: null });
  const { nudges } = await api('GET', '/api/rebook');
  mount($view, h('div.stack',
    h('p.small.muted', 'Regulars whose usual time has come round. Each button opens WhatsApp with the message written for you, sent from your own number.'),
    nudges.length ? h('div.stack', nudges.map((n) => {
      const card = h('div.card.stack-sm',
        h('div.row', h('div.avatar', initials(n.client_name)), h('div.grow',
          h('div', n.client_name),
          h('div.small.muted', `${n.visits} visits · last ${n.service.toLowerCase()} ${fmtDate(n.last_date)} · ${n.overdue_days > 0 ? `${n.overdue_days} days overdue` : 'due now'}`))),
        h('p.small', { style: { background: 'var(--surface-2)', padding: '10px 12px', borderRadius: '12px' } }, n.message),
        h('div.btns',
          h('a.btn.wa', { href: n.wa_link, target: '_blank', rel: 'noopener', onclick: () => { api('POST', `/api/rebook/${n.client_id}/sent`).then(() => { card.style.opacity = '0.5'; }).catch(() => {}); } }, 'Send on WhatsApp'),
          h('button.btn.ghost', { onclick: (e) => busy(e.currentTarget, async () => { await api('POST', `/api/rebook/${n.client_id}/sent`); card.remove(); }) }, 'Skip')));
      return card;
    })) : emptyState('🙌', 'No regulars are due right now. Check back in a few days.')));
}

// ---------- BILLING ----------
async function billing(params = {}) {
  top('My plan', { back: S.me.access.usable ? 'more' : '', right: null });
  const b = await api('GET', '/api/billing');
  const a = b.access;
  const label = { active: ['Paid', 'good'], trial: ['Free trial', 'gold'], grace: ['Payment due', 'warn'], unpaid: ['Paused', 'bad'], off: ['Switched off', 'bad'] }[a.state] || [a.state, ''];
  const PAID_BY = { online: 'Paid online', card: 'Card', bank: 'Bank transfer', cash: 'Cash', free: 'Free month', lynk: 'Lynk' };
  const trialEnd = b.trial_ends ? fmtDate(b.trial_ends, { long: true, year: true }) : '';
  const pp = b.paypal;
  const PAID_BY_PROVIDER = { paypal: 'PayPal' };
  const payBtn = h('button.btn.block' + (b.provider === 'paypal' ? '.paypal' : '.primary'), {
    onclick: (e) => busy(e.currentTarget, async () => {
      try {
        const r = await api('POST', '/api/billing/checkout', { months: 1 });
        location.href = r.url;
      } catch (err) {
        if (err.code === 'billing_not_ready') toast('Paying online is coming soon. Message us on WhatsApp to pay for now.');
        else throw err;
      }
    }),
  }, b.provider === 'paypal' ? h('span', 'Pay with ', h('b', 'PayPal')) : (b.online_ready ? `Pay ${b.price_text}` : 'Pay now'));
  const stopBtn = h('button.btn.ghost.block', {
    onclick: (e) => busy(e.currentTarget, async () => {
      if (!(await confirmSheet('Stop PayPal monthly payments?', 'No more payments are taken. Your account stays on until your paid time ends, then it pauses until you pay again.', 'Stop payments', 'bad'))) return;
      await api('POST', '/api/billing/paypal/stop');
      toast('PayPal payments stopped');
      billing();
    }),
  }, 'Stop PayPal payments');
  const payText = pp
    ? (pp.on
      ? `PayPal pays your ${b.price_text} every month by itself.${pp.next_payment ? ` Next payment: ${fmtDate(pp.next_payment, { long: true, year: true })}.` : ''}`
      : pp.free_days > 0
        ? `Set it up once and you are done. Nothing is taken now: your first ${b.price_text.replace(' a month', '')} is taken after your ${pp.free_days} free day${pp.free_days === 1 ? '' : 's'}, then once a month. Stop any time.`
        : `Pay ${b.price_text} with PayPal or a card through PayPal. It renews by itself each month, so your booking link stays on. Stop any time.`)
    : (b.online_ready ? 'Pay securely online. Your account carries on as soon as the payment comes through.'
      : 'Paying online is coming soon. For now, message us on WhatsApp and we will mark you paid.');
  mount($view, h('div.stack',
    params.paid ? h('div.banner.good', '✓', h('div.grow', pp?.on ? 'PayPal is set up. Thank you!' : 'Thank you. Your payment is being confirmed and shows here in a minute.')) : null,
    h('div.card.gold.stack-sm',
      h('div.row.between', h('h2', b.plan?.name || 'FullChair'), h('span.chip.' + label[1], label[0])),
      h('div.bigmoney', b.price_text || ''),
      h('p.muted', a.state === 'active' ? `Paid until ${fmtDate(a.until, { long: true, year: true })}.`
        : a.state === 'trial' ? `Your free trial ends ${trialEnd}. After that it is ${b.price_text}.`
          : a.state === 'grace' ? `Your payment is due. Your account stays on until ${fmtDate(a.until, { long: true })}.`
            : 'Your account is paused until your payment comes in. Your bookings and clients are safe.')),
    h('div.card.stack',
      h('div.row.between', h('h3', pp?.on ? 'PayPal monthly payment' : 'Pay for your plan'), pp?.on ? h('span.chip.good', 'On') : null),
      h('p.small.muted', payText),
      b.online_ready && !pp?.on ? (b.provider === 'paypal' ? paypalButtonsArea(payBtn) : payBtn) : null,
      pp?.on ? stopBtn : null,
      b.contact_whatsapp ? h('a.btn.wa.block', { href: b.contact_whatsapp, target: '_blank', rel: 'noopener' }, b.online_ready ? 'Questions? Message us on WhatsApp' : 'Message us on WhatsApp') : null),
    b.history.length ? h('div.section-label', 'Payments') : null,
    b.history.length ? h('div.list', b.history.map((p) => h('div.item', { style: { cursor: 'default' } },
      h('div.grow', h('div', `${fmtDate(p.period_from)} to ${fmtDate(p.period_to)}`), h('div.small.muted', `${PAID_BY_PROVIDER[p.provider] || PAID_BY[p.method] || p.method} · ${p.months} month${p.months === 1 ? '' : 's'}`)),
      h('div.num', money(p.amount_cents, p.currency))))) : null,
    S.me.access.usable ? null : h('button.btn.ghost.block', { onclick: logout }, 'Log out')));
}

/**
 * PayPal's own buttons on My plan: a PayPal button and a "Debit or Credit Card" button (no PayPal account needed),
 * each shown when PayPal offers it. If PayPal's script cannot load, the old "Pay with PayPal" button is shown instead.
 */
function paypalButtonsArea(fallbackBtn) {
  const paypalBox = h('div.pp-btn');
  const cardBox = h('div.pp-btn');
  const note = h('p.small.muted.center', 'Loading PayPal…');
  const fallback = h('div.hidden', fallbackBtn);
  const wrap = h('div.pp-buttons.stack-sm', paypalBox, cardBox, note, fallback);
  const useFallback = (why) => {
    paypalBox.replaceChildren(); cardBox.replaceChildren();
    note.textContent = why;
    fallback.classList.remove('hidden');
  };
  (async () => {
    let setup;
    try {
      setup = await api('GET', '/api/billing/paypal/buttons');
    } catch (err) {
      if (err.code === 'paypal_already_on') { billing(); return; }
      useFallback('PayPal is not ready right now. You can still pay below.');
      return;
    }
    try {
      const shown = await renderSubscriptionButtons(setup, {
        paypalBox, cardBox,
        onApproved: async (subId) => {
          note.textContent = 'Checking your payment with PayPal…';
          try {
            await api('POST', '/api/billing/paypal/approved', { subscription_id: subId });
            toast('PayPal is set up. Thank you!');
            billing({ paid: 1 });
          } catch (e) {
            note.textContent = 'PayPal has your payment, and it shows here in a minute.';
            setTimeout(() => billing({ paid: 1 }), 15000);
          }
        },
        onCancel: () => { note.textContent = 'Nothing was taken. You can try again any time.'; },
        onError: () => { toast('PayPal had a problem. Please try again.'); },
      });
      if (!shown.paypal && !shown.card) { useFallback('PayPal is not offering its buttons here right now. You can still pay below.'); return; }
      note.textContent = shown.card
        ? 'Pay with PayPal, or tap Debit or Credit Card to pay by card. No PayPal account needed for a card.'
        : 'Pay with your PayPal account. PayPal is not offering card payment here right now.';
    } catch {
      useFallback('PayPal did not load. You can still pay below.');
    }
  })();
  return wrap;
}

// ---------- SETTINGS ----------
function withValue(options, value, label) {
  return options.some(([v]) => Number(v) === Number(value)) ? options : [...options, [value, label(value)]].sort((x, y) => Number(x[0]) - Number(y[0]));
}

/** Shrink a picture on the phone to a small square JPEG, so it uploads fast and fits the 300 KB limit. */
function shrinkPhoto(file, size = 320) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = size; c.height = size;
      const s = Math.min(img.width, img.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That picture could not be opened. Try a JPG or PNG.')); };
    img.src = url;
  });
}

async function settings() {
  top('Settings', { back: S.me.access.usable ? 'more' : 'billing', right: null });
  const w = S.me;
  const zones = allZones();
  const zoneOptions = (code) => {
    const list = zones.filter((z) => z.country === code).map((z) => [z.zone, z.zone.replace(/^[^/]+\//, '').replace(/_/g, ' ')]);
    return list.some(([z]) => z === w.timezone) || !w.timezone ? list : [[w.timezone, w.timezone.replace(/_/g, ' ')], ...list];
  };
  const hoursLabel = (n) => (n === 0 ? 'Any time before' : `${n} hour${n === 1 ? '' : 's'} before`);
  const f = {
    business_name: input({ value: w.business_name, maxlength: 60 }),
    country: select(COUNTRIES.map((c) => [c.code, `${c.name} (+${c.dial})`]), w.country || 'US'),
    phone: input({ type: 'tel', value: w.phone ? '+' + w.phone : '', placeholder: phoneExample(w.country) }),
    location: input({ value: w.location || '', placeholder: 'e.g. 120 Main Street, Brooklyn, NY', maxlength: 120, required: true }),
    email: input({ type: 'email', value: w.email || '', placeholder: 'Optional', autocomplete: 'email' }),
    instagram: input({ value: w.instagram ? '@' + w.instagram : '', placeholder: '@yourname' }),
    bio: h('textarea.input', { maxlength: 400, placeholder: 'A line about you for your booking page' }, w.bio || ''),
    timezone: select(zoneOptions(w.country || 'US'), w.timezone),
    buffer_min: select(withValue([0, 5, 10, 15, 20, 30, 45, 60].map((n) => [n, n ? `${n} minutes` : 'None']), w.buffer_min, (n) => `${n} minutes`), w.buffer_min),
    min_notice_min: select(withValue([[0, 'Any time'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [720, '12 hours'], [1440, '1 day']], w.min_notice_min, (n) => `${n} minutes`), w.min_notice_min),
    booking_window_days: select(withValue([[7, '1 week'], [14, '2 weeks'], [30, '1 month'], [60, '2 months'], [90, '3 months']], w.booking_window_days, (n) => `${n} days`), w.booking_window_days),
    slot_step_min: select(withValue([[10, 'Every 10 min'], [15, 'Every 15 min'], [20, 'Every 20 min'], [30, 'Every 30 min'], [60, 'Every hour']], w.slot_step_min, (n) => `Every ${n} min`), w.slot_step_min),
    cancel_notice_hours: select(withValue([0, 1, 2, 3, 6, 12, 24, 48].map((n) => [n, hoursLabel(n)]), w.cancel_notice_hours, hoursLabel), w.cancel_notice_hours),
    reminder_hours: select(withValue([[2, '2 hours before'], [4, '4 hours before'], [12, '12 hours before'], [24, '1 day before'], [48, '2 days before']], w.reminder_hours, (n) => `${n} hours before`), w.reminder_hours),
    rebook_min_visits: select([[1, 'After 1 visit'], [2, 'After 2 visits'], [3, 'After 3 visits']], w.rebook_min_visits),
  };
  f.country.addEventListener('change', () => {
    f.phone.placeholder = phoneExample(f.country.value);
    const opts = zoneOptions(f.country.value).filter(([z]) => zones.some((x) => x.zone === z && x.country === f.country.value));
    mount(f.timezone, ...opts.map(([v, l]) => h('option', { value: v }, l)));
  });
  let auto = !!w.auto_reminders;
  let autoReceipts = !!w.auto_receipts;

  // 5. Photo or logo, initials until there is one
  const preview = h('div.me-avatar.big');
  const showPreview = () => mount(preview, S.me.photo_url ? h('img', { src: S.me.photo_url, alt: '' }) : initials(S.me.business_name || 'FC'));
  showPreview();
  const fileIn = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', class: 'hidden' });
  fileIn.addEventListener('change', () => busy(photoBtn, async () => {
    const file = fileIn.files[0];
    if (!file) return;
    const data = await shrinkPhoto(file);
    await api('PUT', '/api/me/photo', { data });
    await loadMe();
    showPreview();
    top('Settings', { back: S.me.access.usable ? 'more' : 'billing', right: null });
    toast('Photo saved');
    fileIn.value = '';
  }));
  const photoBtn = h('button.btn.sm', { type: 'button', onclick: () => fileIn.click() }, w.photo_url ? 'Change photo or logo' : 'Add photo or logo');
  const removeBtn = w.photo_url ? h('button.btn.sm.ghost', { type: 'button', onclick: (e) => busy(e.currentTarget, async () => { await api('DELETE', '/api/me/photo'); await loadMe(); route(); }) }, 'Remove') : null;

  const saveBtn = h('button.btn.primary.block', {
    onclick: (e) => busy(e.currentTarget, async () => {
      if (!f.location.value.trim()) throw new Error('Enter your business address');
      const body = {
        business_name: f.business_name.value, country: f.country.value, phone: f.phone.value, location: f.location.value, email: f.email.value,
        instagram: f.instagram.value, bio: f.bio.value, timezone: f.timezone.value, auto_reminders: auto, auto_receipts: autoReceipts,
      };
      for (const k of ['buffer_min', 'min_notice_min', 'booking_window_days', 'slot_step_min', 'cancel_notice_hours', 'reminder_hours', 'rebook_min_visits']) body[k] = Number(f[k].value);
      await saveMe(body);
      top('Settings', { back: S.me.access.usable ? 'more' : 'billing', right: null });
      toast('Settings saved');
    }),
  }, 'Save settings');
  const pw1 = input({ type: 'password', autocomplete: 'current-password', placeholder: 'Current password' });
  const pw2 = input({ type: 'password', autocomplete: 'new-password', placeholder: 'New password (8+ characters)' });
  mount($view, h('div.stack',
    h('div.card.row', preview, h('div.grow.stack-sm', h('h3', 'Photo or logo'), h('p.small.muted', 'Shown at the top of your app and on your booking page.'), h('div.btns', photoBtn, removeBtn)), fileIn),
    h('div.section-label', 'Your business'),
    field('Business name', f.business_name),
    field('Country', f.country, 'Sets your phone code and time zone. Prices are always in US dollars.'),
    field('WhatsApp number', f.phone, 'You log in with this number.'),
    field('Business address', f.location, 'Shown on your booking page, booking confirmations and receipts.'),
    field('Email', f.email, 'Optional. You can also log in with it.'),
    field('Instagram', f.instagram), field('About you', f.bio),
    field('Clients can cancel online', f.cancel_notice_hours, 'Clients see this rule before they book.'),
    h('div.section-label', 'Reminders and rebooking'),
    field('Send reminders', f.reminder_hours),
    h('div.card.row.between', h('div.grow', h('h3', 'Send reminders for me'), h('p.small.muted', 'Once WhatsApp Business is connected, reminders go out by themselves. Until then you send them in one tap from Today, by WhatsApp or text.')), toggle(auto, (v) => { auto = v; })),
    h('div.card.row.between', h('div.grow', h('h3', 'Send receipts for me'), h('p.small.muted', 'Once WhatsApp Business is connected, each client gets a receipt by themselves when you mark the visit Done and Paid. Never to partner, friends or family. Until then you send it in one tap.')), toggle(autoReceipts, (v) => { autoReceipts = v; })),
    field('Rebook nudge for regulars', f.rebook_min_visits),
    h('details.card.advanced', h('summary', 'Advanced'),
      h('div.stack', { style: { marginTop: '12px' } },
        h('p.small.muted', 'These are set for you already. Change them only if you need to.'),
        field('Breathing space between clients', f.buffer_min, 'Added after every booking so you have time to reset. Clients never see it.'),
        field('Start times offered', f.slot_step_min),
        field('Shortest notice for a booking', f.min_notice_min),
        field('How far ahead clients can book', f.booking_window_days),
        field('Time zone', f.timezone, 'Found from your phone. Change it only if it is wrong.'))),
    h('div.sticky-cta.over-tabs', saveBtn),
    h('div.section-label', 'Password'),
    h('div.card.stack', pw1, pw2, h('button.btn.sm', {
      onclick: (e) => busy(e.currentTarget, async () => { await api('POST', '/api/me/password', { current: pw1.value, password: pw2.value }); pw1.value = ''; pw2.value = ''; toast('Password changed'); }),
    }, 'Change password')),
    h('p.tiny.faint.center', `Signed in as ${w.phone ? phonePretty(w.phone) : w.email}`)));
}

// ---------- NOTICES ----------
async function notices() {
  top('Notices', { back: S.me.access.usable ? 'more' : 'billing', right: null });
  const { notices: list } = await api('GET', '/api/notices');
  mount($view, list.length ? h('div.stack', list.map((n) => h('div.card.stack-sm', { style: { borderColor: n.read_at ? 'var(--line)' : 'rgba(231,192,122,0.5)' } },
    h('div.row.between', h('span.chip.' + (n.read_at ? '' : 'gold'), n.read_at ? 'Read' : 'New'), h('span.tiny.faint', ago(n.created_at))),
    h('p', n.message)))) : emptyState('🔔', 'No notices.'));
  const unread = list.filter((n) => !n.read_at);
  await Promise.all(unread.map((n) => api('POST', `/api/notices/${n.id}/read`).catch(() => {})));
  if (unread.length) { S.notices = []; renderTabs('more'); }
}

// ---------- INSTALL ----------
async function install() {
  top('Add to home screen', { back: 'more', right: null });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  mount($view, h('div.stack',
    standalone ? h('div.ok', 'You are using FullChair from your home screen. Nice.') : null,
    h('div.card.stack-sm', h('h3', ios ? 'iPhone' : 'Android'),
      ...(ios
        ? ['1. Open this page in Safari.', '2. Tap the Share button (the square with an arrow).', '3. Tap "Add to Home Screen", then "Add".']
        : ['1. Open this page in Chrome.', '2. Tap the ⋮ menu at the top right.', '3. Tap "Install app" or "Add to Home screen".']).map((t) => h('p.small.muted', t))),
    S.installPrompt ? h('button.btn.primary.block', { onclick: async () => { S.installPrompt.prompt(); S.installPrompt = null; } }, 'Install FullChair') : null,
    h('p.small.muted', 'FullChair then opens full screen in one tap, like WhatsApp.')));
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installPrompt = e; });

boot();

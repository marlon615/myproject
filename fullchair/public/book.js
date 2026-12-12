// FullChair client booking page: /b/:slug to book, /c/:token to see or cancel a booking.
import {
  h, mount, api, money, fmtDate, fmtTime, fmtLen, addDays, parseDate, DAYS_SHORT, MONTHS_SHORT, initials, toast, busy, field, input, confirmSheet,
} from '/common.js';

const $view = document.getElementById('view');
const path = location.pathname.replace(/\/+$/, '');
const slugMatch = /^\/b\/([a-z0-9-]+)$/.exec(path);
const tokenMatch = /^\/c\/([a-f0-9]{32})$/.exec(path);

/** The date and minute of the day right now in the shop's time zone. */
function shopNow(tz) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, min: Number(parts.hour) * 60 + Number(parts.minute) };
  } catch { return null; }
}

/** Minutes from now until a time on a date, both in the shop's time zone. */
function minutesUntil(tz, date, startMin) {
  const n = shopNow(tz);
  if (!n) return Infinity;
  const days = Math.round((parseDate(date) - parseDate(n.date)) / 86400000);
  return days * 1440 + startMin - n.min;
}

function addressLine(location, mapUrl) {
  if (!location) return null;
  return mapUrl ? h('a', { href: mapUrl, target: '_blank', rel: 'noopener' }, location) : location;
}

function fail(msg) {
  mount($view, h('div.empty', h('div.big', '✂️'), h('p', msg)));
}

// ---------- booking flow ----------
async function bookFlow(slug) {
  let prof;
  try {
    prof = await api('GET', `/api/public/${slug}`);
  } catch (e) {
    return fail(e.status === 404 ? 'This booking link does not exist. Please check the link and try again.' : e.message);
  }
  const w = prof.worker;
  const cur = w.currency;
  const st = { step: 1, ids: [], date: null, start: null, days: [], slots: [] };

  const head = () => h('div.biz-head',
    w.photo_url ? h('div.mark.photo', h('img', { src: w.photo_url, alt: '' })) : h('div.mark', initials(w.business_name)),
    h('h1', w.business_name),
    w.location ? h('p.muted.small', '📍 ', addressLine(w.location, w.map_url)) : null,
    w.bio ? h('p.muted', { style: { marginTop: '6px' } }, w.bio) : null,
    w.instagram ? h('p.small', { style: { marginTop: '6px' } }, h('a', { href: `https://instagram.com/${w.instagram}`, target: '_blank', rel: 'noopener' }, '@' + w.instagram)) : null);

  if (!w.open || !prof.services.length) {
    mount($view, head(), h('div.card.center.stack-sm',
      h('h3', w.not_ready ? 'Online booking opens soon' : 'Online booking is closed right now'),
      h('p.muted.small', w.not_ready ? 'Prices are being set up. Please message to book for now.' : 'Please message to book.'),
      w.contact_whatsapp ? h('a.btn.wa.block', { href: w.contact_whatsapp, target: '_blank', rel: 'noopener' }, 'Message on WhatsApp') : null));
    return;
  }

  const chosen = () => prof.services.filter((s) => st.ids.includes(s.id));
  const totals = () => {
    const c = chosen();
    return { len: c.reduce((a, s) => a + s.duration_min, 0), price: c.reduce((a, s) => a + s.price_cents, 0) };
  };
  const stepper = () => h('div.stepper', [1, 2, 3].map((n) => h('i', { class: n <= st.step ? 'on' : '' })));
  const summary = () => {
    const t = totals();
    const bits = [chosen().map((s) => s.name).join(' + '), fmtLen(t.len), money(t.price, cur)];
    if (st.date) bits.push(fmtDate(st.date, { long: true }));
    if (st.start != null) bits.push(fmtTime(st.start));
    return h('div.card.tight.small', { style: { marginBottom: '12px' } }, h('div.row.between',
      h('div.grow', bits.filter(Boolean).join(' · ')),
      h('button.btn.xs.ghost', { onclick: () => { st.step = 1; draw(); } }, 'Change')));
  };

  function draw() {
    window.scrollTo(0, 0);
    if (st.step === 1) return drawServices();
    if (st.step === 2) return drawTime();
    return drawDetails();
  }

  function drawServices() {
    const t = totals();
    const cta = h('button.btn.primary.block', { disabled: !st.ids.length, onclick: async () => { st.step = 2; st.date = null; st.start = null; await loadDays(); draw(); } },
      st.ids.length ? `Pick a time · ${fmtLen(t.len)} · ${money(t.price, cur)}` : 'Pick a service');
    mount($view, head(), stepper(),
      h('h2', 'What are you booking?'),
      h('p.muted.small', { style: { marginBottom: '12px' } }, 'You can pick more than one. They are booked together as one appointment.'),
      h('div.stack-sm', prof.services.map((s) => h('div.check', {
        class: st.ids.includes(s.id) ? 'on' : '', role: 'checkbox', tabindex: 0, 'aria-checked': String(st.ids.includes(s.id)),
        onclick: () => { st.ids = st.ids.includes(s.id) ? st.ids.filter((x) => x !== s.id) : [...st.ids, s.id]; drawServices(); },
      }, h('div.box', st.ids.includes(s.id) ? '✓' : ''),
      h('div.grow', h('div', s.name), h('div.small.muted', [fmtLen(s.duration_min), s.description].filter(Boolean).join(' · '))),
      h('div.num', money(s.price_cents, cur))))),
      h('div.sticky-cta', cta));
  }

  async function loadDays() {
    mount($view, head(), h('div.spinner'));
    const r = await api('GET', `/api/public/${slug}/days?services=${st.ids.join(',')}`);
    st.days = r.days;
    const first = r.days.find((d) => d.open && d.count > 0);
    st.date = first ? first.date : null;
    if (st.date) await loadSlots();
  }

  async function loadSlots() {
    const r = await api('GET', `/api/public/${slug}/slots?date=${st.date}&services=${st.ids.join(',')}`);
    st.slots = r.slots;
  }

  function drawTime() {
    const anyDay = st.days.some((d) => d.open && d.count > 0);
    const dayStrip = h('div.pick', st.days.map((d) => {
      const x = parseDate(d.date);
      const usable = d.open && d.count > 0;
      return h('button.day', {
        class: `${d.date === st.date ? 'on' : ''}${usable ? '' : ' off'}`, disabled: !usable, 'aria-label': fmtDate(d.date, { long: true }),
        onclick: async () => { st.date = d.date; st.start = null; await loadSlots(); drawTime(); },
      }, h('div.w', DAYS_SHORT[x.getUTCDay()]), h('div.d', x.getUTCDate()), h('div.m', MONTHS_SHORT[x.getUTCMonth()]),
      h('div.n', usable ? `${d.count} free` : ' '));
    }));
    const groups = [['Morning', (t) => t < 720], ['Afternoon', (t) => t >= 720 && t < 1020], ['Evening', (t) => t >= 1020]];
    const times = st.slots.length
      ? groups.map(([label, test]) => {
        const list = st.slots.filter(test);
        return list.length ? h('div', h('div.section-label', label), h('div.times', list.map((t) => h('button', {
          class: st.start === t ? 'on' : '',
          onclick: () => { st.start = t; st.step = 3; draw(); },
        }, fmtTime(t))))) : null;
      })
      : h('p.muted', 'No free times on this day.');
    mount($view, head(), stepper(), summary(),
      h('h2', 'Pick a day and time'),
      h('p.muted.small', { style: { marginBottom: '12px' } }, 'Only free times are shown.'),
      anyDay ? [dayStrip, times] : h('div.card.center.stack-sm',
        h('p', `No free times in the next ${w.booking_window_days} days for that.`),
        w.contact_whatsapp ? h('a.btn.wa.block', { href: w.contact_whatsapp, target: '_blank', rel: 'noopener' }, 'Message on WhatsApp') : null));
  }

  function drawDetails() {
    const saved = JSON.parse(localStorage.getItem('fc_client') || '{}');
    const name = input({ autocomplete: 'name', placeholder: 'Your name', value: saved.name || '', maxlength: 60 });
    const phone = input({ type: 'tel', autocomplete: 'tel', placeholder: w.phone_example || 'Mobile number', value: saved.phone || '', inputmode: 'tel' });
    const note = h('textarea.input', { placeholder: 'Anything to know? (optional)', maxlength: 300, style: { minHeight: '64px' } });
    const hp = h('input', { name: 'website', tabindex: -1, autocomplete: 'off' });
    const err = h('div.err.hidden');
    const btn = h('button.btn.primary.block', {
      onclick: (e) => busy(e.currentTarget, async () => {
        err.classList.add('hidden');
        if (name.value.trim().length < 2) { err.textContent = 'Please enter your name.'; err.classList.remove('hidden'); return; }
        if (phone.value.replace(/\D/g, '').length < 7) { err.textContent = 'Please enter your mobile number.'; err.classList.remove('hidden'); return; }
        try {
          const r = await api('POST', `/api/public/${slug}/book`, {
            name: name.value, phone: phone.value, note: note.value, date: st.date, start_min: st.start, service_ids: st.ids, website: hp.value,
          });
          localStorage.setItem('fc_client', JSON.stringify({ name: name.value, phone: phone.value }));
          history.replaceState(null, '', `/c/${r.booking.token}`);
          showBooking(r.booking, true);
        } catch (e2) {
          if (e2.code === 'slot_taken') {
            toast('Someone just took that time. Please pick another.', 'bad');
            st.step = 2; st.start = null; await loadSlots(); draw();
            return;
          }
          err.textContent = e2.message; err.classList.remove('hidden');
        }
      }),
    }, 'Confirm booking');
    const hrs = w.cancel_notice_hours;
    const tooClose = hrs > 0 && minutesUntil(w.timezone, st.date, st.start) < hrs * 60;
    const rule = h('div.card.tight.cancel-rule' + (tooClose ? '.warn' : ''),
      h('div.small', h('b', 'Cancelling: '), w.cancel_rule || ''),
      tooClose ? h('div.small', { style: { marginTop: '4px' } }, `This time is less than ${hrs} hour${hrs === 1 ? '' : 's'} away, so you will not be able to cancel it online. To change it, message ${w.business_name}.`) : null);
    mount($view, head(), stepper(), summary(),
      h('h2', 'Your details'),
      h('div.stack', { style: { marginTop: '12px' } },
        field('Name', name),
        field('Mobile number', phone, `${w.business_name} uses this to confirm and remind you by WhatsApp or text.`),
        field('Note', note),
        h('div.hp', { 'aria-hidden': 'true' }, h('label', 'Website', hp)),
        err,
        w.location ? h('p.small.muted', '📍 ', addressLine(w.location, w.map_url)) : null,
        rule,
        h('div.sticky-cta', btn)));
  }

  draw();
}

// ---------- booking confirmation / manage ----------
function showBooking(b, fresh = false) {
  const cancelled = b.status === 'cancelled';
  const done = ['done', 'arrived'].includes(b.status);
  const mark = cancelled ? h('div.success-mark', { style: { background: 'rgba(240,106,106,0.15)', color: 'var(--bad)' } }, '✕') : h('div.success-mark', '✓');
  const title = cancelled ? 'Booking cancelled' : fresh ? "You're booked!" : done ? 'Thanks for visiting' : b.status === 'no_show' ? 'Missed appointment' : 'Your booking';
  mount($view,
    mark,
    h('h1.center', title),
    h('p.muted.center', b.business_name),
    h('div.card.stack-sm', { style: { marginTop: '18px' } },
      h('div.row.between', h('span.muted', 'When'), h('b', `${b.date_text}, ${b.time_text}`)),
      h('div.row.between', h('span.muted', 'For'), h('span.right', b.service_text)),
      h('div.row.between', h('span.muted', 'Price'), h('span', money(b.total_cents, b.currency))),
      b.location ? h('div.row.between', h('span.muted', 'Where'), h('span.right', addressLine(b.location, b.map_url))) : null,
      h('div.row.between', h('span.muted', 'Name'), h('span', b.client_name))),
    h('p.small.muted.center', { style: { margin: '12px 0' } }, cancelled ? '' : 'You pay at your appointment.'),
    !cancelled && b.status === 'booked' ? h('p.small.muted.center', { style: { marginBottom: '12px' } },
      b.cancel_rule || '', b.cancel_by_text && b.can_cancel ? ` Cancel by ${b.cancel_by_text}.` : '') : null,
    h('div.stack-sm',
      !cancelled && b.status === 'booked' ? h('a.btn.block', { href: b.ics_url }, 'Add to my calendar') : null,
      fresh ? h('button.btn.block', { onclick: () => { navigator.clipboard?.writeText(b.manage_url).then(() => toast('Link copied')).catch(() => {}); } }, 'Copy link to this booking') : null,
      b.contact_whatsapp ? h('a.btn.wa.block', { href: b.contact_whatsapp, target: '_blank', rel: 'noopener' }, `Message ${b.business_name}`) : null,
      b.can_cancel ? h('button.btn.ghost.bad.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          if (!(await confirmSheet('Cancel this booking?', 'The time will be given to someone else.', 'Cancel booking', 'bad'))) return;
          const r = await api('POST', `/api/manage/${b.token}/cancel`);
          toast('Booking cancelled');
          showBooking(r.booking);
        }),
      }, 'Cancel booking') : null,
      !b.can_cancel && b.status === 'booked' ? h('p.small.muted.center', `Online cancelling for this booking has closed. Please message ${b.business_name} to change it.`) : null,
      h('a.btn.ghost.block', { href: `/b/${b.slug}` }, cancelled || done ? 'Book again' : 'Book another appointment')));
}

async function manage(token) {
  try {
    const r = await api('GET', `/api/manage/${token}`);
    showBooking(r.booking);
  } catch (e) {
    fail(e.status === 404 ? 'We could not find that booking.' : e.message);
  }
}

if (slugMatch) bookFlow(slugMatch[1]);
else if (tokenMatch) manage(tokenMatch[1]);
else fail('This booking link does not exist.');

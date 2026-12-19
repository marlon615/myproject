// The station manager's app: today's tanks and warnings, morning readings, ordering, deliveries, and settings.
import { h, $, api, toast, store, ask, sheet, copyText, openLink, photoButton, isLocal, timeAgo, chime } from './common.js';
import { StationData } from './sync.js';
import { frame, screen, back } from './shell.js';
import { tankCard, deliveryRow, deliveryRecord, fuelChip, pill, stickerSheet, faqView, emptyState, copyBox, resultBanner } from './views.js';
import { forecastTank, suggestOrder, fmtVol, fmtNum, fuelName, toUnit, fromUnit, unitWord, orderMessage, whatsappLink, emailLink, dipToLitres, canDip, parseChart, CM_PER_IN, localISO, fmtDateTime, fmtTime, shortageMessage, fmtMoney } from './shared/core.js';
import { openGuide, STATION_STEPS, STATION_DONE } from './guide.js';
import { startDelivery } from './delivery.js';
import { APP_NAME } from './shared/brand.js';
import { trackView } from './track.js';

const TABS = [
  { key: 'home', label: 'Today', icon: 'home' },
  { key: 'order', label: 'Order', icon: 'order' },
  { key: 'deliveries', label: 'Deliveries', icon: 'truck' },
  { key: 'more', label: 'More', icon: 'more' },
];

export async function startStation(key) {
  const D = new StationData(key);
  const ctx = { D, key, tab: 'home', view: null };
  const app = $('#app');
  if (!D.station) {
    app.replaceChildren(h('div', { class: 'wrap center loading' }, h('div', { class: 'spinner' }), h('p', {}, 'Opening your station…')));
    await D.sync().catch(() => {});
    if (!D.station) {
      const err = D.lastError;
      app.replaceChildren(h('div', { class: 'wrap' }, emptyState('🔑', err?.status === 401 || err?.status === 403 ? 'This link does not work' : 'No signal', err?.message || 'Please check your signal and try again.', h('button', { onclick: () => location.reload() }, 'Try again'))));
      return;
    }
  }
  D.start();
  ctx.go = (tab, view) => { ctx.tab = tab; ctx.view = view || null; draw(ctx); };
  let seenTrips = new Set(store.get(D.ck + ':trips', []));
  D.onChange(() => {
    const onWay = (D.s.trips || []).filter((t) => t.status === 'on_way').map((t) => t.id);
    if (onWay.some((id) => !seenTrips.has(id))) { chime(); toast('A truck has loaded and is on its way to you.', 'ok'); seenTrips = new Set([...seenTrips, ...onWay]); store.set(D.ck + ':trips', [...seenTrips]); }
    if (['home', 'deliveries'].includes(ctx.tab) && !ctx.view && !document.querySelector('.modal-bg')) draw(ctx);
  });
  draw(ctx);
  if (!D.station.setup_done && !store.get(D.ck + ':guide-seen')) { store.set(D.ck + ':guide-seen', true); guide(ctx); }
}

function guide(ctx) {
  openGuide({
    steps: STATION_STEPS, done: STATION_DONE, storeKey: ctx.D.ck + ':guide',
    onGo: (step) => ({ tanks: () => ctx.go('more', 'tanks'), supplier: () => ctx.go('more', 'supplier'), stickers: () => { ctx.go('more'); stickers(ctx); }, readings: () => ctx.go('home', 'readings') }[step]?.()),
    onFinish: async () => { try { await api('PATCH', '/api/station/profile', { setup_done: true }, ctx.key); ctx.D.sync(); } catch { /* next time */ } ctx.go('home'); },
  });
}

function draw(ctx) {
  const { D } = ctx;
  const main = frame({ title: D.station.name, sub: syncLine(D), tabs: TABS, tab: ctx.tab, onNav: (t) => ctx.go(t) });
  const v = ctx.view;
  if (ctx.tab === 'home') return v === 'readings' ? readings(ctx, main) : home(ctx, main);
  if (ctx.tab === 'order') return order(ctx, main);
  if (ctx.tab === 'deliveries') return v ? deliveryDetail(ctx, main, v) : deliveries(ctx, main);
  if (ctx.tab === 'more') return more(ctx, main, v);
}

function syncLine(D) {
  if (isLocal()) return 'Demo with sample data';
  if (D.pending) return navigator.onLine === false ? `Offline · ${D.pending} waiting to send` : `Sending ${D.pending}…`;
  return D.s.synced_at ? `All saved · ${timeAgo(D.s.synced_at)}` : 'Saved on this phone';
}

export function forecasts(D, now = Date.now()) {
  const s = D.settings, readingsList = D.readings(), dels = D.deliveries();
  return D.tanks().map((t) => ({ tank: t, fc: forecastTank(t, readingsList, dels, now, s) }));
}

// ---------- Today ----------
function home(ctx, main) {
  const { D } = ctx;
  const s = D.settings;
  const fcs = forecasts(D);
  const today = localISO(Date.now(), s.timezone);
  const readToday = D.readings().filter((r) => localISO(r.at, s.timezone) === today);
  const missing = fcs.filter(({ tank }) => !readToday.some((r) => r.tank_id === tank.id));
  const open = D.deliveries().find((d) => d.status === 'in_progress');
  const urgent = fcs.filter(({ fc }) => fc.status === 'out_soon' || fc.status === 'low');
  const trips = (D.s.trips || []).filter((t) => ['loading', 'on_way', 'arrived'].includes(t.status));
  screen(main, null,
    trips.map((t) => tripBanner(ctx, t)),
    open ? h('button', { class: 'resume', onclick: () => startDelivery(ctx, open.id) }, h('b', {}, 'A delivery is in progress'), h('span', {}, 'Tap to carry on where you stopped')) : null,
    h('button', { class: 'big-action', onclick: () => startDelivery(ctx) }, h('span', { class: 'ti', html: '<svg viewBox="0 0 24 24" width="34" height="34"><path fill="currentColor" d="M2 6h11v8h1V9h4l4 4v4h-2a2.5 2.5 0 0 1-5 0H9a2.5 2.5 0 0 1-5 0H2V6Zm16 5v2h3l-2-2h-1Z"/></svg>' }), h('span', {}, h('b', {}, "Truck's here"), h('small', {}, 'Start a delivery, step by step'))),
    urgent.map(({ tank, fc }) => h('div', { class: `alert ${fc.status}` }, h('div', { class: 'grow' }, h('b', {}, fc.message), h('div', { class: 'small' }, `${tank.name}: about ${fmtVol(fc.litres_now, s.unit)} left${fc.per_day ? `, sells ${fmtVol(fc.per_day, s.unit)} a day` : ''}.`)), h('button', { class: 'btn-small', onclick: () => ctx.go('order') }, 'Order'))),
    D.tanks().length ? (missing.length
      ? h('button', { class: 'card task', onclick: () => ctx.go('home', 'readings') }, h('b', {}, "Add this morning's readings"), h('span', { class: 'muted small' }, `${missing.length} of ${fcs.length} tanks still to dip today`))
      : h('div', { class: 'card task done' }, h('b', {}, "This morning's readings are in"), h('span', { class: 'muted small' }, `Last one at ${fmtTime(Math.max(...readToday.map((r) => r.at)), s.timezone)}. `), h('button', { class: 'btn-plain btn-small', onclick: () => ctx.go('home', 'readings') }, 'Add another')))
      : emptyState('🛢️', 'Add your tanks first', 'Tell the app about each tank, and it will start looking after them.', h('button', { onclick: () => ctx.go('more', 'tanks') }, 'Add tanks'), h('button', { class: 'btn-plain', onclick: () => guide(ctx) }, 'Start the setup guide')),
    fcs.length ? h('h2', { class: 'sec' }, 'Your tanks') : null,
    h('div', { class: 'tanks' }, fcs.map(({ tank, fc }) => tankCard(s, tank, fc))),
    D.deliveries().length ? h('div', { class: 'row between sec' }, h('h2', {}, 'Recent deliveries'), h('button', { class: 'btn-plain btn-small', onclick: () => ctx.go('deliveries') }, 'See all')) : null,
    D.deliveries().slice(0, 3).map((d) => deliveryRow(s, d, () => d.status === 'done' ? ctx.go('deliveries', d.id) : startDelivery(ctx, d.id))),
  );
}

function tripBanner(ctx, t) {
  const s = ctx.D.settings;
  const comps = t.ticket?.compartments || [];
  const what = comps.length ? Object.entries(comps.reduce((m, c) => ((m[c.fuel] = (m[c.fuel] || 0) + Number(c.litres)), m), {})).map(([f, l]) => `${fmtVol(l, s.unit)} ${fuelName(s, f)}`).join(' and ') : 'your fuel';
  const text = t.status === 'loading' ? `${t.company} is loading your order.` : t.status === 'arrived' ? `${t.company}'s truck has arrived.` : `${t.company} loaded ${what} and is on the way.`;
  return h('div', { class: 'trip' }, h('div', { class: 'grow' }, h('b', {}, text),
    h('div', { class: 'small' }, [t.driver ? `Driver ${t.driver}` : null, t.truck ? `truck ${t.truck}` : null, t.left_at ? `left ${timeAgo(t.left_at)}` : null].filter(Boolean).join(', '))),
  t.lat ? h('button', { class: 'btn-small btn-soft', onclick: () => trackView(t, ctx.D.station, s) }, 'Where is it?') : null);
}

// ---------- Morning readings ----------
export function readingInput(s, tank, { onPhoto } = {}) {
  const dip = tank.read_by !== 'litres' && canDip(tank);
  const inUnit = s.dip_unit === 'in';
  const inp = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0', placeholder: dip ? `Stick reading (${inUnit ? 'inches' : 'cm'})` : `Litres in the tank (${unitWord(s.unit)})`, 'aria-label': `${tank.name} reading` });
  const out = h('div', { class: 'small muted conv' });
  const value = () => {
    const n = Number(inp.value);
    if (inp.value === '' || !Number.isFinite(n) || n < 0) return null;
    if (dip) { const cm = inUnit ? n * CM_PER_IN : n; return { litres: dipToLitres(tank, cm), depth_cm: Math.round(cm * 10) / 10 }; }
    return { litres: Math.round(fromUnit(n, s.unit) * 10) / 10 };
  };
  const upd = () => { const v = value(); out.textContent = v && dip ? `= ${fmtVol(v.litres, s.unit)}` : ''; };
  inp.addEventListener('input', upd);
  let photoId = null;
  const ph = onPhoto ? photoButton('Photo of the stick', async (data) => { photoId = await onPhoto(data, (depthCm) => { inp.value = inUnit ? Math.round((depthCm / CM_PER_IN) * 10) / 10 : depthCm; upd(); }); }, { cls: 'btn-plain btn-small' }) : null;
  return { el: h('div', { class: 'reading' }, h('div', { class: 'row nowrap' }, inp, ph), out), value, set: (litres) => { inp.value = dip ? '' : Math.round(toUnit(litres, s.unit)); upd(); }, photoId: () => photoId, input: inp, dip };
}

/** Take a photo of the stick, save it, and (when photo reading is on) read the depth for the manager to check. */
export function stickPhotoReader(D, key) {
  return async (data, fill) => {
    const id = await D.addPhoto(data);
    if (!isLocal() && navigator.onLine !== false) {
      toast('Reading the stick…');
      try {
        const r = await api('POST', '/api/station/read', { kind: 'dip', image: data }, key);
        if (r.reader && r.read?.depth_cm) { fill(r.read.depth_cm); toast('Check the number before saving.', 'ok'); } else toast(r.reader ? "I couldn't read that clearly. Please type the reading." : 'Photo saved. Please type the reading.');
      } catch { toast('Photo saved. Please type the reading.'); }
    } else toast('Photo saved. Please type the reading.');
    return id;
  };
}

function readings(ctx, main) {
  const { D, key } = ctx;
  const s = D.settings;
  const tanks = D.tanks();
  const name = h('input', { value: store.get('fuel:name', ''), placeholder: 'Your name', 'aria-label': 'Your name' });
  const inputs = tanks.map((t) => ({ t, r: readingInput(s, t, { onPhoto: stickPhotoReader(D, key) }) }));
  screen(main, "This morning's readings",
    back('Today', () => ctx.go('home')),
    h('p', { class: 'muted' }, 'Dip each tank and put in what the stick shows. Leave a tank empty to skip it.'),
    inputs.map(({ t, r }) => h('div', { class: 'card' }, h('div', { class: 'row between' }, h('b', {}, t.name), fuelChip(s, t.fuel)), r.el)),
    h('label', {}, 'Your name'), name,
    h('button', { class: 'btn-block mt', onclick: () => {
      const got = inputs.map(({ t, r }) => ({ t, v: r.value(), photo: r.photoId() })).filter((x) => x.v && Number.isFinite(x.v.litres));
      if (!got.length) return toast('Put in at least one reading.', 'bad');
      const bad = got.find((x) => x.v.litres > x.t.capacity * 1.02);
      if (bad) return toast(`${bad.t.name}: that is more than the tank holds. Please check it.`, 'bad');
      store.set('fuel:name', name.value.trim());
      for (const { t, v, photo } of got) D.put('reading', { tank_id: t.id, litres: v.litres, depth_cm: v.depth_cm ?? null, source: photo ? 'photo' : v.depth_cm ? 'dip' : 'typed', photo_id: photo, by: name.value.trim() }, { at: Date.now() });
      toast('Readings saved. Thank you.', 'ok');
      ctx.go('home');
    } }, 'Save readings'));
}

// ---------- Ordering ----------
function order(ctx, main) {
  const { D } = ctx;
  const s = D.settings, st = D.station;
  const fcs = forecasts(D);
  const fuels = [...new Set(D.tanks().map((t) => t.fuel))];
  const lines = fuels.map((f) => {
    const suggest = fcs.filter((x) => x.tank.fuel === f).reduce((t, x) => t + suggestOrder(x.tank, x.fc, s), 0);
    const inp = h('input', { type: 'number', inputmode: 'numeric', min: '0', step: '100', value: suggest ? Math.round(toUnit(suggest, s.unit)) : '', 'aria-label': `${fuelName(s, f)} ${unitWord(s.unit)}` });
    const msg = fcs.filter((x) => x.tank.fuel === f).map((x) => x.fc.message).join(' ');
    return { f, inp, el: h('div', { class: 'card orderline' }, h('div', { class: 'row between' }, fuelChip(s, f), h('span', { class: 'small muted' }, suggest ? `Suggested: ${fmtVol(suggest, s.unit)}` : '')), h('div', { class: 'row nowrap' }, inp, h('span', { class: 'unit' }, unitWord(s.unit))), h('div', { class: 'small muted' }, msg)) };
  });
  const tomorrow = new Date(Date.now() + 86400000);
  const date = h('input', { type: 'date', value: localISO(tomorrow.getTime(), s.timezone), 'aria-label': 'Delivery day' });
  const tod = h('select', { 'aria-label': 'Time of day' }, ['morning', 'afternoon', 'any time'].map((x) => h('option', { value: x }, x[0].toUpperCase() + x.slice(1))));
  const note = h('input', { placeholder: 'Note for the fuel company (optional)' });
  const name = h('input', { value: store.get('fuel:name', ''), placeholder: 'Your name' });
  const preview = h('pre', { class: 'preview' });
  const build = () => ({ number: 'FO-' + Date.now().toString(36).slice(-6).toUpperCase(), lines: lines.map((l) => ({ fuel: l.f, litres: Math.round(fromUnit(Number(l.inp.value) || 0, s.unit)) })).filter((l) => l.litres > 0), date: date.value, time_of_day: tod.value, note: note.value.trim(), by: name.value.trim() });
  const upd = () => { preview.textContent = orderMessage(build(), st, s); };
  main.addEventListener('input', upd);
  const sup = st.supplier || {};
  const send = (via) => {
    const o = build();
    if (!o.lines.length) return toast('Put in how much fuel you need.', 'bad');
    store.set('fuel:name', o.by);
    const text = orderMessage(o, st, s);
    D.put('order', { ...o, status: 'sent', sent_via: via }, { at: Date.now() });
    if (via === 'whatsapp') openLink(whatsappLink(sup.whatsapp, text));
    if (via === 'email') openLink(emailLink(sup.email, `Fuel order ${o.number} from ${st.name}`, text));
    if (via === 'copy') copyText(text);
    toast(via === 'app' ? 'Order sent to your fuel company in the app.' : via === 'copy' ? 'Order saved and copied. Paste it to your fuel company.' : 'Order saved. Press send in WhatsApp or your email.', 'ok');
    ctx.go('order');
  };
  const inApp = Boolean(D.s.supplier_on_app);
  screen(main, 'Order fuel',
    fuels.length ? null : emptyState('🛢️', 'No tanks yet', 'Add your tanks first, then ordering is one tap.', h('button', { onclick: () => ctx.go('more', 'tanks') }, 'Add tanks')),
    lines.map((l) => l.el),
    h('div', { class: 'grid2' }, h('div', {}, h('label', {}, 'Delivery day'), date), h('div', {}, h('label', {}, 'Time'), tod)),
    h('label', {}, 'Note'), note, h('label', {}, 'Your name'), name,
    h('details', { class: 'mt' }, h('summary', {}, 'See the order message'), preview),
    h('div', { class: 'stack mt' },
      inApp ? h('button', { class: 'btn-block', onclick: () => send('app') }, `Send to ${sup.name || 'your fuel company'} in the app`) : null,
      sup.whatsapp ? h('button', { class: 'btn-block wa', onclick: () => send('whatsapp') }, `Send by WhatsApp to ${sup.name || 'your fuel company'}`) : null,
      sup.email ? h('button', { class: `btn-block ${sup.whatsapp ? 'btn-soft' : ''}`, onclick: () => send('email') }, `Send by email to ${sup.email}`) : null,
      h('button', { class: 'btn-plain btn-block', onclick: () => send('copy') }, 'Save and copy the order'),
      !sup.whatsapp && !sup.email ? h('p', { class: 'small muted center' }, 'Add your fuel company\'s WhatsApp number or email under More, and the order goes straight to them.') : null),
    h('h2', { class: 'sec' }, 'Orders'),
    D.orders().length ? D.orders().slice(0, 30).map((o) => orderRow(ctx, o)) : h('p', { class: 'muted' }, 'No orders yet.'));
  upd();
}

function orderRow(ctx, o) {
  const s = ctx.D.settings;
  const kinds = { sent: ['Sent', ''], assigned: ['With a driver', ''], on_way: ['On the way', 'ok'], arrived: ['Arrived', 'ok'], delivered: ['Delivered', 'ok'], cancelled: ['Cancelled', 'warn'] };
  const [label, kind] = kinds[o.status] || [o.status, ''];
  return h('div', { class: 'listrow static' }, h('div', { class: 'grow' }, h('b', {}, `${o.number} · for ${o.date ? new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(o.date + 'T12:00:00Z')) : 'soon'}`),
    h('div', { class: 'small' }, o.lines.map((l) => `${fuelName(s, l.fuel)} ${fmtVol(l.litres, s.unit)}`).join(', ')),
    h('div', { class: 'small muted' }, `${fmtDateTime(o.at, s.timezone)}${o.sent_via ? ` · ${({ whatsapp: 'WhatsApp', email: 'email', app: 'in the app', copy: 'copied' })[o.sent_via]}` : ''}${o.by ? ` · ${o.by}` : ''}`)),
  h('div', { class: 'stack end' }, pill(label, kind), o.status === 'sent' ? h('button', { class: 'btn-plain btn-small', onclick: async () => { if (await ask('Cancel this order?', 'This only marks it cancelled here. Let your fuel company know too.', { yes: 'Mark cancelled', danger: true })) ctx.D.put('order', { ...strip(o), status: 'cancelled' }, { id: o.id }); ctx.go('order'); } }, 'Cancel') : null));
}
const strip = ({ id, at, ...rest }) => rest;

// ---------- Deliveries ----------
function deliveries(ctx, main) {
  const { D } = ctx;
  const s = D.settings;
  const list = D.deliveries();
  screen(main, 'Deliveries',
    h('button', { class: 'btn-block', onclick: () => startDelivery(ctx) }, "Truck's here: start a delivery"),
    list.length ? list.map((d) => deliveryRow(s, d, () => d.status === 'done' ? ctx.go('deliveries', d.id) : startDelivery(ctx, d.id))) : emptyState('🚚', 'No deliveries yet', 'When a truck comes, tap "Truck\'s here" and the app walks you through it.'));
}

function deliveryDetail(ctx, main, id) {
  const { D, key } = ctx;
  const s = D.settings;
  const d = D.doc(id);
  if (!d) return ctx.go('deliveries');
  screen(main, null, back('Deliveries', () => ctx.go('deliveries')), deliveryRecord(s, d, D.tanks(), { key, station: D.station }),
    d.result?.status === 'short' || d.result?.status === 'over' ? reportActions(ctx, d) : null);
}

export function reportUrl(token) { return isLocal() ? 'Report link (made when this is live)' : `${location.origin}/report/${token}`; }

export function reportActions(ctx, d) {
  const { D } = ctx;
  const s = D.settings, st = D.station, sup = st.supplier || {};
  if (!d.report_token) return h('div', { class: 'card' }, h('p', { class: 'muted' }, 'The proof report link is made as soon as this phone has signal. Come back here to send it.'));
  const text = shortageMessage(d, st, s, reportUrl(d.report_token));
  return h('div', { class: 'card' }, h('h3', {}, 'Send the proof to your fuel company'),
    h('p', { class: 'small muted' }, 'The message and the report link are written for you. You press send.'),
    h('div', { class: 'stack' },
      sup.whatsapp ? h('button', { class: 'btn-block wa', onclick: () => openLink(whatsappLink(sup.whatsapp, text)) }, `Send by WhatsApp to ${sup.name || 'the fuel company'}`) : null,
      sup.email ? h('button', { class: 'btn-block btn-soft', onclick: () => openLink(emailLink(sup.email, `Delivery shortage at ${st.name}`, text)) }, `Send by email to ${sup.email}`) : null,
      h('button', { class: 'btn-plain btn-block', onclick: () => copyText(text) }, 'Copy the message'),
      isLocal() ? null : h('a', { class: 'btn btn-plain btn-block', href: `/report/${d.report_token}`, target: '_blank', rel: 'noopener' }, 'Open the report')));
}

// ---------- More ----------
function more(ctx, main, v) {
  if (v === 'tanks') return tanksScreen(ctx, main);
  if (v === 'tank') return tankForm(ctx, main, ctx.editTank);
  if (v === 'supplier') return supplierScreen(ctx, main);
  if (v === 'station') return stationScreen(ctx, main);
  if (v === 'gauge') return gaugeScreen(ctx, main);
  if (v === 'faq') return screen(main, 'Questions and answers', back('More', () => ctx.go('more')), faqView('station'));
  const { D } = ctx;
  const item = (label, sub, fn) => h('button', { class: 'listrow', onclick: fn }, h('div', { class: 'grow' }, h('b', {}, label), sub ? h('div', { class: 'small muted' }, sub) : null), h('span', { 'aria-hidden': 'true' }, '›'));
  screen(main, 'More',
    item('Tanks', `${D.tanks().length} tanks`, () => ctx.go('more', 'tanks')),
    item('QR stickers for the fill pipes', 'Print or save them', () => stickers(ctx)),
    item('Your fuel company', D.station.supplier?.name || 'Add their WhatsApp or email for orders', () => ctx.go('more', 'supplier')),
    item('Electronic tank gauge', D.station.has_atg ? 'Connected' : 'Optional: readings straight from the gauge', () => ctx.go('more', 'gauge')),
    item('Station details', D.station.address || 'Name and address', () => ctx.go('more', 'station')),
    item('Setup guide', 'The friendly voice guide, step by step', () => guide(ctx)),
    item('Questions and answers', 'Everything people ask us', () => ctx.go('more', 'faq')),
    h('div', { class: 'card mt' }, h('b', {}, 'On this phone'), h('p', { class: 'small muted' }, D.pending ? `${D.pending} things waiting to send. They send themselves when there is signal.` : 'Everything is saved and sent.'),
      h('button', { class: 'btn-small btn-soft', onclick: async () => { await D.sync().catch(() => {}); toast(D.lastError ? D.lastError.message : 'Up to date.', D.lastError ? 'bad' : 'ok'); ctx.go('more'); } }, 'Send now')),
    h('p', { class: 'small muted center' }, `${APP_NAME} by The Marlon Team, M. D. Williams Enterprise`));
}

function stickers(ctx) {
  const t = ctx.D.tanks();
  if (!t.length) return toast('Add your tanks first.', 'bad');
  stickerSheet(ctx.D.settings, t, ctx.D.station.name);
}

function tanksScreen(ctx, main) {
  const { D } = ctx;
  const s = D.settings;
  screen(main, 'Tanks', back('More', () => ctx.go('more')),
    D.tanks().map((t) => h('button', { class: 'listrow', onclick: () => { ctx.editTank = t.id; ctx.go('more', 'tank'); } },
      h('div', { class: 'grow' }, h('b', {}, t.name, ' '), fuelChip(s, t.fuel), h('div', { class: 'small muted' }, `${fmtVol(t.capacity, s.unit)} · ${t.read_by === 'litres' ? 'litres typed or from the gauge' : canDip(t) ? (t.chart?.length ? 'dip chart' : 'round tank, worked out from its size') : 'needs its size or chart for stick readings'}${t.atg_no ? ` · gauge tank ${t.atg_no}` : ''}`)), h('span', {}, '›'))),
    h('button', { class: 'btn-block mt', onclick: () => { ctx.editTank = null; ctx.go('more', 'tank'); } }, 'Add a tank'),
    D.tanks().length ? h('button', { class: 'btn-plain btn-block', onclick: () => stickers(ctx) }, 'Print the QR stickers') : null);
}

function tankForm(ctx, main, id) {
  const { D } = ctx;
  const s = D.settings;
  const t = id ? D.tanks().find((x) => x.id === id) : null;
  const inUnit = s.dip_unit === 'in';
  const dim = (cm) => (cm ? Math.round((inUnit ? cm / CM_PER_IN : cm) * 10) / 10 : '');
  const f = {
    name: h('input', { value: t?.name || `Tank ${D.tanks().length + 1}`, required: true }),
    fuel: h('select', {}, s.fuels.map((x) => h('option', { value: x.code, selected: t?.fuel === x.code ? true : null }, x.name))),
    capacity: h('input', { type: 'number', inputmode: 'numeric', min: '100', value: t ? Math.round(toUnit(t.capacity, s.unit)) : '' }),
    read_by: h('select', {}, h('option', { value: 'dip', selected: t?.read_by !== 'litres' ? true : null }, 'With the dip stick'), h('option', { value: 'litres', selected: t?.read_by === 'litres' ? true : null }, `By typing the ${unitWord(s.unit) === 'L' ? 'litres' : 'gallons'} (from a gauge)`)),
    diameter: h('input', { type: 'number', inputmode: 'decimal', step: 'any', value: dim(t?.diameter_cm) }),
    length: h('input', { type: 'number', inputmode: 'decimal', step: 'any', value: dim(t?.length_cm) }),
    chart: h('textarea', { placeholder: `One line per mark: stick reading, ${unitWord(s.unit) === 'L' ? 'litres' : 'gallons'}\n10, 380\n20, 1060\n...`, value: (t?.chart || []).map(([d, l]) => `${Math.round((inUnit ? d / CM_PER_IN : d) * 10) / 10}, ${Math.round(toUnit(l, s.unit))}`).join('\n') }),
    dead: h('input', { type: 'number', inputmode: 'numeric', min: '0', value: t?.dead_litres ? Math.round(toUnit(t.dead_litres, s.unit)) : '' }),
    atg: h('input', { type: 'number', inputmode: 'numeric', min: '0', max: '99', value: t?.atg_no ?? '' }),
  };
  const check = h('div', { class: 'small muted' });
  const test = () => {
    const tank = { diameter_cm: Number(f.diameter.value) * (inUnit ? CM_PER_IN : 1), length_cm: Number(f.length.value) * (inUnit ? CM_PER_IN : 1), chart: parseChart(f.chart.value, s.dip_unit, s.unit) };
    check.textContent = canDip(tank) ? `Check: full to the top that is ${fmtVol(dipToLitres(tank, tank.chart.length ? tank.chart[tank.chart.length - 1][0] : tank.diameter_cm), s.unit)}${f.capacity.value ? `, and you said ${fmtNum(Number(f.capacity.value))} ${unitWord(s.unit)}` : ''}.` : '';
  };
  main.addEventListener('input', test);
  screen(main, t ? `Edit ${t.name}` : 'Add a tank', back('Tanks', () => ctx.go('more', 'tanks')),
    h('label', {}, 'Name'), f.name, h('label', {}, 'Fuel'), f.fuel,
    h('label', {}, `Size (${unitWord(s.unit) === 'L' ? 'litres' : 'gallons'} it holds)`), f.capacity,
    h('label', {}, 'How you read it'), f.read_by,
    h('details', { class: 'card mt', open: !t || !canDip(t) ? true : null }, h('summary', {}, 'For stick readings: the tank\'s shape or dip chart'),
      h('p', { class: 'small muted' }, `For a round tank lying on its side, its inside width and length are enough. If you have the dip chart from the tank maker, paste it below instead (it is more exact).`),
      h('div', { class: 'grid2' }, h('div', {}, h('label', {}, `Inside width (${inUnit ? 'in' : 'cm'})`), f.diameter), h('div', {}, h('label', {}, `Length (${inUnit ? 'in' : 'cm'})`), f.length)),
      h('label', {}, 'Dip chart (optional)'), f.chart, check),
    h('details', { class: 'card' }, h('summary', {}, 'More (optional)'),
      h('label', {}, `Fuel left at the bottom that the pumps can't reach (${unitWord(s.unit)})`), f.dead,
      h('label', {}, 'Tank number on the electronic gauge'), f.atg),
    h('button', { class: 'btn-block mt', onclick: () => {
      const cap = fromUnit(Number(f.capacity.value), s.unit);
      if (!f.name.value.trim() || !(cap >= 100)) return toast('Please give the tank a name and its size.', 'bad');
      const data = { ...(t ? strip(t) : { sort: D.tanks().length, qr: randomQr() }), name: f.name.value.trim(), fuel: f.fuel.value, capacity: Math.round(cap), read_by: f.read_by.value,
        diameter_cm: f.diameter.value ? Number(f.diameter.value) * (inUnit ? CM_PER_IN : 1) : null, length_cm: f.length.value ? Number(f.length.value) * (inUnit ? CM_PER_IN : 1) : null,
        chart: parseChart(f.chart.value, s.dip_unit, s.unit), dead_litres: f.dead.value ? Math.round(fromUnit(Number(f.dead.value), s.unit)) : 0, atg_no: f.atg.value === '' ? null : Number(f.atg.value) };
      if (data.read_by === 'dip' && !canDip(data)) return toast('For stick readings, add the width and length, or the dip chart. Or choose "By typing".', 'bad');
      D.put('tank', data, { id: t?.id });
      toast('Tank saved.', 'ok');
      ctx.go('more', 'tanks');
    } }, 'Save tank'),
    t ? h('button', { class: 'btn-plain btn-block', onclick: async () => { if (await ask(`Remove ${t.name}?`, 'Its past readings and deliveries stay in the records.', { yes: 'Remove', danger: true })) { D.remove(t.id); ctx.go('more', 'tanks'); } } }, 'Remove this tank') : null);
  test();
}
const randomQr = () => { const a = new Uint8Array(10); crypto.getRandomValues(a); return [...a].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16); };

function supplierScreen(ctx, main) {
  const sup = ctx.D.station.supplier || {};
  const f = { name: h('input', { value: sup.name || '', placeholder: 'Fuel company name' }), whatsapp: h('input', { type: 'tel', value: sup.whatsapp || '', placeholder: 'WhatsApp number with country code' }), email: h('input', { type: 'email', value: sup.email || '', placeholder: 'orders@yourfuelcompany.com' }) };
  screen(main, 'Your fuel company', back('More', () => ctx.go('more')),
    h('p', { class: 'muted' }, 'Where your orders go. You can fill in one or both.'),
    h('label', {}, 'Name'), f.name, h('label', {}, 'WhatsApp number'), f.whatsapp, h('p', { class: 'small muted' }, 'With the country code, for example 1 555 555 0123.'), h('label', {}, 'Email for orders'), f.email,
    h('button', { class: 'btn-block mt', onclick: async () => {
      try { await api('PATCH', '/api/station/profile', { supplier: { name: f.name.value, whatsapp: f.whatsapp.value, email: f.email.value } }, ctx.key); await ctx.D.sync(); toast('Saved.', 'ok'); ctx.go('more'); } catch (e) { toast(e.message, 'bad'); }
    } }, 'Save'));
}

function stationScreen(ctx, main) {
  const st = ctx.D.station;
  const f = { name: h('input', { value: st.name }), address: h('input', { value: st.address || '' }) };
  screen(main, 'Station details', back('More', () => ctx.go('more')), h('label', {}, 'Station name'), f.name, h('label', {}, 'Address (goes on orders)'), f.address,
    h('button', { class: 'btn-block mt', onclick: async () => { try { await api('PATCH', '/api/station/profile', { name: f.name.value, address: f.address.value }, ctx.key); await ctx.D.sync(); toast('Saved.', 'ok'); ctx.go('more'); } catch (e) { toast(e.message, 'bad'); } } }, 'Save'));
}

function gaugeScreen(ctx, main) {
  const { D } = ctx;
  const linked = D.tanks().filter((t) => t.atg_no);
  const box = h('div', {});
  screen(main, 'Electronic tank gauge', back('More', () => ctx.go('more')),
    h('p', {}, 'If your station has an electronic tank gauge (the console in the office that shows each tank\'s level), its readings can come in by themselves: morning readings and the before and after readings at a delivery.'),
    h('ol', { class: 'steps' },
      h('li', {}, 'On each tank in this app, put the gauge\'s tank number (Tanks › the tank › More).'),
      h('li', {}, 'Make a gauge key below. It is shown once.'),
      h('li', {}, 'A small bridge at the station reads the gauge and sends its report with that key. The Marlon Team sets this up with you. Veeder-Root TLS gauges (and gauges using the same report format) are understood directly; other makes send their readings through the bridge.')),
    h('p', { class: 'small muted' }, `Tanks linked to the gauge: ${linked.length ? linked.map((t) => `${t.name} = gauge tank ${t.atg_no}`).join(', ') : 'none yet'}.`),
    box,
    h('button', { class: 'btn-soft btn-block', onclick: async () => {
      if (D.station.has_atg && !(await ask('Make a new gauge key?', 'The old key will stop working.', { yes: 'Make a new key' }))) return;
      try { const r = await api('POST', '/api/station/atg-key', undefined, ctx.key); box.replaceChildren(copyBox('Gauge key (keep it private)', r.key), copyBox('Where the bridge sends readings', r.url || '/api/atg/readings')); D.sync(); } catch (e) { toast(e.message, 'bad'); }
    } }, D.station.has_atg ? 'Make a new gauge key' : 'Make a gauge key'));
}

export { resultBanner, fmtMoney };

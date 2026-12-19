// The owner's private dashboard: every station, every delivery, every shortage in litres and dollars,
// low tanks and orders. Kept on this device too, so it opens without signal.
import { h, $, api, toast, store, ask, copyText, openLink, chime, isLocal, timeAgo } from './common.js';
import { frame, screen, back } from './shell.js';
import { tankCard, deliveryRow, deliveryRecord, fuelChip, pill, faqView, emptyState, copyBox, STATUS } from './views.js';
import { forecastTank, ownerTotals, fmtVol, fmtMoney, fmtNum, fuelName, fmtDateTime, settingsWith, pricePerUnit, pricePerLitre, unitWord, resultHeadline, whatsappLink } from './shared/core.js';
import { openGuide, OWNER_STEPS, OWNER_DONE } from './guide.js';
import { trackView } from './track.js';
import { APP_NAME } from './shared/brand.js';

const TABS = [
  { key: 'home', label: 'Overview', icon: 'home' },
  { key: 'deliveries', label: 'Deliveries', icon: 'truck' },
  { key: 'stations', label: 'Stations', icon: 'station' },
  { key: 'more', label: 'Settings', icon: 'gear' },
];

export async function startOwner(key) {
  const ck = 'fuel:own:' + String(key).slice(0, 12);
  const ctx = { key, ck, tab: 'home', view: null, data: store.get(ck, null), filter: { station: '', status: '' } };
  ctx.go = (tab, view) => { ctx.tab = tab; ctx.view = view || null; draw(ctx); };
  ctx.load = async () => {
    try {
      const prevUnseen = new Set(unseen(ctx).map((a) => a.id));
      ctx.data = await api('GET', '/api/owner/data?days=62', undefined, key);
      store.set(ck, ctx.data);
      ctx.err = null;
      setTimeout(() => { ctx.loadedOnce = true; });
      const fresh = unseen(ctx).filter((a) => !prevUnseen.has(a.id));
      if (fresh.length && ctx.loadedOnce) { chime(); toast(`New shortage at ${stationName(ctx, fresh[0].station_id)}.`, 'bad'); }
    } catch (e) { ctx.err = e; if (!ctx.data) throw e; }
  };
  $('#app').replaceChildren(h('div', { class: 'wrap center loading' }, h('div', { class: 'spinner' }), h('p', {}, 'Opening your dashboard…')));
  try { await ctx.load(); } catch (e) {
    $('#app').replaceChildren(h('div', { class: 'wrap' }, emptyState('🔑', e.status === 401 || e.status === 403 ? 'This link does not work' : 'No signal', e.message, h('button', { onclick: () => location.reload() }, 'Try again'))));
    return;
  }
  draw(ctx);
  setInterval(async () => { if (navigator.onLine === false) return; await ctx.load(); if (!ctx.view && !document.querySelector('.modal-bg, .guide-bg:not(.mini)')) draw(ctx); }, 60000);
  if (!ctx.data.account.setup_done && !store.get(ck + ':guide-seen')) { store.set(ck + ':guide-seen', true); guide(ctx); }
}

function guide(ctx) {
  openGuide({ steps: OWNER_STEPS, done: OWNER_DONE, storeKey: ctx.ck + ':guide', onGo: (step) => ctx.go({ settings: 'more', stations: 'stations', home: 'home' }[step] || 'home'),
    onFinish: async () => { try { await api('PATCH', '/api/owner/account', { setup_done: true }, ctx.key); await ctx.load(); } catch { /* next time */ } ctx.go('home'); } });
}

const S = (ctx) => settingsWith(ctx.data.account.settings);
const docs = (ctx, kind) => ctx.data.docs.filter((d) => d.kind === kind && !d.deleted);
const stationName = (ctx, id) => ctx.data.stations.find((s) => s.id === id)?.name || 'Station';
const deliveriesOf = (ctx) => docs(ctx, 'delivery').map((d) => ({ id: d.id, station_id: d.station_id, ...d.data, at: d.at })).sort((a, b) => (b.finished_at || b.started_at) - (a.finished_at || a.started_at));
const tanksOf = (ctx, sid) => docs(ctx, 'tank').filter((d) => !sid || d.station_id === sid).map((d) => ({ id: d.id, station_id: d.station_id, ...d.data })).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
const readingsOf = (ctx) => docs(ctx, 'reading').map((d) => ({ ...d.data, at: d.at }));
const unseen = (ctx) => ctx.data ? docs(ctx, 'alert').filter((a) => !a.data.seen) : [];

function draw(ctx) {
  const acc = ctx.data.account;
  const main = frame({ title: acc.name.replace(/ \(sample\)$/, ''), sub: isLocal() ? 'Owner dashboard · demo with sample data' : ctx.err ? 'Offline · showing what was saved' : 'Owner dashboard', tabs: TABS, tab: ctx.tab, onNav: (t) => ctx.go(t) });
  if (ctx.tab === 'home') return home(ctx, main);
  if (ctx.tab === 'deliveries') return ctx.view ? detail(ctx, main, ctx.view) : deliveries(ctx, main);
  if (ctx.tab === 'stations') return ctx.view ? stationView(ctx, main, ctx.view) : stations(ctx, main);
  if (ctx.tab === 'more') return ctx.view === 'faq' ? screen(main, 'Questions and answers', back('Settings', () => ctx.go('more')), faqView('owner')) : settings(ctx, main);
}

function home(ctx, main) {
  const s = S(ctx);
  const now = ctx.data.server_time && Math.abs(Date.now() - ctx.data.server_time) < 86400000 ? Date.now() : Date.now();
  const dels = deliveriesOf(ctx);
  const tot = ownerTotals(dels, now, s);
  const readings = readingsOf(ctx);
  const allTanks = tanksOf(ctx);
  const fcs = allTanks.map((t) => ({ t, fc: forecastTank(t, readings, dels.filter((d) => d.station_id === t.station_id), now, s) }));
  const urgent = fcs.filter((x) => x.fc.status === 'out_soon' || x.fc.status === 'low');
  const openOrders = docs(ctx, 'order').filter((o) => ['sent', 'assigned', 'on_way', 'arrived'].includes(o.data.status));
  const alerts = unseen(ctx);
  const big = (label, a, b, kind) => h('div', { class: `stat ${kind || ''}` }, h('div', { class: 'label' }, label), h('div', { class: 'v' }, a), b ? h('div', { class: 'v2' }, b) : null);
  screen(main, null,
    h('div', { class: 'stats' },
      big('Short this week', fmtMoney(tot.week.short_money, s.currency), `${fmtVol(tot.week.short_litres, s.unit)} in ${tot.week.short_count} ${tot.week.short_count === 1 ? 'delivery' : 'deliveries'}`, tot.week.short_money > 0 ? 'bad' : 'ok'),
      big('Short this month', fmtMoney(tot.month.short_money, s.currency), `${fmtVol(tot.month.short_litres, s.unit)} in ${tot.month.short_count} ${tot.month.short_count === 1 ? 'delivery' : 'deliveries'}`, tot.month.short_money > 0 ? 'bad' : 'ok'),
      big('Deliveries this month', fmtNum(tot.month.deliveries), fmtVol(tot.month.litres, s.unit)),
      big('Tanks needing fuel', fmtNum(urgent.length), `${openOrders.length} ${openOrders.length === 1 ? 'order' : 'orders'} out`, urgent.length ? 'warn' : '')),
    emailNote(ctx, s),
    alerts.length ? h('div', { class: 'card badbox' }, h('h3', {}, `New ${alerts.length === 1 ? 'shortage' : 'shortages'}`), alerts.map((a) => {
      const d = dels.find((x) => x.id === a.data.delivery_id);
      return h('div', { class: 'row between alertrow' }, h('div', { class: 'grow' }, h('b', {}, stationName(ctx, a.station_id)), h('div', { class: 'small' }, d ? `${fmtDateTime(d.finished_at, s.timezone)} · ${resultHeadline(d.result, s)}` : 'Shortage'), emailLine(a)),
        h('button', { class: 'btn-small', onclick: () => { ctx.go('deliveries', a.data.delivery_id); seen(ctx, a.id); } }, 'View'), h('button', { class: 'btn-plain btn-small', onclick: () => seen(ctx, a.id) }, 'Seen'));
    })) : null,
    (ctx.data.trips || []).filter((t) => t.status === 'on_way').map((t) => h('div', { class: 'trip' }, h('div', { class: 'grow' }, h('b', {}, `${t.company} is on the way to ${stationName(ctx, t.station_id)}`), h('div', { class: 'small' }, [t.driver, t.truck, t.left_at ? `left ${timeAgo(t.left_at)}` : null].filter(Boolean).join(' · '))),
      t.lat ? h('button', { class: 'btn-small btn-soft', onclick: () => trackView(t, ctx.data.stations.find((x) => x.id === t.station_id) || {}, s) }, 'Where?') : null)),
    urgent.length ? h('div', { class: 'card warnbox' }, h('h3', {}, 'Running low'), urgent.map(({ t, fc }) => h('div', { class: 'row between' }, h('span', {}, h('b', {}, stationName(ctx, t.station_id)), `: ${fc.message}`), pill(STATUS[fc.status][0], STATUS[fc.status][1])))) : null,
    h('h2', { class: 'sec' }, 'Your stations'),
    ctx.data.stations.length ? h('div', { class: 'stations' }, ctx.data.stations.map((st) => stationCard(ctx, st, fcs.filter((x) => x.t.station_id === st.id), dels.filter((d) => d.station_id === st.id), tot.by_station[st.id]))) : emptyState('⛽', 'Add your first station', 'Each station gets its own private link for the manager.', h('button', { onclick: () => ctx.go('stations') }, 'Add a station')),
  );
}

const EMAIL_STATUS = { sent: 'Emailed to you', partly_sent: 'Emailed to some of your addresses', held: 'Email held: email alerts need setting up', failed: 'The email did not go through', off: 'Email alerts are off', no_address: 'No email address set for alerts' };
function emailLine(a) {
  const e = a.data.email;
  if (!e || isLocal()) return null;
  return h('div', { class: `tiny ${e.status === 'sent' ? 'ok-t' : 'muted'}` }, EMAIL_STATUS[e.status] || '');
}

/** Tells the owner, once, what stops shortage emails reaching them. */
function emailNote(ctx, s) {
  if (s.email_alerts === false) return null;
  if (isLocal()) return h('div', { class: 'card small muted' }, `Shortage alerts are emailed to ${s.alert_emails.join(', ') || 'the owner'}. In this demo no email is sent.`);
  if (!s.alert_emails.length) return h('div', { class: 'card warnbox row between' }, h('span', { class: 'grow' }, 'Add your email address to get shortage alerts by email.'), h('button', { class: 'btn-small', onclick: () => ctx.go('more') }, 'Add email'));
  if (!ctx.data.email_ready) return h('div', { class: 'card warnbox small' }, 'Email alerts need setting up by The Marlon Team before emails can go out. Until then, shortages show here on your dashboard.');
  return null;
}

async function seen(ctx, id) {
  try { await api('POST', `/api/owner/alerts/${id}/seen`, undefined, ctx.key); await ctx.load(); if (ctx.tab === 'home') draw(ctx); } catch (e) { toast(e.message, 'bad'); }
}

function stationCard(ctx, st, fcs, dels, tot) {
  const s = S(ctx);
  const last = dels.find((d) => d.status === 'done');
  return h('button', { class: 'card stationcard', onclick: () => ctx.go('stations', st.id) },
    h('div', { class: 'row between' }, h('b', {}, st.name), st.status !== 'active' ? pill('Paused', 'warn') : tot?.short_money ? pill(`${fmtMoney(tot.short_money, s.currency)} short this month`, 'bad') : pill('No shortages this month', 'ok')),
    h('div', { class: 'mini-tanks' }, fcs.map(({ t, fc }) => h('div', { class: `mini ${fc.status}` }, h('div', { class: 'small' }, fuelName(s, t.fuel)), h('div', { class: 'gauge sm' }, h('i', { style: { width: Math.max(0, Math.min(100, fc.pct ?? 0)) + '%', background: s.fuels.find((f) => f.code === t.fuel)?.color } })), h('div', { class: 'tiny' }, fc.status === 'unknown' ? 'No reading' : fc.status === 'out_soon' || fc.status === 'low' ? fc.message.split('.')[0] : `${fmtNum(fc.pct)}%`)))),
    h('div', { class: 'small muted' }, last ? `Last delivery ${fmtDateTime(last.finished_at, s.timezone)}: ${resultHeadline(last.result, s)}` : 'No deliveries yet'));
}

function deliveries(ctx, main) {
  const s = S(ctx);
  const f = ctx.filter;
  const selSt = h('select', { 'aria-label': 'Station' }, h('option', { value: '' }, 'All stations'), ctx.data.stations.map((st) => h('option', { value: st.id, selected: f.station === st.id ? true : null }, st.name)));
  const selStatus = h('select', { 'aria-label': 'Result' }, [['', 'Every result'], ['short', 'Short only'], ['ok', 'Matching only'], ['over', 'More than ticket'], ['in_progress', 'In progress']].map(([v, l]) => h('option', { value: v, selected: f.status === v ? true : null }, l)));
  const onF = () => { f.station = selSt.value; f.status = selStatus.value; draw(ctx); };
  selSt.addEventListener('change', onF); selStatus.addEventListener('change', onF);
  const list = deliveriesOf(ctx).filter((d) => (!f.station || d.station_id === f.station) && (!f.status || (f.status === 'in_progress' ? d.status === 'in_progress' : d.result?.status === f.status && d.status === 'done')));
  screen(main, 'Deliveries', h('div', { class: 'grid2' }, selSt, selStatus),
    h('div', { class: 'row end' }, h('button', { class: 'btn-plain btn-small', onclick: () => spreadsheet(ctx, list) }, 'Download as a spreadsheet')),
    list.length ? list.map((d) => h('div', {}, h('div', { class: 'tiny muted' }, stationName(ctx, d.station_id)), deliveryRow(s, d, () => ctx.go('deliveries', d.id)))) : h('p', { class: 'muted' }, 'No deliveries match.'));
}

function spreadsheet(ctx, list) {
  const s = S(ctx);
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const u = unitWord(s.unit);
  const head = ['Date', 'Station', 'Fuel company', 'Ticket', 'Driver', 'Truck', 'Result', `Ticket total (${u})`, `Delivered (${u})`, `Short (${u})`, `Short (${s.currency})`, 'Received by'];
  const rows = list.map((d) => [fmtDateTime(d.finished_at || d.started_at, s.timezone), stationName(ctx, d.station_id), d.supplier_name, d.ticket?.number, d.driver_name, d.truck_no, d.status === 'done' ? STATUS[d.result?.status]?.[0] : 'In progress',
    Math.round((d.result?.ticket_total || 0) / (s.unit === 'gal' ? 3.785411784 : 1)), Math.round((d.result?.measured_total || 0) / (s.unit === 'gal' ? 3.785411784 : 1)), Math.round((d.result?.short_litres || 0) / (s.unit === 'gal' ? 3.785411784 : 1)), (d.result?.short_money || 0).toFixed(2), d.by]);
  const csv = [head, ...rows].map((r) => r.map(q).join(',')).join('\r\n');
  if (isLocal()) { copyText(csv); toast('This demo can\'t download files, so the spreadsheet was copied instead.'); return; }
  const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: `${APP_NAME}-deliveries.csv` });
  document.body.append(a); a.click(); a.remove();
}

function detail(ctx, main, id) {
  const s = S(ctx);
  const d = deliveriesOf(ctx).find((x) => x.id === id);
  if (!d) return ctx.go('deliveries');
  const st = ctx.data.stations.find((x) => x.id === d.station_id);
  const link = d.report_token && !isLocal() ? `${location.origin}/report/${d.report_token}` : null;
  screen(main, null, back('Deliveries', () => ctx.go('deliveries')), deliveryRecord(s, d, tanksOf(ctx, d.station_id), { key: ctx.key, station: st }),
    link ? h('div', { class: 'card' }, h('h3', {}, 'Proof report'), copyBox('Link anyone can open', link), h('a', { class: 'btn btn-plain btn-block', href: link, target: '_blank', rel: 'noopener' }, 'Open the report')) : null);
}

function stations(ctx, main) {
  const name = h('input', { placeholder: 'Station name' });
  const address = h('input', { placeholder: 'Address (optional)' });
  const out = h('div', {});
  screen(main, 'Stations',
    ctx.data.stations.map((st) => h('button', { class: 'listrow', onclick: () => ctx.go('stations', st.id) }, h('div', { class: 'grow' }, h('b', {}, st.name), h('div', { class: 'small muted' }, `${tanksOf(ctx, st.id).length} tanks${st.address ? ' · ' + st.address : ''}`)), st.status !== 'active' ? pill('Paused', 'warn') : null, h('span', {}, '›'))),
    h('div', { class: 'card mt' }, h('h3', {}, 'Add a station'), name, address, h('button', { class: 'btn-block mt', onclick: async () => {
      try {
        const r = await api('POST', '/api/owner/stations', { name: name.value, address: address.value }, ctx.key);
        await ctx.load();
        out.replaceChildren(linkCard(r.station.name, r.link));
        name.value = ''; address.value = '';
        toast('Station added.', 'ok');
      } catch (e) { toast(e.message, 'bad'); }
    } }, 'Add station'), out));
}

function linkCard(stationName, link) {
  const msg = `Here is your ${APP_NAME} link for ${stationName}. Open it on the station phone and the friendly guide will help you set up: ${link}`;
  return h('div', { class: 'card okbox' }, h('b', {}, `The manager's private link for ${stationName}`), h('p', { class: 'small' }, 'Send it to your manager. Keep it private: anyone with it can use this station. You can make a new one any time.'),
    copyBox('Manager link', link), h('div', { class: 'row' }, h('button', { class: 'btn-small wa', onclick: () => openLink(whatsappLink('', msg)) }, 'Share by WhatsApp'), h('button', { class: 'btn-small btn-soft', onclick: () => copyText(msg) }, 'Copy a message')));
}

function stationView(ctx, main, id) {
  const s = S(ctx);
  const st = ctx.data.stations.find((x) => x.id === id);
  if (!st) return ctx.go('stations');
  const dels = deliveriesOf(ctx).filter((d) => d.station_id === id);
  const readings = readingsOf(ctx);
  const out = h('div', {});
  const orders = docs(ctx, 'order').filter((o) => o.station_id === id).sort((a, b) => b.at - a.at).slice(0, 8);
  screen(main, st.name, back('Stations', () => ctx.go('stations')),
    st.address ? h('p', { class: 'muted' }, st.address) : null,
    h('div', { class: 'tanks' }, tanksOf(ctx, id).map((t) => tankCard(s, t, forecastTank(t, readings, dels, Date.now(), s)))),
    h('h2', { class: 'sec' }, 'Deliveries'), dels.length ? dels.slice(0, 12).map((d) => deliveryRow(s, d, () => ctx.go('deliveries', d.id))) : h('p', { class: 'muted' }, 'No deliveries yet.'),
    h('h2', { class: 'sec' }, 'Orders'), orders.length ? orders.map((o) => h('div', { class: 'listrow static' }, h('div', { class: 'grow' }, h('b', {}, `${o.data.number} for ${o.data.date || 'soon'}`), h('div', { class: 'small' }, (o.data.lines || []).map((l) => `${fuelName(s, l.fuel)} ${fmtVol(l.litres, s.unit)}`).join(', ')), h('div', { class: 'small muted' }, `${fmtDateTime(o.at, s.timezone)}${o.data.by ? ' · ' + o.data.by : ''}`)), pill(o.data.status))) : h('p', { class: 'muted' }, 'No orders yet.'),
    h('div', { class: 'card mt' }, h('h3', {}, 'Manager link'), h('p', { class: 'small muted' }, 'Lost a phone, or a manager left? Make a new link: the old one stops working at once.'),
      h('button', { class: 'btn-soft btn-small', onclick: async () => { if (!(await ask('Make a new manager link?', 'The old link stops working straight away. Send the new one to your manager.', { yes: 'Make a new link' }))) return; try { const r = await api('POST', `/api/owner/stations/${id}/link`, undefined, ctx.key); out.replaceChildren(linkCard(st.name, r.link)); } catch (e) { toast(e.message, 'bad'); } } }, 'Make a new manager link'), out,
      h('button', { class: 'btn-plain btn-small', onclick: async () => { const pause = st.status === 'active'; if (pause && !(await ask(`Pause ${st.name}?`, 'The manager link stops working until you switch it back on. Nothing is deleted.', { yes: 'Pause', danger: true }))) return; try { await api('PATCH', `/api/owner/stations/${id}`, { status: pause ? 'paused' : 'active' }, ctx.key); await ctx.load(); draw(ctx); } catch (e) { toast(e.message, 'bad'); } } }, st.status === 'active' ? 'Pause this station' : 'Switch this station back on')));
}

function settings(ctx, main) {
  const s = S(ctx);
  const acc = ctx.data.account;
  const num = (v, step = 'any') => h('input', { type: 'number', inputmode: 'decimal', step, value: v });
  const prices = s.fuels.map((f) => ({ f, inp: num(Math.round(pricePerUnit(s.prices[f.code] || 0, s.unit) * 1000) / 1000) }));
  const fl = {
    name: h('input', { value: acc.name }), owner: h('input', { value: acc.owner_name || '' }),
    unit: h('select', {}, h('option', { value: 'L', selected: s.unit === 'L' ? true : null }, 'Litres'), h('option', { value: 'gal', selected: s.unit === 'gal' ? true : null }, 'US gallons')),
    dip: h('select', {}, h('option', { value: 'cm', selected: s.dip_unit === 'cm' ? true : null }, 'Centimetres'), h('option', { value: 'in', selected: s.dip_unit === 'in' ? true : null }, 'Inches')),
    currency: h('input', { value: s.currency, maxlength: 4 }),
    tol: num(s.tolerance_pct), tolMin: num(s.tolerance_min), settle: num(s.settle_minutes, '1'), low: num(s.low_pct, '1'), lead: num(s.lead_days, '1'), fill: num(s.fill_pct, '1'),
    tz: h('input', { value: s.timezone, list: 'tzlist' }),
    emailOn: h('input', { type: 'checkbox', checked: s.email_alerts !== false ? true : null }),
    emails: h('input', { type: 'email', multiple: true, value: s.alert_emails.join(', '), placeholder: 'you@yourbusiness.com', autocomplete: 'email' }),
  };
  const tzs = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return []; } })();
  const row = (label, input, hint) => h('div', {}, h('label', {}, label), input, hint ? h('div', { class: 'small muted' }, hint) : null);
  screen(main, 'Settings',
    h('div', { class: 'card' }, h('h3', {}, 'What you pay per ' + (s.unit === 'gal' ? 'gallon' : 'litre')), h('p', { class: 'small muted' }, 'Used to show every shortage in dollars.'), prices.map(({ f, inp }) => h('div', { class: 'row nowrap' }, h('span', { class: 'grow' }, fuelChip(s, f.code)), h('span', {}, s.currency), inp))),
    h('div', { class: 'card' }, h('h3', {}, 'Shortages'), row('A difference this small still counts as matching (% of the delivery)', fl.tol), row('…and never less than (litres)', fl.tolMin, 'Stick dips are not exact to the litre, so tiny differences are normal.'), row('Settle wait before the after-dip (minutes)', fl.settle)),
    h('div', { class: 'card', id: 'email-alerts' }, h('h3', {}, 'Email alerts'),
      h('label', { class: 'check' }, fl.emailOn, h('span', {}, 'Email me straight away when a delivery is short')),
      row('Send alerts to (up to 5 addresses, separated by commas)', fl.emails, 'Each alert has the station, the fuel, the litres and dollars short, and a link to the proof report. No text messages are used.'),
      isLocal() ? h('p', { class: 'small muted' }, 'In this demo no email is sent.') : !ctx.data.email_ready ? h('p', { class: 'small warn-t' }, 'Email alerts need setting up by The Marlon Team before emails can go out.') : null,
      h('button', { class: 'btn-soft btn-small', onclick: async () => {
        if (isLocal()) return toast('In this demo no email is sent.');
        try { const r = await api('POST', '/api/owner/test-email', undefined, ctx.key); toast(r.status === 'sent' ? 'Test email sent. Check your inbox.' : r.reason || 'The test email did not go through.', r.status === 'sent' ? 'ok' : 'bad'); } catch (e) { toast(e.message, 'bad'); }
      } }, 'Send me a test email'), h('div', { class: 'small muted' }, 'Save first if you changed the addresses.')),
    h('div', { class: 'card' }, h('h3', {}, 'Running low'), row('Warn when a tank is below (% full)', fl.low), row('Warn when a tank runs out within (days)', fl.lead, 'Set this to how long your fuel company takes to deliver.'), row('Suggested orders fill tanks to (% full)', fl.fill)),
    h('div', { class: 'card' }, h('h3', {}, 'Units and business'), row('Volume', fl.unit), row('Dip stick', fl.dip), row('Currency sign', fl.currency), row('Time zone', fl.tz), h('datalist', { id: 'tzlist' }, tzs.map((z) => h('option', { value: z }))), row('Business name', fl.name), row('Your name', fl.owner)),
    h('button', { class: 'btn-block', onclick: async () => {
      const unit = fl.unit.value;
      const body = { name: fl.name.value, owner_name: fl.owner.value, settings: { unit, dip_unit: fl.dip.value, currency: fl.currency.value, tolerance_pct: fl.tol.value, tolerance_min: fl.tolMin.value, settle_minutes: fl.settle.value, low_pct: fl.low.value, lead_days: fl.lead.value, fill_pct: fl.fill.value, timezone: fl.tz.value, email_alerts: fl.emailOn.checked, alert_emails: fl.emails.value, prices: Object.fromEntries(prices.map(({ f, inp }) => [f.code, Math.round(pricePerLitre(Number(inp.value) || 0, s.unit) * 100000) / 100000])) } };
      try { await api('PATCH', '/api/owner/account', body, ctx.key); await ctx.load(); toast('Settings saved.', 'ok'); draw(ctx); } catch (e) { toast(e.message, 'bad'); }
    } }, 'Save settings'),
    h('div', { class: 'stack mt' },
      h('button', { class: 'btn-soft btn-block', onclick: () => guide(ctx) }, 'Setup guide'),
      h('button', { class: 'btn-plain btn-block', onclick: () => ctx.go('more', 'faq') }, 'Questions and answers')),
    h('p', { class: 'small muted center' }, `${APP_NAME} by The Marlon Team, M. D. Williams Enterprise`));
}

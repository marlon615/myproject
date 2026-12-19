// The fuel company side: the company's dashboard (orders, drivers, trucks on the way) and each driver's own app.
// Built and working, switched off on every real account until Marlon turns it on.
import { h, $, api, toast, store, ask, photoButton, isLocal, timeAgo, randomId, photoStore, copyText, openLink } from './common.js';
import { frame, screen, back } from './shell.js';
import { fuelChip, pill, emptyState, copyBox, signaturePad, faqView } from './views.js';
import { fmtVol, fmtDateTime, fuelName, toUnit, fromUnit, unitWord, matchFuel, settingsWith, whatsappLink } from './shared/core.js';
import { mapBox, km } from './track.js';
import { APP_NAME } from './shared/brand.js';

function offScreen(e, who) {
  $('#app').replaceChildren(h('div', { class: 'wrap' }, emptyState('🚚', e.data?.off ? `The ${who} side is switched off for now` : e.status === 401 ? 'This link does not work' : 'No signal', e.data?.off ? `It is built and ready. The Marlon Team switches it on for each fuel company. Station owners can use ${APP_NAME} today.` : e.message, h('button', { onclick: () => location.reload() }, 'Try again'))));
}

// ---------- fuel company dashboard ----------
const FTABS = [{ key: 'home', label: 'Orders', icon: 'order' }, { key: 'trucks', label: 'Trucks', icon: 'map' }, { key: 'drivers', label: 'Drivers', icon: 'users' }, { key: 'more', label: 'More', icon: 'more' }];

export async function startFleet(key) {
  const ctx = { key, tab: 'home' };
  ctx.load = async () => { ctx.data = await api('GET', '/api/fleet/data', undefined, key); };
  ctx.go = (tab, view) => { ctx.tab = tab; ctx.view = view; drawFleet(ctx); };
  try { await ctx.load(); } catch (e) { return offScreen(e, 'fuel company'); }
  drawFleet(ctx);
  setInterval(async () => { try { await ctx.load(); if (!document.querySelector('.modal-bg') && ctx.tab !== 'drivers') drawFleet(ctx); } catch { /* keep the last view */ } }, 30000);
}

function drawFleet(ctx) {
  const s = settingsWith(ctx.data.account.settings);
  const main = frame({ title: ctx.data.account.name.replace(/ \(sample\)$/, ''), sub: isLocal() ? 'Fuel company · demo (switched off on real accounts for now)' : 'Fuel company dashboard', tabs: FTABS, tab: ctx.tab, onNav: (t) => ctx.go(t) });
  const st = (id) => ctx.data.stations.find((x) => x.id === id);
  const drivers = ctx.data.drivers.filter((d) => d.status === 'active');
  if (ctx.tab === 'home') {
    const open = ctx.data.orders.filter((o) => ['sent', 'assigned', 'on_way', 'arrived'].includes(o.status));
    return screen(main, 'Orders from stations',
      open.length ? open.map((o) => {
        const sel = h('select', { 'aria-label': 'Driver' }, h('option', { value: '' }, 'Pick a driver…'), drivers.map((d) => h('option', { value: d.id }, `${d.name}${d.truck ? ' · ' + d.truck : ''}`)));
        return h('div', { class: 'card' }, h('div', { class: 'row between' }, h('b', {}, st(o.station_id)?.name || 'Station'), pill(o.status === 'sent' ? 'New' : o.status.replace('_', ' '), o.status === 'sent' ? 'warn' : 'ok')),
          h('div', {}, (o.lines || []).map((l) => h('span', { class: 'mr' }, fuelChip(s, l.fuel), ` ${fmtVol(l.litres, s.unit)} `))),
          h('div', { class: 'small muted' }, `Wanted ${o.date || 'soon'}${o.time_of_day ? ', ' + o.time_of_day : ''} · ${o.number}${o.by ? ' · ' + o.by : ''}${o.note ? ' · ' + o.note : ''}`),
          o.status === 'sent' ? h('div', { class: 'row nowrap mt' }, sel, h('button', { class: 'btn-small', onclick: async () => { if (!sel.value) return toast('Pick a driver.', 'bad'); try { await api('POST', `/api/fleet/orders/${o.id}/assign`, { driver_id: sel.value }, ctx.key); await ctx.load(); toast('Sent to the driver\'s phone.', 'ok'); drawFleet(ctx); } catch (e) { toast(e.message, 'bad'); } } }, 'Give to driver')) : o.driver ? h('div', { class: 'small' }, `Driver: ${o.driver}`) : null);
      }) : emptyState('📋', 'No open orders', 'Orders from your stations on the app show up here.'),
      h('h2', { class: 'sec' }, 'Your stations on the app'), ctx.data.stations.length ? ctx.data.stations.map((x) => h('div', { class: 'listrow static' }, h('b', {}, x.name), h('span', { class: 'small muted' }, x.address))) : h('p', { class: 'muted' }, 'None yet. The Marlon Team links a station to you when it uses the app.'));
  }
  if (ctx.tab === 'trucks') {
    const live = ctx.data.trips.filter((t) => ['loading', 'on_way', 'arrived'].includes(t.status));
    const dn = (id) => ctx.data.drivers.find((d) => d.id === id);
    return screen(main, 'Trucks',
      mapBox([...live.filter((t) => t.lat).map((t) => ({ lat: t.lat, lng: t.lng, label: dn(t.driver_id)?.truck || dn(t.driver_id)?.name || 'Truck', kind: 'truck' })), ...ctx.data.stations.filter((x) => x.lat).map((x) => ({ lat: x.lat, lng: x.lng, label: x.name, kind: 'station' }))]),
      live.length ? live.map((t) => tripCard(s, t, dn(t.driver_id), st(t.station_id))) : h('p', { class: 'muted' }, 'No trucks out right now.'),
      h('h2', { class: 'sec' }, 'Finished'), ctx.data.trips.filter((t) => t.status === 'done').slice(0, 20).map((t) => tripCard(s, t, dn(t.driver_id), st(t.station_id))));
  }
  if (ctx.tab === 'drivers') {
    const name = h('input', { placeholder: "Driver's name" }), truck = h('input', { placeholder: 'Truck (optional)' });
    const out = h('div', {});
    return screen(main, 'Drivers', ctx.data.drivers.map((d) => h('div', { class: 'listrow static' }, h('div', { class: 'grow' }, h('b', {}, d.name), h('div', { class: 'small muted' }, d.truck || '')), d.status !== 'active' ? pill('Off', 'warn') : null,
      h('button', { class: 'btn-plain btn-small', onclick: async () => { try { const r = await api('POST', `/api/fleet/drivers/${d.id}/link`, undefined, ctx.key); out.replaceChildren(driverLink(d.name, r.link)); } catch (e) { toast(e.message, 'bad'); } } }, 'New link'))),
    h('div', { class: 'card mt' }, h('h3', {}, 'Add a driver'), name, truck, h('button', { class: 'btn-block mt', onclick: async () => { try { const r = await api('POST', '/api/fleet/drivers', { name: name.value, truck: truck.value }, ctx.key); await ctx.load(); out.replaceChildren(driverLink(r.driver.name, r.link)); } catch (e) { toast(e.message, 'bad'); } } }, 'Add driver'), out));
  }
  return screen(main, 'More', faqView('fleet'));
}

function driverLink(name, link) {
  const msg = `Here is your ${APP_NAME} driver link, ${name}. Open it on your phone: ${link}`;
  return h('div', { class: 'card okbox' }, h('b', {}, `${name}'s private link`), copyBox('Driver link', link), h('div', { class: 'row' }, h('button', { class: 'btn-small wa', onclick: () => openLink(whatsappLink('', msg)) }, 'Share by WhatsApp'), h('button', { class: 'btn-small btn-soft', onclick: () => copyText(msg) }, 'Copy a message')));
}

function tripCard(s, t, driver, station) {
  const comps = t.data?.ticket?.compartments || [];
  const dist = station ? km(t, station) : null;
  const label = { loading: ['Loading', 'warn'], on_way: ['On the way', 'ok'], arrived: ['At the station', 'ok'], done: ['Delivered', ''], cancelled: ['Cancelled', 'warn'] }[t.status];
  return h('div', { class: 'card' }, h('div', { class: 'row between' }, h('b', {}, `${driver?.name || 'Driver'}${driver?.truck ? ' · ' + driver.truck : ''}`), pill(...label)),
    h('div', {}, `To ${station?.name || t.data?.station_name || 'a station'}${dist !== null && t.status === 'on_way' ? `, about ${Math.round(dist)} km away` : ''}`),
    comps.length ? h('div', { class: 'small' }, comps.map((c) => `#${c.no} ${fuelName(s, c.fuel)} ${fmtVol(c.litres, s.unit)}`).join(' · ')) : null,
    h('div', { class: 'small muted' }, [t.data?.left_at ? `left ${timeAgo(t.data.left_at)}` : null, t.loc_at ? `seen ${timeAgo(t.loc_at)}` : null, t.status === 'done' && t.data?.drop ? 'recorded by the driver (station not on the app)' : null].filter(Boolean).join(' · ')));
}

// ---------- the driver's app ----------
export async function startDriver(key) {
  const ctx = { key };
  ctx.load = async () => { ctx.data = await api('GET', '/api/driver/state', undefined, key); store.set('fuel:drv:' + key.slice(0, 10), ctx.data); };
  ctx.draw = () => drawDriver(ctx);
  try { await ctx.load(); } catch (e) { const cached = store.get('fuel:drv:' + key.slice(0, 10)); if (cached && e.status === 0) ctx.data = cached; else return offScreen(e, 'driver'); }
  drawDriver(ctx);
  // Share where the truck is every 30 seconds while a trip is on the way and this app is open.
  setInterval(() => shareLocation(ctx), 30000);
  shareLocation(ctx);
}

function shareLocation(ctx) {
  const t = ctx.data?.trips.find((x) => ['on_way', 'arrived'].includes(x.status));
  if (!t || isLocal() || !navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition((p) => api('POST', `/api/driver/trips/${t.id}/location`, { lat: p.coords.latitude, lng: p.coords.longitude }, ctx.key).catch(() => {}), () => {}, { enableHighAccuracy: true, maximumAge: 20000, timeout: 15000 });
}

function drawDriver(ctx, view) {
  const s = settingsWith(ctx.data.settings);
  const main = frame({ title: `Hi ${ctx.data.driver.name.split(' ')[0]}`, sub: `${ctx.data.company}${isLocal() ? ' · demo (switched off on real accounts for now)' : ''}` });
  if (view) return view(main);
  const trips = ctx.data.trips;
  const active = trips.filter((t) => !['done', 'cancelled'].includes(t.status));
  screen(main, null,
    active.length ? active.map((t) => driverTrip(ctx, s, t)) : emptyState('🚚', 'No trip right now', 'When the office gives you an order it shows here. You can also start a trip yourself.'),
    h('button', { class: 'btn-block mt', onclick: () => drawDriver(ctx, (m) => newTrip(ctx, s, m)) }, 'Start a new trip'),
    trips.filter((t) => t.status === 'done').length ? h('h2', { class: 'sec' }, 'Done today') : null,
    trips.filter((t) => t.status === 'done').map((t) => h('div', { class: 'listrow static' }, h('b', {}, stName(ctx, t)), pill('Delivered', 'ok'))));
}
const stName = (ctx, t) => ctx.data.stations.find((x) => x.id === t.station_id)?.name || t.data.station_name || 'Station';

function driverTrip(ctx, s, t) {
  const comps = t.data.ticket?.compartments || [];
  const upd = async (body, msg) => { try { await api('PATCH', `/api/driver/trips/${t.id}`, body, ctx.key); await ctx.load(); if (msg) toast(msg, 'ok'); ctx.draw(); } catch (e) { toast(e.message, 'bad'); } };
  return h('div', { class: 'card' },
    h('div', { class: 'row between' }, h('b', {}, `To ${stName(ctx, t)}`), pill({ loading: 'Loading', on_way: 'On the way', arrived: 'At the station' }[t.status] || t.status)),
    t.data.order_lines?.length ? h('div', { class: 'small' }, 'Order: ', t.data.order_lines.map((l) => `${fuelName(s, l.fuel)} ${fmtVol(l.litres, s.unit)}`).join(', ')) : null,
    comps.length ? h('div', { class: 'small' }, 'Loaded: ', comps.map((c) => `#${c.no} ${fuelName(s, c.fuel)} ${fmtVol(c.litres, s.unit)}`).join(' · ')) : null,
    t.status === 'loading' ? [h('button', { class: 'btn-soft btn-block mt', onclick: () => drawDriver(ctx, (m) => loadingTicket(ctx, s, t, m)) }, comps.length ? 'Check the loading ticket' : 'Loading ticket: photo and compartments'),
      h('button', { class: 'btn-block', disabled: comps.length ? null : true, onclick: () => upd({ status: 'on_way' }, t.station_id ? 'The station has been told you are on the way.' : 'On the way.') }, 'Loaded, leaving now')] : null,
    t.status === 'on_way' ? [h('p', { class: 'small muted' }, isLocal() ? 'Your location is shared with the station while this app is open (not in the demo).' : 'Keep this app open: it shares where the truck is with the station and the office.'), h('button', { class: 'btn-block', onclick: () => upd({ status: 'arrived' }, 'Arrived.') }, "I've arrived at the station")] : null,
    t.status === 'arrived' ? (t.station_id ? [h('p', {}, 'The station records the drop in its app: before and after readings, the fuel check, and you both sign on their phone.'), h('button', { class: 'btn-plain btn-block', onclick: () => upd({ status: 'done' }, 'Trip finished.') }, 'The station has finished, close this trip')]
      : h('button', { class: 'btn-block', onclick: () => drawDriver(ctx, (m) => soloDrop(ctx, s, t, m)) }, 'Record the drop (station not on the app)')) : null);
}

function newTrip(ctx, s, main) {
  const sel = h('select', {}, h('option', { value: '' }, 'A station not on the app…'), ctx.data.stations.map((x) => h('option', { value: x.id }, x.name)));
  const other = h('input', { placeholder: 'Station name' });
  screen(main, 'New trip', back('Back', () => ctx.draw()), h('label', {}, 'Which station?'), sel, h('label', {}, 'Or type the station'), other,
    h('button', { class: 'btn-block mt', onclick: async () => { try { await api('POST', '/api/driver/trips', { station_id: sel.value || null, station_name: other.value }, ctx.key); await ctx.load(); ctx.draw(); } catch (e) { toast(e.message, 'bad'); } } }, 'Start the trip'));
}

async function driverPhoto(ctx, data) {
  const id = randomId('p_');
  await photoStore.put(id, data);
  try { await api('POST', '/api/driver/photos', { id, data }, ctx.key); } catch { toast('The photo is saved on your phone and will need signal to send.'); }
  return id;
}

function loadingTicket(ctx, s, t, main) {
  const tk = JSON.parse(JSON.stringify(t.data.ticket || { number: '', depot: '', seals: [], compartments: [] }));
  if (!tk.compartments.length) tk.compartments = (t.data.order_lines || []).map((l, i) => ({ no: i + 1, fuel: l.fuel, litres: l.litres }));
  const list = h('div', {});
  const drawList = () => list.replaceChildren(...tk.compartments.map((c, i) => h('div', { class: 'comp' }, h('b', {}, c.no),
    (() => { const x = h('select', {}, s.fuels.map((f) => h('option', { value: f.code, selected: c.fuel === f.code ? true : null }, f.name))); x.addEventListener('change', () => { c.fuel = x.value; }); if (!c.fuel) c.fuel = x.value; return x; })(),
    (() => { const x = h('input', { type: 'number', inputmode: 'decimal', value: c.litres ? Math.round(toUnit(c.litres, s.unit)) : '' }); x.addEventListener('input', () => { c.litres = Math.round(fromUnit(Number(x.value) || 0, s.unit)); }); return x; })(),
    h('button', { class: 'btn-plain btn-small', onclick: () => { tk.compartments.splice(i, 1); tk.compartments.forEach((k, j) => { k.no = j + 1; }); drawList(); } }, '✕'))));
  drawList();
  const num = h('input', { value: tk.number || '', placeholder: 'Loading ticket number' }), depot = h('input', { value: tk.depot || '', placeholder: 'Depot' }), seals = h('input', { value: (tk.seals || []).join(', '), placeholder: 'Seal numbers, separated by commas' });
  screen(main, 'Loading ticket', back('Back', () => ctx.draw()),
    photoButton(tk.photo_id ? 'Photo again' : 'Photo of the loading ticket', async (data) => {
      tk.photo_id = await driverPhoto(ctx, data);
      if (isLocal()) return toast('Photo saved. Type the numbers below.');
      try { const r = await api('POST', '/api/driver/read', { image: data }, ctx.key); if (r.reader && r.read) { tk.number = r.read.number || tk.number; tk.seals = r.read.seals?.length ? r.read.seals : tk.seals; tk.read_by = 'ai'; if (r.read.compartments?.length) tk.compartments = r.read.compartments.map((c, i) => ({ no: c.no || i + 1, fuel: c.fuel || matchFuel(c.product, s) || '', litres: c.litres || 0 })); num.value = tk.number; seals.value = tk.seals.join(', '); drawList(); toast('Check every number against the ticket.', 'ok'); } else toast('Type the numbers below.'); } catch { toast('Type the numbers below.'); }
    }),
    h('label', {}, 'Ticket number'), num, h('label', {}, 'Depot'), depot, h('label', {}, 'Seals'), seals, h('h3', { class: 'mt' }, 'Compartments'), list,
    h('button', { class: 'btn-soft btn-small', onclick: () => { tk.compartments.push({ no: tk.compartments.length + 1, fuel: s.fuels[0].code, litres: 0 }); drawList(); } }, '+ Add a compartment'),
    h('button', { class: 'btn-block mt', onclick: async () => {
      tk.number = num.value; tk.depot = depot.value; tk.seals = seals.value.split(',').map((x) => x.trim()).filter(Boolean);
      if (!tk.compartments.length || tk.compartments.some((c) => !(c.litres > 0))) return toast('Each compartment needs its amount.', 'bad');
      try { await api('PATCH', `/api/driver/trips/${t.id}`, { ticket: tk }, ctx.key); await ctx.load(); toast('Saved.', 'ok'); ctx.draw(); } catch (e) { toast(e.message, 'bad'); }
    } }, 'Save the loading ticket'));
}

function soloDrop(ctx, s, t, main) {
  const comps = t.data.ticket?.compartments || [];
  const photos = [];
  const ins = comps.map((c) => h('input', { type: 'number', inputmode: 'decimal', value: Math.round(toUnit(c.litres, s.unit)) }));
  const person = h('input', { placeholder: 'Name of the person at the station' });
  const pad = signaturePad();
  const notes = h('textarea', { placeholder: 'Notes (optional)' });
  const count = h('span', { class: 'small muted' }, '');
  screen(main, 'Record the drop', back('Back', () => ctx.draw()),
    h('p', { class: 'muted' }, 'This station is not on the app, so you record the drop: photos, what went in, and the station person signs on your phone.'),
    h('div', { class: 'row' }, photoButton('Add a photo of the drop', async (data) => { photos.push(await driverPhoto(ctx, data)); count.textContent = `${photos.length} photo${photos.length === 1 ? '' : 's'}`; }), count),
    comps.map((c, i) => h('div', { class: 'row nowrap card' }, h('span', { class: 'grow' }, `#${c.no} `, fuelChip(s, c.fuel)), ins[i], h('span', { class: 'unit' }, unitWord(s.unit)))),
    h('label', {}, 'Received by'), person, pad.el, notes,
    h('button', { class: 'btn-block mt', onclick: async () => {
      if (!person.value.trim() || !pad.used()) return toast('The station person needs to put their name and sign.', 'bad');
      const sigImg = pad.image();
      const sigId = sigImg ? await driverPhoto(ctx, sigImg) : null;
      try { await api('PATCH', `/api/driver/trips/${t.id}`, { status: 'done', drop: { person: person.value.trim(), photos, signature_photo_id: sigId, notes: notes.value, litres: ins.map((x) => Math.round(fromUnit(Number(x.value) || 0, s.unit))), at: Date.now() } }, ctx.key); await ctx.load(); toast('Drop recorded. Thank you.', 'ok'); ctx.draw(); } catch (e) { toast(e.message, 'bad'); }
    } }, 'Save the drop'));
}

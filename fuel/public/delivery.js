// "Truck's here": the guided delivery, one step at a time. Every step is saved on the phone as it happens,
// so closing the app never loses a delivery. Nothing can be changed once it is signed.
import { h, put, api, toast, store, ask, photoButton, isLocal, chime } from './common.js';
import { frame } from './shell.js';
import { fuelChip, resultBanner, signaturePad, readQrFromPhoto, qrText, deliveryRecord } from './views.js';
import { deliveryResult, checkDrop, fuelName, fmtVol, toUnit, fromUnit, unitWord, matchFuel, fmtMoney } from './shared/core.js';
import { readingInput, stickPhotoReader, reportActions } from './station.js';

const STEPS = ['Who brought it', 'The ticket', 'Right fuel, right tank', 'Dip before', 'Fuel going in', 'Let it settle', 'Dip after', 'The result', 'Sign'];

export function startDelivery(ctx, id) {
  const { D } = ctx;
  ctx.tab = 'delivery'; ctx.view = null; // keeps the background refresh from drawing over the delivery
  let d;
  if (id) d = D.doc(id);
  if (!d) {
    const trip = (D.s.trips || []).find((t) => ['on_way', 'arrived'].includes(t.status));
    const sup = D.station.supplier || {};
    d = { status: 'in_progress', step: 0, started_at: Date.now(), supplier_name: trip?.company || sup.name || '', driver_name: trip?.driver || '', truck_no: trip?.truck || '', trip_id: trip?.id || null, order_id: trip?.order_id || openOrder(D)?.id || null,
      ticket: trip?.ticket ? { ...trip.ticket, photo_id: null, from_trip: true } : { number: '', seals: [], compartments: [] }, drops: [], dips: {}, signatures: {}, photos: [], by: store.get('fuel:name', '') };
    id = D.put('delivery', d, { at: d.started_at });
    d = D.doc(id);
  }
  const w = { ctx, id, d };
  w.save = () => { const { id: _i, at, ...data } = w.d; D.put('delivery', data, { id: w.id }); };
  w.go = (step) => { w.d.step = step; w.save(); render(w); };
  render(w);
}

function openOrder(D) { return D.orders().find((o) => ['sent', 'assigned', 'on_way', 'arrived'].includes(o.status)); }

function render(w) {
  const { ctx, d } = w;
  const main = frame({ title: "Truck's here", sub: `Step ${d.step + 1} of ${STEPS.length}: ${STEPS[d.step]}`, right: h('button', { class: 'btn-plain btn-small', onclick: () => ctx.go('home') }, 'Pause') });
  put(main, h('div', { class: 'progress', 'aria-hidden': 'true' }, STEPS.map((_, i) => h('i', { class: i < d.step ? 'done' : i === d.step ? 'on' : '' }))));
  [who, ticket, match, dipStep('before'), drop, settle, dipStep('after'), result, sign][d.step](w, main);
  window.scrollTo?.(0, 0);
}

const next = (w, label = 'Next', check) => h('button', { class: 'btn-block mt', onclick: () => { if (check && !check()) return; w.go(w.d.step + 1); } }, label);
const prev = (w) => w.d.step > 0 ? h('button', { class: 'btn-plain btn-block', onclick: () => w.go(w.d.step - 1) }, 'Back') : null;
const field = (label, input) => [h('label', {}, label), input];
const bind = (input, fn) => { input.addEventListener('input', () => fn(input.value)); return input; };

// 1. Who brought it
function who(w, main) {
  const { d, ctx } = w;
  const orders = ctx.D.orders().filter((o) => ['sent', 'assigned', 'on_way', 'arrived'].includes(o.status));
  const sel = h('select', {}, h('option', { value: '' }, 'No order / not sure'), orders.map((o) => h('option', { value: o.id, selected: d.order_id === o.id ? true : null }, `${o.number} for ${o.date || 'soon'}: ${o.lines.map((l) => `${fuelName(ctx.D.settings, l.fuel)} ${fmtVol(l.litres, ctx.D.settings.unit)}`).join(', ')}`)));
  sel.addEventListener('change', () => { d.order_id = sel.value || null; w.save(); });
  put(main, h('h1', {}, 'Who brought the fuel?'),
    d.trip_id ? h('div', { class: 'card okbox' }, 'This truck was sent through the app: the driver\'s loading ticket is already filled in for you on the next step. Check it against the paper ticket.') : null,
    ...field('Fuel company', bind(h('input', { value: d.supplier_name, placeholder: 'Fuel company' }), (v) => { d.supplier_name = v; w.save(); })),
    h('div', { class: 'grid2' }, h('div', {}, ...field('Driver', bind(h('input', { value: d.driver_name, placeholder: 'Driver\'s name' }), (v) => { d.driver_name = v; w.save(); }))), h('div', {}, ...field('Truck', bind(h('input', { value: d.truck_no, placeholder: 'Truck number' }), (v) => { d.truck_no = v; w.save(); })))),
    ...field('Which order is this?', sel),
    ...field('Your name (receiving the fuel)', bind(h('input', { value: d.by || '', placeholder: 'Your name' }), (v) => { d.by = v; store.set('fuel:name', v.trim()); w.save(); })),
    next(w, 'Next: the ticket', () => { if (!d.by?.trim()) { toast('Please put your name.', 'bad'); return false; } return true; }),
    h('button', { class: 'btn-plain btn-block', onclick: async () => { if (await ask('Cancel this delivery?', 'Use this if the truck left without delivering. The record is kept as cancelled.', { yes: 'Cancel delivery', danger: true })) { d.status = 'cancelled'; w.save(); ctx.go('home'); } } }, 'Cancel this delivery'));
}

// 2. The ticket
function ticket(w, main) {
  const { d, ctx } = w;
  const s = ctx.D.settings;
  const t = d.ticket;
  const comps = h('div', {});
  const drawComps = () => comps.replaceChildren(...t.compartments.map((c, i) => h('div', { class: 'comp' },
    h('b', {}, `${c.no}`),
    bindSel(h('select', { 'aria-label': `Compartment ${c.no} fuel` }, h('option', { value: '' }, 'Fuel…'), s.fuels.map((f) => h('option', { value: f.code, selected: c.fuel === f.code ? true : null }, f.name))), (v) => { c.fuel = v; w.save(); }),
    h('div', { class: 'row nowrap' }, bind(h('input', { type: 'number', inputmode: 'decimal', min: '0', value: c.litres ? Math.round(toUnit(c.litres, s.unit)) : '', 'aria-label': `Compartment ${c.no} amount` }), (v) => { c.litres = Math.round(fromUnit(Number(v) || 0, s.unit)); w.save(); }), h('span', { class: 'unit' }, unitWord(s.unit))),
    h('button', { class: 'btn-plain btn-small', 'aria-label': `Remove compartment ${c.no}`, onclick: () => { t.compartments.splice(i, 1); t.compartments.forEach((x, k) => { x.no = k + 1; }); d.drops = []; w.save(); drawComps(); } }, '✕'))));
  drawComps();
  const photoBox = h('div', { class: 'small muted' }, t.photo_id ? 'Ticket photo saved.' : '');
  const onPhoto = async (data) => {
    t.photo_id = await ctx.D.addPhoto(data); w.save();
    photoBox.textContent = 'Ticket photo saved.';
    if (isLocal() || navigator.onLine === false) { toast('Photo saved. Type the numbers from the ticket below.'); return; }
    toast('Reading the ticket…');
    try {
      const r = await api('POST', '/api/station/read', { kind: 'ticket', image: data }, ctx.key);
      if (!r.reader || !r.read) { toast(r.reader ? "I couldn't read it clearly. Please type it in." : 'Photo saved. Type the numbers from the ticket below.'); return; }
      const rd = r.read;
      t.number = rd.number || t.number; t.seals = rd.seals?.length ? rd.seals : t.seals; t.read_by = 'ai';
      if (rd.compartments?.length) t.compartments = rd.compartments.map((c, i) => ({ no: c.no || i + 1, fuel: c.fuel || matchFuel(c.product, s) || '', litres: c.litres || 0, product: c.product }));
      if (rd.truck && !d.truck_no) d.truck_no = rd.truck;
      if (rd.driver && !d.driver_name) d.driver_name = rd.driver;
      d.drops = [];
      w.save(); render(w);
      toast('Done. Please check every number against the paper ticket.', 'ok');
    } catch { toast('Photo saved. Type the numbers from the ticket below.'); }
  };
  put(main, h('h1', {}, "The driver's ticket"),
    h('p', { class: 'muted' }, 'Take a photo of the paper ticket. Then check, or type, what each truck compartment holds.'),
    h('div', { class: 'row' }, photoButton(t.photo_id ? 'Take the photo again' : 'Photo of the ticket', onPhoto), photoButton('Choose a photo', onPhoto, { capture: false, cls: 'btn-plain' })), photoBox,
    ...field('Ticket number', bind(h('input', { value: t.number || '' }), (v) => { t.number = v; w.save(); })),
    ...field('Seal numbers (optional, separated by commas)', bind(h('input', { value: (t.seals || []).join(', ') }), (v) => { t.seals = v.split(',').map((x) => x.trim()).filter(Boolean); w.save(); })),
    h('h3', { class: 'mt' }, 'Compartments on the ticket'), comps,
    h('button', { class: 'btn-soft btn-small', onclick: () => { t.compartments.push({ no: t.compartments.length + 1, fuel: '', litres: 0 }); w.save(); drawComps(); } }, '+ Add a compartment'),
    next(w, 'Next: right fuel, right tank', () => {
      if (!t.compartments.length) { toast('Add the compartments from the ticket.', 'bad'); return false; }
      if (t.compartments.some((c) => !c.fuel || !(c.litres > 0))) { toast('Each compartment needs its fuel and amount.', 'bad'); return false; }
      if (!t.read_by) t.read_by = 'hand';
      return true;
    }), prev(w));
}
const bindSel = (sel, fn) => { sel.addEventListener('change', () => fn(sel.value)); return sel; };

// 3. Right fuel, right tank: scan the sticker on each fill pipe
function match(w, main) {
  const { d, ctx } = w;
  const s = ctx.D.settings;
  const tanks = ctx.D.tanks();
  const list = h('div', {});
  const drawList = () => list.replaceChildren(...d.ticket.compartments.map((c) => {
    const drop = d.drops.find((x) => String(x.compartment_no) === String(c.no));
    const tank = drop && tanks.find((t) => t.id === drop.tank_id);
    const choose = (tankId, scanned) => {
      const tk = tanks.find((t) => t.id === tankId);
      const check = checkDrop(c.fuel, tk);
      if (!check.ok) { stop(c, tk, s); return; }
      d.drops = d.drops.filter((x) => String(x.compartment_no) !== String(c.no));
      d.drops.push({ compartment_no: c.no, tank_id: tankId, scanned, at: Date.now() });
      w.save(); drawList();
      go(c, tk, s);
    };
    const pick = bindSel(h('select', { 'aria-label': `Tank for compartment ${c.no}` }, h('option', { value: '' }, 'Or pick the tank…'), tanks.map((t) => h('option', { value: t.id }, `${t.name} (${fuelName(s, t.fuel)})`))), (v) => { if (v) choose(v, false); });
    return h('div', { class: `card matchrow ${tank ? 'ok' : ''}` },
      h('div', { class: 'row between' }, h('b', {}, `Compartment ${c.no}`), h('span', {}, fuelChip(s, c.fuel), ` ${fmtVol(c.litres, s.unit)}`)),
      tank ? h('div', { class: 'okline' }, `✓ Goes into ${tank.name} (${fuelName(s, tank.fuel)})${drop.scanned ? ', sticker scanned' : ', picked by hand'}`) : h('div', { class: 'small muted' }, 'Scan the sticker on the fill pipe before the hose goes on.'),
      h('div', { class: 'row' }, photoButton(tank ? 'Scan again' : 'Scan the sticker', async (data) => {
        const text = await readQrFromPhoto(data).catch(() => null);
        if (!text) return toast("I couldn't find the sticker in that photo. Try again closer, or pick the tank.", 'bad');
        const tk = tanks.find((t) => qrText(t) === text);
        if (!tk) return toast("That sticker isn't one of this station's tanks.", 'bad');
        choose(tk.id, true);
      }, { cls: tank ? 'btn-plain btn-small' : '' }), pick));
  }));
  drawList();
  put(main, h('h1', {}, 'Right fuel, right tank'),
    h('p', { class: 'muted' }, 'For each compartment, scan the sticker on the fill pipe it will go into. If the fuel is wrong for that tank, you\'ll see STOP.'),
    list,
    isLocal() ? h('p', { class: 'small muted' }, 'Demo: the sample stickers are not printed, so pick the tank from the list. Try picking the wrong tank to see the STOP screen.') : null,
    next(w, 'Next: dip before the hose goes on', () => { if (d.ticket.compartments.some((c) => !d.drops.some((x) => String(x.compartment_no) === String(c.no)))) { toast('Match every compartment to its tank first.', 'bad'); return false; } return true; }), prev(w));
}

function stop(c, tank, s) {
  chime();
  try { navigator.vibrate?.([300, 120, 300, 120, 300]); } catch { /* not on this phone */ }
  const bg = h('div', { class: 'stop-bg', role: 'alertdialog', 'aria-modal': 'true' },
    h('div', { class: 'stop' }, h('div', { class: 'stop-sign' }, 'STOP'), h('h2', {}, 'Do not connect the hose'),
      h('p', {}, tank ? `Compartment ${c.no} is ${fuelName(s, c.fuel)}. ${tank.name} holds ${fuelName(s, tank.fuel)}.` : 'That tank could not be found.'),
      h('p', {}, 'Check the compartment and the fill pipe, then scan again.'),
      h('button', { class: 'btn-block', onclick: () => bg.remove() }, 'I understand')));
  document.body.append(bg);
}
function go(c, tank, s) {
  const bg = h('div', { class: 'stop-bg go', role: 'alertdialog', 'aria-modal': 'true', onclick: () => bg.remove() },
    h('div', { class: 'stop' }, h('div', { class: 'go-sign' }, '✓'), h('h2', {}, 'Fuel matches'), h('p', {}, `Compartment ${c.no}, ${fuelName(s, c.fuel)}, into ${tank.name}.`), h('button', { class: 'btn-block' }, 'OK')));
  document.body.append(bg);
  setTimeout(() => bg.remove(), 2200);
}

// 4 and 7. Dips before and after
function dipStep(which) {
  return (w, main) => {
    const { d, ctx } = w;
    const s = ctx.D.settings;
    const tanks = ctx.D.tanks().filter((t) => d.drops.some((x) => x.tank_id === t.id));
    const recentGauge = (t) => ctx.D.readings().filter((r) => r.tank_id === t.id && r.source === 'atg' && Date.now() - r.at < 15 * 60000).sort((a, b) => b.at - a.at)[0];
    const inputs = tanks.map((t) => {
      const r = readingInput(s, t, { onPhoto: stickPhotoReader(ctx.D, ctx.key) });
      const had = d.dips[t.id]?.[which];
      if (had && Number.isFinite(had.litres)) { if (r.dip && had.depth_cm) r.input.value = s.dip_unit === 'in' ? Math.round((had.depth_cm / 2.54) * 10) / 10 : had.depth_cm; else r.set(had.litres); r.input.dispatchEvent(new Event('input')); }
      const g = recentGauge(t);
      return { t, r, g };
    });
    put(main, h('h1', {}, which === 'before' ? 'Dip before the hose goes on' : 'Dip again, after it settled'),
      h('p', { class: 'muted' }, which === 'before' ? 'Dip each tank that is getting fuel, before anything goes in.' : 'Dip the same tanks again.'),
      inputs.map(({ t, r, g }) => h('div', { class: 'card' }, h('div', { class: 'row between' }, h('b', {}, t.name), fuelChip(s, t.fuel)), r.el,
        g ? h('button', { class: 'btn-plain btn-small', onclick: () => { r.set(g.litres); r.gauge = g; toast('Gauge reading filled in.'); } }, `Use the gauge reading: ${fmtVol(g.litres, s.unit)}`) : null)),
      h('button', { class: 'btn-block mt', onclick: () => {
        const vals = inputs.map(({ t, r }) => ({ t, v: r.value(), photo: r.photoId(), gauge: r.gauge }));
        const miss = vals.find((x) => !x.v || !Number.isFinite(x.v.litres));
        if (miss) return toast(`Put in the reading for ${miss.t.name}.`, 'bad');
        const over = vals.find((x) => x.v.litres > x.t.capacity * 1.02);
        if (over) return toast(`${over.t.name}: that is more than the tank holds. Please check it.`, 'bad');
        for (const { t, v, photo, gauge } of vals) {
          d.dips[t.id] = d.dips[t.id] || {};
          d.dips[t.id][which] = { litres: v.litres, depth_cm: v.depth_cm ?? null, photo_id: photo || d.dips[t.id][which]?.photo_id || null, source: gauge ? 'atg' : photo ? 'photo' : v.depth_cm ? 'dip' : 'typed', at: Date.now() };
        }
        if (which === 'before') d.hose_on_at = Date.now();
        w.go(d.step + 1);
      } }, which === 'before' ? 'Saved. The hose can go on' : 'Next: see the result'), prev(w));
  };
}

// 5. Fuel going in
function drop(w, main) {
  const { d, ctx } = w;
  const s = ctx.D.settings;
  const tanks = ctx.D.tanks().filter((t) => d.drops.some((x) => x.tank_id === t.id));
  put(main, h('h1', {}, 'Fuel going in'),
    h('ul', { class: 'plain card' }, d.drops.map((x) => { const c = d.ticket.compartments.find((k) => String(k.no) === String(x.compartment_no)); const t = tanks.find((k) => k.id === x.tank_id); return h('li', {}, h('b', {}, `Compartment ${x.compartment_no}`), ` ${fuelName(s, c?.fuel)} ${fmtVol(c?.litres || 0, s.unit)} into ${t?.name}`); })),
    h('h3', {}, 'Did the pumps keep selling from these tanks during the drop?'),
    h('p', { class: 'small muted' }, 'If yes, put how much each tank\'s pumps sold while the fuel went in (from the pump totals). If the pumps were stopped, leave it at 0.'),
    tanks.map((t) => h('div', { class: 'row nowrap card' }, h('b', { class: 'grow' }, t.name), bind(h('input', { type: 'number', inputmode: 'decimal', min: '0', style: { maxWidth: '130px' }, value: d.dips[t.id]?.sold_during ? Math.round(toUnit(d.dips[t.id].sold_during, s.unit)) : '0', 'aria-label': `Sold from ${t.name} during the drop` }), (v) => { d.dips[t.id] = d.dips[t.id] || {}; d.dips[t.id].sold_during = Math.round(fromUnit(Number(v) || 0, s.unit)); w.save(); }), h('span', { class: 'unit' }, unitWord(s.unit)))),
    h('button', { class: 'btn-block mt', onclick: () => { d.drop_done_at = Date.now(); d.settle_minutes = s.settle_minutes; w.go(d.step + 1); } }, 'The drop is finished'), prev(w));
}

// 6. Let it settle
function settle(w, main) {
  const { d, ctx } = w;
  const mins = Number(d.settle_minutes ?? ctx.D.settings.settle_minutes) || 0;
  const end = (d.drop_done_at || Date.now()) + mins * 60000;
  const clock = h('div', { class: 'clock', 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn-block mt', onclick: () => w.go(d.step + 1) }, 'Dip the tanks now');
  const tick = () => {
    if (!document.body.contains(clock)) return;
    const left = Math.max(0, end - Date.now());
    clock.textContent = left ? `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}` : 'Ready';
    btn.disabled = left > 0;
    if (left > 0) setTimeout(tick, 1000); else { chime(); }
  };
  put(main, h('h1', {}, 'Let the fuel settle'), h('p', { class: 'muted' }, `Fuel keeps moving for a while after a drop. Waiting ${mins} minutes gives a true after-dip.`), clock, btn,
    h('button', { class: 'btn-plain btn-block', onclick: async () => { if (await ask('Skip the wait?', 'The after-dip may not be exact, and the record will show the wait was skipped.', { yes: 'Skip the wait' })) { d.settle_skipped = true; w.go(d.step + 1); } } }, 'Skip the wait'), prev(w));
  tick();
}

// 8. The result
function result(w, main) {
  const { d, ctx } = w;
  const s = ctx.D.settings;
  const order = d.order_id ? ctx.D.doc(d.order_id) : null;
  d.result = deliveryResult(d, ctx.D.tanks(), s, order);
  w.save();
  const r = d.result;
  put(main, resultBanner(s, r),
    h('div', { class: 'card' }, r.tanks.map((l) => h('div', { class: `resline ${l.status}` }, h('div', { class: 'row between' }, h('b', {}, l.tank_name), fuelChip(s, l.fuel)),
      h('div', { class: 'small' }, `Ticket ${fmtVol(l.expected, s.unit)} · went in ${fmtVol(l.measured ?? 0, s.unit)} (${fmtVol(l.after ?? 0, s.unit)} − ${fmtVol(l.before ?? 0, s.unit)}${l.sold_during ? ` + ${fmtVol(l.sold_during, s.unit)} sold` : ''})`),
      l.status === 'short' ? h('div', { class: 'bad-t' }, h('b', {}, `Short ${fmtVol(l.short_litres, s.unit)} = ${fmtMoney(l.short_money, s.currency)}`)) : l.status === 'over' ? h('div', { class: 'warn-t' }, `${fmtVol(l.diff, s.unit)} more than the ticket`) : h('div', { class: 'ok-t' }, 'Matches the ticket')))),
    r.order_gaps.length ? h('div', { class: 'card warnbox' }, r.order_gaps.map((g) => h('p', {}, `${fuelName(s, g.fuel)}: you ordered ${fmtVol(g.ordered, s.unit)}, the ticket says ${fmtVol(g.on_ticket, s.unit)}.`))) : null,
    r.status === 'short' ? h('p', { class: 'muted' }, 'Ask the driver to look at the readings with you. When you sign, the proof report is made for you to send to the fuel company.') : null,
    next(w, 'Next: signatures'),
    h('button', { class: 'btn-plain btn-block', onclick: () => w.go(6) }, 'Fix an after-dip reading'));
}

// 9. Sign
function sign(w, main) {
  const { d, ctx } = w;
  const driverPad = signaturePad(), managerPad = signaturePad();
  const dName = h('input', { value: d.driver_name || '', placeholder: "Driver's name" });
  const mName = h('input', { value: d.by || store.get('fuel:name', ''), placeholder: 'Your name' });
  const refused = h('input', { type: 'checkbox' });
  const notes = h('textarea', { placeholder: 'Anything to note (optional)' });
  put(main, resultBanner(ctx.D.settings, d.result), h('h1', {}, 'Sign'),
    h('div', { class: 'card' }, h('h3', {}, 'Driver'), dName, driverPad.el, h('label', { class: 'check' }, refused, h('span', {}, 'Driver would not sign'))),
    h('div', { class: 'card' }, h('h3', {}, 'Station manager'), mName, managerPad.el),
    h('label', {}, 'Notes'), notes,
    h('button', { class: 'btn-block mt btn-ok', onclick: async (e) => {
      if (!mName.value.trim()) return toast('Please put your name.', 'bad');
      if (!managerPad.used()) return toast('Please sign as the station manager.', 'bad');
      if (!refused.checked && !driverPad.used()) return toast('Ask the driver to sign, or tick "Driver would not sign".', 'bad');
      e.target.disabled = true;
      const now = Date.now();
      const sig = {};
      const keep = async (pad) => { const img = pad.image(); return img ? await ctx.D.addPhoto(img) : null; };
      if (!refused.checked) sig.driver = { name: dName.value.trim(), at: now, photo_id: await keep(driverPad), typed: driverPad.typed() || null };
      else sig.driver = { name: dName.value.trim(), refused: true, at: now };
      sig.manager = { name: mName.value.trim(), at: now, photo_id: await keep(managerPad), typed: managerPad.typed() || null };
      d.signatures = sig;
      d.driver_name = dName.value.trim();
      d.by = mName.value.trim();
      d.notes = [refused.checked ? 'The driver would not sign.' : '', notes.value.trim()].filter(Boolean).join(' ');
      d.status = 'done'; d.finished_at = now;
      d.result = deliveryResult(d, ctx.D.tanks(), ctx.D.settings, d.order_id ? ctx.D.doc(d.order_id) : null);
      w.save();
      store.set('fuel:name', d.by);
      await ctx.D.sync().catch(() => {});
      finished(w);
    } }, 'Save the delivery'), prev(w));
}

function finished(w) {
  const { ctx, id } = w;
  const d = ctx.D.doc(id);
  const s = ctx.D.settings;
  const main = frame({ title: 'Delivery saved', right: h('button', { class: 'btn-plain btn-small', onclick: () => ctx.go('home') }, 'Done') });
  put(main, resultBanner(s, d.result),
    h('p', { class: 'center muted' }, d.result.status === 'ok' ? 'Thank you. Everything is saved with the photos, readings and signatures.' : 'Everything is saved with the photos, readings and signatures. Your owner can see it now.'),
    d.result.status === 'short' || d.result.status === 'over' ? reportActions(ctx, d) : null,
    h('details', { class: 'mt' }, h('summary', {}, 'See the full record'), deliveryRecord(s, d, ctx.D.tanks(), { key: ctx.key, station: ctx.D.station })),
    h('button', { class: 'btn-block mt', onclick: () => ctx.go('home') }, 'Back to today'));
}

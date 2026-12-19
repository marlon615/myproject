// Settings: company, prices, team (with driver sign-in links), trucks, yards and pounds (with pound links), plan, account.
import { api, esc, toast, sheet, confirmSheet, fmtWhen, fmtDate, shareLink, copyText, moneyField, parseMoney, moneyInput, minToTime, timeToMin } from '../common.js';
import { db } from '../offline.js';
import { S, screen, go } from './state.js';
import { guideCard } from './setup.js';

const field = (name, label, v, { type = 'text', ph = '', extra = '' } = {}) => `<label class="f"><span>${esc(label)}</span><input name="${name}" type="${type}" value="${esc(v ?? '')}" placeholder="${esc(ph)}" ${extra}></label>`;

export function more() {
  const main = screen({ title: 'More' });
  const items = S.boss ? [
    ['#/money', '💵', 'Money', 'Receipts, by payment type, money owed'],
    ['#/map', '🗺️', 'Trucks on the map', 'Where each truck is while on a job'],
    ['#/settings/sharing', '🤝', 'Job sharing', 'Pass jobs to nearby companies, and get theirs'],
    ['#/settings/prices', '🏷️', 'Prices', 'Tow, distance, extras, storage'],
    ['#/settings/team', '👥', 'Team', 'Drivers and their sign-in links'],
    ['#/settings/trucks', '🚛', 'Trucks', ''],
    ['#/settings/places', '⌂', 'Yards and pounds', 'Pound check links'],
    ['#/settings/company', '🏢', 'Company', 'Name, country, currency, tax, hours'],
    ['#/settings/plan', '⭐', 'Plan and payment', ''],
    ['#/settings/account', '🔑', 'My login', 'Password, log out'],
  ] : [
    ['#/settings/account', '🔑', 'My login', 'Password, log out'],
  ];
  main.innerHTML = `<div class="card tight">${items.map(([h, ic, t, s]) => `<a class="row" href="${h}"><span style="font-size:22px;width:30px;text-align:center">${ic}</span><div class="grow"><div class="t">${esc(t)}</div>${s ? `<div class="s">${esc(s)}</div>` : ''}</div><span class="chev">›</span></a>`).join('')}</div>
    <p class="soft center">${esc(S.user.name)} · ${esc(S.company.name)}</p>
    <p class="foot">Marlon Tow by M. D. Williams Enterprise</p>`;
}

// True while the first-time setup guide is showing these pages.
let guided = false;

export async function page(name, { guide = false } = {}) {
  if (!S.boss && name !== 'account') return go('#/more');
  guided = guide;
  const fn = { company, prices, team, trucks, places, plan, account }[name];
  await fn();
}

/** In the setup guide: the guide card on top, and a Continue button to the next step. */
function guideBits(main, step, next) {
  if (!guided) return;
  guideCard(main, step);
  if (!next) return;
  const b = document.createElement('div');
  b.className = 'sticky-save';
  b.innerHTML = '<button type="button" class="btn primary block" id="next-step">Continue</button>';
  main.append(b);
  b.querySelector('#next-step').onclick = () => go(next);
}

function needOnline(main) {
  if (navigator.onLine) return false;
  main.innerHTML = '<div class="empty"><div class="ic">📶</div>Settings need signal. Try again when you are online.</div>';
  return true;
}

async function saved() {
  toast('Saved');
  await S.refreshMe();
}

// ---------- company ----------
let countryCache;
async function company() {
  const main = screen({ title: 'Company', back: '#/more', nav: false });
  if (needOnline(main)) return;
  countryCache ||= await api('GET', '/api/countries');
  const { company: c } = await api('GET', '/api/company');
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : null;
  if (zones && !zones.includes(c.timezone)) zones.unshift(c.timezone);
  main.innerHTML = `<form id="f">
    <div class="card">${field('name', 'Company name', c.name)}${field('phone', 'Phone', c.phone, { type: 'tel' })}${field('email', 'Email', c.email, { type: 'email' })}${field('address', 'Address (shown on receipts)', c.address)}</div>
    <div class="section-title">Country and money</div>
    <div class="card">
      <label class="f"><span>Country</span><select name="country">${countryCache.countries.map((x) => `<option value="${x.code}" ${x.code === c.country ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <div class="two"><label class="f"><span>Currency</span><select name="currency">${countryCache.currencies.map((x) => `<option ${x === c.currency ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="f"><span>Distance</span><select name="unit"><option value="mi" ${c.unit === 'mi' ? 'selected' : ''}>Miles</option><option value="km" ${c.unit === 'km' ? 'selected' : ''}>Kilometres</option></select></label></div>
      <label class="f"><span>Time zone</span>${zones ? `<select name="timezone">${zones.map((z) => `<option ${z === c.timezone ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>` : `<input name="timezone" value="${esc(c.timezone)}">`}</label>
      <small>Currency can't change after the first payment, so old receipts stay right.</small>
    </div>
    <div class="section-title">Tax</div>
    <div class="card"><div class="two">${field('tax_label', 'Tax name', c.tax_label || 'Tax', { ph: 'GCT, VAT, Sales tax' })}${field('tax_pct', 'Tax %', c.tax_bp ? c.tax_bp / 100 : '', { ph: '0', extra: 'inputmode="decimal"' })}</div><small>Leave tax at 0 if your prices already include it.</small></div>
    <div class="section-title">Opening hours (for the after-hours charge)</div>
    <div class="card"><div class="two">${field('open', 'Open from', minToTime(c.open_min), { type: 'time' })}${field('close', 'Close at', minToTime(c.close_min % 1440), { type: 'time' })}</div>
      <label class="check"><input type="checkbox" name="weekends" ${c.weekends_after_hours ? 'checked' : ''}><span class="grow">Weekends count as after hours</span></label></div>
    <div class="section-title">Receipt</div>
    <div class="card"><label class="f"><span>Note printed on every receipt</span><textarea name="receipt_note" placeholder="Thank you. Vehicles are released to the owner with ID.">${esc(c.receipt_note || '')}</textarea></label></div>
    <p class="err" id="err"></p>
    <div class="sticky-save"><button class="btn primary block">Save</button></div></form>`;
  const f = main.querySelector('#f');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = (n) => f.elements[n].value.trim();
    const tax = Number(v('tax_pct').replace(',', '.') || 0);
    if (!Number.isFinite(tax) || tax < 0 || tax > 50) { main.querySelector('#err').textContent = 'Tax must be between 0 and 50%.'; return; }
    let close = timeToMin(v('close'));
    if (close === 0) close = 1440;
    try {
      await api('PATCH', '/api/company', {
        name: v('name'), phone: v('phone') || null, email: v('email') || null, address: v('address') || null,
        country: v('country'), currency: v('currency'), unit: v('unit'), timezone: v('timezone'),
        tax_label: v('tax_label') || null, tax_bp: Math.round(tax * 100), open_min: timeToMin(v('open')), close_min: close,
        weekends_after_hours: f.elements.weekends.checked, receipt_note: v('receipt_note') || null,
      });
      await saved();
      go('#/more');
    } catch (err) { main.querySelector('#err').textContent = err.message; }
  };
}

// ---------- prices ----------
async function prices() {
  const main = screen({ title: guided ? 'Setup: prices' : 'Prices', back: guided ? '#/setup' : '#/more', nav: false });
  if (needOnline(main)) return;
  await S.refreshMe();
  const c = S.company;
  const p = c.prices;
  const u = c.unit;
  const mf = (n, l, m, hint) => moneyField(n, l, m, c.currency, { hint });
  main.innerHTML = `<form id="f">
    ${!c.prices_set ? `<div class="banner blue">${c.country === 'US' ? 'These are typical US starting prices. Change them to yours and save.' : 'Put in your own prices and save. Bills use them by themselves.'}</div>` : ''}
    <p class="soft">Prices are in ${esc(c.currency)}. Each job keeps the prices it started with, so changing prices doesn't change old bills.</p>
    <div class="section-title">Tow (hook-up)</div>
    <div class="card"><div class="two">${mf('impound', 'Police impound', p.base.impound)}${mf('crash', 'Crash recovery', p.base.crash)}</div></div>
    <div class="section-title">Distance</div>
    <div class="card"><div class="two">${mf('per_unit', `Price per ${u}`, p.per_unit)}${field('included', `Free ${u} included`, p.included_units, { extra: 'inputmode="numeric"' })}</div></div>
    <div class="section-title">Storage in our yard</div>
    <div class="card"><div class="two">${mf('storage_day', 'Per day', p.storage_day)}${field('free_days', 'Free days', p.storage_free_days, { extra: 'inputmode="numeric"' })}</div><small>Every started day counts, from drop-off until release.</small></div>
    <div class="section-title"><span>Extras</span><button type="button" class="btn small" id="add">+ Add extra</button></div>
    <div class="card" id="extras"></div>
    <p class="err" id="err"></p>
    <div class="sticky-save"><button class="btn primary block">Save prices</button></div></form>`;
  const box = main.querySelector('#extras');
  const extras = p.extras.map((e) => ({ ...e }));
  const draw = () => {
    box.innerHTML = extras.map((e, i) => `<div class="inline" style="margin-bottom:8px"><input data-l="${i}" value="${esc(e.label)}" placeholder="Name"><input data-a="${i}" inputmode="decimal" style="max-width:120px" value="${esc(moneyInput(e.amount, c.currency))}" placeholder="0"><button type="button" class="btn small danger" data-x="${i}" aria-label="Remove">✕</button></div>`).join('')
      || '<p class="soft mb0">No extras.</p>';
    for (const x of box.querySelectorAll('[data-x]')) x.onclick = () => { extras.splice(Number(x.dataset.x), 1); draw(); };
    for (const x of box.querySelectorAll('[data-l]')) x.oninput = () => { extras[x.dataset.l].label = x.value; };
    for (const x of box.querySelectorAll('[data-a]')) x.oninput = () => { extras[x.dataset.a].amount = parseMoney(x.value, c.currency) || 0; };
  };
  draw();
  guideBits(main, 'prices', null);
  main.querySelector('#add').onclick = () => { extras.push({ label: '', amount: 0 }); draw(); box.querySelector(`[data-l="${extras.length - 1}"]`).focus(); };
  const f = main.querySelector('#f');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const m = (n) => parseMoney(f.elements[n].value, c.currency) || 0;
    const whole = (n) => Math.max(0, Math.floor(Number(f.elements[n].value) || 0));
    try {
      await api('PUT', '/api/company/prices', {
        prices: {
          base: { impound: m('impound'), crash: m('crash') }, per_unit: m('per_unit'), included_units: whole('included'),
          storage_day: m('storage_day'), storage_free_days: whole('free_days'),
          extras: extras.filter((x) => x.label.trim()).map((x) => ({ code: x.code, label: x.label.trim(), amount: x.amount || 0 })),
        },
      });
      await saved();
      go(guided ? '#/setup/team' : S.boss ? '#/' : '#/more');
    } catch (err) { main.querySelector('#err').textContent = err.message; }
  };
}

// ---------- team ----------
function linkSheet(title, link, who) {
  const s = sheet(`<h2>${esc(title)}</h2>
    <p class="soft">Send this link to ${esc(who)}. It signs them in on their phone. It works once and lasts 7 days.</p>
    <div class="card" style="word-break:break-all;font-size:14px">${esc(link)}</div>
    <div class="btns"><button class="btn primary" id="sh">Share link</button><button class="btn" id="cp">Copy</button></div>`);
  s.el.querySelector('#sh').onclick = () => shareLink(link, `Your Marlon Tow sign-in for ${S.company.name}:`);
  s.el.querySelector('#cp').onclick = () => copyText(link);
}

async function team() {
  const main = screen({ title: guided ? 'Setup: drivers' : 'Team', back: guided ? '#/setup/prices' : '#/more', nav: false });
  if (needOnline(main)) return;
  const d = await api('GET', '/api/team');
  main.innerHTML = `<button class="btn primary block" id="add">+ Add a driver</button>
    <p class="soft mt">Every plan has unlimited drivers.</p>
    <div class="section-title">People</div>
    <div class="card tight">${d.users.map((u) => `<button class="row" data-u="${esc(u.id)}"><div class="grow"><div class="t">${esc(u.name)} ${u.role === 'boss' ? '<span class="badge">boss</span>' : ''} ${u.active ? '' : '<span class="badge red">off</span>'}</div>
      <div class="s">${u.id === S.user.id ? 'You' : u.link_pending ? 'Sign-in link sent, not used yet' : u.last_seen_at ? 'Last used ' + esc(fmtWhen(u.last_seen_at, S.tz)) : 'Not signed in yet'}</div></div><span class="chev">›</span></button>`).join('')}</div>`;
  guideBits(main, 'team', '#/setup/trucks');
  main.querySelector('#add').onclick = () => {
    const s = sheet(`<h2>Add a person</h2><form id="af">${field('name', 'Name', '')}${field('phone', 'Phone', '', { type: 'tel' })}
      <label class="f"><span>Role</span><select name="role"><option value="driver">Driver: their own jobs and payments</option><option value="boss">Boss: everything</option></select></label>
      <p class="err" id="aerr"></p><button class="btn primary block">Add and make sign-in link</button></form>`);
    s.el.querySelector('#af').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        const r = await api('POST', '/api/users', { name: f.elements.name.value.trim(), phone: f.elements.phone.value.trim() || null, role: f.elements.role.value });
        s.close();
        await S.refreshMe();
        await team();
        linkSheet('Sign-in link ready', r.link, f.elements.name.value.trim());
      } catch (err) { s.el.querySelector('#aerr').textContent = err.message; }
    };
  };
  for (const b of main.querySelectorAll('[data-u]')) {
    b.onclick = () => {
      const u = d.users.find((x) => x.id === b.dataset.u);
      const me = u.id === S.user.id;
      const s = sheet(`<h2>${esc(u.name)}</h2><form id="uf">${field('name', 'Name', u.name)}${field('phone', 'Phone', u.phone, { type: 'tel' })}
        ${me ? '' : `<label class="f"><span>Role</span><select name="role"><option value="driver" ${u.role === 'driver' ? 'selected' : ''}>Driver</option><option value="boss" ${u.role === 'boss' ? 'selected' : ''}>Boss</option></select></label>`}
        <button class="btn primary block">Save</button></form>
        ${me ? '' : `<div class="btns">${u.active ? '<button class="btn" id="link">New sign-in link</button><button class="btn danger" id="off">Switch off</button>' : '<button class="btn" id="on">Switch back on</button>'}</div>
        <small>Switching someone off signs them out on every phone. Their jobs stay.</small>`}`);
      s.el.querySelector('#uf').onsubmit = async (e) => {
        e.preventDefault();
        const f = e.target;
        try {
          await api('PATCH', `/api/users/${u.id}`, { name: f.elements.name.value.trim(), phone: f.elements.phone.value.trim() || null, ...(me ? {} : { role: f.elements.role.value }) });
          s.close(); await saved(); team();
        } catch (err) { toast(err.message, true); }
      };
      s.el.querySelector('#link')?.addEventListener('click', async () => {
        const out = await confirmSheet('Sign out their old phone too?', 'Choose Yes if the phone was lost or the link went to the wrong person.', { yes: 'Yes, sign out' });
        const r = await api('POST', `/api/users/${u.id}/link`, { sign_out_everywhere: out });
        s.close();
        linkSheet('New sign-in link', r.link, u.name);
      });
      const setActive = async (active) => {
        try { await api('PATCH', `/api/users/${u.id}`, { active }); s.close(); await saved(); team(); } catch (err) { toast(err.message, true); }
      };
      s.el.querySelector('#off')?.addEventListener('click', async () => { if (await confirmSheet(`Switch off ${u.name}?`, 'They are signed out at once and can no longer use the app.', { yes: 'Switch off', danger: true })) setActive(false); });
      s.el.querySelector('#on')?.addEventListener('click', () => setActive(true));
    };
  }
}

// ---------- trucks ----------
async function trucks() {
  const main = screen({ title: guided ? 'Setup: trucks' : 'Trucks', back: guided ? '#/setup/team' : '#/more', nav: false });
  if (needOnline(main)) return;
  const d = await api('GET', '/api/team');
  const kinds = { flatbed: 'Flatbed', 'wheel-lift': 'Wheel-lift', heavy: 'Heavy wrecker', other: 'Other' };
  main.innerHTML = `<button class="btn primary block" id="add">+ Add a truck</button>
    ${d.plan?.max_trucks ? `<p class="soft mt">Your ${esc(d.plan.name)} plan covers ${d.plan.max_trucks} truck${d.plan.max_trucks === 1 ? '' : 's'}.</p>` : ''}
    <div class="card tight mt">${d.trucks.map((t) => `<button class="row" data-t="${esc(t.id)}"><span style="font-size:22px">🚛</span><div class="grow"><div class="t">${esc(t.name)} ${t.active ? '' : '<span class="badge red">off</span>'}</div><div class="s">${esc([t.plate, kinds[t.kind]].filter(Boolean).join(' · '))}</div></div><span class="chev">›</span></button>`).join('') || '<p class="soft" style="padding:14px">No trucks yet.</p>'}</div>`;
  const edit = (t) => {
    const s = sheet(`<h2>${t ? esc(t.name) : 'Add a truck'}</h2><form id="tf">${field('name', 'Name', t?.name || '', { ph: 'Truck 2' })}${field('plate', 'Plate', t?.plate || '')}
      <label class="f"><span>Kind</span><select name="kind"><option value="">Not set</option>${Object.entries(kinds).map(([k, l]) => `<option value="${k}" ${t?.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <p class="err" id="terr"></p><button class="btn primary block">Save</button>
      ${t ? `<button type="button" class="btn block ${t.active ? 'danger' : ''} mt" id="tog">${t.active ? 'Take off the road' : 'Put back on the road'}</button>` : ''}</form>`);
    s.el.querySelector('#tf').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const body = { name: f.elements.name.value.trim(), plate: f.elements.plate.value.trim() || null, kind: f.elements.kind.value || null };
      try {
        if (t) await api('PATCH', `/api/trucks/${t.id}`, body); else await api('POST', '/api/trucks', body);
        s.close(); await saved(); trucks();
      } catch (err) { s.el.querySelector('#terr').textContent = err.message; }
    };
    s.el.querySelector('#tog')?.addEventListener('click', async () => {
      try { await api('PATCH', `/api/trucks/${t.id}`, { active: !t.active }); s.close(); await saved(); trucks(); } catch (err) { s.el.querySelector('#terr').textContent = err.message; }
    });
  };
  guideBits(main, 'trucks', '#/setup/done');
  main.querySelector('#add').onclick = () => edit(null);
  for (const b of main.querySelectorAll('[data-t]')) b.onclick = () => edit(d.trucks.find((t) => t.id === b.dataset.t));
}

// ---------- yards and pounds ----------
async function places() {
  const main = screen({ title: 'Yards and pounds', back: '#/more', nav: false });
  if (needOnline(main)) return;
  const d = await api('GET', '/api/team');
  main.innerHTML = `<button class="btn primary block" id="add">+ Add a yard or pound</button>
    <p class="soft mt">Each pound gets its own check link. Pound staff open it on their phone, scan the receipt QR code, see if the tow is paid, record their pound fee and release the car. They don't need an account.</p>
    <div class="card tight">${d.places.map((p) => `<button class="row" data-p="${esc(p.id)}"><span style="font-size:22px">${p.kind === 'yard' ? '⌂' : '🚓'}</span><div class="grow"><div class="t">${esc(p.name)} ${p.active ? '' : '<span class="badge red">off</span>'}</div>
      <div class="s">${p.kind === 'yard' ? 'Our yard' : `Pound${p.has_link ? ' · check link on' : ''}`}${p.address ? ' · ' + esc(p.address) : ''}</div></div><span class="chev">›</span></button>`).join('')}</div>`;
  const edit = (p) => {
    const s = sheet(`<h2>${p ? esc(p.name) : 'Add a yard or pound'}</h2><form id="pf">
      <label class="f"><span>Kind</span><select name="kind"><option value="pound" ${p?.kind === 'pound' ? 'selected' : ''}>Pound (police or council)</option><option value="yard" ${p?.kind === 'yard' ? 'selected' : ''}>Our own yard (we charge storage)</option></select></label>
      ${field('name', 'Name', p?.name || '')}${field('address', 'Address', p?.address || '')}${field('phone', 'Phone', p?.phone || '', { type: 'tel' })}
      ${moneyField('fee', "Pound's usual daily fee (optional, a hint for pound staff)", p?.daily_fee_minor ?? null, S.cur)}
      <p class="err" id="perr"></p><button class="btn primary block">Save</button></form>
      ${p && p.kind === 'pound' && p.active ? `<button class="btn block mt" id="link">${p.has_link ? 'Make a new pound link (stops the old one)' : 'Make pound check link'}</button>` : ''}
      ${p ? `<button class="btn block mt ${p.active ? 'danger' : ''}" id="tog">${p.active ? 'Switch off' : 'Switch back on'}</button>` : ''}`);
    s.el.querySelector('#pf').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const body = { kind: f.elements.kind.value, name: f.elements.name.value.trim(), address: f.elements.address.value.trim() || null, phone: f.elements.phone.value.trim() || null, daily_fee_minor: parseMoney(f.elements.fee.value, S.cur) };
      try {
        if (p) await api('PATCH', `/api/places/${p.id}`, body); else await api('POST', '/api/places', body);
        s.close(); await saved(); places();
      } catch (err) { s.el.querySelector('#perr').textContent = err.message; }
    };
    s.el.querySelector('#link')?.addEventListener('click', async () => {
      if (p.has_link && !(await confirmSheet('Make a new link?', 'The old link stops working and pound phones using it are signed out.', { yes: 'Make new link' }))) return;
      const r = await api('POST', `/api/places/${p.id}/link`);
      s.close();
      const ls = sheet(`<h2>Pound check link</h2><p class="soft">Send this to the staff at ${esc(p.name)}. Anyone with it can check receipts and release vehicles held there, so only send it to the pound.</p>
        <div class="card" style="word-break:break-all;font-size:14px">${esc(r.link)}</div>
        <div class="btns"><button class="btn primary" id="sh">Share link</button><button class="btn" id="cp">Copy</button></div>`);
      ls.el.querySelector('#sh').onclick = () => shareLink(r.link, `${p.name}: check Marlon Tow receipts from ${S.company.name} here:`);
      ls.el.querySelector('#cp').onclick = () => copyText(r.link);
      places();
    });
    s.el.querySelector('#tog')?.addEventListener('click', async () => {
      try { await api('PATCH', `/api/places/${p.id}`, { active: !p.active }); s.close(); await saved(); places(); } catch (err) { s.el.querySelector('#perr').textContent = err.message; }
    });
  };
  main.querySelector('#add').onclick = () => edit(null);
  for (const b of main.querySelectorAll('[data-p]')) b.onclick = () => edit(d.places.find((x) => x.id === b.dataset.p));
}

// ---------- plan ----------
async function plan() {
  const main = screen({ title: 'Plan and payment', back: '#/more', nav: !S.locked });
  if (needOnline(main)) return;
  const d = await api('GET', '/api/billing');
  const a = d.access;
  const usd = (c) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(c / 100);
  const mine = d.plans.find((p) => p.id === d.plan_id);
  const stateText = {
    trial: `Free trial until ${fmtDate(Date.parse(a.until + 'T12:00:00Z'), 'UTC')}`,
    paid: `Paid until ${fmtDate(Date.parse(a.until + 'T12:00:00Z'), 'UTC')}`,
    grace: `Payment due. The app pauses after ${fmtDate(Date.parse(a.until + 'T12:00:00Z'), 'UTC')}`,
    locked: 'Paused until the plan is paid',
    off: 'Switched off',
  }[a.state];
  main.innerHTML = `<div class="banner ${a.state === 'paid' || a.state === 'trial' ? 'green' : 'red'}">${esc(stateText)}</div>
    <div class="section-title">Plans (US dollars a month)</div>
    <p class="soft mb0">Every plan has unlimited drivers, unlimited tows and every feature.</p>
    <div class="card tight">${d.plans.map((p) => `<div class="row"><div class="grow"><div class="t">${esc(p.name)} ${p.id === d.plan_id ? '<span class="badge green">your plan</span>' : ''}</div><div class="s">${p.max_trucks ? `Up to ${p.max_trucks} truck${p.max_trucks === 1 ? '' : 's'}` : 'Any number of trucks'} · unlimited drivers, unlimited tows · every feature</div></div><div class="r"><b>${esc(usd(p.price_usd_cents))}</b></div></div>`).join('')}</div>
    <p class="soft">You have ${d.trucks} truck${d.trucks === 1 ? '' : 's'} on the road. To change plan, message Marlon Tow.</p>
    ${d.subscription ? '<div class="card soft">Your monthly PayPal subscription from the Marlon Tow website pays this plan. Each month is added here by itself, so there is nothing to pay in the app.</div>'
    : d.paypal && mine ? `<button class="btn primary block" id="pay">Pay with PayPal</button><p class="soft center mt">${esc(mine.name)} plan, ${esc(usd(mine.price_usd_cents))} a month. Pay with PayPal or a debit or credit card. The app opens as soon as PayPal takes the payment.</p>`
    : '<div class="card soft">Online payment is not switched on yet. Message Marlon Tow to pay.</div>'}
    ${d.support_whatsapp || d.support_email ? `<div class="btns">${d.support_whatsapp ? `<a class="btn" href="https://wa.me/${esc(String(d.support_whatsapp).replace(/\D/g, ''))}" target="_blank" rel="noopener">WhatsApp Marlon Tow</a>` : ''}${d.support_email ? `<a class="btn" href="mailto:${esc(d.support_email)}">Email Marlon Tow</a>` : ''}</div>` : ''}
    ${d.payments.length ? `<div class="section-title">Payments</div><div class="card tight">${d.payments.map((p) => `<div class="row"><div class="grow"><div class="t">${esc(usd(p.amount_cents))}</div><div class="s">${p.months} month${p.months === 1 ? '' : 's'} · ${esc(p.method || '')}</div></div><div class="r s">${esc(fmtDate(p.paid_at, S.tz))}</div></div>`).join('')}</div>` : ''}`;
  const pay = main.querySelector('#pay');
  if (pay) pay.onclick = () => payNow(mine, d.months || [1, 3, 6, 12], usd);
}

function payNow(plan, months, usd) {
  const s = sheet(`<h2>Pay with PayPal</h2><p class="soft">${esc(plan.name)} plan, ${esc(usd(plan.price_usd_cents))} a month. Pick how many months to pay for.</p>
    <div class="btns col">${months.map((n) => `<button class="btn block${n === 1 ? ' primary' : ''}" data-m="${n}">${n} month${n > 1 ? 's' : ''} · ${esc(usd(plan.price_usd_cents * n))}</button>`).join('')}</div>
    <p class="err" id="perr"></p><button class="btn block" data-close>Not now</button>`);
  const buttons = [...s.el.querySelectorAll('[data-m]')];
  for (const b of buttons) {
    b.onclick = async () => {
      if (!navigator.onLine) { s.el.querySelector('#perr').textContent = 'Paying needs signal. Try again when you have signal.'; return; }
      buttons.forEach((x) => { x.disabled = true; });
      b.textContent = 'Opening PayPal…';
      try {
        const r = await api('POST', '/api/billing/paypal/order', { months: Number(b.dataset.m) });
        location.href = r.url;
      } catch (err) {
        buttons.forEach((x) => { x.disabled = false; });
        b.textContent = `${b.dataset.m} month${b.dataset.m === '1' ? '' : 's'} · ${usd(plan.price_usd_cents * Number(b.dataset.m))}`;
        s.el.querySelector('#perr').textContent = err.message;
      }
    };
  }
}

/** Back from PayPal's page: take the payment and open the app. Returns true when it handled a return. */
export async function paypalReturn() {
  const q = new URLSearchParams(location.search);
  const state = q.get('paypal');
  if (!state) return false;
  history.replaceState(null, '', '/app' + (location.hash || ''));
  if (state !== 'done' || !q.get('token')) { toast('Payment cancelled. Nothing was charged.'); return true; }
  const token = q.get('token');
  // Keep the payment to finish later if the signal drops right here.
  try { localStorage.setItem('mt-paypal-order', token); } catch { /* private mode */ }
  return finishPaypal(token);
}

/** Finish a PayPal payment the boss already made (also after the signal comes back). */
export async function finishPaypal(token = null) {
  try { token = token || localStorage.getItem('mt-paypal-order'); } catch { /* private mode */ }
  if (!token) return false;
  try {
    const r = await api('POST', '/api/billing/paypal/capture', { order_id: token });
    try { localStorage.removeItem('mt-paypal-order'); } catch { /* ignore */ }
    await S.refreshMe?.();
    if (S.me?.access?.usable) S.locked = null;
    toast(`Paid, thank you. Your plan is paid until ${fmtDate(Date.parse(r.paid_until + 'T12:00:00Z'), 'UTC')}.`);
  } catch (e) {
    if (e.status === 0) { toast('Your PayPal payment is done. It shows here as soon as you have signal.', true); return true; }
    if (e.status !== 409) { try { localStorage.removeItem('mt-paypal-order'); } catch { /* ignore */ } }
    toast(e.message, true);
  }
  return true;
}

// ---------- my login ----------
async function account() {
  const main = screen({ title: 'My login', back: '#/more', nav: !S.locked });
  main.innerHTML = `<div class="card"><dl class="kv"><dt>Name</dt><dd>${esc(S.user.name)}</dd><dt>Role</dt><dd>${S.boss ? 'Boss' : 'Driver'}</dd><dt>Email</dt><dd>${esc(S.user.email || 'Not set')}</dd><dt>Company</dt><dd>${esc(S.company.name)}</dd></dl></div>
    <div class="section-title">${S.user.email ? 'Change password' : 'Add an email and password'}</div>
    <form class="card" id="pf">
      ${S.user.email ? field('current', 'Current password', '', { type: 'password', extra: 'autocomplete="current-password"' }) : `${field('email', 'Email', '', { type: 'email', extra: 'autocomplete="email"' })}<small>So you can log in on another phone. Drivers can skip this.</small>`}
      ${field('password', 'New password (8 or more characters)', '', { type: 'password', extra: 'autocomplete="new-password"' })}
      <p class="err" id="err"></p><button class="btn primary block">Save</button></form>
    <button class="btn block danger" id="out">Log out of this phone</button>`;
  main.querySelector('#pf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('POST', '/api/me/password', { current: f.elements.current?.value, email: f.elements.email?.value.trim(), password: f.elements.password.value });
      toast('Saved');
      await S.refreshMe();
      account();
    } catch (err) { main.querySelector('#err').textContent = err.message; }
  };
  main.querySelector('#out').onclick = async () => {
    const st = await S.off.status();
    const warn = st.pending ? `${st.pending} change${st.pending === 1 ? ' is' : 's are'} still waiting on this phone and will be lost. Get signal first if you can.` : 'You will need your email and password, or a new link from your boss, to come back.';
    if (!(await confirmSheet('Log out?', warn, { yes: 'Log out', danger: !!st.pending }))) return;
    try { await api('POST', '/api/auth/logout', {}); } catch { /* offline: still clear the phone */ }
    await db.clear();
    location.href = '/';
  };
}

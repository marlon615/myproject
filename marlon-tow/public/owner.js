// Marlon's private owner dashboard: every wrecker company, its plan and payments, trials, switch on or off.
import { api, esc, toast, sheet, confirmSheet, fmtDate, fmtWhen, ago, copyText } from './common.js';

const TZ = 'America/Jamaica';
const usd = (c) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format((c || 0) / 100);
const day = (d) => (d ? fmtDate(Date.parse(d + 'T12:00:00Z'), 'UTC') : '');
const main = () => document.getElementById('main');
const ACCESS = { paid: ['Paid', 'green'], trial: ['Trial', 'blue'], grace: ['Due', 'amber'], locked: ['Paused, unpaid', 'red'], off: ['Switched off', 'red'] };
let data = null;
let filter = 'all';

function loginForm(msg = '') {
  document.getElementById('logout').classList.add('hidden');
  main().innerHTML = `<div class="card" style="max-width:420px;margin:30px auto"><h2>Owner login</h2><p class="soft">Only for Marlon. Enter your owner key.</p>
    <form id="lf"><label class="f"><span>Owner key</span><input name="key" type="password" autocomplete="current-password"></label><p class="err">${esc(msg)}</p><button class="btn primary block">Log in</button></form></div>`;
  main().querySelector('#lf').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/owner/login', { key: e.target.elements.key.value }); load(); } catch (err) { loginForm(err.message); }
  };
}

function stat(k, v, d = '', cls = '') {
  return `<div class="stat ${cls}"><div class="k">${esc(k)}</div><div class="v num">${v}</div><div class="d">${esc(d)}</div></div>`;
}

async function load() {
  try {
    data = await api('GET', '/api/owner/overview');
  } catch (e) {
    if (e.status === 401) return loginForm();
    main().innerHTML = `<p class="err">${esc(e.message)}</p>`;
    return;
  }
  document.getElementById('logout').classList.remove('hidden');
  draw();
}

// ---------- PayPal (set up the FullChair way) ----------
function paypalCard() {
  const p = data.paypal || { connected: false };
  if (p.connected) {
    return `<div class="card" id="ppcard"><h3>PayPal keys</h3><p><span class="badge green">Connected</span> ${p.mode === 'sandbox' ? '<span class="badge amber">Sandbox (test money)</span>' : 'Live'} · Client ID ending ${esc(p.client_id_end)}</p>
      <p class="soft">Bosses tap Pay with PayPal on their plan page. Once PayPal takes the money, their app opens by itself and the payment shows here.</p>
      ${p.from === 'dashboard' ? '<button class="btn danger" id="ppoff">Disconnect PayPal</button>' : '<p class="soft">Set as Worker secrets.</p>'}</div>`;
  }
  return `<div class="card" id="ppcard"><h3>PayPal keys</h3><div class="banner amber">PayPal is not connected yet, so companies see "message Marlon Tow to pay".</div>
    <p class="soft">In PayPal Developer, open your app (Live), copy the Client ID and the Secret, and paste them here. Marlon Tow checks them with PayPal before saving. The Secret is kept locked.</p>
    <form id="ppf"><label class="f"><span>Client ID</span><input name="client_id" autocomplete="off" spellcheck="false"></label>
      <label class="f"><span>Secret</span><input name="secret" type="password" autocomplete="off" spellcheck="false"></label>
      <label class="f"><span>Which keys</span><select name="mode"><option value="live">Live (real money)</option><option value="sandbox">Sandbox (test money)</option></select></label>
      <p class="err" id="pperr"></p><button class="btn primary block">Save PayPal keys</button></form></div>`;
}

function wirePaypal() {
  const f = main().querySelector('#ppf');
  if (f) {
    f.onsubmit = async (e) => {
      e.preventDefault();
      const btn = f.querySelector('button');
      btn.disabled = true; btn.textContent = 'Checking with PayPal…';
      try {
        const r = await api('POST', '/api/owner/paypal', { client_id: f.elements.client_id.value.trim(), secret: f.elements.secret.value.trim(), mode: f.elements.mode.value });
        data.paypal = r.paypal;
        toast('PayPal connected');
        draw();
      } catch (err) {
        btn.disabled = false; btn.textContent = 'Save PayPal keys';
        f.querySelector('#pperr').textContent = err.message;
      }
    };
  }
  const off = main().querySelector('#ppoff');
  if (off) {
    off.onclick = async () => {
      if (!(await confirmSheet('Disconnect PayPal?', 'Bosses will be told to message Marlon Tow to pay until you paste the keys again.', { yes: 'Disconnect', danger: true }))) return;
      try { data.paypal = (await api('DELETE', '/api/owner/paypal')).paypal; draw(); } catch (err) { toast(err.message, true); }
    };
  }
}

function draw() {
  const t = data.totals;
  const list = data.companies.filter((c) => filter === 'all' || (filter === 'overdue' ? ['grace', 'locked'].includes(c.access) : c.access === filter));
  main().innerHTML = `
    <div class="stats six">
      ${stat('Companies', t.companies)}${stat('Paying', t.paying, '', 'money')}${stat('On trial', t.trial)}
      ${stat('Overdue', t.overdue, '', t.overdue ? 'owed' : '')}${stat('Monthly plans', esc(usd(t.monthly_cents)), 'from paying companies', 'money')}${stat('Collected this month', esc(usd(t.collected_month_cents)), `all time ${usd(t.collected_all_cents)}`, 'money')}
    </div>
    ${paypalCard()}
    <div class="chips">${[['all', 'All'], ['paid', 'Paying'], ['trial', 'Trial'], ['overdue', 'Overdue'], ['off', 'Off']].map(([k, l]) => `<button class="chip ${k === filter ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
    <div class="card tight" style="overflow-x:auto"><table class="tbl"><thead><tr><th>Company</th><th>Country</th><th>Plan</th><th>Status</th><th>Trucks</th><th>Jobs 30d</th><th>Paid to you</th><th>Last used</th></tr></thead><tbody>
      ${list.map((c) => `<tr class="click" data-c="${esc(c.id)}"><td><b>${esc(c.name)}</b><br><small>${esc(c.email || '')}</small></td><td>${esc(c.country_name)}<br><small>${esc(c.currency)}</small></td>
        <td>${esc(c.plan_name)}<br><small>${esc(usd(c.plan_price_cents))}/mo</small></td>
        <td><span class="badge ${ACCESS[c.access][1]}">${ACCESS[c.access][0]}</span><br><small>${c.until ? (c.access === 'locked' ? 'since ' : 'until ') + esc(day(c.until)) : ''}</small></td>
        <td>${c.trucks}</td><td>${c.jobs_30d}</td><td>${esc(usd(c.paid_total_cents))}</td><td><small>${esc(ago(c.last_active_at))}</small></td></tr>`).join('') || '<tr><td colspan="8" class="soft">No companies here yet.</td></tr>'}
    </tbody></table></div>
    <div class="section-title">Plans</div>
    <div class="card tight">${data.plans.map((p) => `<button class="row" data-p="${esc(p.id)}"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${p.max_trucks ? `Up to ${p.max_trucks} trucks` : 'Any number of trucks'}</div></div><b>${esc(usd(p.price_usd_cents))}/mo</b><span class="chev">›</span></button>`).join('')}</div>
    <p class="foot">Marlon Tow · M. D. Williams Enterprise · times in Jamaica time</p>`;
  wirePaypal();
  for (const b of main().querySelectorAll('[data-f]')) b.onclick = () => { filter = b.dataset.f; draw(); };
  for (const r of main().querySelectorAll('[data-c]')) r.onclick = () => companySheet(r.dataset.c);
  for (const r of main().querySelectorAll('[data-p]')) r.onclick = () => planSheet(data.plans.find((p) => p.id === r.dataset.p));
}

async function companySheet(id) {
  const d = await api('GET', `/api/owner/companies/${id}`);
  const c = d.company;
  const plan = data.plans.find((p) => p.id === c.plan_id);
  const s = sheet(`<h2>${esc(c.name)}</h2>
    <p><span class="badge ${ACCESS[c.access.state][1]}">${ACCESS[c.access.state][0]}</span> ${c.access.until ? `<small>${c.access.state === 'locked' ? 'since' : 'until'} ${esc(day(c.access.until))}</small>` : ''}</p>
    <dl class="kv"><dt>Country</dt><dd>${esc(c.country_name || c.country)} · ${esc(c.currency)}</dd><dt>Email</dt><dd>${esc(c.email || '')}</dd><dt>Phone</dt><dd>${esc(c.phone || '')}</dd>
      <dt>Joined</dt><dd>${esc(fmtDate(c.created_at, TZ))}</dd><dt>Trial ends</dt><dd>${esc(day(c.trial_ends))}</dd><dt>Paid until</dt><dd>${esc(day(c.paid_until) || 'Never paid')}</dd>
      <dt>Jobs</dt><dd>${d.jobs.total} (${d.jobs.held} held now)</dd><dt>Trucks</dt><dd>${d.trucks.filter((t) => t.active).length}</dd></dl>
    <div class="section-title">Record a plan payment</div>
    <form id="mp" class="card"><div class="two"><label class="f"><span>Months</span><input name="months" inputmode="numeric" value="1"></label><label class="f"><span>Amount (USD)</span><input name="amount" inputmode="decimal" value="${((plan?.price_usd_cents || 0) / 100).toFixed(2)}"></label></div>
      <div class="two"><label class="f"><span>How</span><select name="method"><option value="paypal">PayPal</option><option value="bank">Bank</option><option value="cash">Cash</option><option value="other">Other</option></select></label><label class="f"><span>Note</span><input name="note" placeholder="PayPal transaction id"></label></div>
      <button class="btn green block">Mark paid</button></form>
    <div class="two"><label class="f"><span>Plan</span><select id="plan">${data.plans.map((p) => `<option value="${p.id}" ${p.id === c.plan_id ? 'selected' : ''}>${esc(p.name)} · ${esc(usd(p.price_usd_cents))}</option>`).join('')}</select></label>
      <label class="f"><span>Add trial days</span><div class="inline"><input id="days" inputmode="numeric" value="7"><button class="btn small" id="trial">Add</button></div></label></div>
    ${d.payments.length ? `<div class="section-title">Payments</div><div class="card tight">${d.payments.map((p) => `<div class="row"><div class="grow"><div class="t">${esc(usd(p.amount_cents))} · ${p.months} month${p.months === 1 ? '' : 's'}</div><div class="s">${esc(p.method)} · ${esc(fmtWhen(p.paid_at, TZ))}${p.note ? ' · ' + esc(p.note) : ''}</div></div><button class="btn small danger" data-undo="${esc(p.id)}">Undo</button></div>`).join('')}</div>` : ''}
    <div class="section-title">People</div>
    <div class="card tight">${d.users.map((u) => `<div class="row"><div class="grow"><div class="t">${esc(u.name)} <span class="badge">${u.role}</span> ${u.active ? '' : '<span class="badge red">off</span>'}</div><div class="s">${esc(u.email || 'link sign-in')} · last used ${esc(ago(u.last_seen_at))}</div></div>${u.role === 'boss' && u.email ? `<button class="btn small" data-reset="${esc(u.id)}">New password</button>` : ''}</div>`).join('')}</div>
    <button class="btn block mt ${c.status === 'off' ? 'green' : 'danger'}" id="status">${c.status === 'off' ? 'Switch this company back on' : 'Switch this company off'}</button>`);
  const refresh = async () => { s.close(); await load(); companySheet(id); };
  s.el.querySelector('#mp').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const r = await api('POST', `/api/owner/companies/${id}/paid`, { months: Number(f.elements.months.value), amount_cents: Math.round(Number(f.elements.amount.value) * 100), method: f.elements.method.value, note: f.elements.note.value.trim() || null });
      toast(`Paid until ${day(r.paid_until)}`);
      refresh();
    } catch (err) { toast(err.message, true); }
  };
  s.el.querySelector('#plan').onchange = async (e) => { await api('POST', `/api/owner/companies/${id}/plan`, { plan_id: e.target.value }); toast('Plan changed'); refresh(); };
  s.el.querySelector('#trial').onclick = async () => {
    try { const r = await api('POST', `/api/owner/companies/${id}/trial`, { days: Number(s.el.querySelector('#days').value) }); toast(`Trial now ends ${day(r.trial_ends)}`); refresh(); } catch (err) { toast(err.message, true); }
  };
  for (const b of s.el.querySelectorAll('[data-undo]')) {
    b.onclick = async () => { if (await confirmSheet('Undo this payment?', 'Paid-until goes back by those months.', { yes: 'Undo', danger: true })) { await api('DELETE', `/api/owner/payments/${b.dataset.undo}`); refresh(); } };
  }
  for (const b of s.el.querySelectorAll('[data-reset]')) {
    b.onclick = async () => {
      if (!(await confirmSheet('Make a new password?', 'Their old password stops working and they are signed out. You give them the new one yourself.', { yes: 'Make password' }))) return;
      const r = await api('POST', `/api/owner/companies/${id}/reset-password`, { user_id: b.dataset.reset });
      const x = sheet(`<h2>New password</h2><p class="soft">For ${esc(r.email)}. Shown once. Ask them to change it in My login.</p><div class="card center" style="font-size:24px;font-weight:800;letter-spacing:2px">${esc(r.temp_password)}</div><button class="btn block" id="cp">Copy</button>`);
      x.el.querySelector('#cp').onclick = () => copyText(r.temp_password);
    };
  }
  s.el.querySelector('#status').onclick = async () => {
    const off = c.status !== 'off';
    if (off && !(await confirmSheet(`Switch ${c.name} off?`, 'Their app and pound links stop working until you switch them back on. Nothing is deleted.', { yes: 'Switch off', danger: true }))) return;
    await api('POST', `/api/owner/companies/${id}/status`, { status: off ? 'off' : 'active' });
    refresh();
  };
}

function planSheet(p) {
  const s = sheet(`<h2>${esc(p.name)} plan</h2><form id="pf"><label class="f"><span>Name</span><input name="name" value="${esc(p.name)}"></label>
    <div class="two"><label class="f"><span>Price a month (USD)</span><input name="price" inputmode="decimal" value="${(p.price_usd_cents / 100).toFixed(2)}"></label>
    <label class="f"><span>Trucks (empty = no limit)</span><input name="max" inputmode="numeric" value="${p.max_trucks ?? ''}"></label></div>
    <p class="soft">New prices show to companies at once. Payments already recorded don't change.</p><button class="btn primary block">Save plan</button></form>`);
  s.el.querySelector('#pf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('PATCH', `/api/owner/plans/${p.id}`, { name: f.elements.name.value.trim(), price_usd_cents: Math.round(Number(f.elements.price.value) * 100), max_trucks: f.elements.max.value.trim() ? Number(f.elements.max.value) : null });
      s.close(); toast('Plan saved'); load();
    } catch (err) { toast(err.message, true); }
  };
}

document.getElementById('logout').onclick = async () => { await api('POST', '/api/owner/logout', {}); loginForm(); };
load();

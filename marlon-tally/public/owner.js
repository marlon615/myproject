// Marlon's private owner dashboard: every store, who has paid, prices, and the Power Dashboard for chains of 5+ stores.
import { api, $, $$, esc, toast, sheet, confirmSheet, copyText, registerSw } from './common.js';
import { APP_NAME, formatMoney, parseMoney, moneyInput, fmtDate } from './shared/core.js';

const app = $('#app');
const usd = (c) => formatMoney(c, 'USD');

async function start() {
  registerSw();
  let ov;
  try { ov = await api('GET', '/api/owner/overview'); } catch (e) { if (e.status === 401) return login(); app.innerHTML = `<div class="wrap"><h1>No connection</h1><p>${esc(e.message)}</p></div>`; return; }
  draw(ov);
}
function login() {
  app.innerHTML = `<div class="wrap" style="max-width:420px;padding-top:60px"><h1>${esc(APP_NAME)} owner</h1>
    <form id="f" class="card"><label class="f"><span>Owner key</span><input name="key" type="password" required autocomplete="current-password"></label><button class="btn primary" style="width:100%">Open</button></form></div>`;
  $('#f').onsubmit = async (e) => { e.preventDefault(); try { await api('POST', '/api/owner/login', Object.fromEntries(new FormData(e.target))); start(); } catch (er) { toast(er.message, true); } };
}

function draw(ov) {
  const p = ov.prices;
  app.innerHTML = `<div class="top wide"><div class="in"><div class="brand"><span class="dot">✓</span>${esc(APP_NAME)} owner</div><div class="title"></div><button class="btn" id="out" style="padding:8px 12px">Log out</button></div></div>
  <div class="wrap wide">
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px">
      ${tile('Stores', ov.totals.stores)}${tile('Paying now', ov.totals.paying)}${tile('Monthly income', usd(ov.totals.monthly))}${tile('Power Dashboards', ov.chains.length)}</div>
    <h2 style="margin-top:18px">Stores</h2>
    <input id="q" placeholder="Search store or email" style="width:100%;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text);font-size:16px;margin-bottom:8px">
    <div id="stores"></div>
    <h2 style="margin-top:18px">Power Dashboards (chains of ${p.power_min_stores} or more stores)</h2>
    <p class="soft">Not sold on the website. Each store subscribes as normal; you make the chain here and link its stores. It switches on at ${p.power_min_stores} linked stores.</p>
    ${ov.chains.map((c) => `<div class="card"><b>${esc(c.name)}</b><div class="soft">${c.stores} stores linked · login ${esc(c.login_email || '')}${c.stores < p.power_min_stores ? ` · <span style="color:var(--amber)">needs ${p.power_min_stores - c.stores} more to switch on</span>` : ' · <span style="color:var(--green)">on</span>'}</div></div>`).join('') || '<p class="soft">None yet.</p>'}
    <button class="btn" id="chain">Make a Power Dashboard</button>
    <div class="card" id="paypal" style="margin-top:18px"><h3>PayPal</h3><p class="soft">Loading…</p></div>
    <form class="card" id="pf" style="margin-top:18px"><h3>Prices (USD, no trial, no discounts)</h3>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <label class="f"><span>Store package a month</span><input name="store_monthly" inputmode="decimal" value="${esc(moneyInput(p.store_monthly, 'USD'))}"></label>
      <label class="f"><span>Counting links included</span><input name="links_included" inputmode="numeric" value="${p.links_included}"></label>
      <label class="f"><span>Extra link a month</span><input name="extra_link_monthly" inputmode="decimal" value="${esc(moneyInput(p.extra_link_monthly, 'USD'))}"></label>
      <label class="f"><span>Stores for a Power Dashboard</span><input name="power_min_stores" inputmode="numeric" value="${p.power_min_stores}"></label></div>
      <button class="btn primary">Save prices</button></form>
  </div>`;
  paypalCard();
  const list = (q = '') => {
    const f = ov.stores.filter((s) => !q || `${s.name} ${s.boss_email} ${s.boss_name}`.toLowerCase().includes(q));
    $('#stores').innerHTML = f.map((s) => `<div class="card" data-id="${esc(s.id)}" style="cursor:pointer"><div style="display:flex;justify-content:space-between;gap:10px"><b>${esc(s.name)}</b>
      <span style="color:${s.access === 'paid' ? 'var(--green)' : 'var(--amber)'}">${esc(s.access)}</span></div>
      <div class="soft">${esc(s.boss_name || '')} · ${esc(s.boss_email || '')}${s.paid_until ? ` · paid until ${esc(s.paid_until)}` : ''} · ${s.counters}/${s.links} links · ${s.products} product${s.products === 1 ? "" : "s"} · ${s.counts} stock take${s.counts === 1 ? "" : "s"} · ${usd(s.monthly)}/mo${s.chain_name ? ` · chain: ${esc(s.chain_name)}` : ''}</div></div>`).join('') || '<p class="soft">No stores yet.</p>';
    $$('#stores [data-id]').forEach((d) => { d.onclick = () => store(ov, ov.stores.find((s) => s.id === d.dataset.id)); });
  };
  list();
  $('#q').oninput = (e) => list(e.target.value.trim().toLowerCase());
  $('#out').onclick = async () => { await api('POST', '/api/owner/logout').catch(() => {}); location.reload(); };
  $('#pf').onsubmit = async (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await api('PUT', '/api/owner/prices', { store_monthly: parseMoney(f.store_monthly), extra_link_monthly: parseMoney(f.extra_link_monthly), links_included: Number(f.links_included), power_min_stores: Number(f.power_min_stores) }); toast('Prices saved'); start(); } catch (er) { toast(er.message, true); }
  };
  $('#chain').onclick = () => {
    const s = sheet(`<h2>Make a Power Dashboard</h2><form id="cf"><label class="f"><span>Chain name</span><input name="name" required></label>
      <label class="f"><span>Chain boss's name</span><input name="boss_name" required></label><label class="f"><span>Their login email</span><input name="email" type="email" required></label>
      <label class="f"><span>A starting password for them</span><input name="password" minlength="8" required></label><button class="btn primary" style="width:100%">Make it</button></form>`);
    $('#cf', s.el).onsubmit = async (e) => { e.preventDefault(); try { await api('POST', '/api/owner/chains', Object.fromEntries(new FormData(e.target))); s.close(); toast('Made. Now link its stores.'); start(); } catch (er) { toast(er.message, true); } };
  };
}
// ---------- PayPal keys: boss payments switch the store on by themselves ----------
async function paypalCard() {
  const box = $('#paypal');
  let r;
  try { r = await api('GET', '/api/owner/paypal'); } catch (e) { box.innerHTML = `<h3>PayPal</h3><p class="soft">${esc(e.message)}</p>`; return; }
  const p = r.paypal;
  if (p.connected) {
    box.innerHTML = `<h3>PayPal</h3><p><span style="color:var(--green)">Connected</span> · ${p.mode === 'live' ? 'Live' : 'Sandbox (test money)'} · Client ID ending ${esc(p.client_id_end)}</p>
      <p class="soft">Store bosses see "Pay with PayPal". Each payment adds its months and switches the store on by itself, and shows under the store's Payments.</p>
      ${p.from === 'secrets' ? '<p class="soft">These keys come from Worker secrets.</p>' : '<button class="btn danger" id="ppoff">Disconnect PayPal</button>'}`;
    $('#ppoff')?.addEventListener('click', async () => {
      if (!(await confirmSheet('Disconnect PayPal?', 'Bosses stop seeing "Pay with PayPal" until you connect it again. Payments already made stay.', { yes: 'Disconnect', danger: true }))) return;
      try { await api('DELETE', '/api/owner/paypal'); toast('PayPal disconnected'); paypalCard(); } catch (er) { toast(er.message, true); }
    });
    return;
  }
  box.innerHTML = `<h3>PayPal keys</h3><p class="soft">Not connected. In PayPal's developer dashboard (developer.paypal.com), open Apps &amp; Credentials, pick Live, open your app (or make one), and copy its Client ID and Secret here.</p>
    <form id="ppf"><label class="f"><span>Client ID</span><input name="client_id" required autocomplete="off" spellcheck="false"></label>
      <label class="f"><span>Secret</span><input name="secret" type="password" required autocomplete="off" spellcheck="false"></label>
      <label class="f"><span>Mode</span><select name="mode"><option value="live">Live (real money)</option><option value="sandbox">Sandbox (test money)</option></select></label>
      <button class="btn primary" style="width:100%">Connect PayPal</button></form>`;
  $('#ppf').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true; btn.textContent = 'Checking with PayPal…';
    try { await api('POST', '/api/owner/paypal', Object.fromEntries(new FormData(e.target))); toast('PayPal connected'); paypalCard(); }
    catch (er) { toast(er.message, true); btn.disabled = false; btn.textContent = 'Connect PayPal'; }
  };
}

function tile(label, value) { return `<div class="card" style="margin:0"><div class="soft">${esc(label)}</div><div style="font-size:24px;font-weight:800">${esc(String(value))}</div></div>`; }

async function store(ov, s) {
  const { payments } = await api('GET', `/api/owner/stores/${s.id}/payments`).catch(() => ({ payments: [] }));
  const sh = sheet(`<h2>${esc(s.name)}</h2><p class="soft">${esc(s.boss_email || '')} · signed up ${esc(fmtDate(s.created_at))}</p>
    <form id="mp"><h3>Mark a payment</h3><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <label class="f"><span>Months paid</span><input name="months" inputmode="numeric" value="1"></label><label class="f"><span>Note</span><input name="note" placeholder="PayPal"></label></div>
      <button class="btn primary">Mark paid and switch on</button></form>
    <label class="f"><span>Extra counting links (${usd(ov.prices.extra_link_monthly)} a month each)</span><input id="xl" inputmode="numeric" value="${s.extra_links}"></label>
    <label class="f"><span>Power Dashboard</span><select id="ch"><option value="">Not in a chain</option>${ov.chains.map((c) => `<option value="${esc(c.id)}" ${s.chain_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <div class="btns"><button class="btn" id="sv">Save</button>${s.access === 'off' ? '<button class="btn" id="on">Switch on</button>' : '<button class="btn danger" id="off">Switch off</button>'}<button class="btn" id="rs">Reset boss password</button></div>
    <h3>Payments</h3>${payments.map((x) => `<div class="soft">${esc(fmtDate(x.created_at))} · ${x.months} month${x.months > 1 ? 's' : ''} · ${usd(x.amount)}${x.note ? ' · ' + esc(x.note) : ''}</div>`).join('') || '<p class="soft">None yet.</p>'}`);
  const done = () => { sh.close(); start(); };
  $('#mp', sh.el).onsubmit = async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); try { await api('PATCH', `/api/owner/stores/${s.id}`, { months: Number(f.months), note: f.note, status: 'active' }); toast('Marked paid'); done(); } catch (er) { toast(er.message, true); } };
  $('#sv', sh.el).onclick = async () => {
    try {
      await api('PATCH', `/api/owner/stores/${s.id}`, { extra_links: Number($('#xl', sh.el).value) });
      const ch = $('#ch', sh.el).value;
      if (ch !== (s.chain_id || '')) await api('POST', `/api/owner/chains/${ch || s.chain_id}/stores`, { store_id: s.id, unlink: !ch });
      toast('Saved'); done();
    } catch (er) { toast(er.message, true); }
  };
  $('#off', sh.el)?.addEventListener('click', async () => { if (await confirmSheet('Switch this store off?', 'Their team cannot count until you switch it back on.', { yes: 'Switch off', danger: true })) { await api('PATCH', `/api/owner/stores/${s.id}`, { status: 'off' }); done(); } });
  $('#on', sh.el)?.addEventListener('click', async () => { await api('PATCH', `/api/owner/stores/${s.id}`, { status: 'active' }); done(); });
  $('#rs', sh.el).onclick = async () => {
    if (!(await confirmSheet('Reset the boss password?', 'Their old password stops working. You get a new one to pass on.', { yes: 'Reset' }))) return;
    const r = await api('POST', `/api/owner/stores/${s.id}/reset`).catch((er) => toast(er.message, true));
    if (r) { const x = sheet(`<h2>New password</h2><p>${esc(r.email)}</p><p style="font-size:22px;font-family:monospace">${esc(r.password)}</p><button class="btn" id="cp">Copy</button><button class="btn" data-close>Done</button>`); $('#cp', x.el).onclick = () => copyText(r.password); }
  };
}

start();

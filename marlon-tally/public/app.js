// The boss dashboard: the stock take as it happens, the check after it (recounts, reasons, shelf photos), approve,
// the report for the accountant, products and cost prices, the counting team, and the store's settings.
import { api, $, $$, esc, toast, sheet, confirmSheet, copyText, shareLink, shareFile, qrSvg, registerSw, ago } from './common.js';
import { APP_NAME, formatMoney, parseMoney, moneyInput, LOSS_REASONS, METHODS, fmtDate } from './shared/core.js';
import { say, hush, canSpeak, GUIDE } from './shared/voice.js';

const app = $('#app');
let ME = null;
const money = (c) => formatMoney(c, ME?.store?.currency || 'USD');

async function start() {
  registerSw();
  try { ME = await api('GET', '/api/me'); }
  catch (e) { if (e.status === 401) return login(); return fail(e); }
  if (ME.user.role === 'chain') { location.href = '/power'; return; }
  if (ME.user.role !== 'boss') { location.href = '/count'; return; }
  await paypalReturn();
  window.addEventListener('hashchange', route);
  route();
}
// ---------- paying with PayPal ----------
/** Back from PayPal's page: take the payment and switch the store on. */
async function paypalReturn() {
  const q = new URLSearchParams(location.search);
  const state = q.get('paypal');
  if (!state) return;
  history.replaceState(null, '', '/app' + location.hash);
  if (state !== 'done' || !q.get('token')) { toast('Payment cancelled. Nothing was charged.'); return; }
  app.innerHTML = '<div class="wrap" style="padding-top:60px;text-align:center"><h1>Finishing your payment…</h1><p class="soft">Please wait a moment.</p></div>';
  try {
    const r = await api('POST', '/api/billing/paypal/capture', { order_id: q.get('token') });
    ME = await api('GET', '/api/me');
    toast(`Paid, thank you. Your store is paid until ${r.paid_until}.`);
  } catch (e) { toast(e.message, true); }
}
function payButton(label, cls = 'btn primary') {
  return ME.billing?.paypal ? `<button class="${cls}" data-pay>${esc(label)}</button>` : '';
}
document.addEventListener('click', (e) => { if (e.target.closest?.('[data-pay]')) payNow(); });
function payNow() {
  const m = ME.billing.monthly;
  const s = sheet(`<h2>Pay with PayPal</h2><p class="soft">${money(m)} a month. Pay with your PayPal account or a debit or credit card.</p>
    <div style="display:grid;gap:8px">${[1, 3, 6, 12].map((n) => `<button class="btn${n === 1 ? ' primary' : ''}" data-m="${n}" style="width:100%">${n} month${n > 1 ? 's' : ''} · ${money(m * n)}</button>`).join('')}</div>
    <button class="btn" data-close style="width:100%;margin-top:10px">Not now</button>`);
  const buttons = [...s.el.querySelectorAll('[data-m]')];
  buttons.forEach((b) => {
    b.onclick = async () => {
      buttons.forEach((x) => { x.disabled = true; });
      b.textContent = 'Opening PayPal…';
      try { const r = await api('POST', '/api/billing/paypal/order', { months: Number(b.dataset.m) }); location.href = r.url; }
      catch (e) { toast(e.message, true); s.close(); }
    };
  });
}

function fail(e) {
  app.innerHTML = `<div class="wrap" style="padding-top:60px;text-align:center"><h1>No connection</h1><p class="soft">${esc(e.message)}</p><a class="btn primary" href="/app">Try again</a></div>`;
}

// ---------- log in / sign up ----------
function login(mode = location.hash === '#signup' ? 'signup' : 'login') {
  const su = mode === 'signup';
  app.innerHTML = `<div class="wrap" style="max-width:440px;padding-top:40px">
    <a href="/" class="brand" style="margin-bottom:24px;color:var(--text)"><span class="dot">✓</span>${esc(APP_NAME)}</a>
    <h1>${su ? 'Get your store started' : 'Boss log in'}</h1>
    <p class="soft">${su ? 'One store: your boss dashboard and 5 counting links, $99 a month. You can set up your products before you pay.' : 'Counting team? Open the counting link your boss sent you.'}</p>
    <form id="f" class="card">
      ${su ? '<label class="f"><span>Store name</span><input name="store" required maxlength="80" autocomplete="organization"></label><label class="f"><span>Your name</span><input name="name" required maxlength="60" autocomplete="name"></label>' : ''}
      <label class="f"><span>Email</span><input name="email" type="email" required autocomplete="email"></label>
      <label class="f"><span>Password</span><input name="password" type="password" required minlength="8" autocomplete="${su ? 'new-password' : 'current-password'}">${su ? '<small>At least 8 characters.</small>' : ''}</label>
      <button class="btn primary" style="width:100%">${su ? 'Create my store' : 'Log in'}</button>
    </form>
    <p class="soft" style="text-align:center">${su ? 'Already have a store? <a href="#login" id="sw">Log in</a>' : 'New store? <a href="#signup" id="sw">Get started</a>'}</p></div>`;
  $('#sw').onclick = (e) => { e.preventDefault(); login(su ? 'login' : 'signup'); };
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    if (su) b.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    try { await api('POST', su ? '/api/auth/signup' : '/api/auth/login', b); location.hash = su ? '#/welcome' : ''; location.reload(); }
    catch (err) { toast(err.message, true); }
  };
}

// ---------- frame ----------
const TABS = [['', '📋', 'Stock take'], ['products', '📦', 'Products'], ['team', '👥', 'Team'], ['history', '🗂️', 'Reports'], ['settings', '⚙️', 'Settings']];
function frame(title, body, { back = null } = {}) {
  const h = location.hash.replace(/^#\/?/, '').split('/')[0];
  app.innerHTML = `<div class="top wide"><div class="in">${back ? `<a class="back" href="${back}">‹</a>` : `<div class="brand"><span class="dot">✓</span>${esc(APP_NAME)}</div>`}
    <div class="title">${back ? esc(title) : ''}</div><a class="btn" href="/count" style="padding:8px 12px">📷 Count</a></div></div>
    ${banner()}<div class="wrap wide" id="main">${body}</div>
    <nav class="nav"><div class="in">${TABS.map(([k, ic, label]) => `<a href="#/${k}" class="${h === k ? 'on' : ''}"><span class="ic">${ic}</span>${label}</a>`).join('')}</div></nav>`;
}
function banner() {
  const a = ME.access;
  if (a.state === 'paid') return '';
  const b = ME.billing;
  const pay = b ? payButton('Pay with PayPal') : '';
  const msg = a.state === 'unpaid' ? `Counting starts once your subscription is paid: ${money(b.monthly)} a month. You can set up products now.`
    : a.state === 'due' ? `Your payment was due on ${esc(a.paid_until)}. Please pay so counting doesn't pause.`
    : a.state === 'overdue' ? 'Your payment is overdue, so counting is paused until it is paid.' : 'This store is switched off. Please contact us.';
  return `<div class="wrap wide" style="padding-bottom:0"><div class="card" style="border-color:var(--amber);background:var(--amber-bg)"><p style="margin:0 0 8px">${msg}</p>${pay}${b?.support ? ` <span class="soft">Questions: ${esc(b.support)}</span>` : ''}</div></div>`;
}

function route() {
  hush();
  const [page, id] = location.hash.replace(/^#\/?/, '').split('/');
  const go = { '': home, welcome, count: () => review(id), products, team, history, settings }[page] || home;
  go().catch?.((e) => { toast(e.message, true); });
}

// ---------- the voice guide ----------
async function welcome() {
  const steps = GUIDE(APP_NAME);
  let i = Number(sessionStorage.getItem('mt-guide') || 0);
  const draw = () => {
    const s = steps[i];
    frame('Set-up guide', `<div class="card" style="max-width:640px;margin:0 auto">
      <div class="soft">${i + 1} of ${steps.length}</div><h1>${esc(s.title)}</h1><p style="font-size:18px">${esc(s.text)}</p>
      <div class="btns">${canSpeak() ? '<button class="btn" id="hear">🔊 Hear it</button>' : ''}${i ? '<button class="btn" id="prev">Back</button>' : ''}
      <button class="btn primary" id="next">${i === steps.length - 1 ? 'Finish' : 'Next'}</button></div>
      <p class="mute" style="margin-top:14px"><a href="#/" id="skip">Skip the guide</a></p></div>`, { back: '#/' });
    $('#hear') && ($('#hear').onclick = () => say(s.text));
    $('#prev') && ($('#prev').onclick = () => { i--; sessionStorage.setItem('mt-guide', i); draw(); say(steps[i].text); });
    $('#next').onclick = async () => {
      if (i === steps.length - 1) { sessionStorage.removeItem('mt-guide'); await api('PATCH', '/api/store', { setup_done: true }).catch(() => {}); ME.store.setup_done = true; hush(); location.hash = '#/'; return; }
      i++; sessionStorage.setItem('mt-guide', i); draw(); say(steps[i].text);
    };
    $('#skip').onclick = () => { hush(); sessionStorage.removeItem('mt-guide'); };
  };
  draw();
  say(steps[i].text);
}

// ---------- home: the stock take ----------
async function home() {
  frame('', '<div class="spin">Loading…</div>');
  const [cur, list] = await Promise.all([api('GET', '/api/counts/current').catch(() => ({ count: null })), api('GET', '/api/counts').catch(() => ({ counts: [] }))]);
  const review = list.counts.find((c) => c.status === 'review');
  const open = cur.count;
  const last = list.counts.find((c) => c.status === 'done');
  let body = '';
  if (!ME.store.setup_done) {
    body += `<div class="card" style="border-color:var(--accent)"><h2>Welcome to ${esc(APP_NAME)}</h2><p class="soft">A short spoken guide walks you through set-up, step by step.</p><a class="btn primary" href="#/welcome" id="guide">${canSpeak() ? '🔊 ' : ''}Start the set-up guide</a></div>`;
  }
  if (open) {
    const rep = await api('GET', `/api/counts/${open.id}/report`).catch(() => null);
    body += `<div class="card"><div class="soft">Counting now</div><h1>${esc(open.name)}</h1>
      <div class="stats" style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:12px 0">
        ${tile('Lines added', rep ? rep.people.reduce((a, p) => a + p.lines, 0) : '…')}${tile('Items counted', rep ? rep.totals.items.toLocaleString() : '…')}${tile('Value so far', rep ? money(rep.totals.value) : '…')}</div>
      ${rep?.people?.length ? `<h3>Your team</h3>${rep.people.map((p) => `<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--line)"><span>${esc(p.name)}</span><span class="soft">${p.lines} line${p.lines === 1 ? "" : "s"} · ${p.done_at ? '<b style="color:var(--green)">Finished</b>' : 'counting'}</span></div>`).join('')}` : '<p class="soft">No lines yet. Send your team their counting links from the Team page.</p>'}
      <div class="btns" style="margin-top:14px"><a class="btn" href="#/count/${esc(open.id)}">See it so far</a><button class="btn primary" id="close">Close counting and check</button></div></div>`;
  } else if (review) {
    body += `<div class="card" style="border-color:var(--accent)"><div class="soft">Ready for your check</div><h1>${esc(review.name)}</h1><p class="soft">Counting is closed. Check the lines that need a look, then approve.</p><a class="btn primary" href="#/count/${esc(review.id)}">Check and approve</a></div>`;
  } else {
    body += `<div class="card"><h1>Start a stock take</h1><p class="soft">Your team opens their counting links and starts counting. You see it here as it comes in.</p>
      <button class="btn primary" id="start" ${ME.access.usable ? '' : 'disabled'}>Start a stock take</button></div>`;
  }
  if (last?.totals) {
    const t = last.totals;
    body += `<div class="card"><div class="soft">Last approved: ${esc(last.name)}</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:10px">${tile('Stock value', money(t.value))}${tile('Missing stock', money(t.missing_value), t.missing_value ? 'bad' : '')}${tile('Loss', t.loss_pct + '%')}${tile('Items', t.items.toLocaleString())}</div>
      <div class="btns" style="margin-top:12px"><a class="btn" href="#/count/${esc(last.id)}">Open report</a></div></div>`;
  }
  frame('', body);
  $('#start') && ($('#start').onclick = async () => { try { await api('POST', '/api/counts', {}); toast('Stock take started. Your team can count now.'); home(); } catch (e) { toast(e.message, true); } });
  $('#close') && ($('#close').onclick = async () => {
    if (!(await confirmSheet('Close counting?', 'The counting phones stop adding lines, and you check the results. You can open it again if you need to.', { yes: 'Close and check' }))) return;
    try { await api('POST', `/api/counts/${open.id}/finish`); location.hash = `#/count/${open.id}`; } catch (e) { toast(e.message, true); }
  });
}
function tile(label, value, tone = '') {
  return `<div style="background:var(--card2);border-radius:12px;padding:12px"><div class="soft" style="font-size:13px">${esc(label)}</div><div style="font-size:22px;font-weight:800;${tone === 'bad' ? 'color:var(--red)' : ''}">${esc(String(value))}</div></div>`;
}

// ---------- the check after the count ----------
async function review(id) {
  frame('Stock take', '<div class="spin">Loading…</div>', { back: '#/' });
  const rep = await api('GET', `/api/counts/${id}/report`);
  const tab = sessionStorage.getItem('mt-tab') || (rep.recount.length ? 'check' : 'missing');
  const t = rep.totals;
  const done = rep.count.status === 'done';
  const lists = {
    check: { label: `Needs a look (${rep.recount.length})`, rows: rep.recount },
    missing: { label: `Missing (${rep.missing.length})`, rows: rep.missing },
    all: { label: `All (${rep.rows.length})`, rows: rep.rows },
    reorder: { label: `Reorder (${rep.reorder.length})`, rows: rep.reorder },
  };
  const cur = lists[tab] || lists.missing;
  frame(rep.count.name, `
    <div class="card"><div class="soft">${done ? `Approved ${esc(fmtDate(rep.count.approved_at, ME.store.timezone))}` : rep.count.status === 'open' ? 'Counting is still open' : 'Waiting for your check'}</div>
      <h1>${esc(rep.count.name)}</h1>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:12px 0">
        ${tile('Stock value at cost', money(t.value))}${tile('Missing stock', rep.hasExpected ? money(t.missing_value) : 'No earlier figures', t.missing_value ? 'bad' : '')}
        ${tile('Loss', rep.hasExpected ? t.loss_pct + '%' : '-')}${tile('Items counted', t.items.toLocaleString())}</div>
      ${t.no_cost ? `<p class="soft">${t.no_cost === 1 ? "1 product has" : t.no_cost + " products have"} no cost price yet, so ${t.no_cost === 1 ? "it adds" : "they add"} nothing to the money. <a href="#/products">Add cost prices</a></p>` : ''}
      ${!rep.hasExpected ? '<p class="soft">This is your first count with no till list, so there is nothing to compare with. The next count is checked against this one.</p>' : ''}
      <div class="btns">
        ${rep.count.status === 'open' ? '<button class="btn" id="close">Close counting</button>' : ''}
        ${rep.count.status === 'review' ? '<button class="btn" id="reopen">Open counting again</button>' : ''}
        ${!done ? `<button class="btn primary" id="approve">Approve stock take</button>` : `<button class="btn primary" id="send">Send to accountant</button>`}
        <a class="btn" href="/files/counts/${esc(id)}.pdf" target="_blank" rel="noopener">PDF report</a>
        <a class="btn" href="/files/counts/${esc(id)}.csv">Spreadsheet</a>
      </div></div>
    ${Object.keys(rep.byReason).length ? `<div class="card"><h3>Losses by reason</h3>${Object.entries(rep.byReason).map(([k, v]) => `<div style="display:flex;justify-content:space-between;padding:6px 0"><span>${esc(LOSS_REASONS[k] || 'No reason given yet')}</span><span>${v.units} items · <b style="color:var(--red)">${money(v.value)}</b></span></div>`).join('')}</div>` : ''}
    <div class="chips" style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0">${Object.entries(lists).map(([k, v]) => `<button class="btn ${k === tab ? 'primary' : ''}" data-tab="${k}" style="padding:8px 12px">${esc(v.label)}</button>`).join('')}</div>
    <div class="card" style="padding:0;overflow:auto"><table class="tbl" style="width:100%;border-collapse:collapse">
      <thead><tr><th style="text-align:left;padding:10px">Product</th>${rep.hasExpected ? '<th>Should be</th>' : ''}<th>Counted</th>${rep.hasExpected ? '<th>Diff</th><th>Money</th>' : '<th>Value</th>'}${tab === 'reorder' ? '<th>Order</th>' : ''}</tr></thead>
      <tbody>${cur.rows.map((r) => `<tr data-id="${esc(r.id)}" style="border-top:1px solid var(--line);cursor:pointer">
        <td style="padding:10px"><b>${esc(r.name)}</b>${r.reason ? `<br><small>${esc(LOSS_REASONS[r.reason])}</small>` : ''}${r.not_counted ? '<br><small style="color:var(--amber)">Not counted</small>' : ''}${r.checked ? '<br><small style="color:var(--green)">Checked</small>' : ''}</td>
        ${rep.hasExpected ? `<td style="text-align:center">${r.expected ?? '-'}</td>` : ''}<td style="text-align:center"><b>${r.final}</b></td>
        ${rep.hasExpected ? `<td style="text-align:center;color:${r.diff < 0 ? 'var(--red)' : r.diff > 0 ? 'var(--green)' : 'inherit'}">${r.diff === null ? '-' : r.diff > 0 ? '+' + r.diff : r.diff}</td><td style="text-align:right;padding-right:10px">${r.diff_value === null ? '-' : money(r.diff_value)}</td>` : `<td style="text-align:right;padding-right:10px">${money(r.value)}</td>`}
        ${tab === 'reorder' ? `<td style="text-align:center">${r.order_qty || ''}</td>` : ''}</tr>`).join('') || `<tr><td style="padding:16px" class="soft">Nothing here.</td></tr>`}</tbody></table></div>
    ${rep.people?.length ? `<div class="card"><h3>Who counted</h3>${rep.people.map((p) => `<div style="display:flex;justify-content:space-between;padding:6px 0"><span>${esc(p.name)}</span><span class="soft">${p.lines} line${p.lines === 1 ? "" : "s"} · ${p.items} item${p.items === 1 ? "" : "s"}${p.done_at ? ' · finished' : ''}</span></div>`).join('')}</div>` : ''}`, { back: '#/' });
  $$('[data-tab]').forEach((b) => { b.onclick = () => { sessionStorage.setItem('mt-tab', b.dataset.tab); review(id); }; });
  $$('tr[data-id]').forEach((tr) => { tr.onclick = () => line(id, rep, rep.rows.find((r) => r.id === tr.dataset.id)); });
  $('#close') && ($('#close').onclick = async () => { await api('POST', `/api/counts/${id}/finish`).catch((e) => toast(e.message, true)); review(id); });
  $('#reopen') && ($('#reopen').onclick = async () => { await api('POST', `/api/counts/${id}/reopen`).catch((e) => toast(e.message, true)); review(id); });
  $('#approve') && ($('#approve').onclick = () => approve(id, rep));
  $('#send') && ($('#send').onclick = () => sendAccountant(id, rep));
}

/** One product: every line, who counted it, the shelf photo, and the boss's answer. */
async function line(countId, rep, r) {
  const { lines } = await api('GET', `/api/counts/${countId}/lines?product=${encodeURIComponent(r.id)}`);
  const done = rep.count.status === 'done';
  const s = sheet(`<h2>${esc(r.name)}</h2>
    <p class="soft">${rep.hasExpected ? `Should be ${r.expected ?? '-'} · ` : ''}Counted ${r.counted}${r.checked ? ` · Checked: ${r.final}` : ''}</p>
    <div style="max-height:34vh;overflow:auto">${lines.map((l) => `<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--line);${l.removed ? 'opacity:.45;text-decoration:line-through' : ''}">
      <div style="flex:1"><b style="font-size:20px">${l.qty}</b> <span class="soft">${esc(METHODS[l.method] || l.method)}${l.across && l.deep ? ` · ${l.across} across × ${l.deep} deep` : ''}</span><br><small>${esc(l.who)} · ${esc(fmtDate(l.created_at, ME.store.timezone))}</small></div>
      ${l.photo_id ? `<button class="btn" data-photo="${esc(l.photo_id)}" data-qty="${l.qty}">📷 Photo</button>` : ''}
      ${!done && !l.removed ? `<button class="btn" data-rm="${esc(l.id)}" title="Take this line off">✕</button>` : ''}</div>`).join('') || '<p class="soft">Nobody counted this one.</p>'}</div>
    ${done ? '' : `<label class="f"><span>The right number (after your check)</span><input id="fq" inputmode="numeric" value="${r.checked ? r.final : ''}" placeholder="${r.counted}"></label>
    ${rep.hasExpected && (r.diff ?? 0) < 0 || r.reason ? `<label class="f"><span>Why is it short?</span><select id="rs"><option value="">Pick a reason</option>${Object.entries(LOSS_REASONS).map(([k, v]) => `<option value="${k}" ${r.reason === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>` : ''}
    <label class="f"><span>Note</span><input id="nt" maxlength="200" value="${esc(r.note || '')}"></label>
    <div class="btns"><button class="btn" id="rc">Ask team to count again</button><button class="btn primary" id="sv">Save</button></div>`}
    <button class="btn" data-close style="width:100%;margin-top:8px">Close</button>`);
  s.el.addEventListener('click', async (e) => {
    const ph = e.target.closest('[data-photo]');
    if (ph) return showPhoto(`/api/counts/${countId}/photos/${ph.dataset.photo}`, `${r.name} ${ph.dataset.qty}`);
    const rm = e.target.closest('[data-rm]');
    if (rm) { await api('DELETE', `/api/counts/${countId}/lines/${rm.dataset.rm}`).catch((er) => toast(er.message, true)); s.close(); review(countId); }
  });
  $('#sv', s.el)?.addEventListener('click', async () => {
    const fq = $('#fq', s.el).value.trim();
    const body = { product_id: r.id, final_qty: fq === '' ? null : Number(fq), note: $('#nt', s.el).value };
    if ($('#rs', s.el)) body.reason = $('#rs', s.el).value || null;
    try { await api('POST', `/api/counts/${countId}/decide`, body); s.close(); review(countId); } catch (er) { toast(er.message, true); }
  });
  $('#rc', s.el)?.addEventListener('click', async () => {
    try { await api('POST', `/api/counts/${countId}/decide`, { product_id: r.id, recount: true }); toast('The counting phones will show it to count again'); s.close(); review(countId); } catch (er) { toast(er.message, true); }
  });
}

/** The shelf photo the count came from, with a box on each item the camera saw. Boss only. */
export async function showPhoto(url, title) {
  const s = sheet(`<h2>${esc(title)}</h2><div id="ph" class="soft">Loading photo…</div><button class="btn" data-close style="width:100%;margin-top:10px">Close</button>`);
  try {
    const p = await api('GET', url);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      g.strokeStyle = '#34d399'; g.lineWidth = Math.max(2, c.width / 250);
      (p.boxes || []).forEach((b, i) => { g.strokeRect(b.x * c.width, b.y * c.height, b.w * c.width, b.h * c.height); });
      c.style.cssText = 'width:100%;border-radius:12px';
      $('#ph', s.el).replaceWith(c);
    };
    img.src = p.data;
  } catch (e) { $('#ph', s.el).textContent = e.message; }
}

async function approve(id, rep) {
  const text = rep.recount.length ? `${rep.recount.length} line${rep.recount.length === 1 ? "" : "s"} still need${rep.recount.length === 1 ? "s" : ""} a look. If you approve now, the counted numbers are used for them.` : 'The counted numbers become your stock numbers, and the report is ready for your accountant.';
  if (!(await confirmSheet('Approve this stock take?', text, { yes: 'Approve' }))) return;
  try { await api('POST', `/api/counts/${id}/approve`, { anyway: true }); toast('Approved'); review(id); } catch (e) { toast(e.message, true); }
}

async function sendAccountant(id, rep) {
  try {
    const r = await api('POST', `/api/counts/${id}/share`);
    const subject = `${ME.store.name}: ${rep.count.name}`;
    const text = `Hi,\n\nHere is our stock take report: ${rep.count.name}.\nStock value at cost: ${money(rep.totals.value)}. Missing stock: ${money(rep.totals.missing_value)}.\n\nThe full report, PDF and spreadsheet: ${r.link}\n\nThanks,\n${ME.user.name}`;
    const s = sheet(`<h2>Send to your accountant</h2><p class="soft">This opens your own email or messages with the report link. Nothing is sent until you send it.</p>
      <div class="btns" style="flex-direction:column"><a class="btn primary" href="mailto:${encodeURIComponent(r.accountant || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}">Email ${r.accountant ? esc(r.accountant) : 'my accountant'}</a>
      <button class="btn" id="sh">Share another way</button><button class="btn" id="cp">Copy the link</button></div>
      ${r.accountant ? '' : '<p class="soft">Add your accountant\'s email in Settings and it fills in for you.</p>'}<button class="btn" data-close style="width:100%;margin-top:8px">Close</button>`);
    $('#sh', s.el).onclick = () => shareLink(r.link, `${subject}. Stock take report:`);
    $('#cp', s.el).onclick = () => copyText(r.link);
  } catch (e) { toast(e.message, true); }
}

// ---------- reports ----------
async function history() {
  frame('', '<div class="spin">Loading…</div>');
  const { counts } = await api('GET', '/api/counts');
  frame('', `<h1>Stock take reports</h1>${counts.map((c) => `<a class="card" href="#/count/${esc(c.id)}" style="display:block;color:var(--text)">
    <div style="display:flex;justify-content:space-between;gap:10px"><b>${esc(c.name)}</b><span class="soft">${c.status === 'done' ? 'Approved' : c.status === 'review' ? 'Waiting for your check' : 'Counting'}</span></div>
    <div class="soft">${esc(fmtDate(c.started_at, ME.store.timezone))} · ${c.lines} line${c.lines === 1 ? "" : "s"}${c.totals ? ` · Value ${money(c.totals.value)} · Missing ${money(c.totals.missing_value)} · Loss ${c.totals.loss_pct}%` : ''}</div></a>`).join('') || '<p class="soft">No stock takes yet.</p>'}`);
}

// ---------- products ----------
async function products() {
  frame('', '<div class="spin">Loading…</div>');
  const { products: list } = await api('GET', '/api/products');
  const draw = (q = '') => {
    const f = list.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.barcode || '').includes(q));
    $('#plist').innerHTML = f.slice(0, 300).map((p) => `<tr data-id="${esc(p.id)}" style="border-top:1px solid var(--line);cursor:pointer">
      <td style="padding:10px"><b>${esc(p.name)}</b><br><small>${esc(p.barcode || 'No barcode')}${p.faces.length ? ` · ${p.faces.length} photo${p.faces.length > 1 ? 's' : ''}` : ' · <span style="color:var(--amber)">no photo</span>'}</small></td>
      <td style="text-align:right">${p.unit_cost === null ? '<span style="color:var(--amber)">add</span>' : money(p.unit_cost)}</td><td style="text-align:right">${p.sell_price === null ? '-' : money(p.sell_price)}</td><td style="text-align:center;padding-right:10px">${p.on_hand ?? '-'}</td></tr>`).join('')
      + (f.length > 300 ? `<tr><td class="soft" style="padding:10px">${f.length - 300} more. Search to find them.</td></tr>` : '');
    $$('#plist tr[data-id]').forEach((tr) => { tr.onclick = () => editProduct(list.find((p) => p.id === tr.dataset.id)); });
  };
  const noCost = list.filter((p) => p.unit_cost === null).length, noPhoto = list.filter((p) => !p.faces.length).length;
  frame('', `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><h1 style="flex:1">Products (${list.length})</h1>
      <button class="btn" id="add">Add product</button><button class="btn primary" id="up">Upload till list</button></div>
    ${list.length ? `<p class="soft">${noCost ? `${noCost} without a cost price. ` : ''}${noPhoto ? `${noPhoto} without a photo: set them up on a phone so the camera knows them. ` : ''}Only you see costs and stock numbers.</p>` : '<div class="card"><p>No products yet. Upload your till\'s product list, or set products up on a phone: open the counting app and tap Set up products.</p></div>'}
    <input id="q" placeholder="Search name or barcode" style="width:100%;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text);font-size:16px;margin:8px 0">
    <div class="card" style="padding:0;overflow:auto"><table style="width:100%;border-collapse:collapse"><thead><tr><th style="text-align:left;padding:10px">Product</th><th style="text-align:right">Cost</th><th style="text-align:right">Price</th><th>On hand</th></tr></thead><tbody id="plist"></tbody></table></div>`);
  draw();
  $('#q').oninput = (e) => draw(e.target.value.trim().toLowerCase());
  $('#add').onclick = () => editProduct(null);
  $('#up').onclick = uploadList;
}

function editProduct(p) {
  const cur = ME.store.currency;
  const s = sheet(`<h2>${p ? esc(p.name) : 'Add a product'}</h2>
    ${p?.photo ? `<img src="${esc(p.photo)}" alt="" style="max-height:120px;border-radius:10px;margin-bottom:8px">` : ''}
    <form id="pf">
    <label class="f"><span>Name</span><input name="name" required maxlength="120" value="${esc(p?.name || '')}"></label>
    <label class="f"><span>Barcode</span><input name="barcode" inputmode="numeric" value="${esc(p?.barcode || '')}"></label>
    <div class="two" style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <label class="f"><span>Cost price</span><input name="unit_cost" inputmode="decimal" value="${esc(moneyInput(p?.unit_cost, cur))}"></label>
      <label class="f"><span>Selling price</span><input name="sell_price" inputmode="decimal" value="${esc(moneyInput(p?.sell_price, cur))}"></label>
      <label class="f"><span>On hand now</span><input name="on_hand" inputmode="numeric" value="${p?.on_hand ?? ''}"></label>
      <label class="f"><span>Category</span><input name="category" maxlength="60" value="${esc(p?.category || '')}"></label>
      <label class="f"><span>Reorder when at or below</span><input name="reorder_level" inputmode="numeric" value="${p?.reorder_level ?? ''}"></label>
      <label class="f"><span>Order up to</span><input name="reorder_to" inputmode="numeric" value="${p?.reorder_to ?? ''}"></label>
    </div>
    <div class="btns">${p ? '<button type="button" class="btn danger" id="del">Remove</button>' : ''}<button class="btn primary">Save</button></div></form>`);
  $('#pf', s.el).onsubmit = async (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    for (const k of ['unit_cost', 'sell_price']) { b[k] = b[k].trim() === '' ? null : parseMoney(b[k]); if (Number.isNaN(b[k])) return toast('Prices must be numbers', true); }
    try { if (p) await api('PATCH', `/api/products/${p.id}`, b); else await api('POST', '/api/products', b); s.close(); products(); } catch (er) { toast(er.message, true); }
  };
  $('#del', s.el)?.addEventListener('click', async () => {
    if (!(await confirmSheet('Remove this product?', 'It comes off the product list. Past reports keep it.', { yes: 'Remove', danger: true }))) return;
    await api('DELETE', `/api/products/${p.id}`).catch((er) => toast(er.message, true)); s.close(); products();
  });
}

async function uploadList() {
  const s = sheet(`<h2>Upload your till's product list</h2><p class="soft">An Excel or CSV file from your till or stock system: names, barcodes, cost prices, selling prices and stock numbers. ${esc(APP_NAME)} only reads the file. It never connects to your till.</p>
    <input type="file" id="file" accept=".xlsx,.xls,.csv,.ods" style="margin:10px 0"><div id="map"></div>`);
  $('#file', s.el).onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $('#map', s.el).innerHTML = '<p class="soft">Reading…</p>';
    try {
      const sh = await import(/* @vite-ignore */ document.querySelector('meta[name="sheet"]')?.content || '/sheet.js');
      const { headers, rows, map } = await sh.readFile(file);
      if (!rows.length) { $('#map', s.el).innerHTML = '<p class="soft">That file has no rows we can read.</p>'; return; }
      const FIELDS = { name: 'Product name', barcode: 'Barcode', unit_cost: 'Cost price', sell_price: 'Selling price', on_hand: 'Stock on hand', category: 'Category', reorder_level: 'Reorder level' };
      $('#map', s.el).innerHTML = `<p><b>${rows.length} rows.</b> Check which column is which:</p>
        ${Object.entries(FIELDS).map(([k, label]) => `<label class="f"><span>${label}</span><select data-k="${k}"><option value="">Not in the file</option>${headers.map((h, i) => `<option value="${i}" ${map[k] === i ? 'selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('')}</select></label>`).join('')}
        <p class="soft" id="prev"></p><button class="btn primary" id="go" style="width:100%">Bring in ${rows.length} products</button>`;
      const cur = () => Object.fromEntries($$('[data-k]', s.el).map((x) => [x.dataset.k, x.value === '' ? undefined : Number(x.value)]));
      const prev = () => { const p = sh.toProducts(rows.slice(0, 3), cur()); $('#prev', s.el).textContent = p.length ? 'First rows: ' + p.map((x) => `${x.name}${x.unit_cost ? ' (' + x.unit_cost + ')' : ''}`).join('; ') : 'Pick the product name column.'; };
      $$('[data-k]', s.el).forEach((x) => { x.onchange = prev; }); prev();
      $('#go', s.el).onclick = async () => {
        const all = sh.toProducts(rows, cur());
        if (!all.length) return toast('Pick the product name column', true);
        $('#go', s.el).disabled = true;
        let added = 0, updated = 0, skipped = 0;
        try {
          for (let i = 0; i < all.length; i += 2000) {
            $('#go', s.el).textContent = `Bringing in… ${i} of ${all.length}`;
            const r = await api('POST', '/api/products/import', { rows: all.slice(i, i + 2000) }, { timeoutMs: 60000 });
            added += r.added; updated += r.updated; skipped += r.skipped_count;
          }
          toast(`${added} added, ${updated} updated${skipped ? `, ${skipped} skipped` : ''}`);
          s.close(); products();
        } catch (er) { toast(er.message, true); $('#go', s.el).disabled = false; }
      };
    } catch (er) { $('#map', s.el).innerHTML = `<p class="soft">We could not read that file. Save it as Excel (.xlsx) or CSV and try again.</p>`; console.error(er); }
  };
}

// ---------- team: counting links ----------
async function team() {
  frame('', '<div class="spin">Loading…</div>');
  const t = await api('GET', '/api/team');
  const counters = t.people.filter((p) => p.role === 'counter');
  frame('', `<div style="display:flex;align-items:center;gap:10px"><h1 style="flex:1">Your counting team</h1><button class="btn primary" id="add" ${t.used >= t.allowed ? 'disabled' : ''}>Add a person</button></div>
    <p class="soft">${t.used} of ${t.allowed} counting links in use. Each person gets their own link; their counts come in under their name and all of them add up to one store count.${t.used >= t.allowed ? ` Need more? Extra links are ${money(t.extra_price)} a month each: ask us.` : ''}</p>
    ${counters.map((p) => `<div class="card" style="display:flex;align-items:center;gap:10px;${p.active ? '' : 'opacity:.5'}"><div style="flex:1"><b>${esc(p.name)}</b><br><small>${p.active ? `Last seen ${esc(ago(p.last_seen_at))}` : 'Switched off'}${p.can_setup ? ' · can set up products' : ''}</small></div>
      ${p.active ? `<button class="btn" data-link="${esc(p.id)}">New link</button><button class="btn" data-off="${esc(p.id)}">Switch off</button>` : `<button class="btn" data-on="${esc(p.id)}">Switch on</button>`}</div>`).join('') || '<div class="card"><p class="soft">Nobody yet. Add the people who count.</p></div>'}`);
  $('#add').onclick = () => {
    const s = sheet(`<h2>Add a person</h2><form id="tf"><label class="f"><span>Their name</span><input name="name" required maxlength="60"></label>
      <label class="ck" style="display:flex;gap:8px;align-items:center;margin:8px 0"><input type="checkbox" name="can_setup" checked> They can set up products (barcode, name, photo)</label>
      <button class="btn primary" style="width:100%">Make their counting link</button></form>`);
    $('#tf', s.el).onsubmit = async (e) => {
      e.preventDefault();
      const b = Object.fromEntries(new FormData(e.target));
      try { const r = await api('POST', '/api/team', { name: b.name, can_setup: !!b.can_setup }); s.close(); showLink(b.name, r.link); } catch (er) { toast(er.message, true); }
    };
  };
  $$('[data-link]').forEach((b) => { b.onclick = async () => {
    if (!(await confirmSheet('Make a new link?', 'The old link stops working, and that phone has to open the new one.', { yes: 'New link' }))) return;
    const r = await api('POST', `/api/team/${b.dataset.link}/link`).catch((e) => toast(e.message, true));
    if (r) showLink(counters.find((p) => p.id === b.dataset.link).name, r.link);
  }; });
  $$('[data-off]').forEach((b) => { b.onclick = async () => { await api('PATCH', `/api/team/${b.dataset.off}`, { active: false }).catch((e) => toast(e.message, true)); team(); }; });
  $$('[data-on]').forEach((b) => { b.onclick = async () => { await api('PATCH', `/api/team/${b.dataset.on}`, { active: true }).catch((e) => toast(e.message, true)); team(); }; });
}
function showLink(name, link) {
  const s = sheet(`<h2>${esc(name)}'s counting link</h2><p class="soft">Send it to their phone, or let them scan the code. It opens the counting app and keeps them signed in. Keep it private: anyone with the link can count for your store.</p>
    <div style="background:#fff;border-radius:12px;padding:10px;width:max-content;margin:10px auto">${qrSvg(link, 200)}</div>
    <div class="btns"><button class="btn" id="cp">Copy link</button><button class="btn primary" id="sh">Send it</button></div><button class="btn" data-close style="width:100%;margin-top:8px">Done</button>`, { onClose: team });
  $('#cp', s.el).onclick = () => copyText(link);
  $('#sh', s.el).onclick = () => shareLink(link, `Your ${APP_NAME} counting link:`);
}

// ---------- settings ----------
async function settings() {
  const { store } = await api('GET', '/api/store');
  const r = store.rules;
  const b = ME.billing;
  frame('', `<h1>Settings</h1>
    <form class="card" id="sf"><h3>Your store</h3>
      <label class="f"><span>Store name</span><input name="name" required maxlength="80" value="${esc(store.name)}"></label>
      <label class="f"><span>Accountant's email</span><input name="accountant_email" type="email" value="${esc(store.accountant_email || '')}"><small>Used when you send a report. You still press send yourself.</small></label>
      <label class="f"><span>Currency</span><input name="currency" maxlength="3" value="${esc(store.currency)}"></label>
      <h3 style="margin-top:14px">When a line needs a second look</h3>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
      <label class="f"><span>Off by more than (%)</span><input name="recount_pct" inputmode="numeric" value="${r.recount_pct}"></label>
      <label class="f"><span>and at least (items)</span><input name="recount_units" inputmode="numeric" value="${r.recount_units}"></label>
      <label class="f"><span>or worth at least</span><input name="recount_value" inputmode="decimal" value="${esc(moneyInput(r.recount_value, store.currency))}"></label></div>
      <button class="btn primary">Save</button></form>
    <div class="card"><h3>Your subscription</h3><p>${money(b.monthly)} a month · ${b.links} counting links · boss dashboard${ME.access.paid_until ? ` · paid until ${esc(ME.access.paid_until)}` : ''}</p>
      ${payButton('Pay with PayPal', 'btn')}${b.support ? `<p class="soft">Questions: ${esc(b.support)}</p>` : ''}</div>
    <div class="card"><h3>Set-up guide</h3><a class="btn" href="#/welcome">${canSpeak() ? '🔊 ' : ''}Play the set-up guide again</a></div>
    <form class="card" id="pw"><h3>Change password</h3><label class="f"><span>Current password</span><input name="current" type="password" autocomplete="current-password"></label>
      <label class="f"><span>New password</span><input name="password" type="password" minlength="8" autocomplete="new-password"></label><button class="btn">Change password</button></form>
    <button class="btn" id="out" style="width:100%">Log out</button>`);
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      await api('PATCH', '/api/store', { name: f.name, accountant_email: f.accountant_email, currency: f.currency, rules: { recount_pct: Number(f.recount_pct), recount_units: Number(f.recount_units), recount_value: parseMoney(f.recount_value) || 0 } });
      ME = await api('GET', '/api/me'); toast('Saved');
    } catch (er) { toast(er.message, true); }
  };
  $('#pw').onsubmit = async (e) => { e.preventDefault(); try { await api('POST', '/api/me/password', Object.fromEntries(new FormData(e.target))); toast('Password changed'); e.target.reset(); } catch (er) { toast(er.message, true); } };
  $('#out').onclick = async () => { await api('POST', '/api/auth/logout').catch(() => {}); location.href = '/'; };
}

start();

// The Power Dashboard: one boss over a chain of stores. Each store's counts, missing stock, losses and stock value
// side by side, photo proof store by store, and one combined report for the accountant.
import { api, $, $$, esc, toast, sheet, registerSw } from './common.js';
import { APP_NAME, formatMoney, LOSS_REASONS, METHODS, fmtDate, fmtDay } from './shared/core.js';

const app = $('#app');
let OV = null;

async function start() {
  registerSw();
  try { OV = await api('GET', '/api/chain'); }
  catch (e) { if (e.status === 401 || e.status === 403) { location.href = '/app'; return; } app.innerHTML = `<div class="wrap"><h1>No connection</h1><p>${esc(e.message)}</p></div>`; return; }
  window.addEventListener('hashchange', route);
  route();
}
function route() {
  const [, store, count] = location.hash.replace(/^#\/?/, '').split('/');
  if (store && count) return showCount(store, count).catch((e) => toast(e.message, true));
  if (store) return showStore(store).catch((e) => toast(e.message, true));
  home();
}
function frame(body, back) {
  app.innerHTML = `<div class="top wide"><div class="in">${back ? `<a class="back" href="${back}">‹</a>` : `<div class="brand"><span class="dot">✓</span>${esc(APP_NAME)} Power Dashboard</div>`}
    <div class="title"></div><button class="btn" id="out" style="padding:8px 12px">Log out</button></div></div><div class="wrap wide">${body}</div>`;
  $('#out').onclick = async () => { await api('POST', '/api/auth/logout').catch(() => {}); location.href = '/'; };
}
const cur = (s) => s?.currency || OV.stores.find((x) => x.currency)?.currency || 'USD';

function home() {
  if (!OV.power.on) {
    frame(`<div class="card"><h1>${esc(OV.chain.name)}</h1><p>Your Power Dashboard switches on once ${OV.power.min} of your stores are linked. ${OV.stores.length} linked so far.</p>
      ${OV.stores.map((s) => `<div>${esc(s.name)}</div>`).join('')}<p class="soft">We link your stores for you. Just let us know which ones.</p></div>`);
    return;
  }
  const c = OV.combined, money = (v) => formatMoney(v, cur());
  const rows = [...OV.stores].sort((a, b) => (b.last?.totals?.missing_value || 0) - (a.last?.totals?.missing_value || 0));
  frame(`<h1>${esc(OV.chain.name)}</h1><p class="soft">${OV.stores.length} stores · latest approved stock take from each</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:12px 0">
      ${tile('Stock value, all stores', money(c.value))}${tile('Missing stock, all stores', money(c.missing_value), c.missing_value ? 'bad' : '')}${tile('Loss', c.loss_pct + '%')}${tile('Items counted', c.items.toLocaleString())}</div>
    <div class="btns" style="margin-bottom:10px"><a class="btn primary" href="/files/chain.pdf" target="_blank" rel="noopener">Combined report (PDF)</a><a class="btn" href="/files/chain.csv">Spreadsheet, all stores</a></div>
    <div class="card" style="padding:0;overflow:auto"><table style="width:100%;border-collapse:collapse">
      <thead><tr><th style="text-align:left;padding:10px">Store</th><th>Last count</th><th style="text-align:right">Stock value</th><th style="text-align:right">Missing</th><th style="text-align:right;padding-right:10px">Loss</th></tr></thead>
      <tbody>${rows.map((s) => { const t = s.last?.totals; const m = (v) => formatMoney(v, s.currency);
        return `<tr data-s="${esc(s.id)}" style="border-top:1px solid var(--line);cursor:pointer"><td style="padding:10px"><b>${esc(s.name)}</b>${s.open ? `<br><small style="color:var(--accent)">${s.open.status === 'open' ? 'Counting now' : 'Waiting for the store boss to check'}</small>` : ''}${s.access !== 'paid' ? `<br><small style="color:var(--amber)">Subscription ${esc(s.access)}</small>` : ''}</td>
        <td style="text-align:center">${s.last ? `<span title="${esc(fmtDate(s.last.approved_at, s.timezone))}">${esc(fmtDay(s.last.approved_at, s.timezone))}</span>` : '<span class="soft">None yet</span>'}</td>
        <td style="text-align:right">${t ? m(t.value) : '-'}</td><td style="text-align:right;color:${t?.missing_value ? 'var(--red)' : 'inherit'}">${t ? m(t.missing_value) : '-'}</td><td style="text-align:right;padding-right:10px">${t ? t.loss_pct + '%' : '-'}</td></tr>`; }).join('')}</tbody></table></div>
    <p class="soft">Tap a store to open its stock takes, every line and the shelf photo each count came from.</p>`);
  $$('[data-s]').forEach((tr) => { tr.onclick = () => { location.hash = `#/${tr.dataset.s}`; }; });
}
function tile(label, value, tone = '') {
  return `<div style="background:var(--card2);border-radius:12px;padding:12px"><div class="soft" style="font-size:13px">${esc(label)}</div><div style="font-size:22px;font-weight:800;${tone === 'bad' ? 'color:var(--red)' : ''}">${esc(String(value))}</div></div>`;
}

async function showStore(id) {
  const r = await api('GET', `/api/chain/stores/${id}/counts`);
  const s = OV.stores.find((x) => x.id === id) || {};
  frame(`<h1>${esc(r.store.name)}</h1>${r.counts.map((c) => `<a class="card" href="#/${esc(id)}/${esc(c.id)}" style="display:block;color:var(--text)"><b>${esc(c.name)}</b>
    <div class="soft">${c.status === 'done' ? 'Approved' : c.status === 'review' ? 'Waiting for the store boss to check' : 'Counting'}${c.totals ? ` · Value ${formatMoney(c.totals.value, s.currency)} · Missing ${formatMoney(c.totals.missing_value, s.currency)}` : ''}</div></a>`).join('') || '<p class="soft">No stock takes yet.</p>'}`, '#/');
}

async function showCount(storeId, id) {
  const rep = await api('GET', `/api/chain/stores/${storeId}/counts/${id}/report`);
  const money = (v) => formatMoney(v, rep.store.currency);
  const t = rep.totals;
  const rows = rep.rows.filter((r) => r.counted || r.expected);
  frame(`<div class="card"><div class="soft">${esc(rep.store.name)}</div><h1>${esc(rep.count.name)}</h1>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:12px 0">${tile('Stock value', money(t.value))}${tile('Missing stock', money(t.missing_value), t.missing_value ? 'bad' : '')}${tile('Loss', t.loss_pct + '%')}${tile('Items', t.items.toLocaleString())}</div>
    <div class="btns"><a class="btn" href="/files/chain/stores/${esc(storeId)}/counts/${esc(id)}.pdf" target="_blank" rel="noopener">PDF report</a><a class="btn" href="/files/chain/stores/${esc(storeId)}/counts/${esc(id)}.csv">Spreadsheet</a></div></div>
    <div class="card" style="padding:0;overflow:auto"><table style="width:100%;border-collapse:collapse"><thead><tr><th style="text-align:left;padding:10px">Product</th><th>Should be</th><th>Counted</th><th style="text-align:right;padding-right:10px">Money</th></tr></thead>
    <tbody>${rows.map((r) => `<tr data-p="${esc(r.id)}" style="border-top:1px solid var(--line);cursor:pointer"><td style="padding:10px"><b>${esc(r.name)}</b>${r.reason ? `<br><small>${esc(LOSS_REASONS[r.reason])}</small>` : ''}</td><td style="text-align:center">${r.expected ?? '-'}</td><td style="text-align:center">${r.final}</td><td style="text-align:right;padding-right:10px">${r.diff_value === null ? money(r.value) : money(r.diff_value)}</td></tr>`).join('')}</tbody></table></div>`, `#/${storeId}`);
  $$('[data-p]').forEach((tr) => { tr.onclick = async () => {
    const r = rep.rows.find((x) => x.id === tr.dataset.p);
    const { lines } = await api('GET', `/api/chain/stores/${storeId}/counts/${id}/lines?product=${encodeURIComponent(r.id)}`);
    const s = sheet(`<h2>${esc(r.name)}</h2>${lines.filter((l) => !l.removed).map((l) => `<div style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line)"><div style="flex:1"><b>${l.qty}</b> <span class="soft">${esc(METHODS[l.method] || l.method)}</span><br><small>${esc(l.who)}</small></div>${l.photo_id ? `<button class="btn" data-ph="${esc(l.photo_id)}">📷 Photo</button>` : ''}</div>`).join('') || '<p class="soft">Not counted.</p>'}<div id="ph"></div><button class="btn" data-close style="width:100%;margin-top:8px">Close</button>`);
    s.el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-ph]'); if (!b) return;
      const p = await api('GET', `/api/chain/stores/${storeId}/photos/${b.dataset.ph}`);
      $('#ph', s.el).innerHTML = `<img src="${esc(p.data)}" alt="Shelf photo" style="width:100%;border-radius:12px;margin-top:10px">`;
    });
  }; });
}

start();

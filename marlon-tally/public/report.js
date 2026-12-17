// The accountant's view of an approved stock take, opened from the link the boss sends. Read only.
import { api, $, esc } from './common.js';
import { APP_NAME, formatMoney, LOSS_REASONS, fmtDate } from './shared/core.js';

const token = location.pathname.split('/')[2];
const app = $('#app');
(async () => {
  let rep;
  try { rep = await api('GET', `/r/${token}/data`); }
  catch (e) { app.innerHTML = `<div class="wrap" style="padding-top:60px"><h1>Report not found</h1><p class="soft">${esc(e.message)}</p></div>`; return; }
  const m = (v) => formatMoney(v, rep.store.currency), t = rep.totals;
  const row = (a, b, tone) => `<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--line)"><span>${esc(a)}</span><b style="${tone ? 'color:var(--red)' : ''}">${esc(b)}</b></div>`;
  app.innerHTML = `<div class="wrap" style="max-width:760px">
    <div class="soft" style="margin-top:20px">${esc(rep.store.name)} · stock take report</div><h1>${esc(rep.count.name)}</h1>
    <p class="soft">${rep.count.approved_at ? `Approved by the store ${esc(fmtDate(rep.count.approved_at, rep.store.timezone))}` : 'Not approved yet'}</p>
    <div class="btns"><a class="btn primary" href="/r/${esc(token)}/pdf" target="_blank" rel="noopener">PDF report</a><a class="btn" href="/r/${esc(token)}/csv">Spreadsheet</a></div>
    <div class="card">${row('Closing stock value at cost', m(t.value))}${row('Stock value at selling price', m(t.retail_value))}
      ${rep.hasExpected ? row('Expected stock value', m(t.expected_value)) + row('Missing stock (shrinkage) at cost', m(t.missing_value), t.missing_value) + row('Found over expected', m(t.extra_value)) + row('Loss', t.loss_pct + '%') : ''}
      ${row('Items counted', t.items.toLocaleString())}${row('Product lines', String(t.lines))}${t.no_cost ? row('Products with no cost price', String(t.no_cost)) : ''}</div>
    ${Object.keys(rep.byReason).length ? `<div class="card"><h3>Losses by reason</h3>${Object.entries(rep.byReason).map(([k, v]) => row(`${LOSS_REASONS[k] || 'No reason given'} (${v.units} items)`, m(v.value), true)).join('')}</div>` : ''}
    <p class="soft" style="text-align:center;margin:30px 0">Made with ${esc(APP_NAME)}</p></div>`;
})();

// The boss's screens: today's dashboard, the yard and pound list, and money (receipts and what is owed).
import { api, esc, fmtWhen, fmtDate } from '../common.js';
import { PAY_METHODS, localParts } from '../shared/core.js';
import { S, screen } from './state.js';
import { jobRow, typeIcon } from './jobs.js';
import { offersCard, wireOffers } from './share.js';

function accessBanner() {
  const a = S.me.access;
  if (!S.boss || !a) return '';
  const daysLeft = (d) => Math.max(0, Math.round((Date.parse(d + 'T12:00:00Z') - Date.parse(localParts(S.tz, Date.now()).date + 'T12:00:00Z')) / 86400000));
  if (a.state === 'trial') {
    const n = daysLeft(a.until);
    return n <= 5 ? `<a class="banner amber" style="display:block" href="#/settings/plan">Free trial: ${n} day${n === 1 ? '' : 's'} left<small>Tap to see plans and pay</small></a>` : '';
  }
  if (a.state === 'grace') return `<a class="banner red" style="display:block" href="#/settings/plan">Plan payment is due. The app pauses after ${esc(fmtDate(Date.parse(a.until + 'T12:00:00Z'), 'UTC'))}.<small>Tap to pay</small></a>`;
  return '';
}

function stat(k, v, d = '', cls = '', href = '') {
  return `<${href ? `a href="${href}"` : 'div'} class="stat ${cls}"><div class="k">${esc(k)}</div><div class="v num">${v}</div><div class="d">${d}</div></${href ? 'a' : 'div'}>`;
}

export async function dashboard() {
  const main = screen({ title: S.company.name });
  main.innerHTML = '<div class="spin">Loading…</div>';
  let d = S.boot?.dashboard;
  if (d) {
    S.boot.dashboard = null; // the numbers that came with the page: used once, the next visit asks again
    S.off.setKv('dashboard', d).catch(() => {});
  } else try {
    d = await api('GET', '/api/dashboard');
    await S.off.setKv('dashboard', d);
  } catch (e) {
    if (e.status !== 0) throw e;
    d = await S.off.getKv('dashboard');
    if (!d) { main.innerHTML = '<div class="empty"><div class="ic">📶</div>No signal. The dashboard shows when you are online.</div>'; return; }
  }
  const offers = await offersCard(d);
  const onRoad = d.tows.on_the_road;
  const max = Math.max(1, ...d.last7.map((x) => x.total));
  const dayName = (date) => new Date(date + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'narrow', timeZone: 'UTC' });
  main.innerHTML = `
    ${!navigator.onLine ? '<div class="banner amber">No signal: these numbers are from the last time you were online.</div>' : ''}
    ${accessBanner()}
    ${!d.prices_set ? '<a class="banner blue" style="display:block" href="#/settings/prices">Set your prices<small>Bills use them by themselves. Tap to check your tow, distance, extras and storage prices.</small></a>' : ''}
    <div class="stats four">
      ${stat('Tows today', d.tows.total, `${d.tows.impound} impound · ${d.tows.crash} crash`, '', '#/jobs')}
      ${stat('On the road', d.tows.on_the_road, 'towing now', '', '#/jobs')}
      ${stat('Vehicles held', d.held.total, `${d.held.yard} in yard · ${d.held.pound} at pound`, '', '#/yard')}
      ${stat('Storage so far', esc(S.fmt(d.held.storage)), 'in our yard, adding daily', '', '#/yard')}
      ${stat('Collected today', esc(S.fmt(d.collected.today.total)), `${d.collected.today.count} receipt${d.collected.today.count === 1 ? '' : 's'}`, 'money', '#/money')}
      ${stat('Money owed', esc(S.fmt(d.owed.total)), `${d.owed.count} job${d.owed.count === 1 ? '' : 's'}`, 'owed', '#/money')}
    </div>
    ${offers}
    <a class="card row" href="#/map" style="display:flex;gap:12px;align-items:center;text-decoration:none;color:inherit"><span style="font-size:26px">🗺️</span><div class="grow"><div class="t"><b>Trucks on the map</b></div><div class="s soft">${onRoad ? `${onRoad} job${onRoad === 1 ? '' : 's'} on the road now. See where each truck is.` : 'See where each truck is while it is on a job.'}</div></div><span class="chev">›</span></a>
    <div class="card">
      <div class="section-title" style="margin-top:0"><span>Collected, last 7 days</span><span>This month ${esc(S.fmt(d.collected.month.total))}</span></div>
      <div class="bars">${d.last7.map((x) => `<div class="b" title="${esc(x.date)}: ${esc(S.fmt(x.total))}"><i style="height:${Math.round((x.total / max) * 100)}%"></i><span>${esc(dayName(x.date))}</span></div>`).join('')}</div>
      <p class="soft mt mb0">This week ${esc(S.fmt(d.collected.week.total))}</p>
    </div>
    <div class="section-title"><span>Drivers today</span><a href="#/settings/team">Team</a></div>
    ${d.drivers.length ? `<div class="card tight">${d.drivers.map((p) => `<details class="row" style="display:block"><summary style="display:flex;gap:12px;align-items:center;list-style:none;cursor:pointer">
        <div class="grow"><div class="t">${esc(p.name)}${p.role === 'boss' ? ' <span class="badge">boss</span>' : ''}</div><div class="s">${p.jobs.filter((j) => j.status === 'towing').length ? 'On a job now' : p.jobs.length ? 'Free' : 'No jobs yet today'}</div></div>
        <div class="r"><b style="font-size:20px">${p.jobs.length}</b><div class="s">job${p.jobs.length === 1 ? '' : 's'}</div></div></summary>
        ${p.jobs.map((j) => `<a class="row" style="padding-left:4px" href="#/job/${esc(j.id)}"><span>${typeIcon(j.type)}</span><div class="grow"><div class="t">${esc(j.vehicle)}</div><div class="s">${esc(j.job_no_text)} · ${esc(fmtWhen(j.picked_up_at, S.tz))}${j.truck_name ? ' · ' + esc(j.truck_name) : ''}</div></div><span class="chev">›</span></a>`).join('')}
      </details>`).join('')}</div>` : '<div class="card soft">No drivers yet. <a href="#/settings/team">Add your drivers</a> and send each one a sign-in link.</div>'}
    ${d.owed.jobs.length ? `<div class="section-title"><span>Biggest amounts owed</span><a href="#/money">All</a></div>
    <div class="card tight">${d.owed.jobs.slice(0, 5).map((j) => `<a class="row" href="#/job/${esc(j.id)}"><div class="grow"><div class="t">${esc(j.vehicle)}</div><div class="s">${esc(j.job_no_text)}${j.insurance_company ? ' · ' + esc(j.insurance_company) : j.owner_name ? ' · ' + esc(j.owner_name) : ''}</div></div><div class="r money-a num">${esc(S.fmt(j.balance))}</div></a>`).join('')}</div>` : ''}`;
  wireOffers(main, d, dashboard);
}

export async function yard() {
  const main = screen({ title: 'Yard and pound' });
  main.innerHTML = '<div class="spin">Loading…</div>';
  let d;
  try {
    d = await api('GET', '/api/yard');
    await S.off.setKv('yard', d);
  } catch (e) {
    if (e.status !== 0) throw e;
    d = await S.off.getKv('yard');
    if (!d) { main.innerHTML = '<div class="empty"><div class="ic">📶</div>No signal. The yard list shows when you are online.</div>'; return; }
  }
  main.innerHTML = `
    ${!navigator.onLine ? '<div class="banner amber">No signal: this list is from the last time you were online.</div>' : ''}
    <div class="stats">${stat('Vehicles held', d.total)}${stat('Owed on them', esc(S.fmt(d.owed)), `storage ${esc(S.fmt(d.storage))}`, 'owed')}</div>
    ${d.groups.length ? d.groups.map((g) => `<div class="section-title"><span>${g.kind === 'yard' ? '⌂' : '🚓'} ${esc(g.name)}</span><span>${g.jobs.length}</span></div>
      <div class="card tight">${g.jobs.map((j) => `<a class="row" href="#/job/${esc(j.id)}">
        <div class="grow"><div class="t">${esc(j.vehicle)}</div><div class="s">${esc(j.job_no_text)} · in since ${esc(fmtWhen(j.dropped_at, S.tz))}</div>
        <div><span class="badge">${j.days_held} day${j.days_held === 1 ? '' : 's'}</span>${j.bill.storage ? ` <span class="badge amber">storage ${esc(S.fmt(j.bill.storage.amount))}</span>` : ''}${j.release_approved ? ' <span class="badge green">release approved</span>' : ''}</div></div>
        <div class="r num">${j.bill.balance > 0 ? `<div class="money-a">${esc(S.fmt(j.bill.balance))}</div><div class="s">to release</div>` : '<div class="money-g">Paid</div><div class="s">can go</div>'}</div><span class="chev">›</span></a>`).join('')}</div>`).join('')
    : '<div class="empty"><div class="ic">⌂</div>No vehicles held right now.</div>'}
    ${S.boss ? '<p class="soft center mt">Tap a vehicle, then <b>Release and pay</b>. Storage stops and a receipt is made.</p>' : ''}`;
}

export async function money() {
  const main = screen({ title: 'Money', back: '#/' });
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const today = localParts(S.tz, Date.now()).date;
  main.innerHTML = `<div class="two"><label class="f"><span>From</span><input type="date" id="from" value="${esc(p.get('from') || today.slice(0, 8) + '01')}"></label>
    <label class="f"><span>To</span><input type="date" id="to" value="${esc(p.get('to') || today)}"></label></div><div id="res"><div class="spin">Loading…</div></div>`;
  const res = main.querySelector('#res');
  const draw = async () => {
    const from = main.querySelector('#from').value;
    const to = main.querySelector('#to').value;
    let d;
    try { d = await api('GET', '/api/money?' + new URLSearchParams({ from, to })); } catch (e) { res.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
    const methods = Object.entries(d.by_method);
    res.innerHTML = `<div class="stats">${stat('Collected', esc(S.fmt(d.total)), `${d.receipts.filter((r) => !r.void).length} receipts`, 'money')}${stat('Owed now', esc(S.fmt(d.owed.total)), `${d.owed.count} jobs`, 'owed')}</div>
      ${methods.length ? `<div class="card">${methods.map(([m, v]) => `<div style="display:flex;justify-content:space-between;padding:4px 0"><span>${esc(PAY_METHODS[m] || m)}</span><b class="num">${esc(S.fmt(v))}</b></div>`).join('')}</div>` : ''}
      <div class="section-title"><span>Receipts</span><span>${d.receipts.length}</span></div>
      ${d.receipts.length ? `<div class="card tight">${d.receipts.map((r) => `<a class="row" href="#/job/${esc(r.job_id)}"><div class="grow"><div class="t">${esc(r.receipt_no_text)} · ${esc(r.vehicle)}</div><div class="s">${esc(r.method_label)} · ${esc(fmtWhen(r.paid_at, S.tz))}${r.payer_name ? ' · ' + esc(r.payer_name) : ''}</div></div>
        <div class="r num ${r.void ? '' : 'money-g'}">${r.void ? '<span class="badge red">Void</span>' : esc(S.fmt(r.amount_minor))}</div></a>`).join('')}</div>` : '<div class="card soft">No receipts in these dates.</div>'}
      <div class="section-title"><span>Owed</span></div>
      ${d.owed.jobs.length ? `<div class="card tight">${d.owed.jobs.map((j) => `<a class="row" href="#/job/${esc(j.id)}"><div class="grow"><div class="t">${esc(j.vehicle)}</div><div class="s">${esc(j.job_no_text)} · ${esc(fmtWhen(j.picked_up_at, S.tz))}${j.insurance_company ? ' · ' + esc(j.insurance_company) : ''}</div></div><div class="r money-a num">${esc(S.fmt(j.balance))}</div></a>`).join('')}</div>` : '<div class="card soft">Nothing is owed. 🎉</div>'}`;
  };
  main.querySelector('#from').onchange = draw;
  main.querySelector('#to').onchange = draw;
  await draw();
}

export { jobRow };

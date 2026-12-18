// The Marlon Team's private dashboard: every restaurant customer, new restaurants, links, pause or switch on.
import { $, h, api, money, toast, linkKey } from './shared/common.js';

const KEY = linkKey('kitora:admin-key');
const app = $('#app');
const call = (m, p, b) => api(m, `/api/admin${p}`, b, KEY);

function linksCard(title, links) {
  const row = (label, url) => h('div', { style: 'margin:8px 0' }, h('div', { class: 'small muted' }, label), h('div', { class: 'row' }, h('code', { class: 'grow', style: 'overflow-wrap:anywhere' }, url),
    h('button', { class: 'btn-soft btn-small', onclick: async () => { await navigator.clipboard.writeText(url).catch(() => {}); toast('Copied'); } }, 'Copy')));
  return h('div', { class: 'card notice' }, h('h3', {}, title), h('p', { class: 'small' }, 'Save these now. The owner and kitchen links are shown only once; you can make new ones later, which switches the old ones off.'),
    row('Table menu (goes in the QR codes)', links.menu), row('Owner dashboard (private)', links.owner), row('Kitchen screen (private)', links.kitchen));
}

async function draw(extra) {
  let data;
  try { data = await call('GET', '/restaurants'); } catch (e) { app.replaceChildren(h('div', { class: 'card' }, h('h2', {}, 'This is a private page'), h('p', {}, e.message))); return; }
  const name = h('input', { placeholder: 'Restaurant name', maxlength: 80 });
  const tz = h('select', {}, ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'America/Puerto_Rico', 'Europe/London', 'America/Toronto'].map((z) => h('option', { value: z }, z.replace('_', ' '))));
  const sample = h('input', { type: 'checkbox' });
  const rows = data.restaurants;
  app.replaceChildren(
    extra || '',
    h('div', { class: 'grid' },
      h('div', { class: 'card stat' }, h('div', { class: 'small muted' }, 'Restaurants'), h('div', { class: 'num' }, rows.filter((r) => !r.is_demo).length)),
      h('div', { class: 'card stat' }, h('div', { class: 'small muted' }, 'Guests signed up'), h('div', { class: 'num' }, rows.reduce((s, r) => s + r.diners, 0))),
      h('div', { class: 'card stat' }, h('div', { class: 'small muted' }, 'Orders, last 30 days'), h('div', { class: 'num' }, rows.reduce((s, r) => s + r.orders_30d, 0)))),
    h('div', { class: 'card' }, h('h2', {}, 'Add a restaurant'), h('div', { class: 'row' }, h('div', { class: 'grow' }, name), tz),
      h('label', { class: 'check', style: 'margin-top:10px' }, sample, h('span', {}, 'Start with the sample menu (handy for a demo)')),
      h('button', { style: 'margin-top:12px', onclick: async () => {
        try { const r = await call('POST', '/restaurants', { name: name.value, timezone: tz.value, sample_menu: sample.checked }); draw(linksCard(`${r.restaurant.name} is ready`, r.links)); } catch (e) { toast(e.message, 'bad'); }
      } }, 'Create')),
    h('div', { class: 'card' }, h('h2', {}, 'Restaurants'), h('div', { class: 'table-scroll' }, h('table', {},
      h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Guests'), h('th', {}, 'Orders 30d'), h('th', {}, 'Sales 30d'), h('th', {}, 'Codes used'), h('th', {}, 'Rating'), h('th', {}, 'Status'), h('th', {}, '')),
      ...rows.map((r) => h('tr', {}, h('td', {}, h('strong', {}, r.name), r.is_demo ? ' (demo)' : '', h('div', { class: 'small muted' }, r.setup_done ? 'Setup finished' : 'Setting up')),
        h('td', {}, r.diners), h('td', {}, r.orders_30d), h('td', {}, money(r.sales_30d)), h('td', {}, r.codes_used), h('td', {}, r.rating ? `${r.rating} ★` : ''),
        h('td', {}, h('span', { class: `pill ${r.status === 'active' ? 'ok' : 'bad'}` }, r.status === 'active' ? 'On' : 'Paused')),
        h('td', {}, h('div', { class: 'row' },
          h('a', { class: 'btn-ghost btn btn-small', href: r.menu_url, target: '_blank', rel: 'noopener' }, 'Menu'),
          h('button', { class: 'btn-soft btn-small', onclick: async () => { await call('POST', `/restaurants/${r.id}/status`, { status: r.status === 'active' ? 'paused' : 'active' }); draw(); } }, r.status === 'active' ? 'Pause' : 'Switch on'),
          h('button', { class: 'btn-plain btn-small', onclick: async () => { if (!confirm(`Make new owner and kitchen links for ${r.name}? The old links stop working.`)) return; const res = await call('POST', `/restaurants/${r.id}/keys`); draw(linksCard(`New links for ${r.name}`, res.links)); } }, 'New links')))))))));
}
if (!KEY) app.replaceChildren(h('div', { class: 'card' }, h('h2', {}, 'This is a private page'), h('p', {}, 'Please open your admin link.')));
else draw();

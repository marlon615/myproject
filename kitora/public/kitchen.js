// The kitchen screen: open orders by table, oldest first. One tap to start cooking, one tap when it's ready.
import { $, h, api, store, linkKey, registerSW, chime, timeAgo } from './shared/common.js';

const KEY = linkKey('kitora:kitchen-key');
const app = $('#app');
const S = { orders: store.get('kitora:kitchen-orders', []), seen: new Set(), sound: store.get('kitora:kitchen-sound', false), first: true };
const NEXT = { new: ['Start cooking', 'cooking'], cooking: ['Ready', 'ready'], ready: ['Served', 'served'] };
const LABEL = { new: 'New', cooking: 'Cooking', ready: 'Ready', served: 'Served' };

function soundLabel() { $('#soundBtn').textContent = S.sound ? 'Sound on' : 'Turn on sound'; }
$('#soundBtn').addEventListener('click', () => { S.sound = !S.sound; store.set('kitora:kitchen-sound', S.sound); if (S.sound) chime(); soundLabel(); });
soundLabel();

async function setStatus(o, status) {
  try {
    const { order } = await api('POST', `/api/kitchen/orders/${o.id}/status`, { status }, KEY);
    S.orders = S.orders.map((x) => (x.id === order.id ? order : x));
    draw();
  } catch (e) { alert(e.message); load(); }
}

function draw() {
  app.replaceChildren();
  const list = S.orders.filter((o) => o.status !== 'served').concat(S.orders.filter((o) => o.status === 'served'));
  if (!list.length) { app.append(h('div', { class: 'center', style: 'grid-column:1/-1;padding:60px 10px;color:#bdb0a6' }, h('h2', {}, 'No orders right now'), h('p', {}, 'New orders appear here the moment a table sends them.'))); return; }
  for (const o of list) {
    const nx = NEXT[o.status];
    app.append(h('div', { class: `k-card ${o.status}` },
      h('div', { class: 'head' }, h('span', { class: 'table' }, `Table ${o.table}`), h('span', {}, `#${o.number} · ${timeAgo(o.created_at)}`)),
      h('span', { class: 'pill', style: 'align-self:flex-start' }, LABEL[o.status]),
      h('ul', {}, o.items.map((i) => h('li', {}, h('strong', {}, `${i.qty} × `), i.name, i.note ? h('div', { class: 'note' }, `➜ ${i.note}`) : null))),
      o.note ? h('div', { class: 'note' }, `Order note: ${o.note}`) : null,
      nx ? h('button', { class: o.status === 'cooking' ? 'btn-ok' : '', onclick: () => setStatus(o, nx[1]) }, nx[0]) : h('button', { class: 'btn-plain', onclick: () => setStatus(o, 'ready') }, 'Undo served'),
      o.status !== 'new' && o.status !== 'served' ? h('button', { class: 'btn-plain', style: 'min-height:40px;color:#bdb0a6', onclick: () => setStatus(o, o.status === 'ready' ? 'cooking' : 'new') }, 'Undo') : null));
  }
}

async function load() {
  try {
    const res = await api('GET', '/api/kitchen/orders', undefined, KEY);
    $('#offline').classList.add('hidden');
    $('#rname').textContent = `${res.restaurant.name} · Kitchen`;
    const fresh = res.orders.filter((o) => o.status === 'new' && !S.seen.has(o.id));
    res.orders.forEach((o) => S.seen.add(o.id));
    if (!S.first && fresh.length && S.sound) chime();
    S.first = false;
    S.orders = res.orders; store.set('kitora:kitchen-orders', S.orders);
    draw();
  } catch (e) {
    if (e.status === 401) { app.replaceChildren(h('div', { style: 'grid-column:1/-1;padding:40px' }, h('h2', {}, 'This is a private page'), h('p', {}, e.message))); return; }
    $('#offline').classList.remove('hidden'); draw();
  }
}
registerSW();
if (!KEY) app.replaceChildren(h('div', { style: 'grid-column:1/-1;padding:40px' }, h('h2', {}, 'This is a private page'), h('p', {}, 'Please open the kitchen link you were given.')));
else { draw(); load(); setInterval(load, 4000); setInterval(draw, 30000); }

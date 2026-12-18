// The owner's private dashboard: today's tables and bill alerts, free-treat codes, customers, the menu with
// ingredients, free treats and rewards, ratings, held texts, table QR cards, and the step-by-step voice setup guide.
import { $, h, api, money, toast, store, linkKey, registerSW, chime, timeAgo } from './shared/common.js';
import { drawTableCard } from './shared/qr.js';
import { APP, COMPANY } from './shared/brand.js';

const KEY = linkKey('kitora:owner-key');
const app = $('#app');
const call = (method, path, body) => api(method, `/api/owner${path}`, body, KEY);
const S = { tab: 'today', ov: null, seenBills: new Set(), sound: false };
$('#foot').textContent = `${APP} · ${COMPANY}`;

const TABS = [
  ['today', 'Today'], ['codes', 'Codes'], ['customers', 'Customers'], ['menu', 'Menu'], ['treats', 'Free treats'],
  ['ratings', 'Ratings'], ['texts', 'Texts'], ['tables', 'Tables & QR'], ['chats', 'Questions asked'],
];
function drawTabs() {
  const nav = $('#tabs'); nav.replaceChildren();
  for (const [id, label] of TABS) {
    const badge = id === 'today' && S.ov?.bills.length ? h('span', { class: 'badge' }, S.ov.bills.length) : null;
    nav.append(h('button', { class: S.tab === id ? 'on' : '', type: 'button', onclick: () => go(id) }, label, badge));
  }
}
function go(tab) { S.tab = tab; drawTabs(); render(); }
function section(title, ...kids) { return h('div', { class: 'card' }, h('h2', {}, title), ...kids); }
const fmt = (ms) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// ---------- live: bill alerts ----------
async function poll() {
  try {
    const ov = await call('GET', '/overview');
    $('#offline').classList.add('hidden');
    const fresh = ov.bills.filter((b) => !S.seenBills.has(b.id));
    if (S.ov && fresh.length) { if (S.sound) chime(); toast(`Table ${fresh.map((b) => b.table_no).join(', ')} would like the bill`); }
    ov.bills.forEach((b) => S.seenBills.add(b.id));
    const changed = JSON.stringify(ov) !== JSON.stringify(S.ov);
    S.ov = ov; store.set('kitora:owner-ov', ov);
    document.title = ov.bills.length ? `(${ov.bills.length}) Bill alert · ${ov.restaurant.name}` : `${ov.restaurant.name} · Owner`;
    $('#rname').textContent = ov.restaurant.name;
    drawTabs();
    if (S.tab === 'today' && changed) drawToday();
  } catch (e) {
    if (e.status === 401) return noKey(e.message);
    if (e.status === 0) { $('#offline').classList.remove('hidden'); if (!S.ov) { S.ov = store.get('kitora:owner-ov'); if (S.ov) drawToday(); } }
  }
}
$('#soundBtn').addEventListener('click', () => { S.sound = !S.sound; if (S.sound) chime(); $('#soundBtn').textContent = S.sound ? 'Sound on' : 'Turn on sound'; });

function noKey(msg) {
  app.replaceChildren(h('div', { class: 'card center' }, h('h2', {}, 'This is a private page'), h('p', {}, msg || 'Please open the owner link you were given.')));
  $('#tabs').replaceChildren(); $('#guideBtn').classList.add('hidden'); $('#soundBtn').classList.add('hidden');
}

// ---------- Today ----------
function drawToday() {
  if (S.tab !== 'today' || !S.ov) return;
  const ov = S.ov;
  const box = h('div');
  if (ov.bills.length) {
    box.append(h('div', { class: 'card alert' }, h('h2', {}, 'Tables waiting for the bill'),
      ...ov.bills.map((b) => h('div', { class: 'row between', style: 'padding:6px 0' },
        h('strong', { style: 'font-size:1.2rem' }, `Table ${b.table_no}`), h('span', { class: 'muted' }, timeAgo(b.created_at)),
        h('button', { class: 'btn-ok btn-small', onclick: async () => { await call('POST', `/bills/${b.id}/done`); poll(); } }, 'Bill brought')))));
  }
  if (!ov.restaurant.setup_done) box.append(h('div', { class: 'card notice row between' }, h('span', {}, 'Your setup guide will walk you through everything, one step at a time.'), h('button', { class: 'btn-small', onclick: () => openGuide(0) }, 'Start the guide')));
  const stat = (label, num, sub) => h('div', { class: 'card stat' }, h('div', { class: 'muted small' }, label), h('div', { class: 'num' }, num), sub ? h('div', { class: 'small muted' }, sub) : null);
  box.append(h('div', { class: 'grid' },
    stat('Orders today', ov.today.orders, `${ov.today.open} still in the kitchen`),
    stat('Sales today', money(ov.today.sales_cents), 'from orders placed on the app'),
    stat('New sign-ups today', ov.today.new_diners, `${ov.diners} customers in total`),
    stat('Free-treat codes waiting', ov.open_codes, 'not used yet'),
    stat('Rating, last 30 days', ov.rating.avg ? `${ov.rating.avg} ★` : 'None yet', `${ov.rating.count} ratings`)));
  const orders = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  box.append(section("Today's orders", orders));
  app.replaceChildren(box);
  call('GET', '/orders').then(({ orders: list }) => {
    orders.replaceChildren(list.length ? h('div', { class: 'table-scroll' }, h('table', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Table'), h('th', {}, 'Items'), h('th', {}, 'Total'), h('th', {}, 'Status'), h('th', {}, 'Time')),
      ...list.map((o) => h('tr', {}, h('td', {}, o.number), h('td', {}, o.table), h('td', {}, o.items.map((i) => `${i.qty} × ${i.name}${i.note ? ` (${i.note})` : ''}`).join(', '), o.note ? h('div', { class: 'small muted' }, `Note: ${o.note}`) : null),
        h('td', {}, money(o.total_cents)), h('td', {}, h('span', { class: `pill ${o.status === 'served' || o.status === 'ready' ? 'ok' : o.status === 'cooking' ? 'warn' : ''}` }, o.status)), h('td', { class: 'small muted' }, timeAgo(o.created_at)))))) : h('p', { class: 'muted' }, 'No orders yet today.'));
  }).catch(() => {});
}

// ---------- Codes ----------
async function drawCodes() {
  const input = h('input', { placeholder: 'Type the code, e.g. ABC-DEF', autocapitalize: 'characters', maxlength: 12, style: 'max-width:260px' });
  const result = h('div', { style: 'margin-top:12px' });
  const check = async () => {
    result.replaceChildren();
    try {
      const { code: c } = await call('POST', '/codes/check', { code: input.value });
      result.append(codeCard(c, async () => {
        try {
          const r = await call('POST', `/codes/${c.id}/use`);
          toast('Done. Enjoy serving it!');
          result.replaceChildren(h('div', { class: 'card' }, h('strong', {}, `${c.reward} for ${c.diner}: marked as used.`),
            r.friend_reward ? h('p', { style: 'margin-top:8px' }, `${r.friend_reward.to} brought this guest, so they've just earned their bring-a-friend reward (code ${r.friend_reward.code}).`) : null));
          list();
        } catch (e) { toast(e.message, 'bad'); }
      }));
    } catch (e) { result.append(h('p', { class: 'field-error' }, e.message)); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') check(); });
  const tableBox = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  app.replaceChildren(
    section('Check a code', h('p', { class: 'muted' }, 'When a guest shows a free-treat code, type it here. Each code works once.'), h('div', { class: 'row' }, input, h('button', { onclick: check }, 'Check')), result),
    section('All codes', tableBox));
  const list = async () => {
    const { codes } = await call('GET', '/codes');
    const kind = { welcome: 'Sign-up treat', friend: 'Brought a friend', birthday: 'Birthday' };
    tableBox.replaceChildren(codes.length ? h('div', { class: 'table-scroll' }, h('table', {}, h('tr', {}, h('th', {}, 'Code'), h('th', {}, 'Guest'), h('th', {}, 'Treat'), h('th', {}, 'Kind'), h('th', {}, 'Status')),
      ...codes.map((c) => h('tr', {}, h('td', {}, h('strong', {}, c.code)), h('td', {}, c.diner, h('div', { class: 'small muted' }, `phone ends ${c.phone_end}`)), h('td', {}, c.reward), h('td', {}, kind[c.kind] || c.kind),
        h('td', {}, c.status === 'used' ? h('span', { class: 'pill ok' }, `Used ${c.used_on}`) : c.status === 'expired' ? h('span', { class: 'pill bad' }, 'Ran out') : h('span', { class: 'pill' }, `Good until ${c.expires_on}${c.extended ? ' (extended)' : ''}`)))))) : h('p', { class: 'muted' }, 'No codes yet. They appear here when guests sign up for a free treat.'));
  };
  list();
}
function codeCard(c, onUse) {
  const tone = c.status === 'ready' ? 'ok' : 'bad';
  return h('div', { class: 'card' }, h('div', { class: 'row between' }, h('div', {}, h('strong', { style: 'font-size:1.2rem' }, c.reward), h('div', { class: 'muted' }, `${c.diner} · phone ends ${c.phone_end}`)),
    h('span', { class: `pill ${tone}` }, c.status === 'ready' ? `Good until ${c.expires_on}` : c.status === 'used' ? `Already used ${c.used_on}` : `Ran out ${c.expires_on}`)),
    c.status === 'ready' ? h('button', { class: 'btn-ok btn-block', style: 'margin-top:12px', onclick: onUse }, 'Give the treat and mark used') : null);
}

// ---------- Customers ----------
async function drawCustomers() {
  app.replaceChildren(section('Customers', h('p', { class: 'muted' }, 'Loading…')));
  const { customers } = await call('GET', '/customers');
  const dl = h('button', { class: 'btn-ghost btn-small', onclick: async () => {
    const res = await fetch('/api/owner/customers.csv', { headers: { 'x-key': KEY } });
    const blob = await res.blob();
    const a = h('a', { href: URL.createObjectURL(blob), download: 'customers.csv' }); document.body.append(a); a.click(); a.remove();
  } }, 'Download as a spreadsheet');
  const M = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  app.replaceChildren(section(`Customers (${customers.length})`, h('div', { class: 'row', style: 'margin-bottom:10px' }, dl),
    customers.length ? h('div', { class: 'table-scroll' }, h('table', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Phone'), h('th', {}, 'Birthday'), h('th', {}, 'Visits'), h('th', {}, 'Spent'), h('th', {}, 'Friends'), h('th', {}, 'Texts OK')),
      ...customers.map((c) => h('tr', {}, h('td', {}, c.name, c.invited_by ? h('div', { class: 'small muted' }, `invited by ${c.invited_by}`) : null, c.signed_up_by === 'staff' ? h('div', { class: 'small muted' }, 'signed up by staff') : null),
        h('td', {}, c.phone, c.email ? h('div', { class: 'small muted' }, c.email) : null), h('td', {}, c.bday_month ? `${M[c.bday_month]} ${c.bday_day}` : ''), h('td', {}, c.visits),
        h('td', {}, money(c.spent_cents)), h('td', {}, c.friends_brought), h('td', {}, c.text_consent ? h('span', { class: 'pill ok' }, 'Yes') : h('span', { class: 'pill' }, 'No'))))))
      : h('p', { class: 'muted' }, 'Nobody yet. Guests appear here when they sign up for a free treat.')));
}

// ---------- Menu editor ----------
async function drawMenu() {
  const m = await call('GET', '/menu');
  const box = h('div');
  box.append(h('div', { class: 'card notice' }, h('strong', {}, 'Ingredients matter. '), 'The menu assistant answers food and allergy questions only from the ingredients you type here, and never guesses. If a dish has no ingredients, it tells the guest to ask their server.'));
  const newSec = h('input', { placeholder: 'New section, e.g. Starters', maxlength: 60, style: 'max-width:300px' });
  box.append(section('Sections', h('div', { class: 'row' }, newSec, h('button', { onclick: async () => { try { await call('POST', '/sections', { name: newSec.value }); drawMenu(); } catch (e) { toast(e.message, 'bad'); } } }, 'Add section'))));
  for (const s of m.sections) {
    const ds = m.dishes.filter((d) => d.section_id === s.id);
    const card = h('div', { class: 'card' });
    const nameIn = h('input', { value: s.name, maxlength: 60, style: 'max-width:300px;font-weight:700' });
    nameIn.addEventListener('change', () => call('PATCH', `/sections/${s.id}`, { name: nameIn.value }).then(() => toast('Saved')));
    card.append(h('div', { class: 'row between' }, nameIn, h('div', { class: 'row' },
      h('button', { class: 'btn-small', onclick: () => dishForm(null, s.id, m.sections) }, 'Add a dish'),
      ds.length ? null : h('button', { class: 'btn-plain btn-small', onclick: async () => { try { await call('DELETE', `/sections/${s.id}`); drawMenu(); } catch (e) { toast(e.message, 'bad'); } } }, 'Remove section'))));
    for (const d of ds) {
      card.append(h('div', { class: 'line-item' },
        h('div', {}, h('strong', {}, d.name), ' ', d.featured ? h('span', { class: 'pill' }, 'Featured') : null, ' ', d.available ? null : h('span', { class: 'pill bad' }, 'Sold out'),
          h('div', { class: 'small muted' }, d.ingredients ? `Ingredients: ${d.ingredients}` : h('span', { style: 'color:var(--bad)' }, 'No ingredients yet. The assistant will tell guests to ask their server.'))),
        h('div', { class: 'row', style: 'align-items:flex-start' }, h('strong', {}, money(d.price_cents)),
          h('button', { class: 'btn-soft btn-small', onclick: async () => { await call('PATCH', `/dishes/${d.id}`, { available: !d.available }); drawMenu(); } }, d.available ? 'Sold out' : 'Back on'),
          h('button', { class: 'btn-ghost btn-small', onclick: () => dishForm(d, s.id, m.sections) }, 'Edit'))));
    }
    if (!ds.length) card.append(h('p', { class: 'muted small', style: 'margin-top:8px' }, 'No dishes yet.'));
    box.append(card);
  }
  app.replaceChildren(box);
}
function dishForm(d, sectionId, sections) {
  const bg = h('div', { class: 'sheet-bg' }); const sheet = h('div', { class: 'sheet' }); bg.append(sheet); document.body.append(bg);
  const close = () => bg.remove();
  const f = {
    name: h('input', { value: d?.name || '', maxlength: 80 }),
    price: h('input', { value: d ? (d.price_cents / 100).toFixed(2) : '', inputmode: 'decimal', placeholder: '12.00' }),
    description: h('textarea', { maxlength: 300, placeholder: 'A short, tasty line for the guest' }, d?.description || ''),
    ingredients: h('textarea', { maxlength: 1000, placeholder: 'e.g. chicken, garlic, butter, flour, black pepper' }, d?.ingredients || ''),
    tags: h('input', { value: d?.tags || '', placeholder: 'Optional: spicy, fried, vegetarian, vegan, kids' }),
    section: h('select', {}, sections.map((s) => h('option', { value: s.id, selected: s.id === (d?.section_id ?? sectionId) }, s.name))),
    featured: h('input', { type: 'checkbox', checked: !!d?.featured }),
  };
  sheet.append(h('h2', {}, d ? 'Edit dish' : 'New dish'),
    h('label', {}, 'Name'), f.name, h('label', {}, 'Price (US$)'), f.price, h('label', {}, 'Description'), f.description,
    h('label', {}, 'Ingredients (separate with commas)'), f.ingredients, h('p', { class: 'small muted' }, 'List everything, including oils, sauces and toppings. This is what allergy answers are based on.'),
    h('label', {}, 'Tags'), f.tags, h('label', {}, 'Section'), f.section,
    h('label', { class: 'check', style: 'margin-top:12px' }, f.featured, h('span', {}, 'Feature this dish (the assistant suggests it first)')),
    h('div', { class: 'row', style: 'margin-top:16px' },
      h('button', { onclick: async () => {
        const body = { name: f.name.value, price: f.price.value, description: f.description.value, ingredients: f.ingredients.value, tags: f.tags.value, section_id: Number(f.section.value), featured: f.featured.checked };
        try { if (d) await call('PATCH', `/dishes/${d.id}`, body); else await call('POST', '/dishes', body); close(); toast('Saved'); drawMenu(); } catch (e) { toast(e.message, 'bad'); }
      } }, 'Save'),
      h('button', { class: 'btn-plain', onclick: close }, 'Cancel'),
      d ? h('button', { class: 'btn-plain', style: 'color:var(--bad);margin-left:auto', onclick: async () => { if (!confirm(`Remove ${d.name} from the menu?`)) return; await call('DELETE', `/dishes/${d.id}`); close(); drawMenu(); } }, 'Remove dish') : null));
}

// ---------- Free treats and rewards ----------
async function drawTreats() {
  const [m] = await Promise.all([call('GET', '/menu')]);
  const r = S.ov?.restaurant || {};
  const offers = h('div');
  for (const o of m.offers) {
    const inp = h('input', { value: o.name, maxlength: 80 });
    inp.addEventListener('change', () => call('PATCH', `/offers/${o.id}`, { name: inp.value }).then(() => toast('Saved')));
    offers.append(h('div', { class: 'row', style: 'margin-bottom:8px' }, h('div', { class: 'grow' }, inp),
      h('button', { class: o.active ? 'btn-soft btn-small' : 'btn-small', onclick: async () => { await call('PATCH', `/offers/${o.id}`, { active: !o.active }); drawTreats(); } }, o.active ? 'Turn off' : 'Turn on')));
  }
  const add = h('input', { placeholder: 'e.g. A free slice of cake', maxlength: 80 });
  const field = (key, label, help, attrs = {}) => {
    const inp = h('input', { value: r[key] || '', ...attrs });
    inp.addEventListener('change', async () => { try { await call('PATCH', '/restaurant', { [key]: inp.value }); toast('Saved'); poll(); } catch (e) { toast(e.message, 'bad'); } });
    return h('div', {}, h('label', {}, label), inp, help ? h('p', { class: 'small muted', style: 'margin-top:4px' }, help) : null);
  };
  app.replaceChildren(
    section('Free treats guests can pick', h('p', { class: 'muted' }, 'Guests choose one when they sign up, and use it on their next visit. About three works best.'), offers,
      h('div', { class: 'row' }, h('div', { class: 'grow' }, add), h('button', { onclick: async () => { try { await call('POST', '/offers', { name: add.value }); drawTreats(); } catch (e) { toast(e.message, 'bad'); } } }, 'Add'))),
    section('Rewards and welcome',
      field('name', 'Restaurant name', null, { maxlength: 80 }),
      field('welcome_line', 'Welcome line on the first screen', 'One warm sentence guests see when they scan.', { maxlength: 160 }),
      field('friend_reward', 'Bring-a-friend reward', 'What a guest gets when a friend they invited comes in and uses their treat. Make it bigger than the sign-up treat.', { maxlength: 120 }),
      field('birthday_gift', 'Birthday treat', 'Sent a week before their birthday, with a reminder 2 to 3 days before (once texting is switched on).', { maxlength: 120 }),
      field('google_review_url', 'Your Google review link', 'Guests who give 4 or 5 stars are invited to leave a Google review here. 1 to 3 stars come privately to you.', { placeholder: 'https://g.page/r/…', maxlength: 400 })),
    section('How long codes last', h('p', {}, `Sign-up and friend codes are good for ${r.offer_days || 21} days. Two days before one runs out, the guest gets one reminder and ${r.extension_days || 7} more days. After that, nothing until their birthday.`)));
}

// ---------- Ratings ----------
async function drawRatings() {
  const { ratings } = await call('GET', '/ratings');
  app.replaceChildren(section('Ratings', h('p', { class: 'muted' }, '4 and 5 stars are invited to Google. 1 to 3 stars come only to you, so you can put it right.'),
    ratings.length ? h('div', {}, ...ratings.map((g) => h('div', { class: 'line-item' }, h('div', {},
      h('strong', { style: 'color:#c8962e' }, '★'.repeat(g.stars) + '☆'.repeat(5 - g.stars)), ' ', h('span', { class: 'muted small' }, `${g.name || 'Guest'} · table ${g.table_no || '?'} · ${fmt(g.created_at)}`),
      g.comment ? h('p', { style: 'margin:6px 0 0' }, g.comment) : null), g.stars <= 3 ? h('span', { class: 'pill bad' }, 'Private') : h('span', { class: 'pill ok' }, 'Sent to Google')))) : h('p', { class: 'muted' }, 'No ratings yet.')));
}

// ---------- Texts (held) ----------
async function drawTexts() {
  const { texts } = await call('GET', '/texts');
  const label = { welcome: 'Welcome', extension: 'Code reminder', birthday_week: 'Birthday', birthday_follow: 'Birthday reminder', friend_reward: 'Friend reward' };
  app.replaceChildren(section('Text messages',
    h('div', { class: 'notice card' }, 'Texting is not switched on yet, so nothing has been sent. These are the messages that will go out once it is set up. Only guests who ticked the texting box are ever texted.'),
    texts.length ? h('div', {}, ...texts.map((t) => h('div', { class: 'line-item' }, h('div', {}, h('strong', {}, `${label[t.kind] || t.kind} to ${t.name}`), h('div', { class: 'small' }, t.body)), h('span', { class: 'pill warn' }, 'Waiting')))) : h('p', { class: 'muted' }, 'None yet.')));
}

// ---------- Tables and QR cards ----------
function drawTables() {
  const r = S.ov.restaurant;
  const origin = location.origin;
  const count = h('input', { type: 'number', min: 1, max: 300, value: r.tables_count || 10, style: 'max-width:120px' });
  const sheet = h('div', { class: 'qr-sheet' });
  const treat = r.welcome_line ? 'Scan for a free treat on your next visit' : '';
  const draw = () => {
    sheet.replaceChildren();
    const n = Math.max(1, Math.min(300, Number(count.value) || 1));
    for (let t = 1; t <= n; t++) {
      const url = `${origin}/r/${r.slug}?t=${t}`;
      const c = document.createElement('canvas');
      let art = c;
      try { drawTableCard(c, { url, name: r.name, table: t, treat }); } catch { art = h('p', { class: 'small' }, 'This browser cannot draw the code. Please open this page in Chrome, Safari or Edge to print.'); }
      sheet.append(h('div', { class: 'qr-card' }, art, h('div', { class: 'small muted', style: 'overflow-wrap:anywhere' }, `Table ${t} · ${url.replace(/^https?:\/\//, '')}`)));
    }
  };
  count.addEventListener('change', async () => { await call('PATCH', '/restaurant', { tables_count: count.value }).catch(() => {}); draw(); });
  const staffUrl = `${origin}/r/${r.slug}?staff=1`;
  app.replaceChildren(
    section('Table cards', h('p', { class: 'muted no-print' }, 'Each table gets its own code, so the kitchen knows where each order goes. Print them, cut them out and stand one on each table.'),
      h('div', { class: 'row no-print', style: 'margin-bottom:12px' }, h('label', { style: 'margin:0' }, 'How many tables?'), count, h('button', { onclick: () => print() }, 'Print the cards')), sheet),
    h('div', { class: 'card no-print' }, h('h2', {}, 'Staff sign-up'), h('p', {}, 'For guests with a paper menu: open this on a staff phone and sign them up for their free treat. It does not save anyone on the staff phone.'),
      h('div', { class: 'row' }, h('code', { class: 'grow', style: 'overflow-wrap:anywhere' }, staffUrl), h('a', { class: 'btn btn-small', href: staffUrl, target: '_blank', rel: 'noopener' }, 'Open'))));
  draw();
}

// ---------- Questions guests asked ----------
async function drawChats() {
  const { chat } = await call('GET', '/chats');
  const byVisit = new Map();
  for (const c of chat.slice().reverse()) { if (!byVisit.has(c.visit_id)) byVisit.set(c.visit_id, []); byVisit.get(c.visit_id).push(c); }
  app.replaceChildren(section('What guests asked the menu assistant', h('p', { class: 'muted' }, 'The last two days. Useful for spotting questions your menu should answer.'),
    byVisit.size ? h('div', {}, ...[...byVisit.values()].reverse().map((msgs) => h('div', { class: 'card', style: 'box-shadow:none' }, h('div', { class: 'small muted' }, `Table ${msgs[0].table_no || '?'} · ${fmt(msgs[0].created_at)}`),
      ...msgs.map((m) => h('p', { class: 'small', style: 'margin:6px 0;white-space:pre-line' }, h('strong', {}, m.role === 'diner' ? 'Guest: ' : 'Assistant: '), m.text))))) : h('p', { class: 'muted' }, 'No questions yet.')));
}

// ---------- Voice setup guide ----------
const GUIDE = [
  { say: `Hi, welcome to ${APP}. We're really glad to have you on board with the Marlon team. I'm here to help you get set up, step by step, so take your time. You can pause me, go back, or skip ahead whenever you like.`, title: 'Welcome', tab: null },
  { say: "First, let's make sure your restaurant's name and welcome line look right. The welcome line is the first thing your guests read when they scan the table code, so make it warm and sound like you.", title: 'Your name and welcome', tab: 'treats' },
  { say: "Next, your menu. Add your sections, like starters, mains and drinks, then your dishes with their prices. Please type the ingredients for every dish. The menu assistant answers allergy questions only from what you type, and it never guesses. If a dish has no ingredients, it tells the guest to ask their server.", title: 'Your menu and ingredients', tab: 'menu' },
  { say: "Now pick the free treats your guests can choose from when they sign up. About three works best, like a dessert, a drink and a small side. They use it on their next visit, which is what brings them back.", title: 'Free treats', tab: 'treats' },
  { say: "Here you set the bring-a-friend reward, and it should be a little bigger than the sign-up treat. Then the birthday treat. And paste your Google review link, so your happiest guests can tell the world.", title: 'Rewards and reviews', tab: 'treats' },
  { say: "Now your table cards. Tell me how many tables you have, then print the cards and stand one on each table. Each card knows its table number, so orders go to the kitchen with the right table.", title: 'Table cards', tab: 'tables' },
  { say: "Open your kitchen link on the tablet or screen in your kitchen. New orders appear there right away, by table. Your cooks tap once when they start cooking, and once more when it's ready.", title: 'The kitchen screen', tab: null },
  { say: "When a guest shows you a free-treat code, open Codes, type it in and tap to mark it used. Each code works once. If a friend they invited uses their treat, the person who invited them gets their reward automatically.", title: 'Using codes', tab: 'codes' },
  { say: "Last step. Scan one of your table cards with your own phone, ask the assistant for something, and send a test order. Watch it arrive in the kitchen, then tap Get the bill and see the alert appear here. That's it. You're all set, and we're always here if you need us.", title: 'Try it yourself', tab: null },
];
function openGuide(start = 0) {
  $('#guideBack')?.remove();
  let i = typeof start === 'number' ? start : 0, speaking = false;
  const synth = window.speechSynthesis;
  const bg = h('div', { class: 'sheet-bg' }); const sheet = h('div', { class: 'sheet' }); bg.append(sheet); document.body.append(bg);
  const stop = () => { try { synth?.cancel(); } catch { /* none */ } speaking = false; };
  const close = () => { stop(); bg.remove(); };
  const speak = () => {
    if (!synth) return;
    stop();
    const u = new SpeechSynthesisUtterance(GUIDE[i].say);
    const v = synth.getVoices().find((x) => /en[-_]US/i.test(x.lang) && /female|samantha|jenny|aria|google us/i.test(x.name)) || synth.getVoices().find((x) => /^en/i.test(x.lang));
    if (v) u.voice = v;
    u.rate = 0.95; u.onend = () => { speaking = false; draw(); };
    speaking = true; synth.speak(u); draw();
  };
  const draw = () => {
    const g = GUIDE[i];
    sheet.replaceChildren(
      h('div', { class: 'small muted' }, `Step ${i + 1} of ${GUIDE.length}`),
      h('h2', {}, g.title), h('p', {}, g.say),
      !synth ? h('p', { class: 'small muted' }, 'This device can\'t read aloud, so the guide is written out instead.') : null,
      h('div', { class: 'row', style: 'margin-top:10px' },
        synth ? h('button', { class: 'btn-soft', onclick: () => (speaking ? (stop(), draw()) : speak()) }, speaking ? 'Pause' : 'Read it to me') : null,
        g.tab ? h('button', { class: 'btn-ghost', onclick: () => {
          close(); go(g.tab);
          document.body.append(h('button', { id: 'guideBack', class: 'no-print', style: 'position:fixed;right:16px;bottom:16px;z-index:15;box-shadow:var(--shadow)', onclick: () => openGuide(i) }, `Back to the guide (step ${i + 1})`));
        } }, 'Show me where') : null),
      h('div', { class: 'row between', style: 'margin-top:16px' },
        h('button', { class: 'btn-plain', disabled: i === 0, onclick: () => { i--; speak(); draw(); } }, 'Back'),
        i < GUIDE.length - 1 ? h('button', { onclick: () => { i++; speak(); draw(); } }, 'Next step')
          : h('button', { class: 'btn-ok', onclick: async () => { close(); await call('PATCH', '/restaurant', { setup_done: true }).catch(() => {}); toast("You're all set!"); poll(); } }, "I'm all set")),
      h('button', { class: 'btn-plain btn-block', onclick: close }, 'Close the guide'));
  };
  draw(); speak();
}
$('#guideBtn').addEventListener('click', () => openGuide(0));

// ---------- start ----------
async function render() {
  try {
    if (S.tab === 'today') return drawToday();
    if (!S.ov) return;
    const fn = { codes: drawCodes, customers: drawCustomers, menu: drawMenu, treats: drawTreats, ratings: drawRatings, texts: drawTexts, tables: drawTables, chats: drawChats }[S.tab];
    await fn();
  } catch (e) { app.replaceChildren(h('div', { class: 'card' }, h('p', {}, e.message))); }
}
registerSW();
if (!KEY) noKey();
else {
  drawTabs();
  await poll();
  if (S.ov && (!S.ov.restaurant.setup_done || S.ov.restaurant.is_demo) && !store.get('kitora:guide-seen')) { store.set('kitora:guide-seen', true); openGuide(); }
  setInterval(poll, 5000);
}

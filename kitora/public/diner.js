// The diner's screens: free-treat offer, sign-up, code, AI chat menu, plain menu, order tray, bill and rating.
import { $, h, api, money, toast, randomId, store, registerSW, chime } from './shared/common.js';
import { answer } from './shared/menu-ai.js';
import { APP, COMPANY } from './shared/brand.js';

const parts = location.pathname.split('/').filter(Boolean); // r, slug, [i, token]
const slug = (parts[1] || '').toLowerCase();
const inviteToken = parts[2] === 'i' ? parts[3] : null;
const qs = new URLSearchParams(location.search);
const STAFF = qs.get('staff') === '1';
const app = $('#app');
const K = (k) => `kitora:${slug}:${k}`;

const S = {
  menu: null, visit: null, table: qs.get('t') || '', diner: null, inviter: null, consent: '',
  offline: false, mode: '', orders: [], bill: null, rated: null, lastStatus: {}, chatLog: [],
};
const device = STAFF ? null : (store.get('kitora:device') || (() => { const d = randomId(32); store.set('kitora:device', d); return d; })());

// ---------- helpers ----------
const dish = (id) => S.menu.dishes.find((d) => d.id === Number(id));
const sectionName = (id) => (S.menu.sections.find((s) => s.id === id) || {}).name || '';
const first = (n) => String(n || '').split(' ')[0];
const R = () => S.menu.restaurant;
function setOffline(on) { S.offline = on; $('#offline').classList.toggle('hidden', !on); }
function clear() { app.replaceChildren(); window.scrollTo(0, 0); }
function composer(show, withAsk = true) {
  $('#composer').classList.toggle('hidden', !show);
  $('#ask').classList.toggle('hidden', !withAsk);
  renderTrayBar();
}

// ---------- tray (the order being built) ----------
const trayKey = () => K(`tray:${S.visit}`);
const tray = () => store.get(trayKey(), { items: [], note: '' });
function saveTray(t) { store.set(trayKey(), t); renderTrayBar(); }
function addToTray(dishId, qty = 1, quiet = false) {
  const d = dish(dishId); if (!d) return;
  const t = tray();
  const it = t.items.find((i) => i.dish_id === d.id);
  if (it) it.qty = Math.min(20, it.qty + qty); else t.items.push({ dish_id: d.id, qty, note: '' });
  saveTray(t);
  if (!quiet) toast(`${d.name} added to your order`);
}
function trayTotal(t = tray()) { return t.items.reduce((s, i) => s + (dish(i.dish_id)?.price_cents || 0) * i.qty, 0); }
function renderTrayBar() {
  const t = S.visit ? tray() : { items: [] };
  const n = t.items.reduce((s, i) => s + i.qty, 0);
  $('#traybar').classList.toggle('hidden', !n);
  $('#traytext').textContent = `${n} item${n === 1 ? '' : 's'} · ${money(trayTotal(t))}`;
}

function openSheet(build) {
  const bg = h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target === bg) bg.remove(); } });
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' });
  bg.append(sheet); document.body.append(bg);
  const close = () => bg.remove();
  build(sheet, close);
  return close;
}

function openTray() {
  openSheet((sheet, close) => {
    const draw = () => {
      const t = tray();
      sheet.replaceChildren(h('h2', {}, 'Your order'));
      if (!t.items.length) { sheet.append(h('p', { class: 'muted' }, 'Nothing here yet.'), h('button', { class: 'btn-ghost btn-block', onclick: close }, 'Back to the menu')); return; }
      for (const it of t.items) {
        const d = dish(it.dish_id); if (!d) continue;
        const note = h('input', { value: it.note || '', maxlength: 120, placeholder: 'Note for the kitchen (optional)', 'aria-label': `Note for ${d.name}` });
        note.addEventListener('change', () => { const tt = tray(); const x = tt.items.find((i) => i.dish_id === d.id); if (x) { x.note = note.value; saveTray(tt); } });
        const qty = (delta) => { const tt = tray(); const x = tt.items.find((i) => i.dish_id === d.id); x.qty += delta; if (x.qty < 1) tt.items = tt.items.filter((i) => i !== x); saveTray(tt); draw(); };
        sheet.append(h('div', { class: 'line-item' },
          h('div', {}, h('strong', {}, d.name), h('div', { class: 'small muted' }, money(d.price_cents))),
          h('div', { class: 'qty' }, h('button', { type: 'button', 'aria-label': 'One less', onclick: () => qty(-1) }, '−'), h('strong', {}, it.qty), h('button', { type: 'button', 'aria-label': 'One more', onclick: () => qty(1) }, '+')),
          h('div', { style: 'grid-column:1/-1' }, note)));
      }
      const gen = h('input', { value: t.note || '', maxlength: 200, placeholder: 'Anything else for the kitchen? e.g. less salt' });
      gen.addEventListener('change', () => { const tt = tray(); tt.note = gen.value; saveTray(tt); });
      const tableIn = h('input', { value: S.table, maxlength: 12, inputmode: 'numeric', placeholder: 'Table number' });
      sheet.append(
        h('label', {}, 'Note for the whole order'), gen,
        S.table ? h('p', { class: 'small muted', style: 'margin-top:10px' }, `Table ${S.table}`) : h('div', {}, h('label', {}, 'Which table are you at?'), tableIn),
        h('div', { class: 'row between', style: 'margin:14px 0' }, h('strong', {}, 'Total'), h('strong', {}, money(trayTotal(t)))),
        h('p', { class: 'small muted' }, 'You pay your server at the end, as usual.'),
        h('button', { class: 'btn-block', id: 'sendOrder', onclick: async () => {
          if (!S.table) { S.table = tableIn.value.trim(); if (!S.table) { toast('Please add your table number', 'bad'); return; } }
          close(); await sendOrder();
        } }, 'Send to kitchen'),
        h('button', { class: 'btn-plain btn-block', onclick: close }, 'Keep looking'));
    };
    draw();
  });
}

// Orders wait in an outbox until they reach the kitchen, so a dropped connection never loses one.
const OUTBOX = 'kitora:outbox';
async function sendOrder() {
  const t = tray(); if (!t.items.length) return;
  const body = { visit_id: S.visit, table: S.table, items: t.items.map(({ dish_id, qty, note }) => ({ dish_id, qty, note })), note: t.note, client_ref: randomId(20) };
  store.set(OUTBOX, [...store.get(OUTBOX, []), { slug, body, at: Date.now() }]);
  saveTray({ items: [], note: '' });
  const sent = await flushOutbox();
  if (sent) { toast('Sent to the kitchen'); botSay(`Your order is with the kitchen now. I'll let you know here when it's ready. You can keep adding things any time.`); }
  else { toast('Saved. It goes to the kitchen when you are back online.'); botSay("You're offline right now, so I've saved your order. It goes to the kitchen the moment the connection is back. If you're in a hurry, please tell your server."); }
  refreshVisit();
}
let flushing = false;
async function flushOutbox() {
  if (flushing) return false; flushing = true;
  let allSent = true;
  try {
    for (const job of store.get(OUTBOX, [])) {
      try {
        await api('POST', `/api/r/${job.slug}/order`, job.body);
        store.set(OUTBOX, store.get(OUTBOX, []).filter((j) => j.body.client_ref !== job.body.client_ref));
      } catch (e) {
        if (e.status === 0) { allSent = false; setOffline(true); break; }
        store.set(OUTBOX, store.get(OUTBOX, []).filter((j) => j.body.client_ref !== job.body.client_ref));
        toast(e.message, 'bad'); allSent = false;
      }
    }
  } finally { flushing = false; }
  if (allSent) setOffline(false);
  return allSent;
}
addEventListener('online', () => { setOffline(false); flushOutbox().then(refreshVisit); });
setInterval(() => { if (store.get(OUTBOX, []).length) flushOutbox(); }, 15000);

// ---------- order status, bill, rating ----------
const STATUS = { new: ['Sent to the kitchen', ''], cooking: ['Being cooked', 'warn'], ready: ['Ready! On its way to you', 'ok'], served: ['Served', 'ok'] };
async function refreshVisit() {
  if (!S.visit || S.offline) return;
  try {
    const v = await api('GET', `/api/r/${slug}/visit/${S.visit}`);
    for (const o of v.orders) {
      if (o.status === 'ready' && S.lastStatus[o.id] && S.lastStatus[o.id] !== 'ready') { chime(); toast(`Order ${o.number} is ready!`); }
      S.lastStatus[o.id] = o.status;
    }
    S.orders = v.orders; S.bill = v.bill; S.rated = v.rated;
    renderStatus();
  } catch { /* try again on the next tick */ }
}
setInterval(() => { if (S.orders.some((o) => o.status !== 'served') || (S.bill && !S.bill.done_at)) refreshVisit(); }, 8000);

function renderStatus() {
  const box = $('#status'); if (!box) return;
  box.replaceChildren();
  if (!S.orders.length && !S.bill) return;
  const card = h('div', { class: 'card' }, h('h3', {}, 'Your table'));
  for (const o of S.orders) {
    const [label, tone] = STATUS[o.status] || [o.status, ''];
    card.append(h('div', { class: 'row between', style: 'padding:4px 0' },
      h('span', {}, `Order ${o.number}: ${o.items.map((i) => `${i.qty > 1 ? i.qty + ' × ' : ''}${i.name}`).join(', ')}`),
      h('span', { class: `pill ${tone}` }, label)));
  }
  if (S.orders.length) card.append(h('div', { class: 'row between small muted', style: 'margin-top:6px' }, h('span', {}, 'So far'), h('span', {}, money(S.orders.reduce((s, o) => s + o.total_cents, 0)))));
  if (S.bill) card.append(h('p', { class: 'small', style: 'margin:8px 0 0' }, S.bill.done_at ? 'Your bill has been brought over. Thank you!' : 'Your server knows you would like the bill and is on the way.'));
  if (S.bill && S.rated === null) card.append(h('button', { class: 'btn-soft btn-block', style: 'margin-top:10px', onclick: openRating }, 'Rate your meal'));
  box.append(card);
}

async function askBill() {
  if (S.offline) { toast("You're offline. Please wave to your server for the bill.", 'bad'); return; }
  try {
    await api('POST', `/api/r/${slug}/bill`, { visit_id: S.visit, table: S.table });
    S.bill = S.bill && !S.bill.done_at ? S.bill : { created_at: Date.now(), done_at: null };
    toast('Your server is on the way with the bill');
    renderStatus();
    if (S.rated === null) setTimeout(openRating, 600);
  } catch (e) { toast(e.message, 'bad'); }
}
$('#billBtn').addEventListener('click', askBill);

function openRating() {
  openSheet((sheet, close) => {
    let stars = 0;
    const row = h('div', { class: 'stars', role: 'radiogroup', 'aria-label': 'Your rating' });
    const after = h('div', { style: 'margin-top:14px' });
    for (let i = 1; i <= 5; i++) row.append(h('button', { type: 'button', 'aria-label': `${i} star${i > 1 ? 's' : ''}`, onclick: () => pick(i) }, '★'));
    const pick = (n) => {
      stars = n;
      [...row.children].forEach((b, i) => b.classList.toggle('on', i < n));
      after.replaceChildren();
      if (n >= 4) {
        after.append(h('button', { class: 'btn-block', onclick: async () => {
          const res = await submit(''); if (!res) return;
          sheet.replaceChildren(h('div', { class: 'center' }, h('div', { class: 'hero-emoji' }, '💛'), h('h2', {}, 'Thank you so much!'),
            res.google_url ? h('div', {}, h('p', {}, 'It would mean a lot if you shared that on Google. It takes a few seconds.'), h('a', { class: 'btn btn-block', href: res.google_url, target: '_blank', rel: 'noopener' }, 'Leave a Google review')) : h('p', {}, 'We hope to see you again soon.'),
            h('button', { class: 'btn-plain btn-block', onclick: close }, 'Close')));
        } }, 'Send my rating'));
      } else {
        const text = h('textarea', { maxlength: 1000, placeholder: 'What could we have done better?' });
        after.append(h('p', { class: 'small muted' }, 'We are sorry it wasn\'t great. This goes straight to the owner, privately, so they can put it right.'), text,
          h('button', { class: 'btn-block', style: 'margin-top:10px', onclick: async () => {
            const res = await submit(text.value); if (!res) return;
            sheet.replaceChildren(h('div', { class: 'center' }, h('h2', {}, 'Thank you for telling us'), h('p', {}, 'The owner will read this personally.'), h('button', { class: 'btn-plain btn-block', onclick: close }, 'Close')));
          } }, 'Send to the owner'));
      }
    };
    const submit = async (comment) => {
      try { const r = await api('POST', `/api/r/${slug}/rating`, { visit_id: S.visit, stars, comment }); S.rated = stars; renderStatus(); return r; }
      catch (e) { toast(e.message, 'bad'); return null; }
    };
    sheet.append(h('h2', { class: 'center' }, 'How was everything tonight?'), row, after, h('button', { class: 'btn-plain btn-block', style: 'margin-top:8px', onclick: close }, 'Not now'));
  });
}

// ---------- dish cards ----------
function dishCard(d) {
  const ingr = h('div', { class: 'ingr hidden' }, d.ingredients ? `What's in it: ${d.ingredients}` : 'The kitchen hasn\'t listed the ingredients for this one. Please ask your server.');
  return h('div', { class: 'dish' },
    h('div', { class: 'name' }, d.name), h('div', { class: 'price' }, money(d.price_cents)),
    d.description ? h('div', { class: 'desc' }, d.description) : null,
    ingr,
    h('div', { class: 'acts' },
      h('button', { class: 'btn-plain btn-small', type: 'button', onclick: () => ingr.classList.toggle('hidden') }, "What's in it?"),
      h('button', { class: 'btn-small', type: 'button', onclick: () => addToTray(d.id) }, 'Add')));
}

// ---------- chat ----------
const chatKey = () => K(`chat:${S.visit}`);
function botSay(text, extra = {}) { pushMsg({ role: 'bot', text, ...extra }); }
function pushMsg(m) {
  S.chatLog.push(m); store.set(chatKey(), S.chatLog.slice(-40));
  const box = $('#chat'); if (box) { box.append(renderMsg(m)); requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight)); }
}
function renderMsg(m) {
  const wrapEl = h('div', { class: 'stack' });
  wrapEl.append(h('div', { class: `msg ${m.role === 'me' ? 'me' : 'bot'}` }, m.text));
  const ds = (m.dishes || []).map(dish).filter(Boolean);
  if (ds.length) wrapEl.append(h('div', { class: 'dishes' }, ds.map(dishCard)));
  if (m.chips && m.chips.length) wrapEl.append(h('div', { class: 'chips' }, m.chips.map((c) => h('button', { class: 'chip', type: 'button', onclick: () => ask(`Show me the ${c.toLowerCase()}`) }, c))));
  return wrapEl;
}
async function ask(text) {
  text = String(text || '').trim(); if (!text) return;
  pushMsg({ role: 'me', text });
  const typing = h('div', { class: 'msg bot typing' }, '…'); $('#chat').append(typing);
  const ctx = { name: S.diner?.first_name || '', lastOrderDishIds: (S.diner?.last_order || []).map((i) => i.dish_id) };
  let out;
  try {
    if (S.offline) throw Object.assign(new Error(), { status: 0 });
    out = await api('POST', `/api/r/${slug}/chat`, { visit_id: S.visit, message: text });
  } catch (e) {
    if (e.status && e.status !== 0) { typing.remove(); botSay(e.message); return; }
    setOffline(true);
    out = answer(text, S.menu, ctx); // same assistant, running on the phone with the menu it already has
  }
  typing.remove();
  for (const a of out.add || []) addToTray(a.dish_id, a.qty, true);
  if (out.notes && out.notes.length) { const t = tray(); t.note = [t.note, ...out.notes].filter(Boolean).join(', '); saveTray(t); }
  botSay(out.text, { dishes: out.dishes, chips: out.chips });
  if (out.intent === 'bill') askBill();
  if ((out.add || []).length) setTimeout(openTray, 400);
}
$('#ask').addEventListener('submit', (e) => { e.preventDefault(); const i = $('#askInput'); const v = i.value; i.value = ''; ask(v); });
$('#trayOpen').addEventListener('click', openTray);

function showChat() {
  S.mode = 'chat'; clear(); $('#billBtn').classList.remove('hidden');
  app.append(h('div', { id: 'welcomeCards' }), h('div', { id: 'status' }), h('div', { class: 'chat', id: 'chat', 'aria-live': 'polite' }));
  renderWelcomeCards(); renderStatus();
  composer(true, true);
  S.chatLog = store.get(chatKey(), []);
  if (S.chatLog.length) S.chatLog.forEach((m) => $('#chat').append(renderMsg(m)));
  else {
    const g = answer('hi', S.menu, { name: S.diner?.first_name || '' });
    botSay(g.text, { dishes: g.dishes, chips: g.chips });
  }
  const pm = h('button', { class: 'btn-plain btn-small', type: 'button', onclick: showPlain }, 'See the full menu instead');
  app.prepend(h('div', { class: 'row', style: 'justify-content:flex-end' }, pm));
}

function renderWelcomeCards() {
  const box = $('#welcomeCards'); if (!box || !S.diner) return;
  box.replaceChildren();
  const d = S.diner;
  if (d.visits > 1) box.append(h('p', {}, h('strong', {}, `Welcome back, ${d.first_name}!`), ' Lovely to see you again.'));
  for (const c of d.codes || []) {
    box.append(h('div', { class: 'card ticket' }, h('div', { class: 'small muted' }, c.kind === 'birthday' ? 'Your birthday treat' : c.kind === 'friend' ? 'Thanks for bringing a friend' : 'Your free treat'),
      h('strong', {}, c.reward), h('div', { class: 'code' }, c.code), h('div', { class: 'small muted' }, `Show this to your server. Good until ${c.expires_on}.`)));
  }
  if (d.visits >= 2 && R().friend_reward) {
    const msg = `I love ${R().name}! Here's a free treat for your first visit: ${d.invite_url}`;
    box.append(h('div', { class: 'card' }, h('h3', {}, 'Bring a friend, get a bigger treat'),
      h('p', {}, `Send a friend your link. When they sign up and come in for their free treat, you get: ${R().friend_reward}. It shows up here by itself.`),
      h('div', { class: 'row' },
        h('a', { class: 'btn', href: `https://wa.me/?text=${encodeURIComponent(msg)}`, target: '_blank', rel: 'noopener' }, 'Send on WhatsApp'),
        h('button', { class: 'btn-ghost', type: 'button', onclick: async () => {
          try { if (navigator.share) await navigator.share({ text: msg }); else { await navigator.clipboard.writeText(d.invite_url); toast('Link copied'); } } catch { /* closed */ }
        } }, 'Share another way'))));
  }
}

// ---------- plain menu ----------
function showPlain() {
  S.mode = 'plain'; clear(); $('#billBtn').classList.remove('hidden');
  app.append(h('div', { id: 'status' }));
  renderStatus();
  if (!S.diner && !STAFF && S.menu.offers.length) {
    app.append(h('div', { class: 'card row between' }, h('span', {}, '🎁 Changed your mind? Get a free treat on your next visit.'), h('button', { class: 'btn-soft btn-small', onclick: showSignup }, 'Get my treat')));
  }
  app.append(h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { class: 'btn-plain btn-small', onclick: showChat }, 'Ask the menu assistant')));
  const nav = h('div', { class: 'chips', style: 'margin-bottom:12px' });
  app.append(nav);
  for (const s of S.menu.sections) {
    const ds = S.menu.dishes.filter((d) => d.section_id === s.id);
    if (!ds.length) continue;
    const id = `sec-${s.id}`;
    nav.append(h('button', { class: 'chip', type: 'button', onclick: () => document.getElementById(id).scrollIntoView({ behavior: 'smooth' }) }, s.name));
    app.append(h('h2', { id, style: 'margin-top:18px;scroll-margin-top:70px' }, s.name), h('div', { class: 'dishes' }, ds.map(dishCard)));
  }
  composer(true, false);
}

// ---------- offer and sign-up ----------
function showOffer() {
  S.mode = 'offer'; clear(); composer(false);
  const offers = S.menu.offers;
  app.append(h('div', { class: 'card center' },
    h('div', { class: 'hero-emoji' }, '🎁'),
    S.inviter ? h('p', { class: 'pill ok' }, `${S.inviter} invited you`) : null,
    h('h1', {}, `Welcome to ${R().name}!`),
    R().welcome_line ? h('p', { class: 'muted' }, R().welcome_line) : null,
    h('h2', { style: 'margin-top:12px' }, 'Would you like a free treat on your next visit?'),
    h('p', { class: 'muted' }, `Pick one: ${offers.map((o) => o.name.toLowerCase()).join(', ')}. It takes about 30 seconds.`),
    h('div', { class: 'stack' },
      h('button', { class: 'btn-block', onclick: showSignup }, 'Yes, please'),
      h('button', { class: 'btn-ghost btn-block', onclick: () => { store.set(K('passed'), Date.now()); showPlain(); } }, "I'll pass"))));
  app.append(brandFooter());
}

function showSignup() {
  S.mode = 'signup'; clear(); composer(false);
  const err = {};
  const field = (labelText, input, key) => { err[key] = h('div', { class: 'field-error', 'aria-live': 'polite' }); return h('div', {}, h('label', { for: input.id }, labelText), input, err[key]); };
  const offers = S.menu.offers;
  const offerBox = h('div', {}, offers.map((o, i) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'offer', value: o.id, checked: i === 0 }), o.name)));
  const name = h('input', { id: 'su-name', autocomplete: 'name', maxlength: 60, required: true });
  const phone = h('input', { id: 'su-phone', type: 'tel', autocomplete: 'tel', inputmode: 'tel', placeholder: '(555) 123-4567', required: true });
  const email = h('input', { id: 'su-email', type: 'email', autocomplete: 'email', placeholder: 'Optional' });
  const month = h('select', { id: 'su-month', 'aria-label': 'Birthday month' }, h('option', { value: '' }, 'Month'), ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map((m, i) => h('option', { value: i + 1 }, m)));
  const day = h('select', { id: 'su-day', 'aria-label': 'Birthday day' }, h('option', { value: '' }, 'Day'), Array.from({ length: 31 }, (_, i) => h('option', { value: i + 1 }, i + 1)));
  const consent = h('input', { type: 'checkbox', id: 'su-consent' });
  const btn = h('button', { class: 'btn-block', type: 'submit' }, 'Get my free treat');
  const form = h('form', { class: 'card', novalidate: true },
    h('h1', {}, STAFF ? 'Sign up a guest' : 'Your free treat'),
    h('p', { class: 'muted' }, STAFF ? 'For guests using a paper menu. Their code shows on this screen.' : 'Pick your treat. We\'ll give you a code for your next visit.'),
    offerBox, err.offer = h('div', { class: 'field-error' }),
    field('Your name', name, 'name'), field('Mobile number', phone, 'phone'), field('Email', email, 'email'),
    h('label', {}, 'Birthday (for a birthday treat)'), h('div', { class: 'row' }, h('div', { class: 'grow' }, month), h('div', { class: 'grow' }, day)), err.birthday = h('div', { class: 'field-error' }),
    h('label', { class: 'check', style: 'margin-top:16px' }, consent, h('span', { class: 'small' }, S.consent)),
    h('div', { style: 'margin-top:16px' }, btn),
    h('button', { class: 'btn-plain btn-block', type: 'button', onclick: () => (STAFF ? location.reload() : (S.diner ? showChat() : showPlain())) }, STAFF ? 'Clear' : 'Not now, show me the menu'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    Object.values(err).forEach((x) => { x.textContent = ''; });
    if (S.offline) { toast("You're offline. Please try again in a moment.", 'bad'); return; }
    btn.disabled = true; btn.textContent = 'One moment…';
    try {
      const res = await api('POST', `/api/r/${slug}/signup`, {
        name: name.value, phone: phone.value, email: email.value, bday_month: month.value, bday_day: day.value,
        offer_id: form.querySelector('input[name=offer]:checked')?.value, consent: consent.checked,
        device: STAFF ? undefined : device, staff: STAFF || undefined, visit_id: STAFF ? undefined : S.visit, invite: inviteToken || undefined,
      });
      if (res.already) return showAlready();
      if (!STAFF) S.diner = res.diner;
      showCode(res.code);
    } catch (ex) {
      const errors = ex.data?.errors || {};
      for (const [k, v] of Object.entries(errors)) if (err[k]) err[k].textContent = v;
      if (!Object.keys(errors).length) toast(ex.message, 'bad');
      btn.disabled = false; btn.textContent = 'Get my free treat';
    }
  });
  app.append(form, brandFooter());
}

function showAlready() {
  clear();
  app.append(h('div', { class: 'card center' }, h('div', { class: 'hero-emoji' }, '👋'), h('h2', {}, 'You\'re already signed up'),
    h('p', {}, 'That number is already part of the family, so your treat is already set. If you can\'t find your code, your server can look it up for you.'),
    h('button', { class: 'btn-block', onclick: () => (STAFF ? location.reload() : showChat()) }, STAFF ? 'Sign up another guest' : 'Show me the menu')));
}

function showCode(code) {
  S.mode = 'code'; clear(); composer(false);
  app.append(h('div', { class: 'card center' },
    h('div', { class: 'hero-emoji' }, '🎉'),
    h('h1', {}, STAFF ? 'All set!' : `You're in, ${S.diner?.first_name || 'friend'}!`),
    h('div', { class: 'ticket', style: 'margin:14px 0' }, h('div', { class: 'small muted' }, 'Free on your next visit'), h('strong', {}, code.reward), h('div', { class: 'code' }, code.code), h('div', { class: 'small muted' }, `Good until ${code.expires_on}. One use.`)),
    h('p', {}, STAFF ? 'Show this code to the guest, or write it on their receipt.' : 'Show this code to your server next time. We\'ll keep it right here on this phone for you, too.'),
    STAFF ? h('button', { class: 'btn-block', onclick: () => location.reload() }, 'Sign up another guest')
      : h('button', { class: 'btn-block', onclick: showChat }, 'Now, what can I get you tonight?')));
}

function brandFooter() { return h('footer', { class: 'brand' }, `${APP} · ${COMPANY}`); }

// ---------- start ----------
async function boot() {
  registerSW();
  if (!slug) { app.replaceChildren(h('p', { class: 'center' }, 'Please scan the code on your table.')); return; }
  const saved = store.get(K('visit'));
  const resume = saved && Date.now() - saved.at < 5 * 3600000 && (!S.table || saved.table === S.table) && !STAFF ? saved.id : undefined;
  try {
    const res = await api('POST', `/api/r/${slug}/start`, { table: S.table, device: device || undefined, invite: inviteToken || undefined, resume });
    S.menu = res.menu; S.visit = res.visit_id; S.table = res.table || S.table; S.diner = res.diner; S.inviter = res.inviter; S.consent = res.consent_text;
    store.set(K('menu'), S.menu); store.set(K('consent'), S.consent); store.set(K('diner'), S.diner);
    if (!STAFF) store.set(K('visit'), { id: S.visit, table: S.table, at: saved && saved.id === S.visit ? saved.at : Date.now() });
  } catch (e) {
    if (e.status !== 0) { app.replaceChildren(h('div', { class: 'card center' }, h('h2', {}, 'Sorry about this'), h('p', {}, e.message))); $('#rname').textContent = 'Menu'; return; }
    S.menu = store.get(K('menu'));
    if (!S.menu) { app.replaceChildren(h('div', { class: 'card center' }, h('h2', {}, "You're offline"), h('p', {}, "We couldn't load the menu. Please check your connection or ask your server for a menu."))); return; }
    setOffline(true);
    S.consent = store.get(K('consent'), ''); S.diner = store.get(K('diner'));
    S.visit = saved?.id || null;
  }
  document.title = `${R().name} · Menu`;
  $('#rname').textContent = R().name;
  $('#logo').textContent = R().name.replace(/^the\s+/i, '').charAt(0).toUpperCase();
  $('#rsub').textContent = STAFF ? 'Staff sign-up' : (S.table ? `Table ${S.table}` : (R().is_demo ? 'Sample restaurant' : ''));
  if (STAFF) return showSignup();
  refreshVisit();
  flushOutbox();
  if (S.diner) return showChat();
  const passed = store.get(K('passed'));
  if (passed && Date.now() - passed < 12 * 3600000) return showPlain();
  if (S.offline || !S.menu.offers.length) return showPlain();
  showOffer();
}
boot();

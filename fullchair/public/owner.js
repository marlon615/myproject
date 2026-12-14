// FullChair private owner dashboard. Only the owner key opens it.
import {
  h, mount, api, money, fmtDate, ago, initials, phonePretty, toast, sheet, confirmSheet, busy, field, input, select, copyText, toCents, centsToInput, registerSW,
} from '/common.js';
import { cardEligible } from '/paypal-buttons.js';
import { tradeName } from '/trades.js';

const $top = document.getElementById('top');
const $view = document.getElementById('view');
const S = { data: null, q: '', filter: 'all' };

const ACCESS = {
  active: ['Paid', 'good'], trial: ['Trial', 'gold'], grace: ['Due', 'warn'], unpaid: ['Unpaid · off', 'bad'], off: ['Switched off', 'bad'],
};

function topbar(sub) {
  mount($top, h('div.row.between',
    h('div.grow', h('div.title', 'FullChair Owner'), sub ? h('div.sub', sub) : null),
    S.data ? h('button.btn.xs.ghost', { onclick: logout }, 'Log out') : null));
}

function loginView(msg) {
  S.data = null;
  topbar('Private');
  const key = input({ type: 'password', autocomplete: 'current-password', placeholder: 'Owner key' });
  const err = h('div.err' + (msg ? '' : '.hidden'), msg || '');
  const go = (btn) => busy(btn, async () => {
    try {
      await api('POST', '/api/owner/login', { key: key.value });
      load();
    } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
  const btn = h('button.btn.primary.block', { onclick: (e) => go(e.currentTarget) }, 'Open dashboard');
  key.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(btn); });
  mount($view, h('div.authbox.stack', { style: { marginTop: '40px' } }, h('h2', 'Owner login'), h('p.muted.small', 'For the FullChair owner only.'), key, err, btn));
  setTimeout(() => key.focus(), 50);
}

async function logout() {
  await api('POST', '/api/owner/logout').catch(() => {});
  loginView();
}

async function load() {
  try {
    S.data = await api('GET', '/api/owner/overview');
  } catch (e) {
    if (e.status === 401) return loginView();
    mount($view, h('div.empty', h('p', e.message), h('button.btn', { onclick: load }, 'Try again')));
    return;
  }
  draw();
}

function cur(c) { return c || S.data.summary.currency || 'USD'; }

function draw() {
  const d = S.data;
  const s = d.summary;
  topbar(`${s.workers} business${s.workers === 1 ? '' : 'es'} signed up`);
  const q = input({ type: 'search', placeholder: 'Search name, email, phone or link', value: S.q });
  const listBox = h('div');
  const drawList = () => {
    const term = S.q.trim().toLowerCase();
    const rows = d.workers.filter((w) => {
      if (S.filter === 'due' && !['grace', 'unpaid'].includes(w.access.state)) return false;
      if (S.filter === 'unpaid' && w.paid_this_month) return false;
      if (S.filter === 'trial' && w.access.state !== 'trial') return false;
      if (S.filter === 'off' && w.access.usable) return false;
      if (!term) return true;
      return [w.business_name, w.email, w.phone, w.slug].some((x) => String(x || '').toLowerCase().includes(term));
    });
    mount(listBox, rows.length ? h('div.list', rows.map(workerRow)) : h('div.empty', h('p', 'No businesses match.')));
  };
  q.addEventListener('input', () => { S.q = q.value; drawList(); });
  const filters = [['all', 'All'], ['unpaid', 'Not paid this month'], ['due', 'Due or unpaid'], ['trial', 'Trial'], ['off', 'Off']];
  const chips = h('div.row', { style: { flexWrap: 'wrap', gap: '6px' } }, filters.map(([v, l]) => h('button.chip', {
    class: S.filter === v ? 'gold' : '', style: { cursor: 'pointer', border: 0 },
    onclick: () => { S.filter = v; draw(); },
  }, l)));
  const plan = d.plans.find((p) => p.id === 'standard') || d.plans[0];
  const bill = d.billing || {};
  mount($view, h('div.stack',
    plan ? h('div.card.gold.stack-sm',
      h('div.row.between', h('h3', 'FullChair plan'), h('b', `${money(plan.price_cents, plan.currency)} a month`)),
      h('p.small.muted', `Each business starts with a ${bill.trial_days || 14}-day free trial, then pays ${money(plan.price_cents, plan.currency)} a month on their My plan page.`),
      h('p.small', bill.online_ready ? h('span.good', `✓ Online payments connected (${bill.provider === 'paypal' ? 'PayPal' : bill.provider})`) : h('span.warn', 'Online payments are not connected yet. Mark payments by hand for now.'))) : null,
    paypalCard(bill.paypal, bill.grace_days),
    h('div.stats.three',
      stat(s.workers, 'Signed up'), stat(s.paying, 'Paying', 'good'), stat(s.trial, 'On trial'),
      stat(s.due, 'Due or unpaid', s.due ? 'warn' : ''), stat(s.off, 'Switched off', s.off ? 'bad' : ''),
      stat(money(s.collected_this_month_cents, cur()), 'Collected this month', 'good')),
    h('p.small.muted', `Monthly value of paying businesses: ${money(s.monthly_value_cents, cur())}`),
    visitsCard(d.visits),
    q, chips, listBox,
    h('div.section-label', 'Latest fee payments'),
    (d.recent_payments || []).length ? h('div.list', d.recent_payments.slice(0, 15).map((p) => h('button.item', { onclick: () => workerSheet(p.worker_id) },
      h('div.grow', h('div.ellipsis', p.business_name), h('div.small.muted', `${p.provider === 'paypal' ? 'PayPal' : (METHOD[p.method] || p.method)} · ${fmtDate(new Date(p.created_at).toISOString().slice(0, 10), { year: true })} · covers ${fmtDate(p.period_from)} to ${fmtDate(p.period_to)}`)),
      h('div.num.good', money(p.amount_cents, p.currency))))) : h('p.small.muted', 'No fee payments yet.'),
    h('div.section-label', 'Plans'),
    h('div.list', d.plans.map((p) => h('button.item', { onclick: () => planSheet(p) },
      h('div.grow', h('div', p.name), h('div.small.muted', p.description || p.id)),
      h('div.num', `${money(p.price_cents, p.currency)}/mo`), h('span.chev', '›')))),
    h('p.tiny.faint.center', 'FullChair · M. D. Williams Enterprise')));
  drawList();
}

const METHOD = { online: 'Online', card: 'Card', bank: 'Bank transfer', cash: 'Cash', free: 'Free month', lynk: 'Lynk' };
const PP_STATUS = { ACTIVE: ['PayPal on', 'good'], APPROVED: ['PayPal on', 'good'], APPROVAL_PENDING: ['PayPal not finished', 'warn'], SUSPENDED: ['PayPal payment failed', 'bad'], CANCELLED: ['PayPal stopped', ''], EXPIRED: ['PayPal ended', ''] };

function paypalCard(pp, graceDays = 3) {
  if (!pp) return null;
  if (pp.connected) {
    return h('div.card.stack-sm',
      h('div.row.between', h('h3', 'PayPal'), h('span.chip.good', pp.mode === 'sandbox' ? 'Connected · test mode' : 'Connected')),
      h('p.small.muted', `Businesses tap Pay with PayPal on My plan. Their free days come first, then PayPal takes the monthly fee by itself and it shows below. If payments stop, their booking link pauses after ${graceDays} grace day${graceDays === 1 ? '' : 's'}.`),
      h('p.tiny.faint', `PayPal app ${pp.client_id_hint || ''}${pp.connected_at ? ` · connected ${fmtDate(new Date(pp.connected_at).toISOString().slice(0, 10), { year: true })}` : ''}`),
      cardCheck(),
      pp.from === 'dashboard' ? h('div.btns',
        h('button.btn.ghost', { onclick: () => paypalSheet(pp) }, 'Change keys'),
        h('button.btn.ghost.bad', { onclick: (e) => busy(e.currentTarget, async () => {
          if (!(await confirmSheet('Disconnect PayPal?', 'Businesses can no longer start PayPal payments. Payments already set up keep running in PayPal, but FullChair stops hearing about them until you connect again.', 'Disconnect', 'bad'))) return;
          await api('DELETE', '/api/owner/paypal'); toast('PayPal disconnected'); load();
        }) }, 'Disconnect')) : null);
  }
  return h('div.card.stack-sm',
    h('div.row.between', h('h3', 'PayPal'), h('span.chip.warn', pp.needs_keys_again ? 'Enter keys again' : 'Not connected')),
    h('p.small.muted', 'Connect your PayPal so businesses pay the monthly fee by themselves. You need the Client ID and Secret from your PayPal app.'),
    h('button.btn.paypal.block', { onclick: () => paypalSheet(pp) }, h('span', 'Connect ', h('b', 'PayPal'))));
}

/**
 * Asks PayPal itself whether it offers the "Debit or Credit Card" button for monthly payments on this PayPal account.
 * PayPal decides by the account, the country and its own checks, so this is the real answer, checked from this phone.
 */
function cardCheck() {
  const out = h('p.small', h('span.faint', 'Checking with PayPal whether businesses can pay by card…'));
  (async () => {
    try {
      const r = await api('GET', '/api/owner/paypal');
      if (!r.client_id) { out.replaceChildren(h('span.faint', 'Card check: connect PayPal first.')); return; }
      const e = await cardEligible(r.client_id, 'USD');
      out.replaceChildren(e.card
        ? h('span.good', '✓ PayPal offers the Debit or Credit Card button on your account. Businesses can pay by card without a PayPal account.')
        : h('span.warn', 'PayPal does not offer the Debit or Credit Card button for monthly payments on your account, checked from here. Businesses can only pay with a PayPal account.'));
    } catch {
      out.replaceChildren(h('span.faint', 'Card check: PayPal could not be reached right now.'));
    }
  })();
  return out;
}

function paypalSheet(pp) {
  sheet((close) => {
    const id = input({ placeholder: 'Client ID', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const secret = input({ type: 'password', placeholder: 'Secret', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const mode = select([['live', 'Live (real payments)'], ['sandbox', 'Sandbox (test only)']], pp?.mode || 'live');
    const err = h('div.err.hidden');
    return h('div.stack',
      h('h2', 'Connect PayPal'),
      h('p.small.muted', 'Paste the Client ID and Secret of your PayPal app. They are checked with PayPal and kept locked. Nobody else sees them.'),
      field('Client ID', id), field('Secret', secret), field('Account', mode), err,
      h('button.btn.primary.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          err.classList.add('hidden');
          try {
            await api('POST', '/api/owner/paypal', { client_id: id.value.trim(), secret: secret.value.trim(), mode: mode.value });
            toast('PayPal connected');
            close();
            load();
          } catch (x) { err.textContent = x.message; err.classList.remove('hidden'); }
        }),
      }, 'Connect'),
      h('button.btn.ghost.block', { onclick: close }, 'Cancel'));
  });
}

function visitsCard(v) {
  if (!v) return null;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '0%');
  const max = Math.max(1, ...v.days.map((x) => x.visitors));
  const last = v.days.length - 1;
  const rows = (list, empty) => (list.length ? h('div.list', list.map((x) => h('div.item',
    h('div.grow', h('div.ellipsis', x.name), h('div.small.muted', `${x.trials} started a free trial`)),
    h('div.num', String(x.visitors))))) : h('p.small.muted', empty));
  const period = (label, x) => h('div.stat', h('div.v', String(x.visitors)), h('div.l', label),
    h('div.small', { style: { marginTop: '6px' } }, h('span.good', `${x.trials} trial${x.trials === 1 ? '' : 's'}`), h('span.muted', ` · ${pct(x.trials, x.visitors)}`)));
  return h('div.stack-sm',
    h('div.section-label', 'Website visits'),
    h('div.stats.three', period('Today', v.today), period('This week', v.week), period('This month', v.month)),
    h('div.card',
      h('div.row.between', h('div.small.muted', 'People a day, last 14 days'), h('div.small.muted', `${v.days[last].visitors} today`)),
      h('div.bars', { style: { height: '90px' } }, v.days.map((x, i) => h('div.bar', { class: i === last ? 'on' : '', title: `${fmtDate(x.day)}: ${x.visitors}` },
        h('i', { style: { height: `${Math.max(3, (x.visitors / max) * 100)}%` } }))))),
    h('div.small.muted', { style: { margin: '10px 4px 0' } }, 'Page they came in on, this month'),
    rows(v.entry_pages, 'No visits yet this month.'),
    h('div.small.muted', { style: { margin: '10px 4px 0' } }, 'Where they came from, this month'),
    rows(v.sources, 'No visits yet this month.'),
    h('p.tiny.faint', 'Counts people, once a day each. No cookies and no outside trackers.'));
}

function stat(v, l, cls = '') { return h('div.stat', h('div.v' + (cls ? '.' + cls : ''), v), h('div.l', l)); }

function workerRow(w) {
  const [label, tone] = ACCESS[w.access.state] || [w.access.state, ''];
  return h('button.item', { onclick: () => workerSheet(w.id) },
    h('div.avatar', initials(w.business_name)),
    h('div.grow',
      h('div.ellipsis', w.business_name),
      h('div.small.muted.ellipsis', [tradeName(w.trade, w.trade_label), w.plan_name, `joined ${fmtDate(new Date(w.created_at).toISOString().slice(0, 10), { year: true })}`].filter(Boolean).join(' · ')),
      h('div.tiny.faint', `${w.usage.bookings_30d} bookings · ${w.usage.clients} clients · active ${w.usage.active_days_30d} of 30 days${w.last_active_at ? ` · seen ${ago(w.last_active_at)}` : ''}`)),
    h('div.stack-sm.right',
      h('span.chip.' + tone, label),
      w.paypal_status && PP_STATUS[w.paypal_status] ? h('span.tiny.' + (PP_STATUS[w.paypal_status][1] || 'faint'), PP_STATUS[w.paypal_status][0]) : null,
      w.access.until ? h('span.tiny.faint', `${w.access.state === 'trial' ? 'Trial ends' : w.access.state === 'active' ? 'Paid to' : 'Due'} ${fmtDate(w.access.until)}`) : null,
      h('span.tiny' + (w.paid_this_month ? '.good' : '.faint'), w.paid_this_month ? 'Paid this month' : 'Not paid this month')));
}

async function workerSheet(id) {
  const r = await api('GET', `/api/owner/workers/${id}`);
  const w = r.worker;
  const [label, tone] = ACCESS[w.access.state] || [w.access.state, ''];
  const plan = S.data.plans.find((p) => p.id === w.plan) || S.data.plans[0];
  sheet((close) => {
    const st = r.stats;
    return h('div.stack',
      h('div.row', h('div.avatar', initials(w.business_name)), h('div.grow', h('h2.ellipsis', w.business_name), h('div.small.muted', tradeName(w.trade, w.trade_label))), h('span.chip.' + tone, label)),
      h('div.list',
        rowKV('Email', /@users\.fullchair\.invalid$/.test(w.email || '') ? 'Not given' : w.email), rowKV('WhatsApp', phonePretty(w.phone) || 'Not given'),
        rowKV('Booking link', h('a', { href: r.booking_url, target: '_blank', rel: 'noopener' }, r.booking_url.replace(/^https?:\/\//, ''))),
        rowKV('Joined', fmtDate(new Date(w.created_at).toISOString().slice(0, 10), { year: true })),
        rowKV('Plan', `${plan?.name || w.plan} · ${money(plan?.price_cents, plan?.currency)}/mo`),
        rowKV(w.access.state === 'trial' ? 'Trial ends' : 'Paid until', w.access.until ? fmtDate(w.access.until, { year: true }) : 'Not paid yet'),
        rowKV('PayPal', w.paypal_status ? `${(PP_STATUS[w.paypal_status] || [w.paypal_status])[0]}${w.paypal_next_billing && ['ACTIVE', 'APPROVED'].includes(w.paypal_status) ? ` · next ${fmtDate(w.paypal_next_billing, { year: true })}` : ''}` : 'Not set up'),
        rowKV('Last active', w.last_active_at ? ago(w.last_active_at) : 'Never'),
        rowKV('AI replies', w.ai_enabled ? 'On' : 'Off'),
        rowKV('Connected', r.channels.length ? r.channels.map((c) => `${c.kind} (${c.display})`).join(', ') : 'Nothing yet')),
      h('div.stats',
        stat(st.bookings, 'Bookings, 30 days'), stat(st.total_clients, 'Clients'),
        stat(`${st.no_show_rate}%`, 'No-shows'), stat(money(st.revenue_cents, w.currency), 'Their takings', 'good')),
      h('div.btns',
        h('button.btn.primary', { onclick: () => paidSheet(w, plan) }, 'Mark paid'),
        h('button.btn', { onclick: (e) => noticeSend(e.currentTarget, w) }, 'Payment notice')),
      h('div.btns',
        w.status === 'off'
          ? h('button.btn.good', { onclick: (e) => setStatus(e.currentTarget, w, 'active') }, 'Switch on')
          : h('button.btn.bad', { onclick: (e) => setStatus(e.currentTarget, w, 'off') }, 'Switch off'),
        h('button.btn.ghost', { onclick: () => planPick(w) }, 'Change plan')),
      h('div.section-label', 'Fee payments'),
      r.payments.length ? h('div.list', r.payments.map((p) => h('div.item', { style: { cursor: 'default' } },
        h('div.grow', h('div', `${money(p.amount_cents, p.currency)} · ${p.provider === 'paypal' ? 'PayPal' : (METHOD[p.method] || p.method)}`), h('div.small.muted', `${fmtDate(p.period_from)} to ${fmtDate(p.period_to, { year: true })}${p.note ? ' · ' + p.note : ''}`)),
        h('button.btn.xs.ghost', { onclick: (e) => busy(e.currentTarget, async () => { if (!(await confirmSheet('Undo this payment?', 'Their paid-until date moves back.', 'Undo', 'bad'))) return; await api('DELETE', `/api/owner/payments/${p.id}`); toast('Payment undone'); await load(); workerSheet(id); }) }, 'Undo')))) : h('p.small.muted', 'No fee payments yet.'),
      r.notices.length ? [h('div.section-label', 'Notices sent'), h('div.stack-sm', r.notices.slice(0, 5).map((n) => h('div.small.muted', `${ago(n.created_at)} · ${n.read_at ? 'read' : 'not read yet'}: ${n.message}`)))] : null,
      h('button.btn.ghost.block', { onclick: (e) => resetPw(e.currentTarget, w) }, 'Reset their password'),
      h('button.btn.ghost.block', { onclick: close }, 'Close'));
  });
}

function rowKV(k, v) { return h('div.item', { style: { cursor: 'default' } }, h('div.small.muted', { style: { width: '110px' } }, k), h('div.grow.right.ellipsis', v)); }

async function setStatus(btn, w, status) {
  const off = status === 'off';
  if (!(await confirmSheet(off ? `Switch off ${w.business_name}?` : `Switch on ${w.business_name}?`, off ? 'Their app, booking link and AI replies stop until you switch them back on. Their data is kept.' : 'Their account works again. If their fee is overdue it stays paused until you mark them paid.', off ? 'Switch off' : 'Switch on', off ? 'bad' : 'primary'))) return;
  await busy(btn, async () => {
    await api('POST', `/api/owner/workers/${w.id}/status`, { status });
    toast(off ? 'Switched off' : 'Switched on');
    await load();
    workerSheet(w.id);
  });
}

function paidSheet(w, plan) {
  sheet((close) => {
    const months = select([1, 2, 3, 6, 12].map((n) => [n, `${n} month${n === 1 ? '' : 's'}`]), 1);
    const amount = input({ inputmode: 'decimal', value: centsToInput(plan?.price_cents) });
    const method = select([['card', 'Card'], ['bank', 'Bank transfer'], ['cash', 'Cash'], ['online', 'Online'], ['free', 'Free (no charge)']], 'card');
    const note = input({ placeholder: 'Reference or note (optional)', maxlength: 200 });
    months.addEventListener('change', () => { amount.value = centsToInput((plan?.price_cents || 0) * Number(months.value)); });
    return h('div.stack',
      h('h2', `Mark ${w.business_name} paid`),
      h('div.grid2', field('Months', months), field('Amount (US$)', amount)),
      field('Paid by', method), field('Note', note),
      h('button.btn.primary.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          const r = await api('POST', `/api/owner/workers/${w.id}/paid`, { months: Number(months.value), amount_cents: method.value === 'free' ? 0 : toCents(amount.value), method: method.value, note: note.value });
          toast(`Paid until ${fmtDate(r.payment?.to || r.worker?.paid_until || '', { year: true })}`);
          close();
          await load();
          workerSheet(w.id);
        }),
      }, 'Mark paid'));
  });
}

async function noticeSend(btn, w) {
  sheet((close) => {
    const msg = h('textarea.input', { placeholder: 'Leave empty to send the standard payment reminder', maxlength: 600, style: { minHeight: '100px' } });
    return h('div.stack',
      h('h2', 'Payment notice'),
      h('p.small.muted', 'It shows in their app straight away. Then you can also open your own WhatsApp with the same message to send it yourself.'),
      msg,
      h('button.btn.primary.block', {
        onclick: (e) => busy(e.currentTarget, async () => {
          const r = await api('POST', `/api/owner/workers/${w.id}/notice`, { message: msg.value });
          toast('Notice shown in their app');
          close();
          sheet(() => h('div.stack',
            h('h2', 'Notice sent in the app'),
            h('p.small', r.notice.message),
            r.whatsapp_link ? h('a.btn.wa.block', { href: r.whatsapp_link, target: '_blank', rel: 'noopener' }, 'Also send on my WhatsApp') : h('p.small.muted', 'They have no WhatsApp number on file.'),
            h('button.btn.ghost.block', { onclick: () => workerSheet(w.id) }, 'Back')));
        }),
      }, 'Send in their app'));
  });
}

function planPick(w) {
  sheet((close) => {
    const p = select(S.data.plans.map((x) => [x.id, `${x.name} · ${money(x.price_cents, x.currency)}/mo`]), w.plan);
    return h('div.stack', h('h2', 'Change plan'), field('Plan', p),
      h('button.btn.primary.block', { onclick: (e) => busy(e.currentTarget, async () => { await api('POST', `/api/owner/workers/${w.id}/plan`, { plan: p.value }); toast('Plan changed'); close(); await load(); workerSheet(w.id); }) }, 'Save'));
  });
}

function planSheet(p) {
  sheet((close) => {
    const name = input({ value: p.name, maxlength: 40 });
    const price = input({ inputmode: 'decimal', value: centsToInput(p.price_cents) });
    return h('div.stack', h('h2', 'Edit plan'), field('Name', name), field('Monthly price (US$)', price, 'New prices apply from the next payment you mark, and to new PayPal sign-ups. Businesses already paying by PayPal keep their price.'),
      h('button.btn.primary.block', { onclick: (e) => busy(e.currentTarget, async () => { await api('PATCH', `/api/owner/plans/${p.id}`, { name: name.value, price_cents: toCents(price.value) }); toast('Plan saved'); close(); load(); }) }, 'Save'));
  });
}

async function resetPw(btn, w) {
  if (!(await confirmSheet(`Reset the password for ${w.business_name}?`, 'They are logged out everywhere and get a temporary password from you.', 'Reset password', 'bad'))) return;
  await busy(btn, async () => {
    const r = await api('POST', `/api/owner/workers/${w.id}/reset-password`);
    sheet(() => h('div.stack',
      h('h2', 'Temporary password'),
      h('p.small.muted', 'Give this to them privately. They can change it in Settings after logging in.'),
      h('div.card.row.between', h('code', { style: { fontSize: '18px' } }, r.temporary_password), h('button.btn.xs', { onclick: () => copyText(r.temporary_password) }, 'Copy')),
      h('button.btn.ghost.block', { onclick: () => workerSheet(w.id) }, 'Back')));
  });
}

load();
registerSW();

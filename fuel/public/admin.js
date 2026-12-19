// Marlon's own private dashboard: every customer, their links, pausing, the fuel company switch, and demo requests.
import { h, $, api, toast, ask } from './common.js';
import { frame, screen } from './shell.js';
import { pill, copyBox, emptyState } from './views.js';
import { APP_NAME } from './shared/brand.js';

const TABS = [{ key: 'accounts', label: 'Customers', icon: 'users' }, { key: 'leads', label: 'Demo requests', icon: 'list' }];

export async function startAdmin(key) {
  const ctx = { key, tab: 'accounts' };
  ctx.go = (t) => { ctx.tab = t; draw(ctx); };
  try { await load(ctx); } catch (e) { $('#app').replaceChildren(h('div', { class: 'wrap' }, emptyState('🔑', 'This link does not work', e.message))); return; }
  draw(ctx);
}
async function load(ctx) {
  const [a, l] = await Promise.all([api('GET', '/api/admin/accounts', undefined, ctx.key), api('GET', '/api/admin/leads', undefined, ctx.key)]);
  ctx.accounts = a.accounts; ctx.leads = l.leads;
}

function draw(ctx) {
  const main = frame({ title: `${APP_NAME}: your dashboard`, sub: 'The Marlon Team', tabs: TABS, tab: ctx.tab, onNav: (t) => ctx.go(t) });
  if (ctx.tab === 'leads') return screen(main, 'Demo requests', ctx.leads.length ? ctx.leads.map((l) => h('div', { class: 'card' }, h('b', {}, `${l.name}${l.business ? ' · ' + l.business : ''}`), h('div', { class: 'small' }, [l.role, l.stations ? `${l.stations} stations` : null, l.gauge ? `gauge: ${l.gauge}` : null].filter(Boolean).join(' · ')), h('div', {}, [l.email, l.phone].filter(Boolean).join(' · ')), l.message ? h('p', { class: 'small' }, l.message) : null, h('div', { class: 'tiny muted' }, new Date(l.created_at).toLocaleString()))) : h('p', { class: 'muted' }, 'No requests yet.'));
  const name = h('input', { placeholder: 'Business name' }), owner = h('input', { placeholder: "Owner's name (optional)" });
  const kind = h('select', {}, h('option', { value: 'stations' }, 'Gas station owner'), h('option', { value: 'fuel_company' }, 'Fuel company'));
  const unit = h('select', {}, h('option', { value: 'L' }, 'Litres'), h('option', { value: 'gal' }, 'US gallons'));
  const tz = h('input', { placeholder: 'Time zone, for example America/New_York' });
  const out = h('div', {});
  const fcs = ctx.accounts.filter((a) => a.kind === 'fuel_company');
  screen(main, 'Customers',
    h('div', { class: 'card' }, h('h3', {}, 'Add a customer'), kind, name, owner, unit, tz,
      h('button', { class: 'btn-block mt', onclick: async () => { try { const r = await api('POST', '/api/admin/accounts', { kind: kind.value, name: name.value, owner_name: owner.value, unit: unit.value, timezone: tz.value }, ctx.key); out.replaceChildren(copyBox(`${r.account.name}: owner's private link (shown once)`, r.link)); await load(ctx); } catch (e) { toast(e.message, 'bad'); } } }, 'Add customer'), out),
    ctx.accounts.map((a) => h('div', { class: 'card' },
      h('div', { class: 'row between' }, h('b', {}, a.name), h('span', {}, pill(a.kind === 'fuel_company' ? 'Fuel company' : 'Stations'), ' ', a.status !== 'active' ? pill('Paused', 'warn') : null, a.is_demo ? pill('Sample') : null)),
      h('div', { class: 'small muted' }, `${a.station_count} stations · ${a.delivery_count} deliveries · since ${new Date(a.created_at).toLocaleDateString()}`),
      h('div', { class: 'row mt' },
        a.kind === 'fuel_company' ? h('button', { class: a.fleet_on ? 'btn-small btn-soft' : 'btn-small', onclick: async () => { if (!(await ask(a.fleet_on ? 'Switch the fuel company side off?' : 'Switch the fuel company side on?', a.fleet_on ? 'Their dashboard and drivers stop working until it is on again.' : 'Their dashboard and driver links start working.', { yes: a.fleet_on ? 'Switch off' : 'Switch on' }))) return; await api('PATCH', `/api/admin/accounts/${a.id}`, { fleet_on: !a.fleet_on }, ctx.key); await load(ctx); draw(ctx); } }, a.fleet_on ? 'Fuel company side: ON' : 'Fuel company side: OFF') : null,
        h('button', { class: 'btn-small btn-plain', onclick: async () => { const pause = a.status === 'active'; if (!(await ask(pause ? `Pause ${a.name}?` : `Switch ${a.name} back on?`, pause ? 'All their links stop working. Nothing is deleted.' : '', { yes: pause ? 'Pause' : 'Switch on', danger: pause }))) return; await api('PATCH', `/api/admin/accounts/${a.id}`, { status: pause ? 'paused' : 'active' }, ctx.key); await load(ctx); draw(ctx); } }, a.status === 'active' ? 'Pause' : 'Switch on'),
        a.is_demo ? null : h('button', { class: 'btn-small btn-plain', onclick: async () => { if (!(await ask('Make a new owner link?', 'The old link stops working.', { yes: 'New link' }))) return; const r = await api('POST', `/api/admin/accounts/${a.id}/link`, undefined, ctx.key); out.replaceChildren(copyBox(`${a.name}: new owner link`, r.link)); main.scrollTo?.(0, 0); window.scrollTo(0, 0); } }, 'New owner link'),
        a.kind === 'stations' && fcs.length ? h('button', { class: 'btn-small btn-plain', onclick: () => linkSupplier(ctx, a, fcs) }, 'Link a station to its fuel company') : null))));
}

async function linkSupplier(ctx, a, fcs) {
  const { stations } = await api('GET', `/api/admin/accounts/${a.id}/stations`, undefined, ctx.key);
  const st = h('select', {}, stations.map((s) => h('option', { value: s.id }, s.name)));
  const fc = h('select', {}, h('option', { value: '' }, 'No fuel company'), fcs.map((f) => h('option', { value: f.id }, f.name)));
  const bg = h('div', { class: 'modal-bg' }, h('div', { class: 'modal' }, h('h2', {}, 'Link a station to its fuel company'), h('p', { class: 'small muted' }, 'Orders and trucks then show on both sides (when that fuel company\'s side is switched on).'), st, fc,
    h('div', { class: 'row end mt' }, h('button', { class: 'btn-plain', onclick: () => bg.remove() }, 'Cancel'), h('button', { onclick: async () => { try { await api('POST', '/api/admin/link-supplier', { station_id: st.value, fuel_company_id: fc.value || null }, ctx.key); toast('Linked.', 'ok'); bg.remove(); } catch (e) { toast(e.message, 'bad'); } } }, 'Save'))));
  document.body.append(bg);
}

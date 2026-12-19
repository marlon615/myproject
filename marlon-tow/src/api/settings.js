// The boss's settings: company details, prices, team, trucks, yards and pounds, plan.
import { HttpError, bad, json, notFound, nowMs, randomId, randomToken, readJson, str, int, bool, sha256Hex, emailParam } from '../lib/util.js';
import { cleanPrices, validTimeZone } from '../../public/shared/core.js';
import { countryInfo, CURRENCIES } from '../../public/shared/countries.js';
import { paypalStatus, MONTH_CHOICES } from '../lib/paypal.js';

const JOIN_TTL = 7 * 86400000;

export async function billing({ env, company, access }) {
  const plans = (await env.DB.prepare('SELECT * FROM plans ORDER BY sort').all()).results;
  const trucks = await env.DB.prepare('SELECT COUNT(*) AS n FROM trucks WHERE company_id = ? AND active = 1').bind(company.id).first();
  const payments = (await env.DB.prepare('SELECT amount_cents, months, method, paid_at FROM subscription_payments WHERE company_id = ? ORDER BY paid_at DESC LIMIT 12').bind(company.id).all()).results;
  // A company that pays monthly by PayPal subscription from the Marlon Tow website gets each month added by itself
  // (its payments are noted "PayPal <sale id>"). Hide the in-app Pay button then, so nobody pays twice.
  const subPaid = await env.DB.prepare("SELECT MAX(paid_at) AS at FROM subscription_payments WHERE company_id = ? AND method = 'paypal' AND note LIKE 'PayPal %' AND note NOT LIKE 'PayPal app %'").bind(company.id).first();
  const subscription = Boolean(subPaid?.at && nowMs(env) - subPaid.at < 32 * 86400000);
  return json({
    plan_id: company.plan_id, plans, access, trucks: trucks.n, payments, subscription,
    paypal: (await paypalStatus(env)).connected,
    months: MONTH_CHOICES,
    support_whatsapp: env.SUPPORT_WHATSAPP || null,
    support_email: env.SUPPORT_EMAIL || null,
  });
}

export async function getCompany({ company }) {
  const c = { ...company };
  delete c.prices_json;
  return json({ company: c });
}

export async function updateCompany({ request, env, company }) {
  const b = await readJson(request);
  const set = {};
  if (b.name !== undefined) set.name = str(b.name, { field: 'Company name', required: true, max: 100 });
  for (const [k, max] of [['phone', 30], ['email', 160], ['address', 200], ['tax_label', 30], ['receipt_note', 300]]) {
    if (b[k] !== undefined) set[k] = str(b[k], { field: k.replace('_', ' '), max });
  }
  if (b.email) set.email = emailParam(b.email);
  if (b.country !== undefined) {
    if (!countryInfo(b.country)) throw bad('Pick a country from the list');
    set.country = countryInfo(b.country).code;
  }
  if (b.currency !== undefined) {
    const cur = String(b.currency).toUpperCase();
    if (!CURRENCIES.includes(cur)) throw bad('Pick a currency from the list');
    if (cur !== company.currency) {
      const any = await env.DB.prepare('SELECT 1 FROM payments WHERE company_id = ? LIMIT 1').bind(company.id).first();
      if (any) throw bad('Currency can\'t change after the first payment, because old receipts would be wrong');
    }
    set.currency = cur;
  }
  if (b.unit !== undefined) {
    if (!['mi', 'km'].includes(b.unit)) throw bad('Distance must be miles or km');
    set.unit = b.unit;
  }
  if (b.timezone !== undefined) {
    if (!validTimeZone(b.timezone)) throw bad('Time zone is not valid');
    set.timezone = b.timezone;
  }
  if (b.tax_bp !== undefined) set.tax_bp = int(b.tax_bp, { field: 'Tax', min: 0, max: 5000 }) ?? 0;
  if (b.open_min !== undefined) set.open_min = int(b.open_min, { field: 'Opening time', min: 0, max: 1439 });
  if (b.close_min !== undefined) set.close_min = int(b.close_min, { field: 'Closing time', min: 1, max: 1440 });
  if (b.setup_done !== undefined) set.setup_done = bool(b.setup_done) ? 1 : 0;
  if (b.weekends_after_hours !== undefined) set.weekends_after_hours = bool(b.weekends_after_hours) ? 1 : 0;
  const open = set.open_min ?? company.open_min;
  const close = set.close_min ?? company.close_min;
  if (open >= close) throw bad('Closing time must be after opening time');
  const keys = Object.keys(set);
  if (keys.length) await env.DB.prepare(`UPDATE companies SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), company.id).run();
  return json({ ok: true });
}

export async function updatePrices({ request, env, company }) {
  const b = await readJson(request);
  let prices;
  try { prices = cleanPrices(b.prices); } catch (e) { throw bad(e.message); }
  await env.DB.prepare('UPDATE companies SET prices_json = ?, prices_set = 1 WHERE id = ?').bind(JSON.stringify(prices), company.id).run();
  return json({ ok: true, prices });
}

export async function team({ env, company, user }) {
  const [users, trucks, places, plan] = await Promise.all([
    env.DB.prepare('SELECT id, role, name, email, phone, active, last_seen_at, join_expires_at FROM users WHERE company_id = ? ORDER BY active DESC, role, name').bind(company.id).all(),
    env.DB.prepare('SELECT * FROM trucks WHERE company_id = ? ORDER BY active DESC, name').bind(company.id).all(),
    env.DB.prepare('SELECT id, kind, name, address, phone, daily_fee_minor, active, link_token_hash IS NOT NULL AS has_link FROM places WHERE company_id = ? ORDER BY active DESC, kind DESC, name').bind(company.id).all(),
    env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(company.plan_id).first(),
  ]);
  const isBoss = user.role === 'boss';
  return json({
    users: users.results.map((x) => ({ ...x, email: isBoss ? x.email : undefined, link_pending: !!(x.join_expires_at && x.join_expires_at > nowMs(env)) })),
    trucks: trucks.results, places: places.results, plan,
  });
}

async function newJoinLink(env, userId, baseUrl) {
  const token = randomToken(24);
  await env.DB.prepare('UPDATE users SET join_token_hash = ?, join_expires_at = ? WHERE id = ?').bind(await sha256Hex(token), nowMs(env) + JOIN_TTL, userId).run();
  return `${baseUrl}/join/${token}`;
}

export async function addUser({ request, env, company, baseUrl }) {
  const b = await readJson(request);
  const name = str(b.name, { field: 'Name', required: true, max: 80 });
  const role = b.role === 'boss' ? 'boss' : 'driver';
  const phone = str(b.phone, { field: 'Phone', max: 30 });
  const id = randomId();
  await env.DB.prepare('INSERT INTO users (id, company_id, role, name, phone, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, company.id, role, name, phone, nowMs(env)).run();
  return json({ ok: true, id, link: await newJoinLink(env, id, baseUrl) }, 201);
}

async function ownUser(env, company, id) {
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND company_id = ?').bind(id, company.id).first();
  if (!u) throw notFound('Person not found');
  return u;
}

export async function updateUser({ request, env, company, user, params }) {
  const target = await ownUser(env, company, params.id);
  const b = await readJson(request);
  const set = {};
  if (b.name !== undefined) set.name = str(b.name, { field: 'Name', required: true, max: 80 });
  if (b.phone !== undefined) set.phone = str(b.phone, { field: 'Phone', max: 30 });
  if (b.role !== undefined) {
    if (!['boss', 'driver'].includes(b.role)) throw bad('Role must be boss or driver');
    if (target.id === user.id && b.role !== 'boss') throw bad('You can\'t take away your own boss access');
    set.role = b.role;
  }
  if (b.active !== undefined) {
    if (target.id === user.id && !bool(b.active)) throw bad('You can\'t switch yourself off');
    set.active = bool(b.active) ? 1 : 0;
  }
  const keys = Object.keys(set);
  if (keys.length) await env.DB.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), target.id).run();
  if (set.active === 0) await env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'user'").bind(target.id).run();
  return json({ ok: true });
}

/** A new one-time sign-in link for a driver's phone. Old phones stay signed in unless "sign out everywhere" is asked. */
export async function userLink({ request, env, company, baseUrl, params }) {
  const target = await ownUser(env, company, params.id);
  if (!target.active) throw bad('Switch this person back on first');
  const b = await readJson(request).catch(() => ({}));
  if (bool(b.sign_out_everywhere)) await env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'user'").bind(target.id).run();
  return json({ ok: true, link: await newJoinLink(env, target.id, baseUrl) });
}

async function checkTruckLimit(env, company) {
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(company.plan_id).first();
  if (!plan?.max_trucks) return;
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM trucks WHERE company_id = ? AND active = 1').bind(company.id).first();
  if (n.n >= plan.max_trucks) throw new HttpError(402, `Your ${plan.name} plan covers ${plan.max_trucks} truck${plan.max_trucks === 1 ? '' : 's'}. Move up a plan to add more.`, 'plan_limit');
}

function truckFields(b, required) {
  const set = {};
  if (b.name !== undefined || required) set.name = str(b.name, { field: 'Truck name', required: true, max: 60 });
  if (b.plate !== undefined) set.plate = str(b.plate, { field: 'Plate', max: 20 })?.toUpperCase() ?? null;
  if (b.kind !== undefined) set.kind = ['flatbed', 'wheel-lift', 'heavy', 'other'].includes(b.kind) ? b.kind : null;
  return set;
}

export async function addTruck({ request, env, company }) {
  await checkTruckLimit(env, company);
  const set = truckFields(await readJson(request), true);
  const id = randomId();
  await env.DB.prepare('INSERT INTO trucks (id, company_id, name, plate, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, company.id, set.name, set.plate ?? null, set.kind ?? null, nowMs(env)).run();
  return json({ ok: true, id }, 201);
}

export async function updateTruck({ request, env, company, params }) {
  const t = await env.DB.prepare('SELECT * FROM trucks WHERE id = ? AND company_id = ?').bind(params.id, company.id).first();
  if (!t) throw notFound('Truck not found');
  const b = await readJson(request);
  const set = truckFields(b, false);
  if (b.active !== undefined) {
    if (bool(b.active) && !t.active) await checkTruckLimit(env, company);
    set.active = bool(b.active) ? 1 : 0;
  }
  const keys = Object.keys(set);
  if (keys.length) await env.DB.prepare(`UPDATE trucks SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), t.id).run();
  return json({ ok: true });
}

function placeFields(b, required) {
  const set = {};
  if (b.kind !== undefined || required) {
    if (!['yard', 'pound'].includes(b.kind)) throw bad('Pick yard or pound');
    set.kind = b.kind;
  }
  if (b.name !== undefined || required) set.name = str(b.name, { field: 'Name', required: true, max: 100 });
  if (b.address !== undefined) set.address = str(b.address, { field: 'Address', max: 200 });
  if (b.phone !== undefined) set.phone = str(b.phone, { field: 'Phone', max: 30 });
  if (b.daily_fee_minor !== undefined) set.daily_fee_minor = int(b.daily_fee_minor, { field: 'Daily fee', min: 0, max: 10 ** 12 });
  return set;
}

export async function addPlace({ request, env, company }) {
  const set = placeFields(await readJson(request), true);
  const id = randomId();
  await env.DB.prepare('INSERT INTO places (id, company_id, kind, name, address, phone, daily_fee_minor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, company.id, set.kind, set.name, set.address ?? null, set.phone ?? null, set.daily_fee_minor ?? null, nowMs(env)).run();
  return json({ ok: true, id }, 201);
}

async function ownPlace(env, company, id) {
  const p = await env.DB.prepare('SELECT * FROM places WHERE id = ? AND company_id = ?').bind(id, company.id).first();
  if (!p) throw notFound('Yard or pound not found');
  return p;
}

export async function updatePlace({ request, env, company, params }) {
  const p = await ownPlace(env, company, params.id);
  const b = await readJson(request);
  const set = placeFields(b, false);
  if (set.kind && set.kind !== p.kind) {
    const held = await env.DB.prepare("SELECT 1 FROM jobs WHERE place_id = ? AND status = 'held' LIMIT 1").bind(p.id).first();
    if (held) throw bad('Vehicles are held here. Release them before changing yard to pound.');
  }
  if (b.active !== undefined) set.active = bool(b.active) ? 1 : 0;
  if (set.active === 0) {
    set.link_token_hash = null;
    await env.DB.prepare("DELETE FROM sessions WHERE place_id = ? AND kind = 'pound'").bind(p.id).run();
  }
  const keys = Object.keys(set);
  if (keys.length) await env.DB.prepare(`UPDATE places SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), p.id).run();
  return json({ ok: true });
}

/** The pound's link. Making a new one stops the old link and signs out phones that used it. */
export async function placeLink({ env, company, baseUrl, params }) {
  const p = await ownPlace(env, company, params.id);
  if (p.kind !== 'pound') throw bad('Only pounds get a check link');
  if (!p.active) throw bad('Switch this pound back on first');
  const token = randomToken(24);
  await env.DB.batch([
    env.DB.prepare('UPDATE places SET link_token_hash = ? WHERE id = ?').bind(await sha256Hex(token), p.id),
    env.DB.prepare("DELETE FROM sessions WHERE place_id = ? AND kind = 'pound'").bind(p.id),
  ]);
  return json({ ok: true, link: `${baseUrl}/pound/${token}` });
}

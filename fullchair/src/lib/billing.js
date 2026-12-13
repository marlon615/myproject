// The barber's monthly fee for FullChair (US$25 a month after the free trial). Paid online through the payment
// provider once one is connected (see checkout.js), or marked paid by hand by the owner.
import { accessState } from './access.js';
import { addDays, addMonths, fmtDate, localNow, monthStart, zonedToUtc } from './time.js';
import { bad, nowMs, planPrice, randomId } from './util.js';

export const SUB_METHODS = ['online', 'card', 'bank', 'cash', 'free', 'lynk'];

export function ownerToday(env) {
  return localNow(env.OWNER_TIMEZONE || 'America/New_York', nowMs(env)).date;
}

/** Work out the new paid period. Paying early stacks on the end of the current period or trial. */
export function nextPeriod(worker, today, months) {
  let from = today;
  if (worker.paid_until && worker.paid_until >= from) from = addDays(worker.paid_until, 1);
  if (worker.trial_ends && worker.trial_ends >= today && addDays(worker.trial_ends, 1) > from) from = addDays(worker.trial_ends, 1);
  const to = addDays(addMonths(from, months), -1);
  return { from, to };
}

export async function markSubscriptionPaid(env, worker, { months = 1, amount_cents, method, note = '', provider = null, provider_ref = null }) {
  if (!SUB_METHODS.includes(method)) throw bad('Method must be online, card, bank, cash or free');
  if (!Number.isInteger(months) || months < 1 || months > 24) throw bad('Months must be 1 to 24');
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(worker.plan).first();
  const amount = method === 'free' ? 0 : amount_cents ?? (plan ? plan.price_cents * months : 0);
  if (!Number.isInteger(amount) || amount < 0) throw bad('Amount must be a positive number');
  const today = ownerToday(env);
  const period = nextPeriod(worker, today, months);
  const id = randomId();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO subscription_payments (id, worker_id, amount_cents, currency, method, months, period_from, period_to, note, provider, provider_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, worker.id, amount, plan?.currency || 'USD', method, months, period.from, period.to, note || '', provider, provider_ref, nowMs(env)),
    // Marking paid also switches the account back on.
    env.DB.prepare(`UPDATE workers SET paid_until = ?, status = 'active' WHERE id = ?`).bind(period.to, worker.id),
  ]);
  return { id, amount_cents: amount, method, months, ...period };
}

export async function ownerOverview(env) {
  const today = ownerToday(env);
  const ms = monthStart(today);
  const from30 = addDays(today, -29);
  const [workers, plans, monthPays, bookings30, clients, active30, channels, lastPays] = await Promise.all([
    env.DB.prepare('SELECT id, slug, business_name, email, phone, trade, trade_label, plan, status, trial_ends, paid_until, created_at, last_active_at, ai_enabled, currency, paypal_status, paypal_next_billing FROM workers ORDER BY created_at DESC').all(),
    env.DB.prepare('SELECT * FROM plans').all(),
    env.DB.prepare('SELECT worker_id, SUM(amount_cents) AS total, COUNT(*) AS n FROM subscription_payments WHERE created_at >= ? GROUP BY worker_id').bind(zonedToUtc(env.OWNER_TIMEZONE || 'America/New_York', ms, 0)).all(),
    // Bookings made in the last 30 days (whatever day they are for).
    env.DB.prepare(`SELECT worker_id, COUNT(*) AS n FROM appointments WHERE created_at >= ? GROUP BY worker_id`).bind(zonedToUtc(env.OWNER_TIMEZONE || 'America/New_York', from30, 0)).all(),
    env.DB.prepare(`SELECT worker_id, COUNT(*) AS n FROM clients WHERE relation = 'client' GROUP BY worker_id`).all(),
    env.DB.prepare('SELECT worker_id, COUNT(*) AS n FROM activity_days WHERE date >= ? GROUP BY worker_id').bind(from30).all(),
    env.DB.prepare(`SELECT worker_id, kind FROM channels WHERE status = 'connected'`).all(),
    env.DB.prepare('SELECT worker_id, MAX(created_at) AS at FROM subscription_payments GROUP BY worker_id').all(),
  ]);
  const map = (rows, f = (r) => r.n) => new Map(rows.results.map((r) => [r.worker_id, f(r)]));
  const planMap = new Map(plans.results.map((p) => [p.id, p]));
  const paidMonth = map(monthPays, (r) => r.total);
  const b30 = map(bookings30), cl = map(clients), act = map(active30), lp = map(lastPays, (r) => r.at);
  const ch = new Map();
  for (const r of channels.results) ch.set(r.worker_id, [...(ch.get(r.worker_id) || []), r.kind]);

  const list = workers.results.map((w) => {
    const access = accessState(w, today, env);
    const plan = planMap.get(w.plan);
    return {
      ...w,
      plan_name: plan?.name || w.plan,
      plan_price_cents: plan?.price_cents ?? 0,
      plan_currency: plan?.currency || 'USD',
      access,
      paid_this_month: (paidMonth.get(w.id) || 0) > 0 || !!(w.paid_until && w.paid_until >= today && access.state === 'active'),
      paid_this_month_cents: paidMonth.get(w.id) || 0,
      last_payment_at: lp.get(w.id) || null,
      usage: { bookings_30d: b30.get(w.id) || 0, clients: cl.get(w.id) || 0, active_days_30d: act.get(w.id) || 0, channels: ch.get(w.id) || [] },
    };
  });
  const usable = list.filter((w) => w.access.usable && w.access.state !== 'trial');
  const summary = {
    today,
    workers: list.length,
    paying: list.filter((w) => w.access.state === 'active').length,
    trial: list.filter((w) => w.access.state === 'trial').length,
    due: list.filter((w) => w.access.state === 'grace').length,
    off: list.filter((w) => w.access.state === 'off' || w.access.state === 'unpaid').length,
    collected_this_month_cents: [...paidMonth.values()].reduce((a, b) => a + b, 0),
    monthly_value_cents: usable.reduce((a, w) => a + w.plan_price_cents, 0),
    currency: plans.results[0]?.currency || 'USD',
  };
  return { summary, workers: list, plans: plans.results };
}

export function paymentNoticeText(env, worker, plan, access) {
  const app = 'FullChair';
  const price = plan ? `${planPrice(plan.price_cents, plan.currency)} a month` : '';
  const when = access.state === 'unpaid' || access.state === 'off'
    ? 'Your account is paused until the payment comes in.'
    : access.until ? `Please pay by ${fmtDate(access.until, true)}.` : '';
  return `Hi ${worker.business_name}, this is a friendly note from ${app}: your plan${price ? ' of ' + price : ''} is due. ${when} You can pay on the My plan page in the app. Thank you! ${app}, M. D. Williams Enterprise`.replace(/\s+/g, ' ').trim();
}

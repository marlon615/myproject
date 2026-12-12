// Money: clients pay the barber directly (cash, transfer, card on the barber's own machine, Cash App or Zelle).
// The barber marks it paid here. FullChair never takes these payments itself; the method only records how the client paid.
import { localNow, weekStart, addDays, monthStart } from './time.js';
import { HttpError, bad, nowMs, randomId } from './util.js';

export const PAY_METHODS = ['cash', 'transfer', 'card', 'cashapp', 'zelle'];

export async function recordPayment(env, worker, appt, { amount_cents, method }) {
  if (!PAY_METHODS.includes(method)) throw bad('Payment method must be cash, transfer, card, Cash App or Zelle');
  if (appt.status === 'cancelled') throw bad('This booking was cancelled');
  const remaining = appt.total_cents - appt.paid_cents;
  const amount = amount_cents == null ? remaining : amount_cents;
  if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(400, remaining <= 0 ? 'Already paid in full' : 'Enter an amount', 'already_paid');
  if (amount > remaining && appt.total_cents > 0) throw bad('That is more than what is owed');
  const now = nowMs(env);
  const today = localNow(worker.timezone, now).date;
  const id = randomId();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO payments (id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, worker.id, appt.id, appt.client_id, amount, method, now, today),
    env.DB.prepare('UPDATE appointments SET paid_cents = paid_cents + ?, updated_at = ? WHERE id = ? AND worker_id = ?').bind(amount, now, appt.id, worker.id),
  ]);
  return { id, amount_cents: amount, method, paid_date: today };
}

export async function undoPayment(env, worker, paymentId) {
  const p = await env.DB.prepare('SELECT * FROM payments WHERE id = ? AND worker_id = ?').bind(paymentId, worker.id).first();
  if (!p) throw new HttpError(404, 'Payment not found');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM payments WHERE id = ?').bind(p.id),
    env.DB.prepare('UPDATE appointments SET paid_cents = MAX(0, paid_cents - ?), updated_at = ? WHERE id = ?').bind(p.amount_cents, nowMs(env), p.appointment_id),
  ]);
  return p;
}

async function sumPayments(env, workerId, from, to) {
  const row = await env.DB.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total, COUNT(*) AS n FROM payments WHERE worker_id = ? AND paid_date >= ? AND paid_date <= ?')
    .bind(workerId, from, to).first();
  return { total_cents: row.total, count: row.n };
}

/** Who owes money: finished or arrived visits not fully paid. */
export async function owing(env, workerId) {
  const { results } = await env.DB.prepare(`SELECT a.id, a.date, a.start_min, a.total_cents, a.paid_cents, a.client_id, c.name AS client_name, c.phone AS client_phone
    FROM appointments a JOIN clients c ON c.id = a.client_id
    WHERE a.worker_id = ? AND a.status IN ('arrived','done') AND a.paid_cents < a.total_cents
    ORDER BY a.date, a.start_min`).bind(workerId).all();
  const byClient = new Map();
  for (const r of results) {
    const owed = r.total_cents - r.paid_cents;
    const c = byClient.get(r.client_id) || { client_id: r.client_id, client_name: r.client_name, client_phone: r.client_phone, owed_cents: 0, visits: [] };
    c.owed_cents += owed;
    c.visits.push({ id: r.id, date: r.date, start_min: r.start_min, owed_cents: owed });
    byClient.set(r.client_id, c);
  }
  const clients = [...byClient.values()].sort((a, b) => b.owed_cents - a.owed_cents);
  return { total_cents: clients.reduce((a, c) => a + c.owed_cents, 0), clients };
}

export async function moneySummary(env, worker, date) {
  const today = date || localNow(worker.timezone, nowMs(env)).date;
  const ws = weekStart(today);
  const ms = monthStart(today);
  const [day, week, month, owed, byMethod, recent, daily] = await Promise.all([
    sumPayments(env, worker.id, today, today),
    sumPayments(env, worker.id, ws, addDays(ws, 6)),
    sumPayments(env, worker.id, ms, today),
    owing(env, worker.id),
    env.DB.prepare('SELECT method, COALESCE(SUM(amount_cents),0) AS total FROM payments WHERE worker_id = ? AND paid_date >= ? AND paid_date <= ? GROUP BY method').bind(worker.id, ws, addDays(ws, 6)).all(),
    env.DB.prepare(`SELECT p.*, c.name AS client_name FROM payments p JOIN clients c ON c.id = p.client_id WHERE p.worker_id = ? ORDER BY p.paid_at DESC LIMIT 25`).bind(worker.id).all(),
    env.DB.prepare('SELECT paid_date, SUM(amount_cents) AS total FROM payments WHERE worker_id = ? AND paid_date >= ? AND paid_date <= ? GROUP BY paid_date').bind(worker.id, ws, addDays(ws, 6)).all(),
  ]);
  const dailyMap = new Map(daily.results.map((r) => [r.paid_date, r.total]));
  const week_days = Array.from({ length: 7 }, (_, i) => { const d = addDays(ws, i); return { date: d, total_cents: dailyMap.get(d) || 0 }; });
  const methods = { cash: 0, transfer: 0, card: 0, cashapp: 0, zelle: 0 };
  for (const r of byMethod.results) methods[r.method] = r.total;
  return {
    date: today, currency: worker.currency,
    today: day, week: { ...week, from: ws, to: addDays(ws, 6), by_method: methods, days: week_days }, month: { ...month, from: ms },
    owing: owed, recent: recent.results,
  };
}

// Worker dashboard numbers.
import { addDays, localNow, weekdayOf, zonedToUtc, DAYS_LONG } from './time.js';
import { nowMs } from './util.js';

export async function workerStats(env, worker, days = 30) {
  const today = localNow(worker.timezone, nowMs(env)).date;
  const from = addDays(today, -(days - 1));
  const to = today;
  const fromMs = zonedToUtc(worker.timezone, from, 0);

  const [appts, revenue, revDaily, topServices, newClients, totalClients, upcoming] = await Promise.all([
    env.DB.prepare('SELECT date, start_min, status, source, total_cents FROM appointments WHERE worker_id = ? AND date >= ? AND date <= ?').bind(worker.id, from, to).all(),
    env.DB.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total FROM payments WHERE worker_id = ? AND paid_date >= ? AND paid_date <= ?').bind(worker.id, from, to).first(),
    env.DB.prepare('SELECT paid_date, SUM(amount_cents) AS total FROM payments WHERE worker_id = ? AND paid_date >= ? AND paid_date <= ? GROUP BY paid_date').bind(worker.id, from, to).all(),
    env.DB.prepare(`SELECT s.name, COUNT(*) AS n, SUM(s.price_cents) AS value FROM appointment_services s JOIN appointments a ON a.id = s.appointment_id
      WHERE a.worker_id = ? AND a.date >= ? AND a.date <= ? AND a.status IN ('booked','arrived','done') GROUP BY s.name ORDER BY n DESC LIMIT 5`).bind(worker.id, from, to).all(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM clients WHERE worker_id = ? AND created_at >= ? AND relation = ?').bind(worker.id, fromMs, 'client').first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM clients WHERE worker_id = ? AND relation = ?').bind(worker.id, 'client').first(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE worker_id = ? AND date > ? AND status = 'booked'`).bind(worker.id, today).first(),
  ]);

  const counts = { booked: 0, arrived: 0, done: 0, no_show: 0, cancelled: 0 };
  const sources = { link: 0, manual: 0, ai_whatsapp: 0, ai_instagram: 0 };
  const weekdays = Array(7).fill(0);
  const hours = Array(24).fill(0);
  for (const a of appts.results) {
    counts[a.status]++;
    if (a.status === 'cancelled') continue;
    sources[a.source] = (sources[a.source] || 0) + 1;
    weekdays[weekdayOf(a.date)]++;
    hours[Math.floor(a.start_min / 60)]++;
  }
  const bookings = counts.booked + counts.arrived + counts.done + counts.no_show;
  const settled = counts.done + counts.no_show;
  const revMap = new Map(revDaily.results.map((r) => [r.paid_date, r.total]));
  const series = Array.from({ length: days }, (_, i) => { const d = addDays(from, i); return { date: d, total_cents: revMap.get(d) || 0 }; });
  const busiest = weekdays.map((n, i) => ({ weekday: i, name: DAYS_LONG[i], bookings: n })).sort((a, b) => b.bookings - a.bookings || a.weekday - b.weekday);
  const peakHour = hours.indexOf(Math.max(...hours));

  return {
    range: { from, to, days },
    currency: worker.currency,
    bookings, counts, sources,
    revenue_cents: revenue.total,
    avg_ticket_cents: counts.done ? Math.round(revenue.total / counts.done) : 0,
    no_show_rate: settled ? Math.round((counts.no_show / settled) * 1000) / 10 : 0,
    new_clients: newClients.n,
    total_clients: totalClients.n,
    upcoming: upcoming.n,
    busiest_days: busiest,
    weekday_counts: weekdays,
    peak_hour: Math.max(...hours) > 0 ? peakHour : null,
    top_services: topServices.results,
    revenue_series: series,
  };
}

/**
 * Marlon Orders: small helpers shared by the rep's phone, the boss dashboard and the warehouse page (never the shop's page).
 *
 *   owedSummary(owed, today)  owed: [{ due, amount }] (unpaid invoices with a due date, from the server)
 *                             → { amount, days, count } for the ones already overdue by this phone's calendar, or null
 *   orderNo(n)  "No. 0012"     ORDER_STATUS  { new: "New", packing: "Packing", packed: "Packed", … }
 */
export const ORDER_STATUS = { new: "New", packing: "Packing", packed: "Packed", delivered: "Delivered", cancelled: "Cancelled" };
export const orderNo = (n) => `No. ${String(n || 0).padStart(4, "0")}`;
const dayNo = (s) => { const [y, m, d] = String(s).split("-").map(Number); return Date.UTC(y, m - 1, d) / 86_400_000; };
export function owedSummary(owed, today) {
  const late = (owed || []).filter((x) => x && /^\d{4}-\d{2}-\d{2}$/.test(x.due || "") && x.due < today);
  if (!late.length) return null;
  const amount = late.reduce((t, x) => t + Math.round((Number(x.amount) || 0) * 100), 0) / 100;
  const days = Math.max(...late.map((x) => dayNo(today) - dayNo(x.due)));
  return { amount, days, count: late.length };
}
export const owedText = (o, money) => `Owes ${money(o.amount)} overdue · ${o.days} day${o.days === 1 ? "" : "s"} late${o.count > 1 ? ` (${o.count} invoices)` : ""}`;
export const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

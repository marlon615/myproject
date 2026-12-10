/**
 * Marlon Orders · the warehouse link (/w?k=<key>), switched on by the maker for big companies.
 * Shows only orders to pack: items, quantities, the shop and the delivery date (and, for a shop with an overdue balance,
 * how much and how many days, so the rep can call about payment). No prices, no sales, no dashboard.
 *   Start packing → the order locks (the shop can't change it any more).   Packed → the rep and the boss see it.
 * Refreshes every 10 seconds while open.
 */
import { ORDER_STATUS, localToday, orderNo, owedSummary, owedText } from "./shop-common.js";

const root = document.getElementById("wh");
const KEY = (() => { const k = new URLSearchParams(location.search).get("k") || ""; return /^[0-9a-f]{32}$/.test(k) ? k : ""; })();
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const money = (n) => Number(n || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
const dayText = (s) => { const [y, m, d] = s.split("-").map(Number); const dt = new Date(y, m - 1, d); return `${DAYS[dt.getDay()]} ${d} ${MONTHS[m - 1]}`; };
const timeText = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };
const label = (l) => (l.size ? `${l.name} ${l.size}` : l.name);
const unitText = (u) => (u === "dozen" ? " dozen" : u === "bag" ? " bags" : u === "lb" ? " lb" : "");

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "class") n.className = v;
    else n.setAttribute(k, v === true ? "" : String(v));
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return n;
}
async function call(path, body) {
  let res;
  try { res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ k: KEY, ...body }), cache: "no-store" }); }
  catch { return { ok: false, status: 0, data: { error: "No connection. It refreshes by itself when you're back online." } }; }
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { ok: res.ok, status: res.status, data };
}

let last = null, timer = 0, note = "";
function stop(title, text) {
  clearTimeout(timer);
  root.replaceChildren(el("section", { class: "so-card so-stop", role: "alert" }, el("h1", {}, title), el("p", {}, text),
    el("button", { type: "button", class: "btn btn-primary", onclick: () => location.reload() }, "Try again")));
}

async function load() {
  clearTimeout(timer);
  if (!KEY) { stop("This link isn't complete", "Open the warehouse link exactly as you got it."); return; }
  const r = await call("/api/wh/orders", {});
  if (!r.ok && r.status !== 0) {
    if (r.data.state === "off") { stop("This warehouse link is switched off", "Ask your boss for the warehouse link."); return; }
    if (r.data.state === "unknown") { stop("This warehouse link doesn't work", "It may have been replaced by a new one. Ask your boss for the new link."); return; }
  }
  if (r.ok) last = r.data; else note = r.data.error || "";
  if (last) render(!r.ok);
  else root.replaceChildren(el("p", { class: "so-err" }, r.data.error || "Couldn't load the orders."));
  timer = setTimeout(load, 10000);
}

async function act(o, action, btn) {
  btn.disabled = true;
  btn.textContent = action === "packing" ? "Starting…" : "Saving…";
  const r = await call("/api/wh/set", { id: o.id, action });
  note = r.ok ? (action === "packing" ? `${orderNo(o.number)} for ${o.shop}: packing. The shop can't change it now.` : `${orderNo(o.number)} for ${o.shop} is packed. The rep and the boss can see it.`) : r.data.error || "That didn't save. Try again.";
  await load();
}

function card(o, today) {
  const owed = owedSummary(o.owed, today);
  const when = o.delivery < today ? "is-late" : o.delivery === today ? "is-today" : "";
  return el("li", { class: `so-order wh-order so-st-${o.status}`, "data-id": o.id },
    el("div", { class: "so-order-head" }, el("strong", {}, orderNo(o.number)), el("span", { class: `so-chip so-chip-${o.status}` }, ORDER_STATUS[o.status])),
    el("p", { class: "wh-shop" }, o.shop),
    el("p", { class: "so-order-meta" }, el("span", { class: `wh-when ${when}` }, `Deliver ${o.delivery === today ? "today" : dayText(o.delivery)}`), ` · ${o.lines.length} item${o.lines.length === 1 ? "" : "s"}${o.address ? ` · ${o.address}` : ""}`),
    owed ? el("p", { class: "wh-owed", role: "note" }, owedText(owed, money)) : null,
    el("ul", { class: "so-rev-list so-order-lines" }, o.lines.map((l) => el("li", {}, el("span", {}, label(l)), el("strong", { class: "num" }, `${l.qty}${unitText(l.unit)}`)))),
    o.note ? el("p", { class: "so-order-note" }, `Note from the shop: ${o.note}`) : null,
    o.status === "new" ? el("button", { type: "button", class: "btn btn-primary btn-block so-big wh-act wh-start", onclick: (e) => act(o, "packing", e.currentTarget) }, "Start packing") : null,
    o.status === "packing" ? el("button", { type: "button", class: "btn btn-primary btn-block so-big wh-act wh-packed", onclick: (e) => act(o, "packed", e.currentTarget) }, "Packed") : null,
    o.status === "packed" ? el("p", { class: "so-fine" }, `Packed at ${timeText(o.packedAt)}.`) : null);
}

function render(offline) {
  const today = localToday();
  const all = last.orders || [];
  const byDay = (a, b) => a.delivery.localeCompare(b.delivery) || a.number - b.number;
  const fresh = all.filter((o) => o.status === "new").sort(byDay), packing = all.filter((o) => o.status === "packing").sort(byDay), packed = all.filter((o) => o.status === "packed").sort((a, b) => (b.packedAt || "").localeCompare(a.packedAt || ""));
  document.title = `Warehouse · ${last.company}`;
  root.replaceChildren(...[
    el("header", { class: "so-head" }, el("p", { class: "so-kicker" }, "Warehouse"), el("h1", { class: "so-shop" }, last.company)),
    offline ? el("p", { class: "so-note is-bad" }, "No connection: showing the last list. It refreshes by itself.") : null,
    note ? el("p", { class: "so-note", role: "status" }, note) : null,
    el("div", { class: "wh-tiles" },
      el("div", { class: "wh-tile" }, el("b", { class: "num", id: "wh-n-new" }, String(fresh.length)), el("span", {}, "To pack")),
      el("div", { class: "wh-tile" }, el("b", { class: "num", id: "wh-n-packing" }, String(packing.length)), el("span", {}, "Packing")),
      el("div", { class: "wh-tile" }, el("b", { class: "num", id: "wh-n-packed" }, String(packed.length)), el("span", {}, "Packed"))),
    packing.length ? [el("h2", { class: "wh-h" }, "Packing now"), el("ul", { class: "so-orders", id: "wh-packing" }, packing.map((o) => card(o, today)))] : null,
    el("h2", { class: "wh-h" }, "To pack"),
    fresh.length ? el("ul", { class: "so-orders", id: "wh-new" }, fresh.map((o) => card(o, today))) : el("p", { class: "so-card so-empty" }, "Nothing to pack right now. New orders appear here by themselves."),
    packed.length ? [el("h2", { class: "wh-h" }, "Packed (last 36 hours)"), el("ul", { class: "so-orders", id: "wh-packed" }, packed.map((o) => card(o, today)))] : null].flat().filter(Boolean));
  note = "";
}

document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load(); });
load();

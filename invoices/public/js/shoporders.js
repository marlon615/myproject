/**
 * Shop orders in the invoice app. Each shop gets a private order link (sent by WhatsApp); the manager picks a 4-number
 * ordering password the first time, then orders by name and quantity (never seeing a price or a balance).
 *
 *   Orders       New orders appear here by themselves (checked every 10 seconds while the app is open, and when it comes
 *                back to the front), with the delivery date and, for a shop with an overdue balance on this phone, how much
 *                and how many days late. Each order shows the invoice priced with what this phone last charged that shop
 *                for each item; one tap makes the invoice, ready for the signature. Making it locks the order, and once
 *                the invoice is signed the order is Delivered.
 *   Shops        One link per shop: send it, switch it off, reset its password, or give it a new link.
 *   Out of stock Items switched to Out disappear from every shop's link until switched back.
 *
 * Only a phone set up with the one-time setup link (/?orders=…) sees this; its key stays in this phone's storage.
 *
 *   setupShopOrders({ bar, products, makeInvoice, openInvoice })    // app.js, once
 */
import { invoices, settings } from "./db.js";
import { h, money, storeKey, uid } from "./util.js";
import { toast } from "./ui.js";
import { ORDER_STATUS, localToday, orderNo, owedSummary, owedText } from "./shop-common.js";

const CACHE = "shopOrders";        // the last answer from the server (for offline): { links, orders, oos, warehouse, at }
const SEEN = "shopOrdersSeen";     // order id → the status (and rev) this phone last saw, to tell the rep what's new
let opts = {};
let on = false;
// append that skips empty (null) parts, so "null" never shows on screen
const put = (el, ...kids) => el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
let data = null;
let running = null;
let sheetApi = null;               // the open sheet: { render }

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayText = (s) => { if (!s) return ""; const [y, m, d] = s.split("-").map(Number); const dt = new Date(y, m - 1, d); return `${DAYS[dt.getDay()]} ${d} ${MONTHS[m - 1]}`; };
const whenText = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? "" : `${d.getDate()} ${MONTHS[d.getMonth()]}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`; };
const label = (l) => (l.size ? `${l.name} ${l.size}` : l.name);
const unitText = (u) => (u === "dozen" ? " dozen" : u === "bag" ? " bags" : u === "lb" ? " lb" : "");
const cents = (n) => Math.round((Number(n) || 0) * 100);
const isOpen = (o) => o.status === "new" || o.status === "packing" || o.status === "packed";

const icon = (d) => {
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("class", "icon"); svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path"); p.setAttribute("d", d); svg.append(p);
  return svg;
};
const ICON = {
  inbox: "M4 13.5 6.5 5h11l2.5 8.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 13.5h4.5l1 2.5h5l1-2.5H20",
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
};

export const OWNER = "ordersOwner"; // { token, at } — this phone's private key for its shop orders
async function api(sub, body = {}) {
  const own = await settings.get(OWNER, null);
  let res;
  try {
    res = await fetch(`/api/own${sub}`, { method: "POST", headers: { "content-type": "application/json", Authorization: `Bearer ${own?.token || ""}` }, cache: "no-store",
      body: JSON.stringify(body) });
  } catch { return { ok: false, status: 0, data: { error: "No connection. Try again when you're online." } }; }
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

/** Sets this phone up for shop orders with the one-time setup link (/?orders=<code>). */
export async function claimOwner(setup) {
  let device = await settings.get("ordersDevice", null);
  if (!device) { device = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""); await settings.set("ordersDevice", device); }
  let res;
  try {
    res = await fetch("/api/own/claim", { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", body: JSON.stringify({ setup, device }) });
  } catch { return { ok: false, error: "No connection. Open the setup link again when you're online." }; }
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.token) return { ok: false, error: d.error || "This setup link didn't work." };
  await settings.set(OWNER, { token: d.token, at: new Date().toISOString() });
  return { ok: true };
}

/** The product list the shops see: names and units only (prices never leave this phone). Sent when it changes. */
let lastSent = null;
async function sendProducts() {
  const list = (opts.products?.() || []).map((p) => ({ id: p.id, name: p.name, unit: p.unit || "each" }));
  const sig = JSON.stringify(list);
  if (sig === lastSent) return;
  const r = await api("/products", { products: list });
  if (r.ok) lastSent = sig;
}

export function setupShopOrders(o) {
  opts = o;
  settings.get(CACHE, null).then((c) => { if (c && !data) { data = c; renderBar(); } }, () => {});
  settings.get(OWNER, null).then((own) => setOn(Boolean(own?.token)), () => {});
  setInterval(() => { if (on && document.visibilityState === "visible") refresh().catch(() => {}); }, 10000);
  window.addEventListener("online", () => { if (on) refresh().catch(() => {}); });
  document.addEventListener("visibilitychange", () => { if (on && document.visibilityState === "visible") refresh().catch(() => {}); });
  window.__shopOrders = () => refresh(); // (used by the tests)
}
/** This phone was just set up (or the product list changed): show the button and send the product names. */
export function shopOrdersOn() { lastSent = null; setOn(true); }
export function productsChanged() { if (on) sendProducts().catch(() => {}); }

function setOn(next) {
  on = next;
  if (!on) { sheetApi?.close(); renderSetupBar(); return; }
  renderBar();
  refresh().catch(() => {});
}

/** Not set up on this phone yet: the button asks for the setup link (an iPhone home-screen app has no address bar). */
function renderSetupBar() {
  const btn = h("button", { type: "button", class: "btn pro-btn orders-btn", id: "orders-setup-open", onclick: () => openSetup() }, icon(ICON.inbox), "Shop orders");
  opts.bar.replaceChildren(h("span", { class: "pro-tag orders-tag" }, "Orders"), btn);
  opts.bar.hidden = false;
}

/** The setup code from a pasted setup link (or the bare code). */
export function setupCodeFrom(text) {
  const t = String(text || "").trim();
  const m = /[?&]orders=([0-9a-f]{32,128})\b/i.exec(t) || /^([0-9a-f]{32,128})$/i.exec(t);
  return m ? m[1].toLowerCase() : null;
}

function openSetup() {
  const titleId = uid("t_");
  const dlg = h("dialog", { class: "pro-sheet orders-sheet orders-setup", "aria-labelledby": titleId });
  const close = () => { dlg.close(); dlg.remove(); };
  const input = h("input", { type: "text", id: "orders-setup-input", class: "input", autocomplete: "off", autocapitalize: "off", spellcheck: "false",
    placeholder: "Paste the setup link here", "aria-label": "Your setup link" });
  const msg = h("p", { class: "orders-msg", role: "status", hidden: true });
  const say = (t, bad = false) => { msg.textContent = t; msg.hidden = !t; msg.classList.toggle("is-bad", bad); };
  const go = h("button", { type: "submit", class: "btn btn-primary btn-block btn-tall", id: "orders-setup-go" }, "Turn on shop orders");
  const paste = h("button", { type: "button", class: "btn btn-block", id: "orders-setup-paste", onclick: async () => {
    try { input.value = (await navigator.clipboard.readText()) || ""; say(""); } catch { input.focus(); say("Press and hold in the box, then tap Paste."); }
  } }, "Paste");
  const form = h("form", { class: "orders-card orders-setup-form", onsubmit: async (e) => {
    e.preventDefault();
    const code = setupCodeFrom(input.value);
    if (!code) { say("That isn't the setup link. Copy the whole link and paste it again.", true); return; }
    go.disabled = true; say("Turning it on…");
    const r = await claimOwner(code);
    go.disabled = false;
    if (!r.ok) { say(r.error, true); return; }
    close();
    shopOrdersOn();
    toast("Shop orders is on for this phone. Tap Shop orders to make your shops' links.");
    openSheet();
  } },
    h("p", { class: "orders-note" }, "Turn on shop orders for this phone once with your private setup link. Your invoices, customers and who owes you stay just as they are."),
    input, paste, go, msg);
  dlg.append(h("header", { class: "pro-head" },
    h("div", {}, h("p", { class: "pro-kicker" }, "Marlon Williams"), h("h2", { id: titleId, tabindex: "-1" }, "Shop orders")),
    h("button", { type: "button", class: "btn btn-icon btn-ghost pro-x", "aria-label": "Close", onclick: () => close() }, icon(ICON.close))),
    h("div", { class: "pro-body orders-body" }, form));
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  dlg.querySelector("h2").focus();
}

function renderBar() {
  if (!on) return;
  const n = (data?.orders || []).filter((x) => x.status === "new").length;
  const btn = h("button", { type: "button", class: "btn pro-btn orders-btn", id: "orders-open", onclick: () => openSheet() }, icon(ICON.inbox), "Shop orders",
    h("span", { class: "pro-count", id: "orders-count", hidden: !n, "aria-label": `${n} new` }, String(n)));
  opts.bar.replaceChildren(h("span", { class: "pro-tag orders-tag" }, "Orders"), btn);
  opts.bar.hidden = false;
}

/** Asks the server for this phone's shops and orders, tells the rep what's new, and keeps orders in step with invoices. */
export function refresh() {
  if (running) return running;
  running = (async () => {
    if (navigator.onLine === false) return data;
    await sendProducts().catch(() => {});
    const r = await api("");
    if (r.status === 401) { await settings.remove(OWNER); setOn(false); return null; } // the key was replaced (set up on another phone)
    if (!r.ok) return data;
    if (!r.data.on) { data = null; await settings.set(CACHE, null); sheetApi?.render(); return null; }
    data = { ...r.data, at: new Date().toISOString() };
    if (!data.team) await addOwnOwed(data.orders); // a solo business: the owner's own invoices say who owes
    await settings.set(CACHE, data);
    await announce(data.orders);
    await keepInStep(data.orders);
    renderBar();
    sheetApi?.render();
    return data;
  })().finally(() => { running = null; });
  return running;
}

/** A solo business has no boss dashboard: unpaid invoices with a due date on this phone give each shop's balance. */
async function addOwnOwed(orders) {
  if (!orders?.length) return;
  const byShop = new Map();
  for (const inv of await invoices.all().catch(() => [])) {
    const pay = inv.payment;
    if (!pay || pay.status !== "unpaid" || !/^\d{4}-\d{2}-\d{2}$/.test(pay.dueDate || "")) continue;
    const total = Number.isFinite(Number(inv.total)) && inv.total !== null && inv.total !== undefined ? Number(inv.total)
      : (inv.items || []).reduce((t, it) => t + Math.round((Number(it.qty) || 0) * (Number(it.price) || 0) * 100), 0) / 100 - (Number(inv.credit?.amount) || 0);
    if (!(total > 0)) continue;
    const k = storeKey(inv.store);
    if (!byShop.has(k)) byShop.set(k, []);
    byShop.get(k).push({ due: pay.dueDate, amount: total, number: inv.number });
  }
  for (const o of orders) if (!o.owed?.length) o.owed = byShop.get(storeKey(o.shop)) || null;
}

/** A toast for each new order, change, cancel and packed order since this phone last looked. */
async function announce(orders) {
  const seen = (await settings.get(SEEN, null));
  const next = {};
  for (const o of orders) next[o.id] = `${o.status}:${o.rev}`;
  if (seen) {
    const news = [];
    for (const o of orders) {
      const was = seen[o.id];
      if (!was) { if (o.status === "new") news.push(`New order from ${o.shop} · delivery ${dayText(o.delivery)}`); continue; }
      const [st] = was.split(":");
      if (was === next[o.id]) continue;
      if (o.status === "cancelled" && st !== "cancelled") news.push(`${o.shop} cancelled order ${orderNo(o.number)}`);
      else if (o.status === "packed" && st !== "packed") news.push(`Order ${orderNo(o.number)} for ${o.shop} is packed`);
      else if (o.status === "new" && st === "new") news.push(`${o.shop} changed order ${orderNo(o.number)}`);
    }
    if (news.length) toast(news.length === 1 ? news[0] : `${news[0]} (+${news.length - 1} more)`);
  }
  await settings.set(SEEN, next);
}

/** Invoices made from orders: tell the server (if that didn't get through), and an invoice that's signed = Delivered. */
async function keepInStep(orders) {
  const byOrder = new Map();
  for (const inv of await invoices.all()) if (inv.shopOrder?.id) byOrder.set(inv.shopOrder.id, inv);
  for (const o of orders) {
    const inv = byOrder.get(o.id);
    if (!inv || o.status === "cancelled") continue;
    if (o.invoiceId !== inv.id) await api("/set", { id: o.id, action: "invoiced", invoiceId: inv.id, invoiceNumber: inv.number || null }).then((r) => { if (r.ok) Object.assign(o, r.data.order); });
    if (inv.signature && o.status !== "delivered") await api("/set", { id: o.id, action: "delivered" }).then((r) => { if (r.ok) Object.assign(o, r.data.order); });
  }
}

/** The price this phone last charged this shop for an item (newest invoice first), else the product's own price. */
async function pricer(shop) {
  const k = storeKey(shop);
  const past = (await invoices.all()).filter((inv) => storeKey(inv.store) === k); // newest first
  const products = opts.products();
  return (l) => {
    const name = storeKey(label(l));
    const p = products.find((x) => x.id === l.id) || products.find((x) => storeKey(x.name) === name);
    for (const inv of past) for (const it of inv.items || []) {
      if (it.price === null || it.price === undefined || !Number.isFinite(Number(it.price))) continue;
      if ((it.productId && (it.productId === l.id || (p && it.productId === p.id))) || storeKey(it.name) === name) return { price: Number(it.price), from: "shop", product: p };
    }
    return { price: p?.price ?? null, from: p?.price != null ? "list" : "none", product: p };
  };
}

// ── The sheet ────────────────────────────────────────────────────────────

const view = { tab: "orders", filter: "open", order: null, fresh: null }; // fresh: the link just made (shown on top of the Shops tab)

function openSheet(tab = null) {
  view.tab = tab || "orders"; view.fresh = null; // the button always opens on the orders
  view.order = null;
  const titleId = uid("t_");
  const dlg = h("dialog", { class: "pro-sheet orders-sheet", "aria-labelledby": titleId });
  const body = h("div", { class: "pro-body orders-body" });
  const close = () => { sheetApi = null; dlg.close(); dlg.remove(); };
  dlg.append(h("header", { class: "pro-head" },
    h("div", {}, h("p", { class: "pro-kicker" }, "Marlon Williams"), h("h2", { id: titleId, tabindex: "-1" }, "Shop orders")),
    h("button", { type: "button", class: "btn btn-icon btn-ghost pro-x", "aria-label": "Close", onclick: () => close() }, icon(ICON.close))), body);
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  dlg.querySelector("h2").focus();
  let busy = false; // (a refresh never wipes what the rep is typing)
  const render = () => {
    if (busy || body.querySelector("input:focus, textarea:focus")) return;
    const tabs = h("nav", { class: "orders-tabs", role: "tablist" }, [["orders", "Orders"], ["shops", "Shops"], ["stock", "Out of stock"]].map(([id, text]) =>
      h("button", { type: "button", role: "tab", class: "orders-tab", id: `orders-tab-${id}`, "aria-selected": String(view.tab === id), onclick: () => { view.tab = id; view.order = null; view.fresh = null; render(); } }, text)));
    const content = view.tab === "shops" ? shopsTab(render, (v) => { busy = v; }) : view.tab === "stock" ? stockTab() : view.order ? orderDetail(view.order, render, close) : ordersTab(render);
    body.replaceChildren(tabs, content);
  };
  sheetApi = { render, close };
  render();
  refresh().catch(() => {});
}

function ordersTab(render) {
  const all = data?.orders || [];
  const groups = { open: all.filter(isOpen), delivered: all.filter((o) => o.status === "delivered"), cancelled: all.filter((o) => o.status === "cancelled"), all };
  const chips = h("div", { class: "orders-chips", role: "group", "aria-label": "Which orders" }, [["open", "Open"], ["delivered", "Delivered"], ["cancelled", "Cancelled"], ["all", "All"]].map(([id, text]) =>
    h("button", { type: "button", class: `orders-chip${view.filter === id ? " is-on" : ""}`, "aria-pressed": String(view.filter === id), "data-filter": id, onclick: () => { view.filter = id; render(); } }, `${text} ${groups[id].length}`)));
  const shown = [...groups[view.filter]].sort((a, b) => (view.filter === "open" ? a.delivery.localeCompare(b.delivery) || a.number - b.number : b.created.localeCompare(a.created)));
  const today = localToday();
  const stale = data?.at && Date.now() - new Date(data.at).getTime() > 60000 ? h("p", { class: "orders-note" }, `Last checked ${whenText(data.at)}. New orders show when you're online.`) : null;
  if (!data) return h("div", {}, h("p", { class: "orders-empty" }, navigator.onLine === false ? "Connect to the internet to see your shops' orders." : "Loading…"));
  if (!data.links?.length && !all.length) {
    return h("div", { class: "orders-start" }, h("p", { class: "orders-empty" }, "No shops yet. Make an order link for each of your shops and send it by WhatsApp: their orders land here by themselves."),
      h("button", { type: "button", class: "btn btn-primary btn-block btn-tall", id: "orders-first-link", onclick: () => { view.tab = "shops"; render(); } }, "Make a shop's order link"));
  }
  return h("div", {}, stale, chips,
    shown.length ? h("ul", { class: "orders-list", id: "orders-list" }, shown.map((o) => {
      const owed = owedSummary(o.owed, today);
      return h("li", {}, h("button", { type: "button", class: `orders-card st-${o.status}`, "data-id": o.id, onclick: () => { view.order = o.id; render(); } },
        h("span", { class: "orders-card-top" }, h("strong", {}, o.shop), h("span", { class: `so-chip so-chip-${o.status}` }, ORDER_STATUS[o.status])),
        h("span", { class: "orders-card-meta" }, `${orderNo(o.number)} · deliver ${o.delivery === today ? "today" : dayText(o.delivery)} · ${o.lines.length} item${o.lines.length === 1 ? "" : "s"}`),
        owed ? h("span", { class: "orders-owed" }, owedText(owed, money)) : null,
        o.invoiceNumber ? h("span", { class: "orders-card-inv" }, `Invoice No. ${String(o.invoiceNumber).padStart(4, "0")}`) : null));
    })) : h("p", { class: "orders-empty" }, view.filter === "open" ? "No open orders right now. New ones appear here by themselves." : "None here."));
}

function orderDetail(id, render, closeSheet) {
  const o = (data?.orders || []).find((x) => x.id === id);
  if (!o) { view.order = null; return ordersTab(render); }
  const box = h("div", { class: "orders-detail", id: "orders-detail", "data-id": o.id });
  const today = localToday();
  const owed = owedSummary(o.owed, today);
  const msg = h("p", { class: "orders-msg", role: "status", hidden: true });
  const say = (t, bad = false) => { msg.textContent = t; msg.hidden = !t; msg.classList.toggle("is-bad", bad); };
  const set = async (action, btn, extra = {}) => {
    btn.disabled = true;
    const r = await api("/set", { id: o.id, action, ...extra });
    btn.disabled = false;
    if (r.data.order) Object.assign(o, r.data.order);
    if (!r.ok) { say(r.data.error || "That didn't save. Try again.", true); return false; }
    await settings.set(CACHE, data);
    renderBar();
    render();
    return true;
  };
  const table = h("div", { class: "orders-inv" }, h("p", { class: "orders-loading" }, "Working out the invoice…"));
  put(box, 
    h("button", { type: "button", class: "btn btn-ghost orders-back", onclick: () => { view.order = null; render(); } }, "‹ All orders"),
    h("div", { class: "orders-detail-head" }, h("div", {}, h("h3", {}, o.shop), h("p", { class: "orders-card-meta" }, `${orderNo(o.number)} · sent ${whenText(o.created)}${o.updated !== o.created && o.status === "new" ? ` · changed ${whenText(o.updated)}` : ""}`)),
      h("span", { class: `so-chip so-chip-${o.status}` }, ORDER_STATUS[o.status])),
    h("p", { class: "orders-deliver" }, `Deliver ${o.delivery === today ? "today" : dayText(o.delivery)}${o.address ? ` · ${o.address}` : ""}`),
    owed ? h("div", { class: "orders-owed-box", role: "note" }, h("strong", {}, owedText(owed, money)), h("span", {}, "Call the shop's manager about payment before you deliver.")) : null,
    o.note ? h("p", { class: "orders-shopnote" }, `Note from the shop: ${o.note}`) : null,
    table, msg);
  // The invoice, with this shop's own prices and the total.
  pricer(o.shop).then((priceOf) => {
    let total = 0, missing = 0;
    const rows = o.lines.map((l) => {
      const { price, from } = priceOf(l);
      const line = price === null ? null : Math.round(cents(price) * Number(l.qty)) / 100;
      if (line === null) missing++; else total += cents(line);
      return h("tr", {}, h("td", {}, label(l), from === "list" ? h("small", { class: "orders-from" }, "usual price") : null),
        h("td", { class: "num" }, `${l.qty}${unitText(l.unit)}`), h("td", { class: "num" }, price === null ? "—" : money(price)), h("td", { class: "num" }, line === null ? "—" : money(line)));
    });
    table.replaceChildren(...[
      h("table", { class: "orders-table", id: "orders-table" }, h("thead", {}, h("tr", {}, h("th", {}, "Item"), h("th", {}, "Qty"), h("th", {}, "Price"), h("th", {}, "Total"))),
        h("tbody", {}, rows), h("tfoot", {}, h("tr", {}, h("td", { colspan: "3" }, "Invoice total"), h("td", { class: "num", id: "orders-total" }, money(total / 100))))),
      missing ? h("p", { class: "orders-note is-bad" }, `${missing} item${missing === 1 ? " has" : "s have"} no price yet: set ${missing === 1 ? "it" : "them"} on the invoice before it's signed.`) : null,
      h("p", { class: "orders-note" }, "Prices are what you last charged this shop (or the usual price for anything new to them).")].filter(Boolean));
    const acts = h("div", { class: "orders-acts" });
    if (o.status !== "cancelled") {
      if (o.invoiceId) acts.append(h("button", { type: "button", class: "btn btn-primary btn-block btn-tall", id: "orders-open-invoice", onclick: async () => { closeSheet(); await opts.openInvoice(o.invoiceId); } },
        `Open invoice No. ${String(o.invoiceNumber || 0).padStart(4, "0")}`));
      else acts.append(h("button", { type: "button", class: "btn btn-primary btn-block btn-tall", id: "orders-make-invoice", onclick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        const items = o.lines.map((l) => { const { price, product } = priceOf(l); return { productId: product?.id || null, name: product?.name || label(l), qty: l.qty, unit: l.unit, price }; });
        const inv = await opts.makeInvoice({ store: o.shop, address: o.address || "", items, shopOrder: { id: o.id, number: o.number } });
        o.invoiceId = inv.id; o.invoiceNumber = inv.number;
        const r = await api("/set", { id: o.id, action: "invoiced", invoiceId: inv.id, invoiceNumber: inv.number || null });
        if (r.ok && r.data.order) Object.assign(o, r.data.order);
        await settings.set(CACHE, data);
        closeSheet();
        toast(`Invoice No. ${String(inv.number).padStart(4, "0")} is ready for ${o.shop}'s signature.`);
      } }, "Make the invoice"));
      if (!data.warehouse && o.status === "new") acts.append(h("button", { type: "button", class: "btn btn-block", id: "orders-packing", onclick: (e) => set("packing", e.currentTarget) }, "Start packing"));
      if (!data.warehouse && o.status === "packing") acts.append(h("button", { type: "button", class: "btn btn-block", id: "orders-packed", onclick: (e) => set("packed", e.currentTarget) }, "Packed"));
      if (o.status !== "delivered") acts.append(h("button", { type: "button", class: "btn btn-block", id: "orders-delivered", onclick: (e) => set("delivered", e.currentTarget) }, "Mark delivered"),
        h("button", { type: "button", class: "btn btn-block btn-ghost orders-cancel", id: "orders-cancel", onclick: (e) => { if (confirm(`Cancel order ${orderNo(o.number)} for ${o.shop}?`)) set("cancel", e.currentTarget); } }, "Cancel order"));
    }
    if (data.warehouse && isOpen(o)) acts.append(h("p", { class: "orders-note" }, o.status === "new" ? "Your warehouse packs this order. The shop can change it until packing starts." : o.status === "packing" ? "The warehouse is packing it now." : `Packed ${whenText(o.packedAt)}: ready to deliver.`));
    else if (!data.warehouse && o.status === "new" && !o.invoiceId) acts.append(h("p", { class: "orders-note" }, "The shop can still change or cancel it. Start packing (or making the invoice) locks it."));
    if (o.status === "delivered") acts.append(h("p", { class: "orders-note" }, `Delivered ${whenText(o.deliveredAt)}.`));
    if (o.status === "cancelled") acts.append(h("p", { class: "orders-note" }, `Cancelled ${o.cancelledBy === "shop" ? "by the shop" : "by you"} ${whenText(o.cancelledAt)}.`));
    table.after(acts);
  });
  return box;
}

// ── Shops: one private order link per shop ───────────────────────────────

function shareText(l) {
  return `Hello ${l.shop}, here is your private link to order from ${data?.company || "us"}:\n${l.link}\n\nThe first time you open it, choose a 4-number ordering password. You'll need it for every order, so keep it private.`;
}
function whatsapp(l) { return `https://wa.me/?text=${encodeURIComponent(shareText(l))}`; }
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); const was = btn.textContent; btn.textContent = "Copied"; setTimeout(() => { btn.textContent = was; }, 1500); }
  catch { prompt("Copy this link:", text); }
}

function shopsTab(render, setBusy) {
  const box = h("div", { class: "orders-shops" });
  const stores = h("datalist", { id: "orders-stores" });
  invoices.knownStores().then((list) => { stores.replaceChildren(...list.sort((a, b) => a.name.localeCompare(b.name)).map((s) => h("option", { value: s.name }))); box._stores = list; }).catch(() => {});
  const name = h("input", { type: "text", id: "orders-shop-name", maxlength: "60", autocapitalize: "words", autocomplete: "off", placeholder: "e.g. Hill Top Grocery" });
  name.setAttribute("list", "orders-stores");
  const address = h("input", { type: "text", id: "orders-shop-address", maxlength: "120", autocapitalize: "words", autocomplete: "off", placeholder: "Street and town (optional)" });
  name.addEventListener("change", () => { const s = (box._stores || []).find((x) => storeKey(x.name) === storeKey(name.value)); if (s && !address.value) address.value = s.address || ""; });
  const err = h("p", { class: "orders-msg is-bad", role: "alert", hidden: true });
  const made = h("div", { class: "orders-made", id: "orders-made" });
  const form = h("form", { class: "orders-new", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.hidden = true;
    if (!name.value.trim()) { err.textContent = "Type the shop's name (the same name you put on its invoices)."; err.hidden = false; name.focus(); return; }
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; setBusy(true);
    const r = await api("/link", { shop: name.value.trim(), address: address.value.trim() });
    btn.disabled = false; setBusy(false);
    if (!r.ok) { err.textContent = r.data.error || "That didn't work. Try again."; err.hidden = false; return; }
    name.value = ""; address.value = "";
    view.fresh = { key: r.data.link.key, existed: Boolean(r.data.existed) };
    made.replaceChildren(linkCard(r.data.link, render, true, r.data.existed));
    refresh().catch(() => {}); // the list below updates (and the card stays: view.fresh)
  } },
  h("h3", {}, "New shop link"),
  h("label", { class: "orders-field" }, h("span", {}, "Shop name"), name, stores),
  h("label", { class: "orders-field" }, h("span", {}, "Address"), address), err,
  h("button", { type: "submit", class: "btn btn-primary btn-block", id: "orders-make-link" }, "Make the order link"));
  const fresh = view.fresh && (data?.links || []).find((l) => l.key === view.fresh.key);
  if (fresh) made.append(linkCard(fresh, render, true, view.fresh.existed));
  const links = [...(data?.links || [])].sort((a, b) => a.shop.localeCompare(b.shop, undefined, { sensitivity: "base", numeric: true }));
  put(box, form, made, links.length ? h("h3", { class: "orders-h" }, `Your shops (${links.length})`) : null,
    h("ul", { class: "orders-links", id: "orders-links" }, links.map((l) => h("li", {}, linkCard(l, render)))));
  return box;
}

function linkCard(l, render, fresh = false, existed = false) {
  const state = l.off ? "Switched off" : !l.passSet ? (l.openedAt ? "Opened · no password yet" : "Not opened yet") : "Ready to order";
  const more = h("details", { class: "orders-more" }, h("summary", {}, "More"),
    h("div", { class: "orders-more-body" },
      h("button", { type: "button", class: "btn btn-block", onclick: async (e) => {
        if (!confirm(`Reset ${l.shop}'s ordering password? The manager chooses a new one the next time they open the link.`)) return;
        e.currentTarget.disabled = true; const r = await api("/link-set", { link: l.key, resetPass: true }); if (r.ok) { toast("Password reset. Tell the manager to open the link and choose a new one."); await refresh(); } else toast(r.data.error || "That didn't work.");
      } }, "Reset ordering password"),
      h("button", { type: "button", class: "btn btn-block", onclick: async (e) => {
        if (!l.off && !confirm(`Switch off ${l.shop}'s order link? They can't order until you switch it back on.`)) return;
        e.currentTarget.disabled = true; const r = await api("/link-set", { link: l.key, off: !l.off }); if (r.ok) await refresh(); else toast(r.data.error || "That didn't work.");
      } }, l.off ? "Switch the link back on" : "Switch the link off"),
      h("button", { type: "button", class: "btn btn-block", onclick: async (e) => {
        if (!confirm(`Give ${l.shop} a new link? The old link stops working, and the manager chooses a new password. Their orders are kept.`)) return;
        e.currentTarget.disabled = true; const r = await api("/link-set", { link: l.key, renew: true }); if (r.ok) { await refresh(); toast("New link made. Send it to the shop."); } else toast(r.data.error || "That didn't work.");
      } }, "Give a new link")));
  return h("div", { class: `orders-link${l.off ? " is-off" : ""}${fresh ? " is-fresh" : ""}`, "data-key": l.key },
    fresh ? h("p", { class: "orders-note" }, existed ? `${l.shop} already has an order link. Send it again:` : `Order link made for ${l.shop}. Send it by WhatsApp:`) : null,
    h("div", { class: "orders-link-top" }, h("strong", {}, l.shop), h("span", { class: `orders-state${l.passSet && !l.off ? " is-ready" : ""}` }, state)),
    l.address ? h("p", { class: "orders-card-meta" }, l.address) : null,
    h("div", { class: "orders-link-acts" },
      h("a", { class: "btn btn-primary orders-wa", href: whatsapp(l), target: "_blank", rel: "noopener" }, "WhatsApp"),
      h("button", { type: "button", class: "btn orders-copy", onclick: (e) => copy(l.link, e.currentTarget) }, "Copy link"),
      navigator.share ? h("button", { type: "button", class: "btn orders-share", onclick: () => navigator.share({ text: shareText(l) }).catch(() => {}) }, "Share") : null),
    fresh ? null : more);
}

// ── Out of stock ─────────────────────────────────────────────────────────

function stockTab() {
  const box = h("div", { class: "orders-stock" });
  const out = (data?.oos || []).length;
  const search = h("input", { type: "search", id: "orders-stock-search", class: "orders-search", placeholder: "Search products", autocomplete: "off", "aria-label": "Search products" });
  const list = h("ul", { class: "orders-stock-list", id: "orders-stock-list" }, h("li", { class: "orders-empty" }, "Loading…"));
  let items = [];
  const fill = () => {
    const q = search.value.trim().toLowerCase();
    const shown = items.filter((p) => !q || label(p).toLowerCase().includes(q));
    shown.sort((a, b) => Number(b.out) - Number(a.out) || label(a).localeCompare(label(b), undefined, { sensitivity: "base", numeric: true }));
    list.replaceChildren(...(shown.length ? shown.map((p) => {
      const box2 = h("input", { type: "checkbox", role: "switch", checked: p.out || null, "aria-label": `${label(p)} out of stock` });
      box2.addEventListener("change", async () => {
        const want = box2.checked;
        box2.disabled = true;
        const r = await api("/oos", { id: p.id, out: want });
        box2.disabled = false;
        if (!r.ok) { box2.checked = !want; toast(r.data.error || "That didn't save. Try again."); return; }
        p.out = want;
        toast(want ? `${label(p)} is out of stock: it's gone from your shops' order links.` : `${label(p)} is back on your shops' order links.`);
        refresh().catch(() => {});
        li.classList.toggle("is-out", want);
      });
      const li = h("li", { class: `orders-stock-item${p.out ? " is-out" : ""}`, "data-id": p.id }, h("span", {}, label(p)),
        h("label", { class: "ed-switch" }, box2, h("span", { class: "ed-switch-track", "aria-hidden": "true" }), h("span", { class: "ed-switch-text" }, "Out")));
      return li;
    }) : [h("li", { class: "orders-empty" }, items.length ? "Nothing matches." : "No products yet. The shop links show the products on your invoice screen.")]));
  };
  search.addEventListener("input", fill);
  api("/stock").then((r) => { if (!r.ok) { list.replaceChildren(h("li", { class: "orders-empty" }, r.data.error || "Couldn't load the products.")); return; } items = r.data.products || []; fill(); });
  put(box, h("p", { class: "orders-note" }, `Switch an item to Out and it disappears from every shop's order link until you switch it back. ${out ? `${out} out of stock now.` : ""}`), search, list);
  return box;
}

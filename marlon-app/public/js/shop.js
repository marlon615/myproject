/**
 * Marlon Orders · the shop's order link (/o?s=<link>), opened by the shop manager on their own phone.
 *
 *  - The first time, the manager chooses a 4-number ordering password (kept on the server as a salted hash only).
 *    Every order, change and cancel needs it, so a forwarded link can't send orders. It's never saved on this phone.
 *  - The company's products, live from Marlon: names and sizes only (no prices: each shop has its own), alphabetical,
 *    with search. Out-of-stock items don't show. The list is kept on this phone and downloaded again only when it
 *    changed, so it opens fast on slow data.
 *  - Tap + (or type how many), pick the delivery date, send. The order goes straight to the shop's sales rep.
 *  - My orders: each order's items, delivery date and status. Change or cancel it until the warehouse starts packing.
 *  - This page never shows prices, totals, balances or payment reminders.
 */
const root = document.getElementById("so");
const LINK = (() => { const s = new URLSearchParams(location.search).get("s") || ""; return /^[0-9a-f]{32}$/.test(s) ? s : ""; })();
const CAT = `marlon.shop.${LINK}.cat`;     // { ver, products } — the last product list (opens instantly next time)
const CART = `marlon.shop.${LINK}.cart`;   // the order being made: { lines: { id: qty }, delivery, note, editing }
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const STATUS = { new: "Sent", packing: "Being packed", packed: "Packed", delivered: "Delivered", cancelled: "Cancelled" };
const get = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
const put = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

let info = null;          // { company, shop, passSet }
let products = [];        // [{ id, name, size, unit }]
let cart = { lines: {}, delivery: "", note: "", editing: null };
let pass = "";            // the ordering password, in memory only (for My orders while the page is open)
let tab = "order";
let query = "";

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
const show = (...nodes) => root.replaceChildren(...nodes.filter(Boolean));
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); return iso(new Date(y, m - 1, d + n)); };
const today = () => iso(new Date());
const dayText = (s) => { if (!s) return ""; const [y, m, d] = s.split("-").map(Number); const dt = new Date(y, m - 1, d); return `${DAYS[dt.getDay()]} ${d} ${MONTHS[m - 1]}`; };
const whenText = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? "" : `${d.getDate()} ${MONTHS[d.getMonth()]}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`; };
const orderNo = (n) => `No. ${String(n || 0).padStart(4, "0")}`;
const label = (p) => (p.size ? `${p.name} ${p.size}` : p.name);
const unitText = (u) => (u === "dozen" ? "dozen" : u === "bag" ? "bags" : u === "lb" ? "lb" : "");
const qtyNum = (v) => { const n = Number(String(v).replace(",", ".")); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; };
const count = () => Object.values(cart.lines).filter((q) => q > 0).length;

async function call(path, body) {
  let res;
  try { res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ s: LINK, ...body }), cache: "no-store" }); }
  catch { return { ok: false, status: 0, data: { error: "No connection. Check your internet and try again." } }; }
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { ok: res.ok, status: res.status, data };
}

function stop(title, text) {
  show(el("section", { class: "so-card so-stop", role: "alert" }, el("h1", {}, title), el("p", {}, text),
    el("button", { type: "button", class: "btn btn-primary", onclick: () => location.reload() }, "Try again")));
}

// ── Start ────────────────────────────────────────────────────────────────

async function start() {
  if (!LINK) { stop("This link isn't complete", "Open the order link your sales rep sent you, exactly as it came."); return; }
  cart = { lines: {}, delivery: "", note: "", editing: null, ...(get(CART) || {}) };
  const cached = get(CAT);
  if (cached?.products) products = cached.products;
  const r = await call("/api/shop/info", cached?.ver ? { since: cached.ver } : {});
  if (!r.ok) {
    if (r.status === 0 && cached?.products && cached.info) { info = cached.info; main(); note("No connection: you can make your order now and send it when you're back online."); return; }
    if (r.data.state === "off") { stop("This order link is switched off", `Contact your sales rep${r.data.company ? ` at ${r.data.company}` : ""} to order.`); return; }
    if (r.data.state === "unknown") { stop("This order link doesn't work", "Ask your sales rep to send you a new order link."); return; }
    stop("Couldn't open your order page", r.data.error || "Try again in a minute.");
    return;
  }
  info = { company: r.data.company, shop: r.data.shop, passSet: r.data.passSet };
  if (!r.data.unchanged) products = r.data.products || [];
  put(CAT, { ver: r.data.ver, products, info });
  // Items that are no longer offered (or went out of stock) come off the order being made.
  const ids = new Set(products.map((p) => p.id));
  for (const id of Object.keys(cart.lines)) if (!ids.has(id)) delete cart.lines[id];
  saveCart();
  document.title = `Order · ${info.shop}`;
  if (!info.passSet) firstTime(); else main();
}

function head() {
  return el("header", { class: "so-head" },
    el("p", { class: "so-kicker" }, `Order from ${info.company}`),
    el("h1", { class: "so-shop" }, info.shop));
}

// ── First time: choose the ordering password ─────────────────────────────

function pinInput(id, labelText, autocomplete) {
  return el("label", { class: "so-pin-field" }, el("span", {}, labelText),
    el("input", { id, type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "4", autocomplete, class: "so-pin", "aria-label": labelText }));
}

function firstTime() {
  const err = el("p", { class: "so-err", role: "alert", hidden: true });
  const btn = el("button", { type: "submit", class: "btn btn-primary btn-block so-big" }, "Save password");
  const form = el("form", { class: "so-card so-first", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    const a = form.querySelector("#so-pin1").value, b = form.querySelector("#so-pin2").value;
    err.hidden = true;
    if (!/^\d{4}$/.test(a)) { err.textContent = "The password is 4 numbers."; err.hidden = false; return; }
    if (a !== b) { err.textContent = "The two passwords don't match. Type them again."; err.hidden = false; return; }
    btn.disabled = true;
    const r = await call("/api/shop/password", { pass: a });
    btn.disabled = false;
    if (r.ok || r.data.reason === "taken") { info.passSet = true; pass = r.ok ? a : ""; put(CAT, { ...(get(CAT) || {}), info }); main(); if (r.ok) note("Password saved. Keep it private: you'll type it each time you send an order."); return; }
    err.textContent = r.data.error || "That didn't work. Try again."; err.hidden = false;
  } },
  el("h2", {}, "Choose your ordering password"),
  el("p", { class: "so-lead" }, "Pick 4 numbers. You'll type them each time you send an order, so nobody else can order with this link, even if it's forwarded."),
  el("div", { class: "so-pins" }, pinInput("so-pin1", "Password", "new-password"), pinInput("so-pin2", "Type it again", "new-password")),
  err, btn);
  show(head(), form);
  form.querySelector("#so-pin1").focus();
}

// ── The order page ───────────────────────────────────────────────────────

let listEl = null, barEl = null, noteEl = null;
function note(text, bad = false) {
  if (!noteEl) return;
  noteEl.textContent = text;
  noteEl.className = `so-note${bad ? " is-bad" : ""}`;
  noteEl.hidden = !text;
}

function main() {
  noteEl = el("p", { class: "so-note", role: "status", hidden: true });
  const tabs = el("nav", { class: "so-tabs", role: "tablist" },
    el("button", { type: "button", role: "tab", class: "so-tab", id: "so-tab-order", "aria-selected": String(tab === "order"), onclick: () => { tab = "order"; main(); } }, cart.editing ? `Changing ${orderNo(cart.editing.number)}` : "New order"),
    el("button", { type: "button", role: "tab", class: "so-tab", id: "so-tab-mine", "aria-selected": String(tab === "mine"), onclick: () => { tab = "mine"; main(); } }, "My orders"));
  if (tab === "mine") { show(head(), tabs, noteEl, myOrders()); return; }
  const search = el("input", { type: "search", id: "so-search", class: "so-search", placeholder: `Search ${products.length} item${products.length === 1 ? "" : "s"}`, autocomplete: "off", enterkeyhint: "search", value: query, "aria-label": "Search items" });
  search.addEventListener("input", () => { query = search.value; fillList(); });
  listEl = el("ul", { class: "so-list", id: "so-list" });
  listEl.addEventListener("click", onListClick);
  listEl.addEventListener("change", onListChange);
  barEl = el("div", { class: "so-bar", id: "so-bar" });
  const editing = cart.editing ? el("div", { class: "so-editing" }, el("span", {}, `You're changing order ${orderNo(cart.editing.number)}.`),
    el("button", { type: "button", class: "btn btn-small btn-ghost", onclick: () => { cart = { lines: {}, delivery: "", note: "", editing: null }; saveCart(); main(); } }, "Stop changing")) : null;
  show(head(), tabs, noteEl, editing, el("div", { class: "so-searchbox" }, search), listEl, barEl);
  fillList();
  fillBar();
}

function fillList() {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const shown = words.length ? products.filter((p) => { const t = label(p).toLowerCase(); return words.every((w) => t.includes(w)); }) : products;
  if (!products.length) { listEl.replaceChildren(el("li", { class: "so-empty" }, "No items to order yet. Your sales rep's company hasn't added its products.")); return; }
  if (!shown.length) { listEl.replaceChildren(el("li", { class: "so-empty" }, `Nothing matches “${query.trim()}”.`)); return; }
  const frag = document.createDocumentFragment();
  let letter = "";
  for (const p of shown) {
    const first = (p.name[0] || "#").toUpperCase();
    if (!words.length && first !== letter) { letter = first; frag.append(el("li", { class: "so-letter", "aria-hidden": "true" }, /[A-Z]/.test(first) ? first : "#")); }
    frag.append(row(p));
  }
  listEl.replaceChildren(frag);
}

function row(p) {
  const q = cart.lines[p.id] || 0;
  const unit = unitText(p.unit);
  return el("li", { class: `so-item${q ? " is-on" : ""}`, "data-id": p.id },
    el("span", { class: "so-item-name" }, el("strong", {}, p.name), p.size ? el("span", { class: "so-size" }, p.size) : null, unit ? el("span", { class: "so-unit" }, `in ${unit}`) : null),
    q ? el("span", { class: "so-step" },
      el("button", { type: "button", class: "so-minus", "data-act": "minus", "aria-label": `One less ${label(p)}` }, "−"),
      el("input", { type: "text", inputmode: "decimal", class: "so-qty num", value: String(q), "aria-label": `How many ${label(p)}`, "data-act": "qty" }),
      el("button", { type: "button", class: "so-plus", "data-act": "plus", "aria-label": `One more ${label(p)}` }, "+"))
      : el("button", { type: "button", class: "so-add", "data-act": "plus", "aria-label": `Add ${label(p)}` }, "Add"));
}

function setQty(id, q, focus = false) {
  if (q > 0) cart.lines[id] = q; else delete cart.lines[id];
  saveCart();
  const li = listEl.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  const p = products.find((x) => x.id === id);
  // (A typed amount is saved on "change", which also fires as the row is being replaced: replace only a row still on the page.)
  if (li && p && li.isConnected) { const n = row(p); try { li.replaceWith(n); } catch { return fillBar(); } if (focus) n.querySelector(".so-qty")?.focus(); }
  fillBar();
}
function onListClick(e) {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const id = b.closest("li").dataset.id, q = cart.lines[id] || 0;
  if (b.dataset.act === "plus") setQty(id, Math.floor(q) + 1);
  if (b.dataset.act === "minus") setQty(id, q > 1 ? Math.ceil(q) - 1 : 0);
}
function onListChange(e) {
  if (e.target.dataset.act !== "qty") return;
  setQty(e.target.closest("li").dataset.id, qtyNum(e.target.value));
}

function fillBar() {
  const n = count();
  barEl.replaceChildren(n
    ? el("button", { type: "button", class: "btn btn-primary btn-block so-big so-review", id: "so-review", onclick: review }, `${n} item${n === 1 ? "" : "s"} · Review and send ›`)
    : el("p", { class: "so-hint" }, "Tap Add on the items you need."));
  barEl.classList.toggle("is-ready", Boolean(n));
}

function saveCart() { put(CART, cart); }

// ── Review and send ──────────────────────────────────────────────────────

function review() {
  const chosen = products.filter((p) => cart.lines[p.id] > 0);
  const minDay = today();
  if (!cart.delivery || cart.delivery < minDay) cart.delivery = addDays(minDay, 1);
  const date = el("input", { type: "date", id: "so-date", min: minDay, max: addDays(minDay, 90), value: cart.delivery, required: true });
  const dateText = el("span", { class: "so-date-text" }, dayText(cart.delivery));
  date.addEventListener("change", () => { cart.delivery = date.value; dateText.textContent = dayText(date.value); saveCart(); });
  const noteIn = el("textarea", { id: "so-note-in", rows: "2", maxlength: "200", placeholder: "Anything your rep should know (optional)" });
  noteIn.value = cart.note || "";
  noteIn.addEventListener("input", () => { cart.note = noteIn.value; saveCart(); });
  const pin = el("input", { id: "so-pass", type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "4", autocomplete: "current-password", class: "so-pin", "aria-label": "Ordering password" });
  if (pass) pin.value = pass;
  const err = el("p", { class: "so-err", role: "alert", hidden: true });
  const send = el("button", { type: "submit", class: "btn btn-primary btn-block so-big", id: "so-send" }, cart.editing ? "Save changes" : "Send order");
  const items = el("ul", { class: "so-rev-list" }, chosen.map((p) => el("li", {}, el("span", {}, label(p)), el("strong", { class: "num" }, `${cart.lines[p.id]}${unitText(p.unit) ? ` ${unitText(p.unit)}` : ""}`))));
  const form = el("form", { class: "so-card so-review-card", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.hidden = true;
    if (!date.value || date.value < minDay) { err.textContent = "Choose the delivery date (today or later)."; err.hidden = false; date.focus(); return; }
    if (!/^\d{4}$/.test(pin.value)) { err.textContent = "Type your 4-number ordering password."; err.hidden = false; pin.focus(); return; }
    send.disabled = true; send.textContent = "Sending…";
    const r = await call("/api/shop/order", { pass: pin.value, id: cart.editing?.id || null, delivery: date.value, note: noteIn.value,
      lines: chosen.map((p) => ({ id: p.id, qty: cart.lines[p.id] })) });
    send.disabled = false; send.textContent = cart.editing ? "Save changes" : "Send order";
    if (r.ok) {
      pass = pin.value;
      const was = cart.editing;
      cart = { lines: {}, delivery: "", note: "", editing: null };
      saveCart();
      sent(r.data.order, Boolean(was));
      return;
    }
    if (r.data.reason === "refresh") { put(CAT, null); err.textContent = r.data.error; err.hidden = false; setTimeout(() => location.reload(), 2500); return; }
    if (r.data.reason === "locked") { cart = { lines: {}, delivery: "", note: "", editing: null }; saveCart(); }
    if (r.data.reason === "wrong" || r.data.reason === "wait") pin.value = "";
    err.textContent = r.data.error || "That didn't send. Try again."; err.hidden = false;
  } },
  el("div", { class: "so-rev-head" }, el("h2", {}, cart.editing ? `Change order ${orderNo(cart.editing.number)}` : "Your order"),
    el("button", { type: "button", class: "btn btn-small btn-ghost", onclick: () => main() }, "‹ Change items")),
  items,
  el("label", { class: "so-field" }, el("span", {}, "Delivery date"), el("span", { class: "so-date-row" }, date, dateText)),
  el("label", { class: "so-field" }, el("span", {}, "Note"), noteIn),
  el("label", { class: "so-field so-pass-field" }, el("span", {}, "Ordering password"), pin),
  err, send,
  el("p", { class: "so-fine" }, "Your order goes straight to your sales rep."));
  show(head(), form);
  window.scrollTo(0, 0);
}

function sent(order, changed) {
  show(head(), el("section", { class: "so-card so-done", role: "status" },
    el("div", { class: "so-tick", "aria-hidden": "true" }, "✓"),
    el("h2", {}, changed ? `Order ${orderNo(order.number)} changed` : `Order ${orderNo(order.number)} sent`),
    el("p", { class: "so-lead" }, `Delivery ${dayText(order.delivery)}. Your sales rep has it now.`),
    el("ul", { class: "so-rev-list" }, order.lines.map((l) => el("li", {}, el("span", {}, label(l)), el("strong", { class: "num" }, `${l.qty}${unitText(l.unit) ? ` ${unitText(l.unit)}` : ""}`)))),
    el("p", { class: "so-fine" }, "You can change or cancel it in My orders until the warehouse starts packing."),
    el("div", { class: "so-done-actions" },
      el("button", { type: "button", class: "btn btn-block", onclick: () => { tab = "mine"; main(); } }, "My orders"),
      el("button", { type: "button", class: "btn btn-primary btn-block", onclick: () => { tab = "order"; query = ""; main(); } }, "New order"))));
  window.scrollTo(0, 0);
}

// ── My orders ────────────────────────────────────────────────────────────

function myOrders() {
  const box = el("section", { class: "so-mine", id: "so-mine" });
  const ask = (message = "") => {
    const pin = el("input", { id: "so-pass-mine", type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "4", autocomplete: "current-password", class: "so-pin", "aria-label": "Ordering password" });
    const err = el("p", { class: "so-err", role: "alert", hidden: !message }, message);
    const btn = el("button", { type: "submit", class: "btn btn-primary btn-block so-big" }, "Show my orders");
    box.replaceChildren(el("form", { class: "so-card", novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      if (!/^\d{4}$/.test(pin.value)) { err.textContent = "Type your 4-number ordering password."; err.hidden = false; return; }
      btn.disabled = true;
      await load(pin.value, (m) => { btn.disabled = false; err.textContent = m; err.hidden = false; });
    } }, el("h2", {}, "Your orders"), el("p", { class: "so-lead" }, "Type your ordering password to see your orders."), el("label", { class: "so-field so-pass-field" }, el("span", {}, "Ordering password"), pin), err, btn));
    pin.focus();
  };
  const load = async (p, fail) => {
    const r = await call("/api/shop/orders", { pass: p });
    if (!r.ok) { if (r.data.reason === "wrong" || r.data.reason === "wait" || r.data.reason === "pass") { pass = ""; ask(r.data.error); } else fail(r.data.error || "Couldn't load your orders."); return; }
    pass = p;
    list(r.data.orders || []);
  };
  const list = (orders) => {
    if (!orders.length) { box.replaceChildren(el("p", { class: "so-empty so-card" }, "No orders yet. Your orders show here once you send them.")); return; }
    box.replaceChildren(el("ul", { class: "so-orders" }, orders.map((o) => el("li", { class: `so-order so-st-${o.status}`, "data-id": o.id },
      el("div", { class: "so-order-head" }, el("strong", {}, orderNo(o.number)), el("span", { class: `so-chip so-chip-${o.status}` }, STATUS[o.status] || o.status)),
      el("p", { class: "so-order-meta" }, `Delivery ${dayText(o.delivery)} · sent ${whenText(o.created)} · ${o.lines.length} item${o.lines.length === 1 ? "" : "s"}`),
      el("ul", { class: "so-rev-list so-order-lines" }, o.lines.map((l) => el("li", {}, el("span", {}, label(l)), el("strong", { class: "num" }, `${l.qty}${unitText(l.unit) ? ` ${unitText(l.unit)}` : ""}`)))),
      o.note ? el("p", { class: "so-order-note" }, `Note: ${o.note}`) : null,
      !o.locked ? el("div", { class: "so-order-actions" },
        el("button", { type: "button", class: "btn so-change", onclick: () => change(o) }, "Change"),
        el("button", { type: "button", class: "btn btn-danger so-cancel", onclick: (e) => cancel(o, e.currentTarget) }, "Cancel order"))
        : o.status === "new" || o.status === "packing" || o.status === "packed" ? el("p", { class: "so-fine" }, "Being prepared now, so it can't be changed. Contact your sales rep for changes.") : null))));
  };
  const change = (o) => {
    const ids = new Set(products.map((p) => p.id));
    cart = { lines: Object.fromEntries(o.lines.filter((l) => ids.has(l.id)).map((l) => [l.id, l.qty])), delivery: o.delivery, note: o.note || "", editing: { id: o.id, number: o.number } };
    saveCart();
    tab = "order";
    main();
    if (o.lines.some((l) => !ids.has(l.id))) note("Some items on this order are out of stock now, so they were taken off.", true);
  };
  const cancel = async (o, btn) => {
    if (!confirm(`Cancel order ${orderNo(o.number)}?`)) return;
    btn.disabled = true;
    const r = await call("/api/shop/cancel", { pass, id: o.id });
    btn.disabled = false;
    if (!r.ok) { note(r.data.error || "Couldn't cancel it. Try again.", true); }
    else note(`Order ${orderNo(o.number)} cancelled.`);
    if (cart.editing?.id === o.id) { cart = { lines: {}, delivery: "", note: "", editing: null }; saveCart(); }
    await load(pass, (m) => note(m, true));
  };
  if (pass) { box.append(el("p", { class: "so-loading" }, "Loading…")); load(pass, (m) => box.replaceChildren(el("p", { class: "so-err" }, m))); }
  else ask();
  return box;
}

start();

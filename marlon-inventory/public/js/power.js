/**
 * Marlon Power Dashboard: one link for the boss of a store chain (/power?k=<power key>), made only in the Maker's Console
 * and locked to 2 phones. Stores (chain totals, a card per store, manager link on/off, open a store to do everything its
 * manager can), Low stock (every store, Order more), Activity (who did what, where, when), Reports (daily and weekly,
 * per store and the whole chain, PDF). Move stock between stores and change a price in one store or all, from Stores.
 * Live: the numbers refresh every 10 seconds while the page is on screen, so the managers' entries show up here.
 */
import { $, $$, centsInput, closeSheet, download, esc, money, qtyText, sheet, toast, toCents } from "./ui.js";
import { pagesToPdfBlob } from "./pdf.js";

const app = $("#app");
const P = { key: null, dev: null, data: null, version: "", tab: "stores", lowStore: "", act: { store: "", kind: "", rows: [], next: null, more: false, loading: false },
  rep: { mode: "day", at: new Date(), store: "", data: null }, updated: null, offline: false };

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────
const num = (n) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 3 });
const plural = (n, one, many = one + "s") => `${num(n)} ${Number(n) === 1 ? one : many}`;
const gate = (text) => { app.innerHTML = `<main class="gate"><h1>Marlon Power Dashboard</h1><p>${esc(text)}</p></main>`; };
const clock = (d) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const whenText = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} · ${clock(d)}`; };
const svg = (d, s = 24) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  stores: svg('<path d="M3 9l1.5-5h15L21 9"/><path d="M4 9v11h16V9"/><path d="M3 9h18"/><path d="M9 20v-6h6v6"/>'),
  low: svg('<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.5v.5"/>'),
  activity: svg('<path d="M3 12h4l3-8 4 16 3-8h4"/>'),
  reports: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  move: svg('<path d="M7 7h13l-3-3M17 17H4l3 3"/>', 20),
  price: svg('<path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L3 13V3h10l7.6 7.6a2 2 0 010 2.8z"/><circle cx="8" cy="8" r="1.5"/>', 20),
  pdf: svg('<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>', 20),
};
function device() {
  let d = null;
  try { d = localStorage.getItem("marlon-power-dev"); } catch { /* private mode */ }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(d || "")) { d = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""); try { localStorage.setItem("marlon-power-dev", d); } catch { /* fine */ } }
  return d;
}
/** The phone's own midnight today, Monday of this week (weeks run Monday to Sunday) and the 1st of this month. */
function periods(now = new Date()) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const week = new Date(day); week.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return { today: day.toISOString(), week: week.toISOString(), month: new Date(now.getFullYear(), now.getMonth(), 1).toISOString() };
}
async function api(action, body = {}) {
  let r;
  try { r = await fetch(`/api/power/${action}`, { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ k: P.key, dev: P.dev, label: navigator.userAgent.slice(0, 80), ...body }) }); }
  catch { throw Object.assign(new Error("No internet. Check the connection and try again."), { offline: true }); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (d.reason) { gate(d.error); throw Object.assign(new Error(d.error), { blocked: true }); }
    throw new Error(d.error || "That didn't work. Try again.");
  }
  return d;
}
const storeName = (id) => P.data?.stores.find((s) => s.id === id)?.name || "";
const storeOptions = (sel, { all = "", only = null } = {}) => (all ? `<option value="">${esc(all)}</option>` : "") +
  P.data.stores.filter((s) => (only ? only(s) : true)).map((s) => `<option value="${s.id}"${s.id === sel ? " selected" : ""}>${esc(s.name)}</option>`).join("");
const openStore = (id, order = "") => { location.href = `/?p=${P.key}&s=${id}${order ? `&order=${encodeURIComponent(order)}` : ""}`; };

// ── Start ────────────────────────────────────────────────────────────────────────────────────────────────────────
async function boot() {
  const el = document.createElement("div"); el.className = "splash"; el.innerHTML = "<span>Marlon</span>"; document.body.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 400); }, 700);
  const k = new URL(location.href).searchParams.get("k");
  if (!/^[0-9a-f]{32}$/.test(k || "")) return gate("Open the Power Dashboard link you were sent.");
  P.key = k; P.dev = device();
  $('link[rel="manifest"]')?.setAttribute("href", `/manifest.webmanifest?p=${k}`);
  try { P.tab = ["stores", "low", "activity", "reports"].includes(sessionStorage.getItem("pw-tab")) ? sessionStorage.getItem("pw-tab") : "stores"; } catch { /* fine */ }
  try { await load(); } catch (e) { if (!e.blocked) gate(e.message); return; }
  shell();
  setInterval(() => { if (document.visibilityState === "visible") load(true).catch(() => {}); }, 10000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load(true).catch(() => {}); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) load(true).catch(() => {}); }); // back from a store (iPhone keeps the page)
  window.__pwLoad = () => load(true); // (used by the tests)
}
/** Fetches the chain's numbers; redraws the open screen only when something changed (and nothing is being typed). */
async function load(background = false) {
  let d;
  try { d = await api("overview", { since: periods() }); P.offline = false; }
  catch (e) { if (e.blocked) throw e; P.offline = true; status(); if (!background || !P.data) throw e; return; }
  const changed = d.version !== P.version || JSON.stringify(d.totals) !== JSON.stringify(P.data?.totals);
  P.data = d; P.version = d.version; P.updated = new Date();
  if (!$("#pw-view")) return;
  status(); badges();
  if (!changed || !background) return;
  if ($("#sheet") && !$("#sheet").hidden) return;
  if (P.tab === "stores" || P.tab === "low") render();
  if (P.tab === "activity" && !P.act.loading && window.scrollY < 200) loadActivity(true);
}
function shell() {
  const tabs = [["stores", "Stores"], ["low", "Low stock"], ["activity", "Activity"], ["reports", "Reports"]];
  app.innerHTML = `<header class="pw-top"><div class="pw-ttl"><h1 id="pw-chain"></h1><small id="pw-st"></small></div><span class="pw-badge">Power</span></header>
    <section id="pw-view"></section>
    <nav class="pw-nav" aria-label="Power Dashboard">${tabs.map(([k, l]) => `<button type="button" data-tab="${k}" id="tab-${k}">${ICON[k]}${l}<em id="pb-${k}"></em></button>`).join("")}</nav>
    <div id="sheet" class="sheet" hidden></div>`;
  $$("[data-tab]").forEach((b) => (b.onclick = () => go(b.dataset.tab)));
  $("#pw-chain").textContent = P.data.chain.name;
  status(); badges(); go(P.tab);
}
function status() {
  const st = $("#pw-st"); if (!st) return;
  st.className = P.offline ? "off" : "";
  st.innerHTML = `Power Dashboard · ${P.offline ? "<b>Offline</b> · last numbers shown" : `<b>Live</b> · updated ${P.updated ? clock(P.updated) : ""}`}`;
}
function badges() { const b = $("#pb-low"); if (b) b.textContent = P.data.totals.low ? String(P.data.totals.low) : ""; }
function go(tab) {
  P.tab = tab; try { sessionStorage.setItem("pw-tab", tab); } catch { /* fine */ }
  $$("[data-tab]").forEach((b) => { b.classList.toggle("on", b.dataset.tab === tab); b.setAttribute("aria-current", b.dataset.tab === tab ? "page" : "false"); });
  window.scrollTo(0, 0);
  render();
  if (tab === "activity") loadActivity(true);
  if (tab === "reports") loadReport();
}
function render() {
  const v = $("#pw-view");
  if (P.tab === "stores") return storesView(v);
  if (P.tab === "low") return lowView(v);
  if (P.tab === "activity") return activityView(v);
  if (P.tab === "reports") return reportsView(v);
}

// ── Stores ───────────────────────────────────────────────────────────────────────────────────────────────────────
function storesView(v) {
  const t = P.data.totals, n = P.data.stores.length;
  const sale = (label, cents, units) => `<div><span>${label}</span><b>${money(cents)}</b><small>${plural(units, "item")} sold</small></div>`;
  v.innerHTML = `<section class="pw-hero" id="pw-totals" aria-label="All stores">
      <p class="pw-eyebrow">All ${plural(n, "store")}</p>
      <div class="pw-big"><span>Total stock</span><b id="pw-units">${num(t.units)}</b><small>units · ${plural(t.items, "product")}</small></div>
      <div class="pw-vals"><div><span>Value at cost</span><b id="pw-vcost">${money(t.valueCost)}</b></div><div><span>Value at sell price</span><b id="pw-vretail">${money(t.valueRetail)}</b></div></div>
      <div class="pw-sales" id="pw-sales">${sale("Today", t.salesToday, t.unitsToday)}${sale("This week", t.salesWeek, t.unitsWeek)}${sale("This month", t.salesMonth, t.unitsMonth)}</div>
      ${t.noCost ? `<p class="pw-note">${plural(t.noCost, "product")} in stock ${t.noCost === 1 ? "has" : "have"} no cost price yet, so the value at cost leaves ${t.noCost === 1 ? "it" : "them"} out.</p>` : ""}
    </section>
    <div class="pw-actions"><button type="button" id="pw-move">${ICON.move}Move stock</button><button type="button" id="pw-price">${ICON.price}Change a price</button></div>
    <h2 class="pw-h">Stores <small>Tap a store to open it</small></h2>
    <div class="pw-stores">${n ? P.data.stores.map(storeCard).join("") : `<div class="pw-empty"><b>No stores yet</b>Marlon attaches your stores to this dashboard. They show up here straight away.</div>`}</div>`;
  $("#pw-move").onclick = () => (n >= 2 ? moveSheet() : toast("Moving stock needs at least two stores."));
  $("#pw-price").onclick = () => (n ? priceSheet() : toast("No stores yet."));
  $$("[data-open]", v).forEach((b) => (b.onclick = () => openStore(b.dataset.open)));
  $$("[data-mgr]", v).forEach((box) => (box.onchange = () => managerSwitch(box)));
}
function storeCard(s) {
  const pill = !s.paid ? `<span class="pw-pill wait">Not active yet</span>` : s.low ? `<span class="pw-pill low">${num(s.low)} low</span>` : `<span class="pw-pill ok">Stock OK</span>`;
  const used = s.lastActive ? `last used ${whenText(s.lastActive)}` : "not used yet";
  return `<article class="pw-store" data-store="${s.id}">
    <button type="button" class="pw-store-main" data-open="${s.id}"${s.paid ? "" : " disabled"} aria-label="Open ${esc(s.name)}">
      <div class="pw-store-head"><h3>${esc(s.name)}</h3>${pill}</div>
      <div class="pw-grid">
        <div><span>Stock</span><b class="pw-s-units">${num(s.units)}</b></div><div><span>At cost</span><b>${money(s.valueCost)}</b></div><div><span>At sell price</span><b>${money(s.valueRetail)}</b></div>
        <div class="sep"></div>
        <div><span>Today</span><b class="pw-s-today">${money(s.salesToday)}</b></div><div><span>This week</span><b>${money(s.salesWeek)}</b></div><div><span>This month</span><b>${money(s.salesMonth)}</b></div>
      </div>
      <div class="pw-foot"><span>${s.marlon ? `<span class="pw-chip">Marlon invoicing</span>` : plural(s.items, "product")}</span><span class="pw-open">${s.paid ? "Open store ›" : "Payment pending"}</span></div>
    </button>
    <div class="pw-mgr"><div><b>Manager link</b><small class="${s.managerOff ? "off" : ""}">${s.managerOff ? "Off · the manager can't open the store" : `On · ${used}`}</small></div>
      <label class="sw"><input type="checkbox" data-mgr="${s.id}" ${s.managerOff ? "" : "checked"} aria-label="Manager link for ${esc(s.name)}"><span></span></label></div>
  </article>`;
}
async function managerSwitch(box) {
  const id = box.dataset.mgr, on = box.checked, name = storeName(id);
  if (!on && !confirm(`Switch off ${name}'s manager link? The manager can't open the store until you switch it back on. You can still open it here.`)) { box.checked = true; return; }
  box.disabled = true;
  try { await api("manager", { store: id, off: !on }); toast(on ? `${name}: manager link on` : `${name}: manager link off`); await load(); render(); }
  catch (e) { box.checked = !on; if (!e.blocked) toast(e.message, 3500); }
  finally { box.disabled = false; }
}

/** A searchable item list for one store (in a sheet). onPick(item). */
async function itemPicker(box, storeId, onPick, { show = (i) => `${qtyText(i.qty)} in stock` } = {}) {
  box.innerHTML = `<p class="pw-loading">Loading items…</p>`;
  let d;
  try { d = await api("items", { store: storeId }); } catch (e) { box.innerHTML = `<p class="msg">${esc(e.message)}</p>`; return; }
  box.innerHTML = `<input type="search" class="pw-q" placeholder="Search ${num(d.items.length)} items in ${esc(d.store.name)}" autocomplete="off" aria-label="Search items"><ul></ul>`;
  const list = $("ul", box), q = $("input", box);
  let picked = null;
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    const hits = (t ? d.items.filter((i) => i.name.toLowerCase().includes(t) || (i.sku || "").toLowerCase().includes(t) || (i.barcode || "") === t) : d.items).slice(0, 60);
    list.innerHTML = hits.length ? hits.map((i) => `<li><button type="button" data-it="${esc(i.id)}" class="${picked === i.id ? "on" : ""}"><span class="nm">${esc(i.name)}</span><small>${show(i)}</small></button></li>`).join("") : `<li><p class="pw-loading">No item matches.</p></li>`;
    $$("[data-it]", list).forEach((b) => (b.onclick = () => { picked = b.dataset.it; draw(); onPick(d.items.find((i) => i.id === picked), d.store); }));
  };
  q.oninput = draw; draw();
}

function moveSheet() {
  const first = P.data.stores.find((s) => s.paid) || P.data.stores[0], second = P.data.stores.find((s) => s.id !== first.id && s.paid) || P.data.stores.find((s) => s.id !== first.id);
  const card = sheet(`<h2>Move stock</h2><p class="sub">From one store to another. Both counts change at once, and the move shows in both stores' history.</p>
    <form id="mvf" class="stack">
      <label>From<select id="mv-from">${storeOptions(first.id, { only: (s) => s.paid })}</select></label>
      <div class="pw-pick" id="mv-pick"></div>
      <div id="mv-picked"></div>
      <div class="pw-arrow" aria-hidden="true">↓</div>
      <label>To<select id="mv-to">${storeOptions(second?.id, { only: (s) => s.paid })}</select></label>
      <label>How many<input id="mv-qty" type="number" inputmode="decimal" min="1" step="any" value="1"></label>
      <p class="msg" id="mv-msg"></p>
      <button class="btn primary" id="mv-go">Move</button>
    </form>`);
  let item = null;
  const pick = () => { item = null; $("#mv-picked", card).innerHTML = ""; itemPicker($("#mv-pick", card), $("#mv-from", card).value, (i) => { item = i; $("#mv-picked", card).innerHTML = `<div class="pw-picked"><b>${esc(i.name)}</b><small>${qtyText(i.qty)} at ${esc(storeName($("#mv-from", card).value))}</small></div>`; }); };
  $("#mv-from", card).onchange = pick; pick();
  $("#mvf", card).onsubmit = async (e) => {
    e.preventDefault();
    const msg = (t) => ($("#mv-msg", card).textContent = t), from = $("#mv-from", card).value, to = $("#mv-to", card).value, qty = Number($("#mv-qty", card).value);
    if (!item) return msg("Choose the item to move.");
    if (from === to) return msg("Choose two different stores.");
    if (!(qty > 0)) return msg("Type how many to move.");
    if (qty > item.qty) return msg(`${storeName(from)} has only ${qtyText(item.qty)} of ${item.name}.`);
    const btn = $("#mv-go", card); btn.disabled = true; btn.textContent = "Moving…";
    try {
      const r = await api("move", { id: `mv_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, from, to, item: item.id, qty });
      closeSheet();
      toast(`Moved ${qtyText(qty)} × ${item.name}. ${r.from.name}: ${qtyText(r.from.qty)} · ${r.to.name}: ${qtyText(r.to.qty)}${r.made ? " (new item there)" : ""}`, 4500);
      await load(); render();
    } catch (err) { if (!err.blocked) { msg(err.message); btn.disabled = false; btn.textContent = "Move"; } }
  };
}

function priceSheet() {
  const n = P.data.stores.length, first = P.data.stores.find((s) => s.paid) || P.data.stores[0];
  const card = sheet(`<h2>Change a price</h2><p class="sub">Choose the store and the item, type the new selling price, then choose this store only or all your stores.</p>
    <form id="prf" class="stack">
      <label>Store<select id="pr-store">${storeOptions(first.id, { only: (s) => s.paid })}</select></label>
      <div class="pw-pick" id="pr-pick"></div>
      <div id="pr-picked"></div>
      <label>New selling price<input id="pr-price" inputmode="decimal" placeholder="0.00" autocomplete="off"></label>
      <div class="pw-radio" role="radiogroup" aria-label="Where">
        <label><input type="radio" name="pr-all" value="one" checked><span><b id="pr-one">Only this store</b><small>The other stores keep their prices.</small></span></label>
        <label><input type="radio" name="pr-all" value="all"${n > 1 ? "" : " disabled"}><span><b>All ${plural(n, "store")}</b><small>Every store that has this item (same barcode, or same name) gets the new price.</small></span></label>
      </div>
      <p class="msg" id="pr-msg"></p>
      <button class="btn primary" id="pr-go">Save price</button>
    </form>`);
  let item = null;
  const pick = () => {
    item = null; $("#pr-picked", card).innerHTML = ""; $("#pr-one", card).textContent = `Only ${storeName($("#pr-store", card).value)}`;
    itemPicker($("#pr-pick", card), $("#pr-store", card).value, (i) => {
      item = i; $("#pr-price", card).value = centsInput(i.price);
      $("#pr-picked", card).innerHTML = `<div class="pw-picked"><b>${esc(i.name)}</b><small>now ${money(i.price)}</small></div>`;
      $("#pr-price", card).focus();
    }, { show: (i) => money(i.price) });
  };
  $("#pr-store", card).onchange = pick; pick();
  $("#prf", card).onsubmit = async (e) => {
    e.preventDefault();
    const msg = (t) => ($("#pr-msg", card).textContent = t), price = toCents($("#pr-price", card).value), all = $('input[name="pr-all"]:checked', card).value === "all";
    if (!item) return msg("Choose the item.");
    if (price === undefined) return msg("Type the price like 2500 or 2500.00.");
    const btn = $("#pr-go", card); btn.disabled = true; btn.textContent = "Saving…";
    try {
      const r = await api("price", { store: $("#pr-store", card).value, item: item.id, price, all });
      closeSheet();
      toast(`${item.name}: ${money(price)} in ${r.updated.join(", ")}${r.missing.length ? `. Not in ${r.missing.join(", ")}` : ""}`, 5000);
      await load(); render();
    } catch (err) { if (!err.blocked) { msg(err.message); btn.disabled = false; btn.textContent = "Save price"; } }
  };
}

// ── Low stock ────────────────────────────────────────────────────────────────────────────────────────────────────
function lowView(v) {
  const all = P.data.low, stores = P.data.stores;
  if (P.lowStore && !stores.some((s) => s.id === P.lowStore)) P.lowStore = "";
  const list = P.lowStore ? all.filter((r) => r.store === P.lowStore) : all;
  v.innerHTML = `<h2 class="pw-h">Low stock <small>${plural(all.length, "item")} at or below the low-stock level</small></h2>
    ${stores.length > 1 ? `<div class="pw-chips" role="tablist">${[["", "All stores", all.length], ...stores.map((s) => [s.id, s.name, s.low])].map(([id, nm, c]) => `<button type="button" data-ls="${id}" class="${P.lowStore === id ? "on" : ""}">${esc(nm)}<em>${num(c)}</em></button>`).join("")}</div>` : ""}
    ${list.length ? `<ul class="pw-list" id="pw-low">${list.map((r) => `<li class="pw-lrow" data-low="${esc(r.item)}" data-st="${r.store}">
        <div class="pw-lmain"><b>${esc(r.name)}</b><small><span class="pw-tag">${esc(r.storeName)}${r.locName ? ` · ${esc(r.locName)}` : ""}</span> low at ${qtyText(r.low)}${r.supplier ? ` · ${esc(r.supplier)}` : ""}</small></div>
        <div class="pw-lqty"><b>${qtyText(r.qty)}</b><small>left</small></div>
        <button type="button" class="btn" data-order="${esc(r.item)}" data-ost="${r.store}">Order more</button></li>`).join("")}</ul>`
      : `<div class="pw-empty"><b>Nothing is low</b>${P.lowStore ? esc(storeName(P.lowStore)) : "Every store"} is above its low-stock levels. Items show here when they reach their level.</div>`}`;
  $$("[data-ls]", v).forEach((b) => (b.onclick = () => { P.lowStore = b.dataset.ls; lowView(v); }));
  $$("[data-order]", v).forEach((b) => (b.onclick = () => openStore(b.dataset.ost, b.dataset.order)));
}

// ── Activity ─────────────────────────────────────────────────────────────────────────────────────────────────────
const KINDS = [["", "Everything"], ["in", "Stock in"], ["out", "Stock out"], ["count", "Count changes"], ["price", "Price changes"], ["sale", "Sales"]];
function activityView(v) {
  v.innerHTML = `<h2 class="pw-h">Activity <small>Newest first</small></h2>
    <div class="pw-filters"><select id="ac-store" aria-label="Store">${storeOptions(P.act.store, { all: "All stores" })}</select>
      <select id="ac-kind" aria-label="What">${KINDS.map(([k, l]) => `<option value="${k}"${k === P.act.kind ? " selected" : ""}>${l}</option>`).join("")}</select></div>
    <div id="ac-list"><p class="pw-loading">Loading…</p></div>`;
  $("#ac-store").onchange = (e) => { P.act.store = e.target.value; loadActivity(true); };
  $("#ac-kind").onchange = (e) => { P.act.kind = e.target.value; loadActivity(true); };
}
/** Loads the activity for the filters chosen now; an answer for filters changed since is dropped (the newest choice wins). */
async function loadActivity(fresh) {
  const a = P.act, ask = (a.ask = (a.ask || 0) + 1), filters = `${a.store}|${a.kind}`;
  if (!fresh && a.loading) return;
  a.loading = true;
  try {
    const d = await api("activity", { store: a.store || undefined, kind: a.kind || undefined, before: fresh ? undefined : a.next || undefined });
    if (ask !== a.ask || filters !== `${a.store}|${a.kind}`) return;
    a.rows = fresh ? d.rows : a.rows.concat(d.rows); a.next = d.next; a.more = d.more;
  } catch (e) { if (e.blocked || ask !== a.ask) return; if ($("#ac-list")) $("#ac-list").innerHTML = `<p class="msg">${esc(e.message)}</p>`; return; }
  finally { if (ask === a.ask) a.loading = false; }
  drawActivity();
}
function actAmount(r) {
  if (r.kind === "price") return `${money(r.old)}<small>→ ${money(r.new)}</small>`;
  const q = `${r.qty > 0 ? "+" : "−"}${qtyText(Math.abs(r.qty))}`;
  return r.kind === "sale" && r.money != null ? `${q}<small>${money(Math.abs(r.money))}</small>` : q;
}
function drawActivity() {
  const box = $("#ac-list"); if (!box || P.tab !== "activity") return;
  const rows = P.act.rows;
  box.innerHTML = rows.length ? `<ul class="pw-list" id="pw-acts">${rows.map((r) => `<li class="pw-act k-${r.kind}" data-kind="${r.kind}">
      <div class="pw-amt">${actAmount(r)}</div>
      <div class="pw-lmain"><b>${esc(r.name)}</b><small><span class="pw-tag">${esc(r.storeName)}</span> ${esc(r.label)}${r.ref && !["Stock in", "Stock out"].includes(r.ref) && r.kind !== "count" ? ` · ${esc(r.ref)}` : ""}</small>
        <small>${whenText(r.at)} · <span class="pw-who">${esc(r.who)}</span></small></div></li>`).join("")}</ul>
      ${P.act.more ? `<button type="button" class="btn pw-more" id="ac-more">Show older</button>` : ""}`
    : `<div class="pw-empty"><b>Nothing yet</b>Stock in, stock out, counts, price changes and sales show here as they happen.</div>`;
  if ($("#ac-more")) $("#ac-more").onclick = (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = "Loading…"; loadActivity(false); };
}

// ── Reports ──────────────────────────────────────────────────────────────────────────────────────────────────────
function range() {
  const a = P.rep.at, start = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  if (P.rep.mode === "week") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const end = new Date(start); end.setDate(start.getDate() + (P.rep.mode === "week" ? 7 : 1));
  const fmt = (d, o) => d.toLocaleDateString("en-GB", o);
  const last = new Date(end); last.setDate(end.getDate() - 1);
  const label = P.rep.mode === "week" ? `${fmt(start, { day: "numeric", month: "short" })} – ${fmt(last, { day: "numeric", month: "short", year: "numeric" })}` : fmt(start, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return { from: start, to: end, label, isNow: end > new Date() };
}
function reportsView(v) {
  const r = range();
  v.innerHTML = `<div class="seg" role="tablist"><button type="button" data-mode="day" class="${P.rep.mode === "day" ? "on" : ""}">Daily</button><button type="button" data-mode="week" class="${P.rep.mode === "week" ? "on" : ""}">Weekly</button></div>
    <div class="pw-dnav"><button type="button" id="rp-prev" aria-label="Earlier">‹</button><b id="rp-when">${esc(r.label)}</b><button type="button" id="rp-next" aria-label="Later"${r.isNow ? " disabled" : ""}>›</button></div>
    <div class="pw-filters"><select id="rp-store" aria-label="Store">${storeOptions(P.rep.store, { all: "Whole chain" })}</select><button type="button" class="btn primary pw-pdf" id="rp-pdf" disabled>${ICON.pdf}PDF</button></div>
    <div id="rp-body"><p class="pw-loading">Loading…</p></div>`;
  $$("[data-mode]", v).forEach((b) => (b.onclick = () => { P.rep.mode = b.dataset.mode; reportsView(v); loadReport(); }));
  const step = (n) => { const d = new Date(P.rep.at); d.setDate(d.getDate() + n * (P.rep.mode === "week" ? 7 : 1)); P.rep.at = d; reportsView(v); loadReport(); };
  $("#rp-prev").onclick = () => step(-1); $("#rp-next").onclick = () => step(1);
  $("#rp-store").onchange = (e) => { P.rep.store = e.target.value; loadReport(); };
  $("#rp-pdf").onclick = () => reportPdf().catch((e) => toast(e.message, 3500));
}
async function loadReport() {
  const r = range(), ask = `${r.from.toISOString()}|${P.rep.store}`;
  P.rep.asked = ask;
  let d;
  try { d = await api("report", { from: r.from.toISOString(), to: r.to.toISOString(), store: P.rep.store || undefined }); }
  catch (e) { if (!e.blocked && $("#rp-body")) $("#rp-body").innerHTML = `<p class="msg">${esc(e.message)}</p>`; return; }
  if (P.rep.asked !== ask || P.tab !== "reports") return;
  P.rep.data = { ...d, label: r.label, mode: P.rep.mode, storeName: P.rep.store ? storeName(P.rep.store) : "" };
  drawReport();
}
function drawReport() {
  const d = P.rep.data, t = d.totals, box = $("#rp-body"), one = d.stores.length === 1 && P.rep.store;
  $("#rp-pdf").disabled = false;
  const by = (o) => Object.entries(o).filter(([, n]) => n).map(([k, n]) => `<div class="pw-kv"><span>${esc(k)}</span><b>${qtyText(n)}</b></div>`).join("") || `<p class="sub">None.</p>`;
  const merge = (k) => d.stores.reduce((acc, s) => { for (const [a, n] of Object.entries(s[k])) acc[a] = (acc[a] || 0) + n; return acc; }, {});
  const items = new Map();
  for (const s of d.stores) for (const i of s.items) { const x = items.get(i.name.toLowerCase()) || { name: i.name, sold: 0, revenue: 0, inQ: 0, outQ: 0 }; x.sold += i.sold; x.revenue += i.revenue; x.inQ += i.inQ; x.outQ += i.outQ; items.set(i.name.toLowerCase(), x); }
  const list = [...items.values()].sort((a, b) => b.sold - a.sold || b.revenue - a.revenue || a.name.localeCompare(b.name));
  box.innerHTML = `<div class="pw-tiles" id="rp-tiles">
      <div class="main"><span>Sales</span><b id="rp-sales">${money(t.revenue)}</b><small>${plural(t.soldUnits, "item")} sold · profit ${money(t.profit)}</small></div>
      <div><span>Sold</span><b id="rp-sold">${qtyText(t.soldUnits)}</b><small>units</small></div>
      <div><span>Profit</span><b>${money(t.profit)}</b><small>sales less cost</small></div>
      <div><span>Came in</span><b id="rp-in">${qtyText(t.inUnits)}</b><small>${money(t.inCost)} at cost</small></div>
      <div><span>Went out</span><b id="rp-out">${qtyText(t.outUnits)}</b><small>not sales · ${money(t.outCost)} at cost</small></div>
    </div>
    ${!one && d.stores.length > 1 ? `<section class="pw-card"><h3>By store</h3><table class="pw-tbl" id="rp-stores"><thead><tr><th>Store</th><th>Sales</th><th>Sold</th><th>In</th><th>Out</th></tr></thead>
      <tbody>${d.stores.map((s) => `<tr><td>${esc(s.name)}</td><td>${money(s.revenue)}</td><td>${qtyText(s.soldUnits)}</td><td>${qtyText(s.inUnits)}</td><td>${qtyText(s.outUnits)}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td>All stores</td><td>${money(t.revenue)}</td><td>${qtyText(t.soldUnits)}</td><td>${qtyText(t.inUnits)}</td><td>${qtyText(t.outUnits)}</td></tr></tfoot></table></section>` : ""}
    <section class="pw-card"><h3>What came in</h3>${by(merge("inBy"))}</section>
    <section class="pw-card"><h3>What went out (not sales)</h3>${by(merge("outBy"))}</section>
    <section class="pw-card"><h3>Items <small class="sub">${plural(list.length, "item")} moved</small></h3>
      ${list.length ? `<table class="pw-tbl" id="rp-items"><thead><tr><th>Item</th><th>Sold</th><th>Sales</th><th>In</th><th>Out</th></tr></thead><tbody>${list.slice(0, 80).map((i) => `<tr><td>${esc(i.name)}</td><td>${qtyText(i.sold)}</td><td>${money(i.revenue)}</td><td>${qtyText(i.inQ)}</td><td>${qtyText(i.outQ)}</td></tr>`).join("")}</tbody></table>${list.length > 80 ? `<p class="sub">The PDF lists all ${num(list.length)}.</p>` : ""}` : `<p class="sub">Nothing moved ${d.mode === "week" ? "this week" : "on this day"}.</p>`}
    </section>
    ${t.prices ? `<p class="sub">${plural(t.prices, "price change")} — see Activity.</p>` : ""}`;
  P.rep.list = list;
}
/** The report as a PDF (US Letter pages drawn on the phone, no server). */
async function reportPdf() {
  const d = P.rep.data; if (!d) return;
  const W = 1224, H = 1584, M = 72, pages = [], t = d.totals;
  let ctx, y;
  const page = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); pages.push(c); y = M; };
  const text = (s, x, size = 22, bold = false, align = "left", color = "#14201a") => { ctx.font = `${bold ? "700 " : ""}${size}px Helvetica, Arial, sans-serif`; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(String(s), x, y); };
  const fit = (s, w) => { s = String(s); ctx.font = "20px Helvetica, Arial, sans-serif"; if (ctx.measureText(s).width <= w) return s; while (s.length > 1 && ctx.measureText(s + "…").width > w) s = s.slice(0, -1); return s + "…"; };
  const need = (h) => { if (y + h > H - M) page(); };
  const table = (heads, rows, widths, foot = null) => {
    const xs = widths.reduce((a, w) => (a.push(a.at(-1) + w), a), [M]);
    const hdr = () => { need(44); heads.forEach((h, i) => text(h, i ? xs[i + 1] - 6 : xs[0], 18, true, i ? "right" : "left", "#5f6b64")); y += 10; ctx.fillStyle = "#e3ded2"; ctx.fillRect(M, y, W - 2 * M, 2); y += 28; };
    hdr();
    for (const row of rows) { if (y + 30 > H - M) { page(); hdr(); } row.forEach((c, i) => text(i ? c : fit(c, widths[0] - 10), i ? xs[i + 1] - 6 : xs[0], 20, false, i ? "right" : "left")); y += 30; }
    if (foot) { ctx.fillStyle = "#14201a"; ctx.fillRect(M, y - 22, W - 2 * M, 2); y += 6; foot.forEach((c, i) => text(c, i ? xs[i + 1] - 6 : xs[0], 20, true, i ? "right" : "left")); y += 34; }
    y += 18;
  };
  const scope = d.storeName || `${d.chain} — all stores`;
  page();
  text("Marlon Power Dashboard", M, 20, true, "left", "#17633f"); y += 42;
  text(`${d.mode === "week" ? "Weekly" : "Daily"} report · ${scope}`, M, 34, true); y += 36;
  text(`${d.label} · made ${new Date().toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })}`, M, 18, false, "left", "#5f6b64"); y += 52;
  const tiles = [["Sales", money(t.revenue)], ["Profit", money(t.profit)], ["Units sold", qtyText(t.soldUnits)], ["Came in", `${qtyText(t.inUnits)} · ${money(t.inCost)}`], ["Went out (not sales)", `${qtyText(t.outUnits)} · ${money(t.outCost)}`], ["Price changes", String(t.prices)]];
  tiles.forEach(([l, val], i) => { const x = M + (i % 3) * 360, yy = y + Math.floor(i / 3) * 110; ctx.strokeStyle = "#e3ded2"; ctx.lineWidth = 2; ctx.strokeRect(x, yy - 30, 340, 96); const sy = y; y = yy; text(l, x + 16, 18, false, "left", "#5f6b64"); y = yy + 42; text(fit(val, 310), x + 16, 30, true); y = sy; });
  y += 240;
  if (!d.storeName && d.stores.length > 1) {
    text("By store", M, 26, true); y += 36;
    table(["Store", "Sales", "Profit", "Sold", "Came in", "Went out"], d.stores.map((s) => [s.name, money(s.revenue), money(s.profit), qtyText(s.soldUnits), qtyText(s.inUnits), qtyText(s.outUnits)]), [380, 150, 150, 120, 140, 140],
      ["All stores", money(t.revenue), money(t.profit), qtyText(t.soldUnits), qtyText(t.inUnits), qtyText(t.outUnits)]);
  }
  const merge = (k) => d.stores.reduce((acc, s) => { for (const [a, n] of Object.entries(s[k])) acc[a] = (acc[a] || 0) + n; return acc; }, {});
  need(90); text("What came in", M, 26, true); y += 36;
  table(["Type", "Units"], Object.entries(merge("inBy")).map(([k, n]) => [k, qtyText(n)]), [900, 180]);
  need(90); text("What went out (not sales)", M, 26, true); y += 36;
  table(["Type", "Units"], Object.entries(merge("outBy")).map(([k, n]) => [k, qtyText(n)]), [900, 180]);
  for (const s of d.stores) {
    need(120); text(d.stores.length > 1 ? `${s.name}: items` : "Items", M, 26, true); y += 36;
    table(["Item", "Sold", "Sales", "Came in", "Went out"], s.items.map((i) => [i.name, qtyText(i.sold), money(i.revenue), qtyText(i.inQ), qtyText(i.outQ)]), [560, 120, 160, 120, 120],
      ["Total", qtyText(s.soldUnits), money(s.revenue), qtyText(s.inUnits), qtyText(s.outUnits)]);
  }
  const blob = await pagesToPdfBlob(pages, { title: `${d.mode === "week" ? "Weekly" : "Daily"} report ${scope}` });
  download(blob, `Marlon ${d.mode === "week" ? "weekly" : "daily"} report ${(d.storeName || d.chain).replace(/[^\w -]+/g, "")} ${new Date(range().from).toISOString().slice(0, 10)}.pdf`);
  toast("PDF saved");
}

boot().catch((e) => gate(e.message || "Something went wrong. Close and open the link again."));

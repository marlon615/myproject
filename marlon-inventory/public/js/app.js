/**
 * Marlon Inventory, the owner's app (boss only). Splash "Marlon", then: Items (A to Z, search, letter bar, per location
 * or all locations), Scan, Orders (purchase orders, suppliers, transfers), Reports, More (low stock, stock count,
 * history, checkout connection, unmatched sales, locations). Works offline; syncs when there's signal.
 */
import { keepData, meta, newId, queue, snapshot, useDb } from "./db.js";
import { api, onSync, setAuthExtra, startSync, syncNow } from "./sync.js";
import { startScanner } from "./scan.js";
import { $, $$, centsInput, closeSheet, esc, money, pickItem, qtyText, sheet, toast, toCents, vlist } from "./ui.js";
import * as screens from "./screens.js";

export const S = { snap: null, loc: "", tab: "items", q: "", stopScan: null, view: null, boss: null };
const app = $("#app");

// ── Stock helpers ────────────────────────────────────────────────────────────────────────────────────────────────
export const qtyAt = (id, loc = S.loc) => { const m = S.snap.qty.get(id) || {}; return loc ? m[loc] || 0 : S.snap.locations.reduce((t, l) => t + (m[l.id] || 0), 0); };
export const isLow = (it, loc = S.loc) => it.low !== null && it.low !== undefined && (loc ? qtyAt(it.id, loc) <= it.low : S.snap.locations.some((l) => qtyAt(it.id, l.id) <= it.low));
export const locName = (id) => S.snap.allLocations.find((l) => l.id === id)?.name || "?";
export const supName = (id) => S.snap.suppliers.find((s) => s.id === id)?.name || "";
export const itemOf = (id) => S.snap.items.find((i) => i.id === id);
/** The location a change applies to: the one picked at the top, else ask (several) or the only one. */
export function locSelect(id = "lsel", value = S.loc || S.snap.settings.salesLoc || S.snap.locations[0]?.id) {
  return S.snap.locations.length > 1 ? `<label>Location<select id="${id}">${S.snap.locations.map((l) => `<option value="${l.id}"${l.id === value ? " selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>`
    : `<input type="hidden" id="${id}" value="${S.snap.locations[0]?.id || ""}">`;
}
export async function change(type, data, opts) { await queue(type, data, opts); await refresh(); syncNow(); }

// ── Start ────────────────────────────────────────────────────────────────────────────────────────────────────────
function splash() {
  const el = document.createElement("div"); el.className = "splash"; el.innerHTML = "<span>Marlon</span>";
  document.body.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 400); }, 900);
}
const gate = (text) => { app.innerHTML = `<main class="gate"><h1>Marlon Inventory</h1><p>${esc(text)}</p></main>`; };

/** This phone's id for the Power Dashboard (the same on the dashboard and in each store it opens). */
export function powerDevice() {
  let d = null;
  try { d = localStorage.getItem("marlon-power-dev"); } catch { /* private mode */ }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(d || "")) { d = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""); try { localStorage.setItem("marlon-power-dev", d); } catch { /* fine */ } }
  return d;
}
async function boot() {
  splash();
  const u = new URL(location.href), hex = (v) => (/^[0-9a-f]{32}$/.test(v || "") ? v : null);
  // The chain boss opening one store from the Power Dashboard: /?p=<power key>&s=<store id> (everything the manager can do).
  const pk = hex(u.searchParams.get("p")), sid = hex(u.searchParams.get("s"));
  if (pk && sid) S.boss = { key: pk, store: sid, order: /^[A-Za-z0-9_-]{4,64}$/.test(u.searchParams.get("order") || "") ? u.searchParams.get("order") : null };
  const key = S.boss ? pk : hex(u.searchParams.get("k"));
  if (!key) return gate("Open the link you were sent for your store.");
  $('link[rel="manifest"]')?.setAttribute("href", S.boss ? `/manifest.webmanifest?p=${pk}` : `/manifest.webmanifest?k=${key}`);
  if (S.boss) { setAuthExtra({ store: sid, dev: powerDevice(), label: navigator.userAgent.slice(0, 80) }); document.documentElement.classList.add("is-boss"); }
  useDb(S.boss ? `b${sid}` : key);
  await meta.set("key", key);
  try { const d = await api("/api/open"); await meta.set("storeName", d.store.name); await meta.set("opened", true); }
  catch (e) { if (e.reason) return gate(e.message); if (!(await meta.get("opened"))) return gate("No internet. Open this link once with internet to set it up; after that it works offline."); }
  keepData();
  if ("serviceWorker" in navigator) keepUpdated();
  document.addEventListener("inv:changed", () => refresh());
  document.addEventListener("inv:blocked", (e) => { if (["off", "unknown", "unpaid", "full", "moved", "device", "notinchain"].includes(e.detail.reason)) gate(e.detail.message); });
  document.addEventListener("inv:failed", (e) => toast(`Not saved: ${e.detail[0].error}`, 4000));
  onSync(() => status());
  window.addEventListener("online", status); window.addEventListener("offline", status);
  S.loc = await meta.get("loc", "");
  await shell();
  startSync();
  if (S.boss?.order) { // "Order more" from the Power Dashboard's low-stock list: a draft order for that item, ready to send
    await syncNow(); await refresh(false);
    const it = itemOf(S.boss.order);
    history.replaceState(null, "", `/?p=${S.boss.key}&s=${S.boss.store}`);
    if (it) screens.draftOrder([it]); else toast("That item isn't in this store any more.");
  }
}

const svg = (d) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  items: svg('<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>'),
  scan: svg('<path d="M3 7V4h3M21 7V4h-3M3 17v3h3M21 17v3h-3"/><path d="M7 8v8M10 8v8M13 8v8M17 8v8"/>'),
  orders: svg('<path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/>'),
  reports: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  more: svg('<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>'),
};
async function shell() {
  app.innerHTML = `<header class="top">${S.boss ? `<a class="pback" id="pback" href="/power?k=${S.boss.key}" aria-label="Back to all stores">‹ Stores</a>` : ""}<div class="ttl"><b id="sname"></b><small id="st"></small></div><select id="locpick" aria-label="Location"></select></header>
    <section id="view"></section>
    <nav class="bnav">${[["items", "Items", ICONS.items], ["scan", "Scan", ICONS.scan], ["orders", "Orders", ICONS.orders], ["reports", "Reports", ICONS.reports], ["more", "More", ICONS.more]].map(([k, l, i]) => `<button data-tab="${k}">${i}${l}<em id="b-${k}"></em></button>`).join("")}</nav>
    <div id="sheet" class="sheet" hidden></div>`;
  $$("[data-tab]").forEach((b) => (b.onclick = () => go(b.dataset.tab)));
  $("#locpick").onchange = async (e) => { S.loc = e.target.value; await meta.set("loc", S.loc); render(); };
  await refresh(false);
  go(S.tab);
}
export async function status() {
  const st = $("#st"); if (!st) return;
  const n = S.snap?.ops.length || 0;
  st.textContent = (S.boss ? "Boss · " : "") + (navigator.onLine === false ? (n ? `Offline · ${n} to send` : "Offline · saved on this phone") : n ? `Sending ${n}…` : "All saved");
  st.className = navigator.onLine === false ? "off" : n ? "wait" : "ok";
}
export async function refresh(draw = true) {
  S.snap = await snapshot();
  $("#sname").textContent = (await meta.get("storeName", "")) || "Marlon Inventory";
  const lp = $("#locpick");
  if (S.loc && !S.snap.locations.some((l) => l.id === S.loc)) S.loc = "";
  lp.innerHTML = (S.snap.locations.length > 1 ? `<option value="">All locations</option>` : "") + S.snap.locations.map((l) => `<option value="${l.id}"${l.id === S.loc ? " selected" : ""}>${esc(l.name)}</option>`).join("");
  if (S.snap.locations.length === 1) S.loc = S.snap.locations[0].id;
  lp.hidden = !S.snap.locations.length;
  const low = S.snap.items.filter((i) => isLow(i)).length, um = new Set(S.snap.unmatched.map((u) => u.akey)).size;
  $("#b-more").textContent = low + um ? String(low + um) : "";
  status();
  if (draw) render(true);
}
/** Phones (above all iPhone home-screen apps, which resume instead of reloading) check for a new version whenever the app
 *  comes back on screen, and switch to it at once when nothing is open, else at the next tab change. Saved work is kept
 *  on the phone, so a reload never loses it. */
let updateReady = false;
function keepUpdated() {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("/sw.js").then((reg) => {
    const check = () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); };
    document.addEventListener("visibilitychange", check); setInterval(check, 30 * 60 * 1000);
  }).catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!had) return; // first install: this page is already the newest
    updateReady = true; reloadIfIdle();
  });
}
function reloadIfIdle() {
  if (!updateReady) return;
  const sheetOpen = [...document.querySelectorAll(".sheet")].some((el) => !el.hidden);
  if (!sheetOpen && $("#view")?.dataset.busy !== "1" && !S.stopScan && !S.view) location.reload();
}
export function go(tab) {
  if (S.stopScan) { S.stopScan(); S.stopScan = null; }
  if (updateReady) { location.reload(); return; }
  S.tab = tab; S.view = null; S.q = ""; $("#view").dataset.busy = "";
  $$("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  render();
}
/** Draws the current screen. Background refreshes leave a screen that's being typed in alone. */
export function render(background = false) {
  const v = $("#view");
  if (background && (S.tab === "scan" || v.dataset.busy === "1")) return;
  if (S.view) return S.view(v, background);
  if (S.tab === "items") return itemsView(v, background);
  if (S.tab === "scan") return scanView(v);
  if (S.tab === "orders") return screens.ordersView(v);
  if (S.tab === "reports") return screens.reportsView(v, background);
  if (S.tab === "more") return moreView(v);
}
export function openView(fn) { if (S.stopScan) { S.stopScan(); S.stopScan = null; } S.view = fn; $("#view").dataset.busy = ""; render(); window.scrollTo(0, 0); }

// ── Items ────────────────────────────────────────────────────────────────────────────────────────────────────────
function itemsView(v, background) {
  const keep = background && document.activeElement?.id === "q";
  const low = S.snap.items.filter((i) => isLow(i)).length, um = new Set(S.snap.unmatched.map((u) => u.akey)).size;
  v.innerHTML = `${low ? `<button class="alert" id="lowbar">⚠ ${low} item${low > 1 ? "s" : ""} low on stock · order now</button>` : ""}
    ${um ? `<button class="alert warn" id="umbar">${um} sale line${um > 1 ? "s" : ""} from your checkout didn't match an item · link them</button>` : ""}
    <div class="bar"><input type="search" id="q" placeholder="Search ${S.snap.items.length.toLocaleString()} items" value="${esc(S.q)}" autocomplete="off"><button class="btn primary" id="add">+ Item</button></div>
    <div class="cols"><span>Item</span><span>${S.loc ? esc(locName(S.loc)) : "All locations"}</span></div><div id="il"></div>`;
  if ($("#lowbar")) $("#lowbar").onclick = () => openView(screens.lowView);
  if ($("#umbar")) $("#umbar").onclick = () => openView(screens.unmatchedView);
  $("#add").onclick = () => editItem(null);
  const draw = () => {
    const q = S.q.trim().toLowerCase();
    const list = q ? S.snap.items.filter((i) => i.name.toLowerCase().includes(q) || (i.sku || "").toLowerCase().includes(q) || (i.barcode || "") === q) : S.snap.items;
    vlist($("#il"), list, { letters: !q, onPick: (i) => itemSheet(i.id), empty: S.snap.items.length ? "No item matches." : "No items yet. Tap + Item, scan a barcode, or ask us to import your list.",
      rowHtml: (i) => `<span class="nm">${esc(i.name)}${i.sku ? ` <small class="sk">${esc(i.sku)}</small>` : ""}</span>${i.price != null ? `<span class="pr">${money(i.price)}</span>` : ""}<span class="ct${isLow(i) ? " low" : ""}">${qtyText(qtyAt(i.id))}</span>` });
  };
  draw();
  $("#q").oninput = (e) => { S.q = e.target.value; draw(); };
  if (keep) { const q = $("#q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}

export function itemSheet(id) {
  const it = itemOf(id); if (!it) return closeSheet();
  const m = S.snap.qty.get(id) || {}, total = qtyAt(id, "");
  const card = sheet(`<h2>${esc(it.name)}</h2>
    <div class="big${isLow(it) ? " low" : ""}"><b>${qtyText(S.loc ? qtyAt(id) : total)}</b><span>${S.loc ? "at " + esc(locName(S.loc)) : "in all locations"}${isLow(it) ? " · LOW" : ""}</span></div>
    ${S.snap.locations.length > 1 ? `<table class="mini">${S.snap.locations.map((l) => `<tr><td>${esc(l.name)}</td><td class="r${it.low != null && (m[l.id] || 0) <= it.low ? " low" : ""}">${qtyText(m[l.id] || 0)}</td></tr>`).join("")}<tr class="tot"><td>All locations</td><td class="r">${qtyText(total)}</td></tr></table>` : ""}
    <dl><dt>Cost price</dt><dd>${money(it.cost)}</dd><dt>Selling price</dt><dd>${money(it.price)}</dd><dt>Profit each</dt><dd>${it.cost != null && it.price != null ? money(it.price - it.cost) : "—"}</dd>
      <dt>SKU</dt><dd>${esc(it.sku) || "—"}</dd><dt>Barcode</dt><dd>${esc(it.barcode) || "—"}</dd><dt>Low-stock level</dt><dd>${it.low ?? "not set"}</dd><dt>Supplier</dt><dd>${esc(supName(it.supplier)) || "—"}</dd></dl>
    ${locSelect("mloc")}
    <div class="qty"><button class="btn" id="minus">−</button><input id="n" type="number" inputmode="decimal" min="1" value="1"><button class="btn" id="plus">+</button></div>
    <div class="two"><button class="btn out" id="out">Stock out</button><button class="btn in" id="in">Stock in</button></div><p class="msg" id="msg"></p>
    <div class="two"><button class="btn ghost" id="edit">Edit item</button><button class="btn ghost" id="hist">History</button></div>
    <div class="two"><button class="btn ghost" id="order">Order more</button><button class="btn ghost" id="cnt">Count this item</button></div>`);
  const n = () => Number($("#n", card).value);
  $("#minus", card).onclick = () => { $("#n", card).value = Math.max(1, n() - 1); };
  $("#plus", card).onclick = () => { $("#n", card).value = n() + 1; };
  const move = async (dir) => {
    const q = n(), loc = $("#mloc", card).value;
    if (!(q > 0)) return ($("#msg", card).textContent = "Type how many.");
    if (dir < 0 && q > qtyAt(id, loc)) return ($("#msg", card).textContent = `Only ${qtyText(qtyAt(id, loc))} at ${locName(loc)}.`);
    await change("stock.adjust", { item: id, loc, delta: dir * q, reason: dir > 0 ? "Stock in" : "Stock out" }, { fx: [{ item: id, loc, delta: dir * q }] });
    navigator.vibrate?.(30); itemSheet(id); toast(`${dir > 0 ? "Stock in" : "Stock out"}: ${qtyText(q)} × ${it.name}`);
  };
  $("#in", card).onclick = () => move(1);
  $("#out", card).onclick = () => move(-1);
  $("#edit", card).onclick = () => editItem(id);
  $("#hist", card).onclick = () => { closeSheet(); screens.historyView.item = id; S.tab = "more"; $$("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === "more")); openView(screens.historyView); };
  $("#order", card).onclick = () => { closeSheet(); screens.draftOrder([it], $("#mloc", card).value); };
  $("#cnt", card).onclick = () => { closeSheet(); screens.countView.only = id; S.tab = "more"; openView(screens.countView); };
}

export function editItem(id, preset = {}) {
  const it = id ? itemOf(id) : { name: "", sku: "", barcode: "", cost: null, price: null, low: null, supplier: "", ...preset };
  const card = sheet(`<h2>${id ? "Edit item" : "New item"}</h2><form id="ef" class="stack">
    <label>Name<input id="f-name" maxlength="120" required value="${esc(it.name)}"></label>
    <div class="two"><label>SKU / code<input id="f-sku" maxlength="64" value="${esc(it.sku)}"></label><label>Barcode<span class="withbtn"><input id="f-bc" maxlength="64" value="${esc(it.barcode)}" inputmode="numeric"><button type="button" class="btn small" id="scanbc">Scan</button></span></label></div>
    <div class="two"><label>Cost price<input id="f-cost" inputmode="decimal" placeholder="0.00" value="${centsInput(it.cost)}"></label><label>Selling price<input id="f-price" inputmode="decimal" placeholder="0.00" value="${centsInput(it.price)}"></label></div>
    <div class="two"><label>Low-stock level<input id="f-low" type="number" inputmode="numeric" min="0" value="${it.low ?? ""}" placeholder="warn at or below"></label>
      <label>Supplier<select id="f-sup"><option value="">—</option>${S.snap.suppliers.map((s) => `<option value="${s.id}"${s.id === it.supplier ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label></div>
    ${id ? "" : `<div class="two"><label>Count now<input id="f-qty" type="number" inputmode="decimal" min="0" value="0"></label>${locSelect("f-loc")}</div>`}
    <p class="msg" id="msg"></p><button class="btn primary">Save</button>${id ? '<button type="button" class="btn ghost danger" id="rm">Remove item</button>' : ""}</form>
    <div id="bccam" class="scanbox small" hidden><video playsinline muted></video><div class="aim"></div></div>`);
  let stop = null;
  $("#scanbc", card).onclick = async () => {
    $("#bccam", card).hidden = false;
    try { stop = await startScanner($("#bccam video", card), (code) => { $("#f-bc", card).value = code; $("#bccam", card).hidden = true; stop = null; }); }
    catch (e) { $("#msg", card).textContent = e.message; $("#bccam", card).hidden = true; }
  };
  $("#ef", card).onsubmit = async (e) => {
    e.preventDefault(); stop?.();
    const name = $("#f-name", card).value.trim(), cost = toCents($("#f-cost", card).value), price = toCents($("#f-price", card).value), low = $("#f-low", card).value.trim();
    const msg = (t) => ($("#msg", card).textContent = t);
    if (!name) return msg("Type the item's name.");
    if (cost === undefined || price === undefined) return msg("Type prices like 2500 or 2500.00.");
    if (low && !(Number(low) >= 0)) return msg("The low-stock level is a number.");
    if (S.snap.items.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) return msg("There's already an item with that name.");
    const bc = $("#f-bc", card).value.trim(), other = bc && S.snap.items.find((x) => x.id !== id && x.barcode === bc);
    if (other && !confirm(`Barcode ${bc} belongs to ${other.name}. Move it to this item?`)) return;
    const data = { id: id || newId("p"), name, sku: $("#f-sku", card).value.trim(), barcode: bc, cost, price, low: low === "" ? null : Number(low), supplier: $("#f-sup", card).value };
    let fx = [];
    if (!id) { const q = Number($("#f-qty", card).value) || 0, loc = $("#f-loc", card).value; if (q > 0) { data.qty = q; data.loc = loc; fx = [{ item: data.id, loc, delta: q }]; } }
    const local = { items: [{ ...(id ? itemOf(id) : {}), ...data, archived: false }] };
    if (other) local.items.push({ ...other, barcode: "" });
    await change("item.save", data, { fx, local });
    itemSheet(data.id); toast("Saved");
  };
  if ($("#rm", card)) $("#rm", card).onclick = async () => { if (!confirm(`Remove ${it.name}? Its history stays.`)) return; await change("item.save", { id, archived: true }, { local: { items: [{ ...it, archived: true }] } }); closeSheet(); toast("Removed"); };
}

// ── Scan ─────────────────────────────────────────────────────────────────────────────────────────────────────────
function scanView(v) {
  v.innerHTML = `<div class="scanbox"><video id="vid" playsinline muted></video><div class="aim"></div></div><p class="sub center" id="smsg">Hold the barcode inside the box, about 20 cm (8 in) away. Or tap Take a photo.</p>
    <form id="tf" class="bar"><input id="typed" inputmode="numeric" placeholder="Or type the barcode" autocomplete="off"><button class="btn">Find</button></form>
    <button class="btn ghost wide" id="again" hidden>Scan again</button>`;
  $("#tf").onsubmit = (e) => { e.preventDefault(); const c = $("#typed").value.trim(); if (c) gotCode(c); };
  $("#again").onclick = () => cam();
  const cam = async () => {
    $("#again").hidden = true; $("#smsg").textContent = "Hold the barcode inside the box, about 20 cm (8 in) away. Or tap Take a photo.";
    try { S.stopScan = await startScanner($("#vid"), (code) => { S.stopScan = null; $("#again").hidden = false; gotCode(code); }); }
    catch (e) { $("#smsg").textContent = e?.name === "NotAllowedError" ? "The camera isn't allowed. Allow it in the browser settings, or type the barcode." : e.message || "The camera couldn't start. Type the barcode."; $("#again").hidden = false; }
  };
  cam();
}
export async function gotCode(code) {
  const it = S.snap.items.find((x) => x.barcode === code);
  if (it) return itemSheet(it.id);
  const r = await pickItem(S.snap.items, { title: "Which item is this?", sub: `Barcode <b>${esc(code)}</b> isn't saved yet. Tap the item it belongs to, or add a new item.`, extra: '<button class="btn primary wide" data-extra="new">+ New item with this barcode</button>' });
  if (!r) return;
  if (r.extra === "new") return editItem(null, { barcode: code });
  await change("item.save", { id: r.id, barcode: code }, { local: { items: [{ ...r, barcode: code }] } });
  itemSheet(r.id); toast(`Barcode saved to ${r.name}`);
}

// ── More ─────────────────────────────────────────────────────────────────────────────────────────────────────────
function moreView(v) {
  const low = S.snap.items.filter((i) => isLow(i)).length, um = new Set(S.snap.unmatched.map((u) => u.akey)).size;
  const rows = [["low", "Low stock", low ? `${low} low` : "", screens.lowView], ["count", "Stock count", "count a shelf, record missing stock", screens.countView],
    ["hist", "History", "every stock change and where it came from", screens.historyView], ["checkout", "Checkout connection", S.snap.settings.checkout ? screens.PROVIDER_NAMES[S.snap.settings.checkout] : "not connected yet", screens.checkoutView],
    ["um", "Unmatched sales", um ? `${um} to link` : "none", screens.unmatchedView], ["file", "Import a sales file", "CSV or Excel from your cash register", screens.fileView],
    ["locs", "Locations", `${S.snap.locations.length} location${S.snap.locations.length === 1 ? "" : "s"}`, screens.locationsView]];
  v.innerHTML = `<ul class="menu">${rows.map(([k, l, s]) => `<li><button data-m="${k}"><b>${l}</b><small>${esc(s)}</small><span>›</span></button></li>`).join("")}</ul>`;
  $$("[data-m]", v).forEach((b) => (b.onclick = () => { const r = rows.find((x) => x[0] === b.dataset.m); r[3].item = null; r[3].only = null; openView(r[3]); }));
}

boot().catch((e) => gate(e.message || "Something went wrong. Close and open the app again."));

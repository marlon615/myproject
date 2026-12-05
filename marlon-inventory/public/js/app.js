/**
 * Marlon Inventory: the app (owner and staff links). Splash "Marlon", then the item list (A to Z, search, letter bar),
 * each item's stock in / stock out, the barcode scanner, and for the owner: prices, add/edit items, low-stock alerts
 * and the history of who moved what, when.
 */
import { addMove, allMoves, editProduct, items, keepData, meta, newId, useDb, waiting } from "./db.js";
import { onSync, startSync, syncNow } from "./sync.js";
import { startScanner } from "./scan.js";

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const app = $("#app");
const money = (c) => (c === null || c === undefined ? "" : "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const when = (iso) => { const d = new Date(iso); return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); };
const isLow = (p) => p.low !== null && p.low !== undefined && p.count <= p.low;
const KIND = { in: "Stock in", out: "Stock out", adjust: "Count corrected", import: "Imported" };

let S = { role: null, who: "", tab: "items", q: "", list: [], stopScan: null, waiting: 0, store: "" };

function splash() {
  const el = document.createElement("div"); el.className = "splash"; el.innerHTML = "<span>Marlon</span>";
  document.body.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 400); }, 900);
}
const gate = (title, text) => { app.innerHTML = `<main class="gate"><h1>${esc(title)}</h1><p>${esc(text)}</p></main>`; };

async function boot() {
  splash();
  const url = new URL(location.href);
  const key = /^[0-9a-f]{32}$/.test(url.searchParams.get("k") || "") ? url.searchParams.get("k") : null;
  if (!key) return gate("Marlon Inventory", "Open the link you were sent for your store.");
  document.querySelector('link[rel="manifest"]')?.setAttribute("href", `/manifest.webmanifest?k=${key}`);
  useDb(key);
  await meta.set("key", key);
  let role = await meta.get("role");
  try {
    const r = await fetch("/api/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    const d = await r.json();
    if (!d.ok) return gate("Marlon Inventory", d.error || "This link can't be used.");
    role = d.role; await meta.set("role", role); await meta.set("storeName", d.store.name);
  } catch { if (!role) return gate("Marlon Inventory", "No internet. Open this link once with internet to set it up; after that it works offline."); }
  S.role = role; S.store = await meta.get("storeName", "");
  S.who = await meta.get("who", role === "owner" ? "Owner" : "");
  keepData();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  onSync((n) => { S.waiting = n; status(); });
  document.addEventListener("inv:changed", () => refresh());
  document.addEventListener("inv:blocked", (e) => { if (["off", "unknown", "unpaid"].includes(e.detail.reason)) gate("Marlon Inventory", e.detail.error); });
  window.addEventListener("online", status); window.addEventListener("offline", status);
  if (!S.who) return askName();
  shell();
}

function askName() {
  app.innerHTML = `<main class="gate"><h1>${esc(S.store || "Marlon Inventory")}</h1><p>Your name, so the store knows who moved stock.</p>
    <form id="nm" class="stack"><input id="who" autocomplete="name" placeholder="Your name" maxlength="60" required><button class="btn primary">Continue</button></form></main>`;
  $("#who").focus();
  $("#nm").onsubmit = async (e) => { e.preventDefault(); const v = $("#who").value.trim(); if (!v) return; S.who = await meta.set("who", v); shell(); };
}

function shell() {
  const tabs = [["items", "Items"], ["scan", "Scan"], ...(S.role === "owner" ? [["alerts", "Low"], ["history", "History"]] : [["history", "History"]])];
  app.innerHTML = `<header class="top"><div><b>${esc(S.store)}</b><small>${S.role === "owner" ? "Owner" : esc(S.who)} · <span id="st"></span></small></div>
      ${S.role === "owner" ? '<button class="btn small" id="add">+ Item</button>' : '<button class="btn small ghost" id="me">Not you?</button>'}</header>
    <nav class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}">${l}<i id="badge-${k}"></i></button>`).join("")}</nav>
    <section id="view"></section><div id="sheet" class="sheet" hidden></div>`;
  app.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => go(b.dataset.tab)));
  if ($("#add")) $("#add").onclick = () => editSheet(null);
  if ($("#me")) $("#me").onclick = async () => { await meta.set("who", ""); S.who = ""; askName(); };
  startSync();
  go(S.tab);
}
async function status() {
  const st = $("#st"); if (!st) return;
  S.waiting = await waiting().catch(() => S.waiting);
  st.textContent = navigator.onLine === false ? (S.waiting ? `Offline · ${S.waiting} to send` : "Offline") : S.waiting ? `Sending ${S.waiting}…` : "All saved";
  st.className = navigator.onLine === false ? "off" : S.waiting ? "wait" : "ok";
}
async function saved() { await status(); syncNow(); await refresh(); }

function go(tab) {
  if (S.stopScan) { S.stopScan(); S.stopScan = null; }
  S.tab = tab; S.q = "";
  if ($("#view")) { $("#view").onclick = null; $("#view").classList.toggle("withaz", tab === "items"); }
  app.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  refresh();
}
async function refresh() {
  S.list = await items();
  const low = S.list.filter(isLow).length, bd = $("#badge-alerts");
  if (bd) bd.textContent = low ? String(low) : "";
  status();
  if (S.tab === "items") renderItems();
  else if (S.tab === "alerts") renderAlerts();
  else if (S.tab === "history") renderHistory();
  else if (S.tab === "scan" && !$("#scanbox")) renderScan();
  const open = $("#sheet")?.dataset.item; if (open && !$("#sheet").hidden && $("#sheet").dataset.mode === "item") updateItemSheet(open);
}

// ── Item list: compact rows, search, A to Z letter bar ───────────────────────────────────────────────────────────
const letterOf = (name) => { const c = name.trim()[0]?.toUpperCase() || "#"; return /[A-Z]/.test(c) ? c : "#"; };
function rowsHtml(list, pick = false) {
  if (!list.length) return `<p class="empty">${S.list.length ? "No item matches." : S.role === "owner" ? "No items yet. Tap + Item to add one." : "No items yet."}</p>`;
  let last = "";
  return list.map((p) => {
    const L = letterOf(p.name), head = L !== last ? `<li class="lh" id="L-${pick ? "p" : ""}${L}">${L}</li>` : ""; last = L;
    return `${head}<li class="row${isLow(p) ? " low" : ""}" data-id="${esc(p.id)}"><span class="nm">${esc(p.name)}</span>
      ${p.priceCents != null ? `<span class="pr">${money(p.priceCents)}</span>` : ""}<span class="ct">${p.count}</span></li>`;
  }).join("");
}
function filter(q) { q = q.trim().toLowerCase(); return q ? S.list.filter((p) => p.name.toLowerCase().includes(q) || (p.barcode || "").includes(q)) : S.list; }
function listUi(container, { pick = false, onPick }) {
  container.innerHTML = `<div class="search"><input type="search" id="q" placeholder="Search ${S.list.length} items" value="${esc(S.q)}" autocomplete="off"></div>
    <div class="listwrap"><ul class="list" id="list"></ul><div class="az" id="az">${"#ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => `<b>${c}</b>`).join("")}</div></div>`;
  const draw = () => { $("#list", container).innerHTML = rowsHtml(filter(S.q), pick); };
  draw();
  $("#q", container).oninput = (e) => { S.q = e.target.value; draw(); };
  $("#list", container).onclick = (e) => { const li = e.target.closest(".row"); if (li) onPick(li.dataset.id); };
  const jump = (y) => {
    const az = $("#az", container), r = az.getBoundingClientRect(), letters = az.children;
    const i = Math.max(0, Math.min(letters.length - 1, Math.floor(((y - r.top) / r.height) * letters.length)));
    for (let j = i; j < letters.length; j++) { const t = document.getElementById(`L-${pick ? "p" : ""}${letters[j].textContent}`); if (t) { t.scrollIntoView({ block: "start" }); return; } }
  };
  const az = $("#az", container);
  az.addEventListener("click", (e) => jump(e.clientY));
  az.addEventListener("touchmove", (e) => { e.preventDefault(); jump(e.touches[0].clientY); }, { passive: false });
}
function renderItems() {
  const v = $("#view"), keepQ = document.activeElement?.id === "q";
  const low = S.list.filter(isLow).length;
  v.innerHTML = (S.role === "owner" && low ? `<button class="alert" id="lowbar">⚠ ${low} item${low > 1 ? "s" : ""} low on stock</button>` : "") + `<div id="lv"></div>`;
  if ($("#lowbar")) $("#lowbar").onclick = () => go("alerts");
  listUi($("#lv"), { onPick: (id) => itemSheet(id) });
  if (keepQ) { const q = $("#q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}
function renderAlerts() {
  const low = S.list.filter(isLow).sort((a, b) => a.count - b.count);
  $("#view").innerHTML = `<h2 class="h">Low stock</h2>${low.length ? `<ul class="list">${low.map((p) => `<li class="row low" data-id="${esc(p.id)}"><span class="nm">${esc(p.name)}</span><span class="pr">low at ${p.low}</span><span class="ct">${p.count}</span></li>`).join("")}</ul>`
    : `<p class="empty">Nothing is low on stock.${S.list.some((p) => p.low != null) ? "" : " Set a low-stock level on an item (Edit) to be warned here."}</p>`}`;
  $("#view").onclick = (e) => { const li = e.target.closest(".row"); if (li) itemSheet(li.dataset.id); };
}
async function renderHistory(productId = null) {
  const ms = (await allMoves()).filter((m) => !productId || m.productId === productId).slice(0, 300), names = Object.fromEntries(S.list.map((p) => [p.id, p.name]));
  $("#view").innerHTML = `<h2 class="h">History</h2>${ms.length ? `<ul class="hist">${ms.map((m) => histRow(m, names)).join("")}</ul>` : '<p class="empty">No stock moved yet.</p>'}`;
  $("#view").onclick = null;
}
const histRow = (m, names) => `<li><span class="d ${m.delta > 0 ? "in" : "out"}">${m.delta > 0 ? "+" : ""}${m.delta}</span><span class="nm">${names ? esc(names[m.productId] || "(removed item)") + "<br>" : ""}<small>${KIND[m.kind] || m.kind} · ${esc(m.who)} · ${when(m.at)}${m.synced ? "" : " · not sent yet"}</small></span></li>`;

// ── One item: stock in / stock out (and the owner's edits) ───────────────────────────────────────────────────────
function openSheet(html, mode, id = "") {
  const sh = $("#sheet"); sh.hidden = false; sh.dataset.mode = mode; sh.dataset.item = id;
  sh.innerHTML = `<div class="card">${html}</div>`;
  sh.onclick = (e) => { if (e.target === sh || e.target.closest("[data-close]")) closeSheet(); };
}
function closeSheet() { const sh = $("#sheet"); if (sh) { sh.hidden = true; sh.innerHTML = ""; sh.dataset.item = ""; } }
const itemInfo = (p, recent) => `<div class="big${isLow(p) ? " low" : ""}"><b id="cnt">${p.count}</b><span>in stock${isLow(p) ? " · LOW" : ""}</span></div>
    <dl><dt>Price</dt><dd>${p.priceCents != null ? money(p.priceCents) : "not set"}</dd><dt>Barcode</dt><dd>${esc(p.barcode) || "none"}</dd><dt>Low-stock level</dt><dd>${p.low ?? "not set"}</dd></dl>`;
const recentHtml = (recent) => (recent.length ? `<ul class="hist">${recent.map((m) => histRow(m)).join("")}</ul>` : '<p class="empty">No stock moved yet.</p>');
/** New numbers in the open item, without touching what's being typed (the sync may bring changes at any moment). */
async function updateItemSheet(id) {
  const p = S.list.find((x) => x.id === id); if (!p) return closeSheet();
  const recent = (await allMoves()).filter((m) => m.productId === id).slice(0, 8);
  const info = $("#info"), rec = $("#recent");
  if (info) info.innerHTML = itemInfo(p); if (rec) rec.innerHTML = recentHtml(recent);
  const h = $("#sheet h2"); if (h) h.textContent = p.name;
}
async function itemSheet(id) {
  const p = S.list.find((x) => x.id === id); if (!p) return closeSheet();
  const recent = (await allMoves()).filter((m) => m.productId === id).slice(0, 8);
  openSheet(`<button class="x" data-close aria-label="Close">×</button><h2>${esc(p.name)}</h2>
    <div id="info">${itemInfo(p)}</div>
    <div class="qty"><button class="btn" id="minus" aria-label="Less">−</button><input id="n" type="number" inputmode="numeric" min="1" value="1"><button class="btn" id="plus" aria-label="More">+</button></div>
    <div class="two"><button class="btn out" id="out">Stock out</button><button class="btn in" id="in">Stock in</button></div>
    <p class="msg" id="msg"></p>
    ${S.role === "owner" ? '<div class="two"><button class="btn ghost" id="edit">Edit item</button><button class="btn ghost" id="fix">Correct count</button></div>' : ""}
    <h3>Recent</h3><div id="recent">${recentHtml(recent)}</div>`, "item", id);
  const p0 = p, n = () => Math.floor(Number($("#n").value));
  $("#minus").onclick = () => { $("#n").value = Math.max(1, n() - 1); };
  $("#plus").onclick = () => { $("#n").value = Math.max(1, n() + 1); };
  const move = async (dir) => {
    const q = n(), p = S.list.find((x) => x.id === id) || p0;
    if (!(q >= 1 && q <= 100000)) return ($("#msg").textContent = "Type how many (1 or more).");
    if (dir < 0 && q > p.count) return ($("#msg").textContent = `Only ${p.count} in stock.`);
    $("#msg").textContent = "";
    await addMove(id, dir * q, dir > 0 ? "in" : "out", S.who);
    navigator.vibrate?.(30);
    await saved(); toast(`${dir > 0 ? "Stock in" : "Stock out"}: ${q} × ${p.name}`);
  };
  $("#in").onclick = () => move(1);
  $("#out").onclick = () => move(-1);
  if ($("#edit")) $("#edit").onclick = () => editSheet(id);
  if ($("#fix")) $("#fix").onclick = () => fixSheet(id);
}
function editSheet(id) {
  const p = id ? S.list.find((x) => x.id === id) : { name: "", priceCents: null, barcode: "", low: null, count: 0 };
  openSheet(`<button class="x" data-close aria-label="Close">×</button><h2>${id ? "Edit item" : "New item"}</h2>
    <form id="ef" class="stack">
      <label>Name<input id="f-name" maxlength="120" required value="${esc(p.name)}"></label>
      <label>Price<input id="f-price" inputmode="decimal" placeholder="0.00" value="${p.priceCents != null ? (p.priceCents / 100).toFixed(2) : ""}"></label>
      <label>Barcode<input id="f-bc" maxlength="64" value="${esc(p.barcode)}" placeholder="Scan it on the Scan tab, or type it"></label>
      <label>Low-stock level (warn at or below)<input id="f-low" type="number" inputmode="numeric" min="0" value="${p.low ?? ""}"></label>
      ${id ? "" : '<label>Count now<input id="f-count" type="number" inputmode="numeric" min="0" value="0"></label>'}
      <p class="msg" id="msg"></p>
      <button class="btn primary">Save</button>
      ${id ? '<button type="button" class="btn ghost danger" id="rm">Remove item</button>' : ""}
    </form>`, "edit", id || "");
  $("#ef").onsubmit = async (e) => {
    e.preventDefault();
    const name = $("#f-name").value.trim(), pr = $("#f-price").value.trim().replace(/[$,\s]/g, ""), low = $("#f-low").value.trim();
    if (!name) return ($("#msg").textContent = "Type the item's name.");
    if (pr && !/^\d+(\.\d{1,2})?$/.test(pr)) return ($("#msg").textContent = "Type the price like 2500 or 2500.00.");
    if (low && !/^\d+$/.test(low)) return ($("#msg").textContent = "The low-stock level is a whole number.");
    if (S.list.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) return ($("#msg").textContent = "There's already an item with that name.");
    const fields = { name, priceCents: pr ? Math.round(Number(pr) * 100) : null, barcode: $("#f-bc").value.trim(), low: low ? Number(low) : null };
    const pid = id || newId("p");
    await editProduct(pid, fields);
    if (!id) { const c = Math.floor(Number($("#f-count").value)); if (c > 0) await addMove(pid, c, "in", S.who); }
    await saved(); itemSheet(pid); toast("Saved");
  };
  if ($("#rm")) $("#rm").onclick = async () => { if (!confirm(`Remove ${p.name} from the list?`)) return; await editProduct(id, { archived: true }); await saved(); closeSheet(); toast("Removed"); };
}
function fixSheet(id) {
  const p = S.list.find((x) => x.id === id);
  openSheet(`<button class="x" data-close aria-label="Close">×</button><h2>Correct count</h2><p>${esc(p.name)}: the app says <b>${p.count}</b>. How many are really there?</p>
    <form id="ff" class="stack"><input id="real" type="number" inputmode="numeric" min="0" value="${p.count}"><p class="msg" id="msg"></p><button class="btn primary">Save count</button></form>`, "fix", id);
  $("#ff").onsubmit = async (e) => {
    e.preventDefault();
    const real = $("#real").value.trim();
    if (!/^\d+$/.test(real)) return ($("#msg").textContent = "Type a whole number.");
    const d = Number(real) - p.count;
    if (d) await addMove(id, d, "adjust", S.who);
    await saved(); itemSheet(id); toast("Count saved");
  };
}

// ── Scan ─────────────────────────────────────────────────────────────────────────────────────────────────────────
function renderScan() {
  $("#view").innerHTML = `<div id="scanbox" class="scanbox"><video id="vid" playsinline muted></video><div class="aim"></div></div>
    <p class="msg" id="smsg">Point the camera at the barcode.</p>
    <form id="tf" class="row2"><input id="typed" inputmode="numeric" placeholder="Or type the barcode" autocomplete="off"><button class="btn">Find</button></form>
    <button class="btn ghost wide" id="again" hidden>Scan again</button>`;
  $("#tf").onsubmit = (e) => { e.preventDefault(); const v = $("#typed").value.trim(); if (v) gotCode(v); };
  $("#again").onclick = () => startCam();
  startCam();
}
async function startCam() {
  $("#again").hidden = true; $("#smsg").textContent = "Point the camera at the barcode.";
  try { S.stopScan = await startScanner($("#vid"), (code) => { S.stopScan = null; $("#again").hidden = false; gotCode(code); }); }
  catch (e) { $("#smsg").textContent = (e && e.name === "NotAllowedError") ? "The camera isn't allowed. Allow it in the browser settings, or type the barcode." : (e.message || "The camera couldn't start. Type the barcode instead."); $("#again").hidden = false; }
}
async function gotCode(code) {
  S.list = await items();
  const p = S.list.find((x) => x.barcode === code);
  if (p) return itemSheet(p.id);
  openSheet(`<button class="x" data-close aria-label="Close">×</button><h2>Which item is this?</h2><p class="sub">Barcode <b>${esc(code)}</b> isn't saved yet. Tap the item it belongs to; it will be remembered.</p><div id="pick"></div>`, "pick");
  S.q = "";
  listUi($("#pick"), { pick: true, onPick: async (id) => {
    const it = S.list.find((x) => x.id === id);
    if (it.barcode && !confirm(`${it.name} already has barcode ${it.barcode}. Replace it with ${code}?`)) return;
    await editProduct(id, { barcode: code });
    await saved(); itemSheet(id); toast(`Barcode saved to ${it.name}`);
  } });
}

let toastT;
function toast(text) {
  let t = $(".toast"); if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
  t.textContent = text; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 1800);
}

boot().catch((e) => gate("Marlon Inventory", e.message || "Something went wrong. Close and open the app again."));

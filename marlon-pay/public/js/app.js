/**
 * Marlon Pay — the store's signed cash-payout book. Each store has exactly two links:
 *
 *   The store pay link (role "pay"), on one company device (tablet, company phone or laptop): the Pay screen only.
 *     Suppliers (a compact A to Z list, fast with thousands) → tap one, it highlights → Pay → date, invoice number,
 *     amount paid → turn the device to the supplier → they sign → Done. The record locks: nobody can change or delete it.
 *     From Marlon: a rep's Marlon invoice page has "Record it in Marlon Pay", which opens #/marlon?… here with the
 *     supplier, invoice number and total filled in; the supplier just signs.
 *     Everything saves on this device first (works offline) and syncs when there's signal (sync.js).
 *   The boss link (role "owner"): the Dashboard and Records only, behind the owner's PIN (owner.js, pin.js). Every payment
 *     from the pay device arrives there; the boss can add a dated correction note to a record.
 */
import { dbNameFor, keepData, LEGACY_DB, meta, notes, payouts, suppliers, useDb } from "./db.js";
import { onSync, startSync, syncNow, waitingCount } from "./sync.js";
import { SignaturePad } from "./signature.js";
import { centsText, h, isCheque, methodText, money, nameKey, prettyDate, put, timeText, tidy, toCents, todayISO, uid } from "./util.js";
import { ownerDashboard } from "./owner.js";
import { lockPin, pinScreen, pinUnlocked } from "./pin.js";

const app = document.getElementById("app");
const state = { lic: null, draft: null, waiting: 0, showArchived: false, query: "", letter: "", selected: null };
const isBoss = () => state.lic?.role === "owner";
const isDemo = () => Boolean(state.lic?.demo);
// The public demo: a gold banner at the top, and an invitation at the bottom of each screen.
const DEMO_WHATSAPP = "https://wa.me/18762974636?text=" + encodeURIComponent("YES, I want Marlon Pay for my store.");
const demoBanner = () => h("div", { class: "demo-banner", id: "demo-banner", role: "note" }, "Demo — try it out. Data resets every night.");
const demoCta = () => h("a", { class: "btn demo-cta", id: "demo-cta", href: DEMO_WHATSAPP, target: "_blank", rel: "noopener" }, "Want Marlon Pay for your store? Reply YES on WhatsApp");
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

// ── Small UI helpers ────────────────────────────────────────────────────────────────────────────────────────────
let toastTimer = null;
export function toast(text) {
  let t = document.getElementById("toast");
  if (!t) { t = h("div", { id: "toast", class: "toast", role: "status", "aria-live": "polite" }); document.body.append(t); }
  t.textContent = text; t.classList.add("is-on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("is-on"), 3200);
}
export function confirmSheet(title, text, yes = "Yes", danger = false) {
  return new Promise((resolve) => {
    const dlg = h("dialog", { class: "sheet-dlg" });
    const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    put(dlg, h("h2", {}, title), text ? h("p", {}, text) : null,
      h("div", { class: "row" }, h("button", { type: "button", class: "btn", onclick: () => close(false) }, "Cancel"),
        h("button", { type: "button", class: danger ? "btn btn-danger" : "btn btn-primary", id: "confirm-yes", onclick: () => close(true) }, yes)));
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(false); });
    document.body.append(dlg); dlg.showModal();
  });
}
const field = (label, input, hint) => h("label", { class: "field" }, h("span", { class: "field-label" }, label, hint ? h("small", {}, ` ${hint}`) : null), input);
const screen = (...nodes) => {
  document.body.classList.remove("fill");
  put(app, ...nodes, isDemo() && !nodes.some((n) => n?.classList?.contains("pay-home")) ? h("div", { class: "demo-foot" }, demoCta()) : null);
  window.scrollTo(0, 0);
};

function header() {
  const lic = state.lic;
  const here = location.hash.split("/")[1] || "";
  const tab = (id, label, hash, active) => h("a", { href: hash, id, class: active ? "nav-btn is-on" : "nav-btn", "aria-current": active ? "page" : null }, label);
  return h("header", { class: "top" }, isDemo() ? demoBanner() : null,
    h("div", { class: "top-row" },
      h("div", { class: "brand" }, h("span", { class: "brand-mark", "aria-hidden": "true" }, "M"), h("span", {}, h("strong", {}, "Marlon Pay"), h("small", {}, lic?.storeName || ""))),
      h("button", { type: "button", id: "sync-pill", class: `pill ${state.waiting ? "is-waiting" : "is-ok"}`, onclick: () => syncNow().then(() => refreshPill()) },
        state.waiting ? `${state.waiting} waiting to send` : "All saved ✓")),
    // The boss link: Dashboard and Records only. The store pay link: no tabs at all (the Pay screen only).
    isBoss() ? h("nav", { class: "nav", "aria-label": "Main" },
      tab("nav-owner", "Dashboard", "#/owner", here === "" || here === "owner"),
      tab("nav-records", "Records", "#/records", here === "records" || here === "record")) : null);
}
async function refreshPill() {
  state.waiting = await waitingCount();
  const p = document.getElementById("sync-pill");
  if (p) { p.className = `pill ${state.waiting ? "is-waiting" : "is-ok"}`; p.textContent = state.waiting ? `${state.waiting} waiting to send${navigator.onLine === false ? " (offline)" : ""}` : "All saved ✓"; }
}

// ── First open: the personal link, locked to this device ────────────────────────────────────────────────────────
function gate(title, text, extra = null) {
  screen(h("main", { class: "gate" }, h("span", { class: "brand-mark big", "aria-hidden": "true" }, "M"), h("h1", {}, title), h("p", {}, text), extra));
}
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;

// Which link this tab is using: remembered per tab, and the last one used for a fresh tab (both links can live on one phone).
const remember = (op) => { try { return op(); } catch { return null; } };
async function pickDb(k) {
  const want = k || remember(() => sessionStorage.getItem("marlon.pay.tab")) || remember(() => localStorage.getItem("marlon.pay.last"));
  useDb(LEGACY_DB);
  if (!want || !/^[0-9a-f]{32}$/.test(want)) return;
  const first = await meta.get("license");
  if (first?.key === want || (!first && k)) return; // the original database holds this link (or is still empty: it takes it)
  useDb(dbNameFor(want));
  if (!k && !(await meta.get("license"))) useDb(LEGACY_DB); // a remembered link that isn't here any more
}

async function start() {
  const url = new URL(location.href);
  const k0 = url.searchParams.get("k");
  const k = k0 && /^[0-9a-f]{32}$/.test(k0) ? k0 : null;
  await pickDb(k);
  state.lic = await meta.get("license");
  let device = await meta.get("device");
  if (!device) device = await meta.set("device", Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));
  if (k && k !== state.lic?.key) {
    if (state.lic && (await waitingCount())) {
      gate("Send this device's payments first", "This device has payments waiting to be sent. Open Marlon Pay with signal so they send, then open the new link again.");
      return;
    }
    // iPhone: Safari and a Home Screen app keep separate storage, so add it to the Home Screen first (like Marlon).
    if (isIOS() && !standalone() && !url.searchParams.has("here")) {
      document.querySelector('link[rel="manifest"]')?.setAttribute("href", `/manifest.webmanifest?k=${k}`);
      gate("Add Marlon Pay to your Home Screen", "Tap the Share button, then “Add to Home Screen”, then open Marlon Pay from its new icon. Your link opens there, on this device only.",
        h("a", { class: "btn btn-ghost", href: `/?k=${k}&here=1` }, "Use it in Safari instead"));
      return;
    }
    if (navigator.onLine === false) { gate("Connect to the internet once", "The first time you open your link, Marlon Pay needs the internet to set up this device. After that it works offline."); return; }
    gate("Setting up this device…", "One moment.");
    let res;
    try { res = await fetch("/api/activate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: k, device }) }); }
    catch { gate("No connection", "Connect to the internet and open your link again."); return; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) { gate("This link can't be used here", data.error || "Ask the store owner."); return; }
    state.lic = await meta.set("license", { key: k, device, role: data.role, storeName: data.store.name, paidBy: data.paidBy, termsAt: data.termsAt || null, demo: Boolean(data.demo), at: new Date().toISOString() });
    if (data.demo) { await meta.set("demoEpoch", data.demoEpoch || null); await meta.set("cursor", 0); }
    history.replaceState(null, "", "/" + location.hash);
    keepData();
  }
  if (k && k === state.lic?.key) history.replaceState(null, "", "/" + location.hash); // (already set up here: the link leaves the address bar)
  if (!state.lic) { gate("Open your Marlon Pay link", "Marlon Pay opens from the store's own link. Each link works on one device."); return; }
  remember(() => sessionStorage.setItem("marlon.pay.tab", state.lic.key));
  remember(() => localStorage.setItem("marlon.pay.last", state.lic.key));
  onSync((n) => { state.waiting = n; refreshPill(); });
  document.addEventListener("pay:blocked", (e) => {
    if (e.detail.reason === "unpaid") gate("Marlon Pay isn't active yet", `${e.detail.error} Payments already on this device are kept.`);
    else if (["off", "storeoff", "taken", "unknown"].includes(e.detail.reason)) gate("This device has been switched off", `${e.detail.error || "Ask the store owner."} Payments already on this device are kept.`);
  });
  window.addEventListener("hashchange", () => route());
  // New data from the store (a device's first suppliers, the boss's new payments): redraw the list or dashboard, unless
  // someone is typing or in the middle of paying.
  document.addEventListener("pay:changed", () => {
    const here = (location.hash || "#/").slice(2).split(/[/?]/)[0];
    const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (!typing && ["", "owner", "records"].includes(here) && !document.querySelector("dialog[open], #pin-title")) route();
  });
  document.addEventListener("pay:demo-reset", () => { Object.assign(state, { selected: null, query: "", letter: "", draft: null }); route(); toast("The demo was reset to its sample data."); });
  window.addEventListener("online", refreshPill); window.addEventListener("offline", refreshPill);
  state.waiting = await waitingCount();
  // Nothing opens until the store has agreed to the Marlon Pay terms (the boss link agrees; the pay device waits).
  if (!(await ensureStoreTerms())) return;
  route();
  startSync();
  window.__payReady = true;
}

// ── The Marlon Pay terms: agreed once by the store owner (the boss link), before either link opens ──────────────
const TERMS_PAGE = "https://marlon-app.marlon615.workers.dev/marlon-pay-terms";
async function termsCall(path, extra = {}) {
  const res = await fetch(path, { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: state.lic.key, device: state.lic.device, ...extra }) });
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}
const saveTermsAt = async (at) => { state.lic = await meta.set("license", { ...state.lic, termsAt: at }); };
/** → true once the store has agreed (now, or before); false if the link is blocked (that screen is showing). */
async function ensureStoreTerms() {
  if (state.lic.termsAt) return true;
  for (;;) {
    let r = null;
    try { r = await termsCall("/api/terms"); } catch { r = null; }
    if (r?.ok && r.data.termsAt) { await saveTermsAt(r.data.termsAt); return true; }
    if (r && !r.ok) { document.dispatchEvent(new CustomEvent("pay:blocked", { detail: { reason: r.data.reason, error: r.data.error } })); if (r.data.reason) return false; }
    if (r?.ok) return isBoss() ? ownerTerms() : waitForOwner();
    // No connection: the terms need the internet once.
    await new Promise((resolve) => {
      gate("Connect to the internet once", "Before Marlon Pay opens, the store's agreement to the Marlon Pay terms needs to be checked online.",
        h("button", { type: "button", class: "btn btn-primary", id: "terms-retry", onclick: resolve }, "Try again"));
      window.addEventListener("online", resolve, { once: true });
    });
  }
}
async function termsNodes() {
  const res = await fetch("/terms", { cache: "no-cache" });
  const doc = new DOMParser().parseFromString(await res.text(), "text/html");
  const main = doc.querySelector("main.terms");
  if (!res.ok || !main) throw new Error("terms");
  main.querySelector("h1")?.remove(); main.querySelector(".contact")?.remove();
  for (const e of main.querySelectorAll("[id]")) e.removeAttribute("id");
  for (const e of main.querySelectorAll("[aria-labelledby]")) e.removeAttribute("aria-labelledby");
  for (const a of main.querySelectorAll("a")) { a.target = "_blank"; a.rel = "noopener"; }
  return [...main.childNodes].map((n) => document.importNode(n, true));
}
/** The boss link: read the Marlon Pay terms and agree for the store. */
function ownerTerms() {
  return new Promise((resolve) => {
    const box = h("div", { class: "terms-box", tabindex: "0", role: "region", "aria-label": "Marlon Pay terms" }, h("p", { class: "terms-loading" }, "Loading the terms…"));
    const tick = h("input", { type: "checkbox", id: "terms-tick", class: "terms-tick" });
    const agree = h("button", { type: "button", class: "btn btn-primary btn-xl", id: "terms-agree", disabled: true }, "I agree");
    const err = h("p", { class: "error", role: "alert", hidden: true });
    tick.addEventListener("change", () => { agree.disabled = !tick.checked; });
    agree.addEventListener("click", async () => {
      agree.disabled = true; agree.textContent = "Saving…"; err.hidden = true;
      let r = null;
      try { r = await termsCall("/api/terms/agree", { at: new Date().toISOString() }); } catch { r = null; }
      if (r?.ok && r.data.termsAt) { await saveTermsAt(r.data.termsAt); resolve(true); return; }
      err.textContent = r?.data?.error || "Couldn't save: check the internet connection and try again."; err.hidden = false;
      agree.disabled = !tick.checked; agree.textContent = "I agree";
    });
    screen(h("main", { class: "wrap terms-gate", id: "terms-gate" },
      h("p", { class: "terms-kicker" }, "Marlon Pay"),
      h("h1", { class: "title" }, "Marlon Pay terms"),
      h("p", { class: "muted" }, `Before ${state.lic.storeName || "your store"} starts using Marlon Pay, please read the Marlon Pay terms. You agree once, for your store; then the store's pay device opens too.`),
      box,
      h("p", { class: "small" }, h("a", { href: TERMS_PAGE, target: "_blank", rel: "noopener" }, "Open the terms in a new tab")),
      h("label", { class: "terms-check", for: "terms-tick" }, tick, h("span", {}, "I have read and agree to the Marlon Pay terms for my store.")),
      err, agree));
    termsNodes().then((nodes) => box.replaceChildren(...nodes), () => box.replaceChildren(h("p", {}, "The terms couldn't be loaded here. ", h("a", { href: TERMS_PAGE, target: "_blank", rel: "noopener" }, "Read them on this page"), ", then come back to agree.")));
  });
}
/** The store pay link: waits until the store owner has agreed on the boss link (checks every 15 seconds). */
function waitForOwner() {
  return new Promise((resolve) => {
    let timer = null;
    const check = async (btn) => {
      if (btn) { btn.disabled = true; btn.textContent = "Checking…"; }
      let r = null;
      try { r = await termsCall("/api/terms"); } catch { r = null; }
      if (r?.ok && r.data.termsAt) { clearInterval(timer); await saveTermsAt(r.data.termsAt); resolve(true); return; }
      if (r && !r.ok && r.data.reason) { clearInterval(timer); document.dispatchEvent(new CustomEvent("pay:blocked", { detail: { reason: r.data.reason, error: r.data.error } })); resolve(false); return; }
      if (btn) { btn.disabled = false; btn.textContent = "Check again"; }
    };
    gate("Waiting for the store owner", "Before Marlon Pay opens on this device, the store owner needs to accept the Marlon Pay terms on the boss link. This screen opens Marlon Pay by itself once they have.",
      h("div", { class: "gate-actions" },
        h("button", { type: "button", class: "btn btn-primary", id: "terms-check", onclick: (e) => check(e.currentTarget) }, "Check again"),
        h("a", { class: "btn btn-ghost", href: TERMS_PAGE, target: "_blank", rel: "noopener" }, "Read the Marlon Pay terms")));
    timer = setInterval(() => check(null), 15000);
  });
}

// ── Routing ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function route() {
  const hash = location.hash || "#/";
  const [path, query] = hash.slice(1).split("?");
  const parts = path.split("/").filter(Boolean);
  if (isBoss()) {
    // The boss link: the Dashboard and Records only, behind the owner's PIN (like Marlon's owner dashboard).
    if (parts[0] === "marlon") { toast("Cash payments are recorded on the store's pay device."); history.replaceState(null, "", "#/owner"); return route(); }
    if (!pinUnlocked() && !isDemo()) { // (the public demo opens without a PIN)
      screen(header()); const box = h("div"); app.append(box);
      return pinScreen(box, () => route());
    }
    if (parts[0] === "records") return recordsScreen();
    if (parts[0] === "record") return recordScreen(parts[1]);
    return screen(header(), await ownerDashboard({ openRecord: (id) => go(`#/record/${id}`), lock: () => { lockPin(); route(); }, demo: isDemo() }));
  }
  // The store pay link: the Pay screen only.
  if (parts[0] === "marlon") return fromMarlon(new URLSearchParams(query || ""));
  if (parts[0] === "supplier") return supplierForm(parts[1] === "new" ? null : parts[1]);
  if (parts[0] === "pay") return payForm(parts[1]);
  if (parts[0] === "sign") return signScreen();
  if (parts[0] === "done") return doneScreen(parts[1]);
  if (parts[0]) history.replaceState(null, "", "#/");
  return home();
}

// ── Pay screen: the supplier list (compact A to Z rows, like Marlon's product list) ─────────────────────────────
// Fast with thousands of suppliers: the list only draws the rows on screen (a fixed row height, rebuilt as it scrolls),
// and searching or tapping a letter filters a list worked out once when the screen opens.
const ROW = 56;
const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z", "#"];
const fold = (s) => tidy(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const letterOf = (key) => (/^[a-z]/.test(key) ? key[0].toUpperCase() : "#");

async function home() {
  const all = await suppliers.all();
  const coll = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  const items = all.map((s) => { const key = fold(s.name); return { s, key, letter: letterOf(key), digits: (s.phone || "").replace(/\D/g, "") }; })
    .sort((a, b) => coll.compare(a.key, b.key) || coll.compare(a.s.name, b.s.name));
  if (state.selected && !items.some((it) => it.s.id === state.selected)) state.selected = null;
  let shown = [], raf = 0;

  const search = h("input", { type: "search", id: "sup-search", class: "big-input ph-search", placeholder: "Find a supplier", autocomplete: "off", enterkeyhint: "search", value: state.query, "aria-label": "Find a supplier" });
  const add = h("button", { type: "button", class: "btn btn-small ph-add", id: "sup-add", onclick: () => go("#/supplier/new") }, "+ Add a supplier");
  const az = h("div", { class: "az", id: "sup-az", role: "toolbar", "aria-label": "Suppliers by first letter" });
  const count = h("p", { class: "ph-count", id: "sup-count", "aria-live": "polite" });
  const archivedBtn = all.some((s) => s.archived) ? h("button", { type: "button", class: "ph-archived", id: "sup-archived", onclick: () => { state.showArchived = !state.showArchived; archivedBtn.textContent = state.showArchived ? "Hide archived" : "Show archived"; draw(true); } }, state.showArchived ? "Hide archived" : "Show archived") : null;
  const spacer = h("div", { class: "sup-spacer", role: "listbox", "aria-label": "Suppliers" });
  const scroller = h("div", { class: "sup-scroll", id: "sup-list" }, spacer);
  const payBtn = h("button", { type: "button", class: "btn btn-primary pay-go", id: "sup-pay" });
  const editBtn = h("button", { type: "button", class: "btn btn-small pay-edit", id: "sup-edit" }, "Edit");
  const bar = h("div", { class: "pay-bar", id: "pay-bar" }, editBtn, payBtn);

  const visible = (it) => state.showArchived || !it.s.archived;
  const row = (it, i) => {
    const on = it.s.id === state.selected;
    return h("button", { type: "button", role: "option", "aria-selected": String(on), class: `sup-row${on ? " is-on" : ""}${it.s.archived ? " is-archived" : ""}`, dataset: { id: it.s.id }, style: `top:${i * ROW}px` },
      h("span", { class: "sup-tick", "aria-hidden": "true" }, on ? "✓" : ""),
      h("span", { class: "sup-name" }, it.s.name),
      h("span", { class: "sup-phone" }, it.s.archived ? "archived" : it.s.phone || ""));
  };
  const paint = () => {
    const top = scroller.scrollTop, height = scroller.clientHeight || 600;
    const from = Math.max(0, Math.floor(top / ROW) - 6), to = Math.min(shown.length, Math.ceil((top + height) / ROW) + 6);
    const nodes = [];
    for (let i = from; i < to; i++) nodes.push(row(shown[i], i));
    spacer.replaceChildren(...nodes);
    if (!shown.length) spacer.replaceChildren(h("p", { class: "empty sup-empty" }, all.length ? (state.letter ? `No suppliers starting with ${state.letter}.` : "No supplier matches.") : "No suppliers yet. Add the suppliers you pay in cash, once."));
  };
  const drawBar = () => {
    const it = items.find((x) => x.s.id === state.selected);
    editBtn.disabled = !it;
    payBtn.disabled = !it || it.s.archived;
    payBtn.textContent = !it ? "Tap a supplier, then pay" : it.s.archived ? "Archived: tap Edit to bring back" : `Pay ${it.s.name} ›`;
  };
  const drawAz = () => {
    const have = new Set(items.filter(visible).map((it) => it.letter));
    put(az, h("button", { type: "button", class: `az-btn az-all${state.letter ? "" : " is-on"}`, dataset: { l: "" }, "aria-pressed": String(!state.letter) }, "All"),
      LETTERS.map((l) => h("button", { type: "button", class: `az-btn${state.letter === l ? " is-on" : ""}`, dataset: { l }, "aria-pressed": String(state.letter === l), disabled: !have.has(l) || null, "aria-label": l === "#" ? "Names starting with a number or sign" : `Suppliers starting with ${l}` }, l)));
  };
  function draw(reset = false) {
    const q = fold(search.value), qd = q.replace(/\D/g, "");
    state.query = search.value;
    shown = items.filter((it) => visible(it) && (!state.letter || it.letter === state.letter) && (!q || it.key.includes(q) || (qd && it.digits.includes(qd))));
    spacer.style.height = `${shown.length * ROW}px`;
    const n = shown.length.toLocaleString("en-US");
    count.textContent = !all.length ? "" : state.letter ? `${n} supplier${shown.length === 1 ? "" : "s"} starting with ${state.letter}` : q ? `${n} found` : `${n} supplier${shown.length === 1 ? "" : "s"}, A to Z`;
    if (reset) scroller.scrollTop = 0;
    drawAz(); paint(); drawBar();
  }
  const select = (id) => { state.selected = id; paint(); drawBar(); };

  search.addEventListener("input", () => { state.letter = ""; draw(true); });
  search.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); search.blur(); if (shown.length === 1) select(shown[0].s.id); } });
  az.addEventListener("click", (e) => {
    const b = e.target.closest(".az-btn");
    if (!b || b.disabled) return;
    state.letter = b.dataset.l === state.letter ? "" : b.dataset.l;
    if (search.value) search.value = "";
    draw(true);
  });
  spacer.addEventListener("click", (e) => { const r = e.target.closest(".sup-row"); if (r) select(r.dataset.id); });
  scroller.addEventListener("scroll", () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); }); }, { passive: true });
  payBtn.addEventListener("click", () => { if (state.selected) go(`#/pay/${state.selected}`); });
  editBtn.addEventListener("click", () => { if (state.selected) go(`#/supplier/${state.selected}`); });

  screen(header(), h("main", { class: "pay-home" },
    h("div", { class: "ph-top" }, h("h1", { class: "ph-title" }, "Pay a supplier"), add),
    search, az,
    h("div", { class: "ph-meta" }, count, archivedBtn),
    scroller, bar, isDemo() ? demoCta() : null));
  document.body.classList.add("fill");
  const resize = () => { if (!scroller.isConnected) return removeEventListener("resize", resize); paint(); };
  addEventListener("resize", resize);
  draw();
  // Coming back from paying or editing: the chosen supplier is still highlighted and in view.
  const at = shown.findIndex((it) => it.s.id === state.selected);
  if (at >= 0) { scroller.scrollTop = Math.max(0, at * ROW - scroller.clientHeight / 2 + ROW / 2); paint(); }
  if (!all.length) { search.hidden = true; az.hidden = true; add.classList.add("btn-primary"); }
}

function recRow(p) {
  return h("li", {}, h("a", { class: "rec-row", href: `#/record/${p.id}`, dataset: { id: p.id } },
    h("span", {}, h("strong", {}, p.supplierName), h("small", {}, `${prettyDate(p.date)}${p.invoiceNo ? ` · Inv. ${p.invoiceNo}` : ""} · ${methodText(p)} · ${p.staffName || ""}${p.synced ? "" : p.rejected ? " · refused by the server" : " · waiting to send"}`)),
    h("strong", { class: "num" }, money(p.amountCents))));
}

// ── Suppliers ───────────────────────────────────────────────────────────────────────────────────────────────────
async function supplierForm(id) {
  const s = id ? await suppliers.get(id) : null;
  if (id && !s) return go("#/");
  const name = h("input", { type: "text", id: "sf-name", class: "big-input", maxlength: "120", autocapitalize: "words", autocomplete: "off", value: s?.name || "" });
  const phone = h("input", { type: "tel", id: "sf-phone", class: "big-input", maxlength: "40", autocomplete: "off", value: s?.phone || "", placeholder: "Optional" });
  const notesIn = h("textarea", { id: "sf-notes", rows: "3", maxlength: "500", placeholder: "Optional, e.g. delivers Tuesdays" });
  notesIn.value = s?.notes || "";
  const err = h("p", { class: "error", role: "alert", hidden: true });
  const save = async (extra = {}) => {
    const n = tidy(name.value);
    if (!n) { err.textContent = "Type the supplier's name."; err.hidden = false; name.focus(); return; }
    const dupe = (await suppliers.all()).find((x) => x.id !== s?.id && nameKey(x.name) === nameKey(n));
    if (dupe) { err.textContent = `You already have a supplier called ${dupe.name}.`; err.hidden = false; return; }
    await suppliers.save({ id: s?.id || uid("su_"), name: n, phone: tidy(phone.value), notes: notesIn.value.trim(), archived: s?.archived || false, ...extra });
    syncNow().finally(refreshPill);
    toast(extra.archived === true ? `${n} archived` : extra.archived === false ? `${n} is back in the list` : `${n} saved`);
    go("#/");
  };
  screen(header(), h("main", { class: "wrap" },
    h("a", { class: "back", href: "#/" }, "‹ Suppliers"),
    h("h1", { class: "title" }, s ? `Edit ${s.name}` : "New supplier"),
    h("form", { class: "card form", onsubmit: (e) => { e.preventDefault(); save(); } },
      field("Name", name), field("Phone", phone, "(optional)"), field("Notes", notesIn, "(optional)"), err,
      h("button", { type: "submit", class: "btn btn-primary btn-xl", id: "sf-save" }, "Save supplier")),
    s ? h("button", { type: "button", class: "btn btn-ghost", id: "sf-archive", onclick: async () => {
      if (!s.archived && !(await confirmSheet(`Archive ${s.name}?`, "They leave the supplier list. Their signed records are kept, and you can bring them back any time.", "Archive"))) return;
      save({ archived: !s.archived });
    } }, s.archived ? "Bring back to the list" : "Archive this supplier") : null));
  name.focus();
}

// ── Paying: date, invoice number, amount → the supplier signs ──────────────────────────────────────────────────
async function payForm(supplierId, preset = null) {
  const s = await suppliers.get(supplierId);
  if (!s) return go("#/");
  const fromMarlon = preset?.fromMarlon || null;
  const date = h("input", { type: "date", id: "pf-date", class: "big-input", value: preset?.date || todayISO(), max: todayISO() });
  const inv = h("input", { type: "text", id: "pf-invoice", class: "big-input", maxlength: "60", autocomplete: "off", inputmode: "text", value: preset?.invoiceNo || "", readOnly: Boolean(fromMarlon) || null });
  const amount = h("input", { type: "text", id: "pf-amount", class: "big-input amount", inputmode: "decimal", autocomplete: "off", placeholder: "0.00", value: preset?.amountCents ? centsText(preset.amountCents) : "" });
  // How the store is paying: nothing is chosen until the store taps Cash or Cheque (a signed record can't be fixed later).
  let method = preset?.method || null;
  const chq = h("input", { type: "text", id: "pf-cheque", class: "big-input", maxlength: "40", autocomplete: "off", inputmode: "text", value: preset?.chequeNo || "" });
  const chqField = field("Cheque number", chq);
  const pick = (m) => h("button", { type: "button", class: "method-btn", id: `pf-method-${m}`, role: "radio", "aria-checked": "false", onclick: () => choose(m) },
    h("span", { class: "method-ico", "aria-hidden": "true" }, m === "cash" ? "💵" : "🧾"), m === "cash" ? "Cash" : "Cheque");
  const cashBtn = pick("cash"), chequeBtn = pick("cheque");
  const amountLabel = h("span", { class: "field-label" }, "Amount paid");
  const choose = (m) => {
    method = m;
    for (const [b, k] of [[cashBtn, "cash"], [chequeBtn, "cheque"]]) { b.classList.toggle("on", m === k); b.setAttribute("aria-checked", String(m === k)); }
    chqField.hidden = m !== "cheque";
    amountLabel.textContent = m === "cheque" ? "Amount of the cheque" : m === "cash" ? "Amount paid in cash" : "Amount paid";
    err.hidden = true;
    if (m === "cheque" && !tidy(chq.value)) chq.focus();
  };
  const err = h("p", { class: "error pf-error", role: "alert", hidden: true });
  const next = () => {
    const cents = toCents(amount.value);
    const fail = (t, el) => { err.textContent = t; err.hidden = false; el?.focus(); };
    if (!date.value) return fail("Choose the date.", date);
    if (date.value > todayISO()) return fail("The date can't be in the future.", date);
    if (!tidy(inv.value)) return fail("Type the invoice number.", inv);
    if (!method) return fail("Tap Cash or Cheque: how are you paying?", cashBtn);
    if (method === "cheque" && !tidy(chq.value)) return fail("Type the cheque number.", chq);
    if (!cents) return fail("Type the amount paid, like 250 or 1,250.50.", amount);
    state.draft = { supplierId: s.id, supplierName: s.name, date: date.value, invoiceNo: tidy(inv.value), amountCents: cents, fromMarlon,
      method, chequeNo: method === "cheque" ? tidy(chq.value) : "" };
    go("#/sign");
  };
  screen(header(), h("main", { class: "wrap" },
    h("a", { class: "back", href: "#/" }, "‹ Suppliers"),
    h("h1", { class: "title" }, `Pay ${s.name}`),
    fromMarlon ? h("p", { class: "note from-marlon" }, h("strong", {}, "From Marlon: "), `invoice ${preset.invoiceNo} from ${fromMarlon.seller}, total ${money(fromMarlon.totalCents)}. Check the amount you're paying, then hand over to sign.`) : null,
    h("form", { class: "card form", onsubmit: (e) => { e.preventDefault(); next(); } },
      field("Date", date), field("Invoice number", inv),
      h("div", { class: "field" }, h("span", { class: "field-label", id: "pf-method-label" }, "Paying with"),
        h("div", { class: "method-pick", role: "radiogroup", "aria-labelledby": "pf-method-label" }, cashBtn, chequeBtn)),
      chqField, h("label", { class: "field" }, amountLabel, amount), err,
      h("button", { type: "submit", class: "btn btn-primary btn-xl", id: "pf-next" }, "Next: supplier signs ›"))));
  chqField.hidden = true;
  if (method) choose(method);
  (fromMarlon ? amount : inv).focus();
}

function signScreen() {
  const d = state.draft;
  if (!d) return go("#/");
  const canvas = h("canvas", { id: "sign-canvas", class: "sign-canvas", role: "img", "aria-label": "Signature box: the supplier signs here with a finger" });
  const doneBtn = h("button", { type: "button", class: "btn btn-primary btn-xl", id: "sign-done", disabled: true }, "Done");
  screen(h("main", { class: "sign-screen" },
    h("p", { class: "sign-kicker" }, "Please read and sign"),
    h("h1", {}, money(d.amountCents)),
    h("p", { class: "sign-what" }, `I, ${d.supplierName}, received this ${d.method === "cheque" ? `payment by cheque no. ${d.chequeNo}` : "cash payment"} for invoice ${d.invoiceNo}, dated ${prettyDate(d.date)}, from ${state.lic.storeName}.`),
    h("div", { class: "sign-pad" }, canvas, h("span", { class: "sign-x", "aria-hidden": "true" }, "×  Sign here")),
    h("div", { class: "row" },
      h("button", { type: "button", class: "btn", id: "sign-clear", onclick: () => { pad.clear(); doneBtn.disabled = true; } }, "Clear"),
      h("button", { type: "button", class: "btn btn-ghost", id: "sign-cancel", onclick: () => history.back() }, "Back")),
    doneBtn,
    h("p", { class: "sign-foot" }, "Once signed, this record is locked: it can't be changed or deleted.")));
  const pad = new SignaturePad(canvas, { onChange: () => { doneBtn.disabled = pad.isEmpty(); } });
  doneBtn.addEventListener("click", async () => {
    if (pad.isEmpty()) return;
    doneBtn.disabled = true;
    try {
      const rec = await payouts.create({ id: uid("po_"), supplierId: d.supplierId, supplierName: d.supplierName, date: d.date, invoiceNo: d.invoiceNo, amountCents: d.amountCents, method: d.method, chequeNo: d.chequeNo,
        staffName: state.lic.paidBy || "Store pay device", signedAt: new Date().toISOString(), signature: pad.toDataURL(), fromMarlon: d.fromMarlon });
      state.draft = null;
      if (navigator.vibrate) navigator.vibrate(30);
      refreshPill();
      syncNow().finally(refreshPill);
      history.replaceState(null, "", `#/done/${rec.id}`);
      route();
    } catch (e) { doneBtn.disabled = false; toast(e.message || "Couldn't save. Please try again."); }
  });
}

async function doneScreen(id) {
  const p = await payouts.get(id);
  if (!p) return go("#/");
  screen(header(), h("main", { class: "wrap" },
    h("div", { class: "done-tick", "aria-hidden": "true" }, "✓"),
    h("h1", { class: "title center" }, "Saved and locked"),
    h("p", { class: "center muted" }, navigator.onLine === false ? "Saved on this device. It sends itself when there's signal." : "Saved. It's the store's proof that the supplier was paid."),
    recordCard(p, await notesFor(p.id)),
    h("button", { type: "button", class: "btn btn-primary btn-xl", id: "done-back", onclick: () => go("#/") }, "Back to suppliers")));
}

// ── Records ─────────────────────────────────────────────────────────────────────────────────────────────────────
const notesFor = async (id) => (await notes.all()).filter((n) => n.payoutId === id);
function recordCard(p, ns = []) {
  return h("article", { class: "card rec-card", dataset: { id: p.id } },
    h("div", { class: "rec-top" }, h("strong", {}, p.supplierName), h("strong", { class: "num rec-amt" }, money(p.amountCents))),
    h("dl", { class: "rec-dl" },
      h("dt", {}, "Invoice"), h("dd", {}, p.invoiceNo || "—"),
      h("dt", {}, "Paid with"), h("dd", { class: "rec-method" }, methodText(p)),
      h("dt", {}, "Date"), h("dd", {}, prettyDate(p.date)),
      h("dt", {}, "Signed"), h("dd", {}, `${prettyDate(p.signedAt.slice(0, 10))}, ${timeText(p.signedAt)}`),
      h("dt", {}, "Paid by"), h("dd", {}, p.staffName || "—"),
      p.fromMarlon ? [h("dt", {}, "From Marlon"), h("dd", {}, `${p.fromMarlon.seller}, invoice total ${money(p.fromMarlon.totalCents)}`)] : null,
      h("dt", {}, "Status"), h("dd", { class: "rec-status" }, p.synced ? "Saved to the store ✓" : p.rejected ? `Refused by the server (${p.rejected}). Kept on this device.` : "Waiting to send (kept on this device)")),
    h("figure", { class: "rec-sig" }, p.signature ? h("img", { src: p.signature, alt: `Signature of ${p.supplierName}` }) : h("p", { class: "muted sig-loading" }, "Loading the signature…"),
      h("figcaption", {}, `Signed by ${p.supplierName}`)),
    h("p", { class: "rec-lock" }, "🔒 Locked: this record can't be changed or deleted."),
    ns.length ? h("div", { class: "rec-notes" }, h("h3", {}, "Correction notes"), ns.map((n) => h("p", { class: "rec-note" }, h("strong", {}, `${prettyDate(n.createdAt.slice(0, 10))}: `), n.text, n.synced ? null : h("small", {}, " (waiting to send)")))) : null);
}

async function recordsScreen() {
  const all = await payouts.all();
  const q = h("input", { type: "search", id: "rec-search", class: "big-input", placeholder: "Supplier, invoice, cheque number or date", autocomplete: "off", "aria-label": "Search records" });
  const list = h("ul", { class: "rec-list", id: "rec-list" });
  const draw = () => {
    const t = nameKey(q.value);
    const shown = all.filter((p) => !t || nameKey(p.supplierName).includes(t) || nameKey(p.invoiceNo).includes(t) || (isCheque(p) && nameKey(p.chequeNo).includes(t)) || p.date.includes(t) || nameKey(prettyDate(p.date)).includes(t));
    put(list, shown.length ? shown.map(recRow) : h("li", { class: "empty" }, all.length ? "No records match." : "No records yet."));
  };
  q.addEventListener("input", draw);
  draw();
  screen(header(), h("main", { class: "wrap" }, h("h1", { class: "title" }, "All records"), q, list));
}

async function recordScreen(id) {
  const p = await payouts.get(id);
  if (!p) return go("#/records");
  const owner = isBoss();
  const ns = await notesFor(id);
  const noteIn = h("textarea", { id: "note-text", rows: "3", maxlength: "500", placeholder: "e.g. Supplier says the invoice number is 1043, not 1034." });
  const err = h("p", { class: "error", role: "alert", hidden: true });
  screen(header(), h("main", { class: "wrap" },
    h("a", { class: "back", href: "#/records" }, "‹ Records"),
    recordCard(p, ns),
    owner ? h("section", { class: "card form" }, h("h2", {}, "Add a correction note"),
      h("p", { class: "muted" }, "The record itself never changes. A note is added under it with today's date, and can't be removed."), noteIn, err,
      h("button", { type: "button", class: "btn btn-primary", id: "note-add", onclick: async () => {
        const t = noteIn.value.trim();
        if (!t) { err.textContent = "Type the note first."; err.hidden = false; return; }
        if (!(await confirmSheet("Add this note?", "It's dated today and can't be changed or removed.", "Add note"))) return;
        await notes.add(p.id, t);
        syncNow().finally(refreshPill);
        toast("Correction note added");
        route();
      } }, "Add note")) : null));
  if (!p.signature && owner) {
    try {
      const res = await fetch("/api/signatures", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: state.lic.key, device: state.lic.device, ids: [p.id] }) });
      const sig = (await res.json()).signatures?.[p.id];
      if (sig) { await payouts.cacheSignature(p.id, sig); const fig = app.querySelector(".rec-sig"); fig?.querySelector(".sig-loading")?.replaceWith(h("img", { src: sig, alt: `Signature of ${p.supplierName}` })); }
    } catch { app.querySelector(".sig-loading") && (app.querySelector(".sig-loading").textContent = "The signature shows when you're online."); }
  }
}

// ── From Marlon: the rep's invoice, filled in ───────────────────────────────────────────────────────────────────
async function fromMarlon(q) {
  const seller = tidy(q.get("s")).slice(0, 120), number = tidy(q.get("n")).slice(0, 60), totalCents = toCents(q.get("t")), date = /^\d{4}-\d{2}-\d{2}$/.test(q.get("d") || "") ? q.get("d") : todayISO();
  if (!seller || !number || !totalCents) { toast("That Marlon invoice link is incomplete. Enter the invoice by hand."); return go("#/"); }
  let sup = (await suppliers.all()).find((s) => nameKey(s.name) === nameKey(seller));
  if (!sup) { sup = await suppliers.save({ id: uid("su_"), name: seller, phone: tidy(q.get("p")).slice(0, 40), notes: "Added from a Marlon invoice", archived: false }); syncNow(); }
  else if (sup.archived) sup = await suppliers.save({ ...sup, archived: false });
  history.replaceState(null, "", `#/pay/${sup.id}`);
  payForm(sup.id, { invoiceNo: number, amountCents: totalCents, date: date > todayISO() ? todayISO() : date, fromMarlon: { seller, totalCents } });
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
start().catch((e) => { console.error(e); gate("Something went wrong", "Reload the page. Records saved on this device are kept."); });

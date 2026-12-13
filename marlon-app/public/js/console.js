/**
 * The maker's console (/console): buyers and their personal links (devices, amount paid, switch off), the money
 * collected, and anonymous counts of how the app is used. The first visit sets the passcode;
 * after that it asks for it (5 wrong tries per 15 minutes). The session lasts 12 hours, in this tab only.
 */
import { MAX_REPS, TIER_LABELS, cleanEmail, cleanPhone, cleanReps, dueDayText, longDate, noticeLines, noticeText, proPrice, tierFor, waDigits } from "./pricing.js";
import { canvasToPdfBlob } from "./pdf.js";

const root = document.getElementById("console");
const TOKEN = "marlon.console";
const getToken = () => { try { return sessionStorage.getItem(TOKEN) || ""; } catch { return ""; } };
let consoleDirty = false; // something typed on screen since it was last drawn (pull-to-refresh asks before losing it)
const setToken = (t) => { try { if (t) sessionStorage.setItem(TOKEN, t); else sessionStorage.removeItem(TOKEN); } catch { /* fine */ } };
const NS = "http://www.w3.org/2000/svg";
const fmt = (n) => Number(n || 0).toLocaleString("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayText = (iso, withDow = true) => { const d = new Date(`${iso}T12:00:00Z`); return `${withDow ? DAYS[d.getUTCDay()] + " " : ""}${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };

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
const svg = (tag, attrs = {}) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); return n; };

async function api(path, { method = "GET", body, auth = false } = {}) {
  const headers = { "content-type": "application/json" };
  if (auth) headers.Authorization = `Bearer ${getToken()}`;
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { ok: res.ok, status: res.status, data: data || {} };
}

const intro = () => [...root.children].slice(0, 1);

function show(...nodes) { root.replaceChildren(...intro(), ...nodes); }

// ── Passcode ─────────────────────────────────────────────────────────────

function gate(claimed, message = "") {
  const pass = el("input", { type: "password", autocomplete: claimed ? "current-password" : "new-password", minlength: "8", required: true, id: "con-pass" });
  const again = claimed ? null : el("input", { type: "password", autocomplete: "new-password", minlength: "8", required: true, id: "con-pass2" });
  const error = el("p", { class: "con-error", role: "alert", hidden: !message }, message);
  const submit = el("button", { type: "submit", class: "btn btn-primary" }, claimed ? "Open the console" : "Set passcode and open");
  const form = el("form", { class: "card con-card con-gate", onsubmit: async (e) => {
    e.preventDefault();
    error.hidden = true;
    if (pass.value.length < 8) { error.textContent = "The passcode needs at least 8 characters."; error.hidden = false; return; }
    if (!claimed && pass.value !== again.value) { error.textContent = "The two passcodes don't match."; error.hidden = false; return; }
    submit.disabled = true;
    const r = await api(claimed ? "/api/console/login" : "/api/console/claim", { method: "POST", body: { passcode: pass.value } }).catch(() => ({ ok: false, data: { error: "No connection. Try again when you're online." } }));
    submit.disabled = false;
    if (r.ok && r.data.token) { setToken(r.data.token); load(); return; }
    if (r.status === 409) { gate(true, r.data.error); return; }
    error.textContent = r.data.error || "That didn't work. Please try again.";
    error.hidden = false;
  } },
  el("p", { class: "con-note" }, claimed
    ? "Enter your console passcode."
    : "First time here: choose a passcode for your console (at least 8 characters). Only someone with this passcode can open it — keep it to yourself."),
  claimed ? el("p", { class: "con-note" }, "Forgot it, or it asks for a passcode you never set? Whoever deploys the app can reset it (CONSOLE_GENERATION in wrangler.toml); the counts are kept.") : null,
  el("label", {}, "Passcode", pass),
  again ? el("label", {}, "Type it again", again) : null,
  error, submit);
  show(form);
  pass.focus();
}

// ── Numbers ──────────────────────────────────────────────────────────────

function tile(label, value, sub = "", shown = null) {
  return el("div", { class: "card con-tile" }, el("p", { class: "con-tile-label" }, label), el("p", { class: "con-tile-value num" }, shown ?? fmt(value)), sub ? el("p", { class: "con-tile-sub" }, sub) : null);
}

/** Charts on screen, redrawn when the screen size changes (so text stays its real size on any phone). */
const charts = new Set();
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { for (const c of charts) c.draw(); }, 150);
});
// Finger: a tap on a bar keeps its number showing; a tap anywhere else hides it.
document.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") for (const c of charts) if (!c.box.contains(e.target)) c.hide(); });

/** A 30-day column chart for one series, with a pointer/tap/focus tooltip and a table view. */
function chart(id, title, days, key, unit) {
  const box = el("div", { class: "con-chart" });
  const tip = el("div", { class: "con-tip", hidden: true });
  const max = Math.max(1, ...days.map((d) => d[key]));
  const step = max <= 5 ? 1 : max <= 10 ? 2 : Math.ceil(max / 4 / 5) * 5;
  const top = Math.ceil(max / step) * step;
  const hide = () => { tip.hidden = true; for (const b of box.querySelectorAll(".bar.is-hover")) b.classList.remove("is-hover"); };

  function draw() {
    if (!box.isConnected) { charts.delete(entry); return; }
    // One drawing unit = one screen pixel, so the labels are a readable 11px on a phone and on a computer.
    const W = Math.max(280, Math.round(box.clientWidth || 600)), H = 190, padL = 30, padB = 22, padT = 10, n = days.length;
    const band = (W - padL) / n, bw = Math.max(2, Math.min(24, band - 2));
    const y = (v) => padT + (H - padT - padB) * (1 - v / top);
    const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": `${title}: last 30 days, highest ${fmt(max)} on one day` });
    for (let v = 0; v <= top; v += step) {
      s.append(svg("line", { class: "grid", x1: padL, x2: W, y1: y(v), y2: y(v) }));
      const t = svg("text", { x: padL - 6, y: y(v) + 4, "text-anchor": "end" }); t.textContent = fmt(v); s.append(t);
    }
    days.forEach((d, i) => {
      const x = padL + i * band + (band - bw) / 2, v = d[key], yy = y(v), h = Math.max(0, H - padB - yy), r = Math.min(4, h, bw / 2);
      const path = v > 0
        ? `M${x},${H - padB} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + bw - r} Q${x + bw},${yy} ${x + bw},${yy + r} V${H - padB} Z`
        : `M${x},${H - padB - 1} H${x + bw}`;
      const bar = svg("path", { class: "bar", d: path, tabindex: "0", "aria-label": `${dayText(d.day)}: ${fmt(v)} ${unit}` });
      if (v === 0) { bar.setAttribute("stroke", "var(--chart-grid)"); bar.setAttribute("stroke-width", "2"); }
      const hit = svg("rect", { x: padL + i * band, y: padT, width: band, height: H - padT - padB, fill: "transparent" });
      const showTip = () => {
        hide();
        bar.classList.add("is-hover");
        tip.replaceChildren(el("strong", {}, fmt(v)), ` ${unit} · ${dayText(d.day)}`);
        tip.hidden = false;
        const k = s.getBoundingClientRect().width / W || 1;
        tip.style.left = `${Math.min(Math.max((x + bw / 2) * k, 70), W * k - 70)}px`; // kept inside the card at the edges
        tip.style.top = `${Math.min(yy, H - padB - 2) * k}px`;
      };
      // Mouse: shows while pointing. Finger: shows on the tap and stays after the finger lifts.
      for (const t of [hit, bar]) {
        t.addEventListener("pointerenter", (e) => { if (e.pointerType !== "touch") showTip(); });
        t.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") hide(); });
        t.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") showTip(); });
      }
      bar.addEventListener("focus", showTip);
      bar.addEventListener("blur", hide);
      s.append(bar, hit);
      if ((n - 1 - i) % 7 === 0) { // a date under today's bar and every 7 days back
        const t = svg("text", { x: x + bw / 2, y: H - 6, "text-anchor": "middle" }); t.textContent = dayText(d.day, false); s.append(t);
      }
    });
    box.replaceChildren(s, tip);
  }
  const entry = { box, draw, hide };
  charts.add(entry);

  const table = el("table", { class: "con-table", hidden: true },
    el("thead", {}, el("tr", {}, el("th", {}, "Day"), el("th", {}, unit[0].toUpperCase() + unit.slice(1)))),
    el("tbody", {}, [...days].reverse().map((d) => el("tr", {}, el("td", {}, dayText(d.day)), el("td", { class: "num" }, fmt(d[key]))))));
  const toggle = el("button", { type: "button", class: "link-btn", "aria-expanded": "false", onclick: () => {
    table.hidden = !table.hidden;
    toggle.setAttribute("aria-expanded", String(!table.hidden));
    toggle.textContent = table.hidden ? "Show as a table" : "Hide the table";
  } }, "Show as a table");
  return el("section", { class: "card con-card", "aria-labelledby": id },
    el("div", { class: "con-chart-head" }, el("h2", { id }, title), toggle), box, table);
}

// ── Buyers and their personal links ─────────────────────────────────────

const money = (cents) => (Number(cents || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const dateText = (iso) => { const d = new Date(iso); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
const linkFor = (id) => `${location.origin}/?k=${id}`;

async function copyText(text, button) {
  try { await navigator.clipboard.writeText(text); } catch {
    const t = el("textarea", {}, text); document.body.append(t); t.select(); try { document.execCommand("copy"); } catch { /* fine */ } t.remove();
  }
  const was = button.textContent; button.textContent = "Copied"; setTimeout(() => { button.textContent = was; }, 1500);
}

function linkBox(link) {
  const input = el("input", { type: "text", readonly: true, value: link, class: "con-link", "aria-label": "Personal link", onfocus: (e) => e.target.select() });
  const copy = el("button", { type: "button", class: "btn con-copy", onclick: (e) => copyText(link, e.currentTarget) }, "Copy link");
  const share = navigator.share ? el("button", { type: "button", class: "btn btn-ghost", onclick: () => navigator.share({ title: "Marlon", text: "Your personal Marlon link", url: link }).catch(() => {}) }, "Share") : null;
  return el("div", { class: "con-linkbox" }, input, el("div", { class: "con-actions" }, copy, share));
}

/** "New buyer link": name, how many devices (1, 2, 3 or another number) and how much was paid — all needed. */
function newBuyerForm(onCreated) {
  const name = el("input", { type: "text", id: "con-buyer-name", maxlength: "80", autocomplete: "off", autocapitalize: "words", required: true });
  const kinds = [["solo", "Solo", "one business"], ["team", "Team", "a boss and sales reps"]].map(([v, label, sub]) => el("label", { class: "con-chip con-kind" },
    el("input", { type: "radio", name: "con-kind", value: v, checked: v === "solo" }), el("span", {}, label, el("small", {}, ` · ${sub}`))));
  const kind = () => kinds.map((c) => c.querySelector("input")).find((i) => i.checked)?.value || "solo";
  const devicesLegend = el("legend", {}, "How many devices is it for?");
  const choices = ["1", "2", "3", "other"].map((v) => el("label", { class: "con-chip" },
    el("input", { type: "radio", name: "con-devices", value: v }), el("span", {}, v === "other" ? "Another number" : v)));
  const other = el("input", { type: "number", id: "con-devices-other", min: "1", max: "1000", step: "1", inputmode: "numeric", placeholder: "How many?", hidden: true, "aria-label": "Number of devices" });
  const amount = el("input", { type: "text", id: "con-amount", inputmode: "decimal", autocomplete: "off", placeholder: "0.00", required: true });
  const phone = el("input", { type: "tel", id: "con-phone", autocomplete: "off", maxlength: "40", placeholder: "+1 876 555 0123" });
  const email = el("input", { type: "email", id: "con-email", autocomplete: "off", maxlength: "120", placeholder: "name@example.com" });
  const error = el("p", { class: "con-error", role: "alert", hidden: true });
  const tierHint = el("p", { class: "con-note con-tier-hint", hidden: true });
  const submit = el("button", { type: "submit", class: "btn btn-primary", disabled: true }, "Create link");
  const picked = () => choices.map((c) => c.querySelector("input")).find((i) => i.checked)?.value || "";
  const devices = () => { const v = picked(); if (v === "other") { const n = Number(other.value); return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : null; } return v ? Number(v) : null; };
  const paid = () => { const t = amount.value.replace(/[$,\s]/g, ""); return /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : null; };
  const update = () => {
    devicesLegend.textContent = kind() === "team" ? "How many sales reps (rep phones)?" : "How many devices is it for?";
    other.hidden = picked() !== "other";
    other.disabled = other.hidden; // a number left in it doesn't count (or block the form) once another choice is picked
    const n = devices(), t = n ? tierFor(n) : null;
    tierHint.hidden = !(kind() === "team" && t);
    if (t) tierHint.textContent = t.pct ? `Team discount for ${n} reps: ${t.pct}% (${t.label}).` : `Team discount for ${n} rep${n === 1 ? "" : "s"}: none (${t.label}).`;
    submit.disabled = !(name.value.trim() && devices() !== null && paid() !== null);
  };
  const form = el("form", { class: "card con-card con-new", "aria-labelledby": "con-h-new", novalidate: true, oninput: update, onchange: update, onsubmit: async (e) => {
    e.preventDefault();
    update();
    if (submit.disabled) return;
    submit.disabled = true;
    error.hidden = true;
    const bad = cleanPhone(phone.value).error || cleanEmail(email.value).error;
    if (bad) { error.textContent = bad; error.hidden = false; update(); return; }
    const r = await api("/api/console/buyers", { method: "POST", auth: true, body: { name: name.value.trim(), devices: devices(), amount: paid(), kind: kind(), phone: phone.value, email: email.value } }).catch(() => ({ ok: false, data: { error: "No connection. Try again when you're online." } }));
    if (r.status === 401) { setToken(""); start(); return; }
    if (!r.ok) { error.textContent = r.data.error || "That didn't work. Please try again."; error.hidden = false; update(); return; }
    onCreated(r.data);
  } },
  el("h2", { id: "con-h-new" }, "New buyer link"),
  el("fieldset", { class: "con-field" }, el("legend", {}, "Solo or Team?"), el("div", { class: "con-chips" }, kinds)),
  el("label", { class: "con-field" }, "Buyer's name (for a team: the company)", name),
  el("fieldset", { class: "con-field con-devices" }, devicesLegend, el("div", { class: "con-chips" }, choices), other, tierHint),
  el("label", { class: "con-field" }, "How much did they pay?", el("span", { class: "con-money" }, el("span", { "aria-hidden": "true" }, "$"), amount)),
  el("label", { class: "con-field" }, el("span", {}, "Their phone ", el("small", {}, "(optional, with country code, for WhatsApp)")), phone),
  el("label", { class: "con-field" }, el("span", {}, "Their email ", el("small", {}, "(optional)")), email),
  el("p", { class: "con-note" }, "The link works on the first phones that open it, up to this number. Any other phone is blocked and told to contact you. A team also gets a boss link for the boss's phone."),
  error, submit);
  return form;
}

const bossLinkFor = (key) => `${location.origin}/boss?b=${key}`;

/** "Delete": removes a buyer or team completely (after "Are you sure?"); its links stop working. */
function deleteButton(b, refresh) {
  const team = b.kind === "team";
  return el("button", { type: "button", class: "btn btn-ghost con-danger con-delete", onclick: async () => {
    const what = team
      ? `the team ${b.name}: its boss link, all ${b.devices} rep links, every phone and all ${b.invoices} invoice${b.invoices === 1 ? "" : "s"} sent to the boss`
      : `${b.name}: its link and every phone on it`;
    if (!confirm(`Are you sure?\n\nDelete ${what}.\n\nThe links stop working and any phone using them is blocked the next time it's online. ${money(b.amountCents)} comes off Money collected. This can't be undone.`)) return;
    const r = await api("/api/console/delete-buyer", { method: "POST", auth: true, body: { id: b.id } }).catch(() => ({ ok: false, data: {} }));
    if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
    refresh();
  } }, team ? "Delete team" : "Delete buyer");
}

/** Every rep link as one numbered message (plus the boss link), ready to send to the boss. */
function allRepLinks(company, links, bossLink) {
  const text = `Marlon for ${company}\n\nBoss link (for the boss only):\n${bossLink}\n\nRep links — one per rep, each works on one phone only:\n${links.map((l, i) => `Rep ${i + 1}: ${l}`).join("\n")}`;
  const copy = el("button", { type: "button", class: "btn btn-primary con-copy-all", onclick: (e) => copyText(text, e.currentTarget) }, `Copy all ${links.length} rep links + boss link`);
  const share = navigator.share ? el("button", { type: "button", class: "btn btn-ghost", onclick: () => navigator.share({ title: `Marlon for ${company}`, text }).catch(() => {}) }, "Share") : null;
  return el("div", { class: "con-replinks" },
    el("div", { class: "con-actions" }, copy, share),
    el("ol", { class: "con-replist" }, links.map((l, i) => el("li", { class: "con-rep-link" }, el("span", {}, `Rep ${i + 1}`), linkBox(l)))));
}

/** A team's reps: one row per rep link, with the phone that took it (if any). */
function slotList(b, refresh) {
  return el("ul", { class: "con-phones con-slots" }, b.slots.map((slot) => {
    const d = slot.phone;
    const link = `${location.origin}/?k=${slot.key}`;
    const copy = el("button", { type: "button", class: "btn btn-ghost", onclick: (e) => copyText(link, e.currentTarget) }, "Copy link");
    const replace = el("button", { type: "button", class: "btn btn-ghost con-danger", onclick: async () => {
      if (!confirm(`Replace rep ${slot.n}'s link? The old link stops working at once${d ? " and the phone on it is switched off" : ""}. Then send the new link to the rep.`)) return;
      const r = await api("/api/console/replace-rep-link", { method: "POST", auth: true, body: { id: b.id, n: slot.n } }).catch(() => ({ ok: false, data: {} }));
      if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
      refresh();
    } }, "Replace link");
    const toggle = d ? el("button", { type: "button", class: d.off ? "btn" : "btn btn-ghost con-danger", onclick: async () => {
      if (!d.off && !confirm(`Switch off ${d.repName || `rep ${slot.n}`}'s phone? It stops working the next time it's online.`)) return;
      const r = await api("/api/console/device-off", { method: "POST", auth: true, body: { id: b.id, device: d.device, off: !d.off } }).catch(() => ({ ok: false, data: {} }));
      if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
      refresh();
    } }, d.off ? "Switch on" : "Switch off") : null;
    return el("li", { class: d?.off ? "con-phone con-slot is-off" : "con-phone con-slot", "data-n": slot.n },
      el("div", {}, el("strong", {}, `Rep ${slot.n}${d ? ` · ${d.repName || slot.name || "no name yet"} · ${d.label || "Device"}` : slot.name ? ` · ${slot.name}` : ""}`),
        el("span", { class: "con-phone-meta" }, d ? `${d.off ? "Switched off" : "Active"} · since ${dateText(d.firstAt)} · last seen ${dateText(d.lastAt)}` : slot.name ? "Added by the boss · link not opened yet" : "Link not opened yet")),
      el("div", { class: "con-slot-actions" }, toggle, copy, replace));
  }));
}

function phoneList(b, list, refresh, { boss = false } = {}) {
  if (!list.length) return el("p", { class: "con-note" }, boss ? "The boss hasn't opened the boss link yet." : "No phone has opened this link yet.");
  return el("ul", { class: "con-phones" }, list.map((d, i) => el("li", { class: d.off ? "con-phone is-off" : "con-phone" },
    el("div", {}, el("strong", {}, `${i + 1}. ${boss ? "Boss · " : d.repName ? `${d.repName} · ` : ""}${d.label || "Device"}`),
      el("span", { class: "con-phone-meta" }, `${d.off ? "Switched off" : "Active"} · since ${dateText(d.firstAt)} · last seen ${dateText(d.lastAt)}`)),
    el("button", { type: "button", class: d.off ? "btn" : "btn btn-ghost con-danger", onclick: async () => {
      const who = boss ? `${b.name}'s boss phone` : d.repName ? `${d.repName}'s phone` : `${b.name}'s ${d.label || "device"}`;
      if (!d.off && !confirm(`Switch off ${who}? It stops working the next time it's online${boss ? "" : ", and frees a place for another phone"}.`)) return;
      const r = await api("/api/console/device-off", { method: "POST", auth: true, body: { id: b.id, device: d.device, off: !d.off } }).catch(() => ({ ok: false, data: {} }));
      if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
      refresh();
    } }, d.off ? "Switch on" : "Switch off"))));
}

// ── Pro payment notices: shown to the maker only; sent to the customer only by tapping WhatsApp, PDF or email ──

const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const withTerms = (n) => ({ ...n, termsUrl: `${location.origin}/pro-terms` });
const subjectFor = (n) => `Marlon Pro: your monthly payment (${n.company})`;

/** The company's saved payment notices, newest first, each with "Send again"; and a new one at today's price. */
function noticesList(b, refresh) {
  const list = b.notices || [];
  const make = el("button", { type: "button", class: "btn btn-ghost con-notice-new", onclick: async () => {
    const r = await api("/api/console/pro-notice", { method: "POST", auth: true, body: { id: b.id, startDate: localToday() } }).catch(() => ({ ok: false, data: {} }));
    if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
    showNotice(r.data.notice, b);
    refresh();
  } }, "New payment notice at today's price");
  return el("details", { class: "con-notices", open: list.length ? null : true },
    el("summary", {}, `Payment notices (${list.length})`),
    list.length ? el("ul", { class: "con-notice-list" }, list.map((n) => el("li", {},
      el("div", {}, el("strong", { class: "num" }, money(n.price.netCents)), el("span", { class: "con-phone-meta" }, `a month · starts ${longDate(n.startDate)} · made ${dateText(n.created)}`)),
      el("button", { type: "button", class: "btn con-notice-again", onclick: () => showNotice(n, b) }, "Send again")))) : el("p", { class: "con-note" }, "None yet."),
    make);
}

/** The pop-up (this console only): the message, the breakdown, and buttons to send it by WhatsApp, as a PDF or by email. */
function showNotice(notice, buyer = {}) {
  const n = withTerms(notice);
  const to = { phone: buyer.phone || "", email: buyer.email || "" }; // the company's current details fill in WhatsApp and email
  const text = noticeText(n);
  const p = n.price;
  const dlg = el("dialog", { class: "con-notice", "aria-labelledby": "con-notice-title" });
  const close = () => { dlg.close(); dlg.remove(); };
  const status = el("p", { class: "con-note con-notice-status", role: "status" });
  const wa = el("a", { class: "btn btn-primary con-send-wa", href: `https://wa.me/${waDigits(to.phone)}?text=${encodeURIComponent(text)}`, target: "_blank", rel: "noopener" }, to.phone ? `Send by WhatsApp to ${to.phone}` : "Send by WhatsApp");
  const mail = el("a", { class: "btn con-send-email", href: `mailto:${encodeURIComponent(to.email).replace(/%40/g, "@")}?subject=${encodeURIComponent(subjectFor(n))}&body=${encodeURIComponent(text)}` }, to.email ? `Send by email to ${to.email}` : "Send by email");
  const toLine = el("p", { class: "con-notice-to" },
    to.phone || to.email ? ["To: ", [to.phone, to.email].filter(Boolean).join(" · ")] : "No phone or email saved for this company: WhatsApp and email will ask who to send it to. Add them under “Contact” on its card.");
  const pdf = el("button", { type: "button", class: "btn con-send-pdf", onclick: async () => {
    pdf.disabled = true;
    try { const r = await sharePdf(n); status.textContent = r === "shared" ? "PDF shared." : r === "cancelled" ? "" : "PDF saved to your downloads. Attach it to a message to the customer."; }
    catch (e) { console.error(e); status.textContent = "Couldn't make the PDF. Please try again."; }
    pdf.disabled = false;
  } }, "Send as PDF");
  const copy = el("button", { type: "button", class: "btn btn-ghost con-notice-copy", onclick: (e) => copyText(text, e.currentTarget) }, "Copy text");
  dlg.append(
    el("div", { class: "con-notice-head" }, el("p", { class: "con-notice-kicker" }, "Payment notice · only you see this"), el("h2", { id: "con-notice-title" }, n.company)),
    el("div", { class: "con-notice-body" },
      el("p", { class: "con-notice-lead" }, `${n.company}: your monthly payment for Marlon Pro (owner dashboard plus ${p.reps} rep${p.reps === 1 ? "" : "s"}) is `, el("strong", {}, money(p.netCents)),
        `. Payment starts on ${longDate(n.startDate)} and is due on ${dueDayText(n.startDate)}.`),
      el("table", { class: "con-notice-table" },
        el("tbody", {}, noticeLines(n).map(([a, v]) => el("tr", {}, el("td", {}, a), el("td", { class: "num" }, v)))),
        el("tfoot", {}, el("tr", {}, el("th", {}, "Monthly total"), el("td", { class: "num" }, money(p.netCents))))),
      el("p", { class: "con-note" }, `Nothing is sent until you tap a button. ${to.phone && to.email ? "WhatsApp and email open with the customer and the message filled in." : "WhatsApp and email open with the message ready" + (to.phone || to.email ? "; the customer is filled in where saved." : ": choose the customer there.")}`),
      toLine,
      el("div", { class: "con-notice-actions" }, wa, pdf, mail, copy),
      status),
    el("button", { type: "button", class: "btn btn-ghost con-notice-close", onclick: close }, "Close"));
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

/** One letter page: the company, the monthly payment, the breakdown, the start and due date. */
async function sharePdf(n) {
  const W = 1275, H = 1650, m = 100, c = document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
  const SANS = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif';
  const t = (str, size, px, py, { weight = 400, align = "left", color = "#111" } = {}) => { x.font = `${weight} ${size}px ${SANS}`; x.fillStyle = color; x.textAlign = align; x.fillText(String(str), px, py); };
  const wrap = (str, size, maxW, weight = 400) => { x.font = `${weight} ${size}px ${SANS}`; const out = []; let line = ""; for (const w of str.split(" ")) { const tryL = line ? `${line} ${w}` : w; if (x.measureText(tryL).width > maxW && line) { out.push(line); line = w; } else line = tryL; } if (line) out.push(line); return out; };
  const p = n.price;
  x.fillStyle = "#0f1411"; x.fillRect(0, 0, W, 150);
  t("Marlon Pro", 46, m, 95, { weight: 800, color: "#f3efe4" });
  t("PAYMENT NOTICE", 22, W - m, 92, { weight: 800, color: "#6cc495", align: "right" });
  let y = 240;
  t(n.company, 42, m, y, { weight: 800 }); y += 70;
  for (const l of wrap(`Your monthly payment for Marlon Pro (owner dashboard plus ${p.reps} rep${p.reps === 1 ? "" : "s"}) is ${money(p.netCents)}.`, 30, W - 2 * m)) { t(l, 30, m, y); y += 44; }
  for (const l of wrap(`Payment starts on ${longDate(n.startDate)} and is due on ${dueDayText(n.startDate)}.`, 30, W - 2 * m)) { t(l, 30, m, y); y += 44; }
  y += 40;
  x.fillStyle = "#f1f1f1"; x.fillRect(m, y, W - 2 * m, 56);
  t("PRICE BREAKDOWN", 20, m + 16, y + 37, { weight: 700, color: "#555" });
  t("PER MONTH", 20, W - m - 16, y + 37, { weight: 700, color: "#555", align: "right" });
  y += 56;
  for (const [a, v] of noticeLines(n)) { y += 54; t(a, 28, m + 16, y); t(v, 28, W - m - 16, y, { align: "right" }); y += 18; x.fillStyle = "#ddd"; x.fillRect(m, y, W - 2 * m, 2); }
  y += 74;
  t("Monthly total", 34, m + 16, y, { weight: 800 });
  t(money(p.netCents), 44, W - m - 16, y, { weight: 800, color: "#17633f", align: "right" });
  y += 90;
  t(`Terms and conditions: ${n.termsUrl}`, 22, m, y, { color: "#555" });
  const blob = await canvasToPdfBlob(c, { page: { w: 612, h: 792 }, title: `Marlon Pro payment notice · ${n.company}` });
  const file = new File([blob], `marlon-pro-payment-${n.company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "notice"}.pdf`, { type: "application/pdf" });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: subjectFor(n), text: `Marlon Pro payment notice for ${n.company}` }); return "shared"; } catch (e) { if (e?.name === "AbortError") return "cancelled"; }
  }
  const url = URL.createObjectURL(file);
  const a = el("a", { href: url, download: file.name, style: "display:none" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return "downloaded";
}

// ── The customer's edit page (#buyer/<id>): tap any buyer card to open it ─────────────────────────────────────

let returnTo = (() => { try { return sessionStorage.getItem("marlon.console.back") || ""; } catch { return ""; } })(); // where "‹ Back" goes from a customer file: a tab ("#tab/pro"), or "#all" (everything on one page)
const openBuyer = (id) => { returnTo = location.hash.startsWith("#all") ? "#all" : `#tab/${tabNow()}`; location.hash = `#buyer/${id}`; };
/** The whole card opens the customer's page, except taps on its own buttons, links and fields. */
let fileMode = false; // building a card's controls inside a customer file (no "Edit ›": you're already there)
function tappable(b, card) {
  if (fileMode) return card;
  card.classList.add("is-tappable");
  card.addEventListener("click", (e) => {
    if (e.target.closest("button, a, input, select, textarea, summary, details, label, .con-link")) return;
    openBuyer(b.id);
  });
  card.querySelector(".con-buyer-head")?.append(el("button", { type: "button", class: "btn con-edit", "aria-label": `Edit ${b.name}`, onclick: () => openBuyer(b.id) }, "Edit ›"));
  return card;
}
/** On the card: contact and Pro at a glance (they're changed on the customer's page). */
const TYPE_NAME = { deliveries: "Deliveries", rentals: "Rentals" };
/** "Deliveries", "Rentals + Deliveries (add-on)", or "not chosen yet". */
function typeText(b) {
  if (!b.businessType) return el("span", { class: "con-muted" }, "not chosen yet (they pick on first open)");
  const other = b.businessType === "rentals" ? "deliveries" : "rentals";
  return b.bothTypes ? `${TYPE_NAME[b.businessType]} + ${TYPE_NAME[other]} (add-on · ${money(b.addonCents)} a month)` : TYPE_NAME[b.businessType];
}
/** The second business type is a paid add-on: only the maker switches it on (and its price is added each month). */
function typeButton(b, refresh) {
  if (!b.businessType) return null;
  const other = TYPE_NAME[b.businessType === "rentals" ? "deliveries" : "rentals"];
  return el("button", { type: "button", class: b.bothTypes ? "btn btn-ghost con-danger con-type-btn" : "btn con-type-btn", onclick: async () => {
    let addonCents = null;
    if (!b.bothTypes) {
      const typed = prompt(`Add ${other} for ${b.name}. Monthly price for the add-on (US$):`, (b.addonCents / 100).toFixed(2));
      if (typed === null) return;
      const n = Number(String(typed).replace(/[$,\s]/g, ""));
      if (!Number.isFinite(n) || n < 0) { alert("Type the monthly price as a number, e.g. 15 or 15.00."); return; }
      addonCents = Math.round(n * 100);
      if (!confirm(`Switch ${other} on for ${b.name}? Their monthly price goes up by ${money(addonCents)}. Their phones get the ${other} screens the next time they're online.`)) return;
    } else if (!confirm(`Remove the ${other} add-on from ${b.name}? Their phones go back to ${TYPE_NAME[b.businessType]} only (saved invoices stay).`)) return;
    const r = await api("/api/console/business-type", { method: "POST", auth: true, body: { id: b.id, both: !b.bothTypes, ...(addonCents !== null ? { addonCents } : {}) } }).catch(() => ({ ok: false, data: {} }));
    if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
    refresh?.();
  } }, b.bothTypes ? `Remove ${other} add-on` : `Add ${other} (paid add-on)`);
}
function cardSummary(b, refresh) {
  return el("div", { class: "con-summary" },
    el("p", { class: "con-type", dataset: { type: b.businessType || "", both: b.bothTypes ? "1" : "" } }, el("strong", {}, "Business type: "), typeText(b)),
    typeButton(b, refresh),
    el("p", {}, el("strong", {}, "Contact: "), b.phone || b.email ? [b.phone, b.email].filter(Boolean).join(" · ") : el("span", { class: "con-muted" }, "none saved")),
    el("p", {}, el("strong", {}, "Marlon Pro: "), b.pro ? `on · ${b.proReps} rep${b.proReps === 1 ? "" : "s"} · ${money(b.proMonthlyCents)} a month` : el("span", { class: "con-muted" }, "off")),
    el("p", { class: "con-products" }, el("strong", {}, "My Products: "), `${b.productCount || 0} product${b.productCount === 1 ? "" : "s"}`, b.pro ? null : el("span", { class: "con-muted" }, " (Pro feature)")),
    el("button", { type: "button", class: "btn btn-primary btn-block con-edit-big", onclick: () => openBuyer(b.id) }, "Edit customer ›"));
}

/** Name, phone, email (Contact, at the top), then Marlon Pro (on/off, reps, special deal, the monthly total), one Save. */
function editPage(b, back) {
  const field = (label, input, hint = null) => el("label", { class: "con-field" }, el("span", {}, label, hint ? el("small", {}, ` ${hint}`) : null), input);
  const name = el("input", { type: "text", id: "ed-name", maxlength: "80", autocomplete: "off", autocapitalize: "words", value: b.name });
  const phone = el("input", { type: "tel", id: "ed-phone", maxlength: "40", autocomplete: "off", placeholder: "+1 876 555 0123", value: b.phone || "" });
  const email = el("input", { type: "email", id: "ed-email", maxlength: "120", autocomplete: "off", placeholder: "name@example.com", value: b.email || "" });
  const pro = el("input", { type: "checkbox", id: "ed-pro", role: "switch", checked: b.pro || null });
  const reps = el("input", { type: "number", id: "ed-reps", inputmode: "numeric", min: "1", max: String(MAX_REPS), step: "1", value: String(b.proReps || (b.kind === "team" ? b.devices : 1)) });
  const deal = el("input", { type: "number", id: "ed-deal", inputmode: "decimal", min: "0", max: "100", step: "0.5", value: String(b.discountPct || 0) });
  const repsLabel = el("span", {}, "Reps");
  const switchText = el("span", { class: "ed-switch-text" }, b.pro ? "On" : "Off");
  const lines = el("ul", { class: "con-pro-lines num", "aria-live": "polite" });
  const total = el("p", { class: "con-pro-price num" });
  const proFields = el("div", { class: "ed-pro-fields" }, el("label", { class: "con-field" }, repsLabel, reps), field("Special deal %", deal, "(optional, on top of the team discount)"), lines, total);
  const msg = el("p", { class: "con-error ed-error", role: "alert", hidden: true });
  const save = el("button", { type: "submit", class: "btn btn-primary btn-block btn-tall ed-save" }, "Save");
  const errorAt = (input, text) => { msg.textContent = text; msg.hidden = false; for (const x of [name, phone, email, reps, deal]) x.classList.toggle("is-wrong", x === input); input?.focus(); };
  const show = () => {
    proFields.hidden = !pro.checked;
    switchText.textContent = pro.checked ? "On" : "Off";
    repsLabel.textContent = pro.checked && !b.pro ? "How many reps do they have?" : "Reps";
    const r = cleanReps(reps.value), d = Number(deal.value || 0);
    if (!pro.checked) return;
    if (r === null || !Number.isFinite(d) || d < 0 || d > 100) { lines.replaceChildren(); total.textContent = r === null ? "Type how many reps they have (1 or more)." : "The special deal must be between 0 and 100 %."; return; }
    const pp = proPrice(r, d);
    lines.replaceChildren(...noticeLines({ price: pp }).map(([a, v]) => el("li", {}, el("span", {}, a), el("span", {}, v))));
    total.replaceChildren(el("span", {}, "Monthly total"), el("strong", {}, money(pp.netCents)));
  };
  pro.addEventListener("change", () => { show(); if (pro.checked && !b.pro) { reps.focus(); reps.select(); } });
  reps.addEventListener("input", show);
  deal.addEventListener("input", show);
  const form = el("form", { class: "ed-form", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    msg.hidden = true;
    for (const x of [name, phone, email, reps, deal]) x.classList.remove("is-wrong");
    if (!name.value.trim()) return errorAt(name, "Type the customer's name.");
    const ph = cleanPhone(phone.value), em = cleanEmail(email.value);
    if (ph.error) return errorAt(phone, ph.error);
    if (em.error) return errorAt(email, em.error);
    const r = cleanReps(reps.value), d = Number(deal.value || 0);
    if (pro.checked && r === null) return errorAt(reps, "Type how many reps they have: a whole number, 1 or more.");
    if (!Number.isFinite(d) || d < 0 || d > 100) return errorAt(deal, "The special deal must be between 0 and 100 %.");
    const turningOn = pro.checked && !b.pro, turningOff = !pro.checked && b.pro;
    if (turningOn) {
      const pp = proPrice(r, d);
      if (!confirm(`Switch Marlon Pro on for ${name.value.trim()}?\n\n${noticeLines({ price: pp }).map(([a, v]) => `${a}: ${v}`).join("\n")}\nMonthly total: ${money(pp.netCents)}\n\nTheir phones${b.kind === "team" ? " and boss dashboard" : ""} show the Pro features the next time they're online.`)) return;
    }
    if (turningOff && !confirm(`Switch Marlon Pro off for ${name.value.trim()}?\n\nThe Pro features disappear from their phones the next time they're online. Their invoices, returns and credit notes are kept.`)) return;
    save.disabled = true;
    save.textContent = "Saving…";
    const res = await api("/api/console/buyer-update", { method: "POST", auth: true, body: { id: b.id, name: name.value, phone: phone.value, email: email.value, pro: pro.checked, reps: pro.checked ? r : (cleanReps(reps.value) ?? null), discountPct: d, startDate: localToday() } })
      .catch(() => ({ ok: false, data: { error: "No connection. Try again when you're online." } }));
    save.disabled = false;
    save.textContent = "Save";
    if (!res.ok) { const at = { name, phone, email, reps, deal }[res.data.field] || null; return errorAt(at, res.data.error || "That didn't work. Please try again."); }
    await back({ stay: b.id, saved: true });
    if (res.data.notice) showNotice(res.data.notice, res.data.buyer); // switched on just now: the payment notice, on this console only
  } },
  el("section", { class: "card con-card ed-section", "aria-labelledby": "ed-h-contact" },
    el("h2", { id: "ed-h-contact" }, "Contact"),
    field(b.kind === "team" ? "Company name" : "Customer's name", name),
    field("Phone", phone, "(start with + and the country code, for WhatsApp)"),
    field("Email", email),
    b.kind === "team" ? el("p", { class: "con-note" }, "A new name shows on the boss dashboard and on rep phones set up from now on. Rep phones already set up keep the name they started with.") : null),
  el("section", { class: "card con-card ed-section", "aria-labelledby": "ed-h-pro" },
    el("div", { class: "ed-pro-head" },
      el("h2", { id: "ed-h-pro" }, "Marlon Pro"),
      el("label", { class: "ed-switch" }, pro, el("span", { class: "ed-switch-track", "aria-hidden": "true" }), switchText)),
    el("p", { class: "con-note" }, "$25 per rep a month, minus the automatic team discount for that many reps, then any special deal."),
    proFields,
    b.pro ? noticesList(b, () => back({ stay: b.id })) : null),
  el("div", { class: "ed-savebar" }, msg, save));
  show();
  return el("div", { class: "ed-page", dataset: { id: b.id } },
    el("button", { type: "button", class: "btn btn-ghost ed-back", onclick: () => back() }, "‹ All buyers"),
    el("div", { class: "ed-title" }, el("h1", {}, b.name), el("span", { class: b.kind === "team" ? "con-badge con-badge-team" : "con-badge con-badge-off" }, b.kind === "team" ? "Team" : "Solo"),
      b.pro ? el("span", { class: "con-badge con-badge-pro" }, "Pro") : null,
      el("button", { type: "button", class: "btn btn-ghost ed-rename", onclick: () => renameCompany(b, back) }, "Edit name")),
    el("p", { class: "con-note" }, `${b.kind === "team" ? `${b.devices} rep place${b.devices === 1 ? "" : "s"}` : `${b.devices} device${b.devices === 1 ? "" : "s"}`} · paid ${money(b.amountCents)} · created ${dateText(b.created)}`),
    form);
}

/** "Edit name": renames the company only. Its links, phones, products and settings stay exactly the same. */
async function renameCompany(b, back) {
  const typed = prompt(`New name for ${b.name}:`, b.name);
  if (typed === null) return;
  const name = typed.replace(/\s+/g, " ").trim();
  if (!name) { alert("Type the new name."); return; }
  if (name === b.name) return;
  const r = await api("/api/console/rename", { method: "POST", auth: true, body: { id: b.id, name } }).catch(() => ({ ok: false, data: { error: "No connection. Try again when you're online." } }));
  if (r.status === 401) { setToken(""); start(); return; }
  if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
  await back({ stay: b.id, saved: true });
}

/** The automatic team discounts (plain Marlon and Marlon Pro use the same table). */
function tiersCard(tiers) {
  return el("section", { class: "card con-card con-tiers", "aria-labelledby": "con-h-tiers" },
    el("h2", { id: "con-h-tiers" }, "Team discounts"),
    el("p", { class: "con-note" }, "Applied automatically by number of reps, for plain Marlon and Marlon Pro. A special deal % is applied on top."),
    el("table", { class: "con-tier-table" }, el("tbody", {}, (tiers || TIER_LABELS).map((t) => el("tr", {}, el("td", {}, t.label), el("td", { class: "num" }, t.pct ? `${t.pct}% off` : "No discount"))))));
}

/** When the customer agreed to the Marlon terms, and to the Marlon Pro terms (shown once Pro is or was on). */
function termsLine(b) {
  const part = (label, at, cls) => el("span", { class: `con-terms-item ${cls}${at ? " is-agreed" : " is-missing"}` }, `${label}: `, el("strong", {}, at ? `agreed ${dateText(at)}` : "not agreed yet"));
  return el("p", { class: "con-terms-line" }, part("Marlon terms", b.termsAt, "con-terms-marlon"),
    b.pro || b.proTermsAt ? [" · ", part("Pro terms", b.proTermsAt, "con-terms-pro")] : null);
}

function buyerCard(b, refresh) {
  if (b.kind === "team") return teamCard(b, refresh);
  const toggleBuyer = el("button", { type: "button", class: b.off ? "btn" : "btn btn-ghost con-danger", onclick: async () => {
    if (!b.off && !confirm(`Switch off ${b.name}? All their phones stop opening Marlon the next time they're online.`)) return;
    const r = await api("/api/console/buyer-off", { method: "POST", auth: true, body: { id: b.id, off: !b.off } }).catch(() => ({ ok: false, data: {} }));
    if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
    refresh();
  } }, b.off ? "Switch buyer on again" : "Switch off whole buyer");
  const phones = b.phones.length ? el("ul", { class: "con-phones" }, b.phones.map((d, i) => el("li", { class: d.off ? "con-phone is-off" : "con-phone" },
    el("div", {}, el("strong", {}, `${i + 1}. ${d.label || "Device"}`), el("span", { class: "con-phone-meta" }, `${d.off ? "Switched off" : "Active"} · since ${dateText(d.firstAt)} · last seen ${dateText(d.lastAt)}`)),
    el("button", { type: "button", class: d.off ? "btn" : "btn btn-ghost con-danger", onclick: async () => {
      if (!d.off && !confirm(`Switch off ${b.name}'s ${d.label || "device"}? It stops opening Marlon the next time it's online, and frees a place for another phone.`)) return;
      const r = await api("/api/console/device-off", { method: "POST", auth: true, body: { id: b.id, device: d.device, off: !d.off } }).catch(() => ({ ok: false, data: {} }));
      if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
      refresh();
    } }, d.off ? "Switch on" : "Switch off")))) : el("p", { class: "con-note" }, "No phone has opened this link yet.");
  return tappable(b, el("article", { class: b.off ? "card con-card con-buyer is-off" : "card con-card con-buyer", dataset: { id: b.id } },
    el("div", { class: "con-buyer-head" },
      el("h3", {}, b.name, b.pro ? el("span", { class: "con-badge con-badge-pro" }, "Pro") : null, b.businessType === "rentals" || b.bothTypes ? el("span", { class: "con-badge con-badge-rentals" }, "Rentals") : null, b.off ? el("span", { class: "con-badge" }, "Switched off") : null),
      el("strong", { class: "num" }, money(b.amountCents))),
    el("p", { class: "con-buyer-meta" }, `${b.active} of ${b.devices} device${b.devices === 1 ? "" : "s"} in use · created ${dateText(b.created)}`),
    termsLine(b),
    phones,
    cardSummary(b, refresh),
    el("details", { class: "con-buyer-link" }, el("summary", {}, "Their personal link"), linkBox(linkFor(b.id))),
    el("div", { class: "con-actions" }, toggleBuyer, deleteButton(b, refresh))));
}

function teamCard(b, refresh) {
  const toggle = el("button", { type: "button", class: b.off ? "btn" : "btn btn-ghost con-danger", onclick: async () => {
    if (!b.off && !confirm(`Switch off the whole company ${b.name}? The boss and every rep stop working the next time they're online.`)) return;
    const r = await api("/api/console/buyer-off", { method: "POST", auth: true, body: { id: b.id, off: !b.off } }).catch(() => ({ ok: false, data: {} }));
    if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
    refresh();
  } }, b.off ? "Switch company on again" : "Switch off whole company");
  return tappable(b, el("article", { class: b.off ? "card con-card con-buyer con-team is-off" : "card con-card con-buyer con-team", "data-id": b.id },
    el("div", { class: "con-buyer-head" },
      el("h3", {}, b.name, el("span", { class: "con-badge con-badge-team" }, "Team"), b.pro ? el("span", { class: "con-badge con-badge-pro" }, "Pro") : null, b.businessType === "rentals" || b.bothTypes ? el("span", { class: "con-badge con-badge-rentals" }, "Rentals") : null, b.off ? el("span", { class: "con-badge" }, "Switched off") : null),
      el("strong", { class: "num" }, money(b.amountCents))),
    el("p", { class: "con-buyer-meta" }, `${b.active} of ${b.devices} rep phone${b.devices === 1 ? "" : "s"} in use · ${b.invoices} invoice${b.invoices === 1 ? "" : "s"} sent to the boss · created ${dateText(b.created)}`),
    termsLine(b),
    el("h4", { class: "con-sub" }, "Boss phone"), phoneList(b, b.bossPhones, refresh, { boss: true }),
    el("h4", { class: "con-sub" }, "Reps"), b.slots.length ? slotList(b, refresh) : phoneList(b, b.phones, refresh),
    cardSummary(b, refresh),
    el("details", { class: "con-buyer-link" }, el("summary", {}, "Their links"),
      b.slots.length
        ? allRepLinks(b.name, b.slots.map((x) => `${location.origin}/?k=${x.key}`), bossLinkFor(b.bossKey))
        : [el("p", { class: "con-note" }, "Rep link (shared, from before personal rep links):"), linkBox(linkFor(b.id)), el("p", { class: "con-note" }, "Boss link:"), linkBox(bossLinkFor(b.bossKey))]),
    el("div", { class: "con-actions" }, toggle, deleteButton(b, refresh))));
}

function contactForm(contact, refresh) {
  const input = el("input", { type: "text", id: "con-contact", maxlength: "200", value: contact || "", placeholder: "e.g. your name and WhatsApp number" });
  return el("form", { class: "card con-card", "aria-labelledby": "con-h-contact", onsubmit: async (e) => {
    e.preventDefault();
    const r = await api("/api/console/contact", { method: "POST", auth: true, body: { contact: input.value } }).catch(() => ({ ok: false, data: {} }));
    if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return; }
    refresh();
  } },
  el("h2", { id: "con-h-contact" }, "What blocked phones are told"),
  el("p", { class: "con-note" }, "A phone without a link, with a link that's full, or switched off sees: “To get access, contact …”."),
  el("label", { class: "con-field" }, "Your contact", input),
  el("button", { type: "submit", class: "btn" }, "Save"));
}

function buyersSection(data, refresh) {
  return [
    ...moneyTiles(data),
    newBuyerForm((r) => refresh(createdCard(r))),
    el("section", { class: "con-buyers", "aria-labelledby": "con-h-buyers" },
      el("h2", { id: "con-h-buyers" }, "Buyers"),
      data.buyers.length ? data.buyers.map((b) => buyerCard(b, () => refresh())) : el("p", { class: "con-note" }, "No buyers yet. Create a link above for each person who buys Marlon.")),
    tiersCard(data.teamTiers),
    paySection(),
    contactForm(data.contact, () => refresh()),
    termsLinks(),
  ];
}

/** Money collected, buyers, phones, Pro and add-ons each month. */
function moneyTiles(data) {
  const phonesActive = data.buyers.reduce((n, b) => n + (b.off ? 0 : b.active), 0);
  return [
    el("div", { class: "con-tiles con-tiles-3" },
      tile("Money collected", null, `from ${fmt(data.buyers.length)} buyer${data.buyers.length === 1 ? "" : "s"}`, money(data.totalCents)),
      tile("Buyers", data.buyers.length, `${fmt(data.buyers.filter((b) => b.off).length)} switched off`),
      tile("Phones active", phonesActive, "on all buyers")),
    el("div", { class: "con-tiles con-tiles-3" },
      tile("Pro each month", null, `${fmt(data.buyers.filter((b) => b.pro && !b.off).length)} compan${data.buyers.filter((b) => b.pro && !b.off).length === 1 ? "y" : "ies"} with Pro on (after discounts)`, money(data.proMonthlyCents || 0)),
      tile("Add-ons each month", null, `${fmt(data.buyers.filter((b) => b.bothTypes && !b.off).length)} compan${data.buyers.filter((b) => b.bothTypes && !b.off).length === 1 ? "y" : "ies"} with both Deliveries and Rentals`, money(data.addonMonthlyCents || 0))),
  ];
}

/** What you see right after making a new buyer: their link (solo), or the boss link and every rep link (team). */
function createdCard(r) {
  return r.bossLink
        ? el("div", { class: "card con-card con-created" }, el("h2", {}, `Team links for ${r.buyer.name}`),
          el("p", { class: "con-note" }, `${r.buyer.devices} sales rep${r.buyer.devices === 1 ? "" : "s"} · paid ${money(r.buyer.amountCents)}.`),
          el("h3", {}, "Boss link — for the boss only"), el("div", { class: "con-boss-link" }, linkBox(r.bossLink)),
          el("h3", {}, `${r.repLinks.length} rep links — one for each rep`),
          el("p", { class: "con-note" }, "Each link works on one phone only: the first phone that opens it. Give each rep their own link."),
          allRepLinks(r.buyer.name, r.repLinks, r.bossLink))
        : el("div", { class: "card con-card con-created" }, el("h2", {}, `Link for ${r.buyer.name}`),
          el("p", { class: "con-note" }, `${r.buyer.devices} device${r.buyer.devices === 1 ? "" : "s"} · paid ${money(r.buyer.amountCents)}. Send this link to the buyer:`), linkBox(r.link));
}

function termsLinks() {
  return el("p", { class: "con-note con-terms" }, el("a", { href: "/terms", target: "_blank", rel: "noopener" }, "Marlon terms and conditions"), " · ",
    el("a", { href: "/pro-terms", target: "_blank", rel: "noopener" }, "Marlon Pro terms"), " · ",
    el("a", { href: "/marlon-pay-terms", target: "_blank", rel: "noopener" }, "Marlon Pay terms"));
}

/** One Marlon Pay store: counts, problems, its two links with copy buttons, and every switch (paid, store on/off,
 *  pay link on/off, new pay link, move the boss link). `after` redraws once a change is saved. */
function payStoreCard(st, after, msg) {
  const seen = (d) => (d ? `In use on ${d.label}, last seen ${dayText(d.lastSeen.slice(0, 10), false)}` : "Not opened yet");
  const send = async (path, body, btn) => {
    btn.disabled = true;
    const x = await api(path, { method: "POST", auth: true, body: { id: st.id, ...body } }).catch(() => null);
    if (!x?.ok) { msg.textContent = x?.data?.error || "That didn't work."; msg.hidden = false; }
    after();
  };
  const toggle = (label, on, change, cls = "") => el("button", { type: "button", class: `btn btn-small ${on ? "is-on" : ""} ${cls}`, "aria-pressed": String(on), onclick: (e) => send("/api/console/pay/set", change, e.currentTarget) }, label);
  return el("article", { class: `card con-card con-pay-store${st.off ? " is-off" : ""}`, "data-id": st.id },
    el("div", { class: "con-buyer-head" }, el("h3", {}, st.name),
      el("span", { class: `con-badge ${st.paid ? "con-badge-pro" : "con-badge-off"} pay-paid-badge` }, st.paid ? "Paid" : "Unpaid"), st.off ? el("span", { class: "con-badge con-badge-off" }, "Switched off") : null),
    el("p", { class: "con-note" }, `Since ${dayText(st.created.slice(0, 10), false)} · ${st.devices} device${st.devices === 1 ? "" : "s"} in use${st.lastActive ? ` · last active ${dayText(st.lastActive.slice(0, 10), false)}` : ""}`),
    el("dl", { class: "con-pay-counts" },
      el("dt", {}, "Suppliers"), el("dd", {}, String(st.suppliers)),
      el("dt", {}, "Payments signed"), el("dd", {}, `${st.payouts} in all · ${st.payouts30} in 30 days`),
      el("dt", {}, "Problems"), el("dd", { class: st.problems30 ? "con-pay-has-problems" : "" }, st.problems30 ? `${st.problems30} in 30 days` : "None")),
    el("p", { class: "con-terms-line pay-terms-line" }, el("span", { class: `con-terms-item${st.termsAt ? " is-agreed" : " is-missing"}` }, "Marlon Pay terms: ",
      el("strong", {}, st.termsAt ? `agreed ${dateText(st.termsAt)}` : "not agreed yet (the store opens once its owner agrees on the boss link)"))),
    st.problems.length ? el("details", { class: "con-pay-problems" }, el("summary", {}, "Latest problems"),
      el("ul", {}, st.problems.map((p) => el("li", {}, el("strong", {}, `${dayText(p.at.slice(0, 10), false)}: `), PAY_PROBLEMS[p.kind] || p.kind, p.detail ? ` (${p.detail})` : "")))) : null,
    el("div", { class: "con-pay-link pay-boss-link" },
      el("h4", {}, "Boss link"),
      el("p", { class: "con-note" }, `Dashboard and records, behind the owner's PIN. ${seen(st.ownerDevice)}.`), linkBox(st.ownerLink),
      st.ownerDevice ? el("div", { class: "con-actions" }, el("button", { type: "button", class: "btn btn-small pay-move-boss", onclick: (e) => {
        if (!confirm(`Let ${st.name}'s boss link open on a new device? The device it's on now (${st.ownerDevice.label}) stops working. The link stays the same.`)) return;
        send("/api/console/pay/moveboss", {}, e.currentTarget);
      } }, "Move boss link to a new device")) : null),
    el("div", { class: `con-pay-link pay-device-link${st.payOff ? " is-off" : ""}` },
      el("h4", {}, "Store pay link", st.payOff ? el("span", { class: "con-badge con-badge-off" }, "Switched off") : null),
      el("p", { class: "con-note" }, `The Pay screen only, for one company device (tablet, company phone or laptop). ${seen(st.payDevice)}.`), linkBox(st.payLink),
      el("div", { class: "con-actions" },
        toggle(st.payOff ? "Switch pay link on" : "Switch pay link off", st.payOff, { payOff: !st.payOff }, "pay-link-off"),
        el("button", { type: "button", class: "btn btn-small pay-new-link", onclick: (e) => {
          if (!confirm(`Make a new store pay link for ${st.name}? The old link and the device it's on stop working straight away. Payments already sent are kept.`)) return;
          send("/api/console/pay/newlink", {}, e.currentTarget);
        } }, "Make a new pay link"))),
    el("div", { class: "con-actions" },
      toggle(st.paid ? "Mark unpaid" : "Mark paid", st.paid, { paid: !st.paid }),
      toggle(st.off ? "Switch store on" : "Switch store off", st.off, { off: !st.off }, "pay-store-off")));
}

// ── Marlon Pay (the store-side app): every store, paid or unpaid, counts and problems — never names or amounts ──
const PAY_PROBLEMS = {
  "other-device": "A second device tried to open a link that's already in use",
  "pay-off": "The switched-off store pay link tried to work",
  "new-pay-link": "A new store pay link was made",
  "boss-moved": "The boss link was freed to open on a new device",
  "staff-off": "A switched-off link tried to work",
  "store-off": "Someone tried to use the store while it's switched off",
  "store-unpaid": "Someone tried to use the store while it's marked unpaid",
  "changed-record": "A device sent a changed copy of a signed record (refused, the original kept)",
};
function paySection() {
  const box = el("section", { class: "con-pay", id: "con-pay", "aria-labelledby": "con-h-pay" }, el("h2", { id: "con-h-pay" }, "Marlon Pay stores"), el("p", { class: "con-note" }, "Loading…"));
  const name = el("input", { type: "text", id: "pay-name", maxlength: "80", autocomplete: "off", autocapitalize: "words", placeholder: "e.g. Hill Top Grocery" });
  const msg = el("p", { class: "con-error", role: "alert", hidden: true });
  let created = null;
  const seen = (d) => (d ? `In use on ${d.label}, last seen ${dayText(d.lastSeen.slice(0, 10), false)}` : "Not opened yet");
  async function draw() {
    const r = await api("/api/console/pay", { auth: true }).catch(() => ({ ok: false, data: {} }));
    const d = r.data || {};
    if (!r.ok || !d.connected) {
      box.replaceChildren(el("h2", { id: "con-h-pay" }, "Marlon Pay stores"), el("p", { class: "con-note", id: "pay-off" }, d.error || "Marlon Pay isn't connected yet."));
      return;
    }
    const card = (st) => payStoreCard(st, draw, msg);
    box.replaceChildren(...[ // (flattened and without empty values: replaceChildren would print them)
      el("h2", { id: "con-h-pay" }, "Marlon Pay stores"),
      el("p", { class: "con-note" }, "Stores using Marlon Pay, the signed cash-payout book. Each store has two links: the boss link (dashboard and records) and the store pay link (the Pay screen, on one company device). You see counts and problems only: each store's suppliers, amounts and signatures stay private to that store. An unpaid store is blocked: it's asked to contact you at marlonapp.sales@gmail.com."),
      el("form", { class: "card con-card con-pay-new", onsubmit: async (e) => {
        e.preventDefault(); msg.hidden = true;
        const x = await api("/api/console/pay", { method: "POST", auth: true, body: { name: name.value } }).catch(() => null);
        if (!x?.ok) { msg.textContent = x?.data?.error || "That didn't work."; msg.hidden = false; return; }
        created = x.data.store; name.value = ""; draw();
      } },
        el("h3", {}, "New Marlon Pay store"),
        el("label", { class: "con-field" }, el("span", {}, "Store name"), name),
        msg, el("button", { type: "submit", class: "btn btn-primary", id: "pay-create" }, "Create store and its two links")),
      created ? el("div", { class: "card con-card con-created", id: "pay-created" }, el("h3", {}, `Links for ${created.name}`),
        el("p", { class: "con-note" }, "Send the boss link to the store owner, and open the store pay link on the store's one company device. Each works on the first device that opens it. The store can't be used until you mark it paid."),
        el("h4", {}, "Boss link"), linkBox(created.ownerLink), el("h4", {}, "Store pay link"), linkBox(created.payLink)) : null,
      d.stores.length ? d.stores.map(card) : el("p", { class: "con-note" }, "No Marlon Pay stores yet.")].flat().filter(Boolean));
  }
  draw();
  return box;
}

let lastStats = null, lastBuyers = null;
const buyerFromHash = () => (/^#buyer\/([0-9a-f]{32})$/.exec(location.hash) || [])[1] || null;
window.addEventListener("hashchange", () => { if (lastStats && lastBuyers) render(lastStats, lastBuyers); });

/** The anonymous counts and the two 30-day charts. */
function statsNodes(st) {
  const used = st.last30.print + st.last30.pdf + st.last30.picture;
  return [
    el("h2", { class: "con-section" }, "How the app is used (anonymous counts)"),
    el("div", { class: "con-tiles" },
      tile("Businesses set up", st.businesses, `${fmt(st.phones)} phones in all`),
      tile("Using it today", st.activeToday, "businesses"),
      tile("This week", st.active7, "businesses, last 7 days"),
      tile("This month", st.active30, "businesses, last 30 days")),
    el("div", { class: "con-tiles" },
      tile("Invoices made", st.last30.invoice, `last 30 days · ${fmt(st.totals.invoice)} in all`),
      tile("Voice entries", st.last30.voice, "last 30 days"),
      tile("Printed or shared", used, "receipts, PDFs, pictures · 30 days"),
      tile("New businesses", st.last30.setup, "set up in the last 30 days")),
    chart("con-h-active", "Businesses using Marlon each day", st.days, "active", "businesses"),
    chart("con-h-invoices", "Invoices made each day", st.days, "invoices", "invoices"),
    el("p", { class: "con-note" }, `Days are counted in UTC, up to ${dayText(st.today)}. Phones send their counts when they're online, so today can still grow. A business using two phones counts as two. Businesses can switch counting off in their settings.${st.passcodeSince ? ` Passcode set on ${dayText(st.passcodeSince)}.` : ""}`),
  ];
}
const lockButton = () => el("button", { type: "button", class: "btn btn-ghost", onclick: async () => { await api("/api/console/logout", { method: "POST", auth: true }).catch(() => {}); setToken(""); start(); } }, "Lock");

function render(st, buyers, notice = null) {
  lastStats = st; lastBuyers = buyers; consoleDirty = false;
  const editing = buyerFromHash() && buyers.buyers.find((x) => x.id === buyerFromHash());
  if (editing) {
    const back = async ({ stay = null, saved = false } = {}) => {
      if (stay) {
        const b = await api("/api/console/buyers", { auth: true }).catch(() => ({ ok: false }));
        if (b.ok) { lastBuyers = b.data; render(st, b.data, saved ? el("div", { class: "card con-card con-saved", role: "status" }, "Saved.") : null); }
        return;
      }
      history.replaceState(null, "", location.pathname + location.search + (returnTo || ""));
      render(st, lastBuyers);
      if (returnTo === "#all") document.querySelector(`.con-buyer[data-id="${editing.id}"]`)?.scrollIntoView({ block: "center" });
    };
    try { sessionStorage.setItem("marlon.console.back", returnTo); } catch { /* fine */ } // kept if the page is reloaded
    show(...(notice ? [notice] : []), customerFile(editing, back));
    window.scrollTo(0, 0);
    return;
  }
  if (buyerFromHash()) history.replaceState(null, "", location.pathname + location.search + (returnTo || "")); // that customer isn't here (deleted)
  if (!location.hash.startsWith("#all")) { renderLayer(st, buyers, notice); return; }
  charts.clear();
  const refresh = (n = null) => load(n);
  show(
    ...(notice ? [notice] : []),
    el("p", { class: "con-note con-all-note" }, "Everything on one page. ", el("a", { href: "#tab/invoicing", class: "con-to-tabs" }, "Back to the tabs ›")),
    ...buyersSection(buyers, refresh),
    ...statsNodes(st),
    el("div", { class: "con-actions" },
      el("button", { type: "button", class: "btn", onclick: () => load() }, "Refresh"),
      lockButton()));
  for (const c of charts) c.draw(); // now that they're on screen and have a width
}

// ── The tabs: one per product, each a short alphabetical list with a search; tap a customer to open their file ──────
const TABS = [
  { id: "invoicing", label: "Marlon invoicing" },
  { id: "pro", label: "Marlon Pro" },
  { id: "pay", label: "Marlon Pay" },
  { id: "inventory", label: "Marlon Inventory" },
  { id: "rentals", label: "Marlon Rentals" },
];
const TAB_KEY = "marlon.console.tab";
const isRentalCo = (b) => Boolean(b.bookKey) || b.businessType === "rentals" || b.bothTypes;
const TAB_FILTER = {
  invoicing: (b) => !b.bookKey && (b.businessType !== "rentals" || b.bothTypes), // Deliveries (or not chosen yet), and both
  pro: (b) => b.pro,
  rentals: isRentalCo,
};
const tabNow = () => {
  const m = /^#tab\/([a-z]+)$/.exec(location.hash);
  if (m && TABS.some((t) => t.id === m[1])) return m[1];
  try { const t = sessionStorage.getItem(TAB_KEY); if (TABS.some((x) => x.id === t)) return t; } catch { /* fine */ }
  return "invoicing";
};
const searches = {};                // what's typed in each tab's search (kept while you move around)
let payData = null, invData = null; // Marlon Pay and Marlon Inventory stores, loaded with the tabs
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
const matchesQ = (q, ...fields) => { const t = q.trim().toLowerCase(); return !t || fields.some((f) => String(f || "").toLowerCase().includes(t)); };

function row({ name, sub, badges = [], off = false, href, id, kind }) {
  return el("li", {}, el("a", { class: `con-row${off ? " is-off" : ""}`, href, "data-id": id, "data-kind": kind, onclick: () => { returnTo = `#tab/${tabNow()}`; } },
    el("span", { class: "con-row-main" }, el("strong", { class: "con-row-name" }, name), sub ? el("small", { class: "con-row-sub" }, sub) : null),
    el("span", { class: "con-row-badges" }, badges.filter(Boolean).map(([text, cls]) => el("span", { class: `con-badge ${cls || ""}` }, text))),
    el("span", { class: "con-row-go", "aria-hidden": "true" }, "›")));
}
const buyerRow = (b) => row({ name: b.name, id: b.id, kind: "buyer", href: `#buyer/${b.id}`, off: b.off,
  sub: [b.kind === "team" ? `Team · ${b.devices} rep${b.devices === 1 ? "" : "s"}` : `Solo · ${b.devices} device${b.devices === 1 ? "" : "s"}`, b.phone || b.email].filter(Boolean).join(" · "),
  badges: [b.pro ? ["Pro", "con-badge-pro"] : null, b.ordersOn ? ["Orders", "con-badge-orders"] : null, isRentalCo(b) ? ["Rentals", "con-badge-rentals"] : null, b.bookingsNew ? [`${b.bookingsNew} new booking${b.bookingsNew === 1 ? "" : "s"}`, "con-badge-new"] : null, b.off ? ["Off", ""] : null] });
const payRow = (st) => row({ name: st.name, id: st.id, kind: "pay", href: `#pay/${st.id}`, off: st.off, sub: `${st.devices} device${st.devices === 1 ? "" : "s"} · ${st.payouts} payment${st.payouts === 1 ? "" : "s"} signed`,
  badges: [[st.paid ? "Paid" : "Unpaid", st.paid ? "con-badge-pro" : "con-badge-off"], st.problems30 ? [`${st.problems30} problem${st.problems30 === 1 ? "" : "s"}`, "con-badge-new"] : null, st.off ? ["Off", ""] : null] });
const invRow = (st) => row({ name: st.name, id: st.id, kind: "inv", href: `#inv/${st.id}`, off: st.ownerOff, sub: `${st.products.toLocaleString()} products · ${Number(st.units).toLocaleString()} units`,
  badges: [[st.paid ? "Paid" : "Unpaid", st.paid ? "con-badge-pro" : "con-badge-off"], st.marlon ? ["Linked to Marlon", "con-badge-team"] : null, st.chain ? [st.chain.name, "con-badge-power"] : null, st.ownerOff ? ["Link off", ""] : null] });
const chainRow = (c) => row({ name: c.name, id: c.id, kind: "power", href: `#power/${c.id}`, off: c.off,
  sub: `Power Dashboard · ${c.stores.length} store${c.stores.length === 1 ? "" : "s"} · ${c.phones.filter((x) => !x.off).length} of ${c.places} phones`, badges: [["Power", "con-badge-power"], c.off ? ["Off", ""] : null] });

/** One tab: what it's for, a "new" button, the search, and the list (filtered as you type). */
function panel(tab, buyers) {
  const list = el("ul", { class: "con-list", "data-list": tab.id });
  const count = el("p", { class: "con-note con-count", "aria-live": "polite" });
  const search = el("input", { type: "search", class: "con-search", id: `con-search-${tab.id}`, placeholder: "Search by name", autocomplete: "off", enterkeyhint: "search", "aria-label": `Search ${tab.label}`, value: searches[tab.id] || "" });
  const NEW = { invoicing: "+ New customer", pay: "+ New Pay store", inventory: "+ New Inventory store", rentals: "+ New rental company" }[tab.id];
  const powerList = el("div", { class: "con-power-box" });
  let items = null; // the rows' data (Pay and Inventory arrive a moment later)
  const fill = () => {
    if (items === null) { list.replaceChildren(el("li", { class: "con-note" }, "Loading…")); count.textContent = ""; return; }
    if (items.error) { list.replaceChildren(el("li", { class: "con-note con-tab-off" }, items.error)); count.textContent = ""; return; }
    const q = searches[tab.id] || "";
    const shown = items.filter((x) => matchesQ(q, x.name, x.phone, x.email));
    list.replaceChildren(...shown.map((x) => (tab.id === "pay" ? payRow(x) : tab.id === "inventory" ? invRow(x) : buyerRow(x))));
    if (!shown.length) list.append(el("li", { class: "con-note con-empty" }, items.length ? `No one matches “${q.trim()}”.` : tab.id === "pro" ? "No company has Marlon Pro yet." : "None yet."));
    count.textContent = q.trim() ? `${shown.length} of ${items.length}` : `${items.length} in all`;
  };
  search.addEventListener("input", () => { searches[tab.id] = search.value; fill(); });
  const set = (data) => { items = data; fill(); };
  if (TAB_FILTER[tab.id]) set(buyers.buyers.filter(TAB_FILTER[tab.id]).sort(byName));
  else fill();
  const head = {
    invoicing: `Every customer using Marlon invoicing (Deliveries). Money collected: ${money(buyers.totalCents)}.`,
    pro: `Companies with Marlon Pro on. ${money(buyers.proMonthlyCents || 0)} a month after discounts. To switch Pro on, open the customer from Marlon invoicing (or Rentals) and use its Marlon Pro switch.`,
    pay: "Stores using Marlon Pay, the signed cash-payout book.",
    inventory: "Marlon Inventory stores (US$149 each, one-time). Link one to its Marlon company inside the store's file. A Power Dashboard gives the boss of a store chain all his stores on one link.",
    rentals: "Rental companies. Each gets three links together: the owner dashboard, one staff link and its booking link.",
  }[tab.id];
  const box = el("section", { class: "con-panel", id: `con-panel-${tab.id}`, "data-tab": tab.id, role: "tabpanel", "aria-label": tab.label },
    el("p", { class: "con-note con-panel-lead" }, head),
    NEW ? el("a", { class: "btn btn-primary btn-block con-new-btn", href: `#new/${tab.id}`, onclick: () => { returnTo = `#tab/${tab.id}`; } }, NEW) : null,
    tab.id === "inventory" ? el("a", { class: "btn btn-block con-new-btn con-new-power", id: "con-new-power", href: "#new/power", onclick: () => { returnTo = "#tab/inventory"; } }, "+ New Power Dashboard") : null,
    tab.id === "inventory" ? powerList : null,
    tab.id === "pro" ? tiersCard(buyers.teamTiers) : null,
    tab.id === "invoicing" ? ordersOverview(buyers) : null,
    el("div", { class: "con-search-row" }, search), count, list);
  box.set = set;
  box.setChains = (chains) => {
    powerList.replaceChildren(...(chains?.length ? [el("h3", { class: "con-sub-h" }, "Power Dashboards (store chains)"), el("ul", { class: "con-list con-power-list", "data-list": "power" }, chains.map(chainRow)), el("h3", { class: "con-sub-h" }, "Stores")] : []));
  };
  return box;
}

async function loadPay() {
  const r = await api("/api/console/pay", { auth: true }).catch(() => ({ ok: false, data: {} }));
  payData = r.ok && r.data.connected ? r.data : { error: r.data?.error || "Marlon Pay isn't connected yet.", stores: [] };
  return payData;
}
async function inv(action, body = {}) {
  const r = await api("/api/console/inv", { method: "POST", auth: true, body: { action, ...body } }).catch(() => ({ ok: false, data: { error: "No connection. Try again when you're online." } }));
  if (r.status === 401) { setToken(""); start(); return { error: "signin" }; }
  return r.ok && r.data.connected !== false ? r.data : { error: r.data.error || "That didn't work." };
}
async function loadInv() {
  const [r, c] = await Promise.all([inv("stores"), inv("chains")]);
  invData = r.error ? { error: r.error, stores: [], chains: [] } : { ...r, chains: c.error ? [] : c.chains };
  return invData;
}

function renderLayer(st, buyers, notice) {
  const route = location.hash;
  let m;
  if ((m = /^#pay\/([0-9a-f]{32})$/.exec(route))) return payFile(m[1], notice);
  if ((m = /^#inv\/([0-9a-f]{32})$/.exec(route))) return invFile(m[1], notice);
  if ((m = /^#power\/([0-9a-f]{32})$/.exec(route))) return powerFile(m[1], notice);
  if ((m = /^#new\/([a-z]+)$/.exec(route))) return newScreen(m[1], buyers, notice);
  if (route === "#more") return moreScreen(st, buyers);
  charts.clear();
  const current = tabNow();
  const panels = TABS.map((t) => panel(t, buyers));
  const track = el("div", { class: "con-track", id: "con-track" }, panels);
  const buttons = TABS.map((t) => el("button", { type: "button", role: "tab", class: "con-tab", "data-tab": t.id, "aria-controls": `con-panel-${t.id}`,
    onclick: () => go(t.id, true) }, el("span", { class: "con-tab-brand" }, "Marlon "), el("span", { class: "con-tab-name" }, t.label.slice(7))));
  const bar = el("div", { class: "con-tabbar", role: "tablist", "aria-label": "Products" }, buttons);
  const mark = (id) => {
    if (!track.isConnected || !(location.hash === "" || location.hash.startsWith("#tab/"))) return; // you've moved on (a file, More…)
    for (const b of buttons) { const on = b.dataset.tab === id; b.classList.toggle("is-on", on); b.setAttribute("aria-selected", String(on)); }
    try { sessionStorage.setItem(TAB_KEY, id); } catch { /* fine */ }
    if (location.hash !== `#tab/${id}`) history.replaceState(null, "", `${location.pathname}${location.search}#tab/${id}`);
  };
  const go = (id, smooth) => {
    const i = TABS.findIndex((t) => t.id === id);
    track.scrollTo({ left: i * track.clientWidth, behavior: smooth ? "smooth" : "auto" });
    mark(id);
  };
  let t = 0;
  track.addEventListener("scroll", () => { clearTimeout(t); t = setTimeout(() => { const i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth)); if (TABS[i]) mark(TABS[i].id); }, 80); }, { passive: true });
  show(...(notice ? [notice] : []),
    el("div", { class: "con-layer" },
      el("div", { class: "con-layer-top" }, el("p", { class: "con-note" }, "Swipe or tap a product. Tap a customer to open their file."),
        el("a", { class: "btn btn-ghost con-more-btn", href: "#more", "aria-label": "Numbers and settings" }, "More ›")),
      bar,
      track));
  requestAnimationFrame(() => go(current, false));
  const payPanel = panels[2], invPanel = panels[3];
  (payData ? Promise.resolve(payData) : loadPay()).then((d) => payPanel.set(d.error ? { error: d.error } : [...d.stores].sort(byName)));
  (invData ? Promise.resolve(invData) : loadInv()).then((d) => { invPanel.set(d.error ? { error: d.error } : [...d.stores].sort(byName)); invPanel.setChains(d.chains || []); });
}

const backLink = (label = "‹ Back") => el("a", { class: "btn btn-ghost ed-back con-file-back", href: returnTo || `#tab/${tabNow()}` }, label);
/** A labelled on/off switch (the same look as the Marlon Pro switch). */
function onOff(label, on, change, { id = null, cls = "" } = {}) {
  const box = el("input", { type: "checkbox", role: "switch", id, checked: on || null, "aria-label": label });
  const text = el("span", { class: "ed-switch-text" }, on ? "On" : "Off");
  box.addEventListener("change", async () => {
    const want = box.checked;
    box.checked = !want; // stays as it was until the change is saved
    box.disabled = true;
    const ok = await change(want).catch(() => false);
    box.disabled = false;
    if (ok) { box.checked = want; text.textContent = want ? "On" : "Off"; }
  });
  return el("div", { class: `con-switch-row ${cls}` }, el("strong", {}, label), el("label", { class: "ed-switch" }, box, el("span", { class: "ed-switch-track", "aria-hidden": "true" }), text));
}
const post = async (path, body) => {
  const r = await api(path, { method: "POST", auth: true, body }).catch(() => ({ ok: false, data: { error: "No connection. Try again when you're online." } }));
  if (r.status === 401) { setToken(""); start(); return null; }
  if (!r.ok) { alert(r.data.error || "That didn't work. Please try again."); return null; }
  return r.data;
};

/** A Marlon customer's whole file on one screen: the on/off switch, all their links with copy buttons, contact details
 *  and settings (name, phone, email, Marlon Pro, special deal, payment notices), phones and reps, payments, delete. */
function customerFile(b, back) {
  const refresh = () => back({ stay: b.id });
  const page = editPage(b, back);
  const backBtn = page.querySelector(".ed-back");
  if (backBtn && returnTo !== "#all") backBtn.textContent = `‹ ${TABS.find((t) => `#tab/${t.id}` === returnTo)?.label || "Back"}`;
  fileMode = true;
  const card = buyerCard(b, refresh);
  fileMode = false;
  card.classList.remove("con-buyer", "con-team", "card", "is-tappable");
  card.classList.add("con-file-card");
  card.querySelector(".con-buyer-head")?.remove();   // the name and badges are at the top of the file already
  card.querySelector(".con-edit-big")?.remove();      // you're on the customer's page
  for (const d of card.querySelectorAll("details.con-buyer-link")) d.open = true; // links shown, each with Copy
  const actions = [...card.querySelectorAll(":scope > .con-actions")].pop();
  const offButton = actions?.querySelector("button:not(.con-delete)");
  offButton?.remove();                                 // the switch at the top does this
  const del = actions?.querySelector(".con-delete");
  actions?.remove();
  const team = b.kind === "team";
  const sw = onOff(team ? "Company on" : "Customer on", !b.off, async (on) => {
    if (!on && !confirm(team ? `Switch off the whole company ${b.name}? The boss and every rep stop working the next time they're online.` : `Switch off ${b.name}? All their phones stop opening Marlon the next time they're online.`)) return false;
    const r = await post("/api/console/buyer-off", { id: b.id, off: !on });
    if (r) refresh();
    return Boolean(r);
  }, { id: "file-on", cls: "con-file-switch" });
  const rental = isRentalCo(b) ? rentalBox(b, refresh) : null;
  const pay = el("section", { class: "card con-card con-file-pay", "aria-labelledby": "file-h-pay" },
    el("h2", { id: "file-h-pay" }, "Payments"),
    el("dl", { class: "con-pay-counts" },
      el("dt", {}, "Paid for Marlon"), el("dd", { class: "num" }, `${money(b.amountCents)} on ${dateText(b.created)}`),
      el("dt", {}, "Marlon Pro"), el("dd", { class: "num" }, b.pro ? `${money(b.proMonthlyCents)} a month · since ${dateText(b.proSince)}` : "off"),
      el("dt", {}, "Add-on"), el("dd", { class: "num" }, b.bothTypes ? `${money(b.addonCents)} a month (both Deliveries and Rentals)` : "none"),
      el("dt", {}, "Marlon Orders"), el("dd", { class: "num" }, b.ordersOn || b.ordersCents ? `${b.ordersCents !== null && b.ordersCents !== undefined ? `${money(b.ordersCents)} one-time` : "amount not entered"}${b.ordersOn ? "" : " · switched off"}` : "off")),
    el("p", { class: "con-note" }, b.pro ? "Payment notices are under Marlon Pro above." : "Switch Marlon Pro on above to bill monthly."));
  page.querySelector(".ed-form").before(sw, ...(rental ? [rental] : []), ordersBox(b, refresh),
    el("section", { class: "card con-card con-file-links", "aria-labelledby": "file-h-links" }, el("h2", { id: "file-h-links" }, team ? "Links, phones and reps" : "Link and phones"), card));
  page.append(pay, el("div", { class: "con-actions con-file-danger" }, del));
  if (b.businessType === "rentals") staffWords(page); // a rental company has staff, not reps
  return page;
}

/** Marlon Orders (a one-time paid add-on): on/off, what they paid, their shops and orders, and the warehouse link. */
function ordersBox(b, refresh) {
  const team = b.kind === "team";
  const amount = el("input", { type: "text", inputmode: "decimal", id: "file-orders-amount", class: "con-orders-amount", autocomplete: "off", placeholder: "e.g. 250",
    value: b.ordersCents === null || b.ordersCents === undefined ? "" : String(b.ordersCents / 100), "aria-label": "Paid for Marlon Orders (one-time, US$)" });
  // The amount saves by itself when it's changed (the page keeps its one Save button, for Contact).
  const saved = el("span", { class: "con-orders-saved", role: "status", "aria-live": "polite" }, "");
  amount.addEventListener("change", async () => {
    if (!/^\d+(\.\d{1,2})?$/.test(amount.value.trim())) { saved.textContent = amount.value.trim() ? "Type a number, e.g. 250" : ""; return; }
    saved.textContent = "Saving…";
    const r = await post("/api/console/orders", { id: b.id, on: b.ordersOn, amount: amount.value.trim() });
    saved.textContent = r ? "Saved" : "Not saved. Try again.";
  });
  const box = el("section", { class: "card con-card con-orders-box", id: "file-orders", "aria-labelledby": "file-h-orders" },
    el("h2", { id: "file-h-orders" }, "Marlon Orders"),
    el("p", { class: "con-note" }, "One-time paid add-on. Each shop gets a private order link from its rep (4-number ordering password, no prices shown). Orders land on the rep's phone, the boss dashboard and, if switched on, the warehouse link. Switch it on once they've paid; while it's off they see nothing of it."),
    onOff("Marlon Orders on", b.ordersOn, async (on) => {
      if (!on && !confirm(`Switch off Marlon Orders for ${b.name}? Their shops' order links stop working and the Orders screens disappear. Nothing is deleted: switching it back on brings everything back.`)) return false;
      const r = await post("/api/console/orders", { id: b.id, on, amount: amount.value });
      if (r) refresh();
      return Boolean(r);
    }, { id: "file-orders-on", cls: "con-orders-switch" }),
    el("label", { class: "con-orders-paid" }, el("span", {}, "Paid for Orders (one-time, US$)"), el("span", { class: "con-orders-paid-row" }, amount, saved)),
    el("dl", { class: "con-pay-counts con-orders-counts" },
      el("dt", {}, "Since"), el("dd", {}, b.ordersSince ? dateText(b.ordersSince) : "—"),
      el("dt", {}, "Shop links"), el("dd", { class: "num", id: "file-orders-shops" }, fmt(b.shopLinks || 0)),
      el("dt", {}, "Orders"), el("dd", { class: "num", id: "file-orders-count" }, fmt(b.shopOrders || 0))));
  if (!team) { box.append(el("p", { class: "con-note" }, "The warehouse link is for team companies (with reps).")); return box; }
  box.append(el("h3", {}, "Warehouse link"),
    el("p", { class: "con-note" }, `For bigger companies (about 5 or more reps; this one has ${b.devices}). The warehouse sees only orders to pack: items, quantities, shop and delivery date. No prices, no sales.`),
    onOff("Warehouse link on", b.warehouseOn, async (on) => {
      if (on && !b.ordersOn) { alert("Switch Marlon Orders on first."); return false; }
      const r = await post("/api/console/warehouse", { id: b.id, on });
      if (r) refresh();
      return Boolean(r);
    }, { id: "file-wh-on", cls: "con-wh-switch" }));
  if (b.warehouseOn && b.whKey) {
    box.append(el("div", { class: "con-wh-link" }, linkBox(`${location.origin}/w?k=${b.whKey}`)),
      el("button", { type: "button", class: "btn btn-ghost", id: "file-wh-renew", onclick: async () => {
        if (!confirm("Make a new warehouse link? The old one stops working at once.")) return;
        if (await post("/api/console/warehouse", { id: b.id, renew: true })) refresh();
      } }, "New warehouse link (the old one stops)"));
  }
  return box;
}

/** The owner's view (Invoicing tab): which companies have Marlon Orders on, with their shops and orders. */
function ordersOverview(buyers) {
  const list = buyers.buyers.filter((b) => b.ordersOn || b.shopLinks).sort(byName);
  if (!list.length) return null;
  const paid = list.reduce((t, b) => t + (b.ordersCents || 0), 0);
  return el("section", { class: "con-orders-overview", id: "con-orders-overview" },
    el("h3", { class: "con-sub-h" }, `Marlon Orders (${list.filter((b) => b.ordersOn).length} on · ${money(paid)} paid, one-time)`),
    el("ul", { class: "con-list", "data-list": "orders" }, list.map((b) => row({ name: b.name, id: b.id, kind: "buyer", href: `#buyer/${b.id}`, off: !b.ordersOn || b.off,
      sub: `${fmt(b.shopLinks || 0)} shop${b.shopLinks === 1 ? "" : "s"} · ${fmt(b.shopOrders || 0)} order${b.shopOrders === 1 ? "" : "s"}${b.kind === "team" ? ` · warehouse ${b.warehouseOn ? "on" : "off"}` : ""}`,
      badges: [[b.ordersOn ? "Orders on" : "Orders off", b.ordersOn ? "con-badge-orders" : ""], b.warehouseOn ? ["Warehouse", "con-badge-team"] : null] }))),
    el("h3", { class: "con-sub-h" }, "Customers"));
}

/** "rep" → "staff" in every word of a rental company's file (and its buttons' labels). */
const toStaff = (t) => String(t).replace(/\breps'/g, "staff's").replace(/\ba rep\b/g, "staff").replace(/\bnew rep\b/g, "new staff member").replace(/\bsales reps?\b/g, "staff")
  .replace(/\bReps\b/g, "Staff").replace(/\breps\b/g, "staff").replace(/\bRep\b/g, "Staff").replace(/\brep\b/g, "staff");
function staffWords(node) {
  const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) { const v = toStaff(t.nodeValue); if (v !== t.nodeValue) t.nodeValue = v; }
  for (const e of node.querySelectorAll("[aria-label]")) e.setAttribute("aria-label", toStaff(e.getAttribute("aria-label")));
}

/** A rental company's package: owner dashboard link, staff link and booking link (with its on/off switch). */
function rentalBox(b, refresh) {
  const box = el("section", { class: "card con-card con-rental-box", "aria-labelledby": "file-h-rent" }, el("h2", { id: "file-h-rent" }, "Rental links"));
  if (!b.bookKey) {
    box.append(el("p", { class: "con-note" }, b.kind === "team" ? "This rental company was made before booking links. Make its booking link: customers book online and the bookings land in its owner dashboard."
      : "A booking link needs the owner dashboard, which only team companies have. Make a new rental company (Rentals tab) to get all three links."),
    b.kind === "team" ? el("button", { type: "button", class: "btn btn-primary con-make-booking", onclick: async () => { if (await post("/api/console/booking-make", { id: b.id })) refresh(); } }, "Make booking link") : null);
    return box;
  }
  const book = `${location.origin}/book?c=${b.bookKey}`;
  box.append(
    el("h3", {}, "Owner dashboard"), el("p", { class: "con-note" }, "For the owner: bookings, items, staff and invoices."), el("div", { class: "con-owner-link" }, linkBox(bossLinkFor(b.bossKey))),
    ...b.slots.map((x) => [el("h3", {}, b.slots.length > 1 ? `Staff link ${x.n}` : "Staff link"), el("p", { class: "con-note" }, "For the staff phone: rental invoices and agreements. Works on one phone."), el("div", { class: "con-staff-link" }, linkBox(`${location.origin}/?k=${x.key}`))]).flat(),
    el("h3", {}, "Booking link"),
    el("p", { class: "con-note" }, `For their customers: website, Instagram or WhatsApp. ${b.bookingsNew ? `${b.bookingsNew} new booking${b.bookingsNew === 1 ? "" : "s"} waiting in their owner dashboard.` : ""}`),
    el("div", { class: "con-booking-link" }, linkBox(book)),
    onOff("Booking link on", !b.bookOff, async (on) => {
      if (!on && !confirm(`Switch off ${b.name}'s booking link? Customers who open it see “bookings are closed”. Bookings already made are kept.`)) return false;
      const r = await post("/api/console/booking", { id: b.id, off: !on });
      if (r) refresh();
      return Boolean(r);
    }, { id: "file-booking-on", cls: "con-booking-switch" }));
  return box;
}

/** A Marlon Pay store's file: everything on its card (links with copy, paid, store on/off, pay link, boss device). */
async function payFile(id, notice) {
  const d = payData || await loadPay();
  const st = (d.stores || []).find((x) => x.id === id);
  const msg = el("p", { class: "con-error", role: "alert", hidden: true });
  if (!st) { show(backLink(), el("p", { class: "con-note" }, d.error || "That store isn't there any more.")); return; }
  const again = async () => { await loadPay(); payFile(id); };
  const card = payStoreCard(st, again, msg);
  card.classList.add("con-file-card");
  card.querySelector(".pay-store-off")?.remove();
  show(...(notice ? [notice] : []), el("div", { class: "ed-page con-file", "data-kind": "pay", "data-id": st.id },
    backLink("‹ Marlon Pay"),
    el("div", { class: "ed-title" }, el("h1", {}, st.name), el("span", { class: "con-badge con-badge-off" }, "Marlon Pay")),
    onOff("Store on", !st.off, async (on) => {
      if (!on && !confirm(`Switch off ${st.name}? Nobody can use the store until you switch it on again.`)) return false;
      const r = await post("/api/console/pay/set", { id: st.id, off: !on });
      if (r) again();
      return Boolean(r);
    }, { id: "file-on", cls: "con-file-switch" }),
    msg, card));
  window.scrollTo(0, 0);
}

/** A Marlon Inventory store's file: the owner link (copy, on/off, new link), paid, "Link Marlon invoicing", import. */
async function invFile(id, notice, flash = "") {
  const d = invData || await loadInv();
  const st = (d.stores || []).find((x) => x.id === id);
  if (!st) { show(backLink(), el("p", { class: "con-note" }, d.error || "That store isn't there any more.")); return; }
  const again = async (text = "") => { await loadInv(); invFile(id, null, text); };
  const ownerLink = `${d.invOrigin || INV_ORIGIN}/?k=${st.ownerKey}`;
  const say = el("p", { class: `con-note inv-msg${flash ? " is-ok" : ""}`, role: "status" }, flash);
  // "Link Marlon invoicing": the same switch and company picker as Inventory's own console, the same server code.
  const pick = el("div", { class: "inv-mpick", hidden: true });
  const linkSw = el("input", { type: "checkbox", role: "switch", id: "inv-marlon", checked: st.marlon ? true : null, "aria-label": `Link Marlon invoicing for ${st.name}` });
  linkSw.addEventListener("change", async () => {
    if (!linkSw.checked) {
      linkSw.checked = true;
      if (!confirm("Unlink Marlon invoicing? Marlon goes back to its own product list and invoices stop taking stock off here. Nothing is deleted.")) return;
      const r = await inv("marlon-link", { id: st.id, buyer: null });
      if (r.error) { alert(r.error); return; }
      again("Unlinked.");
      return;
    }
    linkSw.checked = false;
    pick.hidden = false; pick.replaceChildren("Loading Marlon companies…");
    const c = await inv("marlon-companies");
    if (c.error) { pick.replaceChildren(c.error); return; }
    if (!c.companies.length) { pick.replaceChildren("No Marlon companies yet. Create the company first (Marlon invoicing tab)."); return; }
    const sel = el("select", { id: "inv-company", "aria-label": "Marlon company" }, el("option", { value: "" }, "Choose the Marlon company…"),
      c.companies.map((x) => el("option", { value: x.id }, `${x.name}${x.kind === "team" ? " (team)" : ""}${x.invStore && x.invStore !== st.id ? " · linked to another store" : ""}`)));
    const go = el("button", { type: "button", class: "btn btn-primary btn-small", id: "inv-link-go", onclick: async () => {
      if (!sel.value) { alert("Choose the Marlon company first."); return; }
      go.disabled = true; go.textContent = "Linking…";
      const r = await inv("marlon-link", { id: st.id, buyer: sel.value });
      if (r.error) { alert(r.error); go.disabled = false; go.textContent = "Link"; return; }
      again(`Linked ${r.store.name} to ${r.store.marlon.name}. Marlon products merged: ${r.merged.added} added, ${r.merged.matched} already in the store (no duplicates).`);
    } }, "Link");
    pick.replaceChildren(sel, " ", go, " ", el("button", { type: "button", class: "btn btn-ghost btn-small", onclick: () => { pick.hidden = true; } }, "Cancel"));
  });
  const loc = el("input", { type: "text", id: "inv-loc", maxlength: "80", placeholder: "Location (blank = the main one)" });
  const text = el("textarea", { id: "inv-import", rows: "8", placeholder: "Samsung A15 charger 20\nScreen protector iPhone 14, 35" });
  const res = el("p", { class: "con-note inv-import-res", role: "status" });
  const CHECKOUTS = { square: "Square", shopify: "Shopify POS", lightspeed: "Lightspeed", loyverse: "Loyverse", clover: "Clover", marlon: "Marlon", api: "API", file: "Sales file" };
  const setStore = async (change) => { const r = await inv("set", { id: st.id, ...change }); if (r.error) { alert(r.error); return false; } return true; };
  show(...(notice ? [notice] : []), el("div", { class: "ed-page con-file", "data-kind": "inv", "data-id": st.id },
    backLink("‹ Marlon Inventory"),
    el("div", { class: "ed-title" }, el("h1", {}, st.name), el("span", { class: `con-badge ${st.paid ? "con-badge-pro" : "con-badge-off"}` }, st.paid ? "Paid" : "Unpaid")),
    el("p", { class: "con-note" }, `${st.products.toLocaleString()} products · ${Number(st.units).toLocaleString()} units in stock · ${st.locations} location${st.locations === 1 ? "" : "s"} · checkout: ${CHECKOUTS[st.checkout] || "not set"} · ${st.moves.toLocaleString()} stock moves · created ${st.created ? dateText(st.created) : "—"} · last used ${st.lastActive ? dateText(st.lastActive) : "never"}`),
    say,
    onOff("Owner link on", !st.ownerOff, async (on) => { const ok = await setStore({ ownerOff: !on }); if (ok) again(); return ok; }, { id: "file-on", cls: "con-file-switch" }),
    el("section", { class: "card con-card", "aria-labelledby": "inv-h-link" }, el("h2", { id: "inv-h-link" }, "Owner link"),
      el("p", { class: "con-note" }, st.ownerOff ? "Switched off: the store can't open Marlon Inventory until it's on again." : "Send it to the store owner: their whole inventory, on their phone."),
      linkBox(ownerLink),
      el("div", { class: "con-actions" }, el("button", { type: "button", class: "btn btn-small inv-new-owner", onclick: async () => {
        if (!confirm("Make a new link? The old link stops working at once; send the new one to the store.")) return;
        if (await setStore({ newOwner: true })) again("New link made. Copy it and send it to the store.");
      } }, "New owner link"))),
    el("section", { class: "card con-card inv-power-card", "aria-labelledby": "inv-h-power" }, el("h2", { id: "inv-h-power" }, "Power Dashboard"),
      st.chain ? el("p", { class: "con-note" }, "Part of ", el("a", { href: `#power/${st.chain.id}` }, st.chain.name), "'s Power Dashboard.")
        : (d.chains || []).length ? el("div", { class: "con-actions" }, ...(() => {
          const ps = el("select", { id: "inv-power-chain", "aria-label": "Power Dashboard" }, el("option", { value: "" }, "Attach to a Power Dashboard…"), d.chains.map((c) => el("option", { value: c.id }, c.name)));
          return [ps, el("button", { type: "button", class: "btn btn-small", id: "inv-power-go", onclick: async () => {
            if (!ps.value) { alert("Choose the Power Dashboard."); return; }
            const r = await inv("chain-store", { chain: ps.value, store: st.id, attach: true });
            if (r.error) { alert(r.error); return; }
            again(`Attached to ${r.chain.name}'s Power Dashboard.`);
          } }, "Attach")];
        })()) : el("p", { class: "con-note" }, "Not part of a store chain. Make a Power Dashboard from the Marlon Inventory tab to give a chain's boss all his stores on one link.")),
    el("section", { class: "card con-card inv-marlon-card", "aria-labelledby": "inv-h-marlon" }, el("h2", { id: "inv-h-marlon" }, "Link Marlon invoicing"),
      el("div", { class: "con-switch-row" }, el("strong", {}, "Linked"), el("label", { class: "ed-switch" }, linkSw, el("span", { class: "ed-switch-track", "aria-hidden": "true" }), el("span", { class: "ed-switch-text" }, st.marlon ? "On" : "Off"))),
      el("p", { class: "con-note inv-marlon-state" }, st.marlon ? `Linked to ${st.marlon.name} since ${dateText(st.marlon.at)}. One product list; every Marlon invoice takes stock off here.` : "Off. Switch on to link this store to the Marlon company that owns it."),
      pick),
    el("section", { class: "card con-card", "aria-labelledby": "inv-h-pay" }, el("h2", { id: "inv-h-pay" }, "Payment"),
      onOff(`Paid (US$${d.price || 149}, one-time)`, st.paid, async (on) => { const ok = await setStore({ paid: on }); if (ok) again(); return ok; }, { id: "inv-paid", cls: "inv-paid-switch" })),
    el("details", { class: "card con-card inv-import-card" }, el("summary", {}, "Import products"),
      el("p", { class: "con-note" }, "One product per line: name and count (e.g. \"iPhone 13 case black 12\"). A name already in the store gets its count at that location set to the new number."),
      el("label", { class: "con-field" }, "Location", loc), el("label", { class: "con-field" }, "Products", text),
      el("button", { type: "button", class: "btn btn-primary", id: "inv-import-go", onclick: async (e) => {
        const btn = e.currentTarget; // (e.currentTarget is empty once the server has answered)
        btn.disabled = true;
        const r = await inv("import", { id: st.id, text: text.value, location: loc.value });
        btn.disabled = false;
        if (r.error) { res.textContent = r.error; return; }
        const line = `Loaded ${r.lines} products into ${r.location}: ${r.added} new, ${r.updated} count changed, ${r.same} unchanged. The store now has ${r.store.products} products, ${r.store.units} units.${r.noCount.length ? ` No count found (loaded as 0): ${r.noCount.join(", ")}.` : ""}`;
        text.value = ""; again(line);
      } }, `Load into ${st.name}`), res)));
  window.scrollTo(0, 0);
}
const INV_ORIGIN = "https://marlon-inventory.marlon615.workers.dev";

/** A Power Dashboard's file: its link (copy, on/off, move to a new phone), its phones, and the chain's stores (attach, remove). */
async function powerFile(id, notice, flash = "") {
  const d = invData || await loadInv();
  const c = (d.chains || []).find((x) => x.id === id);
  if (!c) { show(backLink("‹ Marlon Inventory"), el("p", { class: "con-note" }, d.error || "That Power Dashboard isn't there any more.")); return; }
  const again = async (text = "") => { await loadInv(); powerFile(id, null, text); };
  const link = `${d.invOrigin || INV_ORIGIN}/power?k=${c.powerKey}`;
  const set = async (change) => { const r = await inv("chain-set", { chain: c.id, ...change }); if (r.error) { alert(r.error); return null; } return r; };
  const attachTo = async (store, attach) => { const r = await inv("chain-store", { chain: c.id, store, attach }); if (r.error) { alert(r.error); return null; } return r; };
  const inChain = new Set(c.stores.map((s) => s.id)), others = [...(d.stores || [])].filter((s) => !inChain.has(s.id)).sort(byName);
  const sel = el("select", { id: "power-attach-store", "aria-label": "Store to attach" }, el("option", { value: "" }, others.length ? "Choose a store to attach…" : "Every store is attached"),
    others.map((s) => el("option", { value: s.id }, `${s.name}${s.chain ? ` (now in ${s.chain.name})` : ""}${s.paid ? "" : " · unpaid"}`)));
  const active = c.phones.filter((p) => !p.off);
  show(...(notice ? [notice] : []), el("div", { class: "ed-page con-file", "data-kind": "power", "data-id": c.id },
    backLink("‹ Marlon Inventory"),
    el("div", { class: "ed-title" }, el("h1", {}, c.name), el("span", { class: "con-badge con-badge-power" }, "Power Dashboard")),
    el("p", { class: "con-note" }, `${c.stores.length} store${c.stores.length === 1 ? "" : "s"} · ${active.length} of ${c.places} phones in use · made ${dateText(c.created)} · last used ${c.lastActive ? dateText(c.lastActive) : "never"}`),
    el("p", { class: `con-note inv-msg${flash ? " is-ok" : ""}`, role: "status" }, flash),
    onOff("Power Dashboard on", !c.off, async (on) => {
      if (!on && !confirm(`Switch off ${c.name}'s Power Dashboard? It stops on every phone at once. The store links keep working.`)) return false;
      const ok = Boolean(await set({ off: !on })); if (ok) again(on ? "Switched on." : "Switched off."); return ok;
    }, { id: "power-on", cls: "con-file-switch" }),
    el("section", { class: "card con-card", "aria-labelledby": "power-h-link" }, el("h2", { id: "power-h-link" }, "Power Dashboard link"),
      el("p", { class: "con-note" }, c.off ? "Switched off: it doesn't open until it's on again." : `Send it to the boss. It opens on up to ${c.places} phones (on iPhone, Safari and the Home Screen icon count as two).`),
      linkBox(link),
      el("h3", { class: "con-sub-h" }, `Phones (${active.length} of ${c.places})`),
      active.length ? el("ul", { class: "con-phones power-phones" }, active.map((p) => el("li", {}, el("strong", {}, p.label ? p.label.replace(/^Mozilla\/5\.0 \(([^;)]+).*/, "$1") : "Phone"), el("small", { class: "con-note" }, ` · first opened ${dateText(p.firstAt)} · last used ${dateText(p.lastAt)}`))))
        : el("p", { class: "con-note" }, "Not opened on a phone yet."),
      el("div", { class: "con-actions" },
        el("button", { type: "button", class: "btn btn-small power-move", id: "power-move", onclick: async () => {
          if (!confirm("Move the Power Dashboard to a new phone? It stops on the phones using it now; the next phone that opens the same link takes its place.")) return;
          if (await set({ move: true })) again("Done. The same link now opens on the boss's new phone (up to 2).");
        } }, "Move to a new phone"),
        el("button", { type: "button", class: "btn btn-small btn-ghost power-newkey", onclick: async () => {
          if (!confirm("Make a new link? The old link stops at once on every phone; send the new one to the boss.")) return;
          if (await set({ newKey: true })) again("New link made. Copy it and send it to the boss.");
        } }, "New link"))),
    el("section", { class: "card con-card", "aria-labelledby": "power-h-stores" }, el("h2", { id: "power-h-stores" }, "Stores in this chain"),
      el("p", { class: "con-note" }, "Each store attached here shows on the boss's dashboard straight away. The store's own manager link keeps working."),
      c.stores.length ? el("ul", { class: "con-list power-stores" }, c.stores.map((s) => el("li", { class: "power-store" },
        el("span", { class: "con-row-main" }, el("strong", { class: "con-row-name" }, s.name), el("small", { class: "con-row-sub" }, [s.paid ? "Paid" : "Unpaid", s.ownerOff ? "manager link off" : "manager link on"].join(" · "))),
        el("button", { type: "button", class: "btn btn-small btn-ghost power-detach", "data-store": s.id, onclick: async () => {
          if (!confirm(`Take ${s.name} off ${c.name}'s Power Dashboard? Nothing in the store is deleted.`)) return;
          if (await attachTo(s.id, false)) again(`${s.name} taken off.`);
        } }, "Remove"))))
        : el("p", { class: "con-note" }, "No stores attached yet."),
      el("div", { class: "con-actions power-attach" }, sel, el("button", { type: "button", class: "btn btn-primary btn-small", id: "power-attach", onclick: async (e) => {
        if (!sel.value) { alert("Choose the store first."); return; }
        e.currentTarget.disabled = true;
        const r = await attachTo(sel.value, true);
        if (r) again(`${(d.stores || []).find((s) => s.id === sel.value)?.name || "Store"} attached${r.movedFrom ? ` (moved from ${r.movedFrom})` : ""}. It shows on the dashboard now.`);
        else e.currentTarget.disabled = false;
      } }, "Attach")))));
  window.scrollTo(0, 0);
}

/** "+ New …" from a tab: the form, then the new links right there. */
function newScreen(tab, buyers, notice) {
  const top = (title) => [backLink(), el("div", { class: "ed-title" }, el("h1", {}, title))];
  if (tab === "invoicing") {
    show(...(notice ? [notice] : []), el("div", { class: "ed-page con-file" }, ...top("New customer"),
      newBuyerForm(async (r) => { await reloadBuyers(); show(el("div", { class: "ed-page con-file" }, ...top("New customer"), createdCard(r), openFile(r.buyer.id))); })));
    return;
  }
  if (tab === "rentals") {
    const name = el("input", { type: "text", id: "rent-name", maxlength: "80", autocomplete: "off", autocapitalize: "words", placeholder: "e.g. Island Party Rentals" });
    const amount = el("input", { type: "text", id: "rent-amount", inputmode: "decimal", autocomplete: "off", placeholder: "0.00" });
    const phone = el("input", { type: "tel", id: "rent-phone", maxlength: "40", autocomplete: "off", placeholder: "+1 876 555 0123" });
    const email = el("input", { type: "email", id: "rent-email", maxlength: "120", autocomplete: "off", placeholder: "name@example.com" });
    const err = el("p", { class: "con-error", role: "alert", hidden: true });
    const go = el("button", { type: "submit", class: "btn btn-primary btn-block", id: "rent-create" }, "Create rental company and its 3 links");
    show(el("div", { class: "ed-page con-file" }, ...top("New rental company"),
      el("form", { class: "card con-card con-rent-new", novalidate: true, onsubmit: async (e) => {
        e.preventDefault(); err.hidden = true;
        const bad = cleanPhone(phone.value).error || cleanEmail(email.value).error;
        if (bad) { err.textContent = bad; err.hidden = false; return; }
        go.disabled = true;
        const r = await api("/api/console/rental-company", { method: "POST", auth: true, body: { name: name.value, amount: amount.value, phone: phone.value, email: email.value } }).catch(() => ({ ok: false, data: { error: "No connection. Try again when you're online." } }));
        go.disabled = false;
        if (r.status === 401) { setToken(""); start(); return; }
        if (!r.ok) { err.textContent = r.data.error || "That didn't work."; err.hidden = false; return; }
        await reloadBuyers();
        show(el("div", { class: "ed-page con-file" }, ...top("New rental company"),
          el("div", { class: "card con-card con-created con-rent-created" }, el("h2", {}, `Links for ${r.data.buyer.name}`),
            el("p", { class: "con-note" }, `Paid ${money(r.data.buyer.amountCents)}. All three were made together. They're also in the company's file.`),
            el("h3", {}, "Owner dashboard link (for the owner)"), el("div", { class: "con-owner-link" }, linkBox(r.data.ownerLink)),
            el("h3", {}, "Staff link (one staff phone)"), el("div", { class: "con-staff-link" }, linkBox(r.data.staffLink)),
            el("h3", {}, "Booking link (for their customers)"), el("div", { class: "con-booking-link" }, linkBox(r.data.bookingLink))),
          openFile(r.data.buyer.id)));
      } },
      el("p", { class: "con-note" }, "One package: the owner dashboard link, one staff link and the booking link, made together. The owner adds the items customers can book in their dashboard."),
      el("label", { class: "con-field" }, "Company name", name),
      el("label", { class: "con-field" }, "How much did they pay?", el("span", { class: "con-money" }, el("span", { "aria-hidden": "true" }, "$"), amount)),
      el("label", { class: "con-field" }, el("span", {}, "Their phone ", el("small", {}, "(optional, with country code)")), phone),
      el("label", { class: "con-field" }, el("span", {}, "Their email ", el("small", {}, "(optional)")), email),
      err, go)));
    return;
  }
  if (tab === "power") {
    const name = el("input", { type: "text", id: "power-new-name", maxlength: "80", autocomplete: "off", autocapitalize: "words", placeholder: "e.g. S and S Phone Stores" });
    const err = el("p", { class: "con-error", role: "alert", hidden: true });
    show(el("div", { class: "ed-page con-file" }, backLink("‹ Marlon Inventory"), el("div", { class: "ed-title" }, el("h1", {}, "New Power Dashboard")),
      el("form", { class: "card con-card", novalidate: true, onsubmit: async (e) => {
        e.preventDefault(); err.hidden = true;
        const x = await inv("chain-create", { name: name.value });
        if (x.error) { err.textContent = x.error; err.hidden = false; return; }
        await loadInv();
        returnTo = "#tab/inventory"; history.replaceState(null, "", `#power/${x.chain.id}`);
        powerFile(x.chain.id, null, `Made the Power Dashboard for ${x.chain.name}. Now attach the chain's stores below, then send the boss the link.`);
      } },
      el("label", { class: "con-field" }, "Chain name", name),
      el("p", { class: "con-note" }, "One link for the boss of a store chain: every store's stock, prices, sales, low stock, activity and reports, with full control. It opens on up to 2 phones. Next you attach the chain's Inventory stores."),
      err, el("button", { type: "submit", class: "btn btn-primary btn-block", id: "power-create" }, "Create"))));
    return;
  }
  if (tab === "pay" || tab === "inventory") {
    const name = el("input", { type: "text", id: `${tab}-new-name`, maxlength: "80", autocomplete: "off", autocapitalize: "words", placeholder: tab === "pay" ? "e.g. Hill Top Grocery" : "e.g. Phone Shop Downtown" });
    const err = el("p", { class: "con-error", role: "alert", hidden: true });
    show(el("div", { class: "ed-page con-file" }, ...top(tab === "pay" ? "New Marlon Pay store" : "New Marlon Inventory store"),
      el("form", { class: "card con-card", novalidate: true, onsubmit: async (e) => {
        e.preventDefault(); err.hidden = true;
        if (tab === "pay") {
          const x = await api("/api/console/pay", { method: "POST", auth: true, body: { name: name.value } }).catch(() => null);
          if (!x?.ok) { err.textContent = x?.data?.error || "That didn't work."; err.hidden = false; return; }
          await loadPay();
          returnTo = "#tab/pay"; location.hash = `#pay/${x.data.store.id}`;
        } else {
          const x = await inv("create", { name: name.value });
          if (x.error) { err.textContent = x.error; err.hidden = false; return; }
          await loadInv();
          returnTo = "#tab/inventory"; history.replaceState(null, "", `#inv/${x.store.id}`);
          invFile(x.store.id, null, `Created ${x.store.name}. It starts unpaid: switch Paid on once they've paid.`);
        }
      } },
      el("label", { class: "con-field" }, "Store name", name),
      el("p", { class: "con-note" }, tab === "pay" ? "Makes the store and its two links: the boss link and the store pay link. It can't be used until you mark it paid." : "Makes the store and its owner link. It starts unpaid."),
      err, el("button", { type: "submit", class: "btn btn-primary btn-block", id: `${tab}-create` }, "Create"))));
    return;
  }
  history.replaceState(null, "", `#tab/${tabNow()}`);
  render(lastStats, lastBuyers);
}
const openFile = (id) => el("a", { class: "btn btn-block con-open-file", href: `#buyer/${id}`, onclick: () => { returnTo = `#tab/${tabNow()}`; } }, "Open their file ›");
async function reloadBuyers() { const b = await api("/api/console/buyers", { auth: true }).catch(() => ({ ok: false })); if (b.ok) lastBuyers = b.data; }

/** "More": the money, the anonymous counts, team discounts, what blocked phones are told, terms, everything on one page. */
function moreScreen(st, buyers) {
  charts.clear();
  show(el("div", { class: "con-more" },
    backLink(),
    el("h2", {}, "Numbers and settings"),
    ...moneyTiles(buyers),
    ...statsNodes(st),
    tiersCard(buyers.teamTiers),
    contactForm(buyers.contact, () => load()),
    termsLinks(),
    el("div", { class: "con-actions" },
      el("a", { class: "btn con-all-btn", href: "#all" }, "Everything on one page"),
      el("button", { type: "button", class: "btn", onclick: () => load() }, "Refresh"),
      lockButton())));
  for (const c of charts) c.draw();
  window.scrollTo(0, 0);
}

async function load(notice = null) {
  payData = null; invData = null; // Pay and Inventory stores load again with the tabs
  const fail = () => ({ ok: false, status: 0, data: {} });
  const [r, b] = await Promise.all([api("/api/console/stats", { auth: true }).catch(fail), api("/api/console/buyers", { auth: true }).catch(fail)]);
  if (r.ok && b.ok) { render(r.data, b.data, notice); if (notice) window.scrollTo(0, 0); return; }
  if (r.status === 401 || b.status === 401) { setToken(""); start(); return; }
  show(el("p", { class: "con-error" }, r.data.error || "Couldn't load the numbers. Check the connection and try again."), el("button", { type: "button", class: "btn", onclick: () => load() }, "Try again"));
}

async function start() {
  if (getToken()) { load(); return; }
  const r = await api("/api/console/state").catch(() => ({ ok: false, data: {} }));
  if (!r.ok) { show(el("p", { class: "con-error" }, r.data.error || "Couldn't reach the console. Check the connection and try again.")); return; }
  gate(Boolean(r.data.claimed));
}

start();
window.__console = { ready: true };

// ── Pull down to refresh, on every screen of the console ────────────────────────────────────────────────────
// A Home Screen app has no pull-to-refresh of its own (and the browser's would reload the whole page), so the console
// does it itself: pull down from the top and everything is loaded again from the server (customers, counts, Marlon
// Pay stores), without closing the app. If you're part-way through editing, it asks first.
document.addEventListener("input", (e) => { if (e.target.closest?.("form, .con-edit, .con-card")) consoleDirty = true; });
async function refreshAll() {
  if (consoleDirty && document.querySelector("input:not([readonly]):not([type=hidden]), textarea, select") && !confirm("Refresh and lose the changes you haven't saved?")) return;
  consoleDirty = false;
  if (getToken()) await load(); else await start();
}
window.__consoleRefresh = refreshAll;
(function pullToRefresh() {
  const TRIGGER = 70, MAX = 110;
  const label = el("span", { class: "con-ptr-text" }, "Pull to refresh");
  const bar = el("div", { class: "con-ptr", id: "con-ptr", "aria-hidden": "true" }, el("span", { class: "con-ptr-spin" }), label);
  document.body.prepend(bar);
  let startY = null, pull = 0, busy = false;
  const set = (px) => { pull = px; bar.style.transform = `translateY(${Math.round(px - 56)}px)`; bar.style.opacity = px > 0 || busy ? "1" : "0"; bar.classList.toggle("is-ready", px >= TRIGGER); label.textContent = busy ? "Refreshing…" : px >= TRIGGER ? "Release to refresh" : "Pull to refresh"; };
  const atTop = () => (document.scrollingElement || document.documentElement).scrollTop <= 0;
  addEventListener("touchstart", (e) => {
    startY = !busy && e.touches.length === 1 && atTop() && !document.querySelector("dialog[open]") ? e.touches[0].clientY : null;
  }, { passive: true });
  addEventListener("touchmove", (e) => {
    if (startY === null) return;
    const d = e.touches[0].clientY - startY;
    if (d <= 0 || !atTop()) { if (pull) set(0); return; }
    if (e.cancelable) e.preventDefault(); // our pull, not the page's bounce
    bar.classList.add("is-pulling");
    set(Math.min(MAX, d * 0.5));
  }, { passive: false });
  const end = async () => {
    if (startY === null) return;
    startY = null;
    bar.classList.remove("is-pulling");
    if (pull < TRIGGER) { set(0); return; }
    busy = true; bar.classList.add("is-busy"); set(TRIGGER);
    try { await refreshAll(); } finally { busy = false; bar.classList.remove("is-busy"); set(0); }
  };
  addEventListener("touchend", end); addEventListener("touchcancel", end);
})();

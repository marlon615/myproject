/**
 * Marlon Pay · the owner's PIN (like Marlon's owner dashboard). Asked before the Dashboard, Staff and Records screens
 * on the owner's device; staff links never see those screens.
 *   - 4 to 6 digits, kept only as a salted PBKDF2-SHA-256 hash (210,000 rounds) on this device.
 *   - 5 wrong tries, then a 30-second wait that doubles after each further wrong PIN, up to an hour.
 *   - Locks when the app is hidden (switched away from, phone locked) and after 5 minutes without activity.
 *   - Forgot PIN: type RESET to choose a new one. Records are never touched; the dashboard shows when it was reset.
 */
import { meta } from "./db.js";
import { h, put } from "./util.js";

const ITER = 210000, FREE_TRIES = 5, FIRST_WAIT = 30000, MAX_WAIT = 3600000, IDLE = 5 * 60 * 1000;
let unlockedUntil = 0;
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
async function derive(pin, salt, iter) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256));
}
async function matches(pin, rec) {
  const got = await derive(pin, unb64(rec.salt), rec.iter), want = unb64(rec.hash);
  let d = got.length ^ want.length; for (let i = 0; i < got.length; i++) d |= got[i] ^ (want[i] ?? 0);
  return d === 0;
}
async function savePin(pin, reset) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await meta.set("pin", { salt: b64(salt), hash: b64(await derive(pin, salt, ITER)), iter: ITER, len: pin.length });
  await meta.set("pinFails", { n: 0, until: 0 });
  if (reset) await meta.set("pinResetAt", new Date().toISOString());
}

export const pinUnlocked = () => Date.now() < unlockedUntil;
export const touchPin = () => { if (pinUnlocked()) unlockedUntil = Date.now() + IDLE; };
export const lockPin = () => { unlockedUntil = 0; };
export const pinResetAt = () => meta.get("pinResetAt");
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") lockPin(); });
for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, touchPin, { passive: true });

/** The keypad, inside `box`. Calls onDone() once the PIN is right (or a new one is set). */
export async function pinScreen(box, onDone) {
  const rec = await meta.get("pin");
  const st = { mode: rec ? "unlock" : "create", first: "", entry: "", len: rec?.len || 0, msg: "", busy: false };
  const dots = h("div", { class: "pin-dots", "aria-hidden": "true" });
  const title = h("h1", { class: "title center", id: "pin-title" });
  const help = h("p", { class: "center muted", id: "pin-help" });
  const msg = h("p", { class: "center error", id: "pin-msg", role: "alert" });
  const okBtn = h("button", { type: "button", class: "btn btn-primary btn-xl", id: "pin-ok", onclick: () => submit() }, "Continue");
  const forgot = h("button", { type: "button", class: "btn btn-ghost", id: "pin-forgot", onclick: () => forgotPin() }, "Forgot PIN?");
  const draw = async () => {
    title.textContent = { unlock: "Enter your PIN", create: "Choose an owner PIN", confirm: "Enter the same PIN again", reset: "Choose a new PIN", "confirm-reset": "Enter the new PIN again" }[st.mode];
    help.textContent = st.mode === "unlock" ? "Only the owner can open the dashboard, staff links and all records." : st.mode.startsWith("confirm") ? "Just to be sure." : "4 to 6 digits. You'll enter it to open the dashboard, staff links and records on this device.";
    const shown = st.mode === "unlock" && st.len ? st.len : Math.max(4, st.entry.length);
    put(dots, Array.from({ length: shown }, (_, i) => h("span", { class: i < st.entry.length ? "is-on" : "" })));
    msg.textContent = st.msg;
    okBtn.hidden = st.mode === "unlock";
    okBtn.disabled = st.entry.length < 4;
    forgot.hidden = st.mode !== "unlock";
  };
  const key = (d) => h("button", { type: "button", class: "pin-key", dataset: { d }, "aria-label": d, onclick: () => press(d) }, d);
  const pad = h("div", { class: "pin-pad" }, ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(key), h("span"), key("0"),
    h("button", { type: "button", class: "pin-key pin-back", "aria-label": "Delete", onclick: () => { st.entry = st.entry.slice(0, -1); draw(); } }, "⌫"));
  async function waitLeft() { const f = (await meta.get("pinFails")) || { n: 0, until: 0 }; return Math.max(0, f.until - Date.now()); }
  async function press(d) {
    if (st.busy || st.entry.length >= 6) return;
    st.msg = ""; st.entry += d; draw();
    if (st.mode === "unlock" && st.entry.length === st.len) submit();
  }
  async function submit() {
    if (st.busy || st.entry.length < 4) return;
    st.busy = true;
    try {
      if (st.mode === "create" || st.mode === "reset") { st.first = st.entry; st.entry = ""; st.mode = st.mode === "reset" ? "confirm-reset" : "confirm"; }
      else if (st.mode === "confirm" || st.mode === "confirm-reset") {
        if (st.entry !== st.first) { st.msg = "The two PINs don't match. Start again."; st.entry = ""; st.first = ""; st.mode = st.mode === "confirm-reset" ? "reset" : "create"; }
        else { await savePin(st.entry, st.mode === "confirm-reset"); unlockedUntil = Date.now() + IDLE; onDone(); return; }
      } else {
        const left = await waitLeft();
        if (left) { st.msg = `Too many wrong tries. Wait ${Math.ceil(left / 1000)} seconds, then try again.`; st.entry = ""; }
        else if (await matches(st.entry, await meta.get("pin"))) { await meta.set("pinFails", { n: 0, until: 0 }); unlockedUntil = Date.now() + IDLE; onDone(); return; }
        else {
          const f = (await meta.get("pinFails")) || { n: 0, until: 0 };
          const n = f.n + 1, over = n - FREE_TRIES;
          const wait = over >= 0 ? Math.min(MAX_WAIT, FIRST_WAIT * 2 ** over) : 0;
          await meta.set("pinFails", { n, until: wait ? Date.now() + wait : 0 });
          st.msg = wait ? `That PIN isn't right. Wait ${Math.round(wait / 1000)} seconds before trying again.` : `That PIN isn't right. ${FREE_TRIES - n} more ${FREE_TRIES - n === 1 ? "try" : "tries"} before a short wait.`;
          st.entry = "";
        }
      }
    } finally { st.busy = false; }
    draw();
  }
  async function forgotPin() {
    const input = h("input", { type: "text", id: "pin-reset-text", autocomplete: "off", autocapitalize: "characters", placeholder: "RESET" });
    const dlg = h("dialog", { class: "sheet-dlg" });
    const close = () => { dlg.close(); dlg.remove(); };
    put(dlg, h("h2", {}, "Forgot your PIN?"),
      h("p", {}, "Your records are safe and are never touched. The PIN only keeps others out of the owner's screens on this device. To choose a new PIN, type RESET below."),
      input,
      h("div", { class: "row" }, h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
        h("button", { type: "button", class: "btn btn-primary", id: "pin-reset-go", onclick: () => {
          if (input.value.trim().toUpperCase() !== "RESET") { input.focus(); return; }
          close(); st.mode = "reset"; st.entry = ""; st.first = ""; st.msg = ""; draw();
        } }, "Choose a new PIN")));
    document.body.append(dlg); dlg.showModal(); input.focus();
  }
  put(box, h("main", { class: "wrap pin-screen" }, h("div", { class: "pin-lock", "aria-hidden": "true" }, "🔒"), title, help, dots, msg, pad, okBtn, forgot));
  draw();
}

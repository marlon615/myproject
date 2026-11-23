// Shared helpers for every Greetwell Desk page.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(path, { method, headers: body !== undefined ? { "Content-Type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: "same-origin" });
  } catch { throw Object.assign(new Error("You seem to be offline. Check your connection and try again."), { status: 0 }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong. Please try again."), { status: res.status, data });
  return data;
}

let toastTimer;
export function toast(msg) {
  let t = $(".toast");
  if (!t) { t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

/** Wire a form: disables the button while saving, shows errors inline. */
export function form(el, submit) {
  el.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button[type=submit]", el), err = $(".error", el);
    if (err) err.hidden = true;
    if (btn) { btn.disabled = true; if (!btn.dataset.label) btn.dataset.label = btn.textContent; btn.textContent = "Please wait…"; }
    try { await submit(Object.fromEntries(new FormData(el)), el); }
    catch (x) { if (err) { err.textContent = x.message; err.hidden = false; err.scrollIntoView({ block: "nearest" }); } else toast(x.message); }
    finally { if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label; } }
  });
}

export const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(s > 300 * 86400 ? { year: "numeric" } : {}) });
};
export const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const dur = (sec) => (sec < 60 ? `${sec || 0} sec` : `${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60} sec` : ""}`);
export const money = (cents) => `$${(cents / 100).toLocaleString("en-US", cents % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {})}`;

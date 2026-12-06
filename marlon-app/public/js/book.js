/**
 * The public booking page of a rental company: /book?c=<booking key>. The customer sees the company's name and items,
 * picks the dates (one day, or from one day to another), sees only the items free on all of those days (with their photos),
 * picks how many, types their name, phone and email and sends it.
 * The booking goes straight to the company's owner dashboard and holds the items for that date.
 * /book?r=<ref> is the customer's own booking: where it stands (waiting, accepted or cancelled).
 * Bookings are checked again on the server, so two customers can never book the same last item.
 */
import { DAY, KEY, MAX_DAYS, STATUS_TEXT, bookingWhenText, cleanBooking, daysOf } from "./booking.js";

const root = document.getElementById("bk");
const params = new URL(location.href).searchParams;
const money = (c) => (c === null || c === undefined ? "" : (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" }));
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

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
const show = (...nodes) => { root.replaceChildren(...nodes.filter(Boolean), el("p", { class: "bk-foot" }, "Bookings by Marlon")); };
async function post(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { ok: res.ok, status: res.status, data };
}
const message = (title, text, cls = "") => show(el("section", { class: `bk-card bk-msg ${cls}`, "data-state": cls }, el("h1", {}, title), el("p", { class: "bk-lead" }, text)));
const offline = () => message("No connection", "Connect to the internet, then open the booking link again.", "offline");

// ── A customer's own booking (/book?r=…) ─────────────────────────────────────────────────────────────────────
async function status(ref) {
  const r = await post("/api/book/status", { ref }).catch(() => null);
  if (!r) return offline();
  if (!r.ok) return message("Booking not found", "This booking link isn't valid.", "unknown");
  const k = r.data.booking;
  document.title = `Your booking · ${r.data.company}`;
  show(el("section", { class: "bk-card bk-mine", "data-status": k.status },
    el("h1", {}, r.data.company),
    el("p", { class: "bk-lead" }, `Booking for ${bookingWhenText(k)}`),
    el("p", {}, el("span", { class: `bk-status is-${k.status}` }, STATUS_TEXT[k.status] || k.status)),
    el("ul", { class: "bk-lines" }, k.lines.map((l) => el("li", {}, `${l.qty} × ${l.name}${l.priceCents !== null && l.priceCents !== undefined ? ` (${money(l.priceCents)} a day)` : ""}`))),
    el("p", { class: "bk-note" }, `Booked by ${k.name} · ${k.phone} · ${k.email}`),
    k.status === "new" ? el("p", { class: "bk-note" }, `${r.data.company} will confirm by text or email. Open this page again any time to see where your booking stands.`) : null));
}

// ── The booking form (/book?c=…) ─────────────────────────────────────────────────────────────────────────────
async function form(key) {
  const first = await post("/api/book/info", { key }).catch(() => null);
  if (!first) return offline();
  if (first.data.state === "unknown" || !first.ok) return message("This link doesn't work", "This booking link isn't valid. Please ask the company for their booking link.", "unknown");
  if (first.data.state === "closed") { document.title = `${first.data.company} · bookings closed`; return message(first.data.company, "Bookings are closed right now. Please contact the company directly.", "closed"); }
  const company = first.data.company;
  document.title = `Book with ${company}`;
  const picked = new Map(); // item id → how many
  let items = first.data.items, dayChosen = "", dayToChosen = "";
  const minDay = [localToday(), first.data.today].sort()[0];
  const date = el("input", { type: "date", id: "bk-day", min: minDay, required: true, "aria-describedby": "bk-day-note" });
  const dateTo = el("input", { type: "date", id: "bk-day-to", min: minDay, "aria-describedby": "bk-day-to-note" });
  const when = () => bookingWhenText({ day: dayChosen, dayTo: dayToChosen });
  const photo = (i) => (i.photo ? el("img", { class: "bk-item-photo", src: i.photo, alt: "", loading: "lazy" }) : null);
  const list = el("ul", { class: "bk-items", id: "bk-items" });
  const listNote = el("p", { class: "bk-note", id: "bk-day-note" });
  const name = el("input", { type: "text", id: "bk-name", autocomplete: "name", maxlength: "80", autocapitalize: "words" });
  const phone = el("input", { type: "tel", id: "bk-phone", autocomplete: "tel", maxlength: "40", inputmode: "tel", placeholder: "e.g. 876 555 0123" });
  const email = el("input", { type: "email", id: "bk-email", autocomplete: "email", maxlength: "120", placeholder: "name@example.com" });
  const error = el("p", { class: "bk-error", role: "alert", id: "bk-error", hidden: true });
  const submit = el("button", { type: "submit", class: "btn btn-primary btn-block", id: "bk-send" }, "Send booking");

  const drawItems = () => {
    if (!items.length) { list.replaceChildren(); listNote.textContent = `${company} hasn't listed any items yet. Please check back soon.`; return; }
    if (!dayChosen) {
      listNote.textContent = "Choose your date first to see which items are free that day.";
      list.replaceChildren(...items.map((i) => el("li", { class: "bk-item is-preview" }, photo(i), el("div", { class: "bk-item-text" }, el("p", { class: "bk-item-name" }, i.name), i.priceCents !== null ? el("p", { class: "bk-item-meta" }, `${money(i.priceCents)} a day`) : null))));
      return;
    }
    const free = items.filter((i) => i.free > 0);
    for (const id of [...picked.keys()]) { const it = items.find((i) => i.id === id); if (!it || it.free <= 0) picked.delete(id); else if (picked.get(id) > it.free) picked.set(id, it.free); }
    const many = dayToChosen && dayToChosen !== dayChosen;
    listNote.textContent = free.length ? `Free ${many ? "for all of" : "on"} ${when()}:` : `Nothing is free ${many ? "for all of" : "on"} ${when()}. Please choose other dates.`;
    list.replaceChildren(...free.map((i) => {
      const n = picked.get(i.id) || 0;
      const out = el("output", { "aria-live": "polite" }, String(n));
      const set = (v) => { const q = Math.max(0, Math.min(i.free, v)); if (q) picked.set(i.id, q); else picked.delete(i.id); drawItems(); };
      return el("li", { class: `bk-item${n ? " is-picked" : ""}`, "data-item": i.id }, photo(i),
        el("div", { class: "bk-item-text" }, el("p", { class: "bk-item-name" }, i.name), el("p", { class: "bk-item-meta" }, [i.priceCents !== null ? `${money(i.priceCents)} a day` : null, `${i.free} free`].filter(Boolean).join(" · "))),
        el("div", { class: "bk-step" },
          el("button", { type: "button", class: "bk-minus", "aria-label": `One less ${i.name}`, disabled: n <= 0, onclick: () => set(n - 1) }, "−"), out,
          el("button", { type: "button", class: "bk-plus", "aria-label": `One more ${i.name}`, disabled: n >= i.free, onclick: () => set(n + 1) }, "+")));
    }));
  };
  const toNote = el("p", { class: "bk-note", id: "bk-day-to-note" }, `Optional: for more than one day (up to ${MAX_DAYS}).`);
  const loadDay = async () => {
    const d = date.value;
    if (!DAY.test(d)) { dayChosen = ""; dayToChosen = ""; drawItems(); return; }
    dateTo.min = d;
    if (dateTo.value && dateTo.value < d) dateTo.value = "";
    let t = DAY.test(dateTo.value) ? dateTo.value : d;
    if (daysOf(d, t).slice(-1)[0] !== t) { t = daysOf(d, t).slice(-1)[0]; dateTo.value = t; toNote.textContent = `A booking can be up to ${MAX_DAYS} days.`; }
    listNote.textContent = "Checking what's free…";
    const r = await post("/api/book/info", { key, day: d, dayTo: t }).catch(() => null);
    if (!r) { listNote.textContent = "No connection. Try again when you're online."; return; }
    if (r.data.state === "closed") return message(company, "Bookings are closed right now. Please contact the company directly.", "closed");
    items = r.data.items || []; dayChosen = d; dayToChosen = t; drawItems();
  };
  date.addEventListener("change", loadDay);
  dateTo.addEventListener("change", loadDay);
  const wrong = (field, text) => {
    error.textContent = text; error.hidden = false;
    const at = { day: date, dayTo: dateTo, name, phone, email }[field];
    for (const x of [date, dateTo, name, phone, email]) x.classList.toggle("is-wrong", x === at);
    (at || list).scrollIntoView?.({ block: "center", behavior: "smooth" }); at?.focus();
  };

  const page = el("form", { class: "bk-form", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    error.hidden = true;
    const body = { key, day: dayChosen, dayTo: dayToChosen || dayChosen, lines: [...picked].map(([item, qty]) => ({ item, qty })), name: name.value, phone: phone.value, email: email.value };
    const c = cleanBooking(body);
    if (c.error) return wrong(c.field, c.error);
    submit.disabled = true; submit.textContent = "Sending…";
    const r = await post("/api/book/submit", body).catch(() => null);
    submit.disabled = false; submit.textContent = "Send booking";
    if (!r) return wrong(null, "No connection. Your booking wasn't sent: try again when you're online.");
    if (r.data.state === "closed") return message(company, "Bookings are closed right now. Please contact the company directly.", "closed");
    if (!r.ok) { if (r.status === 409 && r.data.field === "items") await loadDay(); return wrong(r.data.field, r.data.error || "That didn't work. Please try again."); }
    done(company, r.data.booking);
  } },
  el("section", { class: "bk-card" }, el("h1", {}, company), el("p", { class: "bk-lead" }, "Book online: choose your dates and items. You'll get a text or email when the booking is confirmed.")),
  el("section", { class: "bk-card" }, el("h2", {}, "1. Dates"), el("label", { class: "bk-field" }, "From (or the one day)", date), el("label", { class: "bk-field" }, "To (last day)", dateTo), toNote),
  el("section", { class: "bk-card" }, el("h2", {}, "2. Items and how many"), listNote, list),
  el("section", { class: "bk-card" }, el("h2", {}, "3. Your details"),
    el("label", { class: "bk-field" }, "Your name", name),
    el("label", { class: "bk-field" }, "Phone number", phone),
    el("label", { class: "bk-field" }, "Email", email),
    error, submit));
  drawItems();
  show(page);
}

function done(company, k) {
  const link = `${location.origin}/book?r=${k.ref}`;
  const copy = el("button", { type: "button", class: "btn", onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(link); b.textContent = "Copied"; } catch { /* the link is on screen */ } } }, "Copy link");
  show(el("section", { class: "bk-card bk-done", id: "bk-done" },
    el("h1", {}, "Booking sent"),
    el("p", { class: "bk-lead" }, `${company} has your booking for ${bookingWhenText(k)}:`),
    el("ul", { class: "bk-lines" }, k.lines.map((l) => el("li", {}, `${l.qty} × ${l.name}`))),
    el("p", {}, el("span", { class: "bk-status is-new" }, STATUS_TEXT.new)),
    el("p", { class: "bk-note" }, `The items are held for you. ${company} will confirm by text or email. Keep this link to check your booking:`),
    el("input", { class: "bk-link", type: "text", readonly: true, value: link, "aria-label": "Your booking link", onfocus: (e) => e.target.select() }),
    el("div", { class: "bk-actions" }, copy, el("a", { class: "btn btn-ghost", href: link }, "Open my booking"))));
}

const ref = params.get("r"), key = params.get("c");
if (ref && KEY.test(ref)) status(ref);
else if (key && KEY.test(key)) form(key);
else message("This link doesn't work", "This booking link isn't valid. Please ask the company for their booking link.", "unknown");
window.__book = { ready: true };

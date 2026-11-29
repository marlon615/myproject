/**
 * Rental mode on the invoice screen (only for companies whose business type is Rentals, or who have the Rentals add-on).
 * Invoices for deliveries never see any of this: every screen piece here stays hidden unless the open invoice is a rental.
 *
 *   - Out date, due-back date and deposit on the invoice. The customer signs at drop-off (the invoice's own signature).
 *   - Pickup: tick off each item as it comes back, note missing or damaged ones; Marlon works out the missing, damage
 *     and late charges (rental-calc.js), the customer signs again, and the invoice becomes the final one with the deposit
 *     taken off. Then it's locked.
 *   - The sign-out page is a rental agreement: customer phone, email and address (required), an optional ID photo,
 *     each item with its quantity, rental price, cost if lost and condition going out (optional photo), out and due
 *     date and time, deposit, the owner's late fee per day, and short terms the customer ticks "I agree" to (the owner
 *     edits the late fee and terms in Settings). The signature box stays locked until everything required is there.
 *   - After each signature: text or email the customer a copy (the phone's own Messages / Mail, filled in), or share
 *     the PDF.
 *   - Companies with both types get a Delivery / Rental switch on a new invoice.
 * All of it is saved on the phone with the invoice (works offline like the rest of Marlon).
 */
import { products, settings } from "./db.js";
import { h, money, parseAmount, priceInputText, prettyDate, signedOnText, tidy, todayISO, uid, withTotals } from "./util.js";
import { SignaturePad } from "./signature.js";
import { alertSheet, toast } from "./ui.js";
import { CONDITIONS, DEFAULT_TERMS, agreementMissing, autoCharges, chargeItems, daysBetween, lateDaysFor, lateFeeOf, plusDays, rentItems, rentalDays, rentalMoney, rentalStatus } from "./rental-calc.js";
import { invoiceToUrl } from "./codec.js";

const $ = (id) => document.getElementById(id);

const nowTime = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
/** A fresh rental: out today now, back tomorrow at the same time, no deposit yet. */
export const newRental = (today = todayISO()) => { const t = nowTime(); return { out: today, outTime: t, due: plusDays(today, 1), dueTime: t, deposit: null, returned: false, phone: "", email: "", items: [] }; };

/** The owner's rental settings (Settings → Rentals): late fee per day (null = not set) and the terms text. */
export async function rentalSettings() {
  const fee = parseAmount(await settings.get("rentalLateFee", null));
  const terms = String((await settings.get("rentalTerms", null)) || "").trim() || DEFAULT_TERMS;
  return { lateFee: fee, terms };
}

/** A photo from the camera or the library, shrunk on the phone (longest side `max` px, JPEG) → data URL. */
export async function shrinkPhoto(file, max = 1000, quality = 0.72) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("That picture couldn't be read.")); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", quality);
  } finally { URL.revokeObjectURL(url); }
}

/** The message sent to the customer with their copy (text or email). */
export function copyMessage(d, { final = false } = {}) {
  const r = d.rental || {}, t = withTotals(d), m = rentalMoney(t);
  const items = rentItems(t).map((it) => `${it.qty} × ${it.name}`).join(", ");
  const lines = [
    `${d.seller || "Your rental"}: ${final ? "your final rental invoice" : "your rental agreement"} No. ${String(d.number || "").padStart(4, "0")}.`,
    `Items: ${items}.`,
    `Out ${prettyDate(r.out)} ${r.outTime || ""} · due back ${prettyDate(r.due)} ${r.dueTime || ""}.`.replace(/\s+·/, " ·").replace(/\s+\./, "."),
    final ? `Total ${money(m.total)} · deposit paid -${money(m.deposit)} · ${m.refund > 0 ? `refund ${money(m.refund)}` : `balance due ${money(m.balance)}`}.`
      : `Deposit ${money(m.deposit)}.${parseAmount(r.lateFee) !== null ? ` Late fee ${money(parseAmount(r.lateFee))} per day.` : ""}`,
    `See it here: ${invoiceToUrl(t)}`,
  ];
  return lines.join("\n");
}

/**
 * Wires the rental pieces of the invoice screen. deps:
 *   state          the invoice screen's state (state.inv.rental is the open invoice's rental, or undefined)
 *   types          { primary, both, rentals, deliveries }
 *   changed()      the invoice changed (save, totals, QR)
 *   draft()        the invoice as it stands
 *   savePickup(r)  saves the pickup → Promise
 *   sharePdf(btn)  shares the invoice PDF
 */
export function setupRental(deps) {
  const el = {
    block: $("rental-block"), out: $("rental-out"), due: $("rental-due"), deposit: $("rental-deposit"), days: $("rental-days"),
    pickup: $("rental-pickup"), rows: $("rental-rows"), kind: $("invoice-kind"), sw: $("type-switch"),
    storeLabel: document.querySelector('label[for="store"]'), addressLabel: document.querySelector('label[for="address"]'),
    store: $("store"), hint: document.querySelector("#products-title + .block-hint") || document.querySelector(".block-hint"),
    sendSign: $("send-sign-btn"), remoteHint: $("remote-hint"),
    phone: $("rental-phone"), email: $("rental-email"), outTime: $("rental-out-time"), dueTime: $("rental-due-time"), idBox: $("rental-id-box"), lateFee: $("rental-late-fee"),
    agreement: $("rental-agreement"), agItems: $("agreement-items"), agSummary: $("agreement-summary"), agTerms: $("agreement-terms"), agree: $("agreement-agree"), missing: $("agreement-missing"),
  };
  let owner = { lateFee: null, terms: DEFAULT_TERMS };
  const loadOwner = async () => { owner = await rentalSettings(); if (on()) render(); };
  loadOwner();
  document.addEventListener("rental:settings", loadOwner); // the owner changed the late fee or terms in Settings
  const original = { kind: el.kind.textContent, store: el.storeLabel?.textContent, address: el.addressLabel?.textContent, placeholder: el.store.placeholder, hint: el.hint?.textContent };
  const { state, types } = deps;
  const on = () => Boolean(state.inv.rental);
  const r = () => state.inv.rental;
  const returned = () => Boolean(r()?.returned);

  /** What a new invoice starts as: a rental for a Rentals company (or the last kind used, with both types). */
  async function startKind() {
    if (!types.rentals) return null;
    if (!types.deliveries) return newRental();
    return (await settings.get("lastKind", types.primary === "rentals" ? "rental" : "delivery")) === "rental" ? newRental() : null;
  }

  function applyLabels() {
    const rent = on();
    el.block.hidden = !rent;
    el.kind.textContent = rent ? "Rental invoice" : original.kind;
    if (el.storeLabel) el.storeLabel.textContent = rent ? "Customer name" : original.store;
    if (el.addressLabel) el.addressLabel.textContent = rent ? "Address (required)" : original.address;
    el.agreement.hidden = !rent;
    el.store.placeholder = rent ? "e.g. Andrea Campbell" : original.placeholder;
    if (el.hint) el.hint.textContent = rent ? "Tick what they're renting" : original.hint;
    document.documentElement.classList.toggle("is-rental-invoice", rent);
    // Send for signature is for buyers in another town; a rental is signed in person at drop-off and pickup.
    if (rent) { el.sendSign.hidden = true; el.remoteHint.hidden = true; }
    const canSwitch = types.rentals && types.deliveries && !state.inv.signature && !state.inv.remote && !returned();
    el.sw.hidden = !canSwitch;
    for (const b of el.sw.querySelectorAll("button")) b.setAttribute("aria-pressed", String((b.dataset.kind === "rental") === rent));
  }

  function renderFields() {
    if (!on()) return;
    const x = r();
    el.out.value = x.out || "";
    el.due.value = x.due || "";
    el.deposit.value = x.deposit === null || x.deposit === undefined ? "" : priceInputText(x.deposit);
    el.outTime.value = x.outTime || "";
    el.dueTime.value = x.dueTime || "";
    el.phone.value = x.phone || "";
    el.email.value = x.email || "";
    el.agree.checked = Boolean(x.agreedAt);
    const locked = returned();
    for (const i of [el.out, el.due, el.deposit, el.outTime, el.dueTime, el.phone, el.email, el.agree]) i.disabled = locked;
    renderDays();
    renderId();
  }

  // ── The customer's ID photo: always shown, optional, never blocks signing ──────────────────────────────────────
  function photoPicker(label, onPick, id) {
    const input = h("input", { type: "file", accept: "image/*", capture: "environment", class: "visually-hidden", id, "aria-label": label });
    input.addEventListener("change", async () => {
      const f = input.files?.[0];
      input.value = "";
      if (!f) return;
      try { onPick(await shrinkPhoto(f)); } catch (e) { toast(e?.message || "That picture couldn't be used."); }
    });
    return input;
  }
  async function guarded(fn) { if (await (deps.allowChange?.() ?? true)) fn(); }
  function renderId() {
    const x = r();
    if (!x) return;
    const input = photoPicker("Customer ID photo", (url) => { x.idPhoto = url; renderId(); deps.changed(); }, "rental-id-file");
    el.idBox.replaceChildren(input, ...(x.idPhoto
      ? [h("img", { class: "rental-id-img", src: x.idPhoto, alt: "Customer ID photo" }),
        returned() ? null : h("button", { type: "button", class: "btn btn-small", id: "rental-id-remove", onclick: () => guarded(() => { delete x.idPhoto; renderId(); deps.changed(); }) }, "Remove")]
      : [returned() ? h("p", { class: "rental-note" }, "No ID photo.") : h("button", { type: "button", class: "btn btn-small", id: "rental-id-add", onclick: () => guarded(() => input.click()) }, "📷 Add ID photo"),
        h("p", { class: "rental-note" }, "Optional. Kept only on this phone and on this agreement's PDF.")]).filter(Boolean));
  }

  // ── The agreement card: each item, the money, the terms and "I agree" ─────────────────────────────────────────
  const agRows = new Map(); // productId → { li, lost, cond, note, photoBox }
  function agItem(x, it) {
    let a = (x.items ||= []).find((y) => y.productId === it.productId);
    if (!a) {
      const p = (deps.products?.() || []).find((q) => q.id === it.productId);
      a = { productId: it.productId, name: it.name, lost: p?.replace ?? null, condition: "Good", note: "" };
      x.items.push(a);
    }
    a.name = it.name;
    return a;
  }
  function renderAgreement(d) {
    const x = r();
    if (!x) return;
    // Keep the owner's late fee and terms on the rental until it's signed (then it keeps what the customer agreed to).
    if (!state.inv.signature && !returned()) { x.lateFee = owner.lateFee; x.terms = owner.terms; }
    const items = rentItems(d);
    x.items = (x.items || []).filter((a) => items.some((it) => it.productId === a.productId));
    for (const [pid, row] of agRows) if (!items.some((it) => it.productId === pid)) { row.li.remove(); agRows.delete(pid); }
    items.forEach((it, i) => {
      const a = agItem(x, it);
      let row = agRows.get(it.productId);
      if (!row) {
        const lost = h("input", { type: "text", class: "ag-lost num", inputmode: "decimal", autocomplete: "off", placeholder: "0.00", "aria-label": `Cost if lost: ${it.name}` });
        const cond = h("select", { class: "ag-cond", "aria-label": `Condition going out: ${it.name}` }, CONDITIONS.map((c) => h("option", { value: c }, c)));
        const note = h("input", { type: "text", class: "ag-note", maxlength: "200", placeholder: "Condition note (optional)", "aria-label": `Condition note: ${it.name}` });
        const photoBox = h("div", { class: "ag-photo" });
        const head = h("p", { class: "ag-head" });
        const li = h("li", { class: "ag-item", dataset: { id: it.productId } }, head,
          h("div", { class: "ag-fields" },
            h("label", { class: "ag-mini" }, h("span", {}, "Cost if lost"), h("span", { class: "money-input" }, h("span", { "aria-hidden": "true" }, "$"), lost)),
            h("label", { class: "ag-mini" }, h("span", {}, "Condition going out"), cond)),
          note, photoBox);
        lost.addEventListener("input", () => { a.lost = parseAmount(lost.value); deps.changed(); });
        lost.addEventListener("focusout", () => { const v = parseAmount(lost.value); if (v !== null) lost.value = priceInputText(v); });
        cond.addEventListener("change", () => { a.condition = cond.value; deps.changed(); });
        note.addEventListener("input", () => { a.note = note.value; deps.changed(); });
        row = { li, lost, cond, note, photoBox, head };
        agRows.set(it.productId, row);
        lost.value = a.lost === null || a.lost === undefined ? "" : priceInputText(a.lost);
      }
      const cur = row.li.parentNode === el.agItems ? [...el.agItems.children].indexOf(row.li) : -1;
      if (cur !== i) el.agItems.insertBefore(row.li, el.agItems.children[i] || null);
      row.head.replaceChildren(h("strong", {}, it.name), h("span", { class: "num" }, `${it.qty ?? ""} × ${it.price === null ? "no price" : money(it.price)} = ${money(it.total)}`));
      if (document.activeElement !== row.lost) row.lost.value = a.lost === null || a.lost === undefined ? "" : priceInputText(a.lost);
      row.cond.value = a.condition || "Good";
      if (document.activeElement !== row.note) row.note.value = a.note || "";
      for (const c of [row.lost, row.cond, row.note]) c.disabled = returned();
      const pid = it.productId.replace(/[^A-Za-z0-9_-]/g, "");
      const input = photoPicker(`Photo of ${it.name} going out`, (url) => { a.photo = url; deps.changed(); renderAgreement(deps.draft()); }, `ag-photo-${pid}`);
      row.photoBox.replaceChildren(input, ...(a.photo
        ? [h("img", { class: "ag-photo-img", src: a.photo, alt: `${it.name} going out` }), returned() ? null : h("button", { type: "button", class: "btn btn-small ag-photo-remove", onclick: () => guarded(() => { delete a.photo; deps.changed(); renderAgreement(deps.draft()); }) }, "Remove photo")]
        : [returned() ? null : h("button", { type: "button", class: "btn btn-small ag-photo-add", onclick: () => guarded(() => input.click()) }, "📷 Photo (optional)")]).filter(Boolean));
    });
    if (!items.length && !el.agItems.querySelector(".ag-empty")) el.agItems.replaceChildren(h("li", { class: "ag-empty" }, "Tick the items they're renting above."));
    else if (items.length) el.agItems.querySelector(".ag-empty")?.remove();
    const m = rentalMoney(withTotals(d));
    const fee = lateFeeOf(x, owner.lateFee);
    const line = (a, b) => h("p", {}, h("span", {}, a), h("span", { class: "num" }, b));
    el.agSummary.replaceChildren(
      line("Out", `${x.out ? prettyDate(x.out) : "—"} ${x.outTime || ""}`.trim()),
      line("Due back", `${x.due ? prettyDate(x.due) : "—"} ${x.dueTime || ""}`.trim()),
      line("Rent", money(m.rent)),
      line("Deposit", x.deposit === null || x.deposit === undefined ? "—" : money(m.deposit)),
      line("Late fee per day", fee === null ? "one day's rent (set your own in Settings)" : money(fee)));
    el.agTerms.replaceChildren(h("p", { class: "agreement-terms-title" }, "Terms"),
      h("ol", {}, String(x.terms || owner.terms).split("\n").map((t) => t.trim()).filter(Boolean).map((t) => h("li", {}, t))));
    el.lateFee.textContent = fee === null ? "Late fee: one day's rent per day late (set your own in Settings)." : `Late fee: ${money(fee)} per day late (from Settings).`;
    const missing = state.inv.signature || returned() ? [] : agreementMissing(d);
    el.missing.textContent = missing.length ? `Before the customer signs, fill in: ${missing.join(", ")}.` : state.inv.signature ? "" : "Ready: the customer can sign below.";
    el.missing.classList.toggle("is-ready", !missing.length);
    deps.gate?.(missing);
  }
  function renderDays() {
    const x = r();
    if (!x) return;
    const n = daysBetween(x.out, x.due);
    el.days.textContent = !x.out || !x.due ? "" : n < 0 ? "The due-back date is before the out date." : `${rentalDays(x)} day${rentalDays(x) === 1 ? "" : "s"} rental.`;
    el.days.classList.toggle("is-error", n < 0);
  }

  /** Under the total: the deposit held, or (after pickup) the deposit taken off and the balance or refund. */
  function renderMoney(d = deps.draft()) {
    if (!on()) { el.rows.hidden = true; el.rows.replaceChildren(); return; }
    const m = rentalMoney(withTotals(d));
    const row = (label, value, cls = "") => h("p", { class: `rental-row${cls}` }, h("span", {}, label), h("span", { class: "num" }, value));
    const parts = [];
    if (returned()) {
      if (m.deposit > 0) parts.push(row("Deposit paid", `-${money(m.deposit)}`, " is-deposit"));
      parts.push(m.refund > 0 ? row("Refund to customer", money(m.refund), " is-balance") : row("Balance due", money(m.balance), " is-balance"));
    } else if (m.deposit > 0) parts.push(row("Deposit held", money(m.deposit), " is-deposit"), h("p", { class: "rental-note" }, "Taken off the final invoice at pickup."));
    el.rows.hidden = !parts.length;
    el.rows.replaceChildren(...parts);
    renderAgreement(d);
  }

  /** Text or email the customer their copy (the phone's own Messages / Mail, filled in), or share the PDF. */
  function sendCopy(final) {
    const d = deps.draft(), x = r();
    const msg = copyMessage(d, { final });
    const phone = String(x.phone || "").replace(/[^\d+]/g, "");
    const subject = `${final ? "Final rental invoice" : "Rental agreement"} No. ${String(d.number || "").padStart(4, "0")} · ${d.seller || ""}`.trim();
    return h("div", { class: "rental-send", id: final ? "rental-send-final" : "rental-send" },
      h("p", { class: "rental-sub" }, final ? "Send the customer their final invoice" : "Send the customer a copy"),
      h("div", { class: "rental-send-btns" },
        h("a", { class: "btn btn-small", id: "rental-send-sms", href: `sms:${phone}?&body=${encodeURIComponent(msg)}` }, "💬 Text"),
        h("a", { class: "btn btn-small", id: "rental-send-email", href: `mailto:${encodeURIComponent(String(x.email || "").trim())}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(msg)}` }, "✉️ Email"),
        h("button", { type: "button", class: "btn btn-small", id: "rental-send-pdf", onclick: (e) => deps.sharePdf(e.currentTarget) }, "📄 Share PDF")),
      h("p", { class: "rental-note" }, "Opens your phone's Messages or Mail with the copy filled in; tap Send there. Share PDF sends the full agreement (WhatsApp, email…)."));
  }

  /** The pickup card: nothing before drop-off, "Pick up" while out, the pickup summary once back. */
  function renderPickup() {
    if (!on()) { el.pickup.hidden = true; el.pickup.replaceChildren(); return; }
    const today = todayISO();
    const st = rentalStatus({ ...state.inv, rental: r() }, today);
    const x = r();
    el.pickup.hidden = st === "draft";
    el.pickup.className = `rental-pickup card is-${st}`;
    if (st === "draft") { el.pickup.replaceChildren(); return; }
    if (st === "returned") {
      const back = (x.check || []);
      el.pickup.replaceChildren(
        h("p", { class: "rental-status" }, `Returned ${prettyDate(x.returnDate || today)}${x.lateDays ? ` · ${x.lateDays} day${x.lateDays === 1 ? "" : "s"} late` : " · on time"}`),
        h("ul", { class: "rental-check-list" }, back.map((c) => h("li", {},
          h("span", {}, c.name), h("span", { class: "num" }, `${c.back} of ${c.qty} back${c.missing ? ` · ${c.missing} missing` : ""}${c.damaged ? ` · ${c.damaged} damaged` : ""}`),
          c.condition || c.note ? h("small", {}, [c.condition && `Condition back: ${c.condition}`, c.note].filter(Boolean).join(" · ")) : null))),
        x.pickupSignature ? h("figure", { class: "rental-sig" }, h("img", { src: x.pickupSignature, alt: "Customer's signature at pickup" }),
          h("figcaption", {}, `Signed at pickup${x.pickupName ? ` by ${x.pickupName}` : ""}${x.pickupSignedAt ? ` · ${signedOnText(x.pickupSignedAt)}` : ""}`)) : null,
        h("button", { type: "button", class: "btn btn-primary btn-block", id: "rental-final-pdf", onclick: (e) => deps.sharePdf(e.currentTarget) }, "Share final invoice (PDF)"),
        sendCopy(true));
      return;
    }
    const left = daysBetween(today, x.due);
    el.pickup.replaceChildren(
      h("p", { class: "rental-status" }, st === "overdue" ? `Overdue ${-left} day${left === -1 ? "" : "s"} · was due back ${prettyDate(x.due)}`
        : left === 0 ? `Out · due back today` : `Out · due back ${prettyDate(x.due)}${left === 1 ? " (tomorrow)" : ` (in ${left} days)`}`),
      h("button", { type: "button", class: "btn btn-primary btn-block btn-tall", id: "rental-pickup-btn", onclick: () => openPickup() }, "Return check: items back"),
      sendCopy(false));
  }

  function render() { applyLabels(); renderFields(); renderMoney(); renderPickup(); }

  // Typing in the rental fields.
  const read = () => {
    const x = r();
    if (!x || returned()) return;
    x.out = el.out.value || todayISO();
    x.due = el.due.value || x.out;
    x.deposit = parseAmount(el.deposit.value);
    x.outTime = el.outTime.value || "";
    x.dueTime = el.dueTime.value || "";
    x.phone = el.phone.value;
    x.email = el.email.value.trim();
    renderDays();
    deps.changed();
  };
  for (const i of [el.outTime, el.dueTime]) i.addEventListener("change", read);
  for (const i of [el.phone, el.email]) i.addEventListener("input", read);
  el.agree.addEventListener("change", () => { const x = r(); if (!x || returned()) return; x.agreedAt = el.agree.checked ? new Date().toISOString() : null; deps.changed(); });
  el.out.addEventListener("change", () => { const x = r(); if (x && el.out.value && (!el.due.value || el.due.value < el.out.value)) el.due.value = plusDays(el.out.value, 1); read(); });
  el.due.addEventListener("change", read);
  el.deposit.addEventListener("input", read);
  el.deposit.addEventListener("focusout", () => { const v = parseAmount(el.deposit.value); if (v !== null) el.deposit.value = priceInputText(v); });

  // Delivery / Rental switch (both types only, on an invoice that isn't signed).
  el.sw.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-kind]");
    if (!b || state.inv.signature) return;
    const want = b.dataset.kind === "rental";
    if (want === on()) return;
    if (want) state.inv.rental = newRental(); else delete state.inv.rental;
    settings.set("lastKind", want ? "rental" : "delivery").catch(() => {});
    render();
    deps.refresh?.();
    deps.changed();
  });

  // ── Pickup ─────────────────────────────────────────────────────────────────────────────────────────────────────
  async function openPickup() {
    const d = withTotals(deps.draft());
    const items = rentItems(d);
    if (!items.length) { await alertSheet({ title: "Nothing to pick up", message: "This rental has no items on it." }); return; }
    const list = await products.all({ includeHidden: true });
    // The cost if lost agreed on the rental agreement (else the product's saved one).
    const agreed = (pid) => (d.rental.items || []).find((a) => a.productId === pid);
    const costs = Object.fromEntries(items.map((it) => [it.productId, parseAmount(agreed(it.productId)?.lost) ?? list.find((p) => p.id === it.productId)?.replace ?? null]));
    const knownCost = new Set(items.filter((it) => list.find((p) => p.id === it.productId)?.replace != null).map((it) => it.productId));
    const opts = { lateFee: lateFeeOf(d.rental, (await rentalSettings()).lateFee), damagePct: await settings.get("rentalDamagePct", null) };

    const titleId = uid("t_");
    const dlg = h("dialog", { class: "pro-sheet rental-sheet", "aria-labelledby": titleId });
    const close = () => { dlg.close(); dlg.remove(); };
    const body = h("div", { class: "pro-body" }), foot = h("div", { class: "pro-foot" });
    dlg.append(h("header", { class: "pro-head" },
      h("div", {}, h("p", { class: "pro-kicker" }, "Rental"), h("h2", { id: titleId, tabindex: "-1" }, "Return check"),
        h("p", { class: "pro-lead" }, `Mark what ${d.store || "the customer"} gives back and each item's condition. Marlon adds the missing, damage and late charges (add any other charge per item), then the customer signs.`)),
      h("button", { type: "button", class: "btn btn-icon btn-ghost pro-x", "aria-label": "Close", onclick: close }, "×")), body, foot);

    const today = todayISO();
    const retDate = h("input", { type: "date", id: "pickup-date", value: today });
    const lateOut = h("p", { class: "pickup-late", id: "pickup-late" });
    const lateFee = h("input", { type: "text", id: "pickup-late-fee", class: "num", inputmode: "decimal", autocomplete: "off" });
    const rows = items.map((it) => {
      const qty = Math.max(0, Math.round(Number(it.qty) || 0));
      const stepper = (cls, label, value, max) => {
        const box = h("input", { type: "number", class: `pickup-num ${cls}`, inputmode: "numeric", min: "0", max: String(max), value: String(value), "aria-label": `${label}: ${it.name}` });
        const bump = (n) => { box.value = String(Math.min(Number(box.max), Math.max(0, (Number(box.value) || 0) + n))); update(); };
        return { box, el: h("div", { class: "pickup-step" }, h("span", { class: "pickup-step-label" }, label),
          h("div", { class: "qty" }, h("button", { type: "button", class: "qty-btn", "aria-label": `One less: ${label}`, onclick: () => bump(-1) }, "−"), box,
            h("button", { type: "button", class: "qty-btn", "aria-label": `One more: ${label}`, onclick: () => bump(1) }, "+"))) };
      };
      const back = stepper("pickup-back", "Back", qty, qty), bad = stepper("pickup-damaged", "Damaged", 0, qty);
      const all = h("input", { type: "checkbox", class: "pickup-all", checked: true, "aria-label": `All ${it.name} back` });
      const note = h("input", { type: "text", class: "pickup-note", maxlength: "200", placeholder: "Note (what's missing or damaged)", "aria-label": `Note: ${it.name}` });
      const cost = h("input", { type: "text", class: "pickup-cost num", inputmode: "decimal", autocomplete: "off", placeholder: "Cost if lost", "aria-label": `Cost if lost: ${it.name}`,
        value: costs[it.productId] === null ? "" : priceInputText(costs[it.productId]) });
      const extra = h("div", { class: "pickup-extra", hidden: true }, note, h("label", { class: "pickup-cost-wrap" }, h("span", {}, "Cost if lost $"), cost));
      const outCond = agreed(it.productId)?.condition || "Good";
      const cond = h("select", { class: "pickup-cond", "aria-label": `Condition back: ${it.name}` }, CONDITIONS.map((c) => h("option", { value: c }, c)));
      cond.value = outCond;
      const charge = h("input", { type: "text", class: "pickup-charge-in num", inputmode: "decimal", autocomplete: "off", placeholder: "0.00", "aria-label": `Other charge: ${it.name}` });
      const chargeWhy = h("input", { type: "text", class: "pickup-charge-why", maxlength: "60", placeholder: "What for (e.g. cleaning)", "aria-label": `Other charge reason: ${it.name}` });
      const li = h("li", { class: "pickup-item", dataset: { id: it.productId } },
        h("label", { class: "pickup-top" }, all, h("span", { class: "pickup-name" }, it.name), h("span", { class: "pickup-out num" }, `${qty} out · went out ${outCond}`)),
        h("div", { class: "pickup-steps" }, back.el, bad.el),
        h("div", { class: "pickup-cond-row" },
          h("label", { class: "ag-mini" }, h("span", {}, "Condition back"), cond),
          h("label", { class: "ag-mini" }, h("span", {}, "Other charge"), h("span", { class: "money-input" }, h("span", { "aria-hidden": "true" }, "$"), charge))),
        chargeWhy, extra);
      all.addEventListener("change", () => { back.box.value = String(all.checked ? qty : Math.max(0, qty - 1)); update(); });
      for (const i of [back.box, bad.box, cost, note, charge, chargeWhy]) i.addEventListener("input", update);
      cond.addEventListener("change", update);
      return { it, qty, back: back.box, bad: bad.box, all, note, cost, extra, li, cond, charge, chargeWhy };
    });

    const chargesOut = h("div", { class: "pickup-charges", id: "pickup-charges" });
    const sumOut = h("div", { class: "pickup-sum", id: "pickup-sum" });
    const signer = h("input", { type: "text", id: "pickup-signer", autocomplete: "off", autocapitalize: "words", maxlength: "80", placeholder: "Customer's name (optional)", value: d.store || "" });
    const canvas = h("canvas", { class: "sign-canvas", id: "pickup-canvas", role: "img", "aria-label": "Signature box. The customer signs here at pickup." });
    const padBox = h("div", { class: "sign-pad ret-pad" }, h("div", { class: "sign-guide", "aria-hidden": "true" }, h("span", { class: "sign-x" }, "×"), h("span", { class: "sign-here" }, "Customer signs here")), canvas);
    const clearBtn = h("button", { type: "button", class: "btn btn-small", onclick: () => { pad.clear(); update(); } }, "Clear");
    const why = h("p", { class: "ret-why", id: "pickup-why" });
    const finishBtn = h("button", { type: "button", class: "btn btn-primary btn-block btn-tall", id: "pickup-finish", disabled: true }, "Finish pickup");

    let current = null;
    function readCheck() {
      return rows.map((x) => {
        const back = Math.min(x.qty, Math.max(0, Math.round(Number(x.back.value) || 0)));
        const damaged = Math.min(back, Math.max(0, Math.round(Number(x.bad.value) || 0)));
        return { productId: x.it.productId, name: x.it.name, qty: x.qty, back, missing: x.qty - back, damaged, note: tidy(x.note.value),
          condition: x.cond.value, extra: parseAmount(x.charge.value), extraWhy: tidy(x.chargeWhy.value) };
      });
    }
    function update() {
      const check = readCheck();
      rows.forEach((x, i) => {
        const c = check[i];
        x.all.checked = c.back === x.qty;
        x.bad.max = String(c.back);
        if (Number(x.bad.value) > c.back) x.bad.value = String(c.back);
        x.extra.hidden = !(c.missing || c.damaged);
        x.li.classList.toggle("has-problem", Boolean(c.missing || c.damaged));
      });
      const useCosts = Object.fromEntries(rows.map((x) => [x.it.productId, parseAmount(x.cost.value)]));
      const days = lateDaysFor(d.rental.due, retDate.value || today);
      lateOut.textContent = days ? `${days} day${days === 1 ? "" : "s"} late (was due back ${prettyDate(d.rental.due)})` : `On time (due back ${prettyDate(d.rental.due)})`;
      lateOut.classList.toggle("is-late", days > 0);
      lateFee.closest(".pickup-fee").hidden = !days;
      const ch = autoCharges(d, check, retDate.value || today, useCosts, { lateFee: lateFee.value.trim() === "" ? opts.lateFee : lateFee.value, damagePct: opts.damagePct });
      if (opts.lateFee !== null && lateFee.value.trim() === "") lateFee.value = priceInputText(opts.lateFee);
      if (lateFee.value.trim() === "" && days) lateFee.placeholder = priceInputText(ch.late.each);
      const lines = chargeItems(ch);
      chargesOut.replaceChildren(...(lines.length ? lines.map((l) => h("p", { class: "pickup-charge" }, h("span", {}, `${l.name}${l.qty > 1 && !/^Late/.test(l.name) ? ` × ${l.qty}` : ""}`),
        h("span", { class: "num" }, money(withTotals({ items: [l] }).total)))) : [h("p", { class: "pickup-charge is-none" }, "No charges: everything back on time.")]));
      const fin = withTotals({ ...d, items: [...d.items.filter((it) => !String(it.productId).startsWith("rc:")), ...lines] });
      const m = rentalMoney({ ...fin, rental: d.rental });
      sumOut.replaceChildren(...[
        h("p", {}, h("span", {}, "Rent"), h("span", { class: "num" }, money(m.rent))),
        h("p", {}, h("span", {}, "Charges"), h("span", { class: "num" }, money(m.charges))),
        fin.credit ? h("p", {}, h("span", {}, "Credit"), h("span", { class: "num" }, `-${money(fin.credit.amount)}`)) : null,
        h("p", {}, h("span", {}, "Deposit paid"), h("span", { class: "num" }, `-${money(m.deposit)}`)),
        h("p", { class: "is-total" }, h("span", {}, m.refund > 0 ? "Refund to customer" : "Balance due"), h("strong", { class: "num" }, money(m.refund > 0 ? m.refund : m.balance)))].filter(Boolean));
      const needCost = [...ch.missing, ...ch.damaged].find((x) => x.needsCost);
      const problem = needCost ? `Type the cost if lost for ${needCost.name}.` : pad?.isEmpty() !== false ? "The customer signs below." : "";
      why.textContent = problem;
      finishBtn.disabled = Boolean(problem);
      current = { check, ch, lines, days, useCosts };
    }

    body.append(
      h("section", { class: "review-card" },
        h("div", { class: "review-field" }, h("label", { class: "review-field-label", for: "pickup-date" }, "Returned on"), retDate),
        lateOut,
        h("div", { class: "review-field pickup-fee", hidden: true }, h("label", { class: "review-field-label", for: "pickup-late-fee" }, "Late fee per day"),
          h("span", { class: "money-input" }, h("span", { "aria-hidden": "true" }, "$"), lateFee))),
      h("h3", { class: "pro-h3" }, "Return check: each item"),
      h("ul", { class: "pickup-items" }, rows.map((x) => x.li)),
      h("h3", { class: "pro-h3" }, "Charges"),
      chargesOut,
      sumOut,
      h("h3", { class: "pro-h3" }, "Customer signs at pickup"),
      h("div", { class: "card ret-sign" }, padBox, h("div", { class: "ret-sign-foot" }, signer, clearBtn)));
    foot.append(why, finishBtn);
    retDate.addEventListener("change", update);
    lateFee.addEventListener("input", update);
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    document.body.append(dlg);
    dlg.showModal();
    const pad = new SignaturePad(canvas, { onChange: update });
    update();

    finishBtn.addEventListener("click", async () => {
      update();
      if (finishBtn.disabled || !current) return;
      finishBtn.disabled = true;
      finishBtn.textContent = "Saving…";
      try {
        // A cost typed here for a product that had none is remembered for next time.
        for (const x of rows) {
          const v = parseAmount(x.cost.value);
          if (v !== null && !knownCost.has(x.it.productId) && !String(x.it.productId).startsWith("x_")) await products.update(x.it.productId, { replace: v }).catch(() => {});
        }
        await deps.savePickup({
          lines: current.lines,
          rental: { ...d.rental, returned: true, returnDate: retDate.value || today, returnedAt: new Date().toISOString(), lateDays: current.days,
            check: current.check, pickupSignature: pad.toDataURL(), pickupSignedAt: new Date().toISOString(), pickupName: tidy(signer.value) },
        });
        close();
        toast("Pickup saved. The final invoice is ready, with the deposit taken off.", { ms: 4200 });
      } catch (e) {
        finishBtn.disabled = false;
        finishBtn.textContent = "Finish pickup";
        toast(e?.message || "Couldn't save on this phone. Please try again.");
      }
    });
  }

  return { render, renderMoney, renderPickup, startKind, on, returned, applyLabels, missing: () => (on() && !state.inv.signature ? agreementMissing(deps.draft()) : []) };
}

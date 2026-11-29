/**
 * Rental mode on the invoice screen (only for companies whose business type is Rentals, or who have the Rentals add-on).
 * Invoices for deliveries never see any of this: every screen piece here stays hidden unless the open invoice is a rental.
 *
 *   - Out date, due-back date and deposit on the invoice. The customer signs at drop-off (the invoice's own signature).
 *   - Pickup: tick off each item as it comes back, note missing or damaged ones; Marlon works out the missing, damage
 *     and late charges (rental-calc.js), the customer signs again, and the invoice becomes the final one with the deposit
 *     taken off. Then it's locked.
 *   - Companies with both types get a Delivery / Rental switch on a new invoice.
 * All of it is saved on the phone with the invoice (works offline like the rest of Marlon).
 */
import { products, settings } from "./db.js";
import { h, money, parseAmount, priceInputText, prettyDate, signedOnText, tidy, todayISO, uid, withTotals } from "./util.js";
import { SignaturePad } from "./signature.js";
import { alertSheet, toast } from "./ui.js";
import { autoCharges, chargeItems, daysBetween, lateDaysFor, plusDays, rentItems, rentalDays, rentalMoney, rentalStatus } from "./rental-calc.js";

const $ = (id) => document.getElementById(id);

/** A fresh rental: out today, back tomorrow, no deposit yet. */
export const newRental = (today = todayISO()) => ({ out: today, due: plusDays(today, 1), deposit: null, returned: false });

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
  };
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
    if (el.addressLabel) el.addressLabel.textContent = rent ? "Address (drop-off)" : original.address;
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
    const locked = returned();
    for (const i of [el.out, el.due, el.deposit]) i.disabled = locked;
    renderDays();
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
          c.note ? h("small", {}, c.note) : null))),
        x.pickupSignature ? h("figure", { class: "rental-sig" }, h("img", { src: x.pickupSignature, alt: "Customer's signature at pickup" }),
          h("figcaption", {}, `Signed at pickup${x.pickupName ? ` by ${x.pickupName}` : ""}${x.pickupSignedAt ? ` · ${signedOnText(x.pickupSignedAt)}` : ""}`)) : null,
        h("button", { type: "button", class: "btn btn-primary btn-block", id: "rental-final-pdf", onclick: (e) => deps.sharePdf(e.currentTarget) }, "Share final invoice (PDF)"));
      return;
    }
    const left = daysBetween(today, x.due);
    el.pickup.replaceChildren(
      h("p", { class: "rental-status" }, st === "overdue" ? `Overdue ${-left} day${left === -1 ? "" : "s"} · was due back ${prettyDate(x.due)}`
        : left === 0 ? `Out · due back today` : `Out · due back ${prettyDate(x.due)}${left === 1 ? " (tomorrow)" : ` (in ${left} days)`}`),
      h("button", { type: "button", class: "btn btn-primary btn-block btn-tall", id: "rental-pickup-btn", onclick: () => openPickup() }, "Pick up: check items back"));
  }

  function render() { applyLabels(); renderFields(); renderMoney(); renderPickup(); }

  // Typing in the rental fields.
  const read = () => {
    const x = r();
    if (!x || returned()) return;
    x.out = el.out.value || todayISO();
    x.due = el.due.value || x.out;
    x.deposit = parseAmount(el.deposit.value);
    renderDays();
    deps.changed();
  };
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
    const costs = Object.fromEntries(items.map((it) => [it.productId, list.find((p) => p.id === it.productId)?.replace ?? null]));
    const knownCost = new Set(Object.entries(costs).filter(([, v]) => v !== null).map(([k]) => k));
    const opts = { lateFee: await settings.get("rentalLateFee", null), damagePct: await settings.get("rentalDamagePct", null) };

    const titleId = uid("t_");
    const dlg = h("dialog", { class: "pro-sheet rental-sheet", "aria-labelledby": titleId });
    const close = () => { dlg.close(); dlg.remove(); };
    const body = h("div", { class: "pro-body" }), foot = h("div", { class: "pro-foot" });
    dlg.append(h("header", { class: "pro-head" },
      h("div", {}, h("p", { class: "pro-kicker" }, "Rental"), h("h2", { id: titleId, tabindex: "-1" }, "Pickup"),
        h("p", { class: "pro-lead" }, `Tick off what ${d.store || "the customer"} gives back. Marlon adds the missing, damage and late charges, then the customer signs.`)),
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
      const li = h("li", { class: "pickup-item", dataset: { id: it.productId } },
        h("label", { class: "pickup-top" }, all, h("span", { class: "pickup-name" }, it.name), h("span", { class: "pickup-out num" }, `${qty} out`)),
        h("div", { class: "pickup-steps" }, back.el, bad.el), extra);
      all.addEventListener("change", () => { back.box.value = String(all.checked ? qty : Math.max(0, qty - 1)); update(); });
      for (const i of [back.box, bad.box, cost, note]) i.addEventListener("input", update);
      return { it, qty, back: back.box, bad: bad.box, all, note, cost, extra, li };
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
        return { productId: x.it.productId, name: x.it.name, qty: x.qty, back, missing: x.qty - back, damaged, note: tidy(x.note.value) };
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
      h("h3", { class: "pro-h3" }, "What came back"),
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

  return { render, renderMoney, renderPickup, startKind, on, returned, applyLabels };
}

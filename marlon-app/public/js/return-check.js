/**
 * The Return screen of a rental: one screen shared by the staff phone (rental.js) and the owner dashboard (boss.js).
 * Staff tick what came back (how many, how many damaged), each item's condition and any other charge; Marlon adds the
 * missing, damage and late charges (rental-calc.js), takes off the deposit, the customer signs again, and onSave gets
 * the return: { lines (the charge lines), rental (returned, the check, the signature…), costs (a cost if lost typed here
 * for an item that had none) }. The caller saves it and makes the return receipt.
 *
 *   openReturnCheck({ inv, costs, knownCost, opts: { lateFee, damagePct }, onSave, notify })
 *     inv        the rental invoice (items with productId, price, qty; rental with due, deposit, items)
 *     costs      { productId: cost if lost or null }   knownCost  Set of productIds whose cost is already saved
 */
import { h, money, parseAmount, priceInputText, prettyDate, tidy, todayISO, uid, withTotals } from "./util.js";
import { SignaturePad } from "./signature.js";
import { CONDITIONS, autoCharges, chargeItems, lateDaysFor, rentalMoney, rentItems } from "./rental-calc.js";

export function openReturnCheck({ inv, costs = {}, knownCost = new Set(), opts = {}, onSave, notify = () => {} }) {
  const d = withTotals(inv);
  const items = rentItems(d);
  const agreed = (pid) => (d.rental.items || []).find((a) => a.productId === pid) || (d.rental.items || []).find((a) => a.name === items.find((it) => it.productId === pid)?.name);
  const titleId = uid("t_");
  const dlg = h("dialog", { class: "pro-sheet rental-sheet", "aria-labelledby": titleId });
  const close = () => { dlg.close(); dlg.remove(); };
  const body = h("div", { class: "pro-body" }), foot = h("div", { class: "pro-foot" });
  dlg.append(h("header", { class: "pro-head" },
    h("div", {}, h("p", { class: "pro-kicker" }, "Rental"), h("h2", { id: titleId, tabindex: "-1" }, "Return"),
      h("p", { class: "pro-lead" }, `Tick what ${d.store || "the customer"} gives back and each item's condition. Marlon adds the missing, damage and late charges (add any other charge per item), takes off the deposit, then the customer signs again.`)),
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
      value: costs[it.productId] == null ? "" : priceInputText(costs[it.productId]) });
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
  const canvas = h("canvas", { class: "sign-canvas", id: "pickup-canvas", role: "img", "aria-label": "Signature box. The customer signs here at the return." });
  const padBox = h("div", { class: "sign-pad ret-pad" }, h("div", { class: "sign-guide", "aria-hidden": "true" }, h("span", { class: "sign-x" }, "×"), h("span", { class: "sign-here" }, "Customer signs here")), canvas);
  const clearBtn = h("button", { type: "button", class: "btn btn-small", onclick: () => { pad.clear(); update(); } }, "Clear");
  const why = h("p", { class: "ret-why", id: "pickup-why" });
  const finishBtn = h("button", { type: "button", class: "btn btn-primary btn-block btn-tall", id: "pickup-finish", disabled: true }, "Finish return");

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
    h("h3", { class: "pro-h3" }, "What came back"),
    h("ul", { class: "pickup-items" }, rows.map((x) => x.li)),
    h("h3", { class: "pro-h3" }, "Charges"),
    chargesOut,
    sumOut,
    h("h3", { class: "pro-h3" }, "Customer signs again"),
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
      await onSave({
        costs: Object.fromEntries(rows.map((x) => [x.it.productId, parseAmount(x.cost.value)]).filter(([pid, v]) => v !== null && !knownCost.has(pid))),
        lines: current.lines,
        rental: { ...d.rental, returned: true, returnDate: retDate.value || today, returnedAt: new Date().toISOString(), lateDays: current.days,
          check: current.check, pickupSignature: pad.toDataURL(), pickupSignedAt: new Date().toISOString(), pickupName: tidy(signer.value) },
      });
      close();
      notify("Return saved. The return receipt is ready, with the deposit taken off.");
    } catch (e) {
      finishBtn.disabled = false;
      finishBtn.textContent = "Finish return";
      notify(e?.message || "Couldn't save the return. Please try again.");
    }
  });
  return dlg;
}

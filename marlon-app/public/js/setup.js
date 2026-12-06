/**
 * First-run setup: the business types its company name, address and phone, and adds its products with their
 * prices. Saved on this phone only (IndexedDB); nothing is sent anywhere. Shown until it's finished; everything can
 * be changed later in the owner dashboard → Settings.
 *
 *   const business = await runSetup(rootElement)   // resolves after "Start invoicing"
 *
 * A new company (askType) first sees only "What kind of business are you?" (Deliveries or Rentals). Tapping one opens
 * the setup screen for that type, with its own fields (Rentals: rental items with what each costs if it's lost). Back
 * returns to the choice until setup is finished; what was typed is kept.
 */
import { profile, products } from "./db.js";
import { UNITS, UNIT_NAMES, h, parseAmount, priceInputText, tidy } from "./util.js";
import { toast } from "./ui.js";

const DRAFT_KEY = "marlon.setupDraft"; // what was typed so far, if the app is closed half-way (this phone only)

const readDraft = () => { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); } catch { return null; } };
const writeDraft = (d) => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch { /* private mode: fine */ } };
const clearDraft = () => { try { localStorage.removeItem(DRAFT_KEY); } catch { /* fine */ } };

export function runSetup(root, { team = false, company = "", repName: givenName = "", askType = false, ownerItems = false } = {}) {
  return new Promise((resolve) => {
    const picked = (readDraft() || {}).type;
    if (!askType) renderForm(root, null, resolve);
    else if (picked === "deliveries" || picked === "rentals") renderForm(root, picked, resolve); // closed half-way: carry on
    else renderChoice(root, resolve);
  });

  /** Step 1 (new company only): just the question. */
  function renderChoice(root, resolve) {
    const opt = (value, title, sub) => h("button", { type: "button", class: "type-option", id: `setup-type-${value}`, dataset: { type: value },
      onclick: () => { writeDraft({ ...(readDraft() || {}), type: value }); renderForm(root, value, resolve); window.scrollTo(0, 0); } },
      h("span", { class: "type-option-text" }, h("strong", {}, title), h("small", {}, sub)), h("span", { class: "type-option-go", "aria-hidden": "true" }, "›"));
    root.replaceChildren(h("section", { class: "setup setup-choose", id: "setup-choose", "aria-labelledby": "setup-choose-title" },
      h("header", { class: "setup-head" },
        h("p", { class: "setup-kicker" }, "Welcome to Marlon"),
        h("h1", { id: "setup-choose-title" }, "What kind of business are you?")),
      h("div", { class: "type-options", role: "group", "aria-labelledby": "setup-choose-title" },
        opt("deliveries", "Deliveries", "You deliver goods to stores or customers and invoice them."),
        opt("rentals", "Rentals", "You rent items out, collect a deposit and pick them up again.")),
      h("p", { class: "setup-note setup-choose-note" }, "You can't change it later yourself.")));
  }

  /** Step 2: the setup screen for this business type (null: no question asked, as before business types). */
  function renderForm(root, type, resolve) {
    const draft = readDraft() || {};
    const rentals = type === "rentals";
    const field = (label, control, hint = null) => h("label", { class: "setup-field" },
      h("span", { class: "setup-label" }, label), control, hint ? h("span", { class: "setup-hint" }, hint) : null);

    const name = h("input", { type: "text", id: "setup-name", autocomplete: "organization", autocapitalize: "words", maxlength: "80", required: true, placeholder: rentals ? "e.g. Island Party Rentals" : "e.g. Island Fresh Distributors" });
    const address = h("textarea", { id: "setup-address", rows: "2", autocomplete: "street-address", autocapitalize: "words", maxlength: "200", placeholder: "Street, town" });
    const phone = h("input", { type: "tel", id: "setup-phone", autocomplete: "tel", inputmode: "tel", maxlength: "40", placeholder: "e.g. 876 555 0123" });
    const repName = team ? h("input", { type: "text", id: "setup-rep", autocomplete: "name", autocapitalize: "words", maxlength: "60", required: true, placeholder: "e.g. Andre Brown" }) : null;
    if (repName) repName.value = draft.repName || givenName; // the name the boss gave this rep (they can correct it)
    name.value = draft.name || "";
    if (team && company) { name.value = company; name.readOnly = true; } // a team rep works for the team's company
    address.value = draft.address || "";
    phone.value = draft.phone || "";

    const list = h("ul", { class: "setup-products", "aria-label": "Your products" });
    function productRow(p = {}) {
      const pName = h("input", { type: "text", class: "setup-pname", autocapitalize: "words", maxlength: "60", placeholder: rentals ? "Item name" : "Product name", "aria-label": rentals ? "Item name" : "Product name" });
      const pPrice = h("input", { type: "text", class: "setup-pprice num", inputmode: "decimal", autocomplete: "off", placeholder: rentals ? "Rent" : "Price", "aria-label": rentals ? "Rental price" : "Price" });
      const pUnit = h("select", { class: "setup-punit", "aria-label": "Sold by" }, UNITS.map((u) => h("option", { value: u }, u === "each" ? "each" : `per ${UNIT_NAMES[u]}`)));
      pName.value = p.name || "";
      pPrice.value = p.price === undefined || p.price === null ? "" : priceInputText(p.price);
      pUnit.value = UNITS.includes(p.unit) ? p.unit : "each";
      const remove = h("button", { type: "button", class: "btn btn-icon setup-remove", "aria-label": "Remove this product", onclick: () => { li.remove(); save(); if (!list.children.length) addRow(); } }, "×");
      // Rentals only (hidden for Deliveries): what the item costs if it isn't returned, used for missing-item charges.
      const pLost = rentals ? h("input", { type: "text", class: "setup-plost num", inputmode: "decimal", autocomplete: "off", placeholder: "Cost if lost", "aria-label": "Cost if lost" }) : null;
      if (pLost) pLost.value = p.lost || "";
      const li = h("li", { class: "setup-prow" }, pName, h("span", { class: "setup-money" }, h("span", { "aria-hidden": "true" }, "$"), pPrice), pUnit, remove,
        pLost ? h("span", { class: "setup-money setup-lost" }, h("span", { "aria-hidden": "true" }, "$"), pLost) : null);
      return li;
    }
    const addRow = (p) => { const li = productRow(p); list.append(li); return li; };
    (draft.products?.length ? draft.products : [{}, {}, {}]).forEach(addRow);

    const readAll = () => ({
      name: name.value, address: address.value, phone: phone.value, repName: repName ? repName.value : undefined, type: type || undefined,
      products: [...list.querySelectorAll(".setup-prow")].map((li) => ({
        name: li.querySelector(".setup-pname").value, price: li.querySelector(".setup-pprice").value, unit: li.querySelector(".setup-punit").value,
        ...(li.querySelector(".setup-plost") ? { lost: li.querySelector(".setup-plost").value } : {}),
      })),
    });
    const save = () => writeDraft(readAll());

    const error = h("p", { class: "setup-error", role: "alert", hidden: true });
    const start = h("button", { type: "submit", class: "btn btn-primary btn-block btn-tall setup-start" }, "Start invoicing");
    // Back to the choice (only before setup is finished): what was typed is kept.
    const back = type ? h("button", { type: "button", class: "btn btn-ghost setup-back", id: "setup-back", onclick: () => {
      writeDraft({ ...readAll(), type: undefined });
      renderChoice(root, resolve);
      window.scrollTo(0, 0);
    } }, "‹ Back: change business type") : null;
    const form = h("form", { class: `setup${rentals ? " is-rentals" : ""}`, novalidate: true, "aria-labelledby": "setup-title", dataset: { type: type || "" } },
      back,
      h("header", { class: "setup-head" },
        h("p", { class: "setup-kicker" }, type ? `Welcome to Marlon · ${rentals ? "Rentals" : "Deliveries"}` : "Welcome to Marlon"),
        h("h1", { id: "setup-title" }, rentals ? "Set up your rental business" : type ? "Set up your delivery business" : "Set up your business"),
        h("p", { class: "setup-lead" }, "It takes a minute. Everything you type here stays on this phone.")),
      h("section", { class: "card setup-card", "aria-labelledby": "setup-h-business" },
        h("h2", { class: "setup-h", id: "setup-h-business" }, "Your business"),
        repName ? field("Your name", repName, "Your boss sees this name on the invoices you make.") : null,
        field("Company name", name, team && company ? "Your team's company (set by your boss's Marlon)." : "Shows at the top of the app and on every receipt."),
        field("Address", address),
        field("Phone", phone)),
      ownerItems ? h("section", { class: "card setup-card", "aria-labelledby": "setup-h-products", id: "setup-owner-items" },
        h("h2", { class: "setup-h", id: "setup-h-products" }, "Your rental items"),
        h("p", { class: "setup-hint setup-hint-top" }, "The owner keeps your company's items in the owner dashboard (Booking items): names, photos, prices and how many you own. They appear on this phone by themselves, and you pick from that list on every rental."))
      : h("section", { class: "card setup-card", "aria-labelledby": "setup-h-products" },
        h("h2", { class: "setup-h", id: "setup-h-products" }, rentals ? "Your rental items" : "Your products"),
        h("p", { class: "setup-hint setup-hint-top" }, rentals
          ? "Add what you rent out: your usual price per rental, and what each item costs if it isn't returned (used for missing-item charges at pickup)."
          : "Add what you sell, with your usual price. You can change a price on any invoice."),
        list,
        h("button", { type: "button", class: "btn btn-ghost setup-add", onclick: () => { addRow().querySelector("input").focus(); } }, rentals ? "+ Add another item" : "+ Add another product")),
      ownerItems ? null : h("p", { class: "setup-note" }, team ? "You can add products later on the invoice screen, and change a price on any invoice." : "You can change all of this later: owner dashboard → Settings."),
      team
        ? h("p", { class: "setup-note setup-privacy" }, "Team version: every invoice you make is saved on this phone first, then sent to your company's boss dashboard whenever there's internet (it waits while there's no signal).")
        : h("p", { class: "setup-note setup-privacy" }, "Your customers, invoices and prices never leave this phone. The app only sends anonymous counts (how many invoices, no names or amounts) so its maker can see how many businesses use it. You can turn that off in Settings."),
      error,
      start);

    form.addEventListener("input", save);
    form.addEventListener("change", save);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const all = readAll();
      error.hidden = true;
      if (repName && !tidy(all.repName)) {
        error.textContent = "Type your name first (your boss sees it on your invoices).";
        error.hidden = false;
        repName.focus();
        return;
      }
      if (!tidy(all.name)) {
        error.textContent = "Type your company name first.";
        error.hidden = false;
        name.focus();
        return;
      }
      const items = all.products.map((p) => ({ name: tidy(p.name), price: parseAmount(p.price), rawPrice: tidy(p.price), unit: p.unit,
        lost: rentals ? parseAmount(p.lost) : null, rawLost: rentals ? tidy(p.lost) : "" }));
      const badPrice = items.find((p) => p.name && p.rawPrice && p.price === null);
      if (badPrice) {
        error.textContent = `Check the price of ${badPrice.name}: numbers only, like 250 or 12.50.`;
        error.hidden = false;
        return;
      }
      const nameless = items.find((p) => !p.name && p.rawPrice);
      if (nameless) {
        error.textContent = "Give each product with a price a name (or clear its price).";
        error.hidden = false;
        return;
      }
      const badLost = items.find((p) => p.name && p.rawLost && p.lost === null);
      if (badLost) {
        error.textContent = `Check the cost if lost of ${badLost.name}: numbers only, like 250 or 12.50.`;
        error.hidden = false;
        return;
      }
      start.disabled = true;
      start.textContent = "Saving…";
      try {
        const seen = new Set();
        for (const p of ownerItems ? [] : items) {
          const key = p.name.toLowerCase();
          if (!p.name || seen.has(key)) continue;
          seen.add(key);
          await products.add(p.name, { price: p.price, unit: p.unit, ...(p.lost !== null ? { replace: p.lost } : {}) });
        }
        const saved = await profile.set({ name: all.name, address: all.address, phone: all.phone, ...(repName ? { repName: all.repName } : {}) });
        clearDraft();
        resolve(type ? { ...saved, businessType: type } : saved);
      } catch (err) {
        start.disabled = false;
        start.textContent = "Start invoicing";
        toast(err?.message || "Couldn't save on this phone. Free up some space, then try again.");
      }
    });

    root.replaceChildren(form);
    requestAnimationFrame(() => { if (!name.value) name.focus({ preventScroll: true }); });
  }
}

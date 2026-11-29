/**
 * Customer viewer (/v#…): shows an invoice decoded entirely from the link the customer scanned.
 * Nothing is loaded from any server except this page itself; the invoice is in the part after "#".
 * "Save PDF" makes the receipt PDF right here on the customer's phone; "Print" opens the phone's
 * print sheet.
 */
import { parseInvoiceHash } from "./codec.js";
import { h, invoiceNo, money, prettyDate, qtyWithUnit, thankYouText, creditLabel } from "./util.js";
import { deliverFile, makeReceiptFile } from "./share.js";
import { toast } from "./ui.js";

const root = document.getElementById("view");

function render() {
  const inv = parseInvoiceHash(location.hash);
  if (!inv) {
    document.title = "Invoice";
    root.replaceChildren(h("section", { class: "sheet sheet-empty" },
      h("h1", {}, "No invoice here"),
      h("p", {}, "This link doesn't contain an invoice. Ask for a new QR code.")));
    return;
  }
  document.title = `Invoice ${invoiceNo(inv.number)}${inv.seller ? ` · ${inv.seller}` : ""}`;
  const n = inv.items.length;
  const mismatch = Math.abs(inv.computedTotal - inv.total) >= 0.005;
  root.replaceChildren(
    h("article", { class: "sheet" },
      h("header", { class: "sheet-head" },
        h("h1", { class: "seller seller-big" }, inv.seller || "Invoice"),
        inv.sellerPhone ? h("p", { class: "seller-phone" }, h("a", { href: `tel:${inv.sellerPhone.replace(/[^\d+]/g, "")}` }, `Tel: ${inv.sellerPhone}`)) : null,
        h("p", { class: "meta num" }, `Invoice No. ${invoiceNo(inv.number)}`, h("span", { "aria-hidden": "true" }, " · "), prettyDate(inv.date))),
      h("section", { class: "billed", "aria-label": inv.rental ? "Rented to" : "Delivered to" },
        h("p", { class: "label" }, inv.rental ? "Rented to" : "Delivered to"),
        h("p", { class: "store" }, inv.store || "—"),
        inv.address ? h("p", { class: "address" }, inv.address) : null,
        inv.rental ? h("p", { class: "rental-dates" }, `Out ${inv.rental.out ? prettyDate(inv.rental.out) : "—"} · Due back ${inv.rental.due ? prettyDate(inv.rental.due) : "—"}${inv.rental.returned ? ` · Returned ${prettyDate(inv.rental.returnDate)}` : ""}`) : null),
      h("ul", { class: "items", "aria-label": "Items" },
        n ? inv.items.map((it) => h("li", { class: "item" },
          h("span", { class: "item-name" }, it.name),
          h("span", { class: "item-calc num" }, `${qtyWithUnit(it.qty, it.unit)} × ${it.price === null ? "(no price)" : money(it.price)}`),
          h("span", { class: "item-amt num" }, money(it.total))))
          : h("li", { class: "item item-none" }, "No items")),
      inv.credit ? h("div", { class: "credit-lines" },
        h("p", { class: "credit-line" }, h("span", {}, "Subtotal"), h("span", { class: "num" }, money(inv.subtotal))),
        h("p", { class: "credit-line" }, h("span", {}, creditLabel(inv.credit)), h("span", { class: "num" }, `-${money(inv.credit.amount)}`))) : null,
      h("div", { class: "total" },
        h("span", { class: "total-label" }, "Total", h("small", {}, `${n} item${n === 1 ? "" : "s"}`)),
        h("strong", { class: "total-amt num" }, money(inv.total))),
      inv.rental ? rentalLines(inv) : null,
      mismatch ? h("p", { class: "note" }, `The items add up to ${money(inv.computedTotal)}. The total above is the one on the invoice, so please check with ${inv.seller}.`) : null,
      h("p", { class: `signed ${inv.signed ? "is-yes" : "is-no"}` }, inv.signed ? "✓ Signed by the customer" : "Not signed"),
      h("p", { class: "thanks-line" }, thankYouText(inv.store)),
      h("footer", { class: "sheet-foot" }, `Shared by QR code${inv.seller ? ` by ${inv.seller}` : ""}. The details come from the code itself and are never sent to a server.`, h("br"), h("span", { class: "made-with" }, "Made with Marlon"))),
    h("div", { class: "view-actions" },
      h("button", { type: "button", class: "btn btn-primary", onclick: (e) => savePdf(e.currentTarget, inv) }, icon("download"), "Save PDF"),
      h("button", { type: "button", class: "btn", onclick: () => window.print() }, icon("printer"), "Print")),
    payLink(inv));
}

/** Rentals: the deposit, and once the items are back, the balance (or refund) after the deposit. */
function rentalLines(inv) {
  const dep = inv.rental.deposit || 0, bal = Math.round((inv.total - dep) * 100) / 100;
  if (!inv.rental.returned) return dep ? h("div", { class: "credit-lines" }, h("p", { class: "credit-line" }, h("span", {}, "Deposit held (taken off at pickup)"), h("span", { class: "num" }, money(dep)))) : null;
  return h("div", { class: "credit-lines rental-final" },
    dep ? h("p", { class: "credit-line" }, h("span", {}, "Deposit paid"), h("span", { class: "num" }, `-${money(dep)}`)) : null,
    h("p", { class: "credit-line is-balance" }, h("strong", {}, bal < 0 ? "Refund due" : "Balance due"), h("strong", { class: "num" }, money(Math.abs(bal)))));
}

/**
 * Marlon Pay (the store's cash-payout book): a store paying this invoice in cash opens Marlon Pay with the supplier,
 * invoice number and total filled in; the supplier just signs there. The details travel after "#" (never to a server).
 */
const PAY_ORIGIN = (() => { try { return localStorage.getItem("marlon.payOrigin") || "https://marlon-pay.marlon615.workers.dev"; } catch { return "https://marlon-pay.marlon615.workers.dev"; } })();
function payLink(inv) {
  if (!inv.seller || !inv.number || !(inv.total > 0)) return null;
  const q = new URLSearchParams({ s: inv.seller, n: invoiceNo(inv.number), t: inv.total.toFixed(2), d: inv.date || "" });
  if (inv.sellerPhone) q.set("p", inv.sellerPhone);
  return h("p", { class: "view-pay" }, h("a", { class: "btn btn-ghost", id: "pay-link", href: `${PAY_ORIGIN}/#/marlon?${q}` }, "Paying? Record it in Marlon Pay ›"));
}

const ICONS = {
  download: "M12 3v12M7 10l5 5 5-5M5 21h14",
  printer: "M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "view-icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

/** The decoded invoice in the shape the receipt maker expects (customer copies carry the "signed" mark only). */
const asInvoice = (inv) => ({
  seller: inv.seller, sellerPhone: inv.sellerPhone, sellerAddress: "", number: inv.number, date: inv.date, store: inv.store, address: inv.address,
  items: inv.items.map(({ name, qty, unit, price }) => ({ name, qty, unit, price })), signature: null, signed: inv.signed,
  ...(inv.rental ? { rental: { ...inv.rental } } : {}),
});

async function savePdf(button, inv) {
  if (button.getAttribute("aria-busy") === "true") return;
  button.setAttribute("aria-busy", "true");
  try {
    const file = await makeReceiptFile(asInvoice(inv), { kind: "letter" });
    await deliverFile(file, `Invoice ${invoiceNo(inv.number)} · ${inv.seller}`);
  } catch (e) {
    console.error(e);
    toast("Couldn't make the PDF. Please try again.");
  } finally {
    button.removeAttribute("aria-busy");
  }
}

window.addEventListener("hashchange", render);
render();

/**
 * The owner dashboard's rental file (Marlon Rentals): tap any rental, past or present, and see the whole signed agreement:
 * the items, their condition and photos going out, the customer's ID photo, the dates and times, the deposit, the terms,
 * both signatures (drop-off and return), the return details (what came back, the charges, the deposit taken off) and the
 * PDF. A rental that's still out has a "Return" button: the same Return screen as the staff phone (return-check.js).
 *
 * The staff phone sends each rental's agreement to the server (encrypted there); this screen fetches one rental's on
 * demand (POST /api/boss/rental-record). Until the staff phone has been online, only what the dashboard already has is
 * shown (items, dates, deposit), with a note.
 *
 *   openRentalFile(inv, { root, call, company, repName, onBack, onReturned })   rentalFileOpen() → boolean
 */
import { h, money, parseAmount, prettyDate, setBusiness, signedOnText, withTotals } from "./util.js";
import { CHARGE_PREFIX, isChargeLine, lateFeeOf, rentItems, rentalMoney, rentalStatus } from "./rental-calc.js";
import { openReturnCheck } from "./return-check.js";

let openNow = null; // the rental open on screen ({ id }), or null
export const rentalFileOpen = () => Boolean(openNow);

const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const no = (n) => `No. ${String(n || "").padStart(4, "0")}`;
const jpeg = (s) => (s && !s.startsWith("data:") ? `data:image/jpeg;base64,${s}` : s);

/** The dashboard's copy of an invoice in the phone's shape (items with an id each: the list item, or "n:0", "n:1"…). */
function fromDashboard(inv) {
  const items = (inv.items || []).map((it, i) => ({ productId: it.pid || `n:${i}`, name: it.name, qty: it.qty, unit: it.unit || "each", price: it.price }));
  const rent = items.filter((it) => !String(it.productId).startsWith(CHARGE_PREFIX));
  const r = inv.rental || {};
  return { id: inv.id, number: inv.number, date: inv.date, store: inv.store, address: inv.address, items, signed: inv.signed,
    rental: { ...r, items: (r.items || []).map((a) => ({ ...a, productId: rent.find((it) => it.name === a.name)?.productId || a.name })) } };
}

/** The full rental: the agreement from the staff phone with its pictures put back, plus a return the owner did here
 *  (until the phone has taken it). */
export function fullRental(rec) {
  const base = rec.main ? JSON.parse(JSON.stringify(rec.main)) : fromDashboard(rec.invoice);
  const pics = rec.pictures || {};
  if (pics.sig) base.signature = pics.sig;
  base.rental = base.rental || {};
  if (pics.id) base.rental.idPhoto = pics.id;
  for (const a of base.rental.items || []) { const p = pics[`item:${String(a.productId || "").replace(/[^A-Za-z0-9_:.-]/g, "").slice(0, 100)}`]; if (p) a.photo = p; }
  if (pics.pickup) base.rental.pickupSignature = pics.pickup;
  // Returned here on the dashboard and the phone hasn't sent its copy yet: the dashboard's return.
  if (!base.rental.returned && (rec.ret || rec.invoice?.rental?.returned)) {
    const ret = rec.ret, dash = rec.invoice.rental || {};
    const lines = ret?.lines || fromDashboard(rec.invoice).items.filter(isChargeLine);
    base.items = (base.items || []).filter((it) => !isChargeLine(it)).concat(lines);
    base.rental = { ...base.rental, ...(ret?.rental || { returnDate: dash.returnDate, lateDays: dash.lateDays, check: dash.check, returnedBy: dash.returnedBy }), returned: true,
      pickupSignature: pics.pickup || ret?.rental?.pickupSignature || base.rental.pickupSignature };
  }
  if (!base.seller && rec.company) base.seller = rec.company;
  return withTotals(base);
}

async function pdfOf(inv, company) {
  setBusiness({ name: inv.seller || company, address: inv.sellerAddress || "", phone: inv.sellerPhone || "" });
  const [{ renderLetterCanvas, LETTER_PT }, { canvasToPdfBlob }] = await Promise.all([import("./letter.js"), import("./pdf.js")]);
  const canvas = await renderLetterCanvas(inv);
  const blob = await canvasToPdfBlob(canvas, { page: LETTER_PT, title: `Rental ${no(inv.number)}` });
  return new File([blob], `${(inv.seller || company || "rental").replace(/[^A-Za-z0-9]+/g, "-")}-rental-${String(inv.number || "").padStart(4, "0")}${inv.rental?.returned ? "-return" : ""}.pdf`, { type: "application/pdf" });
}
async function deliver(file) {
  if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: file.name }); return; } catch (e) { if (e?.name === "AbortError") return; }
  }
  const url = URL.createObjectURL(file);
  const a = h("a", { href: url, download: file.name, style: "display:none" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function openRentalFile(inv, ctx) {
  openNow = { id: inv.id };
  const { root } = ctx;
  const back = () => { openNow = null; ctx.onBack(); };
  const backBtn = () => h("button", { type: "button", class: "btn btn-ghost rf-back", onclick: back }, "‹ Back");
  root.replaceChildren(h("div", { class: "rf" }, backBtn(), h("p", { class: "boss-note" }, "Opening the rental…")));
  window.scrollTo(0, 0);
  const r = await ctx.call("/api/boss/rental-record", { method: "POST", auth: true, body: { id: inv.id } }).catch(() => null);
  if (openNow?.id !== inv.id) return;
  if (!r?.ok) {
    root.replaceChildren(h("div", { class: "rf" }, backBtn(), h("p", { class: "boss-error" }, r ? r.data.error || "That rental couldn't be opened." : "No connection. The rental opens when you're online.")));
    if (r?.status === 401) ctx.onSignin?.();
    return;
  }
  const rec = r.data;
  const full = fullRental(rec);
  const x = full.rental, m = rentalMoney(full);
  const st = rentalStatus(full, todayLocal());
  const hasRecord = Boolean(rec.main);
  const row = (a, b) => h("p", { class: "rf-row" }, h("span", {}, a), h("strong", { class: "num" }, b));
  const pic = (src, alt, cls = "rf-photo") => (src ? h("img", { class: cls, src: jpeg(src), alt }) : null);
  const card = (title, ...kids) => h("section", { class: "card boss-card rf-card" }, h("h2", {}, title), ...kids);
  const statusText = st === "returned" ? `Returned ${prettyDate(x.returnDate)}${x.lateDays ? ` · ${x.lateDays} day${x.lateDays === 1 ? "" : "s"} late` : " · on time"}`
    : st === "overdue" ? "Out · overdue" : st === "out" ? `Out · due back ${prettyDate(x.due)}` : "Not signed yet";
  const pdfBtn = (label, id) => h("button", { type: "button", class: "btn btn-primary btn-block", id, onclick: async (e) => {
    const b = e.currentTarget, was = b.textContent;
    b.disabled = true; b.textContent = "Making the PDF…";
    try { await deliver(await pdfOf(full, rec.company)); } catch { alert("The PDF couldn't be made. Please try again."); }
    b.disabled = false; b.textContent = was;
  } }, label);
  const returnBtn = st === "out" || st === "overdue" ? h("button", { type: "button", class: "btn btn-primary btn-block btn-tall rf-return", id: "rf-return", onclick: () => startReturn() }, "Return") : null;

  function startReturn() {
    const items = rentItems(full);
    const costs = Object.fromEntries(items.map((it) => {
      const a = (x.items || []).find((y) => y.productId === it.productId) || (x.items || []).find((y) => y.name === it.name);
      return [it.productId, parseAmount(a?.lost)];
    }));
    const knownCost = new Set(Object.keys(costs).filter((k) => costs[k] !== null));
    openReturnCheck({ inv: full, costs, knownCost, opts: { lateFee: lateFeeOf(x, null), damagePct: full.damagePct ?? null }, notify: (t) => ctx.toast?.(t),
      onSave: async ({ lines, rental: rn }) => {
        const res = await ctx.call("/api/boss/rental-return", { method: "POST", auth: true, body: { id: inv.id, returnDate: rn.returnDate, lateDays: rn.lateDays,
          check: rn.check, lines, pickupSignature: rn.pickupSignature, pickupName: rn.pickupName } }).catch(() => null);
        if (!res) throw new Error("No connection. The return wasn't saved: try again when you're online.");
        if (!res.ok) throw new Error(res.data.error || "The return couldn't be saved. Please try again.");
        ctx.onReturned?.(res.data.invoice);
        openRentalFile({ ...inv, ...res.data.invoice }, ctx);
      } });
  }

  const items = rentItems(full);
  const charges = full.items.filter(isChargeLine);
  root.replaceChildren(h("div", { class: "rf", id: "rental-file", "data-id": inv.id, "data-status": st },
    backBtn(),
    h("div", {}, h("h1", {}, full.store || "No customer name"),
      h("p", { class: "boss-lead" }, `Rental ${no(full.number)}${ctx.repName ? ` · by ${ctx.repName}` : ""}`),
      h("p", {}, h("span", { class: `rental-due-chip is-${st}`, id: "rf-status" }, statusText))),
    returnBtn,
    hasRecord ? null : h("p", { class: "boss-note rf-wait", id: "rf-wait", role: "note" }, "The signed agreement (photos and signatures) arrives when the staff phone is next online. Below is what the dashboard has now."),
    card("Customer",
      row("Name", full.store || "—"), row("Phone", x.phone || "—"), row("Email", x.email || "—"), row("Address", full.address || "—"),
      h("h3", { class: "boss-h3" }, "ID photo"), pic(x.idPhoto, "Customer ID photo", "rf-photo rf-id") || h("p", { class: "boss-note" }, hasRecord ? "No ID photo taken." : "Not here yet.")),
    card("Dates and money",
      row("Out", [x.out ? prettyDate(x.out) : "—", x.outTime || ""].join(" ").trim()), row("Due back", [x.due ? prettyDate(x.due) : "—", x.dueTime || ""].join(" ").trim()),
      x.returned ? row("Returned", `${prettyDate(x.returnDate)}${x.lateDays ? ` (${x.lateDays} day${x.lateDays === 1 ? "" : "s"} late)` : ""}`) : null,
      row("Rent", money(m.rent)), row("Deposit", money(m.deposit)),
      row("Late fee per day", parseAmount(x.lateFee) !== null ? money(parseAmount(x.lateFee)) : "one day's rent")),
    card("Items going out",
      h("ul", { class: "rf-items" }, items.map((it) => {
        const a = (x.items || []).find((y) => y.productId === it.productId) || (x.items || []).find((y) => y.name === it.name) || {};
        return h("li", { class: "rf-item" },
          h("p", { class: "rf-row" }, h("strong", {}, `${it.qty} × ${it.name}`), h("span", { class: "num" }, it.price === null || it.price === undefined ? "no price" : `${money(it.price)} = ${money(it.total)}`)),
          h("p", { class: "boss-note" }, `Condition going out: ${[a.condition || "—", a.note].filter(Boolean).join(" · ")} · cost if lost ${parseAmount(a.lost) !== null ? money(parseAmount(a.lost)) : "—"}`),
          pic(a.photo, `${it.name} going out`));
      }))),
    card("Agreement and signature",
      x.terms ? h("ol", { class: "rf-terms" }, String(x.terms).split("\n").map((t) => t.trim()).filter(Boolean).map((t) => h("li", {}, t))) : null,
      x.agreedAt || x.agreed ? h("p", { class: "boss-note" }, "✓ The customer ticked “I agree” before signing.") : null,
      full.signature ? h("figure", { class: "rf-sig" }, h("img", { src: full.signature, alt: "Customer's signature at drop-off", id: "rf-sig-out" }),
        h("figcaption", {}, `Signed at drop-off${full.signerName ? ` by ${full.signerName}` : ""}${full.signedAt ? ` · ${signedOnText(full.signedAt)}` : ""}`))
        : h("p", { class: "boss-note" }, full.signed || rec.invoice.signed ? (hasRecord ? "Signed." : "Signed (the signature arrives when the staff phone is next online).") : "Not signed yet.")),
    x.returned ? card("Return",
      h("ul", { class: "rf-items" }, (x.check || []).map((c) => h("li", { class: "rf-item" },
        h("p", { class: "rf-row" }, h("strong", {}, c.name), h("span", { class: "num" }, `${c.back} of ${c.qty} back${c.missing ? ` · ${c.missing} missing` : ""}${c.damaged ? ` · ${c.damaged} damaged` : ""}`)),
        c.condition || c.note ? h("p", { class: "boss-note" }, [c.condition && `Condition back: ${c.condition}`, c.note].filter(Boolean).join(" · ")) : null))),
      h("h3", { class: "boss-h3" }, "Charges"),
      charges.length ? charges.map((l) => row(l.name, money(l.total))) : h("p", { class: "boss-note" }, "No charges: everything back on time."),
      row("Total", money(m.total)), row("Deposit paid", `-${money(m.deposit)}`),
      h("p", { class: "rf-row rf-total" }, h("span", {}, m.refund > 0 ? "Refund to customer" : "Balance due"), h("strong", { class: "num", id: "rf-balance" }, money(m.refund > 0 ? m.refund : m.balance))),
      x.pickupSignature ? h("figure", { class: "rf-sig" }, h("img", { src: x.pickupSignature, alt: "Customer's signature at the return", id: "rf-sig-back" }),
        h("figcaption", {}, `Signed at the return${x.pickupName ? ` by ${x.pickupName}` : ""}${x.pickupSignedAt ? ` · ${signedOnText(x.pickupSignedAt)}` : ""}${x.returnedBy === "boss" ? " · done on the owner dashboard" : ""}`))
        : h("p", { class: "boss-note" }, "Signed at the return (the signature arrives when the staff phone is next online).")) : null,
    h("div", { class: "rf-pdf" }, x.returned ? pdfBtn("Return receipt (PDF)", "rf-pdf-return") : pdfBtn("Rental agreement (PDF)", "rf-pdf"),
      h("p", { class: "boss-note" }, "The full agreement on one page: items, conditions, photos, ID photo, dates, deposit, terms and signatures.")),
    backBtn()));
}

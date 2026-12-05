/**
 * The owner's other screens: purchase orders, suppliers, transfers, low stock, stock counts, history, money reports,
 * the checkout connection, unmatched sales, the sales file import, and locations.
 */
import { S, change, editItem, gotCode, isLow, itemOf, itemSheet, locName, locSelect, openView, qtyAt, refresh, render, supName } from "./app.js";
import { meta, newId } from "./db.js";
import { api, syncNow } from "./sync.js";
import { startScanner } from "./scan.js";
import { mapColumns, readSheet, xlsxBlob } from "./files.js";
import { pagesToPdfBlob } from "./pdf.js";
import { $, $$, closeSheet, download, esc, money, pickItem, qtyText, sheet, toast, toCents, centsInput, when } from "./ui.js";

export const PROVIDER_NAMES = { square: "Square", shopify: "Shopify POS", lightspeed: "Lightspeed", loyverse: "Loyverse", clover: "Clover", marlon: "Marlon (invoice app)", api: "Other checkout (API)", file: "Sales file only" };
export const SOURCE_NAMES = { api: "POS sale (API)", shopify: "Shopify sale", square: "Square sale", lightspeed: "Lightspeed sale", loyverse: "Loyverse sale", clover: "Clover sale", marlon: "Marlon sale",
  file: "Sales file", po: "Purchase order", transfer: "Transfer", count: "Stock count", manual: "Manual change", import: "Product import" };
const STATUS = { draft: "Draft", sent: "Sent", partial: "Part received", received: "Received", cancelled: "Cancelled" };

/** Screen top with a Back button (back to the tab's main screen). */
function head(v, title, sub = "") {
  v.innerHTML = `<div class="vhead"><button class="back" id="back">‹ Back</button><h1>${esc(title)}</h1>${sub ? `<p class="sub">${sub}</p>` : ""}</div><div id="vb"></div>`;
  $("#back", v).onclick = () => { stopCam(); v.dataset.busy = ""; S.view = null; render(); };
  return $("#vb", v);
}
let cam = null;
function stopCam() { if (cam) { cam(); cam = null; } if (S.stopScan) { S.stopScan(); S.stopScan = null; } }
/** Keeps scanning: calls onCode for each barcode, pausing a moment after each. */
async function scanLoop(box, onCode, msgEl) {
  stopCam();
  box.hidden = false;
  const go = async () => {
    try { cam = await startScanner($("video", box), (code) => { cam = null; onCode(code); setTimeout(() => { if (!box.hidden && box.isConnected) go(); }, 900); }); S.stopScan = () => cam?.(); }
    catch (e) { box.hidden = true; if (msgEl) msgEl.textContent = e?.name === "NotAllowedError" ? "The camera isn't allowed. Allow it in the browser settings." : e.message || "The camera couldn't start."; }
  };
  go();
}
const camBox = (id) => `<div id="${id}" class="scanbox small" hidden><video playsinline muted></video><div class="aim"></div><button class="btn small camoff" type="button">Stop camera</button></div>`;
function wireCamOff(box) { $(".camoff", box).onclick = () => { stopCam(); box.hidden = true; }; }
const byBarcode = (code) => S.snap.items.find((i) => i.barcode === code);
const busy = (v, on = true) => { v.closest("#view").dataset.busy = on ? "1" : ""; };

// ── Orders tab: purchase orders, suppliers, transfers ───────────────────────────────────────────────────────────
export function ordersView(v) {
  const sub = S.osub || "po";
  v.innerHTML = `<div class="seg">${[["po", "Purchase orders"], ["sup", "Suppliers"], ["tr", "Transfers"]].map(([k, l]) => `<button data-s="${k}" class="${k === sub ? "on" : ""}">${l}</button>`).join("")}</div><div id="ob"></div>`;
  $$("[data-s]", v).forEach((b) => (b.onclick = () => { S.osub = b.dataset.s; ordersView(v); }));
  const ob = $("#ob", v);
  if (sub === "po") {
    const open = S.snap.pos.filter((p) => !["received", "cancelled"].includes(p.status)), closed = S.snap.pos.filter((p) => ["received", "cancelled"].includes(p.status));
    const row = (p) => `<li><button data-po="${p.id}"><b>${p.number ? poNo(p.number) : "New order"} · ${esc(supName(p.supplier) || "No supplier")}</b>
      <small>${STATUS[p.status] || p.status} · ${p.lines.length} item${p.lines.length === 1 ? "" : "s"} · ${esc(locName(p.loc))} · ${when(p.created)}</small><span>›</span></button></li>`;
    ob.innerHTML = `<button class="btn primary wide" id="newpo">+ New purchase order</button>
      ${open.length ? `<h2 class="h">Open</h2><ul class="menu">${open.map(row).join("")}</ul>` : `<p class="empty">No open orders. Tap + New purchase order, or More → Low stock to order what's running out.</p>`}
      ${closed.length ? `<h2 class="h">Done</h2><ul class="menu">${closed.slice(0, 50).map(row).join("")}</ul>` : ""}`;
    $("#newpo", ob).onclick = () => openPo(null);
    $$("[data-po]", ob).forEach((b) => (b.onclick = () => openPo(b.dataset.po)));
  } else if (sub === "sup") {
    ob.innerHTML = `<button class="btn primary wide" id="newsup">+ New supplier</button>
      ${S.snap.suppliers.length ? `<ul class="menu">${S.snap.suppliers.map((s) => `<li><button data-sup="${s.id}"><b>${esc(s.name)}</b><small>${esc([s.phone, s.email].filter(Boolean).join(" · ")) || "—"} · ${S.snap.items.filter((i) => i.supplier === s.id).length} items</small><span>›</span></button></li>`).join("")}</ul>` : `<p class="empty">No suppliers yet.</p>`}`;
    $("#newsup", ob).onclick = () => editSupplier(null);
    $$("[data-sup]", ob).forEach((b) => (b.onclick = () => editSupplier(b.dataset.sup)));
  } else {
    const many = S.snap.locations.length > 1;
    ob.innerHTML = `${many ? '<button class="btn primary wide" id="newtr">+ New transfer</button>' : '<p class="sub">Transfers move stock between your locations. Add a second location in More → Locations first.</p>'}
      ${S.snap.transfers.length ? `<ul class="menu">${S.snap.transfers.map((t) => `<li><button data-tr="${t.id}"><b>${t.number ? "Transfer " + t.number : "Transfer"} · ${esc(locName(t.src))} → ${esc(locName(t.dst))}</b>
        <small>${t.status === "sent" ? "On the way" : STATUS[t.status] || t.status} · ${t.lines.reduce((a, l) => a + l.qty, 0)} units · ${when(t.created)}</small><span>›</span></button></li>`).join("")}</ul>` : many ? `<p class="empty">No transfers yet.</p>` : ""}`;
    if (many) $("#newtr", ob).onclick = () => openView(transferEdit);
    $$("[data-tr]", ob).forEach((b) => (b.onclick = () => { transferReceive.id = b.dataset.tr; openView(transferReceive); }));
  }
}

function editSupplier(id) {
  const s = id ? S.snap.suppliers.find((x) => x.id === id) : { name: "", phone: "", email: "", notes: "" };
  return new Promise((resolve) => {
    const card = sheet(`<h2>${id ? "Supplier" : "New supplier"}</h2><form class="stack" id="sf">
      <label>Name<input id="s-name" maxlength="120" required value="${esc(s.name)}"></label>
      <div class="two"><label>Phone<input id="s-phone" type="tel" maxlength="40" value="${esc(s.phone)}"></label><label>Email<input id="s-email" type="email" maxlength="120" value="${esc(s.email)}"></label></div>
      <label>Notes<input id="s-notes" maxlength="500" value="${esc(s.notes)}"></label><p class="msg" id="msg"></p>
      <button class="btn primary">Save</button>${id ? '<button type="button" class="btn ghost" id="sorder">New order to this supplier</button><button type="button" class="btn ghost danger" id="srm">Remove supplier</button>' : ""}</form>`, { onClose: () => resolve(null) });
    $("#sf", card).onsubmit = async (e) => {
      e.preventDefault();
      const data = { id: id || newId("s"), name: $("#s-name", card).value.trim(), phone: $("#s-phone", card).value.trim(), email: $("#s-email", card).value.trim(), notes: $("#s-notes", card).value.trim() };
      if (!data.name) return ($("#msg", card).textContent = "Type the supplier's name.");
      await change("supplier.save", data, { local: { suppliers: [{ ...s, ...data, archived: false }] } });
      closeSheet(); toast("Supplier saved"); resolve(data.id);
    };
    if (id) {
      $("#sorder", card).onclick = () => { closeSheet(); openPo(null, { supplier: id }); };
      $("#srm", card).onclick = async () => { if (!confirm(`Remove ${s.name}?`)) return; await change("supplier.save", { id, archived: true }, { local: { suppliers: [{ ...s, archived: true }] } }); closeSheet(); toast("Removed"); };
    }
  });
}

// ── Purchase orders ─────────────────────────────────────────────────────────────────────────────────────────────
/** Open an order: a draft opens to edit; a sent order opens to receive. preset makes a new draft (not saved yet). */
export function openPo(id, preset = null) {
  const po = id ? S.snap.pos.find((p) => p.id === id) : null;
  if (po && po.status !== "draft") { poView.po = po.id; return openView(poView); }
  poEdit.draft = po ? JSON.parse(JSON.stringify(po)) : { id: newId("po"), number: null, supplier: preset?.supplier || "", loc: preset?.loc || S.loc || S.snap.settings.salesLoc || S.snap.locations[0]?.id, status: "draft", lines: preset?.lines || [], note: "", isNew: true };
  openView(poEdit);
}
/** Low stock → order: one tap saves a draft order per supplier with the suggested amounts, then opens it. */
export async function draftOrder(items, loc) {
  loc = loc || S.loc || S.snap.settings.salesLoc || S.snap.locations[0]?.id;
  const lines = items.map((i) => ({ item: i.id, qty: Math.max(1, (i.low ?? 0) * 2 - Math.max(0, qtyAt(i.id, loc))), cost: i.cost ?? null, received: 0 }));
  const sup = items.every((i) => i.supplier && i.supplier === items[0].supplier) ? items[0].supplier : "";
  if (!sup) return openPo(null, { loc, lines });
  const po = { id: newId("po"), number: null, supplier: sup, loc, status: "draft", lines, note: "", created: new Date().toISOString() };
  await change("po.save", po, { local: { pos: [po] } });
  toast(`Draft order for ${supName(sup)} saved`);
  S.tab = "orders"; S.osub = "po"; $$("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === "orders"));
  openPo(po.id);
}
// ── The purchase order as the supplier sees it: WhatsApp message, email and PDF ───────────────────────────────
export const poNo = (n) => (n ? `PO-${String(n).padStart(4, "0")}` : "PO (number given when online)");
const longDate = (iso) => new Date(iso || Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
/** Everything about one order the messages need, in one place. */
async function orderDoc(po) {
  const biz = (await meta.get("storeName", "")) || "Our store", sup = S.snap.suppliers.find((x) => x.id === po.supplier) || { name: supName(po.supplier) };
  const lines = po.lines.map((l, i) => { const it = itemOf(l.item); return { n: i + 1, name: it?.name || "Item", sku: it?.sku || "", qty: l.qty, cost: l.cost ?? null, amount: l.cost != null ? Math.round(l.cost * l.qty) : null }; });
  const total = lines.reduce((t, l) => t + (l.amount || 0), 0), units = lines.reduce((t, l) => t + l.qty, 0), noPrice = lines.filter((l) => l.cost == null).length;
  return { biz, sup, no: poNo(po.number), date: longDate(po.created), deliver: locName(po.loc), where: [biz, locName(po.loc)].filter((x, i, a) => x && a.indexOf(x) === i).join(", "), note: po.note || "", lines, total, units, noPrice };
}
/** WhatsApp: bold with *stars*, one item per block, easy to read on a phone. */
export function poWhatsApp(d) {
  return [`*PURCHASE ORDER ${d.no}*`, `*${d.biz}*`, `Date: ${d.date}`, `To: ${d.sup.name}`, `Deliver to: ${d.where}`, "",
    ...d.lines.map((l) => `${l.n}. *${l.name}*${l.sku ? ` (${l.sku})` : ""}\n    ${qtyText(l.qty)} × ${l.cost != null ? money(l.cost) : "price to confirm"}${l.amount != null ? ` = ${money(l.amount)}` : ""}`), "",
    `*Total: ${money(d.total)}*`, `${d.lines.length} item${d.lines.length === 1 ? "" : "s"}, ${qtyText(d.units)} units${d.noPrice ? ` · ${d.noPrice} price${d.noPrice === 1 ? "" : "s"} to confirm` : ""}`,
    ...(d.note ? ["", `Note: ${d.note}`] : []), "", "Please confirm the delivery date and quantities. Thank you.", `${d.biz}`].join("\n");
}
/** Email: plain text with ruled sections (email apps show stars as stars). */
export function poEmail(d) {
  const rule = "────────────────────────────";
  return [`PURCHASE ORDER ${d.no}`, d.biz, rule, `Date:        ${d.date}`, `Supplier:    ${d.sup.name}`, `Deliver to:  ${d.where}`, rule,
    ...d.lines.map((l) => `${l.n}. ${l.name}${l.sku ? `  [${l.sku}]` : ""}\n   Qty ${qtyText(l.qty)}  ×  ${l.cost != null ? money(l.cost) : "price to confirm"}${l.amount != null ? `  =  ${money(l.amount)}` : ""}`), rule,
    `TOTAL: ${money(d.total)}   (${d.lines.length} item${d.lines.length === 1 ? "" : "s"}, ${qtyText(d.units)} units${d.noPrice ? `, ${d.noPrice} price${d.noPrice === 1 ? "" : "s"} to confirm` : ""})`,
    ...(d.note ? ["", `Note: ${d.note}`] : []), "", "Please confirm the delivery date and quantities by reply.", "", "Thank you,", d.biz].join("\n");
}
/** The PDF: a proper purchase order page (US Letter), as many pages as the lines need. */
export async function poPdf(d) {
  const W = 1224, H = 1584, M = 84, pages = [], green = "#17633f", ink = "#14201a", mute = "#5f6b64", line = "#e3ded2";
  let ctx, y;
  const font = (size, bold) => `${bold ? "700 " : ""}${size}px Helvetica, Arial, sans-serif`;
  const text = (s, x, size, { bold = false, color = ink, align = "left" } = {}) => { ctx.font = font(size, bold); ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(String(s), x, y); };
  const fit = (s, w, size, bold) => { s = String(s); ctx.font = font(size, bold); if (ctx.measureText(s).width <= w) return s; while (s.length > 1 && ctx.measureText(s + "…").width > w) s = s.slice(0, -1); return s + "…"; };
  const cols = [{ k: "n", x: M, w: 50, h: "#" }, { k: "name", x: M + 50, w: 400, h: "Item" }, { k: "sku", x: M + 450, w: 170, h: "SKU" }, { k: "qty", x: M + 620, w: 90, h: "Qty", r: true },
    { k: "cost", x: M + 710, w: 160, h: "Unit cost", r: true }, { k: "amount", x: M + 870, w: W - 2 * M - 870, h: "Amount", r: true }];
  const cell = (l, c) => (c.k === "qty" ? qtyText(l.qty) : c.k === "cost" ? (l.cost != null ? money(l.cost) : "to confirm") : c.k === "amount" ? (l.amount != null ? money(l.amount) : "—") : c.k === "n" ? l.n : l[c.k]);
  const page = () => {
    const c = document.createElement("canvas"); c.width = W; c.height = H; ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); pages.push(c);
    ctx.fillStyle = green; ctx.fillRect(0, 0, W, 14);
    y = M + 30; text(fit(d.biz, 620, 40, true), M, 40, { bold: true }); text("PURCHASE ORDER", W - M, 30, { bold: true, color: green, align: "right" });
    y += 44; text(d.no, W - M, 28, { bold: true, align: "right" }); text(`Date: ${d.date}`, M, 22, { color: mute });
    y += 30; ctx.fillStyle = line; ctx.fillRect(M, y, W - 2 * M, 2); y += 50;
  };
  const head = () => {
    ctx.fillStyle = "#f3f0e8"; ctx.fillRect(M, y - 30, W - 2 * M, 46);
    for (const c of cols) text(c.h, c.r ? c.x + c.w - 10 : c.x + 10, 19, { bold: true, color: mute, align: c.r ? "right" : "left" });
    y += 52;
  };
  page();
  // Supplier and delivery blocks
  const block = (x, title, rows) => { const y0 = y; text(title.toUpperCase(), x, 17, { bold: true, color: green }); y += 34; rows.filter(Boolean).forEach((r, i) => { text(fit(r, 470, i ? 21 : 25, !i), x, i ? 21 : 25, { bold: !i, color: i ? mute : ink }); y += 32; }); const h = y - y0; y = y0; return h; };
  const h1 = block(M, "Supplier", [d.sup.name, d.sup.phone, d.sup.email]), h2 = block(M + 560, "Deliver to", [d.biz, d.deliver !== d.biz ? d.deliver : ""].filter(Boolean));
  y += Math.max(h1, h2) + 30;
  head();
  d.lines.forEach((l, i) => {
    if (y > H - M - 220) { page(); head(); }
    if (i % 2) { ctx.fillStyle = "#faf8f3"; ctx.fillRect(M, y - 30, W - 2 * M, 44); }
    for (const c of cols) text(c.k === "name" || c.k === "sku" ? fit(cell(l, c), c.w - 20, 21, c.k === "name") : cell(l, c), c.r ? c.x + c.w - 10 : c.x + 10, 21, { bold: c.k === "name", align: c.r ? "right" : "left", color: c.k === "n" || c.k === "sku" ? mute : ink });
    y += 44;
  });
  ctx.fillStyle = line; ctx.fillRect(M, y - 18, W - 2 * M, 2); y += 26;
  text(`${d.lines.length} item${d.lines.length === 1 ? "" : "s"} · ${qtyText(d.units)} units`, M + 10, 21, { color: mute });
  text("Total", M + 790, 26, { bold: true, align: "right" }); text(money(d.total), W - M - 10, 30, { bold: true, align: "right", color: green }); y += 40;
  if (d.noPrice) { text(`${d.noPrice} price${d.noPrice === 1 ? "" : "s"} to confirm with the supplier (not in the total).`, M + 10, 19, { color: "#9a5b00" }); y += 34; }
  if (d.note) { y += 20; if (y > H - M - 120) page(); text("NOTE", M, 17, { bold: true, color: green }); y += 32; text(fit(d.note, W - 2 * M, 21), M, 21); y += 34; }
  pages.forEach((c, i) => { ctx = c.getContext("2d"); y = H - M + 20; ctx.fillStyle = line; ctx.fillRect(M, y - 40, W - 2 * M, 2);
    text("Please confirm the delivery date and quantities. Thank you.", M, 19, { color: mute }); text(`${d.no} · page ${i + 1} of ${pages.length}`, W - M, 19, { color: mute, align: "right" }); });
  return pagesToPdfBlob(pages, { title: `Purchase order ${d.no} — ${d.biz}` });
}
const waNumber = (phone) => { const t = String(phone || "").trim(), dg = t.replace(/\D/g, ""); return t.startsWith("+") && dg.length >= 8 ? dg : dg.length >= 11 ? dg : ""; };
/** Send to the supplier: share the PDF (WhatsApp, email…), a WhatsApp message, an email, save the PDF, or copy. */
async function sendOrder(poId) {
  await syncNow(); await refresh(false); // the order number comes from the server
  const po = S.snap.pos.find((p) => p.id === poId); if (!po) return;
  const d = await orderDoc(po), wa = poWhatsApp(d), em = poEmail(d), subject = `Purchase order ${d.no} from ${d.biz}`, fname = `${d.no} ${d.biz}`.replace(/[^\w -]+/g, "").trim() + ".pdf";
  const card = sheet(`<h2>Send ${esc(d.no)} to ${esc(d.sup.name)}</h2>${po.number ? "" : '<p class="note">No internet: the order number is given when you\'re back online. Send it then, or send it now without a number.</p>'}
    <pre class="pre" id="po-preview">${esc(em)}</pre>
    <div class="stack"><button class="btn primary" id="sh-pdf">Share the PDF (WhatsApp, email…)</button>
      <a class="btn" id="sh-wa" target="_blank" rel="noopener" href="https://wa.me/${waNumber(d.sup.phone)}?text=${encodeURIComponent(wa)}">WhatsApp message${waNumber(d.sup.phone) ? ` to ${esc(d.sup.phone)}` : ""}</a>
      <a class="btn" id="sh-mail" href="mailto:${encodeURIComponent(d.sup.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(em)}">Email${d.sup.email ? ` ${esc(d.sup.email)}` : ""}</a>
      <div class="two"><button class="btn ghost" id="sv-pdf">Save PDF</button><button class="btn ghost" id="cp">Copy text</button></div></div>`);
  let pdf = null; const getPdf = async () => (pdf ||= new File([await poPdf(d)], fname, { type: "application/pdf" }));
  $("#sh-pdf", card).onclick = async () => {
    const f = await getPdf();
    if (navigator.canShare?.({ files: [f] })) navigator.share({ files: [f], title: subject, text: `Purchase order ${d.no} from ${d.biz}` }).catch(() => {});
    else { download(f, fname); toast("This phone can't share files here, so the PDF was saved"); }
  };
  $("#sv-pdf", card).onclick = async () => { download(await getPdf(), fname); toast("PDF saved"); };
  $("#cp", card).onclick = () => navigator.clipboard?.writeText(wa).then(() => toast("Copied (WhatsApp layout)"), () => toast("Couldn't copy"));
}

export function poEdit(v) {
  const d = poEdit.draft; busy(v);
  const b = head(v, d.number ? poNo(d.number) : "New purchase order", "Draft: nothing changes in stock until you receive it.");
  const draw = () => {
    b.innerHTML = `<form class="stack" id="pf">
      <label>Supplier<span class="withbtn"><select id="p-sup"><option value="">Choose…</option>${S.snap.suppliers.map((s) => `<option value="${s.id}"${s.id === d.supplier ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select><button type="button" class="btn small" id="p-newsup">+ New</button></span></label>
      ${locSelect("p-loc", d.loc).replace("Location", "Deliver to")}
      <div class="lines">${d.lines.length ? d.lines.map((l, i) => `<div class="line"><span class="nm">${esc(itemOf(l.item)?.name || "?")}<small>${qtyText(qtyAt(l.item, d.loc))} in stock</small></span>
        <label>Qty<input type="number" inputmode="decimal" min="1" data-q="${i}" value="${l.qty}"></label><label>Cost each<input inputmode="decimal" data-c="${i}" value="${centsInput(l.cost)}" placeholder="0.00"></label><button type="button" class="x2" data-rm="${i}" aria-label="Remove">×</button></div>`).join("") : '<p class="empty">No items yet.</p>'}</div>
      <div class="two"><button type="button" class="btn" id="p-add">+ Add item</button><button type="button" class="btn" id="p-scan">Scan to add</button></div>${camBox("p-cam")}
      <label>Note to supplier<input id="p-note" maxlength="500" value="${esc(d.note)}"></label>
      <p class="tot">Total: <b>${money(d.lines.reduce((t, l) => t + (l.cost || 0) * l.qty, 0))}</b></p><p class="msg" id="msg"></p>
      <button class="btn primary">Save draft</button><button type="button" class="btn" id="p-send">Save and send to supplier</button>
      ${d.isNew ? "" : '<button type="button" class="btn ghost danger" id="p-cancel">Cancel this order</button>'}</form>`;
    const sync = () => { d.supplier = $("#p-sup", b).value; d.loc = $("#p-loc", b).value; d.note = $("#p-note", b).value; };
    $$("[data-q]", b).forEach((el) => (el.onchange = () => { d.lines[+el.dataset.q].qty = Number(el.value) || 0; sync(); draw(); }));
    $$("[data-c]", b).forEach((el) => (el.onchange = () => { const c = toCents(el.value); if (c !== undefined) d.lines[+el.dataset.c].cost = c; sync(); draw(); }));
    $$("[data-rm]", b).forEach((el) => (el.onclick = () => { d.lines.splice(+el.dataset.rm, 1); sync(); draw(); }));
    $("#p-loc", b).onchange = () => { sync(); draw(); };
    const addItem = (it) => { const l = d.lines.find((x) => x.item === it.id); if (l) l.qty += 1; else d.lines.push({ item: it.id, qty: 1, cost: it.cost ?? null, received: 0 }); if (!d.supplier && it.supplier) d.supplier = it.supplier; };
    $("#p-add", b).onclick = async () => { sync(); const it = await pickItem(S.snap.items, { title: "Add to the order" }); if (it) { addItem(it); draw(); } };
    $("#p-scan", b).onclick = () => { sync(); const box = $("#p-cam", b); wireCamOff(box); scanLoop(box, (code) => { const it = byBarcode(code); if (!it) return toast(`Barcode ${code} isn't saved on any item`); addItem(it); toast(`+1 ${it.name}`); draw(); }, $("#msg", b)); };
    $("#p-newsup", b).onclick = async () => { sync(); const id = await editSupplier(null); if (id) { d.supplier = id; draw(); } };
    const save = async (status) => {
      sync();
      if (!d.supplier) return ($("#msg", b).textContent = "Choose the supplier.");
      d.lines = d.lines.filter((l) => l.qty > 0);
      if (!d.lines.length) return ($("#msg", b).textContent = "Add at least one item.");
      stopCam();
      const po = { id: d.id, supplier: d.supplier, loc: d.loc, status, note: d.note, lines: d.lines.map((l) => ({ item: l.item, qty: l.qty, cost: l.cost })) };
      await change("po.save", po, { local: { pos: [{ ...po, number: d.number, lines: d.lines, created: d.created || new Date().toISOString() }] } });
      return po;
    };
    $("#pf", b).onsubmit = async (e) => { e.preventDefault(); if (await save("draft")) { toast("Draft saved"); busy(v, false); S.view = null; render(); } };
    $("#p-send", b).onclick = async () => {
      const po = await save("sent"); if (!po) return;
      busy(v, false); poView.po = po.id; openView(poView);
      sendOrder(po.id);
    };
    if ($("#p-cancel", b)) $("#p-cancel", b).onclick = async () => { if (!confirm("Cancel this order?")) return; sync(); await change("po.save", { ...d, status: "cancelled" }, { local: { pos: [{ ...d, status: "cancelled" }] } }); busy(v, false); S.view = null; render(); };
  };
  draw();
}
/** A sent order: what was ordered and received; receive a delivery (all or part) by ticking or scanning. */
export function poView(v) {
  const po = S.snap.pos.find((p) => p.id === poView.po);
  if (!po) { S.view = null; return render(); }
  const open = !["received", "cancelled"].includes(po.status);
  const b = head(v, `${poNo(po.number)} · ${supName(po.supplier)}`, `${STATUS[po.status]} · deliver to ${esc(locName(po.loc))} · ${when(po.created)}`);
  const recv = poView.recv && poView.recvFor === po.id ? poView.recv : (poView.recv = {});
  poView.recvFor = po.id;
  const left = (l) => Math.max(0, l.qty - (l.received || 0));
  const draw = () => {
    b.innerHTML = `<div class="lines">${po.lines.map((l, i) => `<div class="line rc${left(l) ? "" : " done"}"><label class="tick"><input type="checkbox" data-t="${i}"${recv[l.item] ? " checked" : ""}${open && left(l) ? "" : " disabled"}></label>
        <span class="nm">${esc(itemOf(l.item)?.name || "?")}<small>ordered ${qtyText(l.qty)} · received ${qtyText(l.received || 0)}${l.cost != null ? " · " + money(l.cost) + " each" : ""}</small></span>
        ${open && left(l) ? `<label>Now<input type="number" inputmode="decimal" min="0" data-n="${i}" value="${recv[l.item] ?? ""}" placeholder="0"></label>` : `<span class="ok">✓</span>`}</div>`).join("")}</div>
      ${open ? `<div class="two"><button class="btn" id="all">Tick everything</button><button class="btn" id="scan">Scan delivery</button></div>${camBox("r-cam")}<p class="msg" id="msg"></p>
        <button class="btn primary wide" id="go">Add received items to stock</button><button class="btn ghost wide" id="share">Send order again</button>
        ${po.status === "sent" ? '<button class="btn ghost danger wide" id="cancel">Cancel this order</button>' : ""}` : ""}`;
    if (!open) return;
    busy(v, Object.keys(recv).length > 0);
    $$("[data-t]", b).forEach((el) => (el.onchange = () => { const l = po.lines[+el.dataset.t]; if (el.checked) recv[l.item] = left(l); else delete recv[l.item]; draw(); }));
    $$("[data-n]", b).forEach((el) => (el.onchange = () => { const l = po.lines[+el.dataset.n], n = Number(el.value); if (n > 0) recv[l.item] = n; else delete recv[l.item]; draw(); }));
    $("#all", b).onclick = () => { for (const l of po.lines) if (left(l)) recv[l.item] = left(l); draw(); };
    $("#scan", b).onclick = () => { const box = $("#r-cam", b); wireCamOff(box); scanLoop(box, (code) => {
      const it = byBarcode(code), l = it && po.lines.find((x) => x.item === it.id);
      if (!l) return toast(it ? `${it.name} isn't on this order` : `Barcode ${code} isn't saved on any item`);
      recv[l.item] = (recv[l.item] || 0) + 1; toast(`${it.name}: ${recv[l.item]} received now`); draw(); $("#r-cam", b).hidden = false;
    }, $("#msg", b)); };
    $("#go", b).onclick = async () => {
      const lines = Object.entries(recv).filter(([, q]) => q > 0).map(([item, qty]) => ({ item, qty }));
      if (!lines.length) return ($("#msg", b).textContent = "Tick what arrived, or type how many.");
      const over = lines.find((l) => l.qty > left(po.lines.find((x) => x.item === l.item)));
      if (over && !confirm(`${itemOf(over.item)?.name}: more than was ordered. Add it anyway?`)) return;
      stopCam();
      const nl = po.lines.map((l) => ({ ...l, received: (l.received || 0) + (recv[l.item] || 0) }));
      const status = nl.every((l) => l.received >= l.qty) ? "received" : "partial";
      await change("po.receive", { po: po.id, lines }, { fx: lines.map((l) => ({ item: l.item, loc: po.loc, delta: l.qty })), local: { pos: [{ ...po, lines: nl, status }] } });
      poView.recv = {}; busy(v, false);
      toast(status === "received" ? "Order received in full. Stock updated." : "Part received. Stock updated; the rest stays open.");
      render();
    };
    $("#share", b).onclick = () => sendOrder(po.id);
    if ($("#cancel", b)) $("#cancel", b).onclick = async () => { if (!confirm("Cancel this order?")) return; await change("po.save", { ...po, status: "cancelled" }, { local: { pos: [{ ...po, status: "cancelled" }] } }); S.view = null; render(); };
  };
  draw();
}

// ── Transfers ──────────────────────────────────────────────────────────────────────────────────────────────────
export function transferEdit(v) {
  const d = (transferEdit.d ||= { src: S.loc || S.snap.locations[0].id, dst: S.snap.locations.find((l) => l.id !== (S.loc || S.snap.locations[0].id))?.id, lines: [] });
  busy(v);
  const b = head(v, "New transfer", "Stock leaves the first location when you send, and arrives when the other location receives it.");
  const opts = (sel) => S.snap.locations.map((l) => `<option value="${l.id}"${l.id === sel ? " selected" : ""}>${esc(l.name)}</option>`).join("");
  const draw = () => {
    b.innerHTML = `<div class="stack"><div class="two"><label>From<select id="t-src">${opts(d.src)}</select></label><label>To<select id="t-dst">${opts(d.dst)}</select></label></div>
      <div class="lines">${d.lines.length ? d.lines.map((l, i) => `<div class="line"><span class="nm">${esc(itemOf(l.item)?.name || "?")}<small>${qtyText(qtyAt(l.item, d.src))} at ${esc(locName(d.src))}</small></span>
        <label>Qty<input type="number" inputmode="decimal" min="1" data-q="${i}" value="${l.qty}"></label><button class="x2" data-rm="${i}">×</button></div>`).join("") : '<p class="empty">No items yet.</p>'}</div>
      <div class="two"><button class="btn" id="t-add">+ Add item</button><button class="btn" id="t-scan">Scan to add</button></div>${camBox("t-cam")}<p class="msg" id="msg"></p>
      <button class="btn primary" id="t-send">Send transfer</button></div>`;
    $("#t-src", b).onchange = (e) => { d.src = e.target.value; draw(); };
    $("#t-dst", b).onchange = (e) => { d.dst = e.target.value; };
    $$("[data-q]", b).forEach((el) => (el.onchange = () => { d.lines[+el.dataset.q].qty = Number(el.value) || 0; }));
    $$("[data-rm]", b).forEach((el) => (el.onclick = () => { d.lines.splice(+el.dataset.rm, 1); draw(); }));
    const add = (it) => { const l = d.lines.find((x) => x.item === it.id); if (l) l.qty++; else d.lines.push({ item: it.id, qty: 1 }); };
    $("#t-add", b).onclick = async () => { const it = await pickItem(S.snap.items, { title: "Add to the transfer" }); if (it) { add(it); draw(); } };
    $("#t-scan", b).onclick = () => { const box = $("#t-cam", b); wireCamOff(box); scanLoop(box, (code) => { const it = byBarcode(code); if (!it) return toast(`Barcode ${code} isn't saved on any item`); add(it); toast(`+1 ${it.name}`); draw(); }, $("#msg", b)); };
    $("#t-send", b).onclick = async () => {
      const msg = (t) => ($("#msg", b).textContent = t);
      if (d.src === d.dst) return msg("Choose two different locations.");
      const lines = d.lines.filter((l) => l.qty > 0);
      if (!lines.length) return msg("Add at least one item.");
      const short = lines.find((l) => l.qty > qtyAt(l.item, d.src));
      if (short && !confirm(`${itemOf(short.item)?.name}: only ${qtyText(qtyAt(short.item, d.src))} at ${locName(d.src)}. Send anyway?`)) return;
      stopCam();
      const t = { id: newId("t"), src: d.src, dst: d.dst, lines };
      await change("transfer.send", t, { fx: lines.map((l) => ({ item: l.item, loc: d.src, delta: -l.qty })), local: { transfers: [{ ...t, number: null, status: "sent", lines: lines.map((l) => ({ ...l, received: 0 })), created: new Date().toISOString() }] } });
      transferEdit.d = null; busy(v, false); toast("Transfer sent. It's on the way."); S.view = null; S.osub = "tr"; render();
    };
  };
  draw();
}
export function transferReceive(v) {
  const t = S.snap.transfers.find((x) => x.id === transferReceive.id);
  if (!t) { S.view = null; return render(); }
  const b = head(v, `Transfer ${t.number || ""}`, `${esc(locName(t.src))} → ${esc(locName(t.dst))} · ${t.status === "sent" ? "on the way" : STATUS[t.status]} · ${when(t.created)}`);
  const left = (l) => Math.max(0, l.qty - (l.received || 0)), recv = {};
  b.innerHTML = `<div class="lines">${t.lines.map((l, i) => `<div class="line"><span class="nm">${esc(itemOf(l.item)?.name || "?")}<small>sent ${qtyText(l.qty)} · received ${qtyText(l.received || 0)}</small></span>
    ${left(l) ? `<label>Arrived<input type="number" inputmode="decimal" min="0" data-n="${i}" value="${left(l)}"></label>` : '<span class="ok">✓</span>'}</div>`).join("")}</div>
    ${t.status !== "received" ? `<p class="msg" id="msg"></p><button class="btn primary wide" id="go">Receive at ${esc(locName(t.dst))}</button>` : ""}`;
  if (t.status === "received") return;
  $("#go", b).onclick = async () => {
    for (const el of $$("[data-n]", b)) { const l = t.lines[+el.dataset.n], n = Math.min(Number(el.value) || 0, left(l)); if (n > 0) recv[l.item] = n; }
    const lines = Object.entries(recv).map(([item, qty]) => ({ item, qty }));
    if (!lines.length) return ($("#msg", b).textContent = "Type what arrived.");
    const nl = t.lines.map((l) => ({ ...l, received: (l.received || 0) + (recv[l.item] || 0) }));
    await change("transfer.receive", { id: t.id, lines }, { fx: lines.map((l) => ({ item: l.item, loc: t.dst, delta: l.qty })), local: { transfers: [{ ...t, lines: nl, status: nl.every((l) => l.received >= l.qty) ? "received" : "partial" }] } });
    toast("Received. Stock updated."); render();
  };
}

// ── Low stock ──────────────────────────────────────────────────────────────────────────────────────────────────
export function lowView(v) {
  const loc = S.loc;
  const b = head(v, "Low stock", loc ? `At ${esc(locName(loc))}. Set each item's low-stock level in Edit item.` : "In any location. Pick a location at the top to order for one location.");
  const low = S.snap.items.filter((i) => isLow(i, loc));
  if (!low.length) { b.innerHTML = `<p class="empty">Nothing is low. Items warn when they reach their low-stock level.</p>`; return; }
  const groups = new Map();
  for (const i of low) { const k = i.supplier || ""; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  const oloc = loc || S.snap.settings.salesLoc || S.snap.locations[0]?.id;
  b.innerHTML = [...groups].map(([sup, items], g) => `<section class="grp"><h2 class="h">${esc(supName(sup) || "No supplier set")}</h2>
    <ul class="list">${items.map((i) => `<li class="row" data-it="${i.id}"><span class="nm">${esc(i.name)}</span><span class="pr">low at ${i.low} · order ${Math.max(1, i.low * 2 - Math.max(0, qtyAt(i.id, oloc)))}</span><span class="ct low">${qtyText(qtyAt(i.id, loc))}</span></li>`).join("")}</ul>
    <button class="btn primary wide" data-g="${g}">${sup ? `Draft order to ${esc(supName(sup))}` : "Draft order (choose supplier)"}</button></section>`).join("");
  $$("[data-it]", b).forEach((r) => (r.onclick = () => itemSheet(r.dataset.it)));
  const list = [...groups.values()];
  $$("[data-g]", b).forEach((x) => (x.onclick = () => draftOrder(list[+x.dataset.g], oloc)));
}

// ── Stock count ────────────────────────────────────────────────────────────────────────────────────────────────
export async function countView(v) {
  busy(v);
  let c = countView.c || (await meta.get("count"));
  if (!c || !S.snap.locations.some((l) => l.id === c.loc)) c = { loc: S.loc || S.snap.settings.salesLoc || S.snap.locations[0]?.id, lines: {} };
  countView.c = c;
  const save = () => meta.set("count", c);
  const b = head(v, "Stock count", "Count what's on the shelf. Scan each item (one scan = one more), or search and type the number. Items you don't count stay as they are.");
  const addCount = (id, n, set = false) => {
    const l = c.lines[id] || (c.lines[id] = { expected: qtyAt(id, c.loc), counted: 0 });
    l.counted = set ? n : l.counted + n; save();
  };
  if (countView.only) { if (!c.lines[countView.only]) c.lines[countView.only] = { expected: qtyAt(countView.only, c.loc), counted: 0 }; countView.only = null; save(); }
  const draw = () => {
    const ids = Object.keys(c.lines).filter((id) => itemOf(id));
    let miss = 0, extra = 0, cost = 0;
    for (const id of ids) { const l = c.lines[id], d = l.counted - l.expected; if (d < 0) { miss += -d; cost += -d * (itemOf(id).cost || 0); } else extra += d; }
    b.innerHTML = `${S.snap.locations.length > 1 ? `<label class="stack">Counting at<select id="c-loc"${ids.length ? " disabled" : ""}>${S.snap.locations.map((l) => `<option value="${l.id}"${l.id === c.loc ? " selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>` : ""}
      <div class="two"><button class="btn primary" id="c-scan">Scan items</button><button class="btn" id="c-find">Find an item</button></div>${camBox("c-cam")}<p class="msg" id="msg"></p>
      <div class="lines">${ids.length ? ids.map((id) => { const l = c.lines[id], d = l.counted - l.expected; return `<div class="line"><span class="nm">${esc(itemOf(id).name)}<small>expected ${qtyText(l.expected)} · <b class="${d < 0 ? "neg" : d > 0 ? "pos" : ""}">${d === 0 ? "matches" : d < 0 ? `${qtyText(-d)} missing` : `${qtyText(d)} extra`}</b></small></span>
        <label>Counted<input type="number" inputmode="decimal" min="0" data-k="${id}" value="${l.counted}"></label><button class="x2" data-rm="${id}">×</button></div>`; }).join("") : '<p class="empty">Nothing counted yet.</p>'}</div>
      ${ids.length ? `<div class="sum"><div><b>${qtyText(miss)}</b><span>missing</span></div><div><b>${qtyText(extra)}</b><span>extra</span></div><div><b>${money(Math.round(cost))}</b><span>shrinkage loss</span></div></div>
        <button class="btn primary wide" id="c-go">Save count and fix stock</button><button class="btn ghost danger wide" id="c-clear">Throw this count away</button>` : ""}`;
    if ($("#c-loc", b)) $("#c-loc", b).onchange = (e) => { c.loc = e.target.value; save(); };
    $$("[data-k]", b).forEach((el) => (el.onchange = () => { addCount(el.dataset.k, Math.max(0, Number(el.value) || 0), true); draw(); }));
    $$("[data-rm]", b).forEach((el) => (el.onclick = () => { delete c.lines[el.dataset.rm]; save(); draw(); }));
    $("#c-scan", b).onclick = () => { const box = $("#c-cam", b); wireCamOff(box); scanLoop(box, (code) => { const it = byBarcode(code); if (!it) return toast(`Barcode ${code} isn't saved on any item`); addCount(it.id, 1); toast(`${it.name}: ${qtyText(c.lines[it.id].counted)}`); draw(); $("#c-cam", b).hidden = false; }, $("#msg", b)); };
    $("#c-find", b).onclick = async () => { const it = await pickItem(S.snap.items, { title: "Which item?" }); if (it) { addCount(it.id, 0); draw(); $(`[data-k="${it.id}"]`, b)?.select(); } };
    if (!ids.length) return;
    $("#c-clear", b).onclick = async () => { if (!confirm("Throw this count away?")) return; countView.c = null; await meta.set("count", null); busy(v, false); S.view = null; render(); };
    $("#c-go", b).onclick = async () => {
      if (!confirm(`Save the count? ${qtyText(miss)} missing (${money(Math.round(cost))}) and ${qtyText(extra)} extra will be fixed in stock at ${locName(c.loc)}.`)) return;
      stopCam();
      const lines = ids.map((id) => ({ item: id, expected: c.lines[id].expected, counted: c.lines[id].counted }));
      await change("count.commit", { loc: c.loc, lines }, { fx: lines.filter((l) => l.counted !== l.expected).map((l) => ({ item: l.item, loc: c.loc, delta: l.counted - l.expected })) });
      countView.c = null; await meta.set("count", null); busy(v, false);
      toast(`Count saved. ${miss ? `Shrinkage: ${qtyText(miss)} units, ${money(Math.round(cost))}.` : "Stock fixed."}`, 4000); S.view = null; render();
    };
  };
  draw();
}

// ── History ────────────────────────────────────────────────────────────────────────────────────────────────────
export async function historyView(v, background) {
  if (background) return;
  const it = historyView.item && itemOf(historyView.item);
  const b = head(v, "History", "Every stock change, newest first, with where it came from.");
  const src = historyView.source || "";
  b.innerHTML = `<div class="bar"><select id="h-src"><option value="">Everything</option><option value="sales"${src === "sales" ? " selected" : ""}>All sales</option>${Object.entries(SOURCE_NAMES).map(([k, l]) => `<option value="${k}"${k === src ? " selected" : ""}>${l}</option>`).join("")}</select></div>
    <p class="chips">${S.loc ? `<span class="chip">${esc(locName(S.loc))}</span>` : `<span class="chip">All locations</span>`}${it ? `<button class="chip x" id="h-all">${esc(it.name)} ×</button>` : ""}</p>
    <ul class="hist" id="h-list"><li class="empty">Loading…</li></ul><button class="btn ghost wide" id="h-more" hidden>Show older</button>`;
  $("#h-src", b).onchange = (e) => { historyView.source = e.target.value; historyView(v); };
  if ($("#h-all", b)) $("#h-all", b).onclick = () => { historyView.item = null; historyView(v); };
  let before = null, first = true;
  const load = async () => {
    let d;
    try { d = await api("/api/history", { item: historyView.item || undefined, loc: S.loc || undefined, source: src || undefined, before: before ?? undefined }); }
    catch (e) { $("#h-list", b).innerHTML = `<li class="empty">${navigator.onLine === false ? "History needs internet. Your changes are saved on this phone and will show here once sent." : esc(e.message)}</li>`; return; }
    const html = d.rows.map((r) => `<li><span class="d ${r.delta > 0 ? "in" : "out"}">${r.delta > 0 ? "+" : "−"}${qtyText(Math.abs(r.delta))}</span><span class="hx"><b>${esc(r.name || "(removed item)")}</b>
      <small>${esc(SOURCE_NAMES[r.source] || r.source)} · ${esc(r.ref)}${S.snap.locations.length > 1 && !S.loc ? " · " + esc(locName(r.loc)) : ""}</small></span><small class="w">${when(r.at)}</small></li>`).join("");
    if (first) $("#h-list", b).innerHTML = html || `<li class="empty">No changes yet.</li>`; else $("#h-list", b).insertAdjacentHTML("beforeend", html);
    first = false; before = d.rows.at(-1)?.n ?? before;
    $("#h-more", b).hidden = !d.more;
  };
  $("#h-more", b).onclick = load;
  await syncNow(); // send this phone's changes first so they show
  load();
}

// ── Money reports ──────────────────────────────────────────────────────────────────────────────────────────────
const PERIODS = { today: "Today", d7: "7 days", d30: "30 days", month: "This month", year: "This year" };
function range(p) {
  const n = new Date(), day = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  const from = p === "today" ? day : p === "d7" ? new Date(day - 6 * 864e5) : p === "d30" ? new Date(day - 29 * 864e5) : p === "month" ? new Date(n.getFullYear(), n.getMonth(), 1) : new Date(n.getFullYear(), 0, 1);
  return { from: from.toISOString(), to: new Date(day.getTime() + 864e5).toISOString() };
}
export async function reportsView(v, background) {
  if (background) return;
  const p = S.period || "d30";
  v.innerHTML = `<div class="seg">${Object.entries(PERIODS).map(([k, l]) => `<button data-p="${k}" class="${k === p ? "on" : ""}">${l}</button>`).join("")}</div>
    <p class="sub center">${S.loc ? esc(locName(S.loc)) : "All locations"} · change at the top</p><div id="rb"><p class="empty">Loading…</p></div>`;
  $$("[data-p]", v).forEach((b) => (b.onclick = () => { S.period = b.dataset.p; reportsView(v); }));
  let r;
  try { await syncNow(); r = await api("/api/report", { ...range(p), loc: S.loc || undefined, idleDays: 30 }); }
  catch (e) { $("#rb", v).innerHTML = `<p class="empty">${navigator.onLine === false ? "Reports need internet." : esc(e.message)}</p>`; return; }
  if (S.tab !== "reports" || S.view) return;
  const by = new Map(r.items.map((i) => [i.id, i])), t = r.totals;
  const best = r.best.slice(0, 10).map((id) => by.get(id)), idle = r.idle.map((id) => by.get(id));
  const top = [...r.items].sort((a, b) => b.revenue - a.revenue || b.valueCost - a.valueCost).slice(0, 200);
  $("#rb", v).innerHTML = `<div class="tiles">
      <div><span>Sales</span><b>${money(t.revenue)}</b><small>${qtyText(t.units)} units sold</small></div>
      <div><span>Profit</span><b>${money(t.profit)}</b><small>sales − cost price</small></div>
      <div><span>Stock value (cost)</span><b>${money(t.valueCost)}</b><small>retail ${money(t.valueRetail)}</small></div>
      <div><span>Shrinkage loss</span><b class="${t.shrinkCost ? "neg" : ""}">${money(t.shrinkCost)}</b><small>${qtyText(t.shrinkUnits)} units missing in counts</small></div></div>
    ${t.noCost ? `<p class="note">${t.noCost} item${t.noCost === 1 ? " has" : "s have"} no cost price, so profit and stock value leave them out. Add cost prices in Edit item, or receive them on a purchase order.</p>` : ""}
    <div class="two"><button class="btn" id="pdf">Save PDF</button><button class="btn" id="xls">Save Excel</button></div>
    <h2 class="h">Best sellers</h2>${best.length ? `<table class="tbl"><tr><th>Item</th><th>Sold</th><th>Sales</th><th>Profit</th></tr>${best.map((i) => `<tr data-it="${i.id}"><td>${esc(i.name)}</td><td>${qtyText(i.units)}</td><td>${money(i.revenue)}</td><td>${money(i.profit)}</td></tr>`).join("")}</table>` : '<p class="empty">No sales in this period.</p>'}
    <h2 class="h">Not moving <small>(in stock, no sale in 30 days)</small></h2>${idle.length ? `<table class="tbl"><tr><th>Item</th><th>On hand</th><th>Value</th><th>Last sale</th></tr>${idle.slice(0, 30).map((i) => `<tr data-it="${i.id}"><td>${esc(i.name)}</td><td>${qtyText(i.onHand)}</td><td>${money(i.valueCost)}</td><td>${i.lastSale ? when(i.lastSale).split(" ").slice(0, 2).join(" ") : "never"}</td></tr>`).join("")}</table>${idle.length > 30 ? `<p class="sub">+ ${idle.length - 30} more in the Excel file.</p>` : ""}` : '<p class="empty">Everything in stock has sold in the last 30 days.</p>'}
    <h2 class="h">Every item <small>(cost, price, profit)</small></h2><table class="tbl"><tr><th>Item</th><th>Cost</th><th>Price</th><th>Profit each</th><th>Sold</th><th>Profit</th><th>On hand</th></tr>
      ${top.map((i) => `<tr data-it="${i.id}"><td>${esc(i.name)}</td><td>${money(i.cost)}</td><td>${money(i.price)}</td><td>${money(i.margin)}</td><td>${qtyText(i.units)}</td><td>${money(i.profit)}</td><td>${qtyText(i.onHand)}</td></tr>`).join("")}</table>
    ${r.items.length > 200 ? `<p class="sub">Showing the top 200 of ${r.items.length.toLocaleString()} items. The Excel and PDF files have every item.</p>` : ""}`;
  $$("[data-it]", v).forEach((x) => (x.onclick = () => itemSheet(x.dataset.it)));
  const title = `Stock report · ${PERIODS[p]} · ${S.loc ? locName(S.loc) : "All locations"}`, fname = `stock-report-${p}-${new Date().toISOString().slice(0, 10)}`;
  $("#xls", v).onclick = () => { download(reportXlsx(r, by, title), fname + ".xlsx"); toast("Excel saved"); };
  $("#pdf", v).onclick = async () => { $("#pdf", v).disabled = true; try { download(await reportPdf(r, by, title), fname + ".pdf"); toast("PDF saved"); } finally { $("#pdf", v).disabled = false; } };
}
const m2 = (c) => (c == null ? "" : Math.round(c) / 100);
function reportXlsx(r, by, title) {
  const t = r.totals;
  return xlsxBlob([
    { name: "Summary", rows: [[title], ["From", r.from.slice(0, 10), "To", new Date(new Date(r.to) - 1).toISOString().slice(0, 10)], [], ["Sales", m2(t.revenue)], ["Units sold", t.units], ["Profit", m2(t.profit)],
      ["Stock value at cost", m2(t.valueCost)], ["Stock value at selling price", m2(t.valueRetail)], ["Shrinkage units", t.shrinkUnits], ["Shrinkage loss", m2(t.shrinkCost)], ["Items with no cost price", t.noCost]] },
    { name: "Items", rows: [["Item", "SKU", "Cost", "Price", "Profit each", "Units sold", "Sales", "Profit", "On hand", "Value at cost", "Value at price", "Last sale"],
      ...r.items.map((i) => [i.name, i.sku, m2(i.cost), m2(i.price), m2(i.margin), i.units, m2(i.revenue), m2(i.profit), i.onHand, m2(i.valueCost), m2(i.valueRetail), i.lastSale ? i.lastSale.slice(0, 10) : ""])] },
    { name: "Best sellers", rows: [["Item", "Units sold", "Sales", "Profit"], ...r.best.map((id) => by.get(id)).map((i) => [i.name, i.units, m2(i.revenue), m2(i.profit)])] },
    { name: "Not moving", rows: [["Item", "On hand", "Value at cost", "Last sale"], ...r.idle.map((id) => by.get(id)).map((i) => [i.name, i.onHand, m2(i.valueCost), i.lastSale ? i.lastSale.slice(0, 10) : "never"])] },
  ]);
}
async function reportPdf(r, by, title) {
  const W = 1224, H = 1584, M = 72, pages = [];
  let ctx, y;
  const page = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.fillStyle = "#14201a"; pages.push(c); y = M; };
  const text = (s, x, size = 22, bold = false, align = "left", color = "#14201a") => { ctx.font = `${bold ? "700 " : ""}${size}px Helvetica, Arial, sans-serif`; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(String(s), x, y); };
  const fit = (s, w) => { s = String(s); ctx.font = "20px Helvetica, Arial, sans-serif"; if (ctx.measureText(s).width <= w) return s; while (s.length > 1 && ctx.measureText(s + "…").width > w) s = s.slice(0, -1); return s + "…"; };
  const need = (h) => { if (y + h > H - M) page(); };
  const table = (heads, rows, widths) => {
    const xs = widths.reduce((a, w) => (a.push(a.at(-1) + w), a), [M]);
    const hdr = () => { need(40); heads.forEach((h, i) => text(h, i ? xs[i + 1] - 6 : xs[0], 18, true, i ? "right" : "left", "#5f6b64")); y += 10; ctx.fillStyle = "#e3ded2"; ctx.fillRect(M, y, W - 2 * M, 2); y += 28; };
    hdr();
    for (const row of rows) { if (y + 30 > H - M) { page(); hdr(); } row.forEach((c, i) => text(i ? c : fit(c, widths[0] - 10), i ? xs[i + 1] - 6 : xs[0], 20, false, i ? "right" : "left")); y += 30; }
    y += 20;
  };
  page();
  text("Marlon Inventory", M, 20, true, "left", "#17633f"); y += 40; text(title, M, 34, true); y += 34;
  text(`${r.from.slice(0, 10)} to ${new Date(new Date(r.to) - 1).toISOString().slice(0, 10)} · made ${new Date().toLocaleString()}`, M, 18, false, "left", "#5f6b64"); y += 50;
  const t = r.totals, tiles = [["Sales", money(t.revenue)], ["Profit", money(t.profit)], ["Units sold", qtyText(t.units)], ["Stock value (cost)", money(t.valueCost)], ["Stock value (retail)", money(t.valueRetail)], ["Shrinkage loss", money(t.shrinkCost)]];
  tiles.forEach(([l, val], i) => { const x = M + (i % 3) * 360, yy = y + Math.floor(i / 3) * 110; ctx.strokeStyle = "#e3ded2"; ctx.lineWidth = 2; ctx.strokeRect(x, yy - 30, 340, 96); const sy = y; y = yy; text(l, x + 16, 18, false, "left", "#5f6b64"); y = yy + 42; text(val, x + 16, 32, true); y = sy; });
  y += 240;
  if (t.noCost) { text(`${t.noCost} item(s) have no cost price; profit and stock value leave them out.`, M, 18, false, "left", "#9a5b00"); y += 40; }
  text("Best sellers", M, 26, true); y += 36;
  table(["Item", "Sold", "Sales", "Profit"], r.best.map((id) => by.get(id)).map((i) => [i.name, qtyText(i.units), money(i.revenue), money(i.profit)]), [600, 160, 160, 160]);
  need(80); text("Not moving (in stock, no sale in 30 days)", M, 26, true); y += 36;
  table(["Item", "On hand", "Value", "Last sale"], r.idle.map((id) => by.get(id)).map((i) => [i.name, qtyText(i.onHand), money(i.valueCost), i.lastSale ? i.lastSale.slice(0, 10) : "never"]), [600, 160, 160, 160]);
  need(80); text("Every item", M, 26, true); y += 36;
  table(["Item", "Cost", "Price", "Each", "Sold", "Profit", "On hand"], r.items.map((i) => [i.name, money(i.cost), money(i.price), money(i.margin), qtyText(i.units), money(i.profit), qtyText(i.onHand)]), [420, 110, 110, 100, 80, 130, 130]);
  return pagesToPdfBlob(pages, { title });
}

// ── Checkout connection ────────────────────────────────────────────────────────────────────────────────────────
const copyRow = (label, value) => `<div class="copy"><small>${label}</small><code>${esc(value)}</code><button class="btn small" data-copy="${esc(value)}">Copy</button></div>`;
function steps(p, hook, apiKey) {
  const o = location.origin;
  const secretInput = (k, label, saved, type = "password") => `<label>${label}${saved[k] ? ' <em class="saved">saved ✓</em>' : ""}<input type="${type}" data-sec="${k}" autocomplete="off" placeholder="${saved[k] ? "saved (type to replace)" : "paste here"}"></label>`;
  return (saved) => ({
    square: `<ol><li>On a computer, open <b>developer.squareup.com</b> and sign in with your Square account. Open your app (or tap <b>+</b> to make one, any name).</li>
      <li>Open <b>Credentials</b>, switch to <b>Production</b>, and copy the <b>Access token</b>. Paste it below.</li>
      <li>Open <b>Webhooks → Subscriptions → Add subscription</b> (Production). Paste this address as the URL:${copyRow("Webhook URL", hook)}Tick the events <b>order.created</b> and <b>order.updated</b>, then Save.</li>
      <li>Open the subscription and copy its <b>Signature key</b>. Paste it below. Tap <b>Save keys</b>.</li>
      <li>Ring up a sale on Square. Within a minute it shows in History as "Square sale" and the stock goes down.</li></ol>
      <div class="stack">${secretInput("squareToken", "Square access token", saved)}${secretInput("squareKey", "Square signature key", saved)}</div>`,
    shopify: `<ol><li>In your Shopify admin go to <b>Settings → Notifications → Webhooks</b>.</li>
      <li>Tap <b>Create webhook</b>: Event <b>Order creation</b>, Format <b>JSON</b>, URL:${copyRow("Webhook URL", hook)}Save.</li>
      <li>Do the same for <b>Order cancellation</b>, <b>Order edit</b> and <b>Refund create</b> (same address).</li>
      <li>Under the webhooks list Shopify shows "Your webhooks will be signed with …". Copy that code, paste it below and tap <b>Save keys</b>.</li>
      <li>Make a sale on Shopify POS; it shows in History as "Shopify sale".</li></ol>
      <div class="stack">${secretInput("shopifySecret", "Shopify webhook signing secret", saved)}</div>`,
    lightspeed: `<ol><li>In Lightspeed Retail (X-Series) go to <b>Setup → Add-ons &amp; integrations → Webhooks</b> (or ask Lightspeed support to add a webhook for you).</li>
      <li>Add a webhook of type <b>sale.update</b> with this address:${copyRow("Webhook URL", hook)}</li>
      <li>Make a sale; it shows in History as "Lightspeed sale". If items show under Unmatched sales, link them once and future sales match by themselves.</li></ol>`,
    loyverse: `<ol><li>In the Loyverse Back Office go to <b>Integrations → Webhooks</b> (or ask Loyverse support to add a webhook).</li>
      <li>Add a webhook for <b>Receipts</b> (receipt created / updated) with this address:${copyRow("Webhook URL", hook)}</li>
      <li>Make a sale; it shows in History as "Loyverse sale". Refunds put stock back.</li></ol>`,
    clover: `<ol><li>In your Clover web dashboard open <b>Account &amp; Setup → API Tokens</b>, create a token with <b>Orders: Read</b>, and paste it below.</li>
      <li>Copy your <b>Merchant ID</b> (Account &amp; Setup → Merchants, or in the dashboard address) and paste it below. Tap <b>Save keys</b>.</li>
      <li>Clover sends sales through a Clover app's webhook: in the Clover developer dashboard open your app → <b>App Settings → Webhooks</b>, paste:${copyRow("Webhook URL", hook)}and tick <b>Orders</b>. Tap <b>Send verification code</b>; the code appears in "Last messages" below. Paste it back into Clover's Verify box.</li>
      <li>Make a sale; it shows in History as "Clover sale".</li></ol>
      <div class="stack">${secretInput("cloverToken", "Clover API token", saved)}${secretInput("cloverMerchant", "Clover merchant ID", saved, "text")}</div>`,
    marlon: `<ol><li>Copy this connection code:${copyRow("Marlon connection code", hook)}</li>
      <li>In Marlon open <b>Settings → Inventory connection</b>, paste the code and tap <b>Connect</b>.</li>
      <li>From then on every Marlon sale (with or without a receipt) takes its items off stock here, matched by item name. Sales made offline are sent when Marlon is back online.</li></ol>`,
    api: `<p>Any checkout or developer can send sales here. Give them:</p>${copyRow("Address", `${o}/api/v1/sales`)}${copyRow("API key (keep it private)", apiKey)}
      <p class="sub">POST JSON with the header <code>Authorization: Bearer &lt;API key&gt;</code>:</p>
      <pre class="pre">{ "id": "receipt-1001",
  "location": "${esc(S.snap.locations[0]?.name || "")}",
  "lines": [ { "sku": "A1", "quantity": 2, "price": 25.00 },
             { "barcode": "0123456789012", "quantity": 1 },
             { "name": "Phone case", "quantity": 1 } ] }</pre>
      <p class="sub">Each line is matched by barcode, SKU or exact item name. Sending the same id again only applies what changed, so a re-sent sale never counts twice. Add <code>"type": "refund"</code> to put stock back, or <code>"void": true</code> to undo a sale.</p>`,
    file: `<p>No live connection: at the end of each day, export the day's sales from your till as CSV or Excel, then use <b>More → Import a sales file</b>.</p>`,
  })[p] || "";
}
export async function checkoutView(v, background) {
  if (background) return;
  const b = head(v, "Checkout connection", "Sales take stock off automatically. Choose the checkout this store uses.");
  b.innerHTML = '<p class="empty">Loading…</p>';
  let c;
  try { c = await api("/api/conn"); } catch (e) { b.innerHTML = `<p class="empty">${navigator.onLine === false ? "Setting up the checkout needs internet." : esc(e.message)}</p>`; return; }
  const cur = S.snap.settings.checkout || "", p = checkoutView.pick || cur;
  const hook = (prov) => `${location.origin}/hook/${prov}/${c.apiKey}`;
  b.innerHTML = `<div class="provs">${Object.entries(PROVIDER_NAMES).map(([k, l]) => `<button data-p="${k}" class="${k === p ? "on" : ""}">${l}${k === cur ? "<small>connected</small>" : ""}</button>`).join("")}</div>
    ${p ? `<section class="card2"><h2 class="h">${PROVIDER_NAMES[p]}</h2>${steps(p, hook(p), c.apiKey)(c.saved)}
      ${["square", "shopify", "clover"].includes(p) ? '<button class="btn" id="savekeys">Save keys</button>' : ""}
      ${p !== cur ? `<button class="btn primary wide" id="use">Use ${PROVIDER_NAMES[p]} for this store</button>` : ""}</section>` : ""}
    ${S.snap.locations.length > 1 ? `<section class="card2"><h2 class="h">Which location do checkout sales come off?</h2><p class="sub">Used when the checkout doesn't say the location.</p>${locSelect("salesloc", S.snap.settings.salesLoc)}</section>` : ""}
    <section class="card2"><h2 class="h">Last messages from checkouts</h2>${c.log.length ? `<ul class="hist">${c.log.map((l) => `<li><span class="hx"><b>${esc(PROVIDER_NAMES[l.source] || SOURCE_NAMES[l.source] || l.source)}</b><small>${esc(l.result)}</small></span><small class="w">${when(l.at)}</small></li>`).join("")}</ul>` : '<p class="empty">Nothing yet.</p>'}
      <button class="btn ghost wide" id="newkey">Make a new API key (the old addresses stop working)</button></section>`;
  $$("[data-p]", b).forEach((x) => (x.onclick = () => { checkoutView.pick = x.dataset.p; checkoutView(v); }));
  $$("[data-copy]", b).forEach((x) => (x.onclick = () => navigator.clipboard?.writeText(x.dataset.copy).then(() => toast("Copied"), () => toast("Couldn't copy: press and hold the text"))));
  if ($("#use", b)) $("#use", b).onclick = async () => { await change("settings.save", { checkout: p }); await syncNow(); checkoutView.pick = null; toast(`${PROVIDER_NAMES[p]} chosen`); checkoutView(v); };
  if ($("#salesloc", b)) $("#salesloc", b).onchange = async (e) => { await change("settings.save", { salesLoc: e.target.value }); toast("Saved"); };
  if ($("#savekeys", b)) $("#savekeys", b).onclick = async () => {
    const secrets = {}; for (const el of $$("[data-sec]", b)) if (el.value.trim()) secrets[el.dataset.sec] = el.value.trim();
    if (!Object.keys(secrets).length) return toast("Paste a key first");
    try { await api("/api/conn", { secrets }); toast("Keys saved (kept encrypted)"); checkoutView(v); } catch (e) { toast(e.message, 4000); }
  };
  $("#newkey", b).onclick = async () => { if (!confirm("Make a new API key? Every checkout connection must then be set up again with the new address.")) return; try { await api("/api/conn", { newApiKey: true }); toast("New key made"); checkoutView(v); } catch (e) { toast(e.message); } };
}

// ── Unmatched sales ────────────────────────────────────────────────────────────────────────────────────────────
export function unmatchedView(v) {
  const b = head(v, "Unmatched sales", "Sale lines from your checkout that didn't match an item by barcode, SKU or name. Link each one once: its sales come off stock now, and future sales match by themselves.");
  const groups = new Map();
  for (const u of S.snap.unmatched) { if (!groups.has(u.akey)) groups.set(u.akey, { akey: u.akey, label: u.label, rows: [] }); groups.get(u.akey).rows.push(u); }
  if (!groups.size) { b.innerHTML = '<p class="empty">Nothing to link. Every sale matched an item.</p>'; return; }
  b.innerHTML = `<ul class="menu">${[...groups.values()].map((g) => `<li><button data-a="${esc(g.akey)}"><b>${esc(g.label)}</b><small>${g.rows.map((u) => `${qtyText(u.qty)} sold · ${esc(SOURCE_NAMES[u.source] || u.source)}${S.snap.locations.length > 1 ? " · " + esc(locName(u.loc)) : ""}`).join("; ")}</small><span>Link ›</span></button></li>`).join("")}</ul>`;
  $$("[data-a]", b).forEach((x) => (x.onclick = async () => {
    const g = groups.get(x.dataset.a);
    const r = await pickItem(S.snap.items, { title: `"${g.label}" is…`, sub: "Tap the item this sale line is.", extra: '<button class="btn wide" data-extra="new">+ It\'s a new item</button>' });
    if (!r) return;
    let item = r;
    if (r.extra === "new") {
      const id = newId("p"), data = { id, name: g.label.slice(0, 120) };
      if (S.snap.items.some((i) => i.name.toLowerCase() === data.name.toLowerCase())) data.name += " (new)";
      await change("item.save", data, { local: { items: [{ ...data, sku: "", barcode: "", cost: null, price: null, low: null, supplier: "", archived: false }] } });
      item = data;
    }
    await change("unmatched.link", { akey: g.akey, item: item.id }, { fx: g.rows.map((u) => ({ item: item.id, loc: u.loc, delta: -u.qty })), local: { unmatched: g.rows.map((u) => ({ ...u, qty: 0 })) } });
    toast(`Linked to ${item.name}. Stock updated.`);
    if (r.extra === "new") editItem(item.id);
  }));
}

// ── Sales file import ──────────────────────────────────────────────────────────────────────────────────────────
function matchLocal(r) {
  const nm = r.name.toLowerCase().trim();
  return (r.barcode && S.snap.items.find((i) => i.barcode === r.barcode)) || (r.sku && S.snap.items.find((i) => i.sku && i.sku.toLowerCase() === r.sku.toLowerCase())) || (nm && S.snap.items.find((i) => i.name.toLowerCase() === nm)) || null;
}
export function fileView(v) {
  busy(v);
  const b = head(v, "Import a sales file", "Export the day's sales from your till as CSV or Excel (.xlsx). The first row needs headings: item name, SKU or barcode, and quantity sold.");
  b.innerHTML = `<label class="btn primary wide filebtn">Choose the file<input type="file" id="f" accept=".csv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label><div id="fp"></div>`;
  $("#f", b).onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const fp = $("#fp", b);
    let table;
    try { table = await readSheet(file); } catch (err) { fp.innerHTML = `<p class="msg">${esc(err.message || "That file couldn't be read.")}</p>`; return; }
    const m = mapColumns(table);
    if (m.error) { fp.innerHTML = `<p class="msg">${esc(m.error)}</p>`; return; }
    const fileId = `${file.name}|${file.size}|${file.lastModified}`.replace(/[^\w.|-]/g, "_").slice(0, 80);
    const seen = (await meta.get("files", {}))[fileId];
    const rows = m.rows.map((r) => ({ ...r, it: matchLocal(r) })), ok = rows.filter((r) => r.it), units = rows.reduce((t, r) => t + r.qty, 0);
    fp.innerHTML = `${seen ? `<p class="note">This file was already imported on ${when(seen)}. Importing it again changes nothing unless the file changed.</p>` : ""}
      <p><b>${rows.length}</b> lines, <b>${qtyText(units)}</b> units sold. <b>${ok.length}</b> match your items${rows.length - ok.length ? `; <b>${rows.length - ok.length}</b> don't yet (they'll wait in Unmatched sales for you to link)` : ""}.</p>
      ${locSelect("floc")}
      <table class="tbl"><tr><th>In the file</th><th>Qty</th><th>Your item</th></tr>${rows.slice(0, 30).map((r) => `<tr><td>${esc(r.name || r.sku || r.barcode)}</td><td>${qtyText(r.qty)}</td><td>${r.it ? esc(r.it.name) : '<em class="neg">no match</em>'}</td></tr>`).join("")}</table>
      ${rows.length > 30 ? `<p class="sub">+ ${rows.length - 30} more lines</p>` : ""}
      <button class="btn primary wide" id="fgo">Take these sales off stock</button>`;
    $("#fgo", b).onclick = async () => {
      const loc = $("#floc", b).value;
      const fx = ok.map((r) => ({ item: r.it.id, loc, delta: -r.qty }));
      await change("file.import", { fileId, name: file.name.slice(0, 60), loc, rows: m.rows.slice(0, 20000) }, { fx: seen ? [] : fx });
      const f = await meta.get("files", {}); f[fileId] = new Date().toISOString(); await meta.set("files", f);
      toast(`Sales file imported: ${qtyText(units)} units`, 3000); busy(v, false); S.view = null; render();
    };
  };
}

// ── Locations ──────────────────────────────────────────────────────────────────────────────────────────────────
export function locationsView(v) {
  const b = head(v, "Locations", "Each branch, shop or storeroom keeps its own stock. Pick one at the top of the screen, or All locations for the total.");
  b.innerHTML = `<ul class="menu">${S.snap.locations.map((l) => `<li><button data-l="${l.id}"><b>${esc(l.name)}</b><small>${qtyText(S.snap.items.reduce((t, i) => t + Math.max(0, qtyAt(i.id, l.id)), 0))} units${l.id === S.snap.settings.salesLoc ? " · checkout sales come off here" : ""}</small><span>Edit ›</span></button></li>`).join("")}</ul>
    <button class="btn primary wide" id="addl">+ Add a location</button>`;
  const edit = (l) => {
    const card = sheet(`<h2>${l ? "Location" : "New location"}</h2><form class="stack" id="lf"><label>Name<input id="l-name" maxlength="80" required value="${esc(l?.name || "")}"></label><p class="msg" id="msg"></p>
      <button class="btn primary">Save</button>${l && S.snap.locations.length > 1 ? '<button type="button" class="btn ghost danger" id="lrm">Remove location</button>' : ""}</form>`);
    $("#lf", card).onsubmit = async (e) => {
      e.preventDefault();
      const name = $("#l-name", card).value.trim();
      if (!name) return ($("#msg", card).textContent = "Type a name.");
      if (S.snap.locations.some((x) => x.id !== l?.id && x.name.toLowerCase() === name.toLowerCase())) return ($("#msg", card).textContent = "There's already a location with that name.");
      const data = { id: l?.id || newId("l"), name };
      await change("location.save", data, { local: { locations: [{ ...data, archived: false }] } });
      closeSheet(); toast("Saved"); render();
    };
    if ($("#lrm", card)) $("#lrm", card).onclick = async () => {
      const units = S.snap.items.reduce((t, i) => t + Math.max(0, qtyAt(i.id, l.id)), 0);
      if (!confirm(units ? `${l.name} still has ${qtyText(units)} units. Transfer them out first if they're real. Remove anyway?` : `Remove ${l.name}?`)) return;
      await change("location.save", { id: l.id, name: l.name, archived: true }, { local: { locations: [{ ...l, archived: true }] } });
      closeSheet(); toast("Removed"); render();
    };
  };
  $$("[data-l]", b).forEach((x) => (x.onclick = () => edit(S.snap.locations.find((l) => l.id === x.dataset.l))));
  $("#addl", b).onclick = () => edit(null);
}
export { gotCode };

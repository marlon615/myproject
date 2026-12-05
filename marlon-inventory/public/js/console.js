/** The Maker's Console for Marlon Inventory: create stores, the owner link (switch off / new link), paid switch, product import. */
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const app = $("#app");
let ck = null;
try {
  const h = location.hash.slice(1);
  if (/^[0-9a-f]{32}$/.test(h)) { ck = h; localStorage.setItem("inv-ck", h); history.replaceState(null, "", "/console"); }
  else ck = localStorage.getItem("inv-ck");
} catch { ck = /^[0-9a-f]{32}$/.test(location.hash.slice(1)) ? location.hash.slice(1) : null; }

async function call(action, body = {}) {
  const r = await fetch(`/api/console/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ck, ...body }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "That didn't work.");
  return d;
}
const link = (key) => `${location.origin}/?k=${key}`;
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "never");

async function load(msg = "") {
  if (!ck) { app.innerHTML = '<main class="gate"><h1>Maker\'s Console</h1><p>Open the console link you were given.</p></main>'; return; }
  let d;
  try { d = await call("stores"); } catch (e) { app.innerHTML = `<main class="gate"><h1>Maker's Console</h1><p>${esc(e.message)}</p></main>`; return; }
  const paid = d.stores.filter((s) => s.paid).length;
  app.innerHTML = `<header class="top"><div><b>Maker's Console</b><small>Marlon Inventory</small></div></header>
  <main class="console">
    <h2 class="h">Marlon Inventory stores</h2>
    <p class="sub">US$${d.price} per store, one-time. ${d.stores.length} store${d.stores.length === 1 ? "" : "s"}, ${paid} paid · US$${(paid * d.price).toLocaleString()} collected.</p>
    <form id="cf" class="row2"><input id="cn" placeholder="Store name" maxlength="80" required><button class="btn primary">Create</button></form>
    <p class="msg${msg ? " ok" : ""}" id="cm" role="status">${esc(msg)}</p>
    ${d.stores.map(storeCard).join("") || '<p class="empty">No stores yet.</p>'}
  </main>`;
  $("#cf").onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await call("create", { name: $("#cn").value }); load(`Created ${r.store.name}. It starts unpaid: tap Mark paid once they've paid.`); }
    catch (err) { $("#cm").textContent = err.message; $("#cm").classList.remove("ok"); }
  };
  app.querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => act(b)));
}
const CHECKOUTS = { square: "Square", shopify: "Shopify POS", lightspeed: "Lightspeed", loyverse: "Loyverse", clover: "Clover", marlon: "Marlon", api: "API", file: "Sales file" };
const linkRow = (s) => `<div class="lk${s.ownerOff ? " isoff" : ""}"><div><b>Owner link</b>${s.ownerOff ? ' <em>switched off</em>' : ""}<code>${esc(link(s.ownerKey))}</code></div>
    <div class="btns"><button class="btn small" data-act="copy" data-v="${esc(link(s.ownerKey))}">Copy</button>
    <button class="btn small ghost" data-act="ownerOff" data-id="${s.id}" data-on="${s.ownerOff ? 0 : 1}">${s.ownerOff ? "Switch on" : "Switch off"}</button>
    <button class="btn small ghost" data-act="newOwner" data-id="${s.id}">New link</button></div></div>`;
/** "Link Marlon invoicing": one shared product list for this store and a Marlon company; invoices take stock off. */
const marlonRow = (s) => `<div class="mlink" data-ml="${s.id}"><div><b>Link Marlon invoicing</b>
    <label class="sw"><input type="checkbox" data-act="marlon" data-id="${s.id}" ${s.marlon ? "checked" : ""} aria-label="Link Marlon invoicing for ${esc(s.name)}"><span></span></label>
    <small>${s.marlon ? `Linked to <b>${esc(s.marlon.name)}</b> since ${day(s.marlon.at)}. One product list; every Marlon invoice takes stock off here.` : "Off. Switch on to link this store to the Marlon company that owns it."}</small></div>
    <div class="mpick" data-mp="${s.id}" hidden></div></div>`;
const storeCard = (s) => `<section class="store" data-store="${s.id}">
  <div class="sh"><h3>${esc(s.name)}</h3><span class="pill ${s.paid ? "paid" : "unpaid"}">${s.paid ? "Paid" : "Unpaid"}</span></div>
  <p class="sub">${s.products.toLocaleString()} products · ${Number(s.units).toLocaleString()} units in stock · ${s.locations} location${s.locations === 1 ? "" : "s"} · checkout: ${esc(CHECKOUTS[s.checkout] || "not set")} · ${s.moves.toLocaleString()} stock moves · created ${day(s.created)} · last used ${day(s.lastActive)}</p>
  <button class="btn small ${s.paid ? "ghost" : "primary"}" data-act="paid" data-id="${s.id}" data-on="${s.paid ? 0 : 1}">${s.paid ? "Mark unpaid" : "Mark paid (US$149)"}</button>
  ${linkRow(s)}
  ${marlonRow(s)}
  <details><summary>Import products</summary>
    <p class="sub">One product per line: name and count (e.g. "iPhone 13 case black 12"). A name already in the store gets its count at that location set to the new number.</p>
    <input data-loc="${s.id}" placeholder="Location (blank = the main one)" maxlength="80">
    <textarea rows="8" data-imp="${s.id}" placeholder="Samsung A15 charger 20&#10;Screen protector iPhone 14, 35"></textarea>
    <button class="btn small primary" data-act="import" data-id="${s.id}">Load into ${esc(s.name)}</button><p class="msg" data-res="${s.id}"></p>
  </details></section>`;

async function act(b) {
  const id = b.dataset.id, a = b.dataset.act;
  try {
    if (a === "copy") { await navigator.clipboard.writeText(b.dataset.v); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); return; }
    if (a === "marlon") return marlonSwitch(b);
    if (a === "paid") { await call("set", { id, paid: b.dataset.on === "1" }); return load(); }
    if (a === "ownerOff") { await call("set", { id, [a]: b.dataset.on === "1" }); return load(); }
    if (a === "newOwner") {
      if (!confirm("Make a new link? The old link stops working at once; send the new one to the store.")) return;
      await call("set", { id, [a]: true }); return load("New link made. Copy it and send it to the store.");
    }
    if (a === "import") {
      const text = $(`[data-imp="${id}"]`).value, res = $(`[data-res="${id}"]`);
      const r = await call("import", { id, text, location: $(`[data-loc="${id}"]`).value });
      res.textContent = `Loaded ${r.lines} products into ${r.location}: ${r.added} new, ${r.updated} count changed, ${r.same} unchanged. The store now has ${r.store.products} products, ${r.store.units} units.`
        + (r.noCount.length ? ` No count found (loaded as 0): ${r.noCount.join(", ")}.` : "");
      $(`[data-imp="${id}"]`).value = "";
      setTimeout(() => load(res.textContent), 50);
    }
  } catch (e) { alert(e.message); }
}
async function marlonSwitch(b) {
  const id = b.dataset.id, pick = $(`[data-mp="${id}"]`);
  if (!b.checked) {
    b.checked = true;
    if (!confirm("Unlink Marlon invoicing? Marlon goes back to its own product list and invoices stop taking stock off here. Nothing is deleted.")) return;
    await call("marlon-link", { id, buyer: null }); return load("Unlinked.");
  }
  b.checked = false;
  pick.hidden = false; pick.textContent = "Loading Marlon companies…";
  let list;
  try { list = (await call("marlon-companies")).companies; } catch (e) { pick.textContent = e.message; return; }
  if (!list.length) { pick.textContent = "No Marlon companies yet. Create the company in Marlon's Maker's Console first."; return; }
  pick.innerHTML = `<select data-mc="${id}" aria-label="Marlon company"><option value="">Choose the Marlon company…</option>${list.map((c) =>
    `<option value="${c.id}">${esc(c.name)}${c.kind === "team" ? " (team)" : ""}${c.invStore && c.invStore !== id ? " · linked to another store" : ""}</option>`).join("")}</select>
    <button class="btn small primary" data-go="${id}">Link</button> <button class="btn small ghost" data-no="${id}">Cancel</button>`;
  $(`[data-no="${id}"]`).onclick = () => { pick.hidden = true; };
  $(`[data-go="${id}"]`).onclick = async (e) => {
    const buyer = $(`[data-mc="${id}"]`).value;
    if (!buyer) { alert("Choose the Marlon company first."); return; }
    e.target.disabled = true; e.target.textContent = "Linking…";
    try {
      const r = await call("marlon-link", { id, buyer });
      load(`Linked ${r.store.name} to ${r.store.marlon.name}. Marlon products merged: ${r.merged.added} added, ${r.merged.matched} already in the store (no duplicates).`);
    } catch (err) { alert(err.message); e.target.disabled = false; e.target.textContent = "Link"; }
  };
}
load();

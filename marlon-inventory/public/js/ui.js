/** Small screen helpers shared by every view. */
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const money = (c) => (c === null || c === undefined ? "—" : (c < 0 ? "-$" : "$") + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const qtyText = (q) => (Number.isInteger(q) ? String(q) : (Math.round(q * 1000) / 1000).toString());
export const when = (iso) => { if (!iso) return ""; const d = new Date(iso); return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); };
export const toCents = (v) => { const s = String(v ?? "").trim().replace(/[$,\s]/g, ""); if (!s) return null; if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined; return Math.round(Number(s) * 100); };
export const centsInput = (c) => (c === null || c === undefined ? "" : (c / 100).toFixed(2));

export function sheet(html, { onClose } = {}) {
  const sh = $("#sheet");
  sh.hidden = false;
  sh.innerHTML = `<div class="card"><button class="x" data-close aria-label="Close">×</button>${html}</div>`;
  sh.onclick = (e) => { if (e.target === sh || e.target.closest("[data-close]")) { closeSheet(); onClose?.(); } };
  sh.scrollTop = 0;
  return $(".card", sh);
}
export function closeSheet() { const sh = $("#sheet"); if (sh) { sh.hidden = true; sh.innerHTML = ""; } }
let toastT;
export function toast(text, ms = 2200) {
  let t = $(".toast"); if (!t) { t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = text; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), ms);
}
export function download(blob, name) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

/**
 * A list that only draws the rows on screen (fast with tens of thousands of items), with an A to Z letter bar.
 * rowHtml(item) → the inside of one row. onPick(item).
 */
export function vlist(container, items, { rowHtml, onPick, rowH = 46, letters = true, empty = "Nothing here." }) {
  container.innerHTML = `<div class="vwrap"><div class="vlist" tabindex="-1"><div class="vspace"></div></div>${letters ? `<div class="az">${"#ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => `<b>${c}</b>`).join("")}</div>` : ""}</div>`;
  const list = $(".vlist", container), space = $(".vspace", container);
  if (!items.length) { space.innerHTML = `<p class="empty">${empty}</p>`; return; }
  space.style.height = items.length * rowH + "px";
  let drawn = "";
  const draw = () => {
    const a = Math.max(0, Math.floor(list.scrollTop / rowH) - 8), b = Math.min(items.length, Math.ceil((list.scrollTop + list.clientHeight) / rowH) + 8), key = a + ":" + b;
    if (key === drawn) return; drawn = key;
    let h = "";
    for (let i = a; i < b; i++) h += `<div class="vrow" data-i="${i}">${rowHtml(items[i])}</div>`;
    space.innerHTML = h; // (positions set here, not in the HTML: the page's security policy blocks inline styles)
    for (const el of space.children) { el.style.top = +el.dataset.i * rowH + "px"; el.style.height = rowH + "px"; }
  };
  list.addEventListener("scroll", () => requestAnimationFrame(draw), { passive: true });
  new ResizeObserver(() => { drawn = ""; draw(); }).observe(list);
  draw();
  list.onclick = (e) => { const r = e.target.closest(".vrow"); if (r) onPick(items[+r.dataset.i]); };
  if (!letters) return;
  const az = $(".az", container), first = {};
  items.forEach((it, i) => { const c = (it.name || "").trim()[0]?.toUpperCase() || "#", L = /[A-Z]/.test(c) ? c : "#"; if (first[L] === undefined) first[L] = i; });
  const jump = (y) => {
    const r = az.getBoundingClientRect(), L = az.children, i = Math.max(0, Math.min(L.length - 1, Math.floor(((y - r.top) / r.height) * L.length)));
    for (let j = i; j < L.length; j++) if (first[L[j].textContent] !== undefined) { list.scrollTop = first[L[j].textContent] * rowH; return; }
  };
  az.addEventListener("click", (e) => jump(e.clientY));
  az.addEventListener("touchmove", (e) => { e.preventDefault(); jump(e.touches[0].clientY); }, { passive: false });
}

/** Pick one item from a searchable list (in a sheet). Resolves with the item, or null. */
export function pickItem(items, { title = "Choose the item", sub = "", extra = "" } = {}) {
  return new Promise((resolve) => {
    let picked = false;
    const card = sheet(`<h2>${esc(title)}</h2>${sub ? `<p class="sub">${sub}</p>` : ""}${extra}<input type="search" class="psearch" placeholder="Search ${items.length} items" autocomplete="off"><div class="plist"></div>`, { onClose: () => !picked && resolve(null) });
    const draw = (q) => {
      q = q.trim().toLowerCase();
      const list = q ? items.filter((i) => i.name.toLowerCase().includes(q) || (i.sku || "").toLowerCase().includes(q) || (i.barcode || "").includes(q)) : items;
      vlist($(".plist", card), list, { rowHtml: (i) => `<span class="nm">${esc(i.name)}</span>${i.sku ? `<small class="sk">${esc(i.sku)}</small>` : ""}`, onPick: (i) => { picked = true; closeSheet(); resolve(i); }, letters: false, empty: "No item matches." });
    };
    draw(""); $(".psearch", card).oninput = (e) => draw(e.target.value);
    card.addEventListener("click", (e) => { const b = e.target.closest("[data-extra]"); if (b) { picked = true; closeSheet(); resolve({ extra: b.dataset.extra }); } });
  });
}
export function confirmBox(text) { return Promise.resolve(window.confirm(text)); }

/**
 * The terms a customer agrees to, shown inside the app (phone, owner dashboard and boss dashboard):
 *   "marlon": the Marlon terms (/terms): every customer, before Marlon opens (a team's boss agrees for the company).
 *   "pro":    the Marlon Pro terms (/pro-terms): only once Marlon Pro is switched on, before any Pro feature opens.
 * The page itself is shown (fetched; kept for offline by the service worker), with "I have read and agree" and "I agree".
 *
 *   termsScreen({ which, lead, onAgree })   → an element; onAgree(atISO) runs when the customer taps "I agree"
 */
export const TERMS = {
  marlon: { url: "/terms", title: "Marlon terms and conditions", short: "the Marlon terms and conditions" },
  pro: { url: "/pro-terms", title: "Marlon Pro terms", short: "the Marlon Pro terms" },
};

function make(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

async function termsText(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(String(res.status));
  const doc = new DOMParser().parseFromString(await res.text(), "text/html");
  const main = doc.querySelector("main.terms");
  if (!main) throw new Error("no terms");
  main.querySelector("h1")?.remove();
  main.querySelector(".contact")?.remove();
  for (const a of main.querySelectorAll("a")) { a.target = "_blank"; a.rel = "noopener"; }
  for (const e of main.querySelectorAll("[id]")) e.removeAttribute("id"); // (the page's anchors would clash with the app's own ids)
  for (const e of main.querySelectorAll("[aria-labelledby]")) e.removeAttribute("aria-labelledby");
  return [...main.childNodes].map((n) => document.importNode(n, true));
}

export function termsScreen({ which, lead, onAgree }) {
  const t = TERMS[which];
  const body = make("div", { class: "terms-box", tabindex: "0", role: "region", "aria-label": t.title }, make("p", { class: "terms-loading" }, "Loading the terms…"));
  const tick = make("input", { type: "checkbox", id: `terms-tick-${which}`, class: "terms-tick" });
  const agree = make("button", { type: "button", class: "btn btn-primary btn-block terms-agree", id: `terms-agree-${which}`, disabled: true }, "I agree");
  const err = make("p", { class: "terms-err", role: "alert", hidden: true });
  tick.addEventListener("change", () => { agree.disabled = !tick.checked; });
  agree.addEventListener("click", async () => {
    if (!tick.checked) return;
    agree.disabled = true; agree.textContent = "Saving…";
    try { await onAgree(new Date().toISOString()); }
    catch (e) { err.textContent = e?.message || "Couldn't save. Try again."; err.hidden = false; agree.disabled = false; agree.textContent = "I agree"; }
  });
  const box = make("section", { class: "terms-gate card", "data-which": which, "aria-labelledby": `terms-h-${which}` },
    make("p", { class: "terms-kicker" }, which === "pro" ? "Marlon Pro" : "Marlon"),
    make("h1", { class: "terms-title", id: `terms-h-${which}` }, t.title),
    lead ? make("p", { class: "terms-lead" }, lead) : null,
    body,
    make("p", { class: "terms-open" }, make("a", { href: t.url, target: "_blank", rel: "noopener" }, "Open the terms in a new tab")),
    make("label", { class: "terms-check", for: tick.id }, tick, make("span", {}, `I have read and agree to ${t.short} for my business.`)),
    err, agree);
  termsText(t.url).then((nodes) => body.replaceChildren(...nodes), () => {
    body.replaceChildren(make("p", {}, "The terms couldn't be loaded here. ", make("a", { href: t.url, target: "_blank", rel: "noopener" }, "Read them on this page"), ", then come back to agree."));
  });
  return box;
}

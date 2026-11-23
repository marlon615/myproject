// The owner's private console: every church, its calls and extra calls, plan, PayPal payment status and an on/off switch.
import { $, $$, api, esc, form, toast, ago, dur, money } from "./common.js";

const ov = $("#ov");
const STATUS = { setup: ["No plan yet", "warn"], trialing: ["Trial", "brand"], active: ["Paying", "ok"], past_due: ["Payment failed", "urgent"], unpaid: ["Unpaid", "urgent"], canceled: ["Cancelled", "warn"],
  incomplete: ["Checkout unfinished", "warn"], incomplete_expired: ["Checkout expired", "warn"], paused: ["Paused", "warn"] };

async function start() {
  const st = await api("/api/owner/state");
  if (st.authed) return dashboard();
  ov.innerHTML = `<div class="narrow" style="margin:0 auto"><h1 style="font-size:2rem">${st.claimed ? "Owner sign-in" : "Set your owner passcode"}</h1>
    <form id="of" class="card" novalidate><div class="error" hidden></div>
      ${st.claimed ? "" : `<p class="muted small">First visit: choose the passcode that will protect this console. Use at least 12 characters and keep it somewhere safe.</p>`}
      <div class="field"><label for="pc">Passcode</label><input id="pc" name="passcode" type="password" autocomplete="${st.claimed ? "current-password" : "new-password"}" required></div>
      <button class="btn block" type="submit">${st.claimed ? "Sign in" : "Save passcode"}</button></form></div>`;
  form($("#of"), async (d) => { await api(`/api/owner/${st.claimed ? "login" : "claim"}`, { method: "POST", body: { passcode: d.passcode } }); dashboard(); });
}

async function dashboard() {
  $("#out").hidden = false;
  const [{ churches, services, extraCallCents }, { overages }] = await Promise.all([api("/api/owner/churches"), api("/api/owner/overages")]);
  const paying = churches.filter((c) => c.status === "active"), trial = churches.filter((c) => c.status === "trialing");
  const mrr = paying.reduce((s, c) => s + c.priceCents, 0), calls = churches.reduce((s, c) => s + c.calls, 0);
  const extraCalls = churches.reduce((s, c) => s + c.extra, 0), extraCents = churches.reduce((s, c) => s + c.extraCents, 0);
  const missing = Object.entries({ "Telnyx calls": services.telnyx, "Telnyx texting": services.texting, "PayPal keys": services.paypal, "Email (Resend)": services.email, "AI (Anthropic)": services.ai }).filter(([, ok]) => !ok).map(([k]) => k);
  const EXTRA = { paid: ["Charged", "ok"], added: ["On next PayPal payment", "brand"], pending: ["Billing", "warn"], failed: ["Failed", "urgent"], waived: ["Waived", ""] };
  ov.innerHTML = `<div class="pagehead"><h1 style="font-size:2rem;margin:0">All churches</h1><button class="btn ghost small" id="refresh">Refresh</button></div>
    ${missing.length ? `<div class="notice"><b>Not connected yet:</b> ${missing.map(esc).join(", ")}. Add these keys in Cloudflare so calls, texts, payments and email work.</div>` : services.paypalPlans ? `<div class="okbox">All services connected.</div>` : ""}
    ${services.paypal && !services.paypalPlans ? `<div class="card" id="pp-setup" style="margin-bottom:14px"><h3>Connect PayPal</h3><p class="small muted">One tap creates the Church and Growing Church plans in your PayPal account (each with the 14-day free trial) and connects PayPal's payment notices to Greetwell Desk.</p>
      <div class="error" hidden></div><button class="btn" id="pp-go">Connect PayPal</button></div>` : ""}
    <div class="grid stats" style="margin-bottom:18px">
      <div class="card wide"><div class="tiny">Churches</div><div class="stat">${churches.length}</div><div class="small muted">${paying.length} paying · ${trial.length} on trial</div></div>
      <div class="card"><div class="tiny">Monthly plans (paying)</div><div class="stat">${money(mrr)}</div><div class="small muted">Before PayPal fees</div></div>
      <div class="card"><div class="tiny">Calls this month</div><div class="stat">${calls.toLocaleString()}</div><div class="small muted">All churches</div></div>
      <div class="card wide" id="od-extra"><div class="tiny">Extra calls this month</div><div class="stat">${extraCalls.toLocaleString()}</div><div class="small muted">${money(extraCents)} to bill at ${money(extraCallCents)} each (free-trial extra calls not charged)</div></div>
    </div>
    <input type="search" id="q" placeholder="Search churches" aria-label="Search churches" style="margin-bottom:12px">
    <div class="list" id="cl">${churches.length ? churches.map((c) => row(c, extraCallCents)).join("") : `<div class="empty"><p>No churches yet.</p></div>`}</div>
    <h2 style="margin-top:26px;font-size:1.4rem">Extra-call billing</h2>
    <p class="small muted">Extra calls are billed through PayPal after each month ends: added to the church's PayPal balance, then charged. If the charge doesn't go through right away, PayPal collects it with the next monthly payment.</p>
    <div class="list" id="ol">${overages.length ? overages.map((o) => { const [l, t] = EXTRA[o.status] || [o.status, ""]; return `<div class="item"><div class="body"><div class="title">${esc(o.name)} · ${esc(o.month)}<span class="pill ${t}">${esc(l)}</span></div>
      <div class="sub">${o.extra} extra call${o.extra === 1 ? "" : "s"} · ${money(o.cents)}${o.error ? ` · ${esc(o.error)}` : ""}</div>
      ${o.status === "failed" ? `<div class="row small" style="margin-top:6px"><button class="link" data-extra="retry" data-church="${o.church}" data-month="${o.month}">Try again</button><button class="link" data-extra="waive" data-church="${o.church}" data-month="${o.month}">Waive</button></div>` : ""}</div></div>`; }).join("") : `<div class="empty"><p>No extra-call charges yet.</p></div>`}</div>`;
  $("#refresh").addEventListener("click", dashboard);
  $("#q").addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); $$("#cl .item").forEach((r) => (r.hidden = !r.dataset.s.includes(q))); });
  $$("[data-on]").forEach((sw) => sw.addEventListener("change", async () => {
    const on = sw.checked, name = sw.dataset.name;
    if (!on && !confirm(`Turn Greetwell Desk off for ${name}? Their calls will get a short "can't take your call" message until you turn it back on.`)) { sw.checked = true; return; }
    try { await api(`/api/owner/churches/${sw.dataset.on}/enabled`, { method: "POST", body: { enabled: on } }); toast(`${name} is ${on ? "on" : "off"}`); }
    catch (e) { sw.checked = !on; toast(e.message); }
  }));
  $$("[data-calls]").forEach((b) => b.addEventListener("click", () => showCalls(b.dataset.calls, b.dataset.name)));
  $("#pp-go")?.addEventListener("click", async (e) => {
    const err = $("#pp-setup .error"); err.hidden = true; e.target.disabled = true; e.target.textContent = "Connecting…";
    try { const r = await api("/api/owner/paypal/setup", { method: "POST" }); if (r.error) throw new Error(r.error); toast("PayPal is connected"); dashboard(); }
    catch (x) { err.textContent = x.message; err.hidden = false; e.target.disabled = false; e.target.textContent = "Connect PayPal"; }
  });
  $$("[data-extra]").forEach((b) => b.addEventListener("click", async () => {
    if (b.dataset.extra === "waive" && !confirm("Waive these extra calls? The church won't be charged for them.")) return;
    b.disabled = true;
    try { await api(`/api/owner/churches/${b.dataset.church}/extra`, { method: "POST", body: { month: b.dataset.month, action: b.dataset.extra } }); toast(b.dataset.extra === "waive" ? "Waived" : "Tried again"); } catch (e) { toast(e.message); }
    dashboard();
  }));
  $$("[data-number]").forEach((b) => b.addEventListener("click", async () => { b.disabled = true; b.textContent = "Ordering…"; try { await api(`/api/owner/churches/${b.dataset.number}/number`, { method: "POST" }); } catch (e) { toast(e.message); } dashboard(); }));
}

function row(c, extraCallCents) {
  const [label, tone] = STATUS[c.status] || [c.status, "warn"], over = c.calls > c.planCalls;
  return `<div class="item" data-s="${esc(`${c.name} ${c.owner?.email || ""} ${c.owner?.name || ""} ${c.phone}`.toLowerCase())}">
    <div class="body"><div class="title">${esc(c.name || "(no name)")}<span class="pill ${tone}">${esc(label)}</span>${c.enabled ? "" : `<span class="pill urgent">Off</span>`}${c.urgentOpen ? `<span class="pill urgent">${c.urgentOpen} urgent open</span>` : ""}</div>
      <div class="sub">${esc(c.owner ? `${c.owner.name} · ${c.owner.email}` : "")}</div>
      <div class="small muted" style="margin-top:4px">${esc(c.planName)} ${money(c.priceCents)}/mo · <b class="od-usage" style="color:${over ? "var(--urgent)" : "inherit"}">${c.calls.toLocaleString()} of ${c.planCalls.toLocaleString()} calls</b> this month${c.extra ? ` · <b class="od-over">${c.extra} extra${c.extraCents ? ` = ${money(c.extraCents)}` : ""}${c.extraFree ? ` (${c.extraFree} free in trial)` : ""}</b>` : ""} · ${c.totalCalls} total
        ${c.lastMonth.calls || c.lastMonth.billing ? ` · Last month ${c.lastMonth.calls} calls${c.lastMonth.extra ? `, ${c.lastMonth.extra} extra = ${money(c.lastMonth.cents)} (${esc(c.lastMonth.billing?.status || "to bill")})` : ""}` : ""}
        · PayPal ${c.paypal ? "subscribed" : "not subscribed"}${c.billingError ? ` <span style="color:var(--urgent)">(${esc(c.billingError)})</span>` : ""}
        ${c.trialEnd && c.status === "trialing" ? ` · trial ends ${esc(new Date(c.trialEnd).toLocaleDateString())}` : ""}</div>
      <div class="small muted">${c.phone ? `Number ${esc(c.phone)}` : c.numberStatus === "failed" ? `<span style="color:var(--urgent)">Number failed: ${esc(c.numberError || "")}</span>` : `No number (${esc(c.numberStatus)})`}
        · Terms agreed ${c.termsAt ? esc(new Date(c.termsAt).toLocaleDateString()) : "—"} · Joined ${esc(new Date(c.created).toLocaleDateString())}${c.lastCall ? ` · Last call ${esc(ago(c.lastCall))}` : ""}</div>
      <div class="row small" style="margin-top:8px"><button class="link" data-calls="${c.id}" data-name="${esc(c.name)}">See calls</button>${!c.phone && ["trialing", "active", "past_due"].includes(c.status) ? `<button class="link" data-number="${c.id}">Order number again</button>` : ""}</div>
      <div id="calls-${c.id}"></div></div>
    <label class="switch" title="Greetwell Desk on or off for this church"><input type="checkbox" data-on="${c.id}" data-name="${esc(c.name)}" ${c.enabled ? "checked" : ""} aria-label="Greetwell Desk on for ${esc(c.name)}"><span></span></label></div>`;
}

async function showCalls(id, name) {
  const box = $(`#calls-${id}`);
  if (box.innerHTML) { box.innerHTML = ""; return; }
  const { calls } = await api(`/api/owner/churches/${id}/calls`);
  box.innerHTML = `<div class="scroll-x" style="margin-top:10px"><table class="t"><thead><tr><th>When</th><th>From</th><th>Length</th><th>Summary</th></tr></thead><tbody>
    ${calls.length ? calls.map((c) => `<tr><td>${esc(ago(c.started))}</td><td>${esc(c.fromPretty)}</td><td>${esc(dur(c.seconds))}</td><td>${c.urgent ? `<span class="pill urgent">Urgent</span> ` : ""}${esc(c.summary || c.status)}</td></tr>`).join("") : `<tr><td colspan="4" class="muted">No calls yet for ${esc(name)}.</td></tr>`}</tbody></table></div>`;
}

$("#out").addEventListener("click", async () => { await api("/api/owner/logout", { method: "POST" }); location.reload(); });
start().catch((e) => (ov.innerHTML = `<div class="error">${esc(e.message)}</div>`));

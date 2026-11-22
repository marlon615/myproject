// The owner's private console: every church, its calls, minutes, plan, payment status and an on/off switch.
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
  const { churches, services } = await api("/api/owner/churches");
  const paying = churches.filter((c) => c.status === "active"), trial = churches.filter((c) => c.status === "trialing");
  const mrr = paying.reduce((s, c) => s + c.priceCents, 0), minutes = churches.reduce((s, c) => s + c.minutes, 0), calls = churches.reduce((s, c) => s + c.calls, 0);
  const missing = Object.entries({ "Telnyx calls": services.telnyx, "Telnyx texting": services.texting, "Stripe": services.stripe, "Stripe prices": services.prices, "Email (Resend)": services.email, "AI (Anthropic)": services.ai }).filter(([, ok]) => !ok).map(([k]) => k);
  ov.innerHTML = `<div class="pagehead"><h1 style="font-size:2rem;margin:0">All churches</h1><button class="btn ghost small" id="refresh">Refresh</button></div>
    ${missing.length ? `<div class="notice"><b>Not connected yet:</b> ${missing.map(esc).join(", ")}. Add these keys in Cloudflare so calls, texts, payments and email work.</div>` : `<div class="okbox">All services connected.</div>`}
    <div class="grid stats" style="margin-bottom:18px">
      <div class="card wide"><div class="tiny">Churches</div><div class="stat">${churches.length}</div><div class="small muted">${paying.length} paying · ${trial.length} on trial</div></div>
      <div class="card"><div class="tiny">Monthly revenue (paying)</div><div class="stat">${money(mrr)}</div><div class="small muted">Before Stripe fees</div></div>
      <div class="card"><div class="tiny">Minutes this month</div><div class="stat">${minutes.toLocaleString()}</div><div class="small muted">${calls} calls</div></div>
    </div>
    <input type="search" id="q" placeholder="Search churches" aria-label="Search churches" style="margin-bottom:12px">
    <div class="list" id="cl">${churches.length ? churches.map(row).join("") : `<div class="empty"><p>No churches yet.</p></div>`}</div>`;
  $("#refresh").addEventListener("click", dashboard);
  $("#q").addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); $$("#cl .item").forEach((r) => (r.hidden = !r.dataset.s.includes(q))); });
  $$("[data-on]").forEach((sw) => sw.addEventListener("change", async () => {
    const on = sw.checked, name = sw.dataset.name;
    if (!on && !confirm(`Turn Greetwell Desk off for ${name}? Their calls will get a short "can't take your call" message until you turn it back on.`)) { sw.checked = true; return; }
    try { await api(`/api/owner/churches/${sw.dataset.on}/enabled`, { method: "POST", body: { enabled: on } }); toast(`${name} is ${on ? "on" : "off"}`); }
    catch (e) { sw.checked = !on; toast(e.message); }
  }));
  $$("[data-calls]").forEach((b) => b.addEventListener("click", () => showCalls(b.dataset.calls, b.dataset.name)));
  $$("[data-number]").forEach((b) => b.addEventListener("click", async () => { b.disabled = true; b.textContent = "Ordering…"; try { await api(`/api/owner/churches/${b.dataset.number}/number`, { method: "POST" }); } catch (e) { toast(e.message); } dashboard(); }));
}

function row(c) {
  const [label, tone] = STATUS[c.status] || [c.status, "warn"], over = c.minutes > c.planMinutes;
  return `<div class="item" data-s="${esc(`${c.name} ${c.owner?.email || ""} ${c.owner?.name || ""} ${c.phone}`.toLowerCase())}">
    <div class="body"><div class="title">${esc(c.name || "(no name)")}<span class="pill ${tone}">${esc(label)}</span>${c.enabled ? "" : `<span class="pill urgent">Off</span>`}${c.urgentOpen ? `<span class="pill urgent">${c.urgentOpen} urgent open</span>` : ""}</div>
      <div class="sub">${esc(c.owner ? `${c.owner.name} · ${c.owner.email}` : "")}</div>
      <div class="small muted" style="margin-top:4px">${esc(c.planName)} ${money(c.priceCents)}/mo · <b style="color:${over ? "var(--urgent)" : "inherit"}">${c.minutes.toLocaleString()} / ${c.planMinutes.toLocaleString()} min</b>${over ? " (over)" : ""} · ${c.calls} calls this month · ${c.totalCalls} total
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

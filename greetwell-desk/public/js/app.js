// The church dashboard: home, calls (with recordings and transcripts), messages and prayer requests, meetings,
// church details, a typed test of the receptionist, team and billing. Phone first; hash routes.
import { $, $$, api, esc, form, toast, ago, when, dur, money } from "./common.js";

const S = { me: null, church: null, role: null, cid: null, plans: null };
const view = $("#view");
const admin = () => S.role === "owner" || S.role === "admin";
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const VOICES = [["AWS.Polly.Joanna-Neural", "Joanna (warm, female)"], ["AWS.Polly.Ruth-Neural", "Ruth (gentle, female)"], ["AWS.Polly.Danielle-Neural", "Danielle (bright, female)"],
  ["AWS.Polly.Matthew-Neural", "Matthew (calm, male)"], ["AWS.Polly.Stephen-Neural", "Stephen (steady, male)"], ["AWS.Polly.Gregory-Neural", "Gregory (deep, male)"]];
const ZONES = [["America/New_York", "Eastern"], ["America/Chicago", "Central"], ["America/Denver", "Mountain"], ["America/Phoenix", "Arizona"], ["America/Los_Angeles", "Pacific"],
  ["America/Anchorage", "Alaska"], ["Pacific/Honolulu", "Hawaii"], ["America/Puerto_Rico", "Atlantic (Puerto Rico)"]];
const STATUS = { setup: ["Not started", "warn"], trialing: ["Free trial", "brand"], active: ["Active", "ok"], past_due: ["Payment due", "urgent"], unpaid: ["Unpaid", "urgent"],
  canceled: ["Cancelled", "warn"], incomplete: ["Finish with PayPal", "warn"], incomplete_expired: ["Not started", "warn"], paused: ["Paused", "warn"] };
const initials = (n) => (String(n || "").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("") || "?").toUpperCase();
const callerLabel = (c) => c.caller_name || c.fromPretty || "Unknown caller";
const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
const EXTRA_BILL = { paid: "Charged through PayPal", added: "Added to your next PayPal payment", pending: "Billing through PayPal", failed: "PayPal couldn't charge it yet", waived: "Waived" };
/** Calls this month against the plan, with any extra calls and their charge. */
function usageCard(c, { wide = true } = {}) {
  const u = c.usage, pct = Math.min(100, Math.round((u.calls / Math.max(1, u.limit)) * 100)), price = money(c.extraCallCents);
  const extraLine = u.extra ? `<div class="small" id="extra-line" style="margin-top:6px;color:var(--warn)"><b>${u.extra} extra call${u.extra === 1 ? "" : "s"}</b> over your ${u.limit}${u.extraCharged ? ` · ${u.extraCharged} × ${price} = <b>${money(u.extraCents)}</b>, billed through PayPal after ${esc(monthName(u.month))}` : ""}${u.extraFree ? ` · ${u.extraFree} free during your trial` : ""}</div>` : "";
  return `<div class="card${wide ? " wide" : ""}" id="usage-card"><div class="tiny">Calls this month</div><div class="stat">${u.calls}<span class="small muted"> of ${u.limit.toLocaleString()}</span></div>
    <div class="meter${u.calls > u.limit ? " over" : ""}"><i style="width:${pct}%"></i></div>
    <div class="small muted" style="margin-top:6px">${esc(c.planName)} plan · ${u.calls >= u.limit ? `Calls keep being answered; each extra call is ${price}` : `${u.limit - u.calls} call${u.limit - u.calls === 1 ? "" : "s"} left this month`}</div>${extraLine}</div>`;
}

// ── Boot ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function boot() {
  try { S.me = await api("/api/me"); }
  catch (e) { if (e.status === 401) return location.replace("/login"); return fatal(e.message); }
  if (!S.me.churches.length) return fatal("Your account isn't part of a church yet. Ask your church's admin for an invitation.");
  let saved = null; try { saved = localStorage.getItem("greetwell.church"); } catch {}
  S.cid = S.me.churches.some((c) => c.id === saved) ? saved : S.me.churches[0].id;
  const plan = new URLSearchParams(location.search).get("plan");
  if (plan) { try { sessionStorage.setItem("greetwell.plan", plan); } catch {} history.replaceState(null, "", "/app" + location.hash); }
  await loadChurch();
  window.addEventListener("hashchange", route);
  route();
}
function fatal(msg) { view.innerHTML = `<div class="card narrow" style="margin:40px auto"><p>${esc(msg)}</p><button class="btn ghost" data-act="logout">Sign out</button></div>`; }
async function loadChurch() {
  const r = await api(`/api/c/${S.cid}`);
  S.church = r.church; S.role = r.role;
  chrome();
}
const C = (p = "") => `/api/c/${S.cid}${p}`;

function chrome() {
  const c = S.church, n = c.counts;
  const links = [["#/", "🏠", "Home"], ["#/calls", "📞", "Calls", n.urgent, true], ["#/inbox", "✉️", "Messages", n.messages + n.prayers], ["#/meetings", "📅", "Meetings", n.bookings, false, true],
    ["#/details", "⛪", "Church details"], ["#/try", "💬", "Try it"], ["#/team", "👥", "Team"], ["#/billing", "💳", "Billing"]];
  $("#sideNav").innerHTML = links.map(([h, i, t, b, urgent, soft]) => `<a href="${h}" data-nav="${h}"><span class="ico" aria-hidden="true">${i}</span>${t}${b ? `<span class="badge${urgent ? "" : " soft"}">${b}</span>` : ""}</a>`).join("");
  $("#tabbar").innerHTML = [["#/", "🏠", "Home"], ["#/calls", "📞", "Calls", n.urgent], ["#/inbox", "✉️", "Messages", n.messages + n.prayers], ["#/meetings", "📅", "Meetings"], ["#/more", "☰", "More"]]
    .map(([h, i, t, b]) => `<a href="${h}" data-nav="${h}"><span class="ico" aria-hidden="true">${i}</span>${t}${b ? `<span class="dot">${b}</span>` : ""}</a>`).join("");
  $("#sideChurch").textContent = c.settings.name; $("#sideUser").textContent = S.me.account.email; $("#mobChurch").textContent = c.settings.name || "Greetwell Desk";
  const [label, tone] = STATUS[c.status] || [c.status, "warn"];
  $("#mobPill").innerHTML = `<span class="pill ${tone}">${esc(label)}</span>`;
  document.title = `${c.settings.name} · Greetwell Desk`;
}

function route() {
  const h = location.hash.replace(/^#/, "") || "/", [path] = h.split("?"), seg = path.split("/").filter(Boolean);
  const top = "#/" + (seg[0] || "");
  $$("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === top || (top === "#/more" && ["#/details", "#/try", "#/team", "#/billing"].includes(a.dataset.nav) && false)));
  if (["#/details", "#/try", "#/team", "#/billing"].includes(top)) $$('#tabbar [data-nav="#/more"]').forEach((a) => a.classList.add("on"));
  $("#mobPill").hidden = top === "#/billing"; // (Billing shows the plan status next to its title: only once on screen)
  window.scrollTo(0, 0);
  if (!S.church.termsCurrent) return termsGate();
  const views = { "": home, calls: seg[1] ? () => callDetail(seg[1]) : calls, inbox, meetings, details, try: tryIt, team, billing, more };
  (views[seg[0] || ""] || home)().catch((e) => { view.innerHTML = `<div class="error">${esc(e.message)}</div>`; if (e.data?.terms) { S.church.termsCurrent = false; termsGate(); } });
}
const head = (title, right = "") => `<div class="pagehead"><h1>${esc(title)}</h1>${right}</div>`;

function banners() {
  const c = S.church, out = [];
  if (!c.enabled) out.push(`<div class="error">Greetwell Desk is switched off for your church right now, so calls aren't being answered. Please contact Greetwell Desk support.</div>`);
  if (c.status === "setup" || c.status === "incomplete_expired") out.push(`<div class="notice"><b>Start your free trial</b> so Greetwell Desk can answer your calls. <a href="#/billing">Choose a plan</a></div>`);
  if (["past_due", "unpaid"].includes(c.status)) out.push(`<div class="error">PayPal couldn't take your last payment. Update your payment method in your PayPal account to keep calls answered. <a href="#/billing">Billing</a></div>`);
  if (c.status === "incomplete") out.push(`<div class="notice">Your PayPal sign-up isn't finished yet. <a href="#/billing">Open Billing</a> to finish or choose a plan again.</div>`);
  if (c.status === "canceled") out.push(c.live ? `<div class="notice">Your plan is cancelled. Calls are answered until ${esc(new Date(c.paidThrough).toLocaleDateString(undefined, { month: "long", day: "numeric" }))}. <a href="#/billing">Choose a plan</a></div>`
    : `<div class="notice">Your plan is cancelled and calls aren't being answered. <a href="#/billing">Choose a plan</a></div>`);
  return out.join("");
}

// ── Terms (must agree before anything else) ─────────────────────────────────────────────────────────────────
function termsGate() {
  view.innerHTML = `<div class="card" style="max-width:620px;margin:20px auto">
    <h2>Updated terms</h2><p class="muted">Greetwell Desk's terms have changed. ${admin() ? "Please read and agree to continue using Greetwell Desk." : "Your church's admin needs to agree to them before Greetwell Desk can be used."}</p>
    <p><a href="/terms" target="_blank">Read the Terms of Service</a> · <a href="/privacy" target="_blank">Read the Privacy Policy</a></p>
    ${admin() ? `<form id="tf"><div class="error" hidden></div><div class="field notice"><label class="check"><input type="checkbox" id="tagree"><span>I agree to the Terms of Service and Privacy Policy on behalf of ${esc(S.church.settings.name)}, including call recording with notice to callers.</span></label></div>
    <button class="btn" type="submit">I agree</button></form>` : ""}</div>`;
  if (admin()) form($("#tf"), async () => {
    if (!$("#tagree").checked) throw new Error("Please tick “I agree” to continue.");
    await api(C("/terms"), { method: "POST", body: { agree: true } });
    await loadChurch(); route();
  });
}

// ── Home ────────────────────────────────────────────────────────────────────────────────────────────────────
async function home() {
  const c = S.church, [{ calls: recent }] = await Promise.all([api(C("/calls"))]);
  const live = c.live;
  const steps = [
    [c.ready.ok, "Add your church details", c.ready.ok ? "Done" : `Still needed: ${c.ready.missing.join(", ")}`, "#/details"],
    [live, "Start your 14-day free trial", live ? (STATUS[c.status] || [c.status])[0] : "Choose a plan to get your Greetwell Desk number", "#/billing"],
    [Boolean(c.phone), "Get your Greetwell Desk phone number", c.phone ? c.phonePretty : c.numberStatus === "failed" ? "We couldn't get a number yet. Open Billing to try again." : c.numberStatus === "ordering" ? "Getting your number…" : "Comes with your plan", "#/billing"],
    [false, "Forward unanswered calls to Greetwell Desk", c.phone ? `In your phone provider's settings, turn on “forward when busy or unanswered” to ${c.phonePretty}.` : "Once you have your number", "#/details"],
    [false, "Try a conversation", "Type to the receptionist to hear how it answers.", "#/try"],
  ];
  const showSetup = !(c.ready.ok && live && c.phone && recent.length);
  view.innerHTML = `${head(`Welcome${S.me.account.name ? `, ${esc(S.me.account.name.split(" ")[0])}` : ""}`)}${banners()}
    ${showSetup ? `<div class="card" style="margin-bottom:14px"><h3>Get Greetwell Desk answering</h3><ol class="checklist" style="padding-left:20px;margin:6px 0 0">
      ${steps.map(([ok, t, d, href]) => `<li><a href="${href}" style="color:inherit;text-decoration:none"><b class="${ok ? "done" : ""}">${ok ? "✓ " : ""}${esc(t)}</b><div class="small muted">${esc(d)}</div></a></li>`).join("")}</ol></div>` : ""}
    <div class="grid stats">
      <div class="card wide"><div class="tiny">Your Greetwell Desk number</div><div class="stat" style="font-size:1.5rem">${esc(c.phonePretty || "Not yet")}</div><div class="small muted">${c.phone ? "Forward unanswered calls here" : "Comes with your plan"}</div></div>
      ${usageCard(c)}
      <a class="card" href="#/calls?urgent=1" style="text-decoration:none;color:inherit"><div class="tiny">Urgent, not done</div><div class="stat" style="color:${c.counts.urgent ? "var(--urgent)" : "inherit"}">${c.counts.urgent}</div><div class="small muted">Deaths, hospital visits, crises</div></a>
      <a class="card" href="#/inbox" style="text-decoration:none;color:inherit"><div class="tiny">New messages &amp; prayer requests</div><div class="stat">${c.counts.messages + c.counts.prayers}</div><div class="small muted">${c.counts.bookings} upcoming meeting${c.counts.bookings === 1 ? "" : "s"}</div></a>
    </div>
    <div class="row between" style="margin:22px 0 10px"><h3 style="margin:0">Recent calls</h3><a href="#/calls" class="small">See all</a></div>
    ${callList(recent.slice(0, 6))}`;
}

function callList(list) {
  if (!list.length) return `<div class="list"><div class="empty"><div class="big">📞</div><p>No calls yet. When Greetwell Desk answers a call, it shows up here with a summary, the recording and the transcript.</p></div></div>`;
  return `<div class="list">${list.map((c) => `<a class="item${c.urgent ? " urgent" : ""}${c.handled ? " done" : ""}" href="#/calls/${c.id}">
    <div class="avatar${c.urgent ? " urgent" : ""}">${c.urgent ? "!" : esc(initials(c.caller_name || "☎"))}</div>
    <div class="body"><div class="title">${esc(callerLabel(c))}${c.urgent ? `<span class="pill urgent">Urgent</span>` : ""}${c.status === "live" ? `<span class="pill ok">On the line</span>` : ""}${c.handled ? `<span class="pill">Done</span>` : ""}</div>
      <div class="sub">${esc(c.summary || (c.status === "live" ? "Call in progress…" : "No summary"))}</div></div>
    <div class="meta">${esc(ago(c.started))}<br>${c.seconds ? esc(dur(c.seconds)) : ""}</div></a>`).join("")}</div>`;
}

// ── Calls ───────────────────────────────────────────────────────────────────────────────────────────────────
async function calls() {
  const params = new URLSearchParams(location.hash.split("?")[1] || ""), urgent = params.get("urgent") === "1", q = params.get("q") || "";
  const { calls: list } = await api(C(`/calls?urgent=${urgent ? 1 : 0}&q=${encodeURIComponent(q)}`));
  view.innerHTML = `${head("Calls")}${banners()}
    <div class="row between" style="margin-bottom:12px"><div class="segs" role="tablist"><button data-f="0" class="${urgent ? "" : "on"}">All</button><button data-f="1" class="${urgent ? "on" : ""}">Urgent</button></div>
    <form id="cs" style="flex:1;min-width:180px;max-width:320px"><input type="search" name="q" placeholder="Search name, number or summary" value="${esc(q)}" aria-label="Search calls"></form></div>
    <div id="cl">${callList(list)}</div>${list.length === 50 ? `<p style="text-align:center;margin-top:14px"><button class="btn ghost small" id="more">Show older calls</button></p>` : ""}`;
  $$(".segs button").forEach((b) => b.addEventListener("click", () => (location.hash = `#/calls${b.dataset.f === "1" ? "?urgent=1" : ""}`)));
  $("#cs").addEventListener("submit", (e) => { e.preventDefault(); const v = new FormData(e.target).get("q"); location.hash = `#/calls?${urgent ? "urgent=1&" : ""}q=${encodeURIComponent(v)}`; });
  let oldest = list[list.length - 1]?.started;
  $("#more")?.addEventListener("click", async (e) => {
    const r = await api(C(`/calls?urgent=${urgent ? 1 : 0}&q=${encodeURIComponent(q)}&before=${encodeURIComponent(oldest)}`));
    if (!r.calls.length) return e.target.remove();
    oldest = r.calls[r.calls.length - 1].started;
    $("#cl .list").insertAdjacentHTML("beforeend", callList(r.calls).replace(/^<div class="list">|<\/div>$/g, ""));
    if (r.calls.length < 50) e.target.remove();
  });
}

async function callDetail(id) {
  const { call: c } = await api(C(`/calls/${id}`));
  const notify = c.notify ? [...c.notify.sms.map((s) => `${s.ok ? "✓" : "✗"} Text to ${s.to}${s.ok ? "" : ` (${s.error})`}`), c.notify.email ? `${c.notify.email.ok ? "✓" : "✗"} Email${c.notify.email.ok ? ` to ${c.notify.email.to.join(", ")}` : ` (${c.notify.email.error})`}` : ""].filter(Boolean) : [];
  view.innerHTML = `<p style="margin:0 0 8px"><a href="#/calls" class="small">← All calls</a></p>
    ${head(callerLabel(c), `<span class="small muted">${esc(when(c.started))}${c.seconds ? ` · ${esc(dur(c.seconds))}` : ""}</span>`)}
    ${c.urgent ? `<div class="error"><b>Urgent:</b> ${esc(c.urgent_reason || "Urgent call")}</div>` : ""}
    <div class="card"><h3>Summary</h3><p style="margin:0">${esc(c.summary || (c.status === "live" ? "The call is still in progress." : "No summary."))}</p>
      <div class="row small muted" style="margin-top:12px">${c.fromPretty ? `<a class="btn small" href="tel:${esc(c.from_number)}">Call back ${esc(c.fromPretty)}</a>` : ""}
      <label class="check" style="margin-left:auto"><input type="checkbox" id="handled" ${c.handled ? "checked" : ""}><span>Followed up</span></label></div></div>
    ${c.items.map((i) => `<div class="card"><div class="row between"><h3 style="margin:0">${i.kind === "prayer" ? "🙏 Prayer request" : "✉️ Message"}${i.for_whom ? ` <span class="small muted">for ${esc(i.for_whom)}</span>` : ""}</h3>${i.urgent ? `<span class="pill urgent">Urgent</span>` : ""}</div>
      <p style="margin:10px 0 6px;white-space:pre-wrap">${esc(i.text)}</p><div class="small muted">${esc([i.name, i.phonePretty || i.phone].filter(Boolean).join(" · "))}${i.kind === "prayer" ? ` · ${i.share ? "May be shared with the prayer team" : "For the pastor only"}` : ""}</div></div>`).join("")}
    ${c.bookings.map((b) => `<div class="card"><h3 style="margin:0 0 6px">📅 Meeting booked</h3><p style="margin:0">${esc(new Date(b.start_ms).toLocaleString(undefined, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }))}</p><div class="small muted">${esc([b.name, b.reason].filter(Boolean).join(" · "))}</div></div>`).join("")}
    ${c.recording ? `<div class="card"><h3>Recording</h3><audio controls preload="none" src="${C(`/calls/${id}/recording`)}"></audio></div>` : ""}
    <div class="card"><h3>Transcript</h3>${c.transcript.length ? `<div class="transcript">${c.transcript.map((t) => `<div class="who${t.who === "caller" ? " r" : ""}">${t.who === "caller" ? "Caller" : "Greetwell Desk"}</div><div class="bubble ${t.who === "caller" ? "caller" : "ai"}">${esc(t.text)}</div>`).join("")}</div>`
      : `<p class="muted" style="margin:0">No transcript${c.ended ? " (it may have been removed under your retention setting)" : ""}.</p>`}</div>
    ${notify.length ? `<div class="card"><h3>Sent to the church</h3><div class="small">${notify.map(esc).join("<br>")}</div></div>` : ""}
    ${admin() ? `<p style="margin-top:18px"><button class="btn danger small" id="del">Delete this call</button></p>` : ""}`;
  $("#handled").addEventListener("change", async (e) => { await api(C(`/calls/${id}/handled`), { method: "POST", body: { handled: e.target.checked } }); toast(e.target.checked ? "Marked as followed up" : "Marked as not done"); });
  $("#del")?.addEventListener("click", async () => {
    if (!confirm("Delete this call, its recording and transcript? This can't be undone.")) return;
    await api(C(`/calls/${id}`), { method: "DELETE" }); toast("Call deleted"); location.hash = "#/calls";
  });
  if (c.status === "live") setTimeout(() => { if (location.hash === `#/calls/${id}`) route(); }, 5000);
}

// ── Messages and prayer requests ────────────────────────────────────────────────────────────────────────────
async function inbox() {
  const kind = new URLSearchParams(location.hash.split("?")[1] || "").get("kind") === "prayer" ? "prayer" : "message";
  const { items } = await api(C(`/items?kind=${kind}`));
  view.innerHTML = `${head("Messages")}${banners()}
    <div class="segs" style="margin-bottom:12px"><button data-k="message" class="${kind === "message" ? "on" : ""}">Messages (${S.church.counts.messages})</button><button data-k="prayer" class="${kind === "prayer" ? "on" : ""}">Prayer requests (${S.church.counts.prayers})</button></div>
    ${items.length ? `<div class="list">${items.map((i) => `<div class="item${i.urgent ? " urgent" : ""}${i.status === "done" ? " done" : ""}">
      <div class="avatar${i.urgent ? " urgent" : ""}">${esc(initials(i.name || "?"))}</div>
      <div class="body"><div class="title">${esc(i.name || i.phonePretty || "Unknown caller")}${i.urgent ? `<span class="pill urgent">${esc(i.urgent_reason || "Urgent")}</span>` : ""}${kind === "prayer" ? `<span class="pill">${i.share ? "Prayer team OK" : "Pastor only"}</span>` : i.for_whom ? `<span class="pill">For ${esc(i.for_whom)}</span>` : ""}</div>
        <div class="sub" style="white-space:pre-wrap">${esc(i.text)}</div>
        <div class="row small" style="margin-top:8px">${i.phone ? `<a href="tel:${esc(i.phone)}">Call ${esc(i.phonePretty || i.phone)}</a>` : ""}${i.call ? `<a href="#/calls/${i.call}">Open call</a>` : ""}
          <button class="link" data-done="${i.id}" data-s="${i.status === "done" ? "new" : "done"}">${i.status === "done" ? "Mark as new" : kind === "prayer" ? "Mark as prayed for" : "Mark as done"}</button></div></div>
      <div class="meta">${esc(ago(i.created))}</div></div>`).join("")}</div>`
      : `<div class="list"><div class="empty"><div class="big">${kind === "prayer" ? "🙏" : "✉️"}</div><p>No ${kind === "prayer" ? "prayer requests" : "messages"} yet.</p></div></div>`}`;
  $$(".segs button").forEach((b) => b.addEventListener("click", () => (location.hash = `#/inbox${b.dataset.k === "prayer" ? "?kind=prayer" : ""}`)));
  $$("[data-done]").forEach((b) => b.addEventListener("click", async () => { await api(C(`/items/${b.dataset.done}`), { method: "POST", body: { status: b.dataset.s } }); await loadChurch(); route(); }));
}

// ── Meetings ────────────────────────────────────────────────────────────────────────────────────────────────
async function meetings() {
  const { bookings, open } = await api(C("/bookings"));
  const up = bookings.filter((b) => b.upcoming && b.status === "booked").reverse(), past = bookings.filter((b) => !(b.upcoming && b.status === "booked"));
  const row = (b) => `<div class="item${b.status !== "booked" ? " done" : ""}"><div class="avatar">${esc(initials(b.name))}</div><div class="body"><div class="title">${esc(b.when)}${b.status === "cancelled" ? `<span class="pill">Cancelled</span>` : ""}</div>
    <div class="sub">${esc([b.name, b.phonePretty, b.reason].filter(Boolean).join(" · "))}</div>
    ${b.upcoming && b.status === "booked" ? `<div class="row small" style="margin-top:6px">${b.phone ? `<a href="tel:${esc(b.phone)}">Call</a>` : ""}<button class="link" data-cancel="${b.id}">Cancel meeting</button></div>` : ""}</div></div>`;
  const s = S.church.settings.booking;
  view.innerHTML = `${head("Meetings with the pastor")}${banners()}
    ${!s.enabled ? `<div class="notice">Booking on calls is off. Turn it on in <a href="#/details">Church details → Meetings</a>.</div>` : ""}
    <h3>Upcoming</h3>${up.length ? `<div class="list">${up.map(row).join("")}</div>` : `<div class="list"><div class="empty"><div class="big">📅</div><p>No upcoming meetings.</p></div></div>`}
    ${s.enabled ? `<p class="small muted" style="margin-top:12px">Next open times callers can book: ${open.length ? open.slice(0, 3).map((o) => esc(o.when)).join("; ") : "none in the next " + s.daysAhead + " days. Check your meeting hours."}</p>` : ""}
    ${past.length ? `<h3 style="margin-top:22px">Past and cancelled</h3><div class="list">${past.map(row).join("")}</div>` : ""}`;
  $$("[data-cancel]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Cancel this meeting? Please let the caller know.")) return;
    await api(C(`/bookings/${b.dataset.cancel}`), { method: "POST", body: { status: "cancelled" } }); toast("Meeting cancelled"); await loadChurch(); route();
  }));
}

// ── Church details (what the receptionist knows) ────────────────────────────────────────────────────────────
const input = (name, label, value, { type = "text", hint = "", ph = "", max = 300 } = {}) =>
  `<div class="field"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="${type}" value="${esc(value)}" placeholder="${esc(ph)}" maxlength="${max}">${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;
const area = (name, label, value, { hint = "", ph = "", max = 1500 } = {}) =>
  `<div class="field"><label for="f-${name}">${label}</label><textarea id="f-${name}" name="${name}" placeholder="${esc(ph)}" maxlength="${max}">${esc(value)}</textarea>${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;
const select = (name, label, value, opts) => `<div class="field"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value) ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>`;
const REPEAT = {
  service: { empty: { day: "", time: "", label: "" }, html: (x) => `<div class="two">${input("day", "Day", x.day, { ph: "Sunday", max: 30 })}${input("time", "Time", x.time, { ph: "10:30 AM", max: 30 })}</div>${input("label", "What it is (optional)", x.label, { ph: "Worship service", max: 80 })}` },
  event: { empty: { title: "", when: "", details: "" }, html: (x) => `${input("title", "Event", x.title, { ph: "Christmas Eve candlelight service", max: 120 })}${input("when", "When", x.when, { ph: "December 24 at 6 PM", max: 120 })}${area("details", "Details (optional)", x.details, { max: 600 })}` },
  faq: { empty: { q: "", a: "" }, html: (x) => `${input("q", "Question", x.q, { ph: "Do you have a youth group?", max: 300 })}${area("a", "Answer", x.a, { max: 1500 })}` },
  hours: { empty: { day: 2, start: "10:00", end: "15:00" }, html: (x) => `<div class="two">${select("day", "Day", x.day, DAYS.map((d, i) => [i, d]))}<div class="two">${input("start", "From", x.start, { type: "time" })}${input("end", "To", x.end, { type: "time" })}</div></div>` },
};
const repeatBlock = (kind, list, addLabel) => `<div data-repeat="${kind}">${list.map((x) => `<div class="repeat">${REPEAT[kind].html(x)}<button type="button" class="link x small" data-rm>Remove</button></div>`).join("")}</div>
  <button type="button" class="btn ghost small" data-add="${kind}">+ ${addLabel}</button>`;

async function details() {
  const s = S.church.settings, b = s.booking, ro = !admin();
  view.innerHTML = `${head("Church details")}${banners()}
    <p class="muted">Greetwell Desk answers callers using only what's here. If something isn't covered, it takes a message. Keep it current: changes apply to the next call.</p>
    ${ro ? `<div class="notice">Only admins can change these details.</div>` : ""}
    <form id="df" novalidate><fieldset ${ro ? "disabled" : ""} style="border:0;padding:0;margin:0;min-width:0">
    <div class="card"><h3>Your church</h3>
      ${input("name", "Church name", s.name, { max: 120 })}
      <div class="two">${input("pastorTitle", "Pastor's title", s.pastorTitle, { ph: "Pastor, Father, Reverend…", max: 40 })}${input("pastorName", "Pastor's name", s.pastorName, { ph: "James Carter", max: 80 })}</div>
      ${input("denomination", "Denomination (optional)", s.denomination, { max: 80 })}
      ${input("address", "Address", s.address, { ph: "123 Main Street, Springfield, IL 62701" })}
      ${area("parking", "Parking and directions", s.parking, { ph: "Free parking behind the building. Enter through the glass doors.", max: 500 })}
      <div class="two">${input("officePhone", "Church office phone", s.officePhone, { type: "tel", max: 40 })}${input("email", "Church email", s.email, { type: "email", max: 200 })}</div>
      ${input("website", "Website", s.website, { type: "url", max: 200 })}
      ${select("timezone", "Time zone", s.timezone, ZONES)}</div>
    <div class="card"><h3>Service times</h3>${repeatBlock("service", s.serviceTimes, "Add a service")}</div>
    <div class="card"><h3>Upcoming events</h3>${repeatBlock("event", s.events, "Add an event")}</div>
    <div class="card"><h3>Visiting</h3>
      ${area("firstVisit", "What to expect on a first visit", s.firstVisit, { ph: "Services last about an hour. Dress is casual. Greeters will help you find a seat." })}
      ${area("kids", "Children and youth", s.kids, { max: 1000 })}${area("accessibility", "Accessibility", s.accessibility, { max: 600 })}${area("giving", "Giving", s.giving, { max: 600, hint: "Greetwell Desk never takes card details on a call." })}</div>
    <div class="card"><h3>Frequently asked questions</h3>${repeatBlock("faq", s.faqs, "Add a question")}${area("extraInfo", "Anything else callers often ask about", s.extraInfo, { max: 3000 })}</div>
    <div class="card"><h3>Greeting and voice</h3>
      ${input("greeting", "Greeting", s.greeting, { ph: `Thank you for calling ${s.name || "our church"}. This is the church's virtual assistant.`, max: 400, hint: "Greetwell Desk always adds: “This call is recorded and transcribed so we can help you.”" })}
      ${select("voice", "Voice", s.voice, VOICES)}</div>
    <div class="card"><h3>Meetings with the pastor</h3>
      <label class="check" style="margin-bottom:14px"><input type="checkbox" name="bookingEnabled" ${b.enabled ? "checked" : ""}><span>Let callers book a meeting on the call</span></label>
      <div class="two">${select("lengthMin", "Meeting length", b.lengthMin, [15, 20, 30, 45, 60].map((m) => [m, `${m} minutes`]))}${select("leadHours", "Earliest booking", b.leadHours, [[0, "Any time"], [2, "2 hours ahead"], [24, "1 day ahead"], [48, "2 days ahead"], [72, "3 days ahead"]])}</div>
      <div class="two">${select("daysAhead", "Book up to", b.daysAhead, [[7, "1 week ahead"], [14, "2 weeks ahead"], [30, "1 month ahead"], [60, "2 months ahead"]])}${input("location", "Where meetings happen", b.location, { ph: "Pastor's office", max: 200 })}</div>
      <label>Hours the pastor is available</label>${repeatBlock("hours", b.hours, "Add hours")}</div>
    <div class="card"><h3>Where call summaries go</h3>
      ${area("emails", "Email summaries to", s.notify.emails.join("\n"), { hint: "One email address per line.", max: 2000 })}
      ${area("sms", "Text summaries to", s.notify.sms.join("\n"), { hint: "US mobile numbers, one per line.", max: 400 })}
      ${area("urgentSms", "Text urgent calls first to", s.notify.urgentSms.join("\n"), { hint: "The pastor's mobile. Urgent calls (a death, a hospital stay, a crisis) are texted here first.", max: 400 })}</div>
    <div class="card"><h3>Recordings and your number</h3>
      ${select("retentionDays", "Keep recordings and transcripts for", s.retentionDays, [[30, "30 days"], [90, "90 days"], [180, "6 months"], [365, "1 year"], [730, "2 years"]])}
      ${input("areaCode", "Preferred area code for your Greetwell Desk number", s.areaCode, { ph: "217", max: 3, hint: S.church.phone ? `Your number is ${S.church.phonePretty}.` : "We'll try this area code first." })}</div>
    </fieldset>
    ${ro ? "" : `<div class="savebar"><div class="error" hidden></div><button class="btn block" type="submit">Save church details</button></div>`}</form>`;
  if (!ro) form($("#df"), async (_, el) => {
    const v = (n) => el.elements[n]?.value ?? "";
    const rep = (kind) => $$(`[data-repeat="${kind}"] .repeat`, el).map((r) => Object.fromEntries($$("input,select,textarea", r).map((i) => [i.name, i.value])));
    const lines = (n) => v(n).split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
    const body = { name: v("name"), pastorTitle: v("pastorTitle"), pastorName: v("pastorName"), denomination: v("denomination"), address: v("address"), parking: v("parking"),
      officePhone: v("officePhone"), email: v("email"), website: v("website"), timezone: v("timezone"), serviceTimes: rep("service"), events: rep("event"), firstVisit: v("firstVisit"),
      kids: v("kids"), accessibility: v("accessibility"), giving: v("giving"), faqs: rep("faq"), extraInfo: v("extraInfo"), greeting: v("greeting"), voice: v("voice"),
      booking: { enabled: el.elements.bookingEnabled.checked, lengthMin: Number(v("lengthMin")), leadHours: Number(v("leadHours")), daysAhead: Number(v("daysAhead")), location: v("location"),
        hours: rep("hours").map((h) => ({ ...h, day: Number(h.day) })) },
      notify: { emails: lines("emails"), sms: lines("sms"), urgentSms: lines("urgentSms") }, retentionDays: Number(v("retentionDays")), areaCode: v("areaCode") };
    const bad = [...body.notify.sms, ...body.notify.urgentSms].filter((p) => p.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "").length !== 10);
    if (bad.length) throw new Error(`This doesn't look like a US phone number: ${bad[0]}`);
    const r = await api(C("/settings"), { method: "PUT", body });
    S.church = r.church; chrome(); toast("Saved. Greetwell Desk will use this on the next call."); details();
  });
}
function repeatClicks(e) {
  const add = e.target.closest("[data-add]"), rm = e.target.closest("[data-rm]");
  if (add) { const kind = add.dataset.add, box = $(`[data-repeat="${kind}"]`); box.insertAdjacentHTML("beforeend", `<div class="repeat">${REPEAT[kind].html(REPEAT[kind].empty)}<button type="button" class="link x small" data-rm>Remove</button></div>`); $("input,select", box.lastElementChild)?.focus(); }
  if (rm) rm.closest(".repeat").remove();
}

// ── Try it (typed conversation with the same receptionist; nothing is saved) ────────────────────────────────
const chatLog = [];
async function tryIt() {
  view.innerHTML = `${head("Try the receptionist")}
    <p class="muted">Type as if you were a caller. Greetwell Desk answers from your church details, exactly as on the phone. Nothing is saved and no one is notified.</p>
    <div class="card chat"><div class="log" id="log" aria-live="polite"></div>
      <form id="cf"><input name="t" type="text" placeholder="e.g. What time is your Sunday service?" autocomplete="off" maxlength="500" aria-label="Your message"><button class="btn" type="submit">Send</button></form>
      <div class="error" hidden style="margin:10px 0 0"></div></div>
    <p class="tiny" style="margin-top:8px">Up to 60 test messages a day. <button class="link" id="reset">Start over</button></p>`;
  const draw = () => { $("#log").innerHTML = (`<div class="bubble ai">${esc(S.church.settings.greeting || `Thank you for calling ${S.church.settings.name}. This is the church's virtual assistant.`)} This call is recorded and transcribed so we can help you. How can I help you today?</div>`)
    + chatLog.map((m) => `<div class="bubble ${m.role === "user" ? "caller" : "ai"}">${esc(m.text)}</div>${m.actions?.length ? `<div class="row" style="margin:2px 0 8px">${m.actions.map((a) => `<span class="pill ${a.name === "flag_urgent" || a.input?.urgent ? "urgent" : "brand"}">${esc(actionLabel(a))}</span>`).join("")}</div>` : ""}`).join("");
    $("#log").lastElementChild?.scrollIntoView({ block: "nearest" }); };
  draw();
  $("#reset").addEventListener("click", () => { chatLog.length = 0; draw(); });
  $("#cf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const t = e.target.elements.t.value.trim(), err = $(".chat .error"), btn = $("#cf button");
    if (!t) return;
    err.hidden = true; e.target.elements.t.value = ""; chatLog.push({ role: "user", text: t }); draw();
    $("#log").insertAdjacentHTML("beforeend", `<div class="bubble ai" id="typing">…</div>`); btn.disabled = true;
    try { const r = await api(C("/chat"), { method: "POST", body: { messages: chatLog.map(({ role, text }) => ({ role, text })) } }); chatLog.push({ role: "assistant", text: r.reply || "(ends the call)", actions: r.actions }); }
    catch (x) { chatLog.pop(); err.textContent = x.message; err.hidden = false; e.target.elements.t.value = t; }
    finally { btn.disabled = false; draw(); }
  });
}
const actionLabel = (a) => ({ take_message: "Would save a message", prayer_request: "Would save a prayer request", book_meeting: "Would book a meeting", flag_urgent: `Would flag urgent: ${a.input?.reason || ""}`, end_call: "Would end the call" })[a.name] || a.name;

// ── Team ────────────────────────────────────────────────────────────────────────────────────────────────────
async function team() {
  const t = await api(C("/team"));
  view.innerHTML = `${head("Team")}
    <p class="muted">Everyone here can see calls, messages and prayer requests. Admins can also change church details, billing and the team.</p>
    <div class="list">${t.members.map((m) => `<div class="item"><div class="avatar">${esc(initials(m.name))}</div><div class="body"><div class="title">${esc(m.name)}<span class="pill">${m.role === "owner" ? "Owner" : m.role === "admin" ? "Admin" : "Staff"}</span></div><div class="sub">${esc(m.email)}</div></div>
      ${admin() && m.role !== "owner" && m.id !== S.me.account.id ? `<button class="btn danger small" data-rm="${m.id}">Remove</button>` : ""}</div>`).join("")}
      ${t.invites.map((i) => `<div class="item done"><div class="avatar">✉</div><div class="body"><div class="title">${esc(i.email)}<span class="pill">Invited</span></div><div class="sub">Invitation open until ${esc(new Date(i.expires).toLocaleDateString())}</div></div></div>`).join("")}</div>
    ${admin() ? `<form id="inv" class="card" style="margin-top:16px" novalidate><h3>Invite someone</h3><div class="error" hidden></div>
      <div class="two">${input("email", "Email", "", { type: "email", max: 200 })}${select("role", "Role", "staff", [["staff", "Staff (calls and messages)"], ["admin", "Admin (everything)"]])}</div>
      <button class="btn" type="submit">Send invitation</button><div id="invLink" class="small" style="margin-top:12px"></div></form>` : ""}`;
  $$("[data-rm]").forEach((b) => b.addEventListener("click", async () => { if (!confirm("Remove this person from your church on Greetwell Desk?")) return; await api(C(`/team/${b.dataset.rm}`), { method: "DELETE" }); toast("Removed"); team(); }));
  if ($("#inv")) form($("#inv"), async (d) => {
    const r = await api(C("/team/invite"), { method: "POST", body: { email: d.email, role: d.role } });
    await team();
    $("#invLink").innerHTML = `<div class="okbox" style="margin:0">${r.emailed ? "Invitation emailed. " : "Email isn't connected yet, so send them this link yourself. "}The link works for 7 days:<br><input type="text" readonly value="${esc(r.link)}" style="margin-top:8px" aria-label="Invitation link"><button type="button" class="btn small" id="copy" style="margin-top:8px">Copy link</button></div>`;
    $("#copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText(r.link); toast("Link copied"); } catch { $("#invLink input").select(); } });
  });
}

// ── Billing and the church's number ─────────────────────────────────────────────────────────────────────────
async function billing() {
  if (!S.plans) S.plans = await api("/api/plans");
  if (/started=1/.test(location.hash)) {
    try { const r = await api(C("/billing/refresh"), { method: "POST" }); S.church = r.church; } catch {}
    for (let i = 0; i < 5 && !["trialing", "active"].includes(S.church.status); i++) { await new Promise((r) => setTimeout(r, 1500)); await loadChurch(); }
    history.replaceState(null, "", "/app#/billing"); chrome();
  }
  const c = S.church, subscribed = c.billing && ["trialing", "active", "past_due"].includes(c.status), price = money(c.extraCallCents);
  let wanted = null; try { wanted = sessionStorage.getItem("greetwell.plan"); } catch {}
  if (!S.plans.plans.some((p) => p.id === wanted)) wanted = "church";
  const [label, tone] = STATUS[c.status] || [c.status, "warn"];
  const until = (iso) => new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
  const planCard = (p) => {
    const mine = subscribed && c.plan === p.id;
    return `<div class="card plan${mine || (!subscribed && wanted === p.id) ? " featured" : ""}"><h3>${esc(p.name)}</h3><div class="price">${money(p.priceCents)}<span> / month</span></div>
      <ul><li><b>Up to ${p.calls.toLocaleString()} calls a month</b></li><li>Extra calls ${price} each</li><li>Every feature included</li></ul>
      ${!admin() ? "" : mine ? `<span class="pill ok">Your plan</span>` : `<button class="btn block${!subscribed && wanted === p.id ? "" : " ghost"}" data-plan="${p.id}">${subscribed ? `Switch to ${esc(p.name)}` : c.trialUsed ? "Subscribe with PayPal" : "Start free trial with PayPal"}</button>`}</div>`;
  };
  view.innerHTML = `${head("Billing", `<span class="pill ${tone}">${esc(label)}</span>`)}${banners()}
    ${c.billingError ? `<div class="error">${esc(c.billingError)}</div>` : ""}
    ${subscribed ? `<div class="card"><div class="tiny">Your plan</div><div class="stat" style="font-size:1.5rem">${esc(c.planName)} · ${money(c.planPriceCents)} a month</div>
      <div class="small muted">Up to ${c.planCalls.toLocaleString()} calls a month · extra calls ${price} each${c.status === "trialing" && c.trialEnd ? ` · Free trial until ${esc(until(c.trialEnd))}` : ""}${c.paidThrough && c.status !== "trialing" ? ` · Next PayPal payment ${esc(until(c.paidThrough))}` : ""}</div></div>`
      : ""}
    <div class="grid stats" style="margin-top:14px">${usageCard(c)}</div>
    ${c.lastMonth ? `<div class="card" id="last-month" style="margin-top:14px"><h3>${esc(monthName(c.lastMonth.month))}</h3><p class="small" style="margin:0">${c.lastMonth.calls} of ${c.lastMonth.limit} calls${c.lastMonth.extraCharged ? ` · ${c.lastMonth.extraCharged} extra call${c.lastMonth.extraCharged === 1 ? "" : "s"} × ${price} = <b>${money(c.lastMonth.extraCents)}</b> · ${esc(EXTRA_BILL[c.lastMonth.billing?.status] || "Billing through PayPal")}` : " · no extra calls"}</p></div>` : ""}
    <h3 style="margin-top:22px">${subscribed ? "Change plan" : "Choose a plan"}</h3>
    ${!subscribed ? `<p class="muted">${c.trialUsed ? "Subscribe with PayPal (your free trial has already been used)." : `Both plans start with a ${S.plans.trialDays}-day free trial. You subscribe with PayPal; nothing is charged until the trial ends, and you can cancel any time.`}</p>` : `<p class="muted small">Switching plans takes you to PayPal to approve the new price.</p>`}
    <div class="plans plans-2">${S.plans.plans.map(planCard).join("")}</div>
    ${admin() ? "" : `<p class="notice" style="margin-top:12px">Ask your church's admin to change the plan.</p>`}
    <div class="card" style="margin-top:14px"><h3>Your Greetwell Desk number</h3>
      ${c.phone ? `<div class="stat" style="font-size:1.5rem">${esc(c.phonePretty)}</div><p class="small muted" style="margin:6px 0 0">To have Greetwell Desk answer when nobody picks up, turn on <b>conditional call forwarding</b> (“forward when busy or unanswered”) on your church phone line and point it to this number. Your phone company can do this for you; your church's number stays the same.</p>`
        : c.numberStatus === "failed" ? `<div class="error">We couldn't get your number yet: ${esc(c.numberError || "")}</div>${admin() ? `<button class="btn small" id="retry">Try again</button>` : ""}`
        : c.numberStatus === "ordering" ? `<p class="muted" style="margin:0">Getting your number…</p>` : `<p class="muted" style="margin:0">Your number arrives as soon as your free trial starts.</p>`}</div>
    ${subscribed && admin() ? `<p style="margin-top:18px"><button class="btn danger small" id="cancel-plan">Cancel plan</button></p>` : ""}
    <p class="tiny" style="margin-top:14px">Payments are handled by PayPal. Greetwell Desk never sees your card or bank details. Update your payment method in your PayPal account.</p>`;
  $$("[data-plan]").forEach((b) => b.addEventListener("click", async () => {
    const before = b.textContent; b.disabled = true; b.textContent = "Opening PayPal…";
    try { const r = await api(C("/billing/checkout"), { method: "POST", body: { plan: b.dataset.plan } }); location.href = r.url; }
    catch (e) { toast(e.message); b.disabled = false; b.textContent = before; }
  }));
  $("#cancel-plan")?.addEventListener("click", async (e) => {
    if (!confirm(`Cancel your ${c.planName} plan? ${c.status === "trialing" ? "You won't be charged, and calls stop being answered now." : "Calls are answered until the end of the month you've paid for. Any extra calls this month are still billed."}`)) return;
    e.target.disabled = true;
    try { const r = await api(C("/billing/cancel"), { method: "POST" }); S.church = r.church; chrome(); toast("Your plan is cancelled"); billing(); } catch (x) { toast(x.message); e.target.disabled = false; }
  });
  $("#retry")?.addEventListener("click", async (e) => { e.target.disabled = true; e.target.textContent = "Trying…"; try { const r = await api(C("/number/retry"), { method: "POST" }); S.church = r.church; billing(); } catch (x) { toast(x.message); e.target.disabled = false; } });
}

// ── More (phone menu) ───────────────────────────────────────────────────────────────────────────────────────
async function more() {
  view.innerHTML = `${head("More")}
    <div class="list">${[["#/details", "⛪", "Church details", "What Greetwell Desk tells callers"], ["#/try", "💬", "Try it", "Type to the receptionist"], ["#/team", "👥", "Team", "Invite staff"], ["#/billing", "💳", "Billing", "Plan, calls and your number"]]
      .map(([h, i, t, d]) => `<a class="item" href="${h}"><div class="avatar" aria-hidden="true">${i}</div><div class="body"><div class="title">${t}</div><div class="sub">${d}</div></div><div class="meta">›</div></a>`).join("")}</div>
    ${S.me.churches.length > 1 ? `<div class="card" style="margin-top:14px">${select("church", "Church", S.cid, S.me.churches.map((c) => [c.id, c.name]))}</div>` : ""}
    <div class="card" style="margin-top:14px"><div class="small muted">Signed in as ${esc(S.me.account.email)}</div><button class="btn ghost small" data-act="logout" style="margin-top:10px">Sign out</button></div>
    <p class="tiny" style="margin-top:14px"><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></p>`;
  $("#f-church")?.addEventListener("change", async (e) => { S.cid = e.target.value; try { localStorage.setItem("greetwell.church", S.cid); } catch {} await loadChurch(); location.hash = "#/"; });
}

view.addEventListener("click", repeatClicks);
document.addEventListener("click", async (e) => {
  if (e.target.closest('[data-act="logout"]')) { await api("/api/logout", { method: "POST" }).catch(() => {}); location.replace("/login"); }
});
// Keep counts fresh when the app comes back to the front (e.g. after a text arrives).
document.addEventListener("visibilitychange", async () => { if (document.visibilityState === "visible" && S.church) { try { await loadChurch(); if (!/^#\/(details|try)/.test(location.hash)) route(); } catch {} } });
boot();

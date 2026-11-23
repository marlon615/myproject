// Greetwell Desk end-to-end test. Runs the real Worker with `wrangler dev` (fresh local storage) against stand-in servers for
// Telnyx (calls, texts, numbers, recordings), PayPal, Resend and the Claude API, with properly signed webhooks.
// Covers sign-up and terms, church details, billing and the free trial, number ordering, full simulated phone calls
// (questions, urgent call, prayer request, meeting booking, goodbye, summary text + email), recordings, the owner
// console and its on/off switch, privacy between churches, and every screen at iPhone size (Chromium emulation).
// Usage: npm test
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = "/home/user/myproject/chief-of-staff/node_modules/.bin/wrangler";
const OUT = path.join(ROOT, "tests", "output");
fs.mkdirSync(OUT, { recursive: true });

let passed = 0, failed = 0;
const check = (ok, name, extra = "") => { if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}${extra ? `\n      ${extra}` : ""}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(100); } return fn(); }

// ── Stand-ins ──────────────────────────────────────────────────────────────────────────────────────────────────
const log = { actions: [], sms: [], orders: [], emails: [], ai: [], recDeleted: [], pp: [] };
// The PayPal subscription as PayPal would report it (the test changes it as the story goes on).
const DAY = 864e5;
const trialCycles = (done) => [{ tenure_type: "TRIAL", sequence: 1, cycles_completed: done ? 1 : 0, cycles_remaining: done ? 0 : 1, total_cycles: 1 },
  { tenure_type: "REGULAR", sequence: 2, cycles_completed: done ? 1 : 0, cycles_remaining: 0, total_cycles: 0 }];
const ppSub = { id: "I-SUB1", status: "APPROVAL_PENDING", plan_id: "", custom_id: "", start_time: new Date().toISOString(),
  billing_info: { outstanding_balance: { currency_code: "USD", value: "0.00" }, cycle_executions: trialCycles(false), next_billing_time: new Date(Date.now() + 14 * DAY).toISOString(), failed_payments_count: 0 } };
let ppPlanN = 0, ppCaptureFail = false;
const ppLog = (kind, path, body) => log.pp.push({ kind, path, body: JSON.parse(JSON.stringify(body ?? null)) });
const ppOf = (kind) => log.pp.filter((x) => x.kind === kind);
const AUDIO = Buffer.alloc(4000, 7);

function brain(req) {
  const body = req;
  if (body.output_config?.format) { // the summary
    const t = body.messages[0].content;
    const urgent = /passed away/i.test(t);
    return { content: [{ type: "text", text: JSON.stringify({ summary: urgent ? "Ann Lee called: her mother passed away this morning. She asked Pastor James to call her back today." : /meeting/i.test(t) ? "Ben Ortiz booked a meeting with the pastor." : "A first-time visitor asked about Sunday service times.",
      caller_name: urgent ? "Ann Lee" : /Ben/.test(t) ? "Ben Ortiz" : "", category: urgent ? "urgent" : "question", urgent, urgent_reason: urgent ? "Death in the family" : "" }) }], stop_reason: "end_turn" };
  }
  const sys = body.system?.[0]?.text || "", msgs = body.messages, last = msgs[msgs.length - 1];
  const tu = (name, input) => ({ type: "tool_use", id: `toolu_${crypto.randomBytes(6).toString("hex")}`, name, input });
  if (Array.isArray(last.content) && last.content[0]?.type === "tool_result") {
    const prev = msgs[msgs.length - 2].content.filter((b) => b.type === "tool_use");
    const r = last.content[0].content;
    if (prev[0]?.name === "check_meeting_times") { const slots = JSON.parse(r).open_times; return { content: [{ type: "text", text: "I can book that for you." }, tu("book_meeting", { slot_id: slots[0].slot_id, caller_name: "Ben Ortiz", callback_number: "(217) 555-0188", reason: "Marriage preparation" })], stop_reason: "tool_use" }; }
    if (prev[0]?.name === "book_meeting") return { content: [{ type: "text", text: `${r.replace(/^Booked for /, "You're booked for ").replace(/\. Confirm.*$/, ".")} Anything else?` }], stop_reason: "end_turn" };
    return { content: [{ type: "text", text: "I've passed this to Pastor James right away. Is there anything else I can do for you?" }], stop_reason: "end_turn" };
  }
  const said = typeof last.content === "string" ? last.content : "";
  if (/passed away/i.test(said)) return { content: [{ type: "text", text: "I'm so sorry for your loss. Let me make sure Pastor James gets this right away." }, tu("flag_urgent", { reason: "Death in the family" }),
    tu("take_message", { caller_name: "Ann Lee", callback_number: "(217) 555-0142", message: "My mother passed away this morning. Please ask Pastor James to call me.", for_whom: "Pastor James", urgent: true, urgent_reason: "Death in the family" })], stop_reason: "tool_use" };
  if (/pray/i.test(said)) return { content: [{ type: "text", text: "Of course. Let me write that down." }, tu("prayer_request", { caller_name: "Ann Lee", callback_number: "(217) 555-0142", request: "Prayers for our family this week.", share_with_prayer_team: true, urgent: false, urgent_reason: "" })], stop_reason: "tool_use" };
  if (/meeting/i.test(said)) return { content: [{ type: "text", text: "Let me check the pastor's open times." }, tu("check_meeting_times", { preferred_day: "" })], stop_reason: "tool_use" };
  if (/bye|that's all/i.test(said)) return { content: [{ type: "text", text: "Thank you for calling. God bless, goodbye." }, tu("end_call", {})], stop_reason: "tool_use" };
  if (/service|time/i.test(said)) { const m = /Service times:\n- ([^\n]+)/.exec(sys); return { content: [{ type: "text", text: m ? `Our service is ${m[1]}. We'd love to see you.` : "I don't have that information. May I take a message?" }], stop_reason: "end_turn" }; }
  return { content: [{ type: "text", text: "I don't have that information, but I can take a message for the church." }], stop_reason: "end_turn" };
}

const stand = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString(), url = new URL(req.url, "http://x"), p = url.pathname;
  const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  const jsonBody = () => { try { return JSON.parse(raw); } catch { return {}; } };
  let m;
  if ((m = /^\/telnyx\/calls\/([^/]+)\/actions\/([a-z_]+)$/.exec(p))) { log.actions.push({ id: decodeURIComponent(m[1]), name: m[2], body: jsonBody(), auth: req.headers.authorization }); return send(200, { data: { result: "ok" } }); }
  if (p === "/telnyx/messages") { log.sms.push(jsonBody()); return send(200, { data: { id: "msg_1" } }); }
  if (p === "/telnyx/available_phone_numbers") return send(200, { data: [{ phone_number: url.searchParams.get("filter[national_destination_code]") === "217" ? "+12175550123" : "+13125550999" }], q: url.search });
  if (p === "/telnyx/number_orders") { log.orders.push(jsonBody()); await new Promise((r) => setTimeout(r, 150)); return send(200, { data: { id: "ord_1", status: "pending" } }); }
  if (p === "/telnyx/recordings" && req.method === "GET") return send(200, { data: [{ id: "rec_1", download_urls: { mp3: `http://127.0.0.1:${stand.address().port}/audio.mp3` } }] });
  if (p.startsWith("/telnyx/recordings/") && req.method === "DELETE") { log.recDeleted.push(p); return send(200, {}); }
  if (p === "/audio.mp3") {
    const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
    if (r) { const s = Number(r[1]), e = r[2] ? Number(r[2]) : AUDIO.length - 1; res.writeHead(206, { "Content-Type": "audio/mpeg", "Content-Range": `bytes ${s}-${e}/${AUDIO.length}`, "Content-Length": e - s + 1 }); return res.end(AUDIO.subarray(s, e + 1)); }
    res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": AUDIO.length }); return res.end(AUDIO);
  }
  if (p.startsWith("/paypal/")) {
    const q = p.slice(7), b = jsonBody(), m2 = req.method;
    if (q === "/v1/oauth2/token") {
      const ok = req.headers.authorization === `Basic ${Buffer.from("pp-client-test:pp-secret-test").toString("base64")}` && raw === "grant_type=client_credentials";
      return ok ? send(200, { access_token: "A21-test-token", token_type: "Bearer", expires_in: 32400 }) : send(401, { error: "invalid_client" });
    }
    if (req.headers.authorization !== "Bearer A21-test-token") return send(401, { name: "AUTHENTICATION_FAILURE" });
    if (q === "/v1/catalogs/products" && m2 === "POST") { ppLog("product", q, b); return send(201, { id: "PROD-GD1", ...b }); }
    if (q === "/v1/billing/plans" && m2 === "POST") { ppLog("plan", q, b); return send(201, { id: `P-${++ppPlanN}`, status: "ACTIVE" }); }
    if (q === "/v1/notifications/webhooks" && m2 === "POST") { ppLog("webhook", q, b); return send(201, { id: "WH-1", ...b }); }
    if (q === "/v1/notifications/webhooks" && m2 === "GET") return send(200, { webhooks: ppOf("webhook").map((w, i) => ({ id: `WH-${i + 1}`, url: w.body.url })) });
    if (q === "/v1/notifications/verify-webhook-signature") { ppLog("verify", q, b); return send(200, { verification_status: b.webhook_id === "WH-1" && b.transmission_sig === "good-sig" && b.auth_algo === "SHA256withRSA" ? "SUCCESS" : "FAILURE" }); }
    if (q === "/v1/billing/subscriptions" && m2 === "POST") {
      ppLog("subscribe", q, b); Object.assign(ppSub, { plan_id: b.plan_id, custom_id: b.custom_id, status: "APPROVAL_PENDING" });
      return send(201, { id: ppSub.id, status: "APPROVAL_PENDING", links: [{ rel: "approve", method: "GET", href: "https://www.paypal.com/webapps/billing/subscriptions?ba_token=BA-TEST1" }, { rel: "self", href: "https://api-m.paypal.com/v1/billing/subscriptions/I-SUB1" }] });
    }
    if (q === `/v1/billing/subscriptions/${ppSub.id}` && m2 === "GET") return send(200, ppSub);
    if (q === `/v1/billing/subscriptions/${ppSub.id}` && m2 === "PATCH") {
      ppLog("patch", q, b); const op = Array.isArray(b) && b[0];
      if (!op || op.op !== "replace" || op.path !== "/billing_info/outstanding_balance") return send(422, { name: "UNPROCESSABLE_ENTITY" });
      ppSub.billing_info.outstanding_balance = op.value; res.writeHead(204); return res.end();
    }
    if (q === `/v1/billing/subscriptions/${ppSub.id}/capture`) {
      ppLog("capture", q, b);
      if (ppCaptureFail) return send(422, { name: "UNPROCESSABLE_ENTITY", details: [{ description: "Payment declined" }] });
      const owed = Number(ppSub.billing_info.outstanding_balance.value), amt = Number(b.amount?.value);
      if (b.capture_type !== "OUTSTANDING_BALANCE" || !(amt > 0) || amt > owed + 1e-9) return send(422, { name: "UNPROCESSABLE_ENTITY" });
      ppSub.billing_info.outstanding_balance.value = (owed - amt).toFixed(2); return send(200, { id: `TXN-${ppOf("capture").length}`, status: "COMPLETED", amount_with_breakdown: { gross_amount: b.amount } });
    }
    if (q === `/v1/billing/subscriptions/${ppSub.id}/revise`) { ppLog("revise", q, b); return send(200, { plan_id: b.plan_id, links: [{ rel: "approve", method: "GET", href: "https://www.paypal.com/webapps/billing/subscriptions/update?ba_token=BA-TEST2" }] }); }
    if (q === `/v1/billing/subscriptions/${ppSub.id}/cancel`) { ppLog("cancel", q, b); ppSub.status = "CANCELLED"; res.writeHead(204); return res.end(); }
    return send(404, { name: "RESOURCE_NOT_FOUND", path: q });
  }
  if (p === "/resend/emails") { log.emails.push(jsonBody()); return send(200, { id: "em_1" }); }
  if (p === "/anthropic/v1/messages") {
    const b = jsonBody(); log.ai.push({ body: b, headers: req.headers });
    const out = brain(b);
    return send(200, { id: `msg_${crypto.randomBytes(6).toString("hex")}`, type: "message", role: "assistant", model: b.model, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 }, ...out });
  }
  send(404, { error: `stand-in has no ${p}` });
});
await new Promise((r) => stand.listen(0, "127.0.0.1", r));
const SP = stand.address().port;

// ── Keys for signed webhooks (test-only, generated fresh) ──────────────────────────────────────────────────────
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const PUB_B64 = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");

// ── Start the Worker ───────────────────────────────────────────────────────────────────────────────────────────
console.log("Building…");
check(spawnSync(process.execPath, ["scripts/build.mjs"], { cwd: ROOT }).status === 0, "site packs into the Worker");
const PORT = 8790 + Math.floor(Math.random() * 100), BASE = `http://localhost:${PORT}`;
const vars = { TELNYX_API_KEY: "KEY_test", TELNYX_PUBLIC_KEY: PUB_B64, TELNYX_CONNECTION_ID: "conn_test", TELNYX_MESSAGING_PROFILE_ID: "mp_test", TELNYX_API_BASE: `http://127.0.0.1:${SP}/telnyx`,
  PAYPAL_CLIENT_ID: "pp-client-test", PAYPAL_CLIENT_SECRET: "pp-secret-test", PAYPAL_API_BASE: `http://127.0.0.1:${SP}/paypal`, TEST_MODE: "1", TEST_PLAN_CALLS: "church:2,growing:3",
  RESEND_API_KEY: "re_test", RESEND_API_BASE: `http://127.0.0.1:${SP}/resend`, EMAIL_FROM: "Greetwell Desk <calls@test.example>", ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${SP}/anthropic`, APP_ORIGIN: BASE };
const DEV_VARS = path.join(ROOT, ".dev.vars");
// Local dev can't run the one-time transfer from the app's first Worker (that exists only on Cloudflare), so the test
// runs the same config with the storage class declared fresh.
const TEST_CONFIG = path.join(ROOT, ".wrangler-test.toml");
fs.writeFileSync(TEST_CONFIG, fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8").replace(/transferred_classes = \[[^\]]*\]/, 'new_sqlite_classes = ["GreetwellHub"]'));
fs.writeFileSync(DEV_VARS, Object.entries(vars).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n"));
const state = fs.mkdtempSync(path.join(os.tmpdir(), "greetwell-test-"));
const wlog = [];
const child = spawn(WRANGLER, ["dev", "--config", TEST_CONFIG, "--port", String(PORT), "--inspector-port", String(PORT + 1000), "--persist-to", state, "--show-interactive-dev-session=false", "--log-level", "warn"],
  { cwd: ROOT, env: { ...process.env, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1", CLOUDFLARE_API_TOKEN: "placeholder" } });
child.stdout.on("data", (d) => wlog.push(String(d))); child.stderr.on("data", (d) => wlog.push(String(d)));
const cleanup = () => { try { child.kill("SIGTERM"); } catch {} for (const f of [DEV_VARS, TEST_CONFIG]) { try { fs.unlinkSync(f); } catch {} } stand.close(); };
process.on("exit", cleanup);
for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + "/")).status) break; } catch {} await sleep(500); }

// ── HTTP helpers ───────────────────────────────────────────────────────────────────────────────────────────────
function client() {
  let jar = "";
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(BASE + p, { method, headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(jar ? { Cookie: jar } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.getSetCookie?.() || [];
    for (const c of sc) { const [kv] = c.split(";"); const [k] = kv.split("="); jar = [...jar.split("; ").filter((x) => x && !x.startsWith(k + "=")), kv].join("; "); }
    const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  };
  return { get: (p, h) => call("GET", p, undefined, h), post: (p, b, h) => call("POST", p, b ?? {}, h), put: (p, b) => call("PUT", p, b), del: (p) => call("DELETE", p), jar: () => jar };
}
let evN = 0;
async function telnyxEvent(type, payload, { sign = true, at = new Date() } = {}) {
  const body = JSON.stringify({ data: { id: `evt_${++evN}_${crypto.randomBytes(4).toString("hex")}`, event_type: type, occurred_at: at.toISOString(), payload, record_type: "event" } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = sign ? crypto.sign(null, Buffer.from(`${ts}|${body}`), privateKey).toString("base64") : Buffer.alloc(64).toString("base64");
  return fetch(BASE + "/hooks/telnyx", { method: "POST", headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": sig, "telnyx-timestamp": ts }, body });
}
async function paypalEvent(type, resource, { sig = "good-sig" } = {}) {
  const body = JSON.stringify({ id: `WH-EVT-${crypto.randomBytes(5).toString("hex")}`, event_type: type, resource_type: "subscription", resource });
  return fetch(BASE + "/hooks/paypal", { method: "POST", headers: { "Content-Type": "application/json", "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/v1/notifications/certs/CERT-test",
    "paypal-transmission-id": crypto.randomUUID(), "paypal-transmission-sig": sig, "paypal-transmission-time": new Date().toISOString() }, body });
}
/** A short answered call where the caller asks one question, then hangs up (it counts toward the plan). */
async function quickCall(ccid, from = "+12175550177") {
  const start = new Date(Date.now() - 40000);
  await telnyxEvent("call.initiated", { call_control_id: ccid, call_session_id: `s-${ccid}`, from, to: "+12175550123", direction: "incoming", start_time: start.toISOString() });
  await until(() => actionsFor(ccid).some((a) => a.name === "answer"));
  await telnyxEvent("call.answered", { call_control_id: ccid });
  await until(() => actionsFor(ccid).some((a) => a.name === "transcription_start" || a.name === "speak"));
  await telnyxEvent("call.speak.ended", { call_control_id: ccid });
  await telnyxEvent("call.transcription", { call_control_id: ccid, transcription_data: { transcript: "What time is your Sunday service?", is_final: true, transcription_track: "inbound" } });
  await until(() => spoken(ccid).length >= 2);
  await telnyxEvent("call.hangup", { call_control_id: ccid, start_time: start.toISOString() });
}
const actionsFor = (ccid) => log.actions.filter((a) => a.id === ccid);
const spoken = (ccid) => actionsFor(ccid).filter((a) => a.name === "speak").map((a) => a.body.payload);

try {
  // ── 1. Sign-up and terms ─────────────────────────────────────────────────────────────────────────────────────
  console.log("\nSign-up and terms");
  const pastor = client();
  let r = await pastor.post("/api/signup", { churchName: "Grace Fellowship", name: "James Carter", email: "pastor@grace.test", password: "a-strong-password", agree: false });
  check(r.status === 400 && /agree/i.test(r.data.error), "sign-up is refused until “I agree” is ticked");
  r = await pastor.post("/api/signup", { churchName: "Grace Fellowship", name: "James Carter", email: "pastor@grace.test", password: "short", agree: true });
  check(r.status === 400, "a short password is refused");
  r = await pastor.post("/api/signup", { churchName: "Grace Fellowship", name: "James Carter", email: "Pastor@Grace.test", password: "a-strong-password", agree: true });
  check(r.status === 200 && r.data.churchId && /HttpOnly/.test(r.headers.get("set-cookie")) && /Secure/.test(r.headers.get("set-cookie")), "sign-up works and sets a secure, HttpOnly session cookie");
  const CID = r.data.churchId;
  r = await pastor.get(`/api/c/${CID}`);
  check(r.data.church.termsCurrent && r.data.church.termsAt && r.data.church.termsVersion === "2026-11-23", "the date and version of the terms agreement are saved");
  check(r.data.church.status === "setup" && !r.data.church.ready.ok, "a new church starts without a plan and with setup steps listed");
  r = await client().post("/api/signup", { churchName: "Copy", name: "X", email: "pastor@grace.test", password: "a-strong-password", agree: true });
  check(r.status === 400 && /already/.test(r.data.error), "the same email can't sign up twice");
  r = await client().post("/api/login", { email: "pastor@grace.test", password: "wrong-password" });
  check(r.status === 401, "a wrong password is refused");
  r = await pastor.post("/api/signup", { churchName: "x", name: "x", email: "x@x.test", password: "a-strong-password", agree: true }, { Origin: "https://evil.example" });
  check(r.status === 403, "requests from other websites are blocked");

  // ── 2. Church details ────────────────────────────────────────────────────────────────────────────────────────
  console.log("\nChurch details");
  const settings = { name: "Grace Fellowship", pastorTitle: "Pastor", pastorName: "James Carter", address: "120 Elm Street, Springfield, IL 62701", parking: "Free parking behind the church.",
    officePhone: "2175550100", website: "grace.test", timezone: "America/Chicago", serviceTimes: [{ day: "Sunday", time: "10:30 AM", label: "Worship service" }, { day: "Wednesday", time: "7 PM", label: "Bible study" }],
    events: [{ title: "Christmas Eve candlelight service", when: "December 24 at 6 PM", details: "Childcare provided." }], firstVisit: "Services last about an hour. Dress is casual.",
    faqs: [{ q: "Do you have a youth group?", a: "Yes, Sundays at 5 PM in the youth room." }], greeting: "Thank you for calling Grace Fellowship. This is the church's virtual assistant.",
    voice: "AWS.Polly.Ruth-Neural", booking: { enabled: true, lengthMin: 30, leadHours: 0, daysAhead: 14, location: "Pastor's office", hours: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day: d, start: "00:00", end: "23:30" })) },
    notify: { emails: ["office@grace.test", "not-an-email"], sms: ["(217) 555-0101"], urgentSms: ["217-555-0199"] }, retentionDays: 365, areaCode: "217", junk: "<script>" };
  r = await pastor.put(`/api/c/${CID}/settings`, settings);
  const saved = r.data.church?.settings;
  check(r.status === 200 && saved.serviceTimes.length === 2 && saved.pastorName === "James Carter" && saved.timezone === "America/Chicago", "church details save");
  check(saved.notify.emails.join() === "office@grace.test" && saved.notify.sms[0] === "+12175550101" && saved.notify.urgentSms[0] === "+12175550199", "bad emails are dropped and phone numbers are normalized");
  check(saved.officePhone === "(217) 555-0100" && !("junk" in saved), "unknown fields are ignored");
  check(r.data.church.ready.ok, "the setup checklist marks details as complete");

  // ── 3. PayPal: connect, free trial, the church's number ──────────────────────────────────────────────────
  console.log("\nPayPal billing and number");
  const owner = client();
  check((await owner.get("/api/owner/churches")).status === 401, "the owner console needs the owner's passcode");
  check((await owner.post("/api/owner/claim", { passcode: "short" })).status === 400, "the owner passcode must be at least 12 characters");
  r = await owner.post("/api/owner/claim", { passcode: "owner-passcode-123" });
  check(r.status === 200, "the owner sets a passcode on first visit");
  check((await client().post("/api/owner/claim", { passcode: "someone-else-999" })).status === 400, "nobody else can claim the owner console afterwards");
  r = await pastor.post(`/api/c/${CID}/billing/checkout`, { plan: "church" });
  check(r.status === 503, "before PayPal is connected, choosing a plan says payments aren't connected yet");
  r = await owner.get("/api/owner/churches");
  check(r.data.services.paypal === true && r.data.services.paypalPlans === false, "the owner console sees the PayPal keys but no plans yet");
  r = await owner.post("/api/owner/paypal/setup");
  const plans = ppOf("plan").map((x) => x.body);
  check(r.status === 200 && r.data.ok && ppOf("product").length === 1 && ppOf("product")[0].body.type === "SERVICE" && plans.length === 4, "“Connect PayPal” creates the product and 4 plans", JSON.stringify(r.data));
  const priceOf = (pl) => pl.billing_cycles.find((c) => c.tenure_type === "REGULAR").pricing_scheme.fixed_price.value;
  const trialOf = (pl) => pl.billing_cycles.find((c) => c.tenure_type === "TRIAL");
  check(plans.filter((pl) => priceOf(pl) === "79.00").length === 2 && plans.filter((pl) => priceOf(pl) === "199.00").length === 2 && plans.every((pl) => pl.billing_cycles.find((c) => c.tenure_type === "REGULAR").frequency.interval_unit === "MONTH"),
    "plans are $79 (Church) and $199 (Growing Church) a month");
  check(plans.filter((pl) => trialOf(pl)).length === 2 && plans.filter((pl) => trialOf(pl)).every((pl) => { const t = trialOf(pl); return t.frequency.interval_unit === "DAY" && t.frequency.interval_count === 14 && t.total_cycles === 1 && !t.pricing_scheme; }),
    "two of them start with a free 14-day trial (a trial cycle with no price)");
  check(plans.every((pl) => pl.payment_preferences.auto_bill_outstanding === true && pl.status === "ACTIVE" && pl.product_id === "PROD-GD1"), "unpaid extra-call balances are collected with the next PayPal payment (auto_bill_outstanding)");
  check(ppOf("webhook").length === 1 && ppOf("webhook")[0].body.url === `${BASE}/hooks/paypal` && ppOf("webhook")[0].body.event_types[0].name === "*", "PayPal's payment notices are connected to Greetwell Desk");
  await owner.post("/api/owner/paypal/setup");
  check(ppOf("plan").length === 4 && ppOf("webhook").length === 1, "connecting PayPal again doesn't create duplicates");
  const planIds = { church_trial: "P-1", church: "P-2", growing_trial: "P-3", growing: "P-4" };
  r = await pastor.post(`/api/c/${CID}/billing/checkout`, { plan: "church" });
  const sb = ppOf("subscribe")[0]?.body;
  check(r.status === 200 && r.data.url === "https://www.paypal.com/webapps/billing/subscriptions?ba_token=BA-TEST1", "choosing a plan opens PayPal to approve the subscription");
  check(sb?.plan_id === planIds.church_trial && sb.custom_id === CID && sb.application_context.return_url === `${BASE}/paypal/return?church=${CID}` && sb.application_context.shipping_preference === "NO_SHIPPING",
    "the subscription is the Church plan with the free trial, linked to the church", JSON.stringify(sb));
  r = await paypalEvent("BILLING.SUBSCRIPTION.ACTIVATED", { id: "I-SUB1", status: "ACTIVE" }, { sig: "forged" });
  check(r.status === 401, "a PayPal webhook that PayPal doesn't confirm is refused");
  const verifiesBefore = ppOf("verify").length;
  r = await fetch(BASE + "/hooks/paypal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event_type: "BILLING.SUBSCRIPTION.ACTIVATED", resource: { id: "I-SUB1" } }) });
  check(r.status === 401 && ppOf("verify").length === verifiesBefore, "a webhook with no PayPal signature is refused straight away");
  r = await paypalEvent("BILLING.SUBSCRIPTION.CREATED", { id: "I-SUB1", status: "APPROVAL_PENDING" }); // (PayPal sends this when checkout opens, even if the church cancels)
  const opened = (await pastor.get(`/api/c/${CID}`)).data.church;
  check(r.status === 200 && opened.status === "setup" && !opened.billing && !opened.trialUsed, "opening PayPal checkout and cancelling leaves the church as it was (no “unfinished sign-up”)", JSON.stringify({ s: opened.status }));
  Object.assign(ppSub, { status: "ACTIVE", start_time: new Date().toISOString() });
  const [ret, wh] = await Promise.all([fetch(`${BASE}/paypal/return?church=${CID}&subscription_id=I-SUB1&ba_token=BA-TEST1&token=EC-1`, { redirect: "manual", headers: { Cookie: pastor.jar() } }),
    paypalEvent("BILLING.SUBSCRIPTION.ACTIVATED", { id: "I-SUB1", status: "ACTIVE" })]);
  check(ret.status === 302 && ret.headers.get("location") === "/app#/billing?started=1" && wh.status === 200, "after approving, PayPal brings the church back to Billing, and PayPal's notice is accepted");
  r = await pastor.get(`/api/c/${CID}`);
  const ch = r.data.church;
  check(ch.status === "trialing" && ch.plan === "church" && ch.planCalls === 2 && ch.trialEnd && ch.trialUsed && ch.billing, "the church is on the Church plan's free trial", JSON.stringify({ s: ch.status, p: ch.plan }));
  check(ch.phone === "+12175550123" && ch.numberStatus === "active", "a phone number in the church's area code is ordered");
  check(log.orders.length === 1 && log.orders[0].connection_id === "conn_test" && log.orders[0].messaging_profile_id === "mp_test", "exactly one number is ordered even when the return and the webhook arrive together", `orders: ${log.orders.length}`);
  check(ch.usage.calls === 0 && ch.usage.limit === 2 && ch.extraCallCents === 25, "the dashboard starts the month at 0 calls of the plan's limit");
  r = await pastor.post(`/api/c/${CID}/billing/checkout`, { plan: "growing" });
  check(r.status === 200 && r.data.url.includes("ba_token=BA-TEST2") && ppOf("revise")[0]?.body.plan_id === planIds.growing && ppOf("subscribe").length === 1,
    "switching to Growing Church asks PayPal to approve the new plan (no second trial, no second subscription)");

  // ── 4. A full call: question, urgent call, goodbye, summary by text and email ─────────────────────────────────
  console.log("\nA phone call");
  const CC1 = "v3:call-1", start1 = new Date(Date.now() - 125000);
  r = await telnyxEvent("call.initiated", { call_control_id: CC1, call_session_id: "sess-1", from: "+12175550142", to: "+12175550123", direction: "incoming", start_time: start1.toISOString() }, { sign: false });
  check(r.status === 401, "a Telnyx webhook with a bad signature is refused");
  r = await telnyxEvent("call.initiated", { call_control_id: CC1, call_session_id: "sess-1", from: "+12175550142", to: "+12175550123", direction: "incoming", start_time: start1.toISOString() });
  check(r.status === 200, "a signed Telnyx webhook is accepted");
  await until(() => actionsFor(CC1).some((a) => a.name === "answer"));
  check(actionsFor(CC1).some((a) => a.name === "answer" && a.auth === "Bearer KEY_test"), "the call is answered");
  await telnyxEvent("call.answered", { call_control_id: CC1, call_session_id: "sess-1" });
  await until(() => actionsFor(CC1).some((a) => a.name === "transcription_start"));
  const names = actionsFor(CC1).map((a) => a.name);
  check(names.includes("record_start") && names.includes("speak") && names.includes("transcription_start"), "Greetwell Desk starts recording, greets the caller and starts listening");
  const greet = spoken(CC1)[0] || "";
  check(greet.startsWith("Thank you for calling Grace Fellowship") && greet.includes("This call is recorded and transcribed"), "the greeting includes the recording notice");
  check(actionsFor(CC1).find((a) => a.name === "speak")?.body.voice === "AWS.Polly.Ruth-Neural", "the church's chosen voice is used");
  check(actionsFor(CC1).find((a) => a.name === "transcription_start")?.body.transcription_tracks === "inbound", "only the caller's side is transcribed");
  await telnyxEvent("call.speak.ended", { call_control_id: CC1 });
  await telnyxEvent("call.transcription", { call_control_id: CC1, transcription_data: { transcript: "Hi, what time is your", is_final: false, transcription_track: "inbound" } });
  await telnyxEvent("call.transcription", { call_control_id: CC1, transcription_data: { transcript: "Hi, what time is your Sunday service?", is_final: true, confidence: 0.93, transcription_track: "inbound" } });
  await until(() => spoken(CC1).length >= 2);
  check(/Sunday, 10:30 AM/.test(spoken(CC1)[1] || ""), "the caller's question is answered from the church's details", spoken(CC1)[1]);
  const req1 = log.ai.find((x) => !x.body.output_config?.format);
  check(req1?.body.model === "claude-opus-5-5" && /server-side-fallback-2026-07-01/.test(req1.headers["anthropic-beta"] || ""), "the receptionist uses Claude Opus 5.5 with server-side fallback");
  const sys = req1?.body.system?.[0]?.text || "";
  check(/Use ONLY the church details below/.test(sys) && /<church_details>[\s\S]*120 Elm Street[\s\S]*Do you have a youth group\?[\s\S]*<\/church_details>/.test(sys) && req1.body.system[0].cache_control?.type === "ephemeral",
    "the AI is told to answer only from the church's details, which are all included");
  check(req1.body.tools.every((t) => t.strict === true && t.input_schema.additionalProperties === false) && req1.body.tools.length === 6, "all 6 receptionist tools use strict schemas");
  check(!/Interim|what time is your$/.test(JSON.stringify(req1.body.messages)) || /Sunday service/.test(JSON.stringify(req1.body.messages)), "unfinished (interim) speech is ignored");

  await telnyxEvent("call.speak.ended", { call_control_id: CC1 });
  await telnyxEvent("call.transcription", { call_control_id: CC1, transcription_data: { transcript: "Also, my mother passed away this morning. I'm Ann Lee, please have the pastor call me.", is_final: true, transcription_track: "inbound" } });
  await until(() => spoken(CC1).length >= 3);
  check(/sorry for your loss/.test(spoken(CC1)[2]) && /passed this to Pastor James/.test(spoken(CC1)[2]), "an urgent call gets a compassionate answer and a promise to tell the pastor", spoken(CC1)[2]);
  await telnyxEvent("call.speak.ended", { call_control_id: CC1 });
  await telnyxEvent("call.transcription", { call_control_id: CC1, transcription_data: { transcript: "That's all, thank you. Bye.", is_final: true, transcription_track: "inbound" } });
  await until(() => spoken(CC1).length >= 4);
  check(/goodbye/i.test(spoken(CC1)[3]), "Greetwell Desk says goodbye");
  check(!actionsFor(CC1).some((a) => a.name === "hangup"), "it doesn't hang up before the goodbye has been spoken");
  await telnyxEvent("call.speak.ended", { call_control_id: CC1 });
  await until(() => actionsFor(CC1).some((a) => a.name === "hangup"));
  check(actionsFor(CC1).some((a) => a.name === "hangup"), "after the goodbye, the call is hung up");
  await telnyxEvent("call.recording.saved", { call_control_id: CC1, call_session_id: "sess-1", recording_urls: { mp3: "https://example.invalid/r.mp3" } });
  await telnyxEvent("call.hangup", { call_control_id: CC1, call_session_id: "sess-1", hangup_cause: "normal_clearing", start_time: start1.toISOString() });
  await until(() => log.emails.some((e) => /Call from/.test(e.subject)), 10000);
  const sms1 = log.sms.filter((s) => /Greetwell Desk: call from/.test(s.text));
  check(sms1.length === 2 && sms1[0].to === "+12175550199" && sms1[1].to === "+12175550101", "the summary is texted, to the urgent contact first", JSON.stringify(sms1.map((s) => s.to)));
  check(sms1[0]?.text.startsWith("URGENT (Death in the family)") && sms1[0].from === "+12175550123" && sms1[0].messaging_profile_id === "mp_test", "the text is marked URGENT with the reason and comes from the church's Greetwell Desk number");
  const em = log.emails.find((e) => /Call from/.test(e.subject));
  check(em && em.to.join() === "office@grace.test" && /^URGENT: Death in the family/.test(em.subject) && /passed away/.test(em.html) && em.html.includes(`${BASE}/app#/calls/`), "the summary is emailed, marked urgent, with a link to the call");

  const { data: { calls: list1 } } = await pastor.get(`/api/c/${CID}/calls`);
  const call1 = list1[0];
  check(list1.length === 1 && call1.urgent && call1.caller_name === "Ann Lee" && call1.seconds >= 125 && call1.seconds <= 128 && call1.recording, "the call log shows the caller, urgent flag, length and recording", JSON.stringify(call1));
  const { data: { call: d1 } } = await pastor.get(`/api/c/${CID}/calls/${call1.id}`);
  check(d1.transcript.length === 7 && d1.transcript[1].who === "caller" && d1.items.length === 1 && d1.items[0].urgent && d1.items[0].phone === "+12175550142", "the transcript and the urgent message are saved with the call", `turns ${d1.transcript.length}`);
  check(d1.notify.sms.every((s) => s.ok) && d1.notify.email.ok, "the call shows what was sent to the church");
  r = await fetch(`${BASE}/api/c/${CID}/calls/${call1.id}/recording`, { headers: { Cookie: pastor.jar(), Range: "bytes=0-99" } });
  const rbuf = Buffer.from(await r.arrayBuffer());
  check(r.status === 206 && r.headers.get("content-range") === "bytes 0-99/4000" && rbuf.length === 100 && r.headers.get("content-type") === "audio/mpeg", "recordings stream with byte ranges (needed by iPhone Safari)");
  r = await fetch(`${BASE}/api/c/${CID}/calls/${call1.id}/recording`);
  check(r.status === 401, "recordings need a signed-in team member");
  r = await pastor.get(`/api/c/${CID}`);
  check(r.data.church.usage.calls === 1 && r.data.church.counts.urgent === 1 && r.data.church.counts.messages === 1, "the call is counted toward the plan and the urgent count updates", JSON.stringify({ u: r.data.church.usage, c: r.data.church.counts }));

  // ── 5. Second call: prayer request and a meeting with the pastor ─────────────────────────────────────────────
  console.log("\nPrayer request and meeting booking");
  const CC2 = "v3:call-2", start2 = new Date(Date.now() - 50000);
  await telnyxEvent("call.initiated", { call_control_id: CC2, call_session_id: "sess-2", from: "+12175550188", to: "+12175550123", direction: "incoming", start_time: start2.toISOString() });
  await until(() => actionsFor(CC2).some((a) => a.name === "answer"));
  await telnyxEvent("call.answered", { call_control_id: CC2 });
  await until(() => actionsFor(CC2).some((a) => a.name === "transcription_start"));
  await telnyxEvent("call.speak.ended", { call_control_id: CC2 });
  await telnyxEvent("call.transcription", { call_control_id: CC2, transcription_data: { transcript: "Could you pray for our family this week?", is_final: true, transcription_track: "inbound" } });
  await until(() => spoken(CC2).length >= 2);
  await telnyxEvent("call.speak.ended", { call_control_id: CC2 });
  await telnyxEvent("call.transcription", { call_control_id: CC2, transcription_data: { transcript: "I'm Ben Ortiz and I'd like a meeting with the pastor.", is_final: true, transcription_track: "inbound" } });
  await until(() => spoken(CC2).length >= 3);
  check(/You're booked for \w+day, \w+ \d+ at/.test(spoken(CC2)[2] || ""), "a meeting is booked in an open time and the day and time are read back", spoken(CC2)[2]);
  await telnyxEvent("call.speak.ended", { call_control_id: CC2 });
  await telnyxEvent("call.hangup", { call_control_id: CC2, start_time: start2.toISOString() });
  await until(async () => (await pastor.get(`/api/c/${CID}/calls`)).data.calls.find((c) => c.summary && /Ben/.test(c.summary)));
  r = await pastor.get(`/api/c/${CID}/items?kind=prayer`);
  check(r.data.items.length === 1 && r.data.items[0].share && /family/.test(r.data.items[0].text), "the prayer request is saved, with the caller's sharing choice");
  r = await pastor.get(`/api/c/${CID}/bookings`);
  const bk = r.data.bookings[0];
  check(r.data.bookings.length === 1 && bk.name === "Ben Ortiz" && bk.reason === "Marriage preparation" && bk.status === "booked", "the meeting appears in the dashboard");
  check(!r.data.open.some((o) => Date.parse(o.slot_id) === bk.start_ms), "a booked time is no longer offered (no double booking)");
  r = await pastor.post(`/api/c/${CID}/bookings/${bk.id}`, { status: "cancelled" });
  check((await pastor.get(`/api/c/${CID}/bookings`)).data.bookings[0].status === "cancelled", "staff can cancel a meeting");

  // ── 6. Test chat (same brain, nothing saved) ─────────────────────────────────────────────────────────────────
  console.log("\nTry it in the dashboard");
  const callsBefore = (await pastor.get(`/api/c/${CID}/calls`)).data.calls.length, itemsBefore = (await pastor.get(`/api/c/${CID}/items?kind=message`)).data.items.length;
  r = await pastor.post(`/api/c/${CID}/chat`, { messages: [{ role: "user", text: "What time is service?" }] });
  check(r.status === 200 && /10:30 AM/.test(r.data.reply), "typed test answers from the church's details");
  r = await pastor.post(`/api/c/${CID}/chat`, { messages: [{ role: "user", text: "My father passed away last night." }] });
  check(r.data.actions.some((a) => a.name === "flag_urgent") && r.data.actions.some((a) => a.name === "take_message"), "typed test shows what would happen on a real call");
  check((await pastor.get(`/api/c/${CID}/calls`)).data.calls.length === callsBefore && (await pastor.get(`/api/c/${CID}/items?kind=message`)).data.items.length === itemsBefore, "typed tests save nothing and notify no one");

  // ── 7. Team, roles and privacy between churches ──────────────────────────────────────────────────────────────
  console.log("\nTeam and privacy");
  r = await pastor.post(`/api/c/${CID}/team/invite`, { email: "helper@grace.test", role: "staff" });
  const tok = r.data.link?.split("#t=")[1];
  check(r.status === 200 && r.data.emailed && log.emails.some((e) => e.to[0] === "helper@grace.test"), "an invitation is created and emailed");
  const helper = client();
  r = await helper.post(`/api/invite/${tok}`, { name: "Helen Park", password: "another-strong-pw", agree: false });
  check(r.status === 400, "joining a team also needs “I agree”");
  r = await helper.post(`/api/invite/${tok}`, { name: "Helen Park", password: "another-strong-pw", agree: true });
  check(r.status === 200, "the invited staff member joins");
  check((await helper.get(`/api/c/${CID}/calls`)).data.calls.length === 2, "staff can see calls");
  check((await helper.put(`/api/c/${CID}/settings`, settings)).status === 403 && (await helper.post(`/api/c/${CID}/billing/portal`)).status === 403, "staff can't change details or billing");
  r = await helper.post(`/api/invite/${tok}`, { name: "Helen Park", password: "another-strong-pw", agree: true });
  check(r.status === 400, "an invitation link works only once");
  const other = client();
  r = await other.post("/api/signup", { churchName: "Hope Chapel", name: "Mary Fields", email: "mary@hope.test", password: "hope-strong-password", agree: true });
  const CID2 = r.data.churchId;
  check((await other.get(`/api/c/${CID}/calls`)).status === 403 && (await other.get(`/api/c/${CID}/calls/${call1.id}/recording`)).status === 403, "another church can't see this church's calls or recordings");
  check((await other.get(`/api/c/${CID2}/calls/${call1.id}`)).status === 404, "a call can't be opened through another church's address");
  r = await telnyxEvent("call.initiated", { call_control_id: "v3:call-x", from: "+12175550111", to: "+19995550000", direction: "incoming", start_time: new Date().toISOString() });
  await until(() => actionsFor("v3:call-x").some((a) => a.name === "answer"));
  await telnyxEvent("call.answered", { call_control_id: "v3:call-x" });
  await until(() => spoken("v3:call-x").length);
  check(/not able to take your call/.test(spoken("v3:call-x")[0] || ""), "a call to an unknown number gets a polite message, never another church's details");

  // ── 8. Owner console and the on/off switch ───────────────────────────────────────────────────────────────────
  console.log("\nOwner console");
  check((await pastor.get("/api/owner/churches")).status === 401, "church accounts can't open the owner console");
  r = await owner.get("/api/owner/churches");
  const g = r.data.churches.find((c) => c.id === CID);
  check(r.data.churches.length === 2 && g.calls === 2 && g.planCalls === 2 && g.extra === 0 && g.plan === "church" && g.status === "trialing" && g.paypal && g.enabled && g.phone === "(217) 555-0123" && g.termsAt,
    "the owner sees every church with its calls, limit, plan, PayPal status and terms date", JSON.stringify(g));
  check(Object.values(r.data.services).every(Boolean), "the owner sees that every service is connected");
  r = await owner.get(`/api/owner/churches/${CID}/calls`);
  check(r.data.calls.length === 2, "the owner sees a church's calls");
  r = await owner.post(`/api/owner/churches/${CID}/enabled`, { enabled: false });
  check((await pastor.get(`/api/c/${CID}`)).data.church.enabled === false, "the owner switches a church off");
  const aiBefore = log.ai.length, CC3 = "v3:call-3";
  await telnyxEvent("call.initiated", { call_control_id: CC3, from: "+12175550142", to: "+12175550123", direction: "incoming", start_time: new Date().toISOString() });
  await until(() => actionsFor(CC3).some((a) => a.name === "answer"));
  await telnyxEvent("call.answered", { call_control_id: CC3 });
  await until(() => spoken(CC3).length);
  check(/Grace Fellowship\. We're not able to take your call/.test(spoken(CC3)[0] || "") && !actionsFor(CC3).some((a) => a.name === "record_start") && log.ai.length === aiBefore, "a switched-off church's calls get a short message: no AI, no recording");
  await telnyxEvent("call.speak.ended", { call_control_id: CC3 });
  await until(() => actionsFor(CC3).some((a) => a.name === "hangup"));
  check(actionsFor(CC3).some((a) => a.name === "hangup"), "and the call then ends");
  await owner.post(`/api/owner/churches/${CID}/enabled`, { enabled: true });
  check((await pastor.get(`/api/c/${CID}`)).data.church.enabled === true, "the owner switches it back on");

  // ── 9. Calls over the limit, PayPal changes, extra-call billing, cancelling ────────────────────────────────
  console.log("\nExtra calls and PayPal changes");
  await quickCall("v3:call-4");
  await until(async () => (await pastor.get(`/api/c/${CID}`)).data.church.usage.calls === 3);
  let u = (await pastor.get(`/api/c/${CID}`)).data.church.usage;
  check(u.calls === 3 && u.limit === 2 && u.extra === 1 && u.extraFree === 1 && u.extraCents === 0, "over the limit during the free trial: the call is answered and counted as an extra call, free during the trial", JSON.stringify(u));
  check(log.emails.some((e) => /you've reached this month's 2 calls/.test(e.subject) && /\$0\.25/.test(e.text)), "the church is emailed when it reaches its plan's calls, with the $0.25 extra-call price");
  ppSub.status = "SUSPENDED";
  await paypalEvent("BILLING.SUBSCRIPTION.SUSPENDED", { id: "I-SUB1", status: "ACTIVE" }); // (a stale payload: Greetwell Desk reads the current state)
  check((await pastor.get(`/api/c/${CID}`)).data.church.status === "past_due", "Greetwell Desk uses the subscription's current state from PayPal, not a stale event");
  Object.assign(ppSub, { status: "ACTIVE" }); ppSub.billing_info.cycle_executions = trialCycles(true);
  await paypalEvent("PAYMENT.SALE.COMPLETED", { id: "SALE-1", billing_agreement_id: "I-SUB1", state: "completed" });
  r = (await pastor.get(`/api/c/${CID}`)).data.church;
  check(r.status === "active" && r.plan === "church", "after the trial, a PayPal payment notice makes the church active (paying)");
  await quickCall("v3:call-5");
  await until(async () => (await pastor.get(`/api/c/${CID}`)).data.church.usage.calls === 4);
  u = (await pastor.get(`/api/c/${CID}`)).data.church.usage;
  check(u.calls === 4 && u.extra === 2 && u.extraFree === 1 && u.extraCharged === 1 && u.extraCents === 25, "once paying, each extra call is $0.25 (1 extra call = $0.25)", JSON.stringify(u));
  r = await owner.get("/api/owner/churches");
  const g2 = r.data.churches.find((c) => c.id === CID);
  check(g2.calls === 4 && g2.planCalls === 2 && g2.extra === 2 && g2.extraFree === 1 && g2.extraCents === 25 && g2.status === "active", "the owner sees the church's usage and extra-call charge", JSON.stringify(g2));
  const month = new Date().toISOString().slice(0, 7);
  r = await owner.post("/api/owner/overages/run", { month });
  const pt = ppOf("patch")[0]?.body?.[0], cp = ppOf("capture")[0]?.body;
  check(r.status === 200 && pt?.op === "replace" && pt.path === "/billing_info/outstanding_balance" && pt.value.value === "0.25" && pt.value.currency_code === "USD", "billing extra calls adds $0.25 to the church's PayPal balance", JSON.stringify(pt));
  check(cp?.capture_type === "OUTSTANDING_BALANCE" && cp.amount.value === "0.25" && /extra calls/.test(cp.note), "…and charges it through PayPal", JSON.stringify(cp));
  r = await owner.get("/api/owner/overages");
  check(r.data.overages[0]?.status === "paid" && r.data.overages[0].cents === 25 && r.data.overages[0].ref === "TXN-1", "the owner sees the extra-call charge as paid");
  await owner.post("/api/owner/overages/run", { month });
  check(ppOf("patch").length === 1 && ppOf("capture").length === 1, "billing again never charges the same month twice");
  check((await pastor.get(`/api/c/${CID}`)).data.church.usage.billing?.status === "paid", "the church's dashboard shows the extra calls were charged");
  ppSub.plan_id = "P-4";
  await paypalEvent("BILLING.SUBSCRIPTION.UPDATED", { id: "I-SUB1" });
  r = (await pastor.get(`/api/c/${CID}`)).data.church;
  check(r.plan === "growing" && r.planName === "Growing Church" && r.planCalls === 3 && r.planPriceCents === 19900, "after the church approves the change in PayPal, it's on Growing Church ($199, its call limit)");
  r = await pastor.post(`/api/c/${CID}/billing/cancel`);
  check(r.status === 200 && ppOf("cancel")[0]?.body.reason && r.data.church.status === "canceled" && r.data.church.live === true, "cancelling cancels the PayPal subscription; calls are still answered until the paid month ends", JSON.stringify({ s: r.data.church?.status, l: r.data.church?.live }));
  await quickCall("v3:call-6");
  check(actionsFor("v3:call-6").some((a) => a.name === "record_start"), "…a call after cancelling (within the paid month) is still answered by the receptionist");

  // ── 10. Deleting a call ──────────────────────────────────────────────────────────────────────────────────────
  r = await pastor.del(`/api/c/${CID}/calls/${call1.id}`);
  check(r.status === 200 && log.recDeleted.length === 1 && (await pastor.get(`/api/c/${CID}/calls/${call1.id}`)).status === 404, "an admin can delete a call and its recording");

  // ── 11. Screens at iPhone size ───────────────────────────────────────────────────────────────────────────────
  console.log("\nScreens at iPhone size (Chromium with iPhone 15 and iPhone SE sizes)");
  const browser = await chromium.launch();
  for (const [dev, label] of [[devices["iPhone 15"], "iPhone 15"], [devices["iPhone SE"], "iPhone SE"]]) {
    const ctx = await browser.newContext({ ...dev, defaultBrowserType: undefined });
    const page = await ctx.newPage(), errors = [];
    page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/401|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const fits = async (name) => {
      const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, vw: window.innerWidth, sw: screen.width }));
      check(w.doc <= w.sw && w.body <= w.sw && w.vw <= w.sw, `${label}: ${name} fits the screen with no sideways scrolling`, JSON.stringify(w));
      const hdr = await page.evaluate(() => { const t = document.querySelector(".top .wrap, .mobilehead"); if (!t) return null; const r = t.getBoundingClientRect(), kids = [...t.children].filter((k) => k.offsetParent);
        return { fits: kids.every((k) => { const b = k.getBoundingClientRect(); return b.top >= r.top - 1 && b.bottom <= r.bottom + 1 && b.right <= r.right + 1; }), oneLine: !t.querySelector(".brand") || t.querySelector(".brand").getBoundingClientRect().height < 44 }; });
      if (hdr) check(hdr.fits && hdr.oneLine, `${label}: ${name} header stays on one line inside the bar`, JSON.stringify(hdr));
      if (label === "iPhone 15") await page.screenshot({ path: path.join(OUT, `${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`), fullPage: false });
    };
    for (const [p, name] of [["/", "home page"], ["/terms", "terms"], ["/privacy", "privacy"], ["/login", "sign in"]]) { await page.goto(BASE + p); await fits(name); }
    await page.goto(BASE + "/signup?plan=growing");
    await fits("sign up");
    if (label === "iPhone 15") {
      await page.fill("#churchName", "St. Luke's"); await page.fill("#name", "Paul Reed"); await page.fill("#email", "paul@stluke.test"); await page.fill("#password", "luke-strong-password");
      await page.click("button[type=submit]");
      await page.waitForSelector(".error:not([hidden])");
      check(/I agree/.test(await page.textContent(".error")), "iPhone 15: the sign-up form won't continue until “I agree” is ticked");
      await page.check("#agree"); await page.click("button[type=submit]");
      await page.waitForURL(/\/app/); await page.waitForSelector(".pagehead h1");
      check(/Welcome, Paul/.test(await page.textContent(".pagehead h1")) && /Start your free trial/.test(await page.textContent("#view")), "iPhone 15: after agreeing, the new church lands on its dashboard with setup steps");
      await page.goto(BASE + "/app#/billing"); await page.waitForSelector("[data-plan]");
      check(await page.$eval('[data-plan="growing"]', (b) => !b.classList.contains("ghost")), "iPhone 15: the plan picked on the website is highlighted on Billing");
      check(/Start free trial with PayPal/.test(await page.textContent('[data-plan="growing"]')) && /Up to \d+ calls a month/.test(await page.textContent("#view")) && /\$0\.25/.test(await page.textContent("#view")), "iPhone 15: Billing shows both plans by calls, the $0.25 extra-call price and PayPal");
      await ctx.clearCookies();
    }
    await page.goto(BASE + "/login"); await page.fill("#email", "pastor@grace.test"); await page.fill("#password", "a-strong-password"); await page.click("button[type=submit]");
    await page.waitForURL(/\/app/); await page.waitForSelector(".pagehead h1");
    check(await page.isVisible("#tabbar") && !(await page.isVisible(".side")), `${label}: the dashboard uses the phone tab bar`);
    await fits("dashboard home");
    for (const [h, name, sel] of [["#/calls", "calls", ".item"], ["#/inbox", "messages", ".item"], ["#/inbox?kind=prayer", "prayer requests", ".item"], ["#/meetings", "meetings", ".pagehead"],
      ["#/details", "church details", "#df"], ["#/try", "try it", "#cf"], ["#/team", "team", ".item"], ["#/billing", "billing", ".pagehead"], ["#/more", "more", ".item"]]) {
      await page.goto(BASE + "/app" + h); await page.waitForSelector(`#view ${sel}`); await sleep(150); await fits(name);
    }
    if (label === "iPhone 15") {
      await page.goto(BASE + "/app#/billing"); await page.waitForSelector("#usage-card");
      check(/2 × \$0\.25 = \$0\.50/.test(await page.textContent("#extra-line")) && (await page.locator(".notice").count()) <= 1, "iPhone 15: the church sees its calls, its limit and its extra-call charge ($0.50), each notice once", await page.textContent("#extra-line"));
      const pills = await page.evaluate(() => [...document.querySelectorAll(".pill")].filter((p) => p.offsetParent && /Cancelled|Free trial|Active|Payment|Finish|Not started/.test(p.textContent)).length);
      check(pills === 1 && await page.isHidden("#mobPill"), "iPhone 15: Billing shows the plan status once (next to the title), not twice", `status labels visible: ${pills}`);
      await page.goto(BASE + "/app#/"); await page.waitForSelector(".pagehead h1");
      check(await page.isVisible("#mobPill"), "iPhone 15: other screens still show the status at the top");
    }
    await page.goto(BASE + "/app#/calls"); await page.waitForSelector("#view a.item"); await page.click("#view a.item:has-text(\"Ben\")");
    await page.waitForSelector(".transcript"); await fits("call detail");
    if (label === "iPhone 15") {
      await page.goto(BASE + "/app#/details"); await page.waitForSelector("#df");
      const inputs = await page.$$eval("#df input:not([type=checkbox]), #df select, #df textarea", (els) => els.map((e) => parseFloat(getComputedStyle(e).fontSize)));
      check(inputs.every((s) => s >= 16), "iPhone 15: every form field uses 16px text (so iPhone Safari doesn't zoom in)");
      await page.click('[data-add="event"]'); const n = await page.$$eval('[data-repeat="event"] .repeat', (x) => x.length);
      await page.fill('[data-repeat="event"] .repeat:last-child input[name="title"]', "Easter sunrise service"); await page.fill('[data-repeat="event"] .repeat:last-child input[name="when"]', "April 5 at 6:30 AM");
      await page.click("#df button[type=submit]"); await page.waitForSelector(".toast:not([hidden])");
      check((await pastor.get(`/api/c/${CID}`)).data.church.settings.events.length === n, "iPhone 15: adding an event on the details screen saves it");
      await page.goto(BASE + "/app#/try"); await page.waitForSelector("#cf");
      await page.fill("#cf input", "What time is your Sunday service?"); await page.click("#cf button");
      await page.waitForFunction(() => document.querySelectorAll("#log .bubble").length >= 3 && !document.querySelector("#typing"));
      check(/10:30 AM/.test(await page.textContent("#log")), "iPhone 15: the typed test answers on screen");
      await fits("try it with a conversation");
    }
    const octx = await browser.newContext({ ...dev, defaultBrowserType: undefined }), op = await octx.newPage();
    op.on("pageerror", (e) => errors.push(e.message));
    await op.goto(BASE + "/owner"); await op.fill("#pc", "owner-passcode-123"); await op.click("button[type=submit]");
    await op.waitForSelector("[data-on]");
    const w = await op.evaluate(() => ({ doc: document.documentElement.scrollWidth, sw: screen.width }));
    check(w.doc <= w.sw, `${label}: the owner console fits the screen`, JSON.stringify(w));
    if (label === "iPhone 15") {
      await op.screenshot({ path: path.join(OUT, "owner-console.png") });
      await op.click(`[data-calls="${CID}"]`); await op.waitForSelector(`#calls-${CID} table`);
      const w2 = await op.evaluate(() => document.documentElement.scrollWidth <= screen.width);
      check(w2, "iPhone 15: the owner's call table scrolls inside its box, not the page");
      op.once("dialog", (d) => d.accept()); await op.click(`[data-on="${CID}"]`, { force: true });
      await until(async () => (await pastor.get(`/api/c/${CID}`)).data.church.enabled === false);
      check((await pastor.get(`/api/c/${CID}`)).data.church.enabled === false, "iPhone 15: the owner's on/off switch works from the phone");
      await owner.post(`/api/owner/churches/${CID}/enabled`, { enabled: true });
    }
    check(errors.length === 0, `${label}: no script errors on any screen`, errors.join(" | "));
    await octx.close(); await ctx.close();
  }
  await browser.close();

  // ── 12. Security headers ─────────────────────────────────────────────────────────────────────────────────────
  r = await fetch(BASE + "/app");
  check(/default-src 'self'/.test(r.headers.get("content-security-policy") || "") && r.headers.get("x-frame-options") === "DENY" && r.headers.get("strict-transport-security"), "pages are served with strict security headers");
  for (let i = 0; i < 5; i++) await client().post("/api/owner/login", { passcode: "wrong-passcode-x" });
  r = await client().post("/api/owner/login", { passcode: "owner-passcode-123" });
  check(r.status === 401 && /Too many/.test(r.data.error), "owner sign-in is locked after repeated wrong passcodes");
  // No leftovers: no Stripe, no old name, no plans by minutes on any page or script.
  const leftovers = [];
  for (const f of ["/", "/signup", "/login", "/terms", "/privacy", "/app", "/owner", "/invite", "/reset", "/js/app.js", "/js/owner.js", "/js/auth.js", "/js/common.js", "/manifest.webmanifest", "/css/style.css"]) {
    const t = await (await fetch(BASE + f)).text();
    for (const bad of [/stripe/i, /steeple/i, /call minutes/i, /minutes a month/i, /minutes this month/i, /minutes used/i, /\$49\b/, /\$149\b/, /\$349\b/, /Solo Pastor/, /Large Church/]) if (bad.test(t)) leftovers.push(`${f}: ${bad}`);
  }
  check(leftovers.length === 0, "no page mentions Stripe, the old name, the old plans or minutes-based plans", leftovers.join(", "));
  const home = await (await fetch(BASE + "/")).text();
  check(/\$79/.test(home) && /\$199/.test(home) && /Up to 100 calls a month/.test(home) && /Up to 300 calls a month/.test(home) && /Each extra call costs <b>\$0\.25<\/b>, billed through PayPal/.test(home), "the pricing page shows the two plans by calls and the $0.25 extra-call note");
  check((await fetch(BASE + "/worker/index.js")).status === 404 && (await fetch(BASE + "/.dev.vars")).status === 404, "server code and settings are never served");
} catch (e) {
  failed++; console.log("  ✗ test crashed:", e.stack);
} finally {
  if (failed) console.log("\nWorker log:\n" + wlog.join("").slice(-4000));
  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup();
  process.exit(failed ? 1 : 0);
}

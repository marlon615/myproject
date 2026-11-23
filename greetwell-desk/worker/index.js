// Greetwell Desk — the AI phone receptionist for churches. The Worker routes pages, the church and owner APIs, and the
// Telnyx and PayPal webhooks; all data and live call handling lives in the GreetwellHub Durable Object.
import { ASSETS } from "./assets.js";
import { EXTRA_CALL_CENTS, PLANS, planOf, TRIAL_DAYS, TERMS_VERSION, verifyTelnyx, clean, escapeHtml, b64ToBytes } from "./util.js";
import { paypal, sendEmail, telnyx } from "./services.js";
export { GreetwellHub } from "./hub.js";

const COOKIE = "gd_s", OWNER_COOKIE = "gd_o";
const hub = (env) => env.HUB.get(env.HUB.idFromName("main"));

const SECURITY = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://www.paypal.com https://www.sandbox.paypal.com",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "X-Frame-Options": "DENY",
};
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
const fail = (error, status = 400, extra = {}) => json({ error, ...extra }, status);
const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const readCookie = (req, name) => (req.headers.get("Cookie") || "").split(/;\s*/).map((c) => c.split("=")).find(([k]) => k === name)?.[1] || "";
const ipOf = (req) => req.headers.get("CF-Connecting-IP") || "local";
const originOf = (env, req) => (env.APP_ORIGIN || new URL(req.url).origin).replace(/\/$/, "");

const PAGES = { "/": "index.html", "/signup": "signup.html", "/login": "login.html", "/app": "app.html", "/owner": "owner.html", "/terms": "terms.html", "/privacy": "privacy.html",
  "/invite": "invite.html", "/reset": "reset.html" };

function serveStatic(path) {
  const file = PAGES[path] || path.replace(/^\//, "");
  const a = ASSETS[file];
  if (!a) return null;
  const body = a.b64 ? b64ToBytes(a.body) : a.body;
  const long = /\.(css|js|svg|png|webmanifest)$/.test(file) && !file.endsWith("sw.js");
  return new Response(body, { headers: { "Content-Type": a.type, "Cache-Control": file.endsWith(".html") ? "no-cache" : long ? "public, max-age=300" : "no-cache", ...SECURITY } });
}

async function body(req) {
  if (!(req.headers.get("Content-Type") || "").includes("application/json")) return null;
  try { return await req.json(); } catch { return null; }
}

/** Number for a church whose subscription just started: search near its area code, order it, save it. */
async function provisionNumber(env, churchId) {
  const H = hub(env);
  const c = await H.claimNumber(churchId);
  if (!c) return;
  try {
    const T = telnyx(env);
    if (!env.TELNYX_CONNECTION_ID) throw new Error("Telnyx voice connection isn't set up yet (TELNYX_CONNECTION_ID).");
    let found = c.areaCode ? await T.searchNumbers(c.areaCode) : [];
    if (!found.length) found = await T.searchNumbers("");
    if (!found.length) throw new Error("No phone numbers were available to order.");
    const phone = found[0].phone_number;
    await T.orderNumber(phone);
    await H.setNumber(churchId, phone, "active");
  } catch (e) {
    console.error("number order failed", e.message);
    await H.setNumber(churchId, null, "failed", clean(e.message, 300));
  }
}

/** Read a PayPal subscription fresh (events can arrive out of order) and save it; a new plan gets its phone number. */
async function syncSubscription(env, subId) {
  const sub = await paypal(env).subscription(subId);
  const r = await hub(env).applyPaypal(sub);
  if (r.ok && !r.ignored) await provisionNumber(env, r.churchId);
  return r;
}
const approveLink = (r) => (r?.links || []).find((l) => l.rel === "approve") || (r?.links || []).find((l) => l.rel === "payer-action")
  || (r?.links || []).find((l) => /paypal\.com\/(webapps|checkoutnow|billing)/.test(l.href || ""));
const PLAN_KEYS = ["church", "growing"];
const paypalReady = (setup) => Boolean(setup?.webhookId && PLAN_KEYS.every((k) => setup.plans?.[k] && setup.plans?.[`${k}_trial`]));

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, "") || "/", method = req.method;
    try {
      // ── Webhooks ──────────────────────────────────────────────────────────────────────────────────────────
      if (path === "/hooks/telnyx" && method === "POST") {
        const raw = await req.text();
        if (!(await verifyTelnyx(raw, req.headers, env.TELNYX_PUBLIC_KEY))) return fail("bad signature", 401);
        let event; try { event = JSON.parse(raw); } catch { return fail("bad json"); }
        ctx.waitUntil(hub(env).onTelnyx(event).catch((e) => console.error("telnyx event failed", e?.message)));
        return json({ ok: true });
      }
      if (path === "/hooks/paypal" && method === "POST") {
        const raw = await req.text();
        let event; try { event = JSON.parse(raw); } catch { return fail("bad json"); }
        const setup = await hub(env).paypalPlans();
        if (!setup?.webhookId) return fail("PayPal isn't set up yet.", 503);
        // Without PayPal's signature headers it can't be from PayPal: refuse outright (no point asking PayPal).
        if (!["paypal-transmission-id", "paypal-transmission-sig", "paypal-transmission-time", "paypal-cert-url", "paypal-auth-algo"].every((h) => req.headers.get(h))) return fail("bad signature", 401);
        let ok = false;
        try { ok = await paypal(env).verifyWebhook(req.headers, event, setup.webhookId); }
        catch (e) { console.error("paypal verify", e.message); if (e.status >= 400 && e.status < 500) return fail("bad signature", 401); return fail("couldn't verify", 503); } // (PayPal busy: it retries)
        if (!ok) return fail("bad signature", 401);
        const r = event.resource || {};
        const subId = r.billing_agreement_id || (/^BILLING\.SUBSCRIPTION\./.test(event.event_type || "") ? r.id : null) || (/^I-/.test(r.id || "") ? r.id : null);
        if (subId) await syncSubscription(env, subId);
        return json({ received: true });
      }
      // PayPal sends the church back here after approving (or changing) a plan.
      if (path === "/paypal/return" && method === "GET") {
        const churchId = clean(url.searchParams.get("church"), 40);
        const subId = clean(url.searchParams.get("subscription_id"), 60) || (await hub(env).billingInfo(churchId))?.pendingSub || (await hub(env).billingInfo(churchId))?.sub;
        if (subId) { try { await syncSubscription(env, subId); } catch (e) { console.error("paypal return", e.message); await hub(env).setBillingError(churchId, `We couldn't confirm your plan with PayPal yet: ${e.message}`); } }
        return new Response(null, { status: 302, headers: { Location: "/app#/billing?started=1", ...SECURITY } });
      }

      // ── APIs ──────────────────────────────────────────────────────────────────────────────────────────────
      if (path.startsWith("/api/")) {
        if (method !== "GET") {
          const origin = req.headers.get("Origin");
          if (origin && origin !== url.origin && origin !== originOf(env, req)) return fail("Cross-site request blocked.", 403);
        }
        const res = await api(req, env, ctx, url, path, method);
        return res;
      }

      // ── Pages and files ───────────────────────────────────────────────────────────────────────────────────
      if (method === "GET" || method === "HEAD") {
        const r = serveStatic(path);
        if (r) return r;
      }
      return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", ...SECURITY } });
    } catch (e) {
      console.error("request failed", path, e?.stack || e?.message);
      return path.startsWith("/api/") || path.startsWith("/hooks/") ? fail("Something went wrong. Please try again.", 500) : new Response("Something went wrong.", { status: 500 });
    }
  },
};

async function api(req, env, ctx, url, path, method) {
  const H = hub(env), ip = ipOf(req), origin = originOf(env, req);
  const parts = path.split("/").slice(2); // ["signup"] or ["c", churchId, ...]

  // Public auth endpoints
  if (path === "/api/signup" && method === "POST") {
    const b = await body(req); if (!b) return fail("Bad request.");
    const r = await H.signup({ ...b, ip });
    return r.error ? fail(r.error) : json({ ok: true, churchId: r.churchId }, 200, { "Set-Cookie": cookie(COOKIE, r.token, 2592000) });
  }
  if (path === "/api/login" && method === "POST") {
    const b = await body(req); if (!b) return fail("Bad request.");
    const r = await H.login({ ...b, ip });
    return r.error ? fail(r.error, 401) : json({ ok: true }, 200, { "Set-Cookie": cookie(COOKIE, r.token, 2592000) });
  }
  if (path === "/api/logout" && method === "POST") { await H.logout(readCookie(req, COOKIE)); return json({ ok: true }, 200, { "Set-Cookie": cookie(COOKIE, "", 0) }); }
  if (path === "/api/forgot" && method === "POST") {
    const b = await body(req); const r = await H.requestReset(b?.email);
    if (r.token) await sendEmail(env, { to: [r.email], subject: "Reset your Greetwell Desk password",
      text: `Hi ${r.name},\n\nTo choose a new Greetwell Desk password, open this link within an hour:\n${origin}/reset#t=${r.token}\n\nIf you didn't ask for this, you can ignore this email.`,
      html: `<p>Hi ${escapeHtml(r.name)},</p><p>To choose a new Greetwell Desk password, open this link within an hour:</p><p><a href="${origin}/reset#t=${r.token}">Choose a new password</a></p><p>If you didn't ask for this, you can ignore this email.</p>` }).catch((e) => console.error("reset email", e.message));
    return json({ ok: true });
  }
  if (path === "/api/reset" && method === "POST") {
    const b = await body(req); const r = await H.resetPassword(b?.token, b?.password);
    return r.error ? fail(r.error) : json({ ok: true }, 200, { "Set-Cookie": cookie(COOKIE, r.token, 2592000) });
  }
  if (parts[0] === "invite" && parts[1]) {
    if (method === "GET") { const r = await H.inviteInfo(parts[1]); return r.error ? fail(r.error, 404) : json(r); }
    if (method === "POST") {
      const b = await body(req); if (!b) return fail("Bad request.");
      if (b.agree !== true) return fail("Please read and agree to the terms to continue.");
      const r = await H.acceptInvite(parts[1], b);
      return r.error ? fail(r.error) : json({ ok: true, churchId: r.churchId }, 200, { "Set-Cookie": cookie(COOKIE, r.token, 2592000) });
    }
  }
  if (path === "/api/plans" && method === "GET") return json({ plans: PLAN_KEYS.map((k) => planOf(env, k)), extraCallCents: EXTRA_CALL_CENTS, trialDays: TRIAL_DAYS, termsVersion: TERMS_VERSION });

  // Owner console
  if (parts[0] === "owner") return ownerApi(req, env, H, parts.slice(1), method, ip);

  // Signed-in church users
  const token = readCookie(req, COOKIE);
  const me = await H.me(token);
  if (!me) return fail("Please sign in.", 401);
  if (path === "/api/me" && method === "GET") return json(me);
  if (parts[0] !== "c" || !parts[1]) return fail("Not found.", 404);
  const cid = parts[1], role = await H.role(cid, me.account.id);
  if (!role) return fail("You don't have access to this church.", 403);
  const admin = role === "owner" || role === "admin";
  const rest = parts.slice(2), r0 = rest[0] || "", r1 = rest[1];

  if (r0 === "" && method === "GET") return json({ church: await H.church(cid), role, termsVersion: TERMS_VERSION });
  if (r0 === "terms" && method === "POST") {
    if (!admin) return fail("Ask your church's admin to agree to the updated terms.", 403);
    const b = await body(req); if (b?.agree !== true) return fail("Please tick “I agree” to continue.");
    return json(await H.agreeTerms(cid, me.account.id, ip));
  }
  // Everything else needs the current terms agreed.
  const church = await H.church(cid);
  if (!church.termsCurrent) return fail("Please agree to the updated terms first.", 403, { terms: true });

  if (r0 === "settings" && method === "PUT") { if (!admin) return fail("Only admins can change church details.", 403); const b = await body(req); if (!b) return fail("Bad request."); return json(await H.saveSettings(cid, b)); }
  if (r0 === "calls") {
    if (!r1 && method === "GET") return json({ calls: await H.calls(cid, { before: url.searchParams.get("before"), urgent: url.searchParams.get("urgent") === "1", q: clean(url.searchParams.get("q"), 80) }) });
    if (r1 && rest[2] === "recording" && method === "GET") return recording(req, env, H, cid, r1);
    if (r1 && rest[2] === "handled" && method === "POST") { const b = await body(req); return json(await H.markCall(cid, r1, Boolean(b?.handled))); }
    if (r1 && method === "GET") { const c = await H.call(cid, r1); return c ? json({ call: c }) : fail("Call not found.", 404); }
    if (r1 && method === "DELETE") { if (!admin) return fail("Only admins can delete calls.", 403); const r = await H.deleteCall(cid, r1); return r.error ? fail(r.error, 404) : json(r); }
  }
  if (r0 === "items") {
    if (!r1 && method === "GET") { const kind = url.searchParams.get("kind") === "prayer" ? "prayer" : "message"; return json({ items: await H.items(cid, kind) }); }
    if (r1 && method === "POST") { const b = await body(req); return json(await H.setItem(cid, r1, b?.status)); }
  }
  if (r0 === "bookings") {
    if (!r1 && method === "GET") return json({ bookings: await H.bookings(cid), open: await H.openSlots(cid, "", 6) });
    if (r1 && method === "POST") { const b = await body(req); return json(await H.setBooking(cid, r1, b?.status)); }
  }
  if (r0 === "chat" && method === "POST") {
    const b = await body(req);
    try { const r = await H.testChat(cid, b?.messages); return r.error ? fail(r.error, 429) : json(r); }
    catch (e) { console.error("chat", e?.message); return fail("The assistant couldn't answer just now. Check that the AI key is connected, then try again.", 502); }
  }
  if (r0 === "team") {
    if (!r1 && method === "GET") return json(await H.team(cid));
    if (!admin) return fail("Only admins can manage the team.", 403);
    if (r1 === "invite" && method === "POST") {
      const b = await body(req); const r = await H.invite(cid, b?.email, b?.role);
      if (r.error) return fail(r.error);
      const link = `${origin}/invite#t=${r.token}`;
      const sent = await sendEmail(env, { to: [r.email], subject: `You're invited to ${church.settings.name} on Greetwell Desk`,
        text: `${me.account.name} invited you to help answer calls for ${church.settings.name} on Greetwell Desk.\n\nAccept within 7 days: ${link}`,
        html: `<p>${escapeHtml(me.account.name)} invited you to help answer calls for <b>${escapeHtml(church.settings.name)}</b> on Greetwell Desk.</p><p><a href="${link}">Accept the invitation</a> (within 7 days)</p>` }).catch(() => ({ skipped: true }));
      return json({ ok: true, link, emailed: !sent?.skipped });
    }
    if (r1 && method === "DELETE") return json(await H.removeMember(cid, r1));
  }
  if (r0 === "billing") {
    if (!admin) return fail("Only admins can manage billing.", 403);
    const P = paypal(env), setup = await H.paypalPlans(), info = await H.billingInfo(cid);
    if (!P.ready || !paypalReady(setup)) return fail("Payments aren't connected yet. Please try again soon.", 503);
    const returnUrl = `${origin}/paypal/return?church=${encodeURIComponent(cid)}`, cancelUrl = `${origin}/app#/billing`;
    if (r1 === "checkout" && method === "POST") {
      const b = await body(req);
      if (!PLAN_KEYS.includes(b?.plan)) return fail("Choose a plan.");
      const current = info.sub && ["trialing", "active", "past_due"].includes(info.status);
      if (current) {
        if (info.plan === b.plan) return fail(`You're already on the ${PLANS[b.plan].name} plan.`);
        const r = await P.revise({ id: info.sub, planId: setup.plans[b.plan], returnUrl, cancelUrl }); // a plan change needs the church's OK in PayPal
        const link = approveLink(r);
        if (!link) { await syncSubscription(env, info.sub); return json({ url: "/app#/billing?started=1" }); }
        return json({ url: link.href });
      }
      const planId = setup.plans[info.trialUsed ? b.plan : `${b.plan}_trial`];
      const r = await P.createSubscription({ planId, churchId: cid, returnUrl, cancelUrl });
      const link = approveLink(r);
      if (!r.id || !link) return fail("PayPal didn't return a sign-up link. Please try again.", 502);
      await H.setPendingSub(cid, r.id);
      return json({ url: link.href });
    }
    if (r1 === "cancel" && method === "POST") {
      if (!info.sub) return fail("There's no plan to cancel.");
      await P.cancel(info.sub, "Cancelled by the church in Greetwell Desk");
      await syncSubscription(env, info.sub);
      return json({ church: await H.church(cid) });
    }
    if (r1 === "refresh" && method === "POST") {
      const id = info.pendingSub || info.sub;
      if (id) await syncSubscription(env, id);
      return json({ church: await H.church(cid) });
    }
  }
  if (r0 === "number" && r1 === "retry" && method === "POST") {
    if (!admin) return fail("Only admins can do this.", 403);
    await provisionNumber(env, cid);
    return json({ church: await H.church(cid) });
  }
  return fail("Not found.", 404);
}

/** Recordings stream through Greetwell Desk (fresh Telnyx links each time), with Range support so iPhone Safari can play them. */
async function recording(req, env, H, cid, callId) {
  const c = await H.callSession(cid, callId);
  if (!c?.recording || !c.session) return fail("No recording for this call.", 404);
  const rec = await telnyx(env).recordingFor(c.session);
  const src = rec?.download_urls?.mp3 || rec?.download_urls?.wav;
  if (!src) return fail("The recording isn't ready yet.", 404);
  const range = req.headers.get("Range");
  const up = await fetch(src, { headers: range ? { Range: range } : {} });
  if (!up.ok && up.status !== 206) return fail("The recording couldn't be loaded.", 502);
  const h = new Headers({ "Content-Type": up.headers.get("Content-Type") || (src.includes(".wav") ? "audio/wav" : "audio/mpeg"), "Cache-Control": "private, no-store", "Accept-Ranges": "bytes" });
  for (const k of ["Content-Length", "Content-Range"]) if (up.headers.get(k)) h.set(k, up.headers.get(k));
  return new Response(up.body, { status: up.status, headers: h });
}

async function ownerApi(req, env, H, parts, method, ip) {
  const [a, id, sub] = parts;
  if (a === "state" && method === "GET") return json({ claimed: await H.ownerClaimed(), authed: await H.isOwner(readCookie(req, OWNER_COOKIE)) });
  if (a === "claim" && method === "POST") { const b = await body(req); const r = await H.ownerClaim(b?.passcode); return r.error ? fail(r.error) : json({ ok: true }, 200, { "Set-Cookie": cookie(OWNER_COOKIE, r.token, 43200) }); }
  if (a === "login" && method === "POST") { const b = await body(req); const r = await H.ownerLogin(b?.passcode, ip); return r.error ? fail(r.error, 401) : json({ ok: true }, 200, { "Set-Cookie": cookie(OWNER_COOKIE, r.token, 43200) }); }
  if (a === "logout" && method === "POST") return json({ ok: true }, 200, { "Set-Cookie": cookie(OWNER_COOKIE, "", 0) });
  if (!(await H.isOwner(readCookie(req, OWNER_COOKIE)))) return fail("Owner sign-in needed.", 401);
  if (a === "churches" && !id && method === "GET") return json({ churches: await H.ownerChurches(), plans: PLANS, extraCallCents: EXTRA_CALL_CENTS, services: {
    telnyx: Boolean(env.TELNYX_API_KEY && env.TELNYX_PUBLIC_KEY && env.TELNYX_CONNECTION_ID), texting: Boolean(env.TELNYX_MESSAGING_PROFILE_ID), paypal: paypal(env).ready, paypalPlans: paypalReady(await H.paypalPlans()), email: Boolean(env.RESEND_API_KEY && env.EMAIL_FROM), ai: Boolean(env.ANTHROPIC_API_KEY) } });
  if (a === "paypal" && id === "setup" && method === "POST") return json(await setupPaypal(env, H, originOf(env, req)));
  if (a === "overages" && !id && method === "GET") return json({ overages: await H.overageList() });
  if (a === "overages" && id === "run" && method === "POST") { const b = await body(req); return json(await H.billExtraCalls({ month: /^\d{4}-\d{2}$/.test(b?.month || "") ? b.month : null })); }
  if (a === "churches" && id && sub === "extra" && method === "POST") {
    const b = await body(req); if (!/^\d{4}-\d{2}$/.test(b?.month || "")) return fail("Choose a month.");
    return json(b.action === "waive" ? await H.waiveExtra(id, b.month) : await H.billExtraCalls({ month: b.month, church: id, retry: true }));
  }
  if (a === "churches" && id && sub === "calls" && method === "GET") return json({ calls: await H.ownerCalls(id) });
  if (a === "churches" && id && sub === "enabled" && method === "POST") { const b = await body(req); return json(await H.setEnabled(id, Boolean(b?.enabled))); }
  if (a === "churches" && id && sub === "number" && method === "POST") { await H.setNumber(id, null, "failed", "Retry requested by owner"); await provisionNumber(env, id); return json({ ok: true }); }
  return fail("Not found.", 404);
}

/** One tap in the owner console: PayPal product, the two plans (each with and without the 14-day free trial) and the webhook. */
async function setupPaypal(env, H, origin) {
  const P = paypal(env);
  if (!P.ready) return { error: "Add PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET in Cloudflare first." };
  const prev = (await H.paypalPlans()) || {};
  const out = { productId: prev.productId, plans: { ...(prev.plans || {}) }, webhookId: prev.webhookId, origin, at: new Date().toISOString() };
  try {
    if (!out.productId) out.productId = (await P.createProduct("Greetwell Desk")).id;
    for (const k of PLAN_KEYS) {
      const p = PLANS[k];
      if (!out.plans[`${k}_trial`]) out.plans[`${k}_trial`] = (await P.createPlan({ productId: out.productId, name: `Greetwell Desk ${p.name} (14-day free trial)`, cents: p.priceCents, trialDays: TRIAL_DAYS })).id;
      if (!out.plans[k]) out.plans[k] = (await P.createPlan({ productId: out.productId, name: `Greetwell Desk ${p.name}`, cents: p.priceCents, trialDays: 0 })).id;
      await H.savePaypalSetup(out); // (saved as it goes, so a retry never makes duplicates)
    }
    const hookUrl = `${origin}/hooks/paypal`;
    if (!out.webhookId || prev.origin !== origin) {
      try { out.webhookId = (await P.createWebhook(hookUrl)).id; }
      catch (e) { if (e.name2 !== "WEBHOOK_URL_ALREADY_EXISTS") throw e; out.webhookId = ((await P.listWebhooks()).webhooks || []).find((w) => w.url === hookUrl)?.id; }
    }
    await H.savePaypalSetup(out);
    return { ok: true, setup: { plans: Object.keys(out.plans).length, webhook: Boolean(out.webhookId) } };
  } catch (e) { await H.savePaypalSetup(out); return { error: e.message }; }
}

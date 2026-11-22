// Greetwell Desk — the AI phone receptionist for churches. The Worker routes pages, the church and owner APIs, and the
// Telnyx and Stripe webhooks; all data and live call handling lives in the SteepleHub Durable Object.
import { ASSETS } from "./assets.js";
import { PLANS, TRIAL_DAYS, TERMS_VERSION, verifyStripe, verifyTelnyx, clean, escapeHtml, b64ToBytes } from "./util.js";
import { sendEmail, stripe, telnyx } from "./services.js";
export { SteepleHub } from "./hub.js";

const COOKIE = "steeple_s", OWNER_COOKIE = "steeple_o";
const hub = (env) => env.HUB.get(env.HUB.idFromName("main"));

const SECURITY = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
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

const planForPrice = (env, priceId) => Object.values(PLANS).find((p) => env[p.envPrice] && env[p.envPrice] === priceId)?.id || null;

async function applyStripeSubscription(env, subId, hintChurch) {
  const sub = await stripe(env).subscription(subId); // always read the current state (events can arrive out of order)
  const r = await hub(env).applySubscription({ churchId: sub.metadata?.church_id || hintChurch, customer: typeof sub.customer === "string" ? sub.customer : sub.customer?.id,
    subscription: sub.id, status: sub.status, plan: planForPrice(env, sub.items?.data?.[0]?.price?.id), trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null });
  if (r.ok) await provisionNumber(env, r.churchId);
  return r;
}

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
      if (path === "/hooks/stripe" && method === "POST") {
        const raw = await req.text();
        if (!(await verifyStripe(raw, req.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET))) return fail("bad signature", 401);
        const ev = JSON.parse(raw), o = ev.data?.object || {};
        if (ev.type === "checkout.session.completed" && o.mode === "subscription" && o.subscription) await applyStripeSubscription(env, typeof o.subscription === "string" ? o.subscription : o.subscription.id, o.client_reference_id);
        else if (/^customer\.subscription\.(created|updated|deleted|paused|resumed|trial_will_end)$/.test(ev.type) && o.id) await applyStripeSubscription(env, o.id, o.metadata?.church_id);
        return json({ received: true });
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
  if (path === "/api/plans" && method === "GET") return json({ plans: Object.values(PLANS).map(({ envPrice, ...p }) => p), trialDays: TRIAL_DAYS, termsVersion: TERMS_VERSION });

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
    if (r1 === "checkout" && method === "POST") {
      const b = await body(req), plan = PLANS[b?.plan];
      if (!plan) return fail("Choose a plan.");
      if (!env[plan.envPrice]) return fail("Payments aren't connected yet. Please try again soon.", 503);
      const customer = await H.stripeCustomer(cid);
      if (customer && ["trialing", "active", "past_due"].includes(church.status)) {
        const p = await stripe(env).portal(customer, `${origin}/app#/billing`); return json({ url: p.url }); // change plans in the portal
      }
      const s = await stripe(env).checkout({ priceId: env[plan.envPrice], churchId: cid, email: me.account.email, customer, trialDays: customer ? 0 : TRIAL_DAYS,
        successUrl: `${origin}/app#/billing?started=1`, cancelUrl: `${origin}/app#/billing` });
      return json({ url: s.url });
    }
    if (r1 === "portal" && method === "POST") {
      const customer = await H.stripeCustomer(cid);
      if (!customer) return fail("Start a plan first.");
      const p = await stripe(env).portal(customer, `${origin}/app#/billing`); return json({ url: p.url });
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
  if (a === "churches" && !id && method === "GET") return json({ churches: await H.ownerChurches(), plans: PLANS, services: {
    telnyx: Boolean(env.TELNYX_API_KEY && env.TELNYX_PUBLIC_KEY && env.TELNYX_CONNECTION_ID), texting: Boolean(env.TELNYX_MESSAGING_PROFILE_ID), stripe: Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET),
    prices: Object.values(PLANS).every((p) => env[p.envPrice]), email: Boolean(env.RESEND_API_KEY && env.EMAIL_FROM), ai: Boolean(env.ANTHROPIC_API_KEY) } });
  if (a === "churches" && id && sub === "calls" && method === "GET") return json({ calls: await H.ownerCalls(id) });
  if (a === "churches" && id && sub === "enabled" && method === "POST") { const b = await body(req); return json(await H.setEnabled(id, Boolean(b?.enabled))); }
  if (a === "churches" && id && sub === "number" && method === "POST") { await H.setNumber(id, null, "failed", "Retry requested by owner"); await provisionNumber(env, id); return json({ ok: true }); }
  return fail("Not found.", 404);
}

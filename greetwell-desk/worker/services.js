// Outside services: Telnyx (calls, texts, numbers, recordings), PayPal (subscriptions) and Resend (email).
// Every base URL can be pointed at a stand-in for tests; nothing here holds a secret beyond the request it makes.

const json = (r) => r.json().catch(() => ({}));

// ── Telnyx (https://api.telnyx.com/v2, Bearer API key) ─────────────────────────────────────────────────────────
export function telnyx(env) {
  const base = (env.TELNYX_API_BASE || "https://api.telnyx.com/v2").replace(/\/$/, "");
  const call = async (method, path, body) => {
    if (!env.TELNYX_API_KEY) throw new Error("Telnyx isn't connected yet (TELNYX_API_KEY).");
    const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${env.TELNYX_API_KEY}`, "Content-Type": "application/json", Accept: "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const data = await json(res);
    if (!res.ok) throw new Error(`Telnyx ${method} ${path.split("?")[0]} failed (${res.status}): ${data?.errors?.[0]?.detail || data?.errors?.[0]?.title || ""}`);
    return data;
  };
  const action = (id, name, body = {}) => call("POST", `/calls/${encodeURIComponent(id)}/actions/${name}`, body);
  return {
    answer: (id, clientState) => action(id, "answer", clientState ? { client_state: clientState } : {}),
    speak: (id, text, voice) => action(id, "speak", { payload: text, payload_type: "text", voice: voice || "AWS.Polly.Joanna-Neural", language: "en-US" }),
    record: (id) => action(id, "record_start", { format: "mp3", channels: "dual" }),
    transcribe: (id) => action(id, "transcription_start", { transcription_engine: "Google", transcription_engine_config: { language: "en", interim_results: false, model: "phone_call" }, transcription_tracks: "inbound" }),
    hangup: (id) => action(id, "hangup", {}),
    sms: (from, to, text) => call("POST", "/messages", { from, to, text, ...(env.TELNYX_MESSAGING_PROFILE_ID ? { messaging_profile_id: env.TELNYX_MESSAGING_PROFILE_ID } : {}) }),
    /** Fresh download links for a call's recording (they expire), found by its call session. */
    recordingFor: async (callSessionId) => (await call("GET", `/recordings?filter[call_session_id]=${encodeURIComponent(callSessionId)}`)).data?.[0] || null,
    deleteRecording: (id) => call("DELETE", `/recordings/${encodeURIComponent(id)}`),
    searchNumbers: async (areaCode) => {
      const q = new URLSearchParams({ "filter[country_code]": "US", "filter[phone_number_type]": "local", "filter[features][]": "voice", "filter[limit]": "5" });
      q.append("filter[features][]", "sms");
      if (areaCode) q.set("filter[national_destination_code]", areaCode);
      return (await call("GET", `/available_phone_numbers?${q}`)).data || [];
    },
    orderNumber: (phone) => call("POST", "/number_orders", { phone_numbers: [{ phone_number: phone }], connection_id: env.TELNYX_CONNECTION_ID, ...(env.TELNYX_MESSAGING_PROFILE_ID ? { messaging_profile_id: env.TELNYX_MESSAGING_PROFILE_ID } : {}) }),
  };
}

// ── PayPal (REST v1; live https://api-m.paypal.com, sandbox https://api-m.sandbox.paypal.com) ──────────────────
// Facts checked against PayPal's API schemas (developer.paypal.com/api/*/v1/schema.json) and @paypal/paypal-server-sdk.
let ppToken = { key: "", value: "", until: 0 };
export function paypal(env) {
  const base = (env.PAYPAL_API_BASE || (env.PAYPAL_ENV === "sandbox" ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com")).replace(/\/$/, "");
  const ready = Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET);
  async function token() {
    if (!ready) throw new Error("PayPal isn't connected yet (PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET).");
    const key = `${base}|${env.PAYPAL_CLIENT_ID}`;
    if (ppToken.key === key && ppToken.until > Date.now() + 60e3) return ppToken.value;
    const res = await fetch(`${base}/v1/oauth2/token`, { method: "POST", headers: { Authorization: `Basic ${btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`)}`,
      "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: "grant_type=client_credentials" });
    const data = await json(res);
    if (!res.ok || !data.access_token) throw new Error(`PayPal sign-in failed (${res.status}): ${data.error_description || data.error || "check the client ID and secret"}`);
    ppToken = { key, value: data.access_token, until: Date.now() + (Number(data.expires_in) || 300) * 1000 };
    return data.access_token;
  }
  const call = async (method, path, body, extra = {}) => {
    const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json", Accept: "application/json", ...extra },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const data = res.status === 204 ? {} : await json(res);
    if (!res.ok) { const e = new Error(`PayPal ${method} ${path.split("?")[0]} failed (${res.status}): ${data?.details?.[0]?.description || data?.message || data?.name || ""}`); e.status = res.status; e.name2 = data?.name; throw e; }
    return data;
  };
  const money = (cents) => ({ currency_code: "USD", value: (cents / 100).toFixed(2) });
  return {
    ready,
    createProduct: (name) => call("POST", "/v1/catalogs/products", { name, type: "SERVICE", description: "AI phone receptionist for churches" }),
    /** A monthly plan; with a free trial cycle first (a TRIAL cycle with no pricing_scheme is free). */
    createPlan: ({ productId, name, cents, trialDays }) => call("POST", "/v1/billing/plans", {
      product_id: productId, name, status: "ACTIVE", description: name,
      billing_cycles: [
        ...(trialDays ? [{ frequency: { interval_unit: "DAY", interval_count: trialDays }, tenure_type: "TRIAL", sequence: 1, total_cycles: 1 }] : []),
        { frequency: { interval_unit: "MONTH", interval_count: 1 }, tenure_type: "REGULAR", sequence: trialDays ? 2 : 1, total_cycles: 0, pricing_scheme: { fixed_price: money(cents) } },
      ],
      payment_preferences: { auto_bill_outstanding: true, setup_fee_failure_action: "CONTINUE", payment_failure_threshold: 3 },
    }, { Prefer: "return=representation" }),
    createSubscription: ({ planId, churchId, returnUrl, cancelUrl }) => call("POST", "/v1/billing/subscriptions", {
      plan_id: planId, custom_id: churchId,
      application_context: { brand_name: "Greetwell Desk", shipping_preference: "NO_SHIPPING", user_action: "SUBSCRIBE_NOW", return_url: returnUrl, cancel_url: cancelUrl },
    }, { Prefer: "return=representation" }),
    subscription: (id) => call("GET", `/v1/billing/subscriptions/${encodeURIComponent(id)}`),
    revise: ({ id, planId, returnUrl, cancelUrl }) => call("POST", `/v1/billing/subscriptions/${encodeURIComponent(id)}/revise`, {
      plan_id: planId, application_context: { brand_name: "Greetwell Desk", shipping_preference: "NO_SHIPPING", user_action: "CONTINUE", return_url: returnUrl, cancel_url: cancelUrl } }),
    cancel: (id, reason) => call("POST", `/v1/billing/subscriptions/${encodeURIComponent(id)}/cancel`, { reason: String(reason).slice(0, 120) }),
    /** Extra calls: raise the outstanding balance (billing_info.outstanding_balance is patchable with "replace"). */
    setOutstanding: (id, cents) => call("PATCH", `/v1/billing/subscriptions/${encodeURIComponent(id)}`, [{ op: "replace", path: "/billing_info/outstanding_balance", value: money(cents) }]),
    /** Charge part of the outstanding balance now (amount can't be more than the balance). 200 = transaction, 202 = accepted. */
    capture: (id, cents, note) => call("POST", `/v1/billing/subscriptions/${encodeURIComponent(id)}/capture`, { note: String(note).slice(0, 120), capture_type: "OUTSTANDING_BALANCE", amount: money(cents) }),
    listWebhooks: () => call("GET", "/v1/notifications/webhooks"),
    createWebhook: (url) => call("POST", "/v1/notifications/webhooks", { url, event_types: [{ name: "*" }] }),
    /** Checks a webhook really came from PayPal (headers PAYPAL-AUTH-ALGO, -CERT-URL, -TRANSMISSION-ID, -TRANSMISSION-SIG, -TRANSMISSION-TIME). */
    verifyWebhook: async (headers, event, webhookId) => (await call("POST", "/v1/notifications/verify-webhook-signature", {
      auth_algo: headers.get("paypal-auth-algo"), cert_url: headers.get("paypal-cert-url"), transmission_id: headers.get("paypal-transmission-id"),
      transmission_sig: headers.get("paypal-transmission-sig"), transmission_time: headers.get("paypal-transmission-time"), webhook_id: webhookId, webhook_event: event })).verification_status === "SUCCESS",
  };
}

// ── Email (Resend: https://api.resend.com/emails) ───────────────────────────────────────────────────────────────
export async function sendEmail(env, { to, subject, html, text }) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM || !to?.length) return { skipped: true };
  const base = (env.RESEND_API_BASE || "https://api.resend.com").replace(/\/$/, "");
  const res = await fetch(`${base}/emails`, { method: "POST", headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM, to, subject, html, text }) });
  if (!res.ok) throw new Error(`Email failed (${res.status})`);
  return json(res);
}

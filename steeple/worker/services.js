// Outside services: Telnyx (calls, texts, numbers, recordings), Stripe (subscriptions) and Resend (email).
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

// ── Stripe (https://api.stripe.com/v1, form-encoded, Bearer secret key) ────────────────────────────────────────
function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => (typeof item === "object" ? form(item, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item))));
    else if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}
export function stripe(env) {
  const base = (env.STRIPE_API_BASE || "https://api.stripe.com/v1").replace(/\/$/, "");
  const call = async (method, path, body) => {
    if (!env.STRIPE_SECRET_KEY) throw new Error("Payments aren't connected yet (STRIPE_SECRET_KEY).");
    const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" }, body: body ? form(body).toString() : undefined });
    const data = await json(res);
    if (!res.ok) throw new Error(`Stripe ${path} failed (${res.status}): ${data?.error?.message || ""}`);
    return data;
  };
  return {
    checkout: ({ priceId, churchId, email, customer, trialDays, successUrl, cancelUrl }) => call("POST", "/checkout/sessions", {
      mode: "subscription", line_items: [{ price: priceId, quantity: 1 }], client_reference_id: churchId,
      ...(customer ? { customer } : { customer_email: email }), allow_promotion_codes: true,
      subscription_data: { ...(trialDays ? { trial_period_days: trialDays } : {}), metadata: { church_id: churchId } },
      metadata: { church_id: churchId }, success_url: successUrl, cancel_url: cancelUrl,
    }),
    portal: (customer, returnUrl) => call("POST", "/billing_portal/sessions", { customer, return_url: returnUrl }),
    subscription: (id) => call("GET", `/subscriptions/${encodeURIComponent(id)}`),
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

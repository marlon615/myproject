// WhatsApp Business Cloud API and Instagram messaging API (Meta).
// Nothing here works until the Meta app is approved and the env values are set (see README).
import { toHex, timingSafeEqual } from '../lib/util.js';

export function graphVersion(env) {
  return env.META_GRAPH_VERSION || 'v23.0';
}

function http(env) {
  return env.__fetch || fetch;
}

/** Check Meta's X-Hub-Signature-256 header against the raw request body. */
export async function verifyMetaSignature(appSecret, rawBody, header) {
  if (!appSecret || !header || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  return timingSafeEqual('sha256=' + toHex(sig), header);
}

async function call(env, url, token, body) {
  const res = await http(env)(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Meta API error ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function waSendText(env, channel, to, body) {
  const data = await call(env, `https://graph.facebook.com/${graphVersion(env)}/${channel.external_id}/messages`, channel.access_token, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: true, body },
  });
  return data?.messages?.[0]?.id || null;
}

export async function waSendTemplate(env, channel, to, name, lang, params) {
  const data = await call(env, `https://graph.facebook.com/${graphVersion(env)}/${channel.external_id}/messages`, channel.access_token, {
    messaging_product: 'whatsapp', to, type: 'template',
    template: { name, language: { code: lang }, components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text: String(text) })) }] },
  });
  return data?.messages?.[0]?.id || null;
}

export async function igSendText(env, channel, recipientId, text) {
  const data = await call(env, `https://graph.instagram.com/${graphVersion(env)}/${channel.external_id}/messages`, channel.access_token, {
    recipient: { id: recipientId }, message: { text },
  });
  return data?.message_id || null;
}

export async function sendText(env, channel, contactId, text) {
  return channel.kind === 'whatsapp' ? waSendText(env, channel, contactId, text) : igSendText(env, channel, contactId, text);
}

/**
 * Turn a Meta webhook payload into a flat list of events:
 *  { kind:'message', channel, account_id, contact_id, contact_name, text, message_id }
 *  { kind:'echo', channel, account_id, contact_id, message_id }  (a reply typed by the worker in their own app)
 */
export function parseWebhook(payload) {
  const events = [];
  if (!payload || typeof payload !== 'object') return events;
  if (payload.object === 'whatsapp_business_account') {
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {};
        const account = v.metadata?.phone_number_id;
        if (!account) continue;
        if (change.field === 'messages') {
          const names = new Map((v.contacts || []).map((c) => [c.wa_id, c.profile?.name || '']));
          for (const m of v.messages || []) {
            let text = null;
            if (m.type === 'text') text = m.text?.body ?? null;
            else if (m.type === 'button') text = m.button?.text ?? null;
            else if (m.type === 'interactive') text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || null;
            events.push({ kind: 'message', channel: 'whatsapp', account_id: account, contact_id: m.from, contact_name: names.get(m.from) || '', text, message_id: m.id });
          }
        } else if (change.field === 'smb_message_echoes') {
          for (const m of v.message_echoes || []) {
            events.push({ kind: 'echo', channel: 'whatsapp', account_id: account, contact_id: m.to, message_id: m.id });
          }
        }
      }
    }
  } else if (payload.object === 'instagram') {
    for (const entry of payload.entry || []) {
      for (const m of entry.messaging || []) {
        if (!m.message || m.message.is_deleted || m.message.is_unsupported) continue;
        if (m.message.is_echo) {
          events.push({ kind: 'echo', channel: 'instagram', account_id: m.sender?.id, contact_id: m.recipient?.id, message_id: m.message.mid });
        } else {
          events.push({ kind: 'message', channel: 'instagram', account_id: m.recipient?.id || entry.id, contact_id: m.sender?.id, contact_name: '', text: m.message.text ?? null, message_id: m.message.mid });
        }
      }
    }
  }
  return events;
}

// ---- Connecting accounts ----

/** WhatsApp Embedded Signup: swap the code from Facebook Login for a business token, subscribe the app, register the number. */
export async function connectWhatsAppEmbedded(env, { code, phone_number_id, waba_id }) {
  const v = graphVersion(env);
  const tokenUrl = `https://graph.facebook.com/${v}/oauth/access_token?client_id=${encodeURIComponent(env.META_APP_ID)}&client_secret=${encodeURIComponent(env.META_APP_SECRET)}&code=${encodeURIComponent(code)}`;
  const res = await http(env)(tokenUrl);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(data?.error?.message || 'Could not get a WhatsApp token from Meta');
  const token = data.access_token;
  await call(env, `https://graph.facebook.com/${v}/${waba_id}/subscribed_apps`, token, {});
  const numRes = await http(env)(`https://graph.facebook.com/${v}/${phone_number_id}?fields=display_phone_number,verified_name`, { headers: { authorization: `Bearer ${token}` } });
  const num = await numRes.json().catch(() => ({}));
  const templates = {
    reminder: await createReminderTemplate(env, token, waba_id),
    receipt: await createReceiptTemplate(env, token, waba_id),
  };
  return { access_token: token, display: num.display_phone_number || '', verified_name: num.verified_name || '', templates };
}

/**
 * Templates live on each worker's own WhatsApp Business Account, so FullChair asks Meta to create the
 * reminder and receipt templates there when the worker connects. Meta reviews it (usually within minutes).
 * The body's 4 numbered fields match what reminders.js sends: first name, business, service, day and time.
 * Best effort: a failure (for example the template already exists) never blocks the connection.
 */
export function createReminderTemplate(env, token, waba_id) {
  return submitTemplate(env, token, waba_id, env.WA_REMINDER_TEMPLATE || 'appointment_reminder',
    'Hi {{1}}, this is a reminder of your appointment with {{2}} for {{3}} on {{4}}. Reply here if you need to change it.',
    ['Kim', 'Bright Studio', 'Consultation', 'Friday, December 11 at 3:00 PM']);
}

/** The receipt template's 6 numbered fields match receipt.js: first name, business, services, day and time, total, amount paid and how. */
export function createReceiptTemplate(env, token, waba_id) {
  return submitTemplate(env, token, waba_id, env.WA_RECEIPT_TEMPLATE || 'visit_receipt',
    'Hi {{1}}, thank you for visiting {{2}}. Here is your receipt for {{3}} on {{4}}. Total: {{5}}. Paid: {{6}}.',
    ['Kim', 'Bright Studio', 'Consultation', 'Friday, December 11 at 3:00 PM', '$35', '$35 by cash']);
}

async function submitTemplate(env, token, waba_id, name, text, example) {
  try {
    await call(env, `https://graph.facebook.com/${graphVersion(env)}/${waba_id}/message_templates`, token, {
      name,
      language: env.WA_TEMPLATE_LANG || 'en',
      category: 'UTILITY',
      components: [{ type: 'BODY', text, example: { body_text: [example] } }],
    });
    return 'submitted';
  } catch (e) {
    return /already exists|duplicate/i.test(e.message) ? 'exists' : 'failed';
  }
}

export function instagramAuthUrl(env, redirectUri, state) {
  const p = new URLSearchParams({
    client_id: env.INSTAGRAM_APP_ID || '',
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'instagram_business_basic,instagram_business_manage_messages',
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${p}`;
}

/** Instagram Business Login: code -> short token -> long-lived token, then subscribe to message webhooks. */
export async function connectInstagram(env, { code, redirectUri }) {
  const form = new URLSearchParams({
    client_id: env.INSTAGRAM_APP_ID || '', client_secret: env.INSTAGRAM_APP_SECRET || '',
    grant_type: 'authorization_code', redirect_uri: redirectUri, code,
  });
  const r1 = await http(env)('https://api.instagram.com/oauth/access_token', { method: 'POST', body: form });
  const short = await r1.json().catch(() => ({}));
  if (!r1.ok || !short.access_token) throw new Error(short?.error_message || 'Could not connect Instagram');
  const r2 = await http(env)(`https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=${encodeURIComponent(env.INSTAGRAM_APP_SECRET || '')}&access_token=${encodeURIComponent(short.access_token)}`);
  const long = await r2.json().catch(() => ({}));
  const token = long.access_token || short.access_token;
  const v = graphVersion(env);
  const r3 = await http(env)(`https://graph.instagram.com/${v}/me?fields=user_id,username&access_token=${encodeURIComponent(token)}`);
  const me = await r3.json().catch(() => ({}));
  const igId = String(me.user_id || short.user_id || '');
  if (!igId) throw new Error('Could not read the Instagram account');
  await http(env)(`https://graph.instagram.com/${v}/me/subscribed_apps?subscribed_fields=messages&access_token=${encodeURIComponent(token)}`, { method: 'POST' });
  return { access_token: token, external_id: igId, display: me.username ? '@' + me.username : '' };
}

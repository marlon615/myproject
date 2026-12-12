// WhatsApp Business and Instagram: webhook checks, AI replies through the Meta API, echoes, and the connection screens' API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { makeEnv, call, signup, setWorker } from './helpers.js';

const META_SECRET = 'meta-app-secret-for-tests';
const IG_SECRET = 'instagram-app-secret-for-tests';
const WA_NUMBER_ID = '109000000000001';
const IG_ACCOUNT_ID = '17841400000000001';

/** A fake Meta API that records every call and answers like Graph does. */
function fakeMeta() {
  const calls = [];
  let n = 0;
  const fn = async (url, init = {}) => {
    const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ url: String(url), method: init.method || 'GET', body, auth: init.headers?.authorization });
    const u = String(url);
    const ok = (data) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    if (u.includes('graph.facebook.com') && u.endsWith('/messages')) return ok({ messages: [{ id: `wamid.out${++n}` }] });
    if (u.includes('graph.instagram.com') && u.endsWith('/messages')) return ok({ recipient_id: body.recipient.id, message_id: `mid.out${++n}` });
    if (u.includes('/oauth/access_token?client_id=')) return ok({ access_token: 'wa-business-token' });
    if (u.includes('/subscribed_apps')) return ok({ success: true });
    if (u.includes('/message_templates')) return ok({ id: 'tmpl1', status: 'PENDING', category: 'UTILITY' });
    if (u.includes(`/${WA_NUMBER_ID}?fields=`)) return ok({ display_phone_number: '+1 876-555-0100', verified_name: 'Sharp Cuts' });
    if (u === 'https://api.instagram.com/oauth/access_token') return ok({ access_token: 'ig-short', user_id: IG_ACCOUNT_ID });
    if (u.includes('ig_exchange_token')) return ok({ access_token: 'ig-long' });
    if (u.includes('/me?fields=user_id,username')) return ok({ user_id: IG_ACCOUNT_ID, username: 'sharpcuts' });
    return new Response('{"error":{"message":"unexpected call"}}', { status: 400 });
  };
  fn.calls = calls;
  fn.sends = () => calls.filter((c) => c.url.endsWith('/messages'));
  return fn;
}

function sign(secret, raw) {
  return 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
}

async function post(env, payload, secret = META_SECRET) {
  const raw = JSON.stringify(payload);
  return call(env, 'POST', '/webhooks/meta', { body: raw, headers: { 'x-hub-signature-256': sign(secret, raw) } });
}

function waMessage(from, text, id, name = 'Client') {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba1', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { phone_number_id: WA_NUMBER_ID, display_phone_number: '18765550100' },
      contacts: [{ wa_id: from, profile: { name } }],
      messages: [{ from, id, timestamp: '1765717200', type: 'text', text: { body: text } }],
    } }] }],
  };
}

function waEcho(to, id) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba1', changes: [{ field: 'smb_message_echoes', value: {
      messaging_product: 'whatsapp', metadata: { phone_number_id: WA_NUMBER_ID },
      message_echoes: [{ from: '18765550100', to, id, timestamp: '1765717200', type: 'text', text: { body: 'hey, call you later' } }],
    } }] }],
  };
}

function igMessage(sender, text, mid, echo = false) {
  return {
    object: 'instagram',
    entry: [{ id: IG_ACCOUNT_ID, time: 1765717200, messaging: [echo
      ? { sender: { id: IG_ACCOUNT_ID }, recipient: { id: sender }, timestamp: 1765717200, message: { mid, text, is_echo: true } }
      : { sender: { id: sender }, recipient: { id: IG_ACCOUNT_ID }, timestamp: 1765717200, message: { mid, text } }] }],
  };
}

async function scene({ instagram = false } = {}) {
  const meta = fakeMeta();
  const env = makeEnv({ META_APP_SECRET: META_SECRET, INSTAGRAM_APP_SECRET: IG_SECRET, META_VERIFY_TOKEN: 'verify-me-123', __fetch: meta });
  const { client, worker } = await signup(env);
  setWorker(env, worker.id, { ai_enabled: 1 });
  env.DB.raw.prepare(`INSERT INTO channels (worker_id, kind, external_id, display, access_token, status, connected_at) VALUES (?, 'whatsapp', ?, '+1 876-555-0100', 'wa-token', 'connected', ?)`)
    .run(worker.id, WA_NUMBER_ID, env.__now);
  if (instagram) {
    env.DB.raw.prepare(`INSERT INTO channels (worker_id, kind, external_id, display, access_token, status, connected_at) VALUES (?, 'instagram', ?, '@sharpcuts', 'ig-token', 'connected', ?)`)
      .run(worker.id, IG_ACCOUNT_ID, env.__now);
  }
  return { env, meta, client, worker };
}

const logRows = (env, dir) => env.DB.raw.prepare('SELECT * FROM message_log WHERE direction = ? ORDER BY created_at').all(dir);

test('Meta webhook verification: right token gets the challenge back, wrong token is refused', async () => {
  const { env } = await scene();
  const ok = await call(env, 'GET', '/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify-me-123&hub.challenge=4242');
  assert.equal(ok.status, 200);
  assert.equal(ok.data, '4242');
  const no = await call(env, 'GET', '/webhooks/meta?hub.mode=subscribe&hub.verify_token=guess&hub.challenge=4242');
  assert.equal(no.status, 403);
});

test('a webhook without a valid Meta signature is refused and nothing is sent', async () => {
  const { env, meta } = await scene();
  const raw = JSON.stringify(waMessage('18765551234', 'book a cut tomorrow', 'wamid.in1'));
  const none = await call(env, 'POST', '/webhooks/meta', { body: raw });
  assert.equal(none.status, 401);
  const forged = await call(env, 'POST', '/webhooks/meta', { body: raw, headers: { 'x-hub-signature-256': sign('wrong-secret', raw) } });
  assert.equal(forged.status, 401);
  assert.equal(meta.sends().length, 0);
  assert.equal(logRows(env, 'in').length, 0);
});

test('WhatsApp booking message: the AI replies through the WhatsApp Cloud API from the worker\'s own number', async () => {
  const { env, meta } = await scene();
  const r = await post(env, waMessage('18765551234', 'Hi can I get a haircut tomorrow at 3pm?', 'wamid.in1', 'Andre'));
  assert.equal(r.status, 200);
  const sends = meta.sends();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].url, `https://graph.facebook.com/v23.0/${WA_NUMBER_ID}/messages`);
  assert.equal(sends[0].auth, 'Bearer wa-token');
  assert.equal(sends[0].body.messaging_product, 'whatsapp');
  assert.equal(sends[0].body.to, '18765551234');
  assert.match(sends[0].body.text.body, /3:00 PM/);
  const out = logRows(env, 'out');
  assert.equal(out.length, 1);
  assert.equal(out[0].external_id, 'wamid.out1');
});

test('the AI books straight into a free slot and the booking lands in the worker\'s app', async () => {
  const { env, meta, client } = await scene();
  await post(env, waMessage('18765551234', 'haircut tomorrow 3pm', 'wamid.a', 'Andre'));
  let last = meta.sends().at(-1).body.text.body;
  if (!/booked|confirmed|see you/i.test(last)) {
    await post(env, waMessage('18765551234', 'yes', 'wamid.b', 'Andre'));
    last = meta.sends().at(-1).body.text.body;
  }
  assert.match(last, /booked|confirmed|see you/i);
  const list = await call(env, 'GET', '/api/appointments?date=2026-12-15', { client });
  assert.equal(list.status, 200);
  const appt = list.data.appointments.find((a) => a.start_min === 900);
  assert.ok(appt, 'appointment at 3pm tomorrow');
  assert.equal(appt.source, 'ai_whatsapp');
});

test('Meta sending the same message twice gets only one reply', async () => {
  const { env, meta } = await scene();
  const p = waMessage('18765551234', 'any time for a cut tomorrow?', 'wamid.dup');
  await post(env, p);
  await post(env, p);
  assert.equal(meta.sends().length, 1);
  assert.equal(logRows(env, 'in').length, 1);
});

test('when the worker types a reply in their own WhatsApp Business app, the AI steps back for that chat', async () => {
  const { env, meta } = await scene();
  await post(env, waEcho('18765551234', 'wamid.worker1'));
  const convo = env.DB.raw.prepare('SELECT * FROM conversations WHERE contact_id = ?').get('18765551234');
  assert.ok(convo.human_until > env.__now);
  await post(env, waMessage('18765551234', 'book me a cut tomorrow', 'wamid.in2'));
  assert.equal(meta.sends().length, 0);
});

test('the echo of the AI\'s own reply does not pause the AI', async () => {
  const { env, meta } = await scene();
  await post(env, waMessage('18765551234', 'any time for a cut tomorrow?', 'wamid.in1'));
  assert.equal(meta.sends().length, 1);
  await post(env, waEcho('18765551234', 'wamid.out1'));
  const convo = env.DB.raw.prepare('SELECT * FROM conversations WHERE contact_id = ?').get('18765551234');
  assert.ok(!(convo.human_until > env.__now));
  // Instagram-style: an echo with an unknown id seconds after our reply also counts as ours.
  await post(env, waEcho('18765551234', 'wamid.unknown'));
  const again = env.DB.raw.prepare('SELECT * FROM conversations WHERE contact_id = ?').get('18765551234');
  assert.ok(!(again.human_until > env.__now));
});

test('partner, friend and family never get an AI reply, and nor does anything that is not about booking', async () => {
  const { env, meta, client } = await scene();
  const add = await call(env, 'POST', '/api/ai/personal', { client, body: { name: 'Bae', phone: '876-555-7777', relation: 'partner' } });
  assert.equal(add.status, 201);
  await post(env, waMessage('18765557777', 'babe can you book me a cut tomorrow lol', 'wamid.p1'));
  assert.equal(meta.sends().length, 0);
  await post(env, waMessage('18765559999', 'what do you think about the football last night?', 'wamid.x1'));
  assert.equal(meta.sends().length, 0);
});

test('Instagram DM: the AI replies through the Instagram API; worker replies in Instagram pause it', async () => {
  const { env, meta } = await scene({ instagram: true });
  await post(env, igMessage('9900112233', 'hey do you have anything for a cut tomorrow?', 'mid.in1'), IG_SECRET);
  const sends = meta.sends();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].url, `https://graph.instagram.com/v23.0/${IG_ACCOUNT_ID}/messages`);
  assert.equal(sends[0].auth, 'Bearer ig-token');
  assert.equal(sends[0].body.recipient.id, '9900112233');
  // The worker answers someone else by hand in Instagram.
  await post(env, igMessage('5500', 'sure thing', 'mid.worker', true), IG_SECRET);
  await post(env, igMessage('5500', 'book a cut tomorrow', 'mid.in2'), IG_SECRET);
  assert.equal(meta.sends().length, 1);
});

test('messages to an account nobody connected, or with the AI switched off, are ignored', async () => {
  const { env, meta, worker } = await scene();
  const p = waMessage('18765551234', 'book a cut tomorrow', 'wamid.z');
  p.entry[0].changes[0].value.metadata.phone_number_id = '999';
  assert.equal((await post(env, p)).status, 200);
  assert.equal(meta.sends().length, 0);
  setWorker(env, worker.id, { ai_enabled: 0 });
  await post(env, waMessage('18765551234', 'book a cut tomorrow', 'wamid.z2'));
  assert.equal(meta.sends().length, 0);
});

test('an unpaid account stops AI replies', async () => {
  const { env, meta, worker } = await scene();
  setWorker(env, worker.id, { trial_ends: '2026-11-01', paid_until: null });
  await post(env, waMessage('18765551234', 'book a cut tomorrow', 'wamid.u1'));
  assert.equal(meta.sends().length, 0);
});

test('AI inbox: the worker sees chats, pauses one, and marks someone as family', async () => {
  const { env, meta, client } = await scene();
  await post(env, waMessage('18765551234', 'any time for a cut tomorrow?', 'wamid.c1', 'Cousin Ray'));
  const list = await call(env, 'GET', '/api/ai/conversations', { client });
  assert.equal(list.status, 200);
  assert.equal(list.data.conversations.length, 1);
  const convo = list.data.conversations[0];
  const msgs = await call(env, 'GET', `/api/ai/conversations/${convo.id}/messages`, { client });
  assert.deepEqual(msgs.data.messages.map((m) => m.direction), ['in', 'out']);

  const paused = await call(env, 'PATCH', `/api/ai/conversations/${convo.id}`, { client, body: { ai_paused: true } });
  assert.equal(paused.data.conversation.ai_paused, 1);
  await post(env, waMessage('18765551234', 'book a cut tomorrow 3pm', 'wamid.c2'));
  assert.equal(meta.sends().length, 1);

  await call(env, 'PATCH', `/api/ai/conversations/${convo.id}`, { client, body: { ai_paused: false, relation: 'family' } });
  await post(env, waMessage('18765551234', 'book a cut tomorrow 3pm', 'wamid.c3'));
  assert.equal(meta.sends().length, 1);
  const clients = await call(env, 'GET', '/api/clients?relation=family', { client });
  assert.equal(clients.data.clients.length, 1);
});

test('connection screens: WhatsApp Embedded Signup and Instagram Login connect the worker\'s own accounts', async () => {
  const meta = fakeMeta();
  const env = makeEnv({ __fetch: meta });
  const { client } = await signup(env);

  // Not set up yet: the app says so instead of failing.
  let ch = await call(env, 'GET', '/api/channels', { client });
  assert.equal(ch.data.setup.whatsapp_ready, false);
  assert.equal(ch.data.setup.webhook_url, 'https://fullchair.test/webhooks/meta');
  assert.equal((await call(env, 'POST', '/api/channels/instagram/start', { client })).status, 503);
  assert.equal((await call(env, 'POST', '/api/channels/whatsapp', { client, body: { code: 'x', phone_number_id: '1', waba_id: '2' } })).status, 503);

  Object.assign(env, { META_APP_ID: '111', META_APP_SECRET: META_SECRET, META_CONFIG_ID: '222', INSTAGRAM_APP_ID: '333', INSTAGRAM_APP_SECRET: IG_SECRET });
  ch = await call(env, 'GET', '/api/channels', { client });
  assert.equal(ch.data.setup.whatsapp_ready, true);
  assert.equal(ch.data.setup.meta_config_id, '222');

  const wa = await call(env, 'POST', '/api/channels/whatsapp', { client, body: { code: 'fb-code', phone_number_id: WA_NUMBER_ID, waba_id: '555' } });
  assert.equal(wa.status, 200);
  assert.equal(wa.data.display, '+1 876-555-0100');
  assert.ok(meta.calls.some((c) => c.url.endsWith('/555/subscribed_apps') && c.method === 'POST'));
  // The reminder template is created on the worker's own WhatsApp Business Account, with the 4 fields reminders send.
  const tmpls = meta.calls.filter((c) => c.url.endsWith('/555/message_templates'));
  const tmpl = tmpls.find((c) => c.body.name === 'appointment_reminder');
  assert.ok(tmpl, 'reminder template requested');
  assert.equal(tmpl.body.category, 'UTILITY');
  assert.match(tmpl.body.components[0].text, /\{\{1\}\}.*\{\{2\}\}.*\{\{3\}\}.*\{\{4\}\}/);
  assert.equal(tmpl.auth, 'Bearer wa-business-token');
  // And the receipt template, with the 6 fields receipts send.
  const rec = tmpls.find((c) => c.body.name === 'visit_receipt');
  assert.ok(rec, 'receipt template requested');
  assert.equal(rec.body.category, 'UTILITY');
  assert.match(rec.body.components[0].text, /\{\{1\}\}.*\{\{2\}\}.*\{\{3\}\}.*\{\{4\}\}.*\{\{5\}\}.*\{\{6\}\}/);
  assert.equal(rec.body.components[0].example.body_text[0].length, 6);

  const start = await call(env, 'POST', '/api/channels/instagram/start', { client });
  const authUrl = new URL(start.data.url);
  assert.equal(authUrl.origin, 'https://www.instagram.com');
  assert.match(authUrl.searchParams.get('scope'), /instagram_business_manage_messages/);
  const state = authUrl.searchParams.get('state');
  const cb = await call(env, 'GET', `/connect/instagram/callback?code=ig-code%23_&state=${state}`);
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get('location'), 'https://fullchair.test/app#/ai?connected=instagram');
  // The same state can't be used twice.
  const replay = await call(env, 'GET', `/connect/instagram/callback?code=ig-code&state=${state}`);
  assert.match(replay.headers.get('location'), /error=expired/);

  ch = await call(env, 'GET', '/api/channels', { client });
  assert.deepEqual(ch.data.channels.map((c) => c.kind).sort(), ['instagram', 'whatsapp']);
  assert.equal(ch.data.channels.find((c) => c.kind === 'instagram').display, '@sharpcuts');
  assert.ok(!JSON.stringify(ch.data).includes('wa-business-token'), 'tokens never go to the browser');

  // Another worker can't take over the same WhatsApp number.
  const other = await signup(env);
  const taken = await call(env, 'POST', '/api/channels/whatsapp', { client: other.client, body: { code: 'fb-code', phone_number_id: WA_NUMBER_ID, waba_id: '555' } });
  assert.equal(taken.status, 409);

  assert.equal((await call(env, 'DELETE', '/api/channels/instagram', { client })).status, 200);
  ch = await call(env, 'GET', '/api/channels', { client });
  assert.deepEqual(ch.data.channels.map((c) => c.kind), ['whatsapp']);
});

test('the reminder template is best effort: an existing or refused template never blocks connecting', async () => {
  const { createReminderTemplate } = await import('../src/messaging/meta.js');
  const reply = (msg) => async () => new Response(JSON.stringify({ error: { message: msg } }), { status: 400 });
  assert.equal(await createReminderTemplate({ __fetch: reply('Template name already exists for this language') }, 't', '9'), 'exists');
  assert.equal(await createReminderTemplate({ __fetch: reply('Permission denied') }, 't', '9'), 'failed');
  assert.equal(await createReminderTemplate({ __fetch: async () => { throw new Error('network down'); } }, 't', '9'), 'failed');
});

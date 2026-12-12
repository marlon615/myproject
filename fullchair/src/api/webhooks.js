// Meta webhooks for WhatsApp Business and Instagram messages.
// The reply work runs after we answer Meta (ctx.waitUntil), because Meta wants a fast 200.
import { handleMessage, noteHumanReply } from '../ai/agent.js';
import { parseWebhook, sendText, verifyMetaSignature } from '../messaging/meta.js';
import { nowMs, randomId, timingSafeEqual } from '../lib/util.js';

export async function verify(ctx) {
  const { env, url } = ctx;
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token') || '';
  const challenge = url.searchParams.get('hub.challenge') || '';
  if (mode === 'subscribe' && env.META_VERIFY_TOKEN && timingSafeEqual(token, env.META_VERIFY_TOKEN)) {
    return new Response(challenge, { headers: { 'content-type': 'text/plain' } });
  }
  return new Response('Forbidden', { status: 403 });
}

export async function receive(ctx) {
  const { env, request } = ctx;
  const raw = await request.text();
  const sig = request.headers.get('x-hub-signature-256');
  const ok = (await verifyMetaSignature(env.META_APP_SECRET, raw, sig)) || (await verifyMetaSignature(env.INSTAGRAM_APP_SECRET, raw, sig));
  if (!ok) return new Response('Bad signature', { status: 401 });
  let payload;
  try { payload = JSON.parse(raw); } catch { return new Response('Bad JSON', { status: 400 }); }
  const events = parseWebhook(payload);
  // Links in AI replies need the full address. If APP_URL is not set yet, use the address Meta called.
  const work = processEvents(env.APP_URL ? env : { ...env, APP_URL: new URL(request.url).origin }, events);
  if (ctx.exec?.waitUntil) ctx.exec.waitUntil(work);
  else await work;
  return new Response('OK');
}

async function log(env, row) {
  const r = await env.DB.prepare(`INSERT OR IGNORE INTO message_log (id, worker_id, channel, contact_id, direction, body, external_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(randomId(), row.worker_id, row.channel, row.contact_id, row.direction, (row.body || '').slice(0, 1000), row.external_id || null, nowMs(env)).run();
  return r.meta.changes > 0;
}

export async function processEvents(env, events) {
  const results = [];
  for (const ev of events) {
    try {
      results.push(await processEvent(env, ev));
    } catch (e) {
      console.error('webhook event failed', ev.channel, e.message);
      results.push({ outcome: 'error', error: e.message });
    }
  }
  return results;
}

async function processEvent(env, ev) {
  if (!ev.account_id || !ev.contact_id) return { outcome: 'ignored' };
  const channel = await env.DB.prepare(`SELECT * FROM channels WHERE kind = ? AND external_id = ? AND status = 'connected'`).bind(ev.channel, String(ev.account_id)).first();
  if (!channel) return { outcome: 'unknown_account' };
  const worker = await env.DB.prepare('SELECT * FROM workers WHERE id = ?').bind(channel.worker_id).first();
  if (!worker) return { outcome: 'unknown_account' };
  const base = { worker_id: worker.id, channel: ev.channel, contact_id: String(ev.contact_id) };

  if (ev.kind === 'echo') {
    // Our own sent messages come back as echoes too. Only a message the worker typed pauses the AI.
    const ours = ev.message_id && (await env.DB.prepare(`SELECT 1 FROM message_log WHERE channel = ? AND direction = 'out' AND external_id = ?`).bind(ev.channel, ev.message_id).first());
    if (ours) return { outcome: 'own_echo' };
    // Instagram can send the echo of our reply before we have saved its id: a reply we sent seconds ago counts as ours.
    const recent = await env.DB.prepare(`SELECT 1 FROM message_log WHERE worker_id = ? AND channel = ? AND contact_id = ? AND direction = 'out' AND created_at >= ?`)
      .bind(worker.id, ev.channel, base.contact_id, nowMs(env) - 20000).first();
    if (recent) return { outcome: 'own_echo' };
    if (!(await log(env, { ...base, direction: 'echo', external_id: ev.message_id }))) return { outcome: 'duplicate' };
    await noteHumanReply(env, worker, ev.channel, base.contact_id);
    return { outcome: 'worker_replied' };
  }

  // Meta can deliver the same message twice: the unique message id stops a double reply.
  if (!(await log(env, { ...base, direction: 'in', body: ev.text || '', external_id: ev.message_id }))) return { outcome: 'duplicate' };
  const res = await handleMessage(env, worker, { channel: ev.channel, contactId: base.contact_id, contactName: ev.contact_name || '', text: ev.text });
  if (!res.reply) return res;
  const sentId = await sendText(env, channel, base.contact_id, res.reply);
  await log(env, { ...base, direction: 'out', body: res.reply, external_id: sentId });
  return { ...res, sent_id: sentId };
}

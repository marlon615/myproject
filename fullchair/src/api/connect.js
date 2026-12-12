// Connecting WhatsApp Business and Instagram, and the AI replies inbox.
import { connectInstagram, connectWhatsAppEmbedded, graphVersion, instagramAuthUrl } from '../messaging/meta.js';
import { PERSONAL } from '../ai/agent.js';
import { aiReady } from '../lib/features.js';
import { HttpError, bad, notFound, json, readJson, str, bool, nowMs, randomId, randomToken, normalizePhone } from '../lib/util.js';

function setup(env, baseUrl) {
  return {
    whatsapp_ready: !!(env.META_APP_ID && env.META_APP_SECRET && env.META_CONFIG_ID),
    instagram_ready: !!(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET),
    ai_reader: env.ANTHROPIC_API_KEY ? 'claude' : 'rules',
    ai_ready: aiReady(env),
    meta_app_id: env.META_APP_ID || null,
    meta_config_id: env.META_CONFIG_ID || null,
    graph_version: graphVersion(env),
    webhook_url: `${baseUrl}/webhooks/meta`,
    instagram_redirect: `${baseUrl}/connect/instagram/callback`,
  };
}

export async function listChannels(ctx) {
  const { results } = await ctx.env.DB.prepare('SELECT kind, display, status, connected_at FROM channels WHERE worker_id = ?').bind(ctx.worker.id).all();
  return json({ channels: results, setup: setup(ctx.env, ctx.baseUrl), ai_enabled: !!ctx.worker.ai_enabled });
}

async function saveChannel(env, workerId, { kind, external_id, display, waba_id = null, access_token }) {
  const taken = await env.DB.prepare('SELECT worker_id FROM channels WHERE kind = ? AND external_id = ?').bind(kind, external_id).first();
  if (taken && taken.worker_id !== workerId) throw new HttpError(409, 'This account is already connected to another FullChair account.', 'channel_taken');
  await env.DB.prepare(`INSERT INTO channels (worker_id, kind, external_id, display, waba_id, access_token, status, connected_at) VALUES (?, ?, ?, ?, ?, ?, 'connected', ?)
    ON CONFLICT(worker_id, kind) DO UPDATE SET external_id = excluded.external_id, display = excluded.display, waba_id = excluded.waba_id,
      access_token = excluded.access_token, status = 'connected', connected_at = excluded.connected_at`)
    .bind(workerId, kind, external_id, display || '', waba_id, access_token, nowMs(env)).run();
}

/** WhatsApp Embedded Signup finished in the browser: the page sends the code and the ids Meta gave it. */
export async function connectWhatsApp(ctx) {
  const { env, worker } = ctx;
  if (!env.META_APP_ID || !env.META_APP_SECRET) throw new HttpError(503, 'WhatsApp connection is not switched on yet.', 'not_configured');
  const b = await readJson(ctx.request);
  const code = str(b.code, { field: 'code', required: true, max: 2000 });
  const phone_number_id = str(b.phone_number_id, { field: 'phone_number_id', required: true, max: 40 });
  const waba_id = str(b.waba_id, { field: 'waba_id', required: true, max: 40 });
  if (!/^\d+$/.test(phone_number_id) || !/^\d+$/.test(waba_id)) throw bad('Invalid WhatsApp account ids');
  let r;
  try {
    r = await connectWhatsAppEmbedded(env, { code, phone_number_id, waba_id });
  } catch (e) {
    throw new HttpError(502, `WhatsApp did not connect: ${e.message}`, 'meta_error');
  }
  await saveChannel(env, worker.id, { kind: 'whatsapp', external_id: phone_number_id, waba_id, display: r.display || r.verified_name, access_token: r.access_token });
  return json({ ok: true, display: r.display });
}

export async function instagramStart(ctx) {
  const { env, worker, baseUrl } = ctx;
  if (!env.INSTAGRAM_APP_ID || !env.INSTAGRAM_APP_SECRET) throw new HttpError(503, 'Instagram connection is not switched on yet.', 'not_configured');
  const state = randomToken(16);
  await env.DB.prepare('INSERT INTO oauth_states (state, worker_id, kind, expires_at) VALUES (?, ?, ?, ?)').bind(state, worker.id, 'instagram', nowMs(env) + 15 * 60000).run();
  return json({ url: instagramAuthUrl(env, `${baseUrl}/connect/instagram/callback`, state) });
}

/** Browser comes back here from Instagram. Not an API call: it ends with a redirect into the app. */
export async function instagramCallback(ctx) {
  const { env, url, baseUrl } = ctx;
  const back = (q) => Response.redirect(`${baseUrl}/app#/ai?${q}`, 302);
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code');
  const row = state ? await env.DB.prepare('SELECT * FROM oauth_states WHERE state = ? AND kind = ?').bind(state, 'instagram').first() : null;
  if (row) await env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();
  if (!row || row.expires_at < nowMs(env)) return back('error=expired');
  if (!code) return back('error=cancelled');
  try {
    const r = await connectInstagram(env, { code: code.replace(/#_$/, ''), redirectUri: `${baseUrl}/connect/instagram/callback` });
    await saveChannel(env, row.worker_id, { kind: 'instagram', external_id: r.external_id, display: r.display, access_token: r.access_token });
    return back('connected=instagram');
  } catch (e) {
    return back(e.code === 'channel_taken' ? 'error=taken' : 'error=failed');
  }
}

export async function disconnect(ctx) {
  const kind = ctx.params.kind;
  if (!['whatsapp', 'instagram'].includes(kind)) throw notFound();
  await ctx.env.DB.prepare('DELETE FROM channels WHERE worker_id = ? AND kind = ?').bind(ctx.worker.id, kind).run();
  return json({ ok: true });
}

// ---------- AI inbox ----------
export async function conversations(ctx) {
  const { env, worker } = ctx;
  const { results } = await env.DB.prepare(`SELECT v.id, v.channel, v.contact_id, v.contact_name, v.client_id, v.human_until, v.ai_paused, v.last_message, v.last_outcome, v.updated_at,
      c.name AS client_name, c.relation
    FROM conversations v LEFT JOIN clients c ON c.id = v.client_id
    WHERE v.worker_id = ? ORDER BY v.updated_at DESC LIMIT 100`).bind(worker.id).all();
  const now = nowMs(env);
  const booked = await env.DB.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE worker_id = ? AND source IN ('ai_whatsapp','ai_instagram') AND created_at >= ?`).bind(worker.id, now - 30 * 86400000).first();
  return json({
    conversations: results.map((r) => ({ ...r, worker_replying: r.human_until > now })),
    booked_by_ai_30d: booked.n,
  });
}

export async function messages(ctx) {
  const { env, worker, params } = ctx;
  const v = await env.DB.prepare('SELECT * FROM conversations WHERE id = ? AND worker_id = ?').bind(params.id, worker.id).first();
  if (!v) throw notFound('Chat not found');
  const { results } = await env.DB.prepare('SELECT direction, body, created_at FROM message_log WHERE worker_id = ? AND channel = ? AND contact_id = ? ORDER BY created_at DESC LIMIT 50')
    .bind(worker.id, v.channel, v.contact_id).all();
  return json({ messages: results.reverse() });
}

/** Pause the AI for one chat, or mark the person as partner / friend / family / blocked so the AI never answers them. */
export async function updateConversation(ctx) {
  const { env, worker, params } = ctx;
  const b = await readJson(ctx.request);
  const v = await env.DB.prepare('SELECT * FROM conversations WHERE id = ? AND worker_id = ?').bind(params.id, worker.id).first();
  if (!v) throw notFound('Chat not found');
  if ('ai_paused' in b) {
    await env.DB.prepare('UPDATE conversations SET ai_paused = ?, state = ? WHERE id = ?').bind(bool(b.ai_paused) ? 1 : 0, '{}', v.id).run();
  }
  if ('relation' in b) {
    const relation = String(b.relation);
    if (!['client', ...PERSONAL].includes(relation)) throw bad('Unknown type');
    let clientId = v.client_id;
    if (!clientId) {
      const phone = v.channel === 'whatsapp' ? normalizePhone('+' + v.contact_id) : null;
      const found = phone
        ? await env.DB.prepare('SELECT id FROM clients WHERE worker_id = ? AND phone = ?').bind(worker.id, phone).first()
        : await env.DB.prepare('SELECT id FROM clients WHERE worker_id = ? AND instagram_id = ?').bind(worker.id, v.contact_id).first();
      clientId = found?.id;
      if (!clientId) {
        clientId = randomId();
        await env.DB.prepare('INSERT INTO clients (id, worker_id, name, phone, instagram_id, relation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(clientId, worker.id, v.contact_name || 'Contact', phone, v.channel === 'instagram' ? v.contact_id : null, relation, nowMs(env)).run();
      }
      await env.DB.prepare('UPDATE conversations SET client_id = ? WHERE id = ?').bind(clientId, v.id).run();
    }
    await env.DB.prepare('UPDATE clients SET relation = ? WHERE id = ? AND worker_id = ?').bind(relation, clientId, worker.id).run();
    if (relation !== 'client') await env.DB.prepare('UPDATE conversations SET state = ? WHERE id = ?').bind('{}', v.id).run();
  }
  const out = await env.DB.prepare(`SELECT v.*, c.relation FROM conversations v LEFT JOIN clients c ON c.id = v.client_id WHERE v.id = ?`).bind(v.id).first();
  return json({ conversation: out });
}

/** Add a number to the do-not-reply list before they ever message (partner, friend, family). */
export async function addPersonal(ctx) {
  const { env, worker } = ctx;
  const b = await readJson(ctx.request);
  const name = str(b.name, { field: 'Name', required: true, max: 60 });
  const relation = String(b.relation || 'friend');
  if (!PERSONAL.includes(relation)) throw bad('Type must be partner, friend, family or blocked');
  const phone = b.phone ? normalizePhone(b.phone, worker.country) : null;
  const handle = (str(b.instagram_handle, { field: 'Instagram', max: 60 }) || '').replace(/^@/, '') || null;
  if (!phone && !handle) throw bad('Enter a WhatsApp number or Instagram name');
  if (phone) {
    const c = await env.DB.prepare('SELECT id FROM clients WHERE worker_id = ? AND phone = ?').bind(worker.id, phone).first();
    if (c) {
      await env.DB.prepare('UPDATE clients SET relation = ? WHERE id = ?').bind(relation, c.id).run();
      return json({ id: c.id, updated: true });
    }
  }
  const id = randomId();
  await env.DB.prepare('INSERT INTO clients (id, worker_id, name, phone, instagram_handle, relation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, worker.id, name, phone, handle, relation, nowMs(env)).run();
  return json({ id }, 201);
}

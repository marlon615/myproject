// Passwords (PBKDF2-SHA256), sessions (random token, stored hashed) and cookies.
import { HttpError, nowMs, randomToken, sha256Hex, toHex, timingSafeEqual } from './util.js';

const ITERATIONS = 100000; // Cloudflare Workers caps PBKDF2 at 100k iterations.
export const WORKER_COOKIE = 'fc_session';
export const OWNER_COOKIE = 'fc_owner';
const WORKER_TTL = 60 * 24 * 3600 * 1000; // 60 days
const OWNER_TTL = 12 * 3600 * 1000; // 12 hours

async function pbkdf2(password, saltHex, iterations) {
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return toHex(bits);
}

export async function hashPassword(password) {
  const salt = randomToken(16);
  return `pbkdf2$${ITERATIONS}$${salt}$${await pbkdf2(password, salt, ITERATIONS)}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, iter, salt, hash] = String(stored).split('$');
  if (scheme !== 'pbkdf2' || !salt || !hash) return false;
  return timingSafeEqual(await pbkdf2(password, salt, Number(iter)), hash);
}

export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (pw.length > 200) throw new HttpError(400, 'Password is too long');
  return pw;
}

export function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function cookie(name, value, maxAgeSec, path = '/') {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`;
}

export async function createSession(env, kind, workerId = null) {
  const token = randomToken(32);
  const now = nowMs(env);
  const ttl = kind === 'owner' ? OWNER_TTL : WORKER_TTL;
  await env.DB.prepare('INSERT INTO sessions (token_hash, kind, worker_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256Hex(token), kind, workerId, now + ttl, now).run();
  return cookie(kind === 'owner' ? OWNER_COOKIE : WORKER_COOKIE, token, Math.floor(ttl / 1000));
}

export async function readSession(env, request, kind) {
  const token = getCookie(request, kind === 'owner' ? OWNER_COOKIE : WORKER_COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ? AND kind = ?').bind(await sha256Hex(token), kind).first();
  if (!row || row.expires_at < nowMs(env)) return null;
  return row;
}

export async function destroySession(env, request, kind) {
  const token = getCookie(request, kind === 'owner' ? OWNER_COOKIE : WORKER_COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  return cookie(kind === 'owner' ? OWNER_COOKIE : WORKER_COOKIE, '', 0);
}

/** Simple fixed-window rate limit stored in D1. Returns true if allowed. */
export async function rateLimit(env, key, limit, windowMs) {
  const now = nowMs(env);
  const row = await env.DB.prepare('SELECT window_start, count FROM rate_limits WHERE key = ?').bind(key).first();
  if (!row || now - row.window_start >= windowMs) {
    await env.DB.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, count = 1')
      .bind(key, now).run();
    return true;
  }
  if (row.count >= limit) return false;
  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return true;
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
}

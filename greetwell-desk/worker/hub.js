// Greetwell Desk's data and live call handling: one Durable Object (SQLite) holding every church, its people, calls,
// messages, prayer requests and bookings. Each church only ever sees its own rows (every query is scoped by church).
import { DurableObject } from "cloudflare:workers";
import { checkPassword, clean, cleanEmail, EXTRA_CALL_CENTS, hashPassword, localDate, monthKey, newId, nowISO, planOf, PLANS, prettyPhone, randomHex, sayTime, sha256, shortTime,
  TERMS_VERSION, usPhone, validZone, wallToUtc, withDefaults, escapeHtml } from "./util.js";
import { looksUrgent, summarize, turn } from "./ai.js";
import { paypal, sendEmail, telnyx } from "./services.js";

const SESSION_DAYS = 30, MAX_CALL_MS = 20 * 60e3, SILENCE_MS = 12000, TICK_MS = 4000;
const LIVE_STATUSES = new Set(["trialing", "active", "past_due"]);
const now = () => Date.now();

export class GreetwellHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    const x = (q) => this.sql.exec(q);
    x(`CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, created TEXT NOT NULL)`);
    x(`CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL)`);
    x(`CREATE TABLE IF NOT EXISTS members (church TEXT NOT NULL, account TEXT NOT NULL, role TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY (church, account))`);
    x(`CREATE TABLE IF NOT EXISTS invites (token TEXT PRIMARY KEY, church TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)`);
    x(`CREATE TABLE IF NOT EXISTS resets (token TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)`);
    x(`CREATE TABLE IF NOT EXISTS throttle (key TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)`);
    x(`CREATE TABLE IF NOT EXISTS churches (id TEXT PRIMARY KEY, settings TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'church', status TEXT NOT NULL DEFAULT 'setup',
      enabled INTEGER NOT NULL DEFAULT 1, trial_end TEXT, phone TEXT UNIQUE, number_status TEXT NOT NULL DEFAULT 'none', number_error TEXT,
      terms_at TEXT, terms_version TEXT, terms_ip TEXT, terms_by TEXT, alerts TEXT NOT NULL DEFAULT '{}', chat_day TEXT, chat_n INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL)`);
    x(`CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, church TEXT NOT NULL, ccid TEXT UNIQUE, session TEXT, from_number TEXT, to_number TEXT, started TEXT NOT NULL, ended TEXT,
      seconds INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'live', summary TEXT, caller_name TEXT, category TEXT, urgent INTEGER NOT NULL DEFAULT 0, urgent_reason TEXT,
      transcript TEXT NOT NULL DEFAULT '[]', history TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT '{}', recording INTEGER NOT NULL DEFAULT 0, notify TEXT, handled INTEGER NOT NULL DEFAULT 0)`);
    x(`CREATE INDEX IF NOT EXISTS calls_church ON calls (church, started)`);
    x(`CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, church TEXT NOT NULL, call TEXT, kind TEXT NOT NULL, name TEXT, phone TEXT, text TEXT NOT NULL, for_whom TEXT,
      share INTEGER NOT NULL DEFAULT 0, urgent INTEGER NOT NULL DEFAULT 0, urgent_reason TEXT, status TEXT NOT NULL DEFAULT 'new', created TEXT NOT NULL)`);
    x(`CREATE INDEX IF NOT EXISTS items_church ON items (church, kind, created)`);
    x(`CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, church TEXT NOT NULL, call TEXT, name TEXT, phone TEXT, reason TEXT, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'booked', created TEXT NOT NULL)`);
    x(`CREATE INDEX IF NOT EXISTS bookings_church ON bookings (church, start_ms)`);
    x(`CREATE TABLE IF NOT EXISTS usage (church TEXT NOT NULL, month TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (church, month))`);
    x(`CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL)`);
    x(`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    // Billing by calls with PayPal (added in version 2; existing data is upgraded in place, nothing is lost).
    const add = (table, col) => { try { x(`ALTER TABLE ${table} ADD COLUMN ${col}`); } catch { /* already there */ } };
    for (const col of ["paypal_sub TEXT", "pending_sub TEXT", "trial_used INTEGER NOT NULL DEFAULT 0", "paid_through TEXT", "billing_error TEXT"]) add("churches", col);
    for (const col of ["extra INTEGER NOT NULL DEFAULT 0", "extra_free INTEGER NOT NULL DEFAULT 0"]) add("usage", col);
    for (const col of ["stripe_customer", "stripe_subscription"]) { try { x(`ALTER TABLE churches DROP COLUMN ${col}`); } catch { /* not there */ } }
    // Churches left "incomplete" by a PayPal checkout that was opened but never approved go back to how they were.
    x(`UPDATE churches SET status = 'setup', pending_sub = COALESCE(pending_sub, paypal_sub), paypal_sub = NULL WHERE status = 'incomplete' AND trial_used = 0`);
    // One row per church per month of extra calls billed through PayPal (never billed twice).
    x(`CREATE TABLE IF NOT EXISTS overages (church TEXT NOT NULL, month TEXT NOT NULL, extra INTEGER NOT NULL, cents INTEGER NOT NULL, status TEXT NOT NULL,
      step TEXT NOT NULL DEFAULT 'new', ref TEXT, error TEXT, updated TEXT NOT NULL, PRIMARY KEY (church, month))`);
  }
  /** Calls are answered for churches on a trial or paid plan, and after cancelling until the paid month ends. */
  isLive(c) { return Boolean(c) && (LIVE_STATUSES.has(c.status) || (c.status === "canceled" && c.paid_through && Date.parse(c.paid_through) > now())); }
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0] || null; }
  all(q, ...a) { return this.sql.exec(q, ...a).toArray(); }
  run(q, ...a) { this.sql.exec(q, ...a); }
  kv(k) { return this.one("SELECT v FROM kv WHERE k = ?", k)?.v ?? null; }
  setKv(k, v) { this.run("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v); }

  // ── Throttling (sign-in attempts, resets) ──────────────────────────────────────────────────────────────────
  throttled(key, max = 6, windowMs = 15 * 60e3) {
    const t = this.one("SELECT n, until FROM throttle WHERE key = ?", key);
    if (t && t.until > now() && t.n >= max) return Math.ceil((t.until - now()) / 1000);
    return 0;
  }
  bump(key, windowMs = 15 * 60e3) {
    const t = this.one("SELECT n, until FROM throttle WHERE key = ?", key);
    if (!t || t.until <= now()) this.run("INSERT OR REPLACE INTO throttle (key, n, until) VALUES (?, 1, ?)", key, now() + windowMs);
    else this.run("UPDATE throttle SET n = n + 1 WHERE key = ?", key);
  }

  // ── Accounts and sessions ──────────────────────────────────────────────────────────────────────────────────
  async #session(accountId) {
    const token = randomHex(32);
    this.run("INSERT INTO sessions (token, account, expires) VALUES (?, ?, ?)", await sha256(token), accountId, now() + SESSION_DAYS * 864e5);
    this.run("DELETE FROM sessions WHERE expires < ?", now());
    return token;
  }
  /** A new church with its first admin. The terms are agreed here, before anything can be used. */
  async signup({ email, password, name, churchName, agree, ip }) {
    const e = cleanEmail(email), n = clean(name, 80), c = clean(churchName, 120);
    if (!e) return { error: "Enter a valid email address." };
    if (!n || !c) return { error: "Enter your name and your church's name." };
    if (typeof password !== "string" || password.length < 10) return { error: "Choose a password of at least 10 characters." };
    if (agree !== true) return { error: "Please read and agree to the terms to continue." };
    if (this.one("SELECT 1 AS x FROM accounts WHERE email = ?", e)) return { error: "An account with that email already exists. Sign in instead." };
    const { salt, hash } = await hashPassword(password);
    const accountId = newId("acc"), churchId = newId("ch"), at = nowISO();
    this.run("INSERT INTO accounts (id, email, name, salt, hash, created) VALUES (?, ?, ?, ?, ?, ?)", accountId, e, n, salt, hash, at);
    this.run(`INSERT INTO churches (id, settings, created, terms_at, terms_version, terms_ip, terms_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      churchId, JSON.stringify(withDefaults({ name: c, notify: { emails: [e], sms: [], urgentSms: [] } })), at, at, TERMS_VERSION, clean(ip, 64), accountId);
    this.run("INSERT INTO members (church, account, role, created) VALUES (?, ?, 'owner', ?)", churchId, accountId, at);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(now() + 3600e3); // starts the daily clean-up
    return { ok: true, token: await this.#session(accountId), churchId };
  }
  async login({ email, password, ip }) {
    const e = cleanEmail(email), key = `login:${e}:${clean(ip, 64)}`;
    const wait = this.throttled(key);
    if (wait) return { error: `Too many tries. Please wait ${Math.ceil(wait / 60)} minutes.` };
    const a = e && this.one("SELECT * FROM accounts WHERE email = ?", e);
    if (!a || !(await checkPassword(String(password || ""), a.salt, a.hash))) { this.bump(key); return { error: "That email and password don't match." }; }
    this.run("DELETE FROM throttle WHERE key = ?", key);
    return { ok: true, token: await this.#session(a.id) };
  }
  async me(token) {
    if (!token) return null;
    const s = this.one("SELECT account, expires FROM sessions WHERE token = ?", await sha256(token));
    if (!s || s.expires < now()) return null;
    if (s.expires - now() < (SESSION_DAYS - 1) * 864e5) this.run("UPDATE sessions SET expires = ? WHERE token = ?", now() + SESSION_DAYS * 864e5, await sha256(token));
    const a = this.one("SELECT id, email, name FROM accounts WHERE id = ?", s.account);
    if (!a) return null;
    const churches = this.all("SELECT m.church AS id, m.role, c.settings FROM members m JOIN churches c ON c.id = m.church WHERE m.account = ? ORDER BY m.created", a.id)
      .map((r) => ({ id: r.id, role: r.role, name: JSON.parse(r.settings).name }));
    return { account: a, churches };
  }
  async logout(token) { if (token) this.run("DELETE FROM sessions WHERE token = ?", await sha256(token)); }
  async requestReset(email) {
    const e = cleanEmail(email);
    if (!e || this.throttled(`reset:${e}`, 3, 60 * 60e3)) return { ok: true };
    this.bump(`reset:${e}`, 60 * 60e3);
    const a = this.one("SELECT id, name FROM accounts WHERE email = ?", e);
    if (!a) return { ok: true }; // (never say whether an email has an account)
    const token = randomHex(24);
    this.run("INSERT INTO resets (token, account, expires) VALUES (?, ?, ?)", await sha256(token), a.id, now() + 60 * 60e3);
    return { ok: true, token, email: e, name: a.name };
  }
  async resetPassword(token, password) {
    if (typeof password !== "string" || password.length < 10) return { error: "Choose a password of at least 10 characters." };
    const r = this.one("SELECT * FROM resets WHERE token = ?", await sha256(String(token || "")));
    if (!r || r.used || r.expires < now()) return { error: "This reset link has expired. Ask for a new one." };
    const { salt, hash } = await hashPassword(password);
    this.run("UPDATE accounts SET salt = ?, hash = ? WHERE id = ?", salt, hash, r.account);
    this.run("UPDATE resets SET used = 1 WHERE token = ?", r.token);
    this.run("DELETE FROM sessions WHERE account = ?", r.account); // signed out everywhere
    return { ok: true, token: await this.#session(r.account) };
  }

  // ── Church access ──────────────────────────────────────────────────────────────────────────────────────────
  role(churchId, accountId) { return this.one("SELECT role FROM members WHERE church = ? AND account = ?", churchId, accountId)?.role || null; }
  #church(id) {
    const c = this.one("SELECT * FROM churches WHERE id = ?", id);
    if (!c) return null;
    return { ...c, settings: withDefaults(JSON.parse(c.settings)), alerts: JSON.parse(c.alerts || "{}") };
  }
  usage(churchId, month = monthKey()) { return this.one("SELECT seconds, calls, extra, extra_free FROM usage WHERE church = ? AND month = ?", churchId, month) || { seconds: 0, calls: 0, extra: 0, extra_free: 0 }; }
  /** This month's calls against the plan: calls, limit, extra calls and what they cost (extra calls during the free trial are free). */
  usageSummary(c, month = monthKey()) {
    const u = this.usage(c.id, month), plan = planOf(this.env, c.plan), charged = Math.max(0, u.extra - u.extra_free);
    const o = this.one("SELECT * FROM overages WHERE church = ? AND month = ?", c.id, month);
    return { month, calls: u.calls, limit: plan.calls, extra: u.extra, extraFree: u.extra_free, extraCharged: charged, extraCents: charged * EXTRA_CALL_CENTS, billing: o ? { status: o.status, error: o.error, cents: o.cents } : null };
  }
  church(churchId) {
    const c = this.#church(churchId);
    if (!c) return null;
    const plan = planOf(this.env, c.plan), usage = this.usageSummary(c);
    const prev = this.usageSummary(c, monthKey(Date.parse(`${monthKey()}-01T00:00:00Z`) - 864e5));
    const open = (kind) => this.one("SELECT COUNT(*) AS n FROM items WHERE church = ? AND kind = ? AND status = 'new'", churchId, kind).n;
    return {
      id: c.id, settings: c.settings, plan: plan.id, planName: plan.name, planPriceCents: plan.priceCents, planCalls: plan.calls, status: c.status, enabled: Boolean(c.enabled), trialEnd: c.trial_end,
      live: this.isLive(c), billing: Boolean(c.paypal_sub), trialUsed: Boolean(c.trial_used), paidThrough: c.paid_through, billingError: c.billing_error, phone: c.phone, phonePretty: prettyPhone(c.phone), numberStatus: c.number_status, numberError: c.number_error,
      termsAt: c.terms_at, termsVersion: c.terms_version, termsCurrent: c.terms_version === TERMS_VERSION,
      usage, lastMonth: prev.calls || prev.billing ? prev : null, extraCallCents: EXTRA_CALL_CENTS,
      counts: { messages: open("message"), prayers: open("prayer"), urgent: this.one("SELECT COUNT(*) AS n FROM items WHERE church = ? AND urgent = 1 AND status = 'new'", churchId).n,
        bookings: this.one("SELECT COUNT(*) AS n FROM bookings WHERE church = ? AND status = 'booked' AND start_ms > ?", churchId, now()).n },
      ready: this.#readiness(c),
    };
  }
  /** What's still missing before the receptionist can answer well. */
  #readiness(c) {
    const s = c.settings, missing = [];
    if (!s.address) missing.push("address");
    if (!s.serviceTimes.length) missing.push("service times");
    if (!s.pastorName) missing.push("pastor's name");
    if (!s.notify.emails.length && !s.notify.sms.length) missing.push("where to send call summaries");
    return { ok: missing.length === 0, missing };
  }
  agreeTerms(churchId, accountId, ip) {
    this.run("UPDATE churches SET terms_at = ?, terms_version = ?, terms_ip = ?, terms_by = ? WHERE id = ?", nowISO(), TERMS_VERSION, clean(ip, 64), accountId, churchId);
    return { ok: true };
  }
  saveSettings(churchId, input) {
    const c = this.#church(churchId);
    if (!c) return { error: "Church not found." };
    const s = input || {}, list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
    const phones = (v) => [...new Set(list(v, 10).map(usPhone).filter(Boolean))];
    const emails = (v) => [...new Set(list(v, 10).map(cleanEmail).filter(Boolean))];
    const hhmm = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v || "") ? v : null);
    const next = withDefaults({
      name: clean(s.name, 120) || c.settings.name, pastorName: clean(s.pastorName, 80), pastorTitle: clean(s.pastorTitle, 40) || "Pastor", denomination: clean(s.denomination, 80),
      address: clean(s.address, 300), parking: clean(s.parking, 500, { multiline: true }), officePhone: usPhone(s.officePhone) ? prettyPhone(usPhone(s.officePhone)) : clean(s.officePhone, 40),
      website: clean(s.website, 200), email: cleanEmail(s.email),
      serviceTimes: list(s.serviceTimes, 20).map((t) => ({ day: clean(t?.day, 30), time: clean(t?.time, 30), label: clean(t?.label, 80) })).filter((t) => t.day || t.time),
      events: list(s.events, 40).map((e) => ({ title: clean(e?.title, 120), when: clean(e?.when, 120), details: clean(e?.details, 600, { multiline: true }) })).filter((e) => e.title),
      firstVisit: clean(s.firstVisit, 1500, { multiline: true }), kids: clean(s.kids, 1000, { multiline: true }), accessibility: clean(s.accessibility, 600, { multiline: true }),
      giving: clean(s.giving, 600, { multiline: true }),
      faqs: list(s.faqs, 60).map((f) => ({ q: clean(f?.q, 300), a: clean(f?.a, 1500, { multiline: true }) })).filter((f) => f.q && f.a),
      extraInfo: clean(s.extraInfo, 3000, { multiline: true }), greeting: clean(s.greeting, 400),
      timezone: validZone(s.timezone) ? s.timezone : c.settings.timezone,
      notify: { emails: emails(s.notify?.emails), sms: phones(s.notify?.sms), urgentSms: phones(s.notify?.urgentSms) },
      booking: { enabled: Boolean(s.booking?.enabled), lengthMin: [15, 20, 30, 45, 60].includes(Number(s.booking?.lengthMin)) ? Number(s.booking.lengthMin) : 30,
        leadHours: Math.min(168, Math.max(0, Number(s.booking?.leadHours) || 0)), daysAhead: Math.min(60, Math.max(1, Number(s.booking?.daysAhead) || 14)), location: clean(s.booking?.location, 200),
        hours: list(s.booking?.hours, 21).map((h) => ({ day: Number(h?.day), start: hhmm(h?.start), end: hhmm(h?.end) })).filter((h) => h.day >= 0 && h.day <= 6 && h.start && h.end && h.start < h.end) },
      voice: ["AWS.Polly.Joanna-Neural", "AWS.Polly.Matthew-Neural", "AWS.Polly.Ruth-Neural", "AWS.Polly.Stephen-Neural", "AWS.Polly.Danielle-Neural", "AWS.Polly.Gregory-Neural"].includes(s.voice) ? s.voice : c.settings.voice,
      retentionDays: [30, 90, 180, 365, 730].includes(Number(s.retentionDays)) ? Number(s.retentionDays) : 365,
      areaCode: /^[2-9]\d{2}$/.test(s.areaCode || "") ? s.areaCode : "",
    });
    this.run("UPDATE churches SET settings = ? WHERE id = ?", JSON.stringify(next), churchId);
    return { ok: true, church: this.church(churchId) };
  }

  // ── Team ───────────────────────────────────────────────────────────────────────────────────────────────────
  team(churchId) {
    return { members: this.all("SELECT a.id, a.name, a.email, m.role, m.created FROM members m JOIN accounts a ON a.id = m.account WHERE m.church = ? ORDER BY m.created", churchId),
      invites: this.all("SELECT email, role, expires FROM invites WHERE church = ? AND used = 0 AND expires > ?", churchId, now()) };
  }
  async invite(churchId, email, role) {
    const e = cleanEmail(email);
    if (!e) return { error: "Enter a valid email address." };
    if (this.one("SELECT 1 AS x FROM members m JOIN accounts a ON a.id = m.account WHERE m.church = ? AND a.email = ?", churchId, e)) return { error: "That person is already on your team." };
    const token = randomHex(24);
    this.run("INSERT INTO invites (token, church, email, role, expires) VALUES (?, ?, ?, ?, ?)", await sha256(token), churchId, e, role === "admin" ? "admin" : "staff", now() + 7 * 864e5);
    return { ok: true, token, email: e };
  }
  async inviteInfo(token) {
    const i = this.one("SELECT * FROM invites WHERE token = ?", await sha256(String(token || "")));
    if (!i || i.used || i.expires < now()) return { error: "This invitation has expired. Ask for a new one." };
    return { ok: true, email: i.email, church: this.#church(i.church)?.settings.name || "", hasAccount: Boolean(this.one("SELECT 1 AS x FROM accounts WHERE email = ?", i.email)) };
  }
  async acceptInvite(token, { name, password }) {
    const i = this.one("SELECT * FROM invites WHERE token = ?", await sha256(String(token || "")));
    if (!i || i.used || i.expires < now()) return { error: "This invitation has expired. Ask for a new one." };
    let a = this.one("SELECT * FROM accounts WHERE email = ?", i.email);
    if (a) { if (!(await checkPassword(String(password || ""), a.salt, a.hash))) return { error: "That password doesn't match your Greetwell Desk account." }; }
    else {
      if (!clean(name, 80)) return { error: "Enter your name." };
      if (typeof password !== "string" || password.length < 10) return { error: "Choose a password of at least 10 characters." };
      const { salt, hash } = await hashPassword(password);
      a = { id: newId("acc") };
      this.run("INSERT INTO accounts (id, email, name, salt, hash, created) VALUES (?, ?, ?, ?, ?, ?)", a.id, i.email, clean(name, 80), salt, hash, nowISO());
    }
    this.run("INSERT OR IGNORE INTO members (church, account, role, created) VALUES (?, ?, ?, ?)", i.church, a.id, i.role, nowISO());
    this.run("UPDATE invites SET used = 1 WHERE token = ?", i.token);
    return { ok: true, token: await this.#session(a.id), churchId: i.church };
  }
  removeMember(churchId, accountId) {
    const m = this.one("SELECT role FROM members WHERE church = ? AND account = ?", churchId, accountId);
    if (!m) return { error: "Not on this team." };
    if (m.role === "owner") return { error: "The church's owner can't be removed." };
    this.run("DELETE FROM members WHERE church = ? AND account = ?", churchId, accountId);
    return { ok: true };
  }

  // ── Calls, messages, prayer requests, bookings (dashboard) ─────────────────────────────────────────────────
  calls(churchId, { before = null, urgent = false, q = "" } = {}) {
    const cond = ["church = ?"], args = [churchId];
    if (before) { cond.push("started < ?"); args.push(before); }
    if (urgent) cond.push("urgent = 1");
    if (q) { cond.push("(summary LIKE ? OR from_number LIKE ? OR caller_name LIKE ?)"); args.push(`%${q}%`, `%${q.replace(/\D/g, "") || q}%`, `%${q}%`); }
    return this.all(`SELECT id, from_number, started, ended, seconds, status, summary, caller_name, category, urgent, urgent_reason, recording, handled FROM calls WHERE ${cond.join(" AND ")} ORDER BY started DESC LIMIT 50`, ...args)
      .map((r) => ({ ...r, urgent: Boolean(r.urgent), recording: Boolean(r.recording), handled: Boolean(r.handled), fromPretty: prettyPhone(r.from_number) }));
  }
  call(churchId, id) {
    const r = this.one("SELECT * FROM calls WHERE church = ? AND id = ?", churchId, id);
    if (!r) return null;
    const { history, state, ...rest } = r;
    return { ...rest, urgent: Boolean(r.urgent), recording: Boolean(r.recording), handled: Boolean(r.handled), fromPretty: prettyPhone(r.from_number), transcript: JSON.parse(r.transcript || "[]"),
      notify: r.notify ? JSON.parse(r.notify) : null, items: this.all("SELECT * FROM items WHERE church = ? AND call = ?", churchId, id).map((i) => ({ ...i, urgent: Boolean(i.urgent), share: Boolean(i.share), phonePretty: prettyPhone(i.phone) })),
      bookings: this.all("SELECT * FROM bookings WHERE church = ? AND call = ?", churchId, id) };
  }
  markCall(churchId, id, handled) { this.run("UPDATE calls SET handled = ? WHERE church = ? AND id = ?", handled ? 1 : 0, churchId, id); return { ok: true }; }
  items(churchId, kind) {
    return this.all("SELECT i.*, c.from_number FROM items i LEFT JOIN calls c ON c.id = i.call WHERE i.church = ? AND i.kind = ? ORDER BY i.status = 'new' DESC, i.urgent DESC, i.created DESC LIMIT 200", churchId, kind)
      .map((r) => ({ ...r, urgent: Boolean(r.urgent), share: Boolean(r.share), phonePretty: prettyPhone(r.phone) }));
  }
  setItem(churchId, id, status) { if (["new", "done"].includes(status)) this.run("UPDATE items SET status = ? WHERE church = ? AND id = ?", status, churchId, id); return { ok: true }; }
  bookings(churchId) {
    const tz = this.#church(churchId).settings.timezone;
    return this.all("SELECT * FROM bookings WHERE church = ? ORDER BY start_ms DESC LIMIT 200", churchId).map((b) => ({ ...b, when: sayTime(b.start_ms, tz), phonePretty: prettyPhone(b.phone), upcoming: b.start_ms > now() }));
  }
  setBooking(churchId, id, status) { if (["booked", "cancelled", "done"].includes(status)) this.run("UPDATE bookings SET status = ? WHERE church = ? AND id = ?", status, churchId, id); return { ok: true }; }
  callSession(churchId, id) { return this.one("SELECT session, recording FROM calls WHERE church = ? AND id = ?", churchId, id); }
  async deleteCall(churchId, id) {
    const r = this.one("SELECT session, recording FROM calls WHERE church = ? AND id = ?", churchId, id);
    if (!r) return { error: "Call not found." };
    if (r.recording && r.session) { try { const rec = await telnyx(this.env).recordingFor(r.session); if (rec?.id) await telnyx(this.env).deleteRecording(rec.id); } catch { /* keep going */ } }
    this.run("DELETE FROM calls WHERE church = ? AND id = ?", churchId, id);
    return { ok: true };
  }

  // ── Meetings with the pastor ───────────────────────────────────────────────────────────────────────────────
  openSlots(churchId, preferredDay = "", limit = 6) {
    const s = this.#church(churchId).settings, b = s.booking, tz = s.timezone;
    if (!b.enabled || !b.hours.length) return [];
    const taken = this.all("SELECT start_ms, end_ms FROM bookings WHERE church = ? AND status = 'booked' AND end_ms > ?", churchId, now());
    const want = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(String(preferredDay || "").toLowerCase());
    const earliest = now() + b.leadHours * 3600e3, out = [];
    for (let d = 0; d <= b.daysAhead && out.length < limit; d++) {
      const { date, weekday } = localDate(now() + d * 864e5, tz);
      if (want >= 0 && weekday !== want) continue;
      for (const h of b.hours.filter((x) => x.day === weekday)) {
        for (let t = wallToUtc(date, h.start, tz), end = wallToUtc(date, h.end, tz); t + b.lengthMin * 60e3 <= end && out.length < limit; t += b.lengthMin * 60e3) {
          const e = t + b.lengthMin * 60e3;
          if (t < earliest || taken.some((x) => x.start_ms < e && x.end_ms > t)) continue;
          out.push({ slot_id: new Date(t).toISOString(), when: sayTime(t, tz) });
        }
      }
    }
    return out;
  }
  book(churchId, callId, { slot_id, caller_name, callback_number, reason }) {
    const t = Date.parse(slot_id || "");
    const s = this.#church(churchId).settings;
    if (!Number.isFinite(t) || !this.openSlots(churchId, "", 500).some((x) => Date.parse(x.slot_id) === t)) return { error: "That time is no longer open." };
    const id = newId("bk");
    this.run("INSERT INTO bookings (id, church, call, name, phone, reason, start_ms, end_ms, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, churchId, callId, clean(caller_name, 120),
      usPhone(callback_number) || clean(callback_number, 40), clean(reason, 500), t, t + s.booking.lengthMin * 60e3, nowISO());
    return { ok: true, id, when: sayTime(t, s.timezone) };
  }

  // ── The live call ──────────────────────────────────────────────────────────────────────────────────────────
  /** Every Telnyx call event arrives here (signature already checked by the Worker). */
  async onTelnyx(event) {
    const id = event?.data?.id || event?.id, type = event?.data?.event_type, p = event?.data?.payload || {};
    if (!type) return;
    if (id) { if (this.one("SELECT 1 AS x FROM seen WHERE id = ?", id)) return; this.run("INSERT INTO seen (id, at) VALUES (?, ?)", id, now()); this.run("DELETE FROM seen WHERE at < ?", now() - 864e5); }
    const T = telnyx(this.env);
    if (type === "call.initiated") {
      if (p.direction && p.direction !== "incoming") return;
      const to = usPhone(p.to) || p.to, c = this.one("SELECT id FROM churches WHERE phone = ?", to);
      const church = c && this.#church(c.id);
      const callId = newId("call");
      this.run("INSERT INTO calls (id, church, ccid, session, from_number, to_number, started, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", callId, church?.id || "unknown",
        p.call_control_id, p.call_session_id || null, usPhone(p.from) || clean(p.from, 40), to, p.start_time || nowISO(),
        JSON.stringify({ mode: church && church.enabled && this.isLive(church) ? "live" : "closed", speaking: false, thinking: false, pending: [], last: now(), reprompts: 0 }));
      await T.answer(p.call_control_id, btoa(JSON.stringify({ call: callId })));
      return;
    }
    const call = p.call_control_id && this.one("SELECT * FROM calls WHERE ccid = ?", p.call_control_id);
    if (!call) return;
    const church = this.#church(call.church), st = JSON.parse(call.state || "{}");
    const save = (patch) => { const cur = JSON.parse(this.one("SELECT state FROM calls WHERE id = ?", call.id)?.state || "{}"); this.run("UPDATE calls SET state = ? WHERE id = ?", JSON.stringify({ ...cur, ...patch }), call.id); };
    switch (type) {
      case "call.answered": {
        if (st.mode !== "live" || !church) {
          save({ ending: true, speaking: true });
          await T.speak(call.ccid, `Thank you for calling${church?.settings.name ? ` ${church.settings.name}` : ""}. We're not able to take your call right now. Please call back later. God bless.`, church?.settings.voice);
          return;
        }
        const s = church.settings;
        const greeting = s.greeting || `Thank you for calling ${s.name}. This is the church's virtual assistant.`;
        const consent = "This call is recorded and transcribed so we can help you.";
        save({ speaking: true, last: now() });
        this.#addTranscript(call.id, "desk", `${greeting} ${consent} How can I help you today?`);
        await T.record(call.ccid).catch(() => {});
        await T.speak(call.ccid, `${greeting} ${consent} How can I help you today?`, s.voice);
        await T.transcribe(call.ccid);
        await this.ctx.storage.setAlarm(now() + TICK_MS);
        return;
      }
      case "call.speak.ended": {
        const cur = JSON.parse(this.one("SELECT state FROM calls WHERE id = ?", call.id).state);
        save({ speaking: false, last: now() });
        if (cur.ending) { await T.hangup(call.ccid).catch(() => {}); return; }
        if (cur.pending?.length && !cur.thinking) await this.#turns(call.id);
        return;
      }
      case "call.transcription": {
        const d = p.transcription_data || {};
        if (d.is_final === false || (d.transcription_track && d.transcription_track !== "inbound")) return;
        const text = clean(d.transcript, 1000);
        if (!text || st.mode !== "live") return;
        const cur = JSON.parse(this.one("SELECT state FROM calls WHERE id = ?", call.id).state);
        if (cur.ending) return;
        save({ pending: [...(cur.pending || []), text], last: now(), reprompts: 0 });
        if (!cur.thinking) await this.#turns(call.id);
        return;
      }
      case "call.recording.saved": {
        this.run("UPDATE calls SET recording = 1, session = COALESCE(session, ?) WHERE id = ?", p.call_session_id || null, call.id);
        return;
      }
      case "call.hangup": {
        await this.#finish(call.id, event?.data?.occurred_at || nowISO(), p.start_time);
        return;
      }
    }
  }
  #addTranscript(callId, who, text) {
    const t = JSON.parse(this.one("SELECT transcript FROM calls WHERE id = ?", callId)?.transcript || "[]");
    t.push({ who, text, at: nowISO() });
    this.run("UPDATE calls SET transcript = ? WHERE id = ?", JSON.stringify(t), callId);
  }
  /** Answer what the caller said (and anything they add meanwhile), one turn at a time. */
  async #turns(callId) {
    for (let guard = 0; guard < 8; guard++) {
      const row = this.one("SELECT * FROM calls WHERE id = ?", callId);
      if (!row || row.status !== "live") return;
      const st = JSON.parse(row.state);
      if (st.thinking || !st.pending?.length || st.ending) return;
      const said = st.pending.join(" ");
      this.run("UPDATE calls SET state = ? WHERE id = ?", JSON.stringify({ ...st, pending: [], thinking: true }), callId);
      this.#addTranscript(callId, "caller", said);
      const church = this.#church(row.church);
      const history = JSON.parse(row.history || "[]");
      if (!history.length) history.push({ role: "user", content: `[Call connected. Caller ID: ${prettyPhone(row.from_number) || "unknown"}. The greeting has been spoken. The caller says:] ${said}` });
      else if (history[history.length - 1].role === "user" && typeof history[history.length - 1].content === "string") history[history.length - 1].content += ` ${said}`;
      else history.push({ role: "user", content: said });
      if (looksUrgent(said)) this.run("UPDATE calls SET urgent = 1, urgent_reason = COALESCE(urgent_reason, 'Urgent words heard on the call') WHERE id = ?", callId);
      let reply = { text: "", messages: history, endCall: false };
      try { reply = await turn(this.env, church.settings, history, (name, input) => this.#tool(row.church, callId, name, input)); }
      catch (e) {
        console.error("turn failed", e?.message);
        reply.text = "I'm sorry, I'm having trouble right now. Please leave your name, number and a short message after this, and someone from the church will call you back.";
      }
      const cur = JSON.parse(this.one("SELECT state FROM calls WHERE id = ?", callId)?.state || "{}");
      this.run("UPDATE calls SET history = ?, state = ? WHERE id = ?", JSON.stringify(reply.messages.slice(-60)), JSON.stringify({ ...cur, thinking: false, speaking: Boolean(reply.text), ending: reply.endCall, last: now() }), callId);
      const T = telnyx(this.env);
      if (reply.text) { this.#addTranscript(callId, "desk", reply.text); await T.speak(row.ccid, reply.text, church.settings.voice).catch((e) => console.error("speak failed", e?.message)); }
      else if (reply.endCall) await T.hangup(row.ccid).catch(() => {});
      if (reply.endCall) return;
    }
  }
  /** The receptionist's tools, saved against this church and call. */
  #tool(churchId, callId, name, input) {
    const at = nowISO();
    if (name === "take_message" || name === "prayer_request") {
      const kind = name === "take_message" ? "message" : "prayer";
      const text = clean(kind === "message" ? input.message : input.request, 4000, { multiline: true });
      if (!text) throw new Error("the message was empty");
      const urgent = Boolean(input.urgent) || looksUrgent(text);
      this.run("INSERT INTO items (id, church, call, kind, name, phone, text, for_whom, share, urgent, urgent_reason, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        newId(kind === "message" ? "msg" : "pr"), churchId, callId, kind, clean(input.caller_name, 120), usPhone(input.callback_number) || clean(input.callback_number, 40), text,
        clean(input.for_whom, 120), input.share_with_prayer_team ? 1 : 0, urgent ? 1 : 0, clean(input.urgent_reason, 200) || (urgent ? "Urgent" : ""), at);
      if (urgent && callId) this.run("UPDATE calls SET urgent = 1, urgent_reason = ? WHERE id = ?", clean(input.urgent_reason, 200) || "Urgent", callId);
      return kind === "message" ? "Message saved. The church will get it right after this call." : "Prayer request saved. It will be passed on right after this call.";
    }
    if (name === "flag_urgent") { if (callId) this.run("UPDATE calls SET urgent = 1, urgent_reason = ? WHERE id = ?", clean(input.reason, 200) || "Urgent", callId); return "Marked urgent. The pastor will be alerted first, right after this call."; }
    if (name === "check_meeting_times") {
      const slots = this.openSlots(churchId, input.preferred_day, 6);
      return slots.length ? JSON.stringify({ open_times: slots }) : "No open times are available. Offer to take a message so the church can arrange a time.";
    }
    if (name === "book_meeting") {
      const r = this.book(churchId, callId, input);
      if (r.error) throw new Error(r.error);
      return `Booked for ${r.when}. Confirm the day and time to the caller.`;
    }
    throw new Error(`unknown tool ${name}`);
  }
  /** The call ended: count it, write the summary, and text and email the church (urgent ones first). */
  async #finish(callId, endedAt, startTime) {
    const row = this.one("SELECT * FROM calls WHERE id = ?", callId);
    if (!row || row.status === "done") return;
    const seconds = Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(startTime || row.started)) / 1000)) || 0;
    this.run("UPDATE calls SET status = 'done', ended = ?, seconds = ? WHERE id = ?", endedAt, seconds, callId);
    const church = this.#church(row.church);
    if (!church) return;
    const turns = JSON.parse(row.transcript || "[]");
    const callerSaid = turns.filter((t) => t.who === "caller").map((t) => t.text).join(" ");
    // A call counts toward the plan when Greetwell Desk answered it for a live church and the caller said something
    // (hang-ups and silent calls are free). Calls over the plan's limit are extra calls; during the free trial they're free.
    if (JSON.parse(row.state || "{}").mode === "live" && callerSaid.trim()) {
      const month = monthKey(), limit = planOf(this.env, church.plan).calls;
      this.run("INSERT INTO usage (church, month, seconds, calls) VALUES (?, ?, ?, 1) ON CONFLICT(church, month) DO UPDATE SET seconds = seconds + excluded.seconds, calls = calls + 1", church.id, month, seconds);
      if (this.usage(church.id, month).calls > limit) this.run("UPDATE usage SET extra = extra + 1, extra_free = extra_free + ? WHERE church = ? AND month = ?", church.status === "trialing" ? 1 : 0, church.id, month);
    }
    const text = turns.map((t) => `${t.who === "caller" ? "Caller" : "Receptionist"}: ${t.text}`).join("\n");
    let sum;
    try { sum = await summarize(this.env, church.settings, callerSaid ? text : ""); }
    catch (e) { sum = { summary: callerSaid ? `Caller said: ${clean(callerSaid, 300)}` : "The caller hung up before saying anything.", caller_name: "", category: "other", urgent: false, urgent_reason: "" }; }
    const fresh = this.one("SELECT urgent, urgent_reason FROM calls WHERE id = ?", callId);
    const urgent = Boolean(fresh.urgent) || sum.urgent || looksUrgent(callerSaid);
    const reason = fresh.urgent_reason || sum.urgent_reason || (urgent ? "Urgent" : "");
    this.run("UPDATE calls SET summary = ?, caller_name = ?, category = ?, urgent = ?, urgent_reason = ? WHERE id = ?", sum.summary, sum.caller_name, urgent ? "urgent" : sum.category, urgent ? 1 : 0, reason, callId);
    if (JSON.parse(row.state || "{}").mode !== "live") return; // (a closed line: nothing to report)
    await this.#notify(church, callId);
    await this.#usageAlerts(church);
  }
  async #notify(church, callId) {
    const c = this.call(church.id, callId), s = church.settings, origin = (this.env.APP_ORIGIN || "").replace(/\/$/, "");
    const link = `${origin}/app#/calls/${callId}`;
    const who = [c.caller_name, c.fromPretty].filter(Boolean).join(" · ") || "Unknown caller";
    const extras = [...c.items.map((i) => `${i.kind === "prayer" ? "Prayer request" : "Message"}${i.urgent ? " (urgent)" : ""}: ${i.text}`), ...c.bookings.map((b) => `Meeting booked: ${sayTime(b.start_ms, s.timezone)}`)];
    const smsText = `${c.urgent ? `URGENT (${c.urgent_reason}) — ` : ""}Greetwell Desk: call from ${who}, ${shortTime(Date.parse(c.started), s.timezone)}. ${c.summary}`.slice(0, 300) + ` ${link}`;
    const result = { sms: [], email: null };
    const T = telnyx(this.env), from = church.phone;
    const targets = [...new Set([...(c.urgent ? s.notify.urgentSms : []), ...s.notify.sms])]; // urgent contacts first
    for (const to of targets) {
      try { if (!from) throw new Error("no Greetwell Desk number yet"); await T.sms(from, to, smsText); result.sms.push({ to, ok: true }); }
      catch (e) { result.sms.push({ to, ok: false, error: e.message }); }
    }
    try {
      const subject = `${c.urgent ? `URGENT: ${c.urgent_reason} — ` : ""}Call from ${who}`;
      const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;color:#1d1b16">
        ${c.urgent ? `<p style="background:#fde8e6;color:#9b1c13;padding:10px 14px;border-radius:10px;font-weight:700">Urgent: ${escapeHtml(c.urgent_reason)}</p>` : ""}
        <h2 style="font-family:Georgia,serif;margin:0 0 6px">Call from ${escapeHtml(who)}</h2>
        <p style="color:#6b6558;margin:0 0 14px">${escapeHtml(sayTime(Date.parse(c.started), s.timezone))} · ${Math.max(1, Math.round(c.seconds / 60))} min</p>
        <p style="font-size:16px;line-height:1.5">${escapeHtml(c.summary)}</p>
        ${extras.length ? `<ul>${extras.map((x) => `<li style="margin:6px 0">${escapeHtml(x)}</li>`).join("")}</ul>` : ""}
        <p><a href="${escapeHtml(link)}" style="display:inline-block;background:#2c4a3e;color:#fff;padding:10px 16px;border-radius:10px;text-decoration:none">Open the call in Greetwell Desk</a></p>
        <p style="color:#8a8475;font-size:12px">Sent by Greetwell Desk, the AI receptionist for ${escapeHtml(s.name)}.</p></div>`;
      const r = await sendEmail(this.env, { to: s.notify.emails, subject, html, text: `${subject}\n\n${c.summary}\n\n${extras.join("\n")}\n\n${link}` });
      result.email = r.skipped ? { ok: false, error: s.notify.emails.length ? "Email isn't connected yet" : "No email addresses set" } : { ok: true, to: s.notify.emails };
    } catch (e) { result.email = { ok: false, error: e.message }; }
    this.run("UPDATE calls SET notify = ? WHERE id = ?", JSON.stringify(result), callId);
  }
  async #usageAlerts(church) {
    const u = this.usageSummary(church), plan = planOf(this.env, church.plan), month = u.month, alerts = church.alerts;
    for (const pct of [100, 80]) {
      if (u.calls >= plan.calls * pct / 100 && alerts[`${month}:${pct}`] !== true) {
        alerts[`${month}:${pct}`] = true; if (pct === 100) alerts[`${month}:80`] = true;
        this.run("UPDATE churches SET alerts = ? WHERE id = ?", JSON.stringify(alerts), church.id);
        const extra = `Greetwell Desk keeps answering every call. Each call over ${plan.calls} this month is an extra call at $${(EXTRA_CALL_CENTS / 100).toFixed(2)}, billed through PayPal after the month ends${church.status === "trialing" ? " (extra calls during your free trial are free)" : ""}. To get more calls in your plan, open Greetwell Desk → Billing.`;
        await sendEmail(this.env, { to: church.settings.notify.emails, subject: pct === 100 ? `Greetwell Desk: you've reached this month's ${plan.calls} calls` : `Greetwell Desk: ${u.calls} of ${plan.calls} calls used this month`,
          text: `${church.settings.name} has had ${u.calls} of the ${plan.calls} calls in the ${plan.name} plan this month.\n\n${extra}` }).catch(() => {});
        break;
      }
    }
  }
  /** Every few seconds while calls are live: gently re-prompt after silence, and wrap up very long calls. Daily: retention. */
  async alarm() {
    const T = telnyx(this.env);
    for (const row of this.all("SELECT * FROM calls WHERE status = 'live'")) {
      const st = JSON.parse(row.state || "{}"), age = now() - Date.parse(row.started);
      if (age > 2 * MAX_CALL_MS) { this.run("UPDATE calls SET status = 'done', ended = ? WHERE id = ?", nowISO(), row.id); continue; } // (lost hangup)
      if (st.mode !== "live" || st.speaking || st.thinking || st.ending) continue;
      const church = this.#church(row.church);
      if (age > MAX_CALL_MS) {
        this.run("UPDATE calls SET state = ? WHERE id = ?", JSON.stringify({ ...st, ending: true, speaking: true }), row.id);
        await T.speak(row.ccid, "I'm sorry, we need to finish this call now. Everything you shared has been passed on to the church. God bless, goodbye.", church?.settings.voice).catch(() => {});
      } else if (now() - st.last > SILENCE_MS) {
        const n = (st.reprompts || 0) + 1, last = n >= 3;
        this.run("UPDATE calls SET state = ? WHERE id = ?", JSON.stringify({ ...st, reprompts: n, speaking: true, ending: last, last: now() }), row.id);
        const say = last ? "I haven't heard anything, so I'll let you go. Please call back anytime. God bless, goodbye." : "Are you still there? Take your time, I'm listening.";
        this.#addTranscript(row.id, "desk", say);
        await T.speak(row.ccid, say, church?.settings.voice).catch(() => {});
      }
    }
    if (this.one("SELECT 1 AS x FROM calls WHERE status = 'live'")) await this.ctx.storage.setAlarm(now() + TICK_MS);
    else {
      // Daily retention: transcripts and recordings older than each church's setting are removed (summaries stay).
      try { await this.billExtraCalls(); } catch (e) { console.error("extra-call billing", e?.message); }
      const last = Number(this.kv("retention_at") || 0);
      if (now() - last > 864e5) {
        this.setKv("retention_at", String(now()));
        for (const c of this.all("SELECT id, settings FROM churches")) {
          const days = withDefaults(JSON.parse(c.settings)).retentionDays, cutoff = new Date(now() - days * 864e5).toISOString();
          for (const r of this.all("SELECT id, session, recording FROM calls WHERE church = ? AND started < ? AND (recording = 1 OR transcript != '[]')", c.id, cutoff)) {
            if (r.recording && r.session) { try { const rec = await T.recordingFor(r.session); if (rec?.id) await T.deleteRecording(rec.id); } catch { /* retried tomorrow */ continue; } }
            this.run("UPDATE calls SET transcript = '[]', history = '[]', recording = 0 WHERE id = ?", r.id);
          }
        }
      }
      await this.ctx.storage.setAlarm(now() + 6 * 3600e3);
    }
  }

  // ── Try it in the dashboard (typed, same brain, nothing saved) ─────────────────────────────────────────────
  async testChat(churchId, messages) {
    const c = this.#church(churchId), day = new Date().toISOString().slice(0, 10);
    const n = c.chat_day === day ? c.chat_n : 0;
    if (n >= 60) return { error: "That's today's 60 test messages. Try again tomorrow." };
    this.run("UPDATE churches SET chat_day = ?, chat_n = ? WHERE id = ?", day, n + 1, churchId);
    const history = (Array.isArray(messages) ? messages : []).slice(-20).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: clean(m.text, 1000) })).filter((m) => m.content);
    if (!history.length || history[history.length - 1].role !== "user") return { error: "Type a message first." };
    const actions = [];
    const dry = (name, input) => {
      if (name === "check_meeting_times") { const s = this.openSlots(churchId, input.preferred_day, 6); return s.length ? JSON.stringify({ open_times: s }) : "No open times are available."; }
      actions.push({ name, input });
      if (name === "book_meeting") return "Booked (test only: nothing was saved).";
      return "Saved (test only: nothing was saved).";
    };
    const r = await turn(this.env, c.settings, history, dry, { test: true });
    return { ok: true, reply: r.text, actions, endCall: r.endCall };
  }

  // ── Billing with PayPal: plans, subscriptions and extra calls ────────────────────────────────────────────
  paypalPlans() { try { return JSON.parse(this.kv("paypal_plans") || "null"); } catch { return null; } }
  savePaypalSetup(setup) { this.setKv("paypal_plans", JSON.stringify(setup)); return { ok: true }; }
  billingInfo(churchId) {
    const c = this.#church(churchId);
    return c && { plan: c.plan, status: c.status, sub: c.paypal_sub, pendingSub: c.pending_sub, trialUsed: Boolean(c.trial_used) };
  }
  setPendingSub(churchId, subId) { this.run("UPDATE churches SET pending_sub = ? WHERE id = ?", subId, churchId); return { ok: true }; }
  churchForSub(subId) { return this.one("SELECT id FROM churches WHERE paypal_sub = ? OR pending_sub = ?", subId, subId)?.id || null; }
  /** Save a PayPal subscription's current state (always read fresh from PayPal, so the newest state wins). */
  applyPaypal(sub) {
    const setup = this.paypalPlans() || { plans: {} };
    const churchId = (sub.custom_id && this.one("SELECT id FROM churches WHERE id = ?", sub.custom_id)?.id) || this.churchForSub(sub.id);
    if (!churchId) return { error: "unknown church" };
    const c = this.#church(churchId);
    // A sign-up that hasn't been approved yet (PayPal reports it as soon as checkout opens, even if the church then
    // cancels) changes nothing: the church stays as it was, and the subscription is only remembered as pending.
    if (["APPROVAL_PENDING", "APPROVED"].includes(sub.status) && c.paypal_sub !== sub.id) {
      this.run("UPDATE churches SET pending_sub = ? WHERE id = ?", sub.id, churchId);
      return { ok: true, churchId, ignored: true };
    }
    // A different subscription than the church's current one only takes over once it is active.
    if (c.paypal_sub && c.paypal_sub !== sub.id && sub.status !== "ACTIVE") return { ok: true, churchId, ignored: true };
    const planKey = Object.entries(setup.plans || {}).find(([, v]) => v === sub.plan_id)?.[0]?.replace(/_trial$/, "") || null;
    const trial = (sub.billing_info?.cycle_executions || []).find((x) => x.tenure_type === "TRIAL");
    const inTrial = sub.status === "ACTIVE" && trial && Number(trial.cycles_completed) === 0 && Number(trial.cycles_remaining) > 0;
    const status = { ACTIVE: inTrial ? "trialing" : "active", APPROVED: "incomplete", APPROVAL_PENDING: "incomplete", SUSPENDED: "past_due", CANCELLED: "canceled", EXPIRED: "canceled" }[sub.status] || c.status;
    const trialEnd = inTrial && sub.start_time ? new Date(Date.parse(sub.start_time) + 14 * 864e5).toISOString() : null;
    const next = sub.billing_info?.next_billing_time || null;
    const paidThrough = next && Date.parse(next) > Date.parse(c.paid_through || 0) ? next : c.paid_through;
    this.run(`UPDATE churches SET paypal_sub = ?, pending_sub = CASE WHEN pending_sub = ? THEN NULL ELSE pending_sub END, status = ?, plan = COALESCE(?, plan),
      trial_end = COALESCE(?, trial_end), paid_through = ?, trial_used = CASE WHEN ? THEN 1 ELSE trial_used END, billing_error = NULL WHERE id = ?`,
      ["ACTIVE", "SUSPENDED", "CANCELLED", "EXPIRED"].includes(sub.status) || !c.paypal_sub ? sub.id : c.paypal_sub, sub.id, status, planKey && PLANS[planKey] ? planKey : null,
      trialEnd, paidThrough, ["ACTIVE", "SUSPENDED", "CANCELLED", "EXPIRED"].includes(sub.status) ? 1 : 0, churchId);
    return { ok: true, churchId };
  }
  setBillingError(churchId, msg) { this.run("UPDATE churches SET billing_error = ? WHERE id = ?", clean(msg, 300), churchId); }
  /**
   * Extra calls of finished months are billed through PayPal: add them to the subscription's outstanding balance, then
   * capture that amount. Each church and month is billed once; each step is saved, so a retry never adds it twice.
   * If the capture doesn't go through, PayPal bills the outstanding balance with the next payment (auto_bill_outstanding).
   */
  async billExtraCalls({ month = null, church = null, retry = false } = {}) {
    const current = monthKey(), done = [];
    const rows = this.all(`SELECT u.church, u.month, u.extra, u.extra_free FROM usage u WHERE u.extra > u.extra_free ${month ? "AND u.month = ?" : "AND u.month < ?"} ${church ? "AND u.church = ?" : ""}`,
      ...[month || current, ...(church ? [church] : [])]);
    for (const u of rows) {
      if (u.month >= current && !(this.env.TEST_MODE === "1" && month)) continue; // (only finished months)
      const extra = u.extra - u.extra_free, cents = extra * EXTRA_CALL_CENTS;
      let o = this.one("SELECT * FROM overages WHERE church = ? AND month = ?", u.church, u.month);
      if (o && (o.status === "paid" || o.status === "added" || o.status === "waived" || (o.status === "failed" && !retry))) continue;
      if (!o) { this.run("INSERT INTO overages (church, month, extra, cents, status, updated) VALUES (?, ?, ?, ?, 'pending', ?)", u.church, u.month, extra, cents, nowISO()); o = this.one("SELECT * FROM overages WHERE church = ? AND month = ?", u.church, u.month); }
      const c = this.#church(u.church), P = paypal(this.env), mark = (patch) => {
        const cols = Object.keys(patch); this.run(`UPDATE overages SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated = ? WHERE church = ? AND month = ?`, ...cols.map((k) => patch[k]), nowISO(), u.church, u.month);
      };
      try {
        if (!c?.paypal_sub) throw new Error("No PayPal subscription to bill.");
        if (o.step === "new") {
          const sub = await P.subscription(c.paypal_sub);
          const owed = Math.round(Number(sub.billing_info?.outstanding_balance?.value || 0) * 100);
          await P.setOutstanding(c.paypal_sub, owed + o.cents);
          mark({ step: "balance_added", status: "added", error: null });
        }
        try {
          const t = await P.capture(c.paypal_sub, o.cents, `Greetwell Desk extra calls ${u.month}: ${o.extra} x $${(EXTRA_CALL_CENTS / 100).toFixed(2)}`);
          mark({ step: "captured", status: "paid", ref: t?.id || "accepted", error: null });
        } catch (e) { mark({ status: "added", error: `Added to the next PayPal payment (${clean(e.message, 160)})` }); }
        done.push({ church: u.church, month: u.month, cents: o.cents });
      } catch (e) { mark({ status: "failed", error: clean(e.message, 250) }); }
    }
    return { ok: true, billed: done };
  }
  waiveExtra(churchId, month) { this.run("UPDATE overages SET status = 'waived', updated = ? WHERE church = ? AND month = ? AND status != 'paid'", nowISO(), churchId, month); return { ok: true }; }
  overageList() {
    return this.all("SELECT o.*, c.settings FROM overages o JOIN churches c ON c.id = o.church ORDER BY o.month DESC, o.updated DESC LIMIT 200")
      .map(({ settings, ...o }) => ({ ...o, name: withDefaults(JSON.parse(settings)).name }));
  }
  /** Claims the right to order this church's number (atomic: two webhooks at once can't order two numbers). */
  claimNumber(churchId) {
    const c = this.#church(churchId);
    if (!c || c.phone || !this.isLive(c) || !["none", "failed"].includes(c.number_status)) return null;
    this.run("UPDATE churches SET number_status = 'ordering', number_error = NULL WHERE id = ?", churchId);
    return { areaCode: c.settings.areaCode };
  }
  setNumber(churchId, phone, status, error = null) {
    if (phone && this.one("SELECT 1 AS x FROM churches WHERE phone = ? AND id != ?", phone, churchId)) return { error: "number in use" };
    this.run("UPDATE churches SET phone = COALESCE(?, phone), number_status = ?, number_error = ? WHERE id = ?", phone || null, status, error, churchId);
    return { ok: true };
  }

  // ── The owner's private console ────────────────────────────────────────────────────────────────────────────
  ownerClaimed() { return Boolean(this.kv("owner_hash")); }
  async ownerClaim(passcode) {
    if (this.ownerClaimed()) return { error: "Already set up." };
    if (typeof passcode !== "string" || passcode.length < 12) return { error: "Choose a passcode of at least 12 characters." };
    const { salt, hash } = await hashPassword(passcode);
    this.setKv("owner_salt", salt); this.setKv("owner_hash", hash);
    return this.#ownerSession();
  }
  async ownerLogin(passcode, ip) {
    const key = `owner:${clean(ip, 64)}`, wait = this.throttled(key, 5);
    if (wait) return { error: `Too many tries. Please wait ${Math.ceil(wait / 60)} minutes.` };
    if (!this.ownerClaimed() || !(await checkPassword(String(passcode || ""), this.kv("owner_salt"), this.kv("owner_hash")))) { this.bump(key); return { error: "That passcode isn't right." }; }
    return this.#ownerSession();
  }
  async #ownerSession() {
    const token = randomHex(32);
    this.run("INSERT INTO sessions (token, account, expires) VALUES (?, 'owner', ?)", await sha256(token), now() + 12 * 3600e3);
    return { ok: true, token };
  }
  async isOwner(token) { const s = token && this.one("SELECT account, expires FROM sessions WHERE token = ?", await sha256(token)); return Boolean(s && s.account === "owner" && s.expires > now()); }
  ownerChurches() {
    const month = monthKey();
    return this.all("SELECT * FROM churches ORDER BY created DESC").map((c) => {
      const s = withDefaults(JSON.parse(c.settings)), plan = planOf(this.env, c.plan), u = this.usageSummary(c, month);
      const prevMonth = monthKey(Date.parse(`${month}-01T00:00:00Z`) - 864e5), prev = this.usageSummary(c, prevMonth);
      const owner = this.one("SELECT a.name, a.email FROM members m JOIN accounts a ON a.id = m.account WHERE m.church = ? AND m.role = 'owner'", c.id);
      return { id: c.id, name: s.name, owner, plan: plan.id, planName: plan.name, priceCents: plan.priceCents, status: c.status, enabled: Boolean(c.enabled), trialEnd: c.trial_end,
        phone: prettyPhone(c.phone), numberStatus: c.number_status, numberError: c.number_error, calls: u.calls, planCalls: plan.calls, extra: u.extra, extraFree: u.extraFree, extraCents: u.extraCents,
        lastMonth: { month: prevMonth, calls: prev.calls, extra: prev.extraCharged, cents: prev.extraCents, billing: prev.billing }, paypal: Boolean(c.paypal_sub), billingError: c.billing_error, paidThrough: c.paid_through,
        totalCalls: this.one("SELECT COUNT(*) AS n FROM calls WHERE church = ?", c.id).n, urgentOpen: this.one("SELECT COUNT(*) AS n FROM items WHERE church = ? AND urgent = 1 AND status = 'new'", c.id).n,
        termsAt: c.terms_at, created: c.created, lastCall: this.one("SELECT MAX(started) AS t FROM calls WHERE church = ?", c.id).t };
    });
  }
  ownerCalls(churchId) { return this.calls(churchId).map(({ summary, ...r }) => ({ ...r, summary })); }
  setEnabled(churchId, on) { this.run("UPDATE churches SET enabled = ? WHERE id = ?", on ? 1 : 0, churchId); return { ok: true }; }
}

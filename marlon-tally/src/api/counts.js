// Stock takes: start, add lines (from any counting phone, safe to send twice), the boss's check, approve, report.
import { HttpError, bad, json, notFound, nowMs, randomId, randomToken, readJson, str, int, sha256Hex } from '../lib/util.js';
import { bossOnly, rules, parseJson } from '../lib/store.js';
import { stockReport, LOSS_REASONS, fmtDate } from '../../public/shared/core.js';

const METHODS = new Set(['camera', 'sweep', 'scan', 'tap']);

async function getCount(env, store, id) {
  const c = await env.DB.prepare('SELECT * FROM counts WHERE id = ? AND store_id = ?').bind(id, store.id).first();
  if (!c) throw notFound('Stock take not found');
  return c;
}

/** The open stock take, if there is one. Counters only learn its name and their own lines. */
export async function current({ env, store, user }) {
  const c = await env.DB.prepare("SELECT id, name, started_at, decisions FROM counts WHERE store_id = ? AND status = 'open' ORDER BY started_at DESC LIMIT 1").bind(store.id).first();
  if (!c) return json({ count: null });
  const mine = await env.DB.prepare('SELECT COUNT(*) n, COALESCE(SUM(qty), 0) items FROM count_lines WHERE count_id = ? AND user_id = ? AND removed = 0').bind(c.id, user.id).first();
  const dec = parseJson(c.decisions, {});
  const askIds = Object.keys(dec).filter((k) => dec[k].recount_at && !Number.isInteger(dec[k].final_qty));
  let recount = [];
  if (askIds.length) {
    const { results } = await env.DB.prepare(`SELECT id, name FROM products WHERE store_id = ? AND id IN (${askIds.map(() => '?').join(',')})`).bind(store.id, ...askIds).all();
    recount = results;
  }
  return json({ count: { id: c.id, name: c.name, started_at: c.started_at }, mine: { lines: mine.n, items: mine.items }, recount });
}

export async function start({ request, env, store, user }) {
  const open = await env.DB.prepare("SELECT id FROM counts WHERE store_id = ? AND status = 'open'").bind(store.id).first();
  if (open) return json({ id: open.id, already: true });
  if (user.role !== 'boss') throw new HttpError(403, 'Your boss starts the stock take. Ask them to tap Start on their dashboard.', 'forbidden');
  const b = await readJson(request).catch(() => ({}));
  const { results } = await env.DB.prepare('SELECT id, on_hand FROM products WHERE store_id = ? AND active = 1').bind(store.id).all();
  const expected = {};
  for (const p of results) if (p.on_hand !== null && p.on_hand !== undefined) expected[p.id] = p.on_hand;
  const now = nowMs(env);
  const id = randomId();
  const name = str(b.name, { max: 80 }) || `Stock take ${fmtDate(now, store.timezone).split(',').slice(0, 2).join(',')}`;
  await env.DB.prepare('INSERT INTO counts (id, store_id, name, expected, has_expected, started_by, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, store.id, name, JSON.stringify(expected), Object.keys(expected).length ? 1 : 0, user.id, now).run();
  return json({ id }, 201);
}

/**
 * Lines from a phone. Each line has an id made on the phone, so the same line sent twice (bad signal) is kept once.
 * A line may carry the shelf photo it was counted from; only the boss can open it later.
 */
export async function addLines({ request, env, store, user, params }) {
  const c = await getCount(env, store, params.id);
  if (c.status !== 'open') throw new HttpError(409, 'This stock take is closed. Your boss is checking it.', 'closed');
  const b = await readJson(request);
  const lines = Array.isArray(b.lines) ? b.lines.slice(0, 50) : [];
  if (!lines.length) throw bad('Nothing to add');
  const ids = [...new Set(lines.map((l) => String(l.product_id || '')))];
  const { results } = await env.DB.prepare(`SELECT id FROM products WHERE store_id = ? AND id IN (${ids.map(() => '?').join(',')})`).bind(store.id, ...ids).all();
  const okIds = new Set(results.map((r) => r.id));
  const now = nowMs(env);
  const stmts = [];
  const saved = [];
  for (const l of lines) {
    const id = String(l.id || '');
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(id)) throw bad('A line has no id');
    if (!okIds.has(String(l.product_id))) continue; // product was removed meanwhile
    const qty = int(l.qty, { field: 'Amount', min: 0, max: 100000, required: true });
    const method = METHODS.has(l.method) ? l.method : 'tap';
    let photoId = null;
    if (typeof l.photo === 'string' && l.photo) {
      if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(l.photo) || l.photo.length > 400000) throw bad('That shelf photo is too big');
      photoId = id;
      const boxes = Array.isArray(l.boxes) ? JSON.stringify(l.boxes.slice(0, 300)) : null;
      stmts.push(env.DB.prepare('INSERT OR IGNORE INTO count_photos (id, count_id, store_id, data, boxes, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(photoId, c.id, store.id, l.photo, boxes, now));
    }
    const across = Number.isInteger(l.across) ? Math.min(Math.max(l.across, 0), 10000) : null;
    const deep = Number.isInteger(l.deep) ? Math.min(Math.max(l.deep, 0), 10000) : null;
    const created = Number.isFinite(l.at) && l.at > now - 7 * 864e5 && l.at <= now + 60000 ? Math.round(l.at) : now;
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO count_lines (id, count_id, store_id, product_id, qty, across, deep, method, area, photo_id, user_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, c.id, store.id, l.product_id, qty, across, deep, method, str(l.area, { max: 40 }) || null, photoId, user.id, created));
    saved.push(id);
  }
  stmts.push(env.DB.prepare('UPDATE stores SET last_active_at = ? WHERE id = ?').bind(now, store.id));
  stmts.push(env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(now, user.id));
  await env.DB.batch(stmts);
  return json({ saved });
}

/** Undo a line. A counter can undo only their own lines while the stock take is open. */
export async function removeLine({ env, store, user, params }) {
  const c = await getCount(env, store, params.id);
  const l = await env.DB.prepare('SELECT * FROM count_lines WHERE id = ? AND count_id = ?').bind(params.line, c.id).first();
  if (!l) return json({ ok: true }); // never arrived: nothing to undo
  if (user.role !== 'boss' && (l.user_id !== user.id || c.status !== 'open')) throw new HttpError(403, 'Only your boss can change that now', 'forbidden');
  if (c.status === 'done') throw new HttpError(409, 'This stock take is approved', 'closed');
  await env.DB.prepare('UPDATE count_lines SET removed = 1 WHERE id = ?').bind(l.id).run();
  return json({ ok: true });
}

export async function list({ env, store, user }) {
  bossOnly(user);
  const { results } = await env.DB.prepare(`SELECT c.id, c.name, c.status, c.started_at, c.finished_at, c.approved_at, c.sent_at, c.totals, c.has_expected,
      (SELECT COUNT(*) FROM count_lines l WHERE l.count_id = c.id AND l.removed = 0) lines
    FROM counts c WHERE c.store_id = ? ORDER BY c.started_at DESC LIMIT 200`).bind(store.id).all();
  return json({ counts: results.map((c) => ({ ...c, totals: parseJson(c.totals, null) })) });
}

/** What was counted, per product. A recount asked for a product counts only the lines added after the ask. */
export async function countedFor(env, c) {
  const { results } = await env.DB.prepare('SELECT product_id, qty, created_at FROM count_lines WHERE count_id = ? AND removed = 0').bind(c.id).all();
  const dec = parseJson(c.decisions, {});
  const counted = {};
  const after = {};
  for (const l of results) {
    const ask = dec[l.product_id]?.recount_at;
    if (ask && l.created_at >= ask) after[l.product_id] = (after[l.product_id] || 0) + l.qty;
    counted[l.product_id] = (counted[l.product_id] || 0) + l.qty;
  }
  for (const k of Object.keys(after)) counted[k] = after[k];
  return counted;
}

/** Builds the report for a stock take. Approved stock takes use the costs frozen when approved. */
export async function buildReport(env, store, c) {
  const { results: products } = await env.DB.prepare('SELECT id, name, barcode, category, unit_cost, sell_price, reorder_level, reorder_to FROM products WHERE store_id = ?').bind(store.id).all();
  const frozen = c.status === 'done' ? parseJson(c.costs, {}) : null;
  if (frozen) for (const p of products) if (frozen[p.id]) { p.unit_cost = frozen[p.id][0]; p.sell_price = frozen[p.id][1]; }
  const counted = await countedFor(env, c);
  const rep = stockReport({ products, expected: parseJson(c.expected, {}), counted, decisions: parseJson(c.decisions, {}), rules: rules(store), hasExpected: !!c.has_expected });
  rep.count = { id: c.id, name: c.name, status: c.status, started_at: c.started_at, finished_at: c.finished_at, approved_at: c.approved_at, sent_at: c.sent_at };
  rep.store = { name: store.name, currency: store.currency, timezone: store.timezone };
  rep.reasons = LOSS_REASONS;
  return rep;
}

export async function report({ env, store, user, params }) {
  bossOnly(user);
  const c = await getCount(env, store, params.id);
  const rep = await buildReport(env, store, c);
  const { results: people } = await env.DB.prepare(`SELECT u.id, u.name, COUNT(*) lines, SUM(l.qty) items, d.done_at FROM count_lines l JOIN users u ON u.id = l.user_id
    LEFT JOIN count_done d ON d.count_id = l.count_id AND d.user_id = l.user_id
    WHERE l.count_id = ? AND l.removed = 0 GROUP BY l.user_id ORDER BY lines DESC`).bind(c.id).all();
  rep.people = people;
  return json(rep);
}

/** Every line for one product, with who counted it, how, and whether a shelf photo is saved. Boss only. */
export async function lines({ env, store, user, params, url }) {
  bossOnly(user);
  const c = await getCount(env, store, params.id);
  const pid = url.searchParams.get('product');
  const { results } = await env.DB.prepare(`SELECT l.id, l.product_id, l.qty, l.across, l.deep, l.method, l.area, l.photo_id, l.removed, l.created_at, u.name who
    FROM count_lines l JOIN users u ON u.id = l.user_id WHERE l.count_id = ? ${pid ? 'AND l.product_id = ?' : ''} ORDER BY l.created_at`).bind(...(pid ? [c.id, pid] : [c.id])).all();
  return json({ lines: results });
}

export async function photo({ env, store, user, params }) {
  bossOnly(user);
  const p = await env.DB.prepare('SELECT id, data, boxes, created_at FROM count_photos WHERE id = ? AND store_id = ?').bind(params.photo, store.id).first();
  if (!p) throw notFound('Photo not found');
  return json({ ...p, boxes: parseJson(p.boxes, []) });
}

export async function finish({ env, store, user, params }) {
  bossOnly(user);
  const c = await getCount(env, store, params.id);
  if (c.status !== 'open') return json({ ok: true });
  await env.DB.prepare("UPDATE counts SET status = 'review', finished_at = ? WHERE id = ?").bind(nowMs(env), c.id).run();
  return json({ ok: true });
}

export async function reopen({ env, store, user, params }) {
  bossOnly(user);
  const c = await getCount(env, store, params.id);
  if (c.status === 'done') throw new HttpError(409, 'An approved stock take cannot be opened again', 'closed');
  const open = await env.DB.prepare("SELECT id FROM counts WHERE store_id = ? AND status = 'open' AND id != ?").bind(store.id, c.id).first();
  if (open) throw new HttpError(409, 'Another stock take is open', 'open');
  await env.DB.prepare("UPDATE counts SET status = 'open' WHERE id = ?").bind(c.id).run();
  return json({ ok: true });
}

/** The boss's answer on one line: the checked number, why it is short, a note. Or ask the team to count it again. */
export async function decide({ request, env, store, user, params }) {
  bossOnly(user);
  const c = await getCount(env, store, params.id);
  if (c.status === 'done') throw new HttpError(409, 'This stock take is approved', 'closed');
  const b = await readJson(request);
  const ids = Array.isArray(b.product_ids) ? b.product_ids.map(String) : [String(b.product_id || '')];
  if (!ids.length || ids.length > 500) throw bad('Pick a product');
  const dec = parseJson(c.decisions, {});
  const now = nowMs(env);
  let reopened = false;
  for (const id of ids) {
    const d = { ...(dec[id] || {}) };
    if ('final_qty' in b) d.final_qty = b.final_qty === null || b.final_qty === '' ? undefined : int(b.final_qty, { field: 'Amount', min: 0, max: 10000000 });
    if ('reason' in b) {
      if (b.reason && !LOSS_REASONS[b.reason]) throw bad('Pick a reason from the list');
      d.reason = b.reason || undefined;
    }
    if ('note' in b) d.note = str(b.note, { max: 200 }) || undefined;
    if (b.recount) { d.recount_at = now; delete d.final_qty; reopened = true; }
    dec[id] = JSON.parse(JSON.stringify(d));
  }
  const stmts = [env.DB.prepare('UPDATE counts SET decisions = ? WHERE id = ?').bind(JSON.stringify(dec), c.id)];
  // A recount needs the counting phones, so the stock take opens again.
  if (reopened && c.status === 'review') stmts.push(env.DB.prepare("UPDATE counts SET status = 'open' WHERE id = ?").bind(c.id));
  await env.DB.batch(stmts);
  return json({ ok: true });
}

/** Approve: the stock numbers become what was counted, the costs and totals are frozen for the accountant. */
export async function approve({ request, env, store, user, params }) {
  bossOnly(user);
  const c = await getCount(env, store, params.id);
  if (c.status === 'done') return json({ ok: true });
  const b = await readJson(request).catch(() => ({}));
  const rep = await buildReport(env, store, c);
  if (rep.recount.length && !b.anyway) throw new HttpError(409, `${rep.recount.length} lines still need a look. Check them, or approve anyway.`, 'needs_check');
  const { results: products } = await env.DB.prepare('SELECT id, unit_cost, sell_price FROM products WHERE store_id = ?').bind(store.id).all();
  const costs = {};
  for (const p of products) if (p.unit_cost || p.sell_price) costs[p.id] = [p.unit_cost || 0, p.sell_price || 0];
  const now = nowMs(env);
  const stmts = [env.DB.prepare("UPDATE counts SET status = 'done', approved_at = ?, finished_at = COALESCE(finished_at, ?), costs = ?, totals = ? WHERE id = ?")
    .bind(now, now, JSON.stringify(costs), JSON.stringify(rep.totals), c.id)];
  for (const r of rep.rows) stmts.push(env.DB.prepare('UPDATE products SET on_hand = ?, updated_at = ? WHERE id = ? AND store_id = ?').bind(r.final, now, r.id, store.id));
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return json({ ok: true, totals: rep.totals });
}

/** A private link to the finished report for the accountant (no login). Making a new one stops the old one. */
export async function share({ env, store, user, params, baseUrl }) {
  bossOnly(user);
  const c = await getCount(env, store, params.id);
  if (c.status !== 'done') throw new HttpError(409, 'Approve the stock take first', 'not_done');
  const token = randomToken(20);
  await env.DB.prepare('UPDATE counts SET share_hash = ?, sent_at = ? WHERE id = ?').bind(await sha256Hex(token), nowMs(env), c.id).run();
  return json({ link: `${baseUrl}/r/${token}`, accountant: store.accountant_email || '' });
}

export async function byShare(env, token) {
  if (!/^[a-f0-9]{40}$/.test(token)) return null;
  const c = await env.DB.prepare("SELECT * FROM counts WHERE share_hash = ? AND status = 'done'").bind(await sha256Hex(token)).first();
  if (!c) return null;
  const store = await env.DB.prepare('SELECT * FROM stores WHERE id = ?').bind(c.store_id).first();
  return { c, store };
}

/** "Finish count" on a phone: everything from that phone has arrived; the boss sees this person is done. */
export async function done({ request, env, store, user, params }) {
  const c = await getCount(env, store, params.id);
  const n = (await env.DB.prepare('SELECT COUNT(*) n FROM count_lines WHERE count_id = ? AND user_id = ? AND removed = 0').bind(c.id, user.id).first()).n;
  await env.DB.prepare('INSERT INTO count_done (count_id, user_id, lines, done_at) VALUES (?, ?, ?, ?) ON CONFLICT(count_id, user_id) DO UPDATE SET lines = excluded.lines, done_at = excluded.done_at')
    .bind(c.id, user.id, n, nowMs(env)).run();
  return json({ ok: true, lines: n });
}

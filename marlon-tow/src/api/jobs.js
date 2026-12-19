// Jobs for the phone app: offline sync, lists, photos, release, receipts and the boss dashboard.
import {
  createJob, updateJob, dropOff, takePayment, releaseVehicle, setReleaseApproval, cancelJob, deleteJob, voidPayment, getJob, jobView,
} from '../lib/jobs.js';
import { receiptPdf, signatureImage } from '../lib/pdf.js';
import { proofPdf } from '../lib/proof.js';
import * as Share from '../lib/share.js';
import { HttpError, bad, json, notFound, nowMs, readJson, str, idParam, bool } from '../lib/util.js';
import { computeBill, localParts, addDays, weekStart, monthStart, receiptNo, jobNo, vehicleName, PAY_METHODS } from '../../public/shared/core.js';

const MAX_OPS = 50;
const MAX_PHOTO = 6 * 1024 * 1024;
// Without an R2 bucket photos are kept in D1, whose rows can't pass 2 MB.
const MAX_PHOTO_DB = 1900 * 1024;

function mayTouch(user, job) {
  return user.role === 'boss' || job.driver_id === user.id || job.created_by === user.id;
}

async function applyOp(ctx, op) {
  const { env, company, user } = ctx;
  const d = op.data || {};
  const now = nowMs(env);
  switch (op.kind) {
    case 'job.create': {
      const j = await createJob(env, company, user, d);
      return { job: jobView(j, company, now) };
    }
    case 'job.update': {
      const j = await updateJob(env, company, user, idParam(d.id, 'Job id'), d);
      return { job: jobView(j, company, now) };
    }
    case 'job.dropoff': {
      const job = await getJob(env, company.id, idParam(d.id, 'Job id'));
      if (!mayTouch(user, job)) throw new HttpError(403, 'This job belongs to another driver', 'forbidden');
      const j = await dropOff(env, company, user, job.id, d);
      return { job: jobView(j, company, now) };
    }
    case 'payment.create': {
      const job = await getJob(env, company.id, idParam(d.job_id, 'Job id'));
      if (!mayTouch(user, job)) throw new HttpError(403, 'This job belongs to another driver', 'forbidden');
      // A payment queued on a phone by the older app (before it asked how they paid) has no method;
      // that app showed and recorded it as cash, so keep it as cash rather than lose the payment.
      const r = await takePayment(env, company, user, job, d.method ? d : { ...d, method: 'cash' });
      return { job: jobView(r.job, company, now), payment: paymentView(r.payment, ctx.baseUrl) };
    }
    case 'share.offer': {
      const s = await Share.offer(env, company, user, d);
      const j = await getJob(env, company.id, s.from_job_id);
      return { job: jobView(j, company, now), share: await Share.shareState(env, j.id, now) };
    }
    case 'share.withdraw': {
      const s = await Share.withdraw(env, company, user, d);
      const j = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(s.from_job_id).first();
      return j ? { job: jobView(j, company, now), share: await Share.shareState(env, j.id, now) } : {};
    }
    case 'share.accept': {
      const j = await Share.accept(env, company, user, d);
      return { job: jobView(j, company, now) };
    }
    case 'share.decline':
      await Share.decline(env, company, user, d);
      return {};
    case 'share.settings': {
      if (user.role !== 'boss') throw new HttpError(403, 'Only the boss can change job sharing', 'forbidden');
      const set = Share.cleanSharing(d, company);
      const keys = Object.keys(set);
      if (keys.length) await env.DB.prepare(`UPDATE companies SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), company.id).run();
      Object.assign(company, set); // later changes in the same send see the new settings
      return { sharing: { on: !!company.share_on, free: !!company.share_free, has_base: company.base_lat != null } };
    }
    default:
      throw bad('Unknown change');
  }
}

/**
 * The phone sends everything it saved (online or offline) here, oldest first.
 * Each change has its own id, so a change sent twice (bad signal, retry) is only done once.
 */
export async function sync(ctx) {
  const { request, env, company } = ctx;
  const b = await readJson(request);
  const ops = Array.isArray(b.ops) ? b.ops : [];
  if (ops.length > MAX_OPS) throw bad(`Send at most ${MAX_OPS} changes at a time`);
  const results = [];
  for (const op of ops) {
    const opId = String(op?.op_id || '');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(opId)) { results.push({ op_id: opId, ok: false, error: 'Change id is not valid' }); continue; }
    const done = await env.DB.prepare('SELECT result_json, company_id FROM sync_ops WHERE op_id = ?').bind(opId).first();
    if (done && done.company_id === company.id) { results.push({ op_id: opId, ...JSON.parse(done.result_json), repeated: true }); continue; }
    if (done) { results.push({ op_id: opId, ok: false, error: 'Change id is taken' }); continue; }
    let result;
    try {
      result = { ok: true, ...(await applyOp(ctx, op)) };
    } catch (e) {
      if (!(e instanceof HttpError) || e.status >= 500 || e.status === 402 || e.status === 401) throw e; // try again later
      result = { ok: false, error: e.message, code: e.code };
    }
    // Remember the answer (also refusals, so the phone doesn't retry a change that can never work).
    const stored = { ok: result.ok, error: result.error, code: result.code, job_id: result.job?.id, payment_id: result.payment?.id };
    await env.DB.prepare('INSERT OR IGNORE INTO sync_ops (op_id, company_id, result_json, created_at) VALUES (?, ?, ?, ?)').bind(opId, company.id, JSON.stringify(stored), nowMs(env)).run();
    results.push({ op_id: opId, ...result });
  }
  // A repeated change gets the job as it is now.
  for (const r of results) {
    if (r.repeated && r.ok && r.job_id) {
      const j = await env.DB.prepare('SELECT * FROM jobs WHERE id = ? AND company_id = ?').bind(r.job_id, company.id).first();
      if (j) r.job = jobView(j, company, nowMs(env));
    }
  }
  return json({ results });
}

export function paymentView(p, baseUrl) {
  return {
    id: p.id, job_id: p.job_id, receipt_no: p.receipt_no, receipt_no_text: receiptNo(p.receipt_no), amount_minor: p.amount_minor,
    method: p.method, method_label: PAY_METHODS[p.method], payer_name: p.payer_name, payer_phone: p.payer_phone,
    paid_at: p.paid_at, paid_date: p.paid_date, void: !!p.void, void_reason: p.void_reason,
    verify_url: `${baseUrl}/v/${p.verify_token}`, pdf_url: `${baseUrl}/v/${p.verify_token}/pdf`,
  };
}

const VIEWS = {
  today: null, // filtered in code by local date
  open: "j.status IN ('towing','held')",
  held: "j.status = 'held'",
  unpaid: "j.closed = 0 AND j.status != 'cancelled'",
  all: '1 = 1',
};

export async function list({ env, url, company, user }) {
  const view = VIEWS[url.searchParams.get('view')] !== undefined ? url.searchParams.get('view') : 'today';
  const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
  const now = nowMs(env);
  const where = ['j.company_id = ?'];
  const args = [company.id];
  if (user.role === 'driver' || url.searchParams.get('mine') === '1') { where.push('(j.driver_id = ? OR j.created_by = ?)'); args.push(user.id, user.id); }
  if (view === 'today') { where.push('j.picked_up_at >= ?'); args.push(now - 2 * 86400000); }
  else where.push(VIEWS[view]);
  if (q) {
    // "J-00012" is a job number, "R-00012" a receipt number, a bare number could be either.
    const m = /^([jJrR])?-?\s*0*(\d{1,9})$/.exec(q);
    const pre = m?.[1]?.toUpperCase();
    const jobNoQ = m && pre !== 'R' ? Number(m[2]) : -1;
    const receiptQ = m && pre !== 'J' ? Number(m[2]) : -1;
    const like = `%${q.toUpperCase().replace(/[%_]/g, '')}%`;
    where.push(`(UPPER(j.plate) LIKE ? OR UPPER(j.make) LIKE ? OR UPPER(j.owner_name) LIKE ? OR UPPER(j.vehicle_desc) LIKE ? OR j.job_no = ? OR j.id IN (SELECT job_id FROM payments WHERE company_id = ? AND receipt_no = ?))`);
    args.push(like, like, like, like, jobNoQ, company.id, receiptQ);
  }
  const offerSince = Math.floor(now - Share.OFFER_TTL_MS);
  const rows = (await env.DB.prepare(`SELECT j.*, u.name AS driver_name, t.name AS truck_name,
    (SELECT 1 FROM job_shares s WHERE s.from_job_id = j.id AND s.status = 'open' AND s.created_at > ${offerSince} LIMIT 1) AS offer_open FROM jobs j
    LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN trucks t ON t.id = j.truck_id
    WHERE ${where.join(' AND ')} ORDER BY j.picked_up_at DESC LIMIT 200`).bind(...args).all()).results;
  const today = localParts(company.timezone, now).date;
  let jobs = rows.map((r) => jobView(r, company, now));
  if (view === 'today') jobs = jobs.filter((j) => localParts(company.timezone, j.picked_up_at).date === today || ['towing'].includes(j.status));
  if (view === 'unpaid') jobs = jobs.filter((j) => j.bill.balance > 0);
  return json({ jobs, today });
}

export async function get({ env, company, user, params, baseUrl }) {
  const j = await env.DB.prepare(`SELECT j.*, u.name AS driver_name, t.name AS truck_name, p.name AS place_name, p.kind AS place_kind FROM jobs j
    LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN trucks t ON t.id = j.truck_id LEFT JOIN places p ON p.id = j.place_id
    WHERE j.id = ? AND j.company_id = ?`).bind(params.id, company.id).first();
  if (!j) throw notFound('Job not found');
  const [payments, photos, events] = await Promise.all([
    env.DB.prepare('SELECT * FROM payments WHERE job_id = ? ORDER BY paid_at').bind(j.id).all(),
    env.DB.prepare('SELECT id, content_type, size, created_at FROM photos WHERE job_id = ? ORDER BY created_at').bind(j.id).all(),
    env.DB.prepare('SELECT at, who, text FROM job_events WHERE job_id = ? ORDER BY at, id').bind(j.id).all(),
  ]);
  const share = user.role === 'boss' ? await Share.shareState(env, j.id, nowMs(env)) : null;
  return json({
    job: jobView(j, company, nowMs(env), { full: true }),
    share,
    payments: payments.results.map((p) => paymentView(p, baseUrl)),
    photos: photos.results,
    events: events.results,
    can_edit: mayTouch(user, j),
  });
}

export async function putPhoto({ request, env, company, user, params }) {
  const job = await getJob(env, company.id, params.id);
  if (!mayTouch(user, job)) throw new HttpError(403, 'This job belongs to another driver', 'forbidden');
  const photoId = idParam(params.photoId, 'Photo id');
  const existing = await env.DB.prepare('SELECT id, company_id FROM photos WHERE id = ?').bind(photoId).first();
  if (existing) {
    if (existing.company_id !== company.id) throw bad('Photo id is taken');
    return json({ ok: true, id: photoId, repeated: true });
  }
  const type = (request.headers.get('content-type') || '').split(';')[0].trim();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) throw bad('Photos must be JPEG, PNG or WebP');
  const body = await request.arrayBuffer();
  if (!body.byteLength) throw bad('The photo is empty');
  if (body.byteLength > MAX_PHOTO) throw new HttpError(413, 'Photo is too big (6 MB at most)', 'too_big');
  if (!env.PHOTOS && body.byteLength > MAX_PHOTO_DB) throw new HttpError(413, 'Photo is too big (1.9 MB at most)', 'too_big');
  const key = env.PHOTOS ? `${company.id}/${job.id}/${photoId}` : `db:${photoId}`;
  if (env.PHOTOS) await env.PHOTOS.put(key, body, { httpMetadata: { contentType: type } });
  const now = nowMs(env);
  const steps = [
    env.DB.prepare('INSERT OR IGNORE INTO photos (id, company_id, job_id, r2_key, content_type, size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(photoId, company.id, job.id, key, type, body.byteLength, user.id, now),
    env.DB.prepare('UPDATE jobs SET updated_at = ? WHERE id = ?').bind(now, job.id),
  ];
  if (!env.PHOTOS) steps.push(env.DB.prepare('INSERT OR IGNORE INTO photo_data (photo_id, data) VALUES (?, ?)').bind(photoId, body));
  await env.DB.batch(steps);
  return json({ ok: true, id: photoId }, 201);
}

export async function getPhoto({ env, company, params }) {
  const p = await env.DB.prepare('SELECT * FROM photos WHERE id = ? AND company_id = ?').bind(params.id, company.id).first();
  if (!p) throw notFound('Photo not found');
  const headers = { 'content-type': p.content_type, 'cache-control': 'private, max-age=86400' };
  if (p.r2_key.startsWith('db:')) {
    const row = await env.DB.prepare('SELECT data FROM photo_data WHERE photo_id = ?').bind(p.id).first();
    if (!row) throw notFound('Photo not found');
    return new Response(new Uint8Array(row.data), { headers });
  }
  if (!env.PHOTOS) throw notFound('Photo not found');
  const obj = await env.PHOTOS.get(p.r2_key);
  if (!obj) throw notFound('Photo not found');
  return new Response(obj.body, { headers });
}

/** Release and pay: storage stops now, the payment is taken, the vehicle goes, and a receipt is made. */
export async function release({ request, env, company, user, params, baseUrl }) {
  const job = await getJob(env, company.id, params.id);
  const b = await readJson(request);
  const r = await releaseVehicle(env, company, user, job, b, 'company');
  return json({ job: jobView(r.job, company, nowMs(env)), payment: r.payment ? paymentView(r.payment, baseUrl) : null });
}

export async function approveRelease({ request, env, company, user, params }) {
  const job = await getJob(env, company.id, params.id);
  const b = await readJson(request);
  const j = await setReleaseApproval(env, company, user, job, bool(b.approved), b.note);
  return json({ job: jobView(j, company, nowMs(env)) });
}

export async function cancel({ request, env, company, user, params }) {
  const job = await getJob(env, company.id, params.id);
  const b = await readJson(request);
  const j = await cancelJob(env, company, user, job, str(b.reason, { field: 'Reason', max: 200 }));
  return json({ job: jobView(j, company, nowMs(env)) });
}

export async function remove({ env, company, params }) {
  const job = await getJob(env, company.id, params.id);
  await deleteJob(env, company, job);
  return json({ ok: true });
}

export async function voidPay({ request, env, company, user, params }) {
  const b = await readJson(request);
  await voidPayment(env, company, user, params.id, b.reason);
  return json({ ok: true });
}

export async function receiptResponse(env, company, payment, baseUrl) {
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(payment.job_id).first();
  // The customer's signature: the one taken with this payment, or else the one on the job.
  const sigUrl = payment.signature || job.signature;
  const signature = sigUrl ? await signatureImage(sigUrl).catch(() => null) : null;
  if (signature) signature.by = payment.signature ? payment.signed_by : job.signed_by;
  const bytes = receiptPdf({ company, job, payment, bill: JSON.parse(payment.bill_json), verifyUrl: `${baseUrl}/v/${payment.verify_token}`, signature });
  return new Response(bytes, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="receipt-${receiptNo(payment.receipt_no)}.pdf"`,
      'cache-control': 'private, no-store',
    },
  });
}

const PROOF_MAX_PHOTOS = 40;
const PROOF_MAX_BYTES = 40 * 1024 * 1024;

/** The photo's bytes, from R2 or from D1. Null if it can't be found. */
async function photoBytes(env, p) {
  if (p.r2_key.startsWith('db:')) {
    const row = await env.DB.prepare('SELECT data FROM photo_data WHERE photo_id = ?').bind(p.id).first();
    return row ? new Uint8Array(row.data) : null;
  }
  if (!env.PHOTOS) return null;
  const obj = await env.PHOTOS.get(p.r2_key);
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}

/** The proof pack: one PDF with everything on the job and every photo, for an insurer or the car owner. */
export async function proofPack({ env, company, user, params }) {
  const j = await env.DB.prepare(`SELECT j.*, u.name AS driver_name, t.name AS truck_name FROM jobs j
    LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN trucks t ON t.id = j.truck_id WHERE j.id = ? AND j.company_id = ?`).bind(params.id, company.id).first();
  if (!j) throw notFound('Job not found');
  const now = nowMs(env);
  const [payments, photoRows, events] = await Promise.all([
    env.DB.prepare('SELECT receipt_no, amount_minor, method, paid_at, void FROM payments WHERE job_id = ? ORDER BY paid_at').bind(j.id).all(),
    env.DB.prepare('SELECT id, r2_key, content_type, size, created_at FROM photos WHERE job_id = ? ORDER BY created_at').bind(j.id).all(),
    env.DB.prepare('SELECT at, who, text FROM job_events WHERE job_id = ? ORDER BY at, id').bind(j.id).all(),
  ]);
  const photos = [];
  let total = 0;
  for (const p of photoRows.results) {
    const over = photos.length >= PROOF_MAX_PHOTOS || total + (p.size || 0) > PROOF_MAX_BYTES;
    const bytes = over ? null : await photoBytes(env, p).catch(() => null);
    if (bytes) total += bytes.length;
    photos.push({ id: p.id, created_at: p.created_at, content_type: p.content_type, bytes });
  }
  const signature = j.signature ? await signatureImage(j.signature).catch(() => null) : null;
  const view = jobView(j, company, now, { full: true });
  const bytes = proofPdf({ company, job: { ...j, driver_name: j.driver_name, truck_name: j.truck_name }, bill: view.bill, photos, events: events.results, payments: payments.results, signature, madeAt: now, by: user.name });
  const name = `proof-of-tow-${j.job_no ? jobNo(j.job_no) : j.id}.pdf`;
  return new Response(bytes, {
    headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${name}"`, 'cache-control': 'private, no-store' },
  });
}

export async function paymentPdf({ env, company, params, baseUrl }) {
  const p = await env.DB.prepare('SELECT * FROM payments WHERE id = ? AND company_id = ?').bind(params.id, company.id).first();
  if (!p) throw notFound('Receipt not found');
  return receiptResponse(env, company, p, baseUrl);
}

async function paidBetween(env, companyId, from, to) {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(amount_minor),0) AS total, COUNT(*) AS n FROM payments WHERE company_id = ? AND void = 0 AND paid_date >= ? AND paid_date <= ?')
    .bind(companyId, from, to).first();
  return { total: r.total, count: r.n };
}

/** Money still owed on every job that isn't settled. Storage in our yard keeps adding up. */
async function owed(env, company, now) {
  const rows = (await env.DB.prepare("SELECT * FROM jobs WHERE company_id = ? AND closed = 0 AND status != 'cancelled'").bind(company.id).all()).results;
  let total = 0;
  const jobs = [];
  for (const r of rows) {
    const b = computeBill(r, company, now);
    if (b.balance > 0) { total += b.balance; jobs.push({ id: r.id, job_no_text: jobNo(r.job_no), vehicle: vehicleName(r), status: r.status, balance: b.balance, picked_up_at: r.picked_up_at, owner_name: r.owner_name, insurance_company: r.insurance_company }); }
  }
  jobs.sort((a, b) => b.balance - a.balance);
  return { total, count: jobs.length, jobs: jobs.slice(0, 20) };
}

export async function dashboard({ env, company }) {
  const now = nowMs(env);
  const today = localParts(company.timezone, now).date;
  const ws = weekStart(today);
  const ms = monthStart(today);
  const [recent, held, people, dayPay, weekPay, monthPay, money, daily, offers] = await Promise.all([
    env.DB.prepare(`SELECT j.*, u.name AS driver_name, t.name AS truck_name FROM jobs j LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN trucks t ON t.id = j.truck_id
      WHERE j.company_id = ? AND j.picked_up_at >= ? AND j.status NOT IN ('cancelled', 'passed') ORDER BY j.picked_up_at DESC`).bind(company.id, now - 2 * 86400000).all(),
    env.DB.prepare("SELECT j.*, p.name AS place_name FROM jobs j LEFT JOIN places p ON p.id = j.place_id WHERE j.company_id = ? AND j.status = 'held'").bind(company.id).all(),
    env.DB.prepare('SELECT id, name, role FROM users WHERE company_id = ? AND active = 1 ORDER BY name').bind(company.id).all(),
    paidBetween(env, company.id, today, today),
    paidBetween(env, company.id, ws, addDays(ws, 6)),
    paidBetween(env, company.id, ms, today),
    owed(env, company, now),
    env.DB.prepare('SELECT paid_date, SUM(amount_minor) AS total FROM payments WHERE company_id = ? AND void = 0 AND paid_date >= ? AND paid_date <= ? GROUP BY paid_date').bind(company.id, addDays(today, -6), today).all(),
    Share.offersFor(env, company, now),
  ]);
  const todays = recent.results.filter((j) => localParts(company.timezone, j.picked_up_at).date === today);
  const heldJobs = held.results.map((j) => jobView(j, company, now));
  const byDriver = new Map();
  for (const j of todays) {
    const k = j.driver_id || '';
    if (!byDriver.has(k)) byDriver.set(k, []);
    byDriver.get(k).push({ id: j.id, job_no_text: jobNo(j.job_no), type: j.type, vehicle: vehicleName(j), status: j.status, picked_up_at: j.picked_up_at, truck_name: j.truck_name });
  }
  const drivers = people.results.filter((p) => p.role === 'driver' || byDriver.has(p.id)).map((p) => ({ id: p.id, name: p.name, role: p.role, jobs: byDriver.get(p.id) || [] }));
  if (byDriver.has('')) drivers.push({ id: null, name: 'No driver set', jobs: byDriver.get('') });
  drivers.sort((a, b) => b.jobs.length - a.jobs.length || a.name.localeCompare(b.name));
  const dailyMap = new Map(daily.results.map((r) => [r.paid_date, r.total]));
  return json({
    today,
    tows: { total: todays.length, impound: todays.filter((j) => j.type === 'impound').length, crash: todays.filter((j) => j.type === 'crash').length, on_the_road: recent.results.filter((j) => j.status === 'towing').length },
    held: {
      total: heldJobs.length,
      yard: heldJobs.filter((j) => j.held_kind === 'yard').length,
      pound: heldJobs.filter((j) => j.held_kind === 'pound').length,
      storage: heldJobs.reduce((a, j) => a + (j.bill.storage?.amount || 0), 0),
    },
    collected: { today: dayPay, week: weekPay, month: monthPay },
    last7: Array.from({ length: 7 }, (_, i) => { const d = addDays(today, i - 6); return { date: d, total: dailyMap.get(d) || 0 }; }),
    owed: money,
    drivers,
    prices_set: !!company.prices_set,
    share: { on: !!company.share_on, free: !!company.share_free, has_base: company.base_lat != null, offers },
  });
}

export async function yard({ env, company }) {
  const now = nowMs(env);
  const rows = (await env.DB.prepare(`SELECT j.*, p.name AS place_name, p.address AS place_address, u.name AS driver_name FROM jobs j
    LEFT JOIN places p ON p.id = j.place_id LEFT JOIN users u ON u.id = j.driver_id
    WHERE j.company_id = ? AND j.status = 'held' ORDER BY j.dropped_at`).bind(company.id).all()).results;
  const groups = new Map();
  for (const r of rows) {
    const key = r.place_id || `free:${r.pound_name || r.dropoff_location || ''}`;
    if (!groups.has(key)) groups.set(key, { place_id: r.place_id, name: r.place_name || r.pound_name || r.dropoff_location || 'Pound', kind: r.held_kind, jobs: [] });
    groups.get(key).jobs.push(jobView(r, company, now));
  }
  const list = [...groups.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'yard' ? -1 : 1));
  return json({
    groups: list,
    total: rows.length,
    storage: list.reduce((a, g) => a + g.jobs.reduce((x, j) => x + (j.bill.storage?.amount || 0), 0), 0),
    owed: list.reduce((a, g) => a + g.jobs.reduce((x, j) => x + Math.max(0, j.bill.balance), 0), 0),
  });
}

export async function money({ env, url, company, baseUrl }) {
  const now = nowMs(env);
  const today = localParts(company.timezone, now).date;
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  const from = isDate(url.searchParams.get('from')) ? url.searchParams.get('from') : monthStart(today);
  const to = isDate(url.searchParams.get('to')) ? url.searchParams.get('to') : today;
  if (from > to) throw bad('From date is after the to date');
  const rows = (await env.DB.prepare(`SELECT p.*, j.job_no, j.plate, j.make, j.colour, j.model, j.vehicle_desc, j.type FROM payments p JOIN jobs j ON j.id = p.job_id
    WHERE p.company_id = ? AND p.paid_date >= ? AND p.paid_date <= ? ORDER BY p.paid_at DESC LIMIT 500`).bind(company.id, from, to).all()).results;
  const byMethod = {};
  let total = 0;
  for (const r of rows) {
    if (r.void) continue;
    total += r.amount_minor;
    byMethod[r.method] = (byMethod[r.method] || 0) + r.amount_minor;
  }
  return json({
    from, to, total, by_method: byMethod,
    receipts: rows.map((r) => ({ ...paymentView(r, baseUrl), job_no_text: jobNo(r.job_no), vehicle: vehicleName(r), type: r.type })),
    owed: await owed(env, company, now),
  });
}

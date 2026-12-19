// Jobs: create, change, drop off, take payment, release. Every change keeps the bill and "closed" flag right.
import {
  computeBill, daysHeld, formatMoney, isAfterHours, localParts, jobNo, receiptNo, vehicleName, JOB_TYPES, PAY_METHODS,
} from '../../public/shared/core.js';
import { HttpError, bad, notFound, nowMs, randomToken, str, int, num, timeParam, idParam } from './util.js';

/** Withdraw an offer still open on a job (see share.js; kept here so jobs.js has no import loop). */
export function closeOpenSharesStmt(env, jobId) {
  return env.DB.prepare("UPDATE job_shares SET status = 'withdrawn' WHERE from_job_id = ? AND status = 'open'").bind(jobId);
}

export const TEXT_FIELDS = {
  plate: 20, vehicle_desc: 120, make: 40, model: 40, colour: 30, vin: 30,
  pickup_location: 200, dropoff_location: 200,
  officer_name: 80, badge_no: 30, police_station: 100, reason: 200, pound_name: 100, pound_address: 200,
  crash_location: 200, owner_name: 100, owner_phone: 30, insurance_company: 100, claim_no: 60, crash_details: 1000, taken_to: 200,
  notes: 2000, signed_by: 100,
};
const LABELS = { pickup_location: 'Pickup location', plate: 'Plate', vehicle_desc: 'Vehicle description' };

export function parseCompany(c) {
  return { ...c, prices: JSON.parse(c.prices_json) };
}

export async function addEvent(env, jobId, who, text, at) {
  await env.DB.prepare('INSERT INTO job_events (job_id, at, who, text) VALUES (?, ?, ?, ?)').bind(jobId, at ?? nowMs(env), who || null, text).run();
}

function eventStmt(env, jobId, who, text, at) {
  return env.DB.prepare('INSERT INTO job_events (job_id, at, who, text) VALUES (?, ?, ?, ?)').bind(jobId, at, who || null, text);
}

export async function getJob(env, companyId, id) {
  const j = await env.DB.prepare('SELECT * FROM jobs WHERE id = ? AND company_id = ?').bind(id, companyId).first();
  if (!j) throw notFound('Job not found');
  return j;
}

/** Is everything settled on this job, so it can leave the "money owed" list? */
export function isClosed(job, company, now) {
  if (job.status === 'cancelled' || job.status === 'passed') return 1;
  if (job.status !== 'released' && job.status !== 'delivered') return 0;
  return computeBill(job, company, now).balance <= 0 ? 1 : 0;
}

async function refreshClosed(env, company, id) {
  const j = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(id).first();
  const closed = isClosed(j, company, nowMs(env));
  if (closed !== j.closed) await env.DB.prepare('UPDATE jobs SET closed = ? WHERE id = ?').bind(closed, id).run();
  return { ...j, closed };
}

/** A job as the app sees it: every field, the bill, the vehicle name and how long it has been held. */
export function jobView(j, company, now, { full = false } = {}) {
  const bill = computeBill(j, company, now);
  const out = { ...j };
  delete out.prices_json;
  delete out.extras_json;
  out.extras = JSON.parse(j.extras_json || '{}');
  out.prices = JSON.parse(j.prices_json);
  if (!full) { delete out.signature; out.has_signature = !!j.signature; }
  out.job_no_text = jobNo(j.job_no);
  out.vehicle = vehicleName(j);
  out.type_label = JOB_TYPES[j.type];
  out.bill = bill;
  out.days_held = j.status === 'held' && j.dropped_at ? daysHeld(j.dropped_at, now) : null;
  out.can_release = j.status === 'held' && (bill.balance <= 0 || !!j.release_approved);
  return out;
}

function cleanText(input, fields = Object.keys(TEXT_FIELDS)) {
  const out = {};
  for (const f of fields) {
    if (!(f in input)) continue;
    let v = str(input[f], { field: LABELS[f] || f.replace(/_/g, ' '), max: TEXT_FIELDS[f] });
    if (f === 'plate' && v) v = v.toUpperCase().replace(/\s+/g, ' ');
    if (f === 'vin' && v) v = v.toUpperCase();
    out[f] = v;
  }
  return out;
}

function cleanExtras(extras, prices) {
  if (extras === undefined) return undefined;
  if (!extras || typeof extras !== 'object' || Array.isArray(extras)) throw bad('Extras are not valid');
  const codes = new Set((prices.extras || []).map((e) => e.code));
  const out = {};
  for (const [k, v] of Object.entries(extras)) {
    if (!codes.has(k)) continue; // an extra the boss removed: ignore
    const n = int(v, { field: 'Extra', min: 0, max: 99 });
    if (n) out[k] = n;
  }
  return out;
}

function cleanSignature(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(v)) throw bad('Signature is not a picture');
  if (v.length > 400000) throw bad('Signature picture is too big');
  return v;
}

async function checkRef(env, table, companyId, id, label) {
  if (id === undefined) return undefined;
  if (id === null || id === '') return null;
  const row = await env.DB.prepare(`SELECT id FROM ${table} WHERE id = ? AND company_id = ?`).bind(String(id), companyId).first();
  if (!row) throw bad(`${label} not found`);
  return row.id;
}

function hasVehicle(f) {
  return !!(f.plate || f.vehicle_desc || f.make || f.model || f.colour);
}

/** Make a new job. Only the job type, the pickup location and a plate or vehicle description are needed. */
export async function createJob(env, company, user, input, { sharedFrom = null } = {}) {
  const now = nowMs(env);
  const id = idParam(input.id, 'Job id');
  const existing = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(id).first();
  if (existing) {
    if (existing.company_id !== company.id) throw bad('Job id is taken');
    return existing; // sent twice (phone retried): the first one stands
  }
  const type = input.type;
  if (!JOB_TYPES[type]) throw bad('Pick the job type: police impound or crash recovery');
  const t = cleanText(input);
  if (!t.pickup_location && input.pickup_lat != null && input.pickup_lng != null) {
    t.pickup_location = `GPS ${Number(input.pickup_lat).toFixed(5)}, ${Number(input.pickup_lng).toFixed(5)}`;
  }
  if (!t.pickup_location) throw bad('Pickup location is required');
  if (!hasVehicle(t)) throw bad('Enter the plate or describe the vehicle');
  const pickedUp = timeParam(input.picked_up_at, now, 'Pickup time') ?? now;
  const prices = company.prices;
  let extras = cleanExtras(input.extras, prices);
  if (extras === undefined) {
    extras = {};
    if (isAfterHours(company, pickedUp) && prices.extras.some((e) => e.code === 'after_hours')) extras.after_hours = 1;
  }
  const driverId = (await checkRef(env, 'users', company.id, input.driver_id, 'Driver')) ?? (user.role === 'driver' ? user.id : null);
  const truckId = await checkRef(env, 'trucks', company.id, input.truck_id, 'Truck');
  const dist = num(input.distance_x100, { field: 'Distance', min: 0, max: 10000000 });
  const seq = await env.DB.prepare('UPDATE companies SET job_seq = job_seq + 1 WHERE id = ? RETURNING job_seq').bind(company.id).first();
  const row = {
    id, company_id: company.id, job_no: seq.job_seq, type, status: 'towing',
    plate: t.plate ?? null, vehicle_desc: t.vehicle_desc ?? null, make: t.make ?? null, model: t.model ?? null, colour: t.colour ?? null, vin: t.vin ?? null,
    pickup_location: t.pickup_location,
    pickup_lat: num(input.pickup_lat, { field: 'Latitude', min: -90, max: 90 }),
    pickup_lng: num(input.pickup_lng, { field: 'Longitude', min: -180, max: 180 }),
    picked_up_at: pickedUp,
    driver_id: driverId ?? null, truck_id: truckId ?? null,
    officer_name: t.officer_name ?? null, badge_no: t.badge_no ?? null, police_station: t.police_station ?? null, reason: t.reason ?? null,
    pound_name: t.pound_name ?? null, pound_address: t.pound_address ?? null,
    crash_location: t.crash_location ?? null, owner_name: t.owner_name ?? null, owner_phone: t.owner_phone ?? null,
    insurance_company: t.insurance_company ?? null, claim_no: t.claim_no ?? null, crash_details: t.crash_details ?? null, taken_to: t.taken_to ?? null,
    notes: t.notes ?? null, signature: cleanSignature(input.signature) ?? null, signed_by: t.signed_by ?? null,
    distance_x100: dist == null ? null : Math.round(dist), distance_source: dist == null ? null : (['gps', 'manual', 'estimate'].includes(input.distance_source) ? input.distance_source : 'manual'),
    extras_json: JSON.stringify(extras), prices_json: JSON.stringify(prices),
    shared_from: sharedFrom,
    created_by: user.id, created_at: now, updated_at: now,
  };
  const cols = Object.keys(row);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((c) => row[c])),
    eventStmt(env, id, user.name, sharedFrom ? `${JOB_TYPES[type]} job passed on by ${sharedFrom}, pickup at ${t.pickup_location}` : `${JOB_TYPES[type]} job made, vehicle picked up at ${t.pickup_location}`, pickedUp),
  ]);
  return await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(id).first();
}

/** Change details on a job. Drivers can change their own jobs; the boss can change any. */
export async function updateJob(env, company, user, id, input) {
  const job = await getJob(env, company.id, id);
  if (user.role === 'driver' && job.driver_id !== user.id && job.created_by !== user.id) throw new HttpError(403, 'This job belongs to another driver', 'forbidden');
  if (job.status === 'cancelled') throw bad('This job was cancelled');
  if (job.status === 'passed') throw bad(`This job was passed to ${job.passed_to || 'another company'}`);
  const now = nowMs(env);
  const set = cleanText(input);
  if ('pickup_location' in set && !set.pickup_location) throw bad('Pickup location is required');
  const merged = { ...job, ...set };
  if (!hasVehicle(merged)) throw bad('Enter the plate or describe the vehicle');
  if (input.type !== undefined) {
    if (!JOB_TYPES[input.type]) throw bad('Job type is not valid');
    if (input.type !== job.type && job.paid_minor > 0) throw bad('This job has a payment, so its type cannot change');
    set.type = input.type;
  }
  const extras = cleanExtras(input.extras, JSON.parse(job.prices_json));
  if (extras !== undefined) set.extras_json = JSON.stringify(extras);
  const sig = cleanSignature(input.signature);
  if (sig !== undefined) set.signature = sig;
  if (input.picked_up_at !== undefined) set.picked_up_at = timeParam(input.picked_up_at, now, 'Pickup time') ?? job.picked_up_at;
  for (const k of ['pickup_lat', 'dropoff_lat']) if (input[k] !== undefined) set[k] = num(input[k], { field: 'Latitude', min: -90, max: 90 });
  for (const k of ['pickup_lng', 'dropoff_lng']) if (input[k] !== undefined) set[k] = num(input[k], { field: 'Longitude', min: -180, max: 180 });
  if (input.distance_x100 !== undefined) {
    const d = num(input.distance_x100, { field: 'Distance', min: 0, max: 10000000 });
    set.distance_x100 = d == null ? null : Math.round(d);
    set.distance_source = d == null ? null : (['gps', 'manual', 'estimate'].includes(input.distance_source) ? input.distance_source : 'manual');
  }
  if (input.driver_id !== undefined) set.driver_id = await checkRef(env, 'users', company.id, input.driver_id, 'Driver');
  if (input.truck_id !== undefined) set.truck_id = await checkRef(env, 'trucks', company.id, input.truck_id, 'Truck');
  if (user.role === 'boss') {
    if (input.adjust_minor !== undefined) set.adjust_minor = int(input.adjust_minor, { field: 'Adjustment', min: -(10 ** 12), max: 10 ** 12 }) ?? 0;
    if (input.adjust_note !== undefined) set.adjust_note = str(input.adjust_note, { field: 'Adjustment note', max: 100 });
  }
  const keys = Object.keys(set);
  if (!keys.length) return job;
  set.updated_at = now;
  const all = Object.keys(set);
  await env.DB.prepare(`UPDATE jobs SET ${all.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...all.map((k) => set[k]), id).run();
  const what = keys.filter((k) => !['extras_json'].includes(k)).map((k) => k.replace(/_x100|_json/g, '').replace(/_/g, ' '));
  if (keys.includes('extras_json')) what.push('extras');
  await addEvent(env, id, user.name, `Changed ${[...new Set(what)].join(', ')}`, now);
  return refreshClosed(env, company, id);
}

/** The vehicle reached its drop-off: our yard, a pound, or somewhere else (body shop, owner's home). */
export async function dropOff(env, company, user, id, input) {
  const job = await getJob(env, company.id, id);
  if (!['towing', 'held', 'delivered'].includes(job.status)) throw bad(job.status === 'released' ? 'This vehicle was already released' : job.status === 'passed' ? `This job was passed to ${job.passed_to || 'another company'}` : 'This job was cancelled');
  const now = nowMs(env);
  const at = timeParam(input.dropped_at, now, 'Drop-off time') ?? now;
  if (at < job.picked_up_at) throw bad('Drop-off time is before the pickup time');
  let place = null;
  if (input.place_id) {
    place = await env.DB.prepare('SELECT * FROM places WHERE id = ? AND company_id = ?').bind(String(input.place_id), company.id).first();
    if (!place) throw bad('Yard or pound not found');
  }
  let location = str(input.dropoff_location, { field: 'Drop-off location', max: 200 });
  if (!location && place) location = [place.name, place.address].filter(Boolean).join(', ');
  if (!location && !place) throw bad('Where was the vehicle taken?');
  // A pound that isn't on the list yet (typed by the driver) still counts as a pound holding the vehicle.
  const freePound = !place && input.held_kind === 'pound';
  const set = {
    dropped_at: at, dropoff_location: location,
    dropoff_lat: num(input.dropoff_lat, { field: 'Latitude', min: -90, max: 90 }),
    dropoff_lng: num(input.dropoff_lng, { field: 'Longitude', min: -180, max: 180 }),
    place_id: place?.id ?? null,
    held_kind: place?.kind ?? (freePound ? 'pound' : null),
    status: place || freePound ? 'held' : 'delivered',
    storage_from: place?.kind === 'yard' ? at : null,
    storage_until: null,
    updated_at: now,
  };
  if (place?.kind === 'pound') { set.pound_name = place.name; set.pound_address = place.address || job.pound_address; }
  if (freePound) set.pound_name = job.pound_name || location;
  if (!place && job.type === 'crash' && !job.taken_to) set.taken_to = location;
  if (input.distance_x100 !== undefined && input.distance_x100 !== null) {
    set.distance_x100 = Math.round(num(input.distance_x100, { field: 'Distance', min: 0, max: 10000000 }));
    set.distance_source = ['gps', 'manual', 'estimate'].includes(input.distance_source) ? input.distance_source : 'manual';
  }
  const keys = Object.keys(set);
  await env.DB.batch([
    closeOpenSharesStmt(env, id),
    env.DB.prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), id),
    eventStmt(env, id, user.name, place ? `Dropped off at ${place.name}${place.kind === 'pound' ? ' (pound)' : ' (our yard)'}` : `Dropped off at ${location}${freePound ? ' (pound)' : ''}`, at),
  ]);
  return refreshClosed(env, company, id);
}

/** Take a payment and make a receipt with its own number and a check code for the QR. */
export async function takePayment(env, company, user, job, input, { release = null } = {}) {
  const now = nowMs(env);
  if (job.status === 'cancelled') throw bad('This job was cancelled');
  if (job.status === 'passed') throw bad(`This job was passed to ${job.passed_to || 'another company'}, so they take the payment`);
  const method = input.method;
  if (method && !PAY_METHODS[method]) throw bad('Payment method is not valid');
  const signature = cleanSignature(input.signature) ?? null;
  const signedBy = str(input.signed_by, { field: 'Signed by', max: 100 });
  const paidAt = timeParam(input.paid_at, now, 'Payment time') ?? now;
  const id = input.id ? idParam(input.id, 'Payment id') : randomToken(10);
  const dup = await env.DB.prepare('SELECT * FROM payments WHERE id = ?').bind(id).first();
  if (dup) {
    if (dup.company_id !== company.id) throw bad('Payment id is taken');
    return { payment: dup, job: await getJob(env, company.id, job.id), repeated: true };
  }
  const working = { ...job, ...(release?.freeze ? { storage_until: release.freeze } : {}) };
  const before = computeBill(working, company, now);
  const amount = input.amount_minor == null ? before.balance : int(input.amount_minor, { field: 'Amount', min: 1, max: 10 ** 13 });
  if (!amount || amount <= 0) throw new HttpError(400, before.balance <= 0 ? 'Nothing is owed on this job' : 'Enter the amount paid', 'nothing_owed');
  const after = computeBill({ ...working, paid_minor: (job.paid_minor || 0) + amount }, company, now);
  if (release && after.balance > 0 && !job.release_approved) throw new HttpError(400, 'The full bill must be paid before release, or the boss approves release first', 'not_paid');
  // Always ask how they paid; never assume cash.
  if (!method) throw new HttpError(400, 'Pick how they paid: cash, bank transfer or card', 'method_needed');
  const seq = await env.DB.prepare('UPDATE companies SET receipt_seq = receipt_seq + 1 WHERE id = ? RETURNING receipt_seq').bind(company.id).first();
  const token = randomToken(12);
  const paidDate = localParts(company.timezone, paidAt).date;
  const payer = str(input.payer_name, { field: 'Paid by', max: 100 }) ?? job.owner_name ?? null;
  const payerPhone = str(input.payer_phone, { field: 'Phone', max: 30 }) ?? job.owner_phone ?? null;
  const stmts = [
    env.DB.prepare(`INSERT INTO payments (id, company_id, job_id, receipt_no, verify_token, amount_minor, method, payer_name, payer_phone, bill_json, taken_by, paid_at, paid_date, created_at, signature, signed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, company.id, job.id, seq.receipt_seq, token, amount, method, payer, payerPhone, JSON.stringify(after), user.id, paidAt, paidDate, now, signature, signature ? (signedBy ?? payer) : null),
    env.DB.prepare('UPDATE jobs SET paid_minor = paid_minor + ?, updated_at = ? WHERE id = ?').bind(amount, now, job.id),
    eventStmt(env, job.id, user.name, `Paid ${formatMoney(amount, company.currency)} (${PAY_METHODS[method]}), receipt ${receiptNo(seq.receipt_seq)}`, paidAt),
    closeOpenSharesStmt(env, job.id),
  ];
  if (release) stmts.push(...releaseStmts(env, job, release, user.name, now));
  await env.DB.batch(stmts);
  const payment = await env.DB.prepare('SELECT * FROM payments WHERE id = ?').bind(id).first();
  return { payment, job: await refreshClosed(env, company, job.id) };
}

function releaseStmts(env, job, release, who, now) {
  return [
    env.DB.prepare(`UPDATE jobs SET status = 'released', released_at = ?, released_to = ?, released_by = ?, release_note = ?,
      storage_until = CASE WHEN storage_from IS NOT NULL THEN ? ELSE storage_until END, held_kind = NULL, updated_at = ? WHERE id = ?`)
      .bind(now, release.to ?? null, release.by, release.note ?? null, release.freeze ?? now, now, job.id),
    eventStmt(env, job.id, who, `Released${release.to ? ` to ${release.to}` : ''} by ${release.by}`, now),
  ];
}

/**
 * Release a held vehicle. If money is still owed it must be paid in the same step (Release and pay),
 * unless the boss approved release without full payment (for example insurance pays later).
 */
export async function releaseVehicle(env, company, user, job, input, by) {
  if (job.status !== 'held') throw bad(job.status === 'released' ? 'This vehicle was already released' : 'Only vehicles held in a yard or pound can be released');
  const now = nowMs(env);
  const release = {
    by, freeze: now,
    to: str(input.released_to, { field: 'Released to', max: 100 }),
    note: str(input.release_note, { field: 'Release note', max: 300 }),
  };
  const bill = computeBill({ ...job, storage_until: job.storage_from ? now : job.storage_until }, company, now);
  if (input.payment && bill.balance > 0) {
    return takePayment(env, company, user, job, input.payment, { release });
  }
  if (bill.balance > 0 && !job.release_approved) throw new HttpError(400, 'This vehicle is not paid in full, so it cannot be released yet', 'not_paid');
  await env.DB.batch(releaseStmts(env, job, release, user.name, now));
  return { payment: null, job: await refreshClosed(env, company, job.id) };
}

export async function setReleaseApproval(env, company, user, job, approved, note) {
  const now = nowMs(env);
  await env.DB.prepare('UPDATE jobs SET release_approved = ?, release_approved_note = ?, updated_at = ? WHERE id = ?')
    .bind(approved ? 1 : 0, approved ? str(note, { field: 'Note', max: 200 }) : null, now, job.id).run();
  await addEvent(env, job.id, user.name, approved ? `Release approved before full payment${note ? `: ${note}` : ''}` : 'Release approval taken back', now);
  return getJob(env, company.id, job.id);
}

export async function cancelJob(env, company, user, job, reason) {
  if (job.paid_minor > 0) throw bad('This job has a payment. Void the payment first.');
  if (job.status === 'passed') throw bad(`This job was passed to ${job.passed_to || 'another company'}`);
  const now = nowMs(env);
  await env.DB.batch([
    env.DB.prepare("UPDATE jobs SET status = 'cancelled', closed = 1, held_kind = NULL, updated_at = ? WHERE id = ?").bind(now, job.id),
    closeOpenSharesStmt(env, job.id),
  ]);
  await addEvent(env, job.id, user.name, `Cancelled${reason ? `: ${reason}` : ''}`, now);
  return getJob(env, company.id, job.id);
}

/**
 * Delete a job made by mistake, for good: the job, its photos, its history and any void receipts.
 * A job with a receipt that still counts can't be deleted: void the receipt first, so the money records stay right.
 */
export async function deleteJob(env, company, job) {
  const live = await env.DB.prepare('SELECT COUNT(*) AS n FROM payments WHERE job_id = ? AND void = 0').bind(job.id).first();
  if (live.n > 0) throw new HttpError(400, 'This job has a receipt. Void the receipt first, then delete the job.', 'has_receipt');
  const photos = (await env.DB.prepare('SELECT r2_key FROM photos WHERE job_id = ? AND company_id = ?').bind(job.id, company.id).all()).results;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM photo_data WHERE photo_id IN (SELECT id FROM photos WHERE job_id = ? AND company_id = ?)').bind(job.id, company.id),
    env.DB.prepare('DELETE FROM photos WHERE job_id = ? AND company_id = ?').bind(job.id, company.id),
    env.DB.prepare('DELETE FROM job_events WHERE job_id = ?').bind(job.id),
    env.DB.prepare('DELETE FROM payments WHERE job_id = ? AND company_id = ?').bind(job.id, company.id),
    env.DB.prepare('DELETE FROM jobs WHERE id = ? AND company_id = ?').bind(job.id, company.id),
    closeOpenSharesStmt(env, job.id),
  ]);
  // Photo files kept in R2 (when it is switched on): best effort, the job is already gone.
  if (env.PHOTOS) {
    for (const p of photos) {
      if (p.r2_key && !p.r2_key.startsWith('db:')) { try { await env.PHOTOS.delete(p.r2_key); } catch { /* left behind, harmless */ } }
    }
  }
}

export async function voidPayment(env, company, user, paymentId, reason) {
  const p = await env.DB.prepare('SELECT * FROM payments WHERE id = ? AND company_id = ?').bind(paymentId, company.id).first();
  if (!p) throw notFound('Payment not found');
  if (p.void) throw bad('This payment is already void');
  const now = nowMs(env);
  await env.DB.batch([
    env.DB.prepare('UPDATE payments SET void = 1, void_reason = ? WHERE id = ?').bind(str(reason, { field: 'Reason', max: 200 }), p.id),
    env.DB.prepare('UPDATE jobs SET paid_minor = paid_minor - ?, updated_at = ? WHERE id = ?').bind(p.amount_minor, now, p.job_id),
    eventStmt(env, p.job_id, user.name, `Receipt ${receiptNo(p.receipt_no)} voided${reason ? `: ${reason}` : ''}`, now),
  ]);
  await refreshClosed(env, company, p.job_id);
  return p;
}

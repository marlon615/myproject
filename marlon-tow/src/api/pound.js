// The pound link: pound staff open it once on their phone, then check receipts, record the pound's own fee and release vehicles.
import { createSession, destroySession, readSession, rateLimit, clientIp } from '../lib/auth.js';
import { parseCompany, jobView, releaseVehicle, addEvent } from '../lib/jobs.js';
import { HttpError, bad, json, notFound, nowMs, readJson, str, int, sha256Hex } from '../lib/util.js';
import { receiptNo, PAY_METHODS } from '../../public/shared/core.js';

export async function open({ request, env }) {
  if (!(await rateLimit(env, 'pound:' + clientIp(request), 30, 900000))) throw new HttpError(429, 'Too many tries. Wait 15 minutes.', 'rate');
  const b = await readJson(request);
  const token = String(b.token || '');
  if (!/^[a-f0-9]{32,64}$/.test(token)) throw bad('This pound link is not valid');
  const place = await env.DB.prepare("SELECT * FROM places WHERE link_token_hash = ? AND kind = 'pound' AND active = 1").bind(await sha256Hex(token)).first();
  if (!place) throw new HttpError(410, 'This pound link was changed or switched off. Ask the tow company for the new link.', 'link_expired');
  const cookie = await createSession(env, 'pound', { placeId: place.id });
  return json({ ok: true }, 200, { 'set-cookie': cookie });
}

export async function poundContext(ctx) {
  const s = await readSession(ctx.env, ctx.request, 'pound');
  const place = s && (await ctx.env.DB.prepare("SELECT * FROM places WHERE id = ? AND kind = 'pound' AND active = 1").bind(s.place_id).first());
  if (!place) throw new HttpError(401, 'Open the pound link the tow company sent you', 'pound_login');
  const row = await ctx.env.DB.prepare('SELECT * FROM companies WHERE id = ?').bind(place.company_id).first();
  if (!row || row.status === 'off') throw new HttpError(403, 'This tow company\'s account is switched off', 'off');
  ctx.place = place;
  ctx.company = parseCompany(row);
}

export async function logout({ request, env }) {
  return json({ ok: true }, 200, { 'set-cookie': await destroySession(env, request, 'pound') });
}

/** What the pound may see: enough to check the vehicle and the payment, not the owner's phone or the police notes. */
function poundView(j, company, now) {
  const v = jobView(j, company, now);
  return {
    id: v.id, job_no_text: v.job_no_text, type: v.type, type_label: v.type_label, status: v.status, vehicle: v.vehicle,
    plate: v.plate, make: v.make, model: v.model, colour: v.colour, vin: v.vin, vehicle_desc: v.vehicle_desc,
    picked_up_at: v.picked_up_at, pickup_location: v.pickup_location, dropped_at: v.dropped_at, days_held: v.days_held,
    police_station: v.police_station, officer_name: v.officer_name, badge_no: v.badge_no, reason: v.reason,
    owner_name: v.owner_name,
    total: v.bill.total, paid: v.bill.paid, balance: v.bill.balance, paid_in_full: v.bill.balance <= 0,
    release_approved: !!v.release_approved, can_release: v.can_release,
    pound_fee_minor: v.pound_fee_minor, pound_fee_method: v.pound_fee_method, pound_fee_ref: v.pound_fee_ref, pound_fee_at: v.pound_fee_at,
    released_at: v.released_at, released_to: v.released_to, released_by: v.released_by,
    place_id: v.place_id, held_kind: v.held_kind, pound_name: v.pound_name,
  };
}

function suggestedFee(place, job, now) {
  if (!place.daily_fee_minor || !job.dropped_at) return null;
  const days = Math.max(1, Math.ceil(((job.released_at || now) - job.dropped_at) / 86400000));
  return { days, amount: days * place.daily_fee_minor };
}

export async function me({ env, place, company }) {
  const now = nowMs(env);
  const [held, released] = await Promise.all([
    env.DB.prepare("SELECT * FROM jobs WHERE company_id = ? AND status = 'held' AND (place_id = ? OR (place_id IS NULL AND held_kind = 'pound')) ORDER BY dropped_at").bind(company.id, place.id).all(),
    env.DB.prepare("SELECT * FROM jobs WHERE company_id = ? AND place_id = ? AND status = 'released' ORDER BY released_at DESC LIMIT 20").bind(company.id, place.id).all(),
  ]);
  return json({
    place: { id: place.id, name: place.name, address: place.address, daily_fee_minor: place.daily_fee_minor },
    company: { name: company.name, phone: company.phone, currency: company.currency, timezone: company.timezone },
    held: held.results.map((j) => poundView(j, company, now)),
    released: released.results.map((j) => poundView(j, company, now)),
  });
}

/** Find by receipt number (R-00012 or 12), job number (J-00007) or plate. */
export async function find({ env, url, company }) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
  if (!q) return json({ jobs: [] });
  const now = nowMs(env);
  let rows = [];
  const m = /^(r|j)?-?\s*0*(\d{1,9})$/i.exec(q);
  if (m && (m[1] || '').toLowerCase() !== 'j') {
    rows = (await env.DB.prepare('SELECT j.* FROM jobs j JOIN payments p ON p.job_id = j.id WHERE j.company_id = ? AND p.receipt_no = ?').bind(company.id, Number(m[2])).all()).results;
  }
  if (m && (m[1] || '').toLowerCase() === 'j') {
    rows = (await env.DB.prepare('SELECT * FROM jobs WHERE company_id = ? AND job_no = ?').bind(company.id, Number(m[2])).all()).results;
  }
  if (!rows.length) {
    const plate = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (plate.length >= 2) {
      rows = (await env.DB.prepare("SELECT * FROM jobs WHERE company_id = ? AND REPLACE(REPLACE(UPPER(plate), ' ', ''), '-', '') = ? AND status NOT IN ('cancelled', 'passed') ORDER BY picked_up_at DESC LIMIT 10").bind(company.id, plate).all()).results;
    }
  }
  return json({ jobs: rows.map((j) => poundView(j, company, now)) });
}

async function poundJob(env, company, place, id, { act = false } = {}) {
  const j = await env.DB.prepare('SELECT * FROM jobs WHERE id = ? AND company_id = ?').bind(id, company.id).first();
  if (!j) throw notFound('Vehicle not found');
  if (act && j.place_id && j.place_id !== place.id) throw new HttpError(403, 'This vehicle is listed at another pound', 'other_pound');
  if (act && j.status !== 'held') throw bad(j.status === 'released' ? 'This vehicle was already released' : 'This vehicle is not being held');
  return j;
}

export async function job({ env, company, place, params }) {
  const now = nowMs(env);
  const j = await poundJob(env, company, place, params.id);
  const receipts = (await env.DB.prepare('SELECT receipt_no, amount_minor, method, paid_at, void FROM payments WHERE job_id = ? ORDER BY paid_at').bind(j.id).all()).results;
  return json({
    job: poundView(j, company, now),
    receipts: receipts.map((r) => ({ receipt_no_text: receiptNo(r.receipt_no), amount_minor: r.amount_minor, method: PAY_METHODS[r.method] || r.method, paid_at: r.paid_at, void: !!r.void })),
    here: !j.place_id || j.place_id === place.id,
    suggested_fee: suggestedFee(place, j, now),
  });
}

export async function fee({ request, env, company, place, params }) {
  const j = await poundJob(env, company, place, params.id, { act: true });
  const b = await readJson(request);
  const amount = int(b.amount_minor, { field: 'Pound fee', min: 0, max: 10 ** 12, required: true });
  const method = b.method && PAY_METHODS[b.method] ? b.method : 'cash';
  const ref = str(b.ref, { field: 'Pound receipt number', max: 60 });
  const now = nowMs(env);
  await env.DB.prepare('UPDATE jobs SET pound_fee_minor = ?, pound_fee_method = ?, pound_fee_ref = ?, pound_fee_at = ?, place_id = COALESCE(place_id, ?), updated_at = ? WHERE id = ?')
    .bind(amount, method, ref, now, place.id, now, j.id).run();
  await addEvent(env, j.id, place.name, `Pound fee recorded by ${place.name}`, now);
  return json({ ok: true });
}

export async function release({ request, env, company, place, params }) {
  const j = await poundJob(env, company, place, params.id, { act: true });
  const b = await readJson(request);
  if (!j.place_id) await env.DB.prepare('UPDATE jobs SET place_id = ? WHERE id = ?').bind(place.id, j.id).run();
  const r = await releaseVehicle(env, company, { id: null, name: place.name }, { ...j, place_id: place.id }, { released_to: b.released_to, release_note: b.release_note }, place.name);
  return json({ job: poundView(r.job, company, nowMs(env)) });
}

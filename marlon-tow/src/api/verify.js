// Public receipt check (the QR code on every receipt opens this) and the receipt PDF.
import { readSession } from '../lib/auth.js';
import { parseCompany } from '../lib/jobs.js';
import { receiptResponse } from './jobs.js';
import { json, notFound, nowMs } from '../lib/util.js';
import { computeBill, receiptNo, jobNo, JOB_TYPES, PAY_METHODS } from '../../public/shared/core.js';

async function load(env, token) {
  if (!/^[a-f0-9]{24}$/.test(token || '')) throw notFound('Receipt not found');
  const p = await env.DB.prepare('SELECT * FROM payments WHERE verify_token = ?').bind(token).first();
  if (!p) throw notFound('Receipt not found. It may be fake.');
  const company = parseCompany(await env.DB.prepare('SELECT * FROM companies WHERE id = ?').bind(p.company_id).first());
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(p.job_id).first();
  return { p, company, job };
}

export async function verify({ request, env, params }) {
  const { p, company, job } = await load(env, params.token);
  const now = nowMs(env);
  const bill = computeBill(job, company, now);
  const pound = await readSession(env, request, 'pound');
  let poundHere = false;
  if (pound) {
    const place = await env.DB.prepare('SELECT company_id FROM places WHERE id = ? AND active = 1').bind(pound.place_id).first();
    poundHere = place?.company_id === company.id;
  }
  const newer = await env.DB.prepare('SELECT COUNT(*) AS n FROM payments WHERE job_id = ? AND receipt_no > ? AND void = 0').bind(job.id, p.receipt_no).first();
  return json({
    receipt: {
      no: receiptNo(p.receipt_no), paid_at: p.paid_at, amount_minor: p.amount_minor, method: PAY_METHODS[p.method] || p.method,
      void: !!p.void, newer_receipts: newer.n,
    },
    company: { name: company.name, phone: company.phone, currency: company.currency, timezone: company.timezone },
    job: {
      id: poundHere ? job.id : undefined,
      job_no: jobNo(job.job_no), type: JOB_TYPES[job.type], plate: job.plate, make: job.make, model: job.model, colour: job.colour,
      vehicle_desc: job.vehicle_desc, status: job.status, released_at: job.released_at,
      held_at: job.status === 'held' ? (job.held_kind === 'pound' ? job.pound_name || 'the pound' : 'the tow company\'s yard') : null,
    },
    now: { total: bill.total, paid: bill.paid, balance: bill.balance, paid_in_full: bill.balance <= 0, release_approved: !!job.release_approved },
    pound_here: poundHere,
  });
}

export async function pdf({ env, params, baseUrl }) {
  const { p, company } = await load(env, params.token);
  return receiptResponse(env, company, p, baseUrl);
}

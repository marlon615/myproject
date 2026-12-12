// Whether a worker's account is usable. No card payments: the owner marks payments by hand.
// Order: owner switched off -> off. Paid up -> active. In trial -> trial.
// A few grace days after the paid period or trial ends -> grace (works, with a warning).
// After that -> unpaid: the app, booking link and AI replies all switch off.
import { addDays, daysBetween } from './time.js';

export function graceDays(env) {
  const n = Number(env?.GRACE_DAYS);
  return Number.isFinite(n) && n >= 0 ? n : 3;
}

export function trialDays(env) {
  const n = Number(env?.TRIAL_DAYS);
  return Number.isFinite(n) && n >= 0 ? n : 14;
}

export function accessState(worker, today, env) {
  if (worker.status === 'off') return { state: 'off', usable: false, until: null };
  if (worker.paid_until && worker.paid_until >= today) return { state: 'active', usable: true, until: worker.paid_until };
  if (worker.trial_ends && worker.trial_ends >= today) return { state: 'trial', usable: true, until: worker.trial_ends };
  const lastCovered = [worker.paid_until, worker.trial_ends].filter(Boolean).sort().pop();
  if (lastCovered) {
    const graceEnd = addDays(lastCovered, graceDays(env));
    if (today <= graceEnd) return { state: 'grace', usable: true, until: graceEnd, daysLeft: daysBetween(today, graceEnd) };
  }
  return { state: 'unpaid', usable: false, until: lastCovered };
}

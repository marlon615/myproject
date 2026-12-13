// Is a company's account usable today? Trial, paid, a short grace period, then paused until paid.
import { addDays } from '../../public/shared/core.js';

export function accessState(company, today, env) {
  const grace = Number(env.GRACE_DAYS || 3);
  if (company.status === 'off') return { state: 'off', usable: false, until: null };
  if (company.paid_until && company.paid_until >= today) return { state: 'paid', usable: true, until: company.paid_until };
  if (!company.paid_until && company.trial_ends >= today) return { state: 'trial', usable: true, until: company.trial_ends };
  const lastDay = company.paid_until && company.paid_until > company.trial_ends ? company.paid_until : company.trial_ends;
  if (addDays(lastDay, grace) >= today) return { state: 'grace', usable: true, until: addDays(lastDay, grace) };
  return { state: 'locked', usable: false, until: lastDay };
}

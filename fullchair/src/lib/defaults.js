// Service suggestions shown on the sign-up screen. Prices are always set by the barber: FullChair never
// fills in a price, so a booking link never goes live showing $0.
export const STARTER_SERVICES = [
  { name: 'Haircut', duration_min: 45, rebook_weeks: 3 },
  { name: 'Haircut and beard', duration_min: 60, rebook_weeks: 3 },
  { name: 'Beard trim', duration_min: 20, rebook_weeks: 2 },
  { name: 'Kids cut', duration_min: 30, rebook_weeks: 3 },
  { name: 'Lineup', duration_min: 15, rebook_weeks: 2 },
];

/** How many weeks until a client usually comes back for a service, used for rebook nudges. */
export function rebookWeeksFor(name) {
  const hit = STARTER_SERVICES.find((s) => s.name.toLowerCase() === String(name || '').trim().toLowerCase());
  return hit ? hit.rebook_weeks : 3;
}

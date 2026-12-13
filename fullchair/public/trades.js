// Kinds of work FullChair is set up for. Shared by the sign-up page, the app, the owner page and the server.
// Each starter is [service name, length in minutes, weeks until a rebook reminder (null for none)].
// Prices are never filled in: every business sets its own.
export const TRADES = [
  { key: 'barber', label: 'Barber', rebook: 3, starters: [['Haircut', 45, 3], ['Haircut and beard', 60, 3], ['Beard trim', 20, 2], ['Kids cut', 30, 3], ['Lineup', 15, 2]] },
  { key: 'hairstylist', label: 'Hairstylist', rebook: 6, starters: [['Wash and style', 60, 4], ['Cut and style', 60, 6], ['Color', 120, 8], ['Silk press', 90, 4], ['Treatment', 45, 6]] },
  { key: 'braider', label: 'Braider', rebook: 6, starters: [['Box braids', 300, 6], ['Knotless braids', 360, 6], ['Cornrows', 120, 3], ['Twists', 240, 5], ['Take down', 90, null]] },
  { key: 'nails', label: 'Nail tech', rebook: 3, starters: [['Gel manicure', 60, 3], ['Acrylic full set', 90, 3], ['Fill', 60, 2], ['Pedicure', 60, 4], ['Nail art', 30, 3]] },
  { key: 'lashes', label: 'Lash artist', rebook: 3, starters: [['Classic full set', 120, 3], ['Volume full set', 150, 3], ['Lash fill', 60, 2], ['Lash lift', 60, 6], ['Brow shaping', 30, 4]] },
  { key: 'makeup', label: 'Makeup artist', rebook: null, starters: [['Soft glam', 60, null], ['Full glam', 90, null], ['Bridal makeup', 120, null], ['Makeup lesson', 90, null]] },
  { key: 'tattoo', label: 'Tattoo artist', rebook: null, starters: [['Consultation', 30, null], ['Small tattoo', 60, null], ['Medium tattoo', 180, null], ['Touch-up', 60, null]] },
  { key: 'massage', label: 'Massage therapist', rebook: 4, starters: [['60-minute massage', 60, 4], ['90-minute massage', 90, 4], ['Deep tissue massage', 60, 4], ['Hot stone massage', 90, 6]] },
  { key: 'trainer', label: 'Personal trainer', rebook: 1, starters: [['Training session', 60, 1], ['30-minute session', 30, 1], ['Fitness assessment', 45, 8], ['Group session', 60, 1]] },
  { key: 'tutor', label: 'Tutor', rebook: 1, starters: [['One-hour lesson', 60, 1], ['30-minute lesson', 30, 1], ['Exam prep', 90, 1], ['Homework help', 45, 1]] },
  { key: 'cleaner', label: 'Cleaner', rebook: 2, starters: [['Standard clean', 120, 2], ['Deep clean', 240, 8], ['Move-out clean', 300, null], ['Office clean', 120, 1]] },
  { key: 'doctor', label: 'Doctor', rebook: null, starters: [['Consultation', 30, null], ['Follow-up visit', 20, null], ['Check-up', 30, 52], ['Video visit', 20, null]] },
  { key: 'dentist', label: 'Dentist', rebook: null, starters: [['Check-up and cleaning', 60, 26], ['Consultation', 30, null], ['Filling', 60, null], ['Teeth whitening', 90, null]] },
  { key: 'therapist', label: 'Therapist', rebook: 1, starters: [['Therapy session', 50, 1], ['First consultation', 30, null], ['Couples session', 60, 1]] },
  { key: 'other', label: 'Other (type your own)', rebook: null, starters: [['Appointment', 60, null], ['Consultation', 30, null], ['Follow-up', 30, null]] },
];

// Kinds of work saved by older versions, so those accounts still show a name.
const OLD = { hair: 'Hairstylist', makeup: 'Makeup artist', hair_makeup: 'Hair and makeup', lashes: 'Lash artist' };

export const TRADE_KEYS = TRADES.map((t) => t.key);
export const OLD_TRADE_KEYS = Object.keys(OLD);

export function tradeFor(key) {
  return TRADES.find((t) => t.key === key) || null;
}

/** The kind of work as people should read it. "Other" shows what the business typed. */
export function tradeName(key, label) {
  if (key === 'other') return (label && String(label).trim()) || 'Other';
  const t = tradeFor(key);
  return t ? t.label : (OLD[key] || key || '');
}

/** Weeks until a rebook reminder for a service name, looked up for this kind of work first. */
export function rebookWeeksFor(name, trade) {
  const n = String(name || '').trim().toLowerCase();
  const own = tradeFor(trade);
  const lists = own ? [own, ...TRADES.filter((t) => t !== own)] : TRADES;
  for (const t of lists) {
    const hit = t.starters.find(([s]) => s.toLowerCase() === n);
    if (hit) return hit[2];
  }
  return own ? own.rebook : 3;
}

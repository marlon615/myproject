// Countries FullChair supports: phone code and time zone. Money is always US dollars. Used by the pages and by the server.
// The United States is the default. "area" is the single area code of a one-area-code country, so a
// 7-digit local number can be completed. Time zones: the first one is the country's main zone.
export const COUNTRIES = [
  { code: 'US', name: 'United States', dial: '1', currency: 'USD', zones: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'America/Detroit', 'America/Boise', 'America/Indiana/Indianapolis', 'America/Kentucky/Louisville', 'America/Juneau', 'America/Puerto_Rico'] },
  { code: 'CA', name: 'Canada', dial: '1', currency: 'USD', zones: ['America/Toronto', 'America/Vancouver', 'America/Edmonton', 'America/Winnipeg', 'America/Halifax', 'America/Regina', 'America/St_Johns'] },
  { code: 'GB', name: 'United Kingdom', dial: '44', currency: 'USD', zones: ['Europe/London'] },
  { code: 'BS', name: 'Bahamas', dial: '1', area: '242', currency: 'USD', zones: ['America/Nassau'] },
  { code: 'BB', name: 'Barbados', dial: '1', area: '246', currency: 'USD', zones: ['America/Barbados'] },
  { code: 'BM', name: 'Bermuda', dial: '1', area: '441', currency: 'USD', zones: ['Atlantic/Bermuda'] },
  { code: 'KY', name: 'Cayman Islands', dial: '1', area: '345', currency: 'USD', zones: ['America/Cayman'] },
  { code: 'GY', name: 'Guyana', dial: '592', currency: 'USD', zones: ['America/Guyana'] },
  { code: 'JM', name: 'Jamaica', dial: '1', area: '876', currency: 'USD', zones: ['America/Jamaica'] },
  { code: 'TT', name: 'Trinidad and Tobago', dial: '1', area: '868', currency: 'USD', zones: ['America/Port_of_Spain'] },
];

export const DEFAULT_COUNTRY = 'US';

// FullChair works in US dollars everywhere, in every country: prices, payments, receipts and the plan.
export const DEFAULT_CURRENCY = 'USD';
export const CURRENCY_SYMBOL = { USD: 'US$' };

export function country(code) {
  return COUNTRIES.find((c) => c.code === code) || COUNTRIES.find((c) => c.code === DEFAULT_COUNTRY);
}

export function isCountry(code) {
  return COUNTRIES.some((c) => c.code === code);
}

/** The time zone to use: the device's own zone when it belongs to the picked country, otherwise the country's main zone. */
export function zoneFor(code, detected) {
  const c = country(code);
  return detected && c.zones.includes(detected) ? detected : c.zones[0];
}

/** Every zone we know, with its country, for the time zone picker. */
export function allZones() {
  return COUNTRIES.flatMap((c) => c.zones.map((z) => ({ zone: z, country: c.code })));
}

/** What a phone number looks like in this country, for placeholders. */
export function phoneExample(code) {
  const c = country(code);
  if (c.code === 'GB') return '07400 123456';
  if (c.code === 'GY') return '600 1234';
  return '(555) 123-4567';
}

/**
 * Turn what someone typed into digits with the country code, no plus sign (E.164 without "+").
 * A number that starts with + or 00 is taken as international. Otherwise the country's rules apply.
 * Returns null when it can't be a real number for that country.
 */
export function normalizePhone(value, code = DEFAULT_COUNTRY) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  let d = raw.replace(/[^\d]/g, '');
  if (!d) return null;
  if (raw.startsWith('+') || d.startsWith('00')) {
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('1')) return d.length === 11 ? d : null;
    return d.length >= 8 && d.length <= 15 ? d : null;
  }
  const c = country(code);
  if (c.dial === '1') {
    if (d.length === 11 && d.startsWith('1')) return d;
    if (d.length === 10) return '1' + d;
    if (d.length === 7 && c.area) return '1' + c.area + d;
    return null;
  }
  if (c.code === 'GB') {
    if (d.startsWith('44') && (d.length === 12 || d.length === 11)) return d;
    if (d.startsWith('0')) d = d.slice(1);
    return d.length === 10 || d.length === 9 ? '44' + d : null;
  }
  if (c.code === 'GY') {
    if (d.startsWith('592') && d.length === 10) return d;
    return d.length === 7 ? '592' + d : null;
  }
  return null;
}

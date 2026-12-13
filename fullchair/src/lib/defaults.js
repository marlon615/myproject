// Service suggestions shown on the sign-up screen, by kind of work. Prices are always set by the business:
// FullChair never fills in a price, so a booking link never goes live showing $0.
import { TRADES, rebookWeeksFor } from '../../public/trades.js';

export const STARTER_SERVICES = Object.fromEntries(TRADES.map((t) => [t.key, t.starters.map(([name, duration_min, rebook_weeks]) => ({ name, duration_min, rebook_weeks }))]));

export { rebookWeeksFor };

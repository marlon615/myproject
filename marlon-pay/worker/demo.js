/**
 * The public Marlon Pay demo: "Demo Store", with its two demo links (public by design), sample Jamaican suppliers and
 * the last two weeks of signed cash payments. It lives in its own Durable Object (never the real stores' one) and is
 * put back to this sample data every night at 2 AM Jamaica time (07:00 UTC: Jamaica has no daylight saving).
 * Supplier names are sample data for the demo; invoice numbers, amounts, phone numbers (876 555 …) and signatures are
 * made up.
 */
import { SIGNATURES } from "./demo-signatures.js";

export const DEMO_OWNER_KEY = "de30de30de30de30de30de30de30de30"; // the Demo Owner link
export const DEMO_PAY_KEY = "de31de31de31de31de31de31de31de31";   // the Demo Store Pay link
export const DEMO_STORE_ID = "demostore";
// Change this whenever the sample data changes: the demo then reloads it at once (not only at the next nightly reset).
export const DEMO_SEED_VERSION = "2026-11-22b";
export const DEMO_DAILY_PAYMENTS = 300;   // visitors' payments a day, at most (then "the demo is full for today")
export const DEMO_MAX_SUPPLIERS = 150;    // suppliers in all, at most (visitors can add a few)

/** The most recent 2 AM in Jamaica (07:00 UTC) at or before `now` (ms) → ms. */
export function lastReset(now = Date.now()) {
  const d = new Date(now), b = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 7);
  return now >= b ? b : b - 864e5;
}

// [name, phone, invoice prefix, usual amount from, to (JMD, whole dollars)]
const SUPPLIERS = [
  ["GraceKennedy Foods", "876 555 0101", "GK", 35000, 165000],
  ["Wisynco", "876 555 0102", "WIS", 28000, 140000],
  ["LASCO Distributors", "876 555 0103", "LAS", 22000, 120000],
  ["Seprod", "876 555 0104", "SEP", 18000, 95000],
  ["National Baking Company", "876 555 0105", "NBC", 12000, 46000],
  ["Jamaica Producers", "876 555 0106", "JP", 15000, 70000],
  ["Caribbean Broilers", "876 555 0107", "CB", 30000, 125000],
  ["Red Stripe", "876 555 0108", "RS", 40000, 180000],
  ["J. Wray & Nephew", "876 555 0109", "JWN", 35000, 150000],
  ["Salada Foods", "876 555 0110", "SAL", 9000, 38000],
  ["Excelsior Biscuits", "876 555 0111", "EXC", 8000, 32000],
  ["Trade Winds Citrus", "876 555 0112", "TWC", 10000, 42000],
  ["Serge Island Dairies", "876 555 0113", "SID", 12000, 52000],
  ["Juici Patties", "876 555 0114", "JUI", 7000, 26000],
  ["Holiday Snacks", "876 555 0115", "HOL", 6000, 24000],
  ["Soft Drinks Distributor – Kingston", "876 555 0116", "SDD", 20000, 85000],
  ["Bread Man – May Pen Route", "876 555 0117", "BRD", 3000, 9500],
  ["Ice Man – Spanish Town Ice", "876 555 0118", "ICE", 1500, 4800],
  ["Coconut Water Vendor – Portland", "876 555 0119", "CW", 2500, 8000],
  ["Fish Vendor – Old Harbour Bay", "876 555 0120", "FSH", 6000, 22000],
  ["Egg Farm – St. Elizabeth", "876 555 0121", "EGG", 5000, 18000],
  ["Produce – Coronation Market", "876 555 0122", "PRD", 4000, 16000],
  ["Yam & Ground Provisions – Trelawny", "876 555 0123", "YAM", 5000, 20000],
  ["Plantain Chips – Linstead", "876 555 0124", "PCH", 3000, 11000],
  ["Bag Juice Supplier", "876 555 0125", "BJ", 2000, 7000],
  ["Charcoal – Clarendon", "876 555 0126", "CHR", 2500, 9000],
  ["Cooking Gas Cylinders", "876 555 0127", "GAS", 8000, 26000],
  ["Water – 5 Gallon Bottles", "876 555 0128", "WTR", 3000, 12000],
  ["Hard Dough Bakery – May Pen", "876 555 0129", "HDB", 4000, 14000],
  ["Bulla & Toto – Home Bakery", "876 555 0130", "BUL", 2000, 6500],
  ["Pastry Shop – Half Way Tree", "876 555 0131", "PST", 3500, 12000],
  ["Cleaning Supplies Depot", "876 555 0132", "CLN", 6000, 24000],
  ["Paper Bags & Packaging", "876 555 0133", "PKG", 4000, 15000],
  ["Phone Credit Dealer", "876 555 0134", "PCD", 10000, 40000],
  ["Rice & Flour Wholesale – Downtown", "876 555 0135", "RFW", 20000, 90000],
  ["Sugar Wholesale – Monymusk", "876 555 0136", "SUG", 12000, 48000],
  ["Cornmeal & Peas – Wholesale", "876 555 0137", "CMP", 8000, 30000],
  ["Scotch Bonnet Pepper Farmer", "876 555 0138", "PEP", 1500, 6000],
  ["Callaloo & Greens Farmer", "876 555 0139", "CAL", 1500, 5500],
  ["Ackee Supplier – St. Mary", "876 555 0140", "ACK", 3000, 12000],
];
// How often each supplier is paid in the sample fortnight (the bread man and the ice man come most days).
const WEIGHTS = { "BRD": 5, "ICE": 4, "WIS": 3, "GK": 2, "LAS": 2, "NBC": 2, "CW": 2, "SEP": 2, "CB": 2, "RS": 1 };

/** The sample suppliers and the ~30 signed payments of the 14 days before `resetAt` (ms). Deterministic per day. */
export function demoSeed(resetAt) {
  let seed = Math.floor(resetAt / 864e5) * 2654435761 >>> 0;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const at = new Date(resetAt).toISOString();
  const suppliers = SUPPLIERS.map(([name, phone], i) => ({ id: `su_demo${String(i + 1).padStart(2, "0")}`, name, phone, notes: "", archived: false, updatedAt: at }));
  const pool = SUPPLIERS.flatMap(([, , prefix], i) => Array(WEIGHTS[prefix] || 1).fill(i));
  const payouts = [];
  const JAM = 5 * 3600e3; // Jamaica is UTC−5 all year
  const today = new Date(resetAt - JAM); // the Jamaica date of the reset (its 2 AM)
  for (let n = 0; n < 30; n++) {
    const daysAgo = 1 + Math.floor((n / 30) * 13 + rnd() * 0.9); // yesterday back to 14 days ago, spread evenly
    const minutes = 7 * 60 + 30 + Math.floor(rnd() * 600);         // 7:30 AM – 5:30 PM, Jamaica time
    const local = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - daysAgo, 0, minutes);
    const i = pool[Math.floor(rnd() * pool.length)];
    const [name, , prefix, lo, hi] = SUPPLIERS[i];
    const amount = Math.round((lo + rnd() * (hi - lo)) / 50) * 50;
    payouts.push({
      id: `po_demo${String(n + 1).padStart(2, "0")}`, supplierId: suppliers[i].id, supplierName: name,
      date: new Date(local).toISOString().slice(0, 10), invoiceNo: `${prefix}-${10000 + Math.floor(rnd() * 89999)}`, amountCents: amount * 100,
      staffName: "Store pay device", signedAt: new Date(local + JAM).toISOString(), fromMarlon: null, signature: SIGNATURES[i % SIGNATURES.length],
    });
  }
  payouts.sort((a, b) => a.signedAt.localeCompare(b.signedAt));
  return { suppliers, payouts };
}

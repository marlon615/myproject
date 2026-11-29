/**
 * A made-up business for the tests (the app itself ships blank: each business types its own on first open).
 *   const { BUSINESS, setUp } = require("./fixture.cjs");
 *   await page.goto(url); await setUp(page);          // fills the first-run setup screen and taps "Start invoicing"
 * Products cover: list prices per item, per pound, per dozen and per bag; no price; a Small/Large pair.
 */
const BUSINESS = Object.freeze({
  name: "Island Fresh Distributors",
  address: "8 Harbour Street\nKingston",
  phone: "876 555 0123",
  products: Object.freeze([
    { name: "Mango Juice", price: "250", unit: "each" },
    { name: "Carrot Juice", price: "250", unit: "each" },
    { name: "Coconut Water", price: "180", unit: "each" },
    { name: "Ginger Beer", price: "150", unit: "each" },
    { name: "Small Patty", price: "", unit: "each" },
    { name: "Large Patty", price: "", unit: "each" },
    { name: "Sweet Potato", price: "120", unit: "lb" },
    { name: "Yellow Yam", price: "", unit: "lb" },
    { name: "Eggs", price: "480", unit: "dozen" },
    { name: "Hard Dough Bread", price: "320", unit: "each" },
    { name: "Rice", price: "1500", unit: "bag" },
    { name: "Scallion", price: "", unit: "each" },
  ]),
});

/** Completes the first-run setup screen with `b` and waits for the invoice screen. */
async function setUp(page, b = BUSINESS) {
  await page.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 });
  await acceptTerms(page);
  await chooseType(page, b.type || "deliveries"); // a new company first picks its business type (the made-up business delivers)
  if (await page.getAttribute("#setup-name", "readonly") === null) await page.fill("#setup-name", b.name); // a team rep's company is filled in and locked
  await page.fill("#setup-address", b.address || "");
  await page.fill("#setup-phone", b.phone || "");
  const rows = () => page.locator(".setup-prow");
  for (let i = 0; i < b.products.length; i++) {
    if (i >= await rows().count()) await page.click(".setup-add");
    const r = rows().nth(i), p = b.products[i];
    await r.locator(".setup-pname").fill(p.name);
    await r.locator(".setup-pprice").fill(p.price || "");
    await r.locator(".setup-punit").selectOption(p.unit || "each");
  }
  if (b.type === "rentals") for (let i = 0; i < b.products.length; i++) if (b.products[i].lost) await rows().nth(i).locator(".setup-plost").fill(b.products[i].lost);
  await page.click(".setup-start");
  await page.waitForSelector("#invoice-screen:not([hidden])", { timeout: 10000 });
  await page.waitForFunction((n) => document.getElementById("company-name")?.textContent === n, b.name, { timeout: 5000 });
}

/** Ticks "I have read and agree" and taps "I agree" on the terms screen for `which` ("marlon" | "pro"). */
async function agreeTo(page, which) {
  await page.waitForFunction((w) => !document.querySelector(`[data-which="${w}"] .terms-loading`), which, { timeout: 10000 });
  if (!(await page.locator(`#terms-tick-${which}:checked`).count())) await page.check(`#terms-tick-${which}`);
  await page.click(`#terms-agree-${which}`);
  await page.waitForSelector(`[data-which="${which}"]`, { state: "detached", timeout: 10000 });
}
/**
 * Waits until the page settles on one of `done` (CSS selectors) or a terms screen, agreeing to the terms screens in
 * `which` on the way. → true if it agreed to anything. (Polls, so a reload in between can't fool it.)
 */
async function settleAgreeing(page, done, which, timeout) {
  const end = Date.now() + timeout;
  let agreed = false, seen = 0;
  while (Date.now() < end) {
    let shown = null;
    try {
      shown = await page.evaluate(({ done, which }) => {
        for (const w of which) if (document.getElementById(`terms-agree-${w}`)) return `terms:${w}`;
        const vis = (e) => e && !e.hidden && e.getClientRects().length > 0;
        return done.some((sel) => vis(document.querySelector(sel))) ? "done" : null;
      }, { done, which });
    } catch { shown = null; } // navigating
    if (shown?.startsWith("terms:")) { await agreeTo(page, shown.slice(6)); agreed = true; seen = 0; continue; }
    if (shown === "done" && ++seen >= 2) return agreed;
    if (shown !== "done") seen = 0;
    await page.waitForTimeout(150);
  }
  throw new Error(`Timed out waiting for ${done.join(", ")} (or a terms screen)`);
}
/** A solo business's phone shows the Marlon terms first (once): agree, then carry on to setup or the invoice screen. */
const acceptTerms = (page, { timeout = 15000 } = {}) => settleAgreeing(page, ["#setup-name", "#setup-choose", "#invoice-screen:not([hidden])"], ["marlon"], timeout);
/**
 * A new company's first screen is only "What kind of business are you?": tap `type` to open its setup screen.
 * (A phone whose company already chose, or a setup closed half-way, goes straight to the setup screen.)
 */
async function chooseType(page, type = "deliveries") {
  await page.waitForSelector("#setup-choose, #setup-name", { timeout: 15000 });
  if (await page.locator("#setup-choose").count()) await page.click(`#setup-type-${type}`);
  await page.waitForSelector("#setup-name", { timeout: 10000 });
}
/** The boss dashboard after signing in: agree to the Marlon terms (and, if asked, the Pro terms) for the company. */
const acceptBossTerms = (page, { pro = false, timeout = 15000 } = {}) => settleAgreeing(page, ["#boss-reps", ".boss-error", ".gate"], pro ? ["marlon", "pro"] : ["marlon"], timeout)
  .then(async (a) => { if (pro && await page.locator("#terms-agree-pro").count()) { await agreeTo(page, "pro"); return true; } return a; });

/** A personal link's key for the tests (the local test server lets any well-formed key work on up to 100 phones). */
const TEST_KEY = "0123456789abcdef0123456789abcdef";
/** The app's address as a buyer first opens it: their personal link. */
const appUrl = (srv, extra = "") => `${srv.url}/?${extra ? extra + "&" : ""}k=${TEST_KEY}`;

module.exports = { BUSINESS, setUp, acceptTerms, chooseType, acceptBossTerms, agreeTo, TEST_KEY, appUrl };

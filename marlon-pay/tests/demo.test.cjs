/**
 * The public Marlon Pay demo, end to end: the real Marlon Pay Worker and the real Marlon Worker (maker's console) under
 * `wrangler dev` with fresh local storage, on an iPhone-sized phone and an Android-sized phone (Chromium with each
 * phone's screen, touch and browser identity: this machine has no Safari engine).
 * Covers the two demo links (no sign-up, no device lock, no PIN), the sample data, recording a payment and seeing it on
 * the Demo Owner dashboard, the PDF, the gold banner and the WhatsApp button, separation from real stores and the
 * maker's console, and the nightly reset.   Usage: node tests/demo.test.cjs
 */
const { chromium, devices } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os"), crypto = require("crypto");

const ROOT = path.join(__dirname, ".."), APP = path.join(ROOT, "..", "marlon-app"), OUT = path.join(__dirname, "output");
const WRANGLER = path.join(ROOT, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
const PAY = "http://localhost:8881", MARLON = "http://localhost:8882";
const IPHONE = { ...devices["iPhone 15"], defaultBrowserType: undefined }, ANDROID = { ...devices["Pixel 7"], defaultBrowserType: undefined };
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const post = (base, p, body, token) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const jamaicaToday = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

function startDev(cwd, port, inspector, vars, stateDir, extra = []) {
  const log = [];
  const child = spawn(WRANGLER, ["dev", "--port", String(port), "--inspector-port", String(inspector), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn", ...extra,
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => log.push(String(d))); child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => { for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://localhost:${port}/`)).status) return; } catch {} await new Promise((r) => setTimeout(r, 500)); } throw new Error(`wrangler dev (${cwd}) didn't start:\n${log.join("")}`); })();
  return { ready, log, stop: () => new Promise((ok) => { child.once("exit", ok); child.kill("SIGTERM"); setTimeout(() => { child.kill("SIGKILL"); ok(); }, 5000); }) };
}
async function sign(page) {
  const c = page.locator("#sign-canvas"); await c.scrollIntoViewIfNeeded();
  const b = await c.boundingBox();
  await page.mouse.move(b.x + 40, b.y + b.height * 0.6); await page.mouse.down();
  for (let i = 1; i <= 18; i++) await page.mouse.move(b.x + 40 + i * 14, b.y + b.height * 0.6 - Math.sin(i / 2) * 30);
  await page.mouse.up();
}
const settle = (page, sel) => page.waitForFunction((s) => document.querySelector(s) || (document.querySelector(".gate h1") && !/Setting up|Marlon Pay$/.test(document.querySelector(".gate h1").textContent)), sel, { timeout: 20000 });

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const dir of [ROOT, APP]) check(spawnSync(process.execPath, [path.join(dir, "scripts", dir === ROOT ? "build.cjs" : "build-worker.cjs")], { cwd: dir }).status === 0, `${path.basename(dir)} builds`);
  // The nightly reset time: 2 AM Jamaica (UTC−5, no daylight saving) = 07:00 UTC.
  const { lastReset, demoSeed } = await import(path.join(ROOT, "worker", "demo.js"));
  const at = (s) => Date.parse(s);
  check(lastReset(at("2026-11-22T06:59:00Z")) === at("2026-11-21T07:00:00Z") && lastReset(at("2026-11-22T07:00:00Z")) === at("2026-11-22T07:00:00Z") && lastReset(at("2026-07-01T12:00:00Z")) === at("2026-07-01T07:00:00Z"),
    "the reset time is 2 AM Jamaica time (07:00 UTC) every day, summer and winter");
  const seed = demoSeed(at("2026-11-22T07:00:00Z"));
  const names = seed.suppliers.map((s) => s.name).join(" | ");
  check(seed.suppliers.length === 40 && ["GraceKennedy", "Wisynco", "LASCO", "Seprod", "Bread Man", "Ice"].every((n) => names.includes(n)), "40 sample suppliers, including GraceKennedy, Wisynco, LASCO, Seprod, a bread man and an ice supplier");
  const days = new Set(seed.payouts.map((p) => p.date));
  check(seed.payouts.length === 30 && seed.payouts.every((p) => p.date >= "2026-11-08" && p.date <= "2026-11-21" && /^[A-Z0-9]+-\d{5}$/.test(p.invoiceNo) && p.amountCents >= 150000 && p.signature.startsWith("data:image/png;base64,") && /T(1[2-9]|2[0-2]):/.test(p.signedAt)) && days.size >= 10,
    "30 sample payments over the 2 weeks before the reset (never in the future), each with an invoice number, a JMD amount, a date, a daytime time and a signature", `${days.size} different days`);

  const payState = fs.mkdtempSync(path.join(os.tmpdir(), "demo-")), appState = fs.mkdtempSync(path.join(os.tmpdir(), "demoapp-"));
  const payDev = startDev(ROOT, 8881, 9381, { ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), DEMO_ENABLED: "1" }, payState, ["--test-scheduled"]); // (the demo is off unless switched on)
  await payDev.ready;
  const appDev = startDev(APP, 8882, 9382, { PAY_ORIGIN: PAY }, appState);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
  try {
    await appDev.ready;
    // A real store too (to show the demo never touches it).
    const token = (await (await post(MARLON, "/api/console/claim", { passcode: "demo-test-passcode" })).json()).token;
    const real = (await (await post(MARLON, "/api/console/pay", { name: "Real Shop" }, token)).json()).store;
    await post(MARLON, "/api/console/pay/set", { id: real.id, paid: true }, token);

    // ── The two demo links ────────────────────────────────────────────────────────────────────────────────────
    const r1 = await fetch(`${PAY}/demo/owner`, { redirect: "manual" }), r2 = await fetch(`${PAY}/demo/pay`, { redirect: "manual" });
    check(r1.status === 302 && /\/\?k=[0-9a-f]{32}&here=1$/.test(r1.headers.get("location")) && r2.status === 302 && r1.headers.get("location") !== r2.headers.get("location"), "/demo/owner and /demo/pay are two different demo links");

    // iPhone: the Demo Store Pay link, straight in Safari (no sign-up, no Home Screen step).
    const ictx = await browser.newContext({ ...IPHONE });
    const I = await ictx.newPage(); watch(I, "iPhone pay");
    await I.goto(`${PAY}/demo/pay`);
    await settle(I, "#sup-add");
    check(await I.locator("#sup-add").count() === 1 && /Demo Store/.test(await I.textContent(".brand")), "iPhone: the Demo Store Pay link opens the Pay screen at once (no sign-up, no payment, no Home Screen step)");
    check((await I.textContent("#demo-banner")).trim() === "Demo — try it out. Data resets every night.", "…with the gold banner at the top: “Demo — try it out. Data resets every night.”");
    const bg = await I.locator("#demo-banner").evaluate((e) => getComputedStyle(e).backgroundColor);
    check(/rgb\(230, 180, 34\)/.test(bg), "…in gold", bg);
    check((await I.textContent("#demo-cta")).trim() === "Want Marlon Pay for your store? Reply YES on WhatsApp" && (await I.getAttribute("#demo-cta", "href")).startsWith("https://wa.me/18762974636?text=YES"),
      "…and at the bottom “Want Marlon Pay for your store? Reply YES on WhatsApp”, opening WhatsApp to +1 876 297 4636 with YES", await I.getAttribute("#demo-cta", "href"));
    await I.evaluate(() => window.__paySync()); await I.goto(`${PAY}/#/`); await I.waitForSelector(".sup-row");
    check(/^40 suppliers/.test(await I.textContent("#sup-count")), "the 40 sample suppliers are there, A to Z", await I.textContent("#sup-count"));
    await I.screenshot({ path: path.join(OUT, "demo-1-iphone-pay.png") });
    // Record a payment: pick a supplier, invoice number and amount, sign, save.
    await I.fill("#sup-search", "bread man");
    await I.locator(".sup-row").first().click(); await I.click("#sup-pay");
    await I.waitForSelector("#pf-invoice");
    await I.fill("#pf-invoice", "BRD-77777"); await I.click("#pf-method-cash"); await I.fill("#pf-amount", "4,500"); await I.click("#pf-next");
    await I.waitForSelector("#sign-canvas"); await sign(I);
    await I.waitForFunction(() => !document.getElementById("sign-done").disabled);
    await I.click("#sign-done"); await I.waitForSelector(".rec-card");
    await I.evaluate(() => window.__paySync());
    check(/Saved and locked/.test(await I.textContent("main h1")) && (await I.evaluate(async () => (await import("/js/db.js")).payouts.all())).find((p) => p.invoiceNo === "BRD-77777")?.synced === true,
      "iPhone: a visitor records a payment to the bread man ($4,500), the supplier signs, and it's saved and sent");
    await I.screenshot({ path: path.join(OUT, "demo-2-iphone-saved.png") });

    // Android: the Demo Owner link: the dashboard, no PIN.
    const actx = await browser.newContext({ ...ANDROID, acceptDownloads: true });
    const A = await actx.newPage(); watch(A, "Android owner");
    await A.goto(`${PAY}/demo/owner`);
    await settle(A, "#od-today");
    check(await A.locator("#od-today").count() === 1 && await A.locator("#pin-title").count() === 0 && await A.locator("#od-lock").count() === 0 && /locked with the owner's PIN/.test(await A.textContent("#od-demo-pin")),
      "Android: the Demo Owner link opens the boss dashboard straight away, no PIN (it says real stores use the owner's PIN)");
    check((await A.textContent("#demo-banner")).trim() === "Demo — try it out. Data resets every night." && await A.locator("#demo-cta").count() === 1, "…with the gold banner at the top and the WhatsApp button at the bottom");
    for (let i = 0; i < 6 && (await A.textContent("#od-today strong")) !== "$4,500.00"; i++) { await A.evaluate(() => window.__paySync()); await A.click("#nav-owner"); await A.waitForSelector("#od-today"); await A.waitForTimeout(300); }
    const tileW = await A.evaluate(() => [...document.querySelectorAll(".tile strong")].map((e) => e.scrollWidth <= e.clientWidth + 1 && e.getClientRects().length === 1));
    check(tileW.every(Boolean), "the dashboard totals each fit on one line (big JMD amounts don't break)");
    check(await A.textContent("#od-today strong") === "$4,500.00", "the iPhone's payment shows up on the Demo Owner dashboard right away (Today: $4,500.00)", await A.textContent("#od-today strong"));
    const recs = await A.evaluate(async () => (await import("/js/db.js")).payouts.all());
    check(recs.length === 31 && recs.filter((p) => p.id.startsWith("po_demo")).length === 30, "the dashboard has the 30 sample payments of the last 2 weeks, plus the new one", `${recs.length} payments`);
    await A.screenshot({ path: path.join(OUT, "demo-3-android-owner.png"), fullPage: true });
    // A sample payment's signature.
    await A.click("#nav-records"); await A.waitForSelector("#rec-list .rec-row");
    await A.locator("#rec-list .rec-row", { hasText: "BRD-77777" }).click();
    await A.waitForSelector(".rec-sig img");
    await A.goto(`${PAY}/#/record/${recs.find((p) => p.id.startsWith("po_demo")).id}`);
    await A.waitForSelector(".rec-sig img", { timeout: 10000 });
    check((await A.getAttribute(".rec-sig img", "src")).startsWith("data:image/png;base64,"), "the records open with their signatures (the new one, and the sample ones from the server)");
    // The PDF.
    await A.click("#nav-owner"); await A.waitForSelector("#od-pdf");
    await A.fill("#od-from", new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10)); await A.locator("#od-from").dispatchEvent("change");
    await A.waitForFunction(() => /31 payments/.test(document.getElementById("od-range-total")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
    const [dl] = await Promise.all([A.waitForEvent("download"), A.click("#od-pdf")]);
    const pdf = fs.readFileSync(await dl.path());
    check(pdf.subarray(0, 5).toString() === "%PDF-" && /\/Count 3/.test(pdf.toString("latin1")) && pdf.length > 80000, "the PDF download works (31 payments with signatures, over 3 pages)", `${pdf.length} bytes, ${(pdf.toString("latin1").match(/\/Count (\d+)/) || [])[1]} pages`);

    // Anyone can use the demo links: another iPhone, the same Pay link, at the same time.
    const I2 = await (await browser.newContext({ ...IPHONE })).newPage(); watch(I2, "iPhone 2");
    await I2.goto(`${PAY}/demo/pay`); await settle(I2, "#sup-add");
    check(await I2.locator("#sup-add").count() === 1, "a second phone opens the same demo link too (demo links aren't locked to one phone)");

    // ── Kept apart from real stores and the maker's console ───────────────────────────────────────────────────
    const stores = (await (await fetch(`${MARLON}/api/console/pay`, { headers: { Authorization: `Bearer ${token}` } })).json()).stores;
    check(stores.length === 1 && stores[0].name === "Real Shop" && stores[0].payouts === 0 && stores[0].suppliers === 0, "the maker's console never shows the demo (only the real store, with none of the demo's payments or suppliers)", stores.map((s) => s.name).join(", "));
    const realTry = await post(PAY, "/api/sync", { key: real.ownerLink.split("k=")[1], device: "a".repeat(32), cursor: 0, suppliers: [], payouts: [], notes: [] });
    check(realTry.status === 403, "a real store's link still needs its own device (the demo's open rules don't apply to real stores)");
    const demoLic = await I.evaluate(async () => (await import("/js/db.js")).meta.get("license"));
    check(demoLic.demo === true && demoLic.key !== real.ownerLink.split("k=")[1], "(the demo link is marked as the demo)");

    // ── Every night at 2 AM Jamaica time: back to the sample data ─────────────────────────────────────────────
    await I.goto(`${PAY}/#/supplier/new`); await I.fill("#sf-name", "Visitor Test Supplier"); await I.click("#sf-save"); await I.waitForSelector(".sup-row");
    await I.evaluate(() => window.__paySync());
    const fired = await fetch(`${PAY}/__scheduled?cron=0+7+*+*+*`);
    check(fired.ok, "the nightly reset runs on its schedule (cron 0 7 * * * = 2 AM Jamaica)", `HTTP ${fired.status}`);
    await A.waitForTimeout(500);
    await A.evaluate(() => window.__paySync()); await A.waitForTimeout(500); await A.click("#nav-owner"); await A.waitForSelector("#od-today");
    const after = await A.evaluate(async () => (await import("/js/db.js")).payouts.all());
    check(await A.textContent("#od-today strong") === "$0.00" && after.length === 30 && !after.some((p) => p.invoiceNo === "BRD-77777"), "after the reset the Demo Owner dashboard is clean again: the 30 sample payments, the visitor's payment gone", `${after.length} payments`);
    await I.goto(`${PAY}/#/`); await I.waitForSelector(".sup-row");
    await I.evaluate(() => window.__paySync()); // (the screen redraws itself once the sample data is back: no tap needed)
    await I.waitForFunction(() => /^40 suppliers/.test(document.getElementById("sup-count")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
    check(/^40 suppliers/.test(await I.textContent("#sup-count")) && await I.locator(".sup-row", { hasText: "Visitor Test Supplier" }).count() === 0, "…and the Pay screen is back to the 40 sample suppliers (a visitor's added supplier is gone)", await I.textContent("#sup-count"));
    check(jamaicaToday() > "2026-01-01", "(test clock sane)");

    // ── Phone layout ──────────────────────────────────────────────────────────────────────────────────────────
    for (const [pg, url, who] of [[I, `${PAY}/#/`, "iPhone Pay"], [A, `${PAY}/#/owner`, "Android dashboard"], [A, `${PAY}/#/records`, "Android records"]]) {
      await pg.goto(url); await pg.waitForTimeout(700);
      const sw = await pg.evaluate(() => [Math.max(document.documentElement.scrollWidth, innerWidth), screen.width]); // (a too-wide page also widens innerWidth on a phone)
      check(sw[0] <= Math.min(sw[1], pg.viewportSize().width), `no sideways scrolling: ${who} (${sw[1]} px)`, `${sw[0]}px`);
    }
    const se = await (await browser.newContext({ ...devices["iPhone SE"], defaultBrowserType: undefined })).newPage(); watch(se, "iPhone SE");
    await se.goto(`${PAY}/demo/pay`); await settle(se, "#sup-add");
    await se.waitForFunction(() => /^40 suppliers/.test(document.getElementById("sup-count")?.textContent || ""), null, { timeout: 10000 }).catch(() => {});
    check(/^40 suppliers/.test(await se.textContent("#sup-count").catch(() => "")), "a phone opening the demo for the first time shows the 40 suppliers by itself (no tap or reload needed)", await se.textContent("#sup-count").catch(() => ""));
    const m = await se.evaluate(() => ({ list: document.getElementById("sup-list").getBoundingClientRect().height, cta: document.getElementById("demo-cta").getBoundingClientRect().bottom, sw: document.documentElement.scrollWidth, w: innerWidth, h: innerHeight }));
    check(m.list >= 120 && m.cta <= m.h && m.sw <= m.w, "on a small iPhone SE the supplier list, Pay button and WhatsApp button all fit, no sideways scrolling", JSON.stringify(m));
    await se.screenshot({ path: path.join(OUT, "demo-4-iphone-se.png") });
    check(errors.length === 0, "no page errors", errors.join(" | "));
  } catch (e) {
    console.error(e); failures++;
    if (errors.length) console.log("page errors:", errors.join(" | "));
  } finally {
    await browser.close(); await appDev.stop(); await payDev.stop();
    fs.rmSync(payState, { recursive: true, force: true }); fs.rmSync(appState, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll demo checks passed");
  process.exit(failures ? 1 : 0);
})();

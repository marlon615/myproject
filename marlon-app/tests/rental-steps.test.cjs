/**
 * The 8 phone test steps for Rental mode, done exactly as written, on a fresh "Test Rentals" company, at iPhone size,
 * with the real Worker (wrangler dev, local SQLite). Each step has its own screenshot (tests/output/steps-N-*.png).
 *   1 Settings → Rentals: late fee + terms, Save, Back to invoice   2 tick items, cost if lost, condition + photo
 *   3 locked signature box + what's missing; fill contact (no ID photo)   4 dates and times, deposit, I agree, sign, Done
 *   5 Text / Email / Share PDF   6 dashboard: red overdue row, name and number apart, tap it
 *   7 Return check: back count, damaged, condition back, other charge, sign, Finish pickup   8 final invoice PDF
 */
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { chromium } = require("playwright");
const { setUp, BUSINESS, acceptBossTerms, chooseType } = require("./fixture.cjs");

const PORT = 8841, BASE = `http://localhost:${PORT}`;
const APP = path.join(__dirname, ".."), OUT = path.join(__dirname, "output");
const WRANGLER = path.join(APP, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const post = (p, body, token) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const row = (page, name) => page.locator(".prod-row", { hasText: name }).first();
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayOff = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const today = dayOff(0);

const RENTALS = { name: "Island Party Rentals", address: "4 Hope Road\nKingston", phone: "876 555 0177", type: "rentals",
  products: [{ name: "Folding chair", price: "2", unit: "each", lost: "25" }, { name: "Tent 20x20", price: "300", unit: "each", lost: "1500" }, { name: "Table", price: "10", unit: "each", lost: "" }] };

function startWorker(stateDir) {
  const log = [];
  const vars = { ALLOW_TEST_CLOCK: "1", ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64") };
  const child = spawn(WRANGLER, ["dev", "--port", String(PORT), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn",
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], {
    cwd: APP, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => log.push(String(d)));
  child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => {
    for (let i = 0; i < 120; i++) {
      try { const r = await fetch(`${BASE}/api/console/state`); if (r.status) return; } catch { /* not yet */ }
      await new Promise((ok) => setTimeout(ok, 500));
    }
    throw new Error(`wrangler dev didn't start:\n${log.join("")}`);
  })();
  return { ready, log, stop: () => new Promise((ok) => { child.once("exit", ok); child.kill("SIGTERM"); setTimeout(() => { child.kill("SIGKILL"); ok(); }, 5000); }) };
}
async function signOn(page, selector) {
  await page.locator(selector).scrollIntoViewIfNeeded();
  const b = await page.locator(selector).boundingBox();
  await page.mouse.move(b.x + 30, b.y + b.height * 0.6);
  await page.mouse.down();
  for (let i = 1; i <= 16; i++) await page.mouse.move(b.x + 30 + i * 14, b.y + b.height * 0.6 - Math.sin(i / 2) * 30);
  await page.mouse.up();
}
async function openDashboard(page, create) {
  await page.click("#owner-link");
  await page.waitForSelector(".dash-key, .dash-tablist");
  if (!create && !(await page.locator(".dash-key").isVisible().catch(() => false))) return;
  const pin = async () => { for (const d of "1357") await page.locator(`.dash-key[aria-label="${d}"]`).click(); };
  await pin();
  if (create) { await page.getByRole("button", { name: "Continue" }).click(); await page.waitForSelector("text=Enter the same PIN again"); await pin(); }
  await page.waitForSelector(".dash-kpi", { timeout: 8000 });
}
/** A small real JPEG made in the browser, as an upload (a stand-in for a phone photo). */
async function photoFile(page, color) {
  const b64 = await page.evaluate((c) => { const k = document.createElement("canvas"); k.width = 640; k.height = 480; const x = k.getContext("2d"); x.fillStyle = c; x.fillRect(0, 0, 640, 480); x.fillStyle = "#fff"; x.fillRect(200, 150, 240, 180); return k.toDataURL("image/jpeg", 0.8).split(",")[1]; }, color);
  return { name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(b64, "base64") };
}
/** Fills in a rental agreement's required parts (everything except "I agree"). */
async function fillAgreement(page, { name, due, items, deposit = "50", out = null }) {
  await page.fill("#store", name);
  await page.fill("#address", "1 Test Lane, Kingston");
  await page.fill("#rental-phone", "876 555 0100");
  await page.fill("#rental-email", "customer@example.com");
  if (out) { await page.fill("#rental-out", out); await page.locator("#rental-out").dispatchEvent("change"); }
  await page.fill("#rental-due", due); await page.locator("#rental-due").dispatchEvent("change");
  await page.fill("#rental-deposit", deposit);
  for (const [n, qty] of items) { await page.locator(".prod-row", { hasText: n }).first().locator(".prod-check").click(); await page.locator(".prod-row", { hasText: n }).first().locator(".qty-input").fill(String(qty)); }
  await page.waitForTimeout(700);
}
const savedInvoice = (page) => page.evaluate(async () => { const db = await import("/js/db.js"); const id = await db.settings.get("currentId"); return id ? db.invoices.get(id) : null; });

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const build = spawnSync(process.execPath, [path.join(APP, "scripts", "build-worker.cjs")], { cwd: APP, encoding: "utf8" });
  check(build.status === 0, "the app packs into the Worker");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "marlon-steps-"));
  const w = startWorker(stateDir);
  const browser = await chromium.launch();
  const errors = [];
  const shot = (p, n) => p.screenshot({ path: path.join(OUT, `steps-${n}.png`), fullPage: true });
  try {
    await w.ready;
    const token = (await (await post("/api/console/claim", { passcode: "steps-test-passcode" })).json()).token;
    const co = (await (await post("/api/console/buyers", { name: "Test Rentals", devices: 1, amount: 0 }, token)).json());
    const ctx = await browser.newContext({ ...PHONE, acceptDownloads: true });
    const A = await ctx.newPage();
    A.on("pageerror", (e) => { errors.push(e.message); console.log("PAGE ERROR:", e.message); });
    A.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await A.goto(co.link);
    await setUp(A, { ...RENTALS, name: "Test Rentals" });

    // ── Step 1 ─────────────────────────────────────────────────────────────────────────────────────────────────
    await A.click("#owner-link");
    await A.waitForSelector(".dash-key");
    for (const d of "1357") await A.locator(`.dash-key[aria-label="${d}"]`).click();
    await A.getByRole("button", { name: "Continue" }).click();
    await A.waitForSelector("text=Enter the same PIN again");
    for (const d of "1357") await A.locator(`.dash-key[aria-label="${d}"]`).click();
    await A.waitForSelector(".dash-tablist");
    await A.getByRole("tab", { name: "Settings" }).click();
    await A.waitForSelector("#dash-h-rentals");
    check(await A.locator("#dash-h-rentals").textContent() === "Rentals", "1. Settings has a Rentals section");
    await A.locator("#set-late-fee").fill("30");
    const terms = await A.inputValue("#set-terms");
    check(/cost-if-lost/.test(terms) && /Late fees apply/.test(terms) && /deposit can be kept/.test(terms), "1. the terms are there (cost if lost, late fees, deposit kept)");
    await A.locator("#rental-settings").getByRole("button", { name: "Save" }).click();
    await A.waitForSelector("text=Rental settings saved");
    check(true, "1. Save: 'Rental settings saved'");
    await shot(A, "1-settings");
    await A.getByRole("button", { name: "Back to invoice" }).click();
    await A.waitForSelector("#invoice-screen:not([hidden])");
    check(await A.locator("#invoice-screen").isVisible(), "1. Back to invoice");

    // ── Step 2 ─────────────────────────────────────────────────────────────────────────────────────────────────
    for (const [n, q] of [["Folding chair", 20], ["Tent 20x20", 1], ["Table", 4]]) { await row(A, n).locator(".prod-check").click(); await row(A, n).locator(".qty-input").fill(String(q)); }
    await A.waitForTimeout(900);
    const ag = (n) => A.locator(".ag-item", { hasText: n });
    const lostOf = async (n) => (await ag(n).locator(".ag-lost").inputValue()).replace(/,/g, "");
    check(await A.locator(".ag-item").count() === 3 && Number(await lostOf("Folding chair")) === 25 && Number(await lostOf("Tent 20x20")) === 1500 && await lostOf("Table") === "",
      "2. the agreement lists the 3 items with their cost if lost from setup (the table had none)");
    await ag("Table").locator(".ag-lost").fill("80");
    await ag("Folding chair").locator(".ag-cond").selectOption("Fair");
    await ag("Folding chair").locator(".ag-note").fill("two have scuffs");
    await ag("Tent 20x20").locator("input[type=file]").setInputFiles(await photoFile(A, "#3a7d44"));
    await A.waitForSelector('.ag-item:has-text("Tent 20x20") .ag-photo-img');
    check(true, "2. condition 'Fair' with a note on one item, a photo on another");
    await shot(A, "2-items");

    // ── Step 3 ─────────────────────────────────────────────────────────────────────────────────────────────────
    const locked = await A.locator("#sign-card.is-locked").count() === 1;
    const miss = await A.textContent("#agreement-missing");
    check(locked && /customer's full name/.test(miss) && /phone/.test(miss) && /email/.test(miss) && /address/.test(miss) && !/ID/.test(miss), "3. the signature box is greyed out and lists what's missing (never the ID photo)", miss);
    // A real finger on the locked box draws nothing.
    await signOn(A, "#sign-canvas");
    await A.waitForTimeout(300);
    check(!(await A.evaluate(async () => { const db = await import("/js/db.js"); const id = await db.settings.get("currentId"); return id ? (await db.invoices.get(id))?.signature : null; })), "3. signing on the locked box does nothing");
    await shot(A, "3-locked");
    await A.fill("#store", "Kerry-Ann Brown");
    await A.fill("#address", "7 Barbican Road, Kingston");
    await A.fill("#rental-phone", "876 555 0199");
    await A.fill("#rental-email", "kerryann@example.com");
    await A.waitForTimeout(300);
    check(!/name|phone|email|address/.test(await A.textContent("#agreement-missing")) && await A.locator("#rental-id-add").isVisible(), "3. name, address, phone and email filled in; the ID photo box is still there, optional");

    // ── Step 4 ─────────────────────────────────────────────────────────────────────────────────────────────────
    await A.fill("#rental-out", dayOff(-3)); await A.locator("#rental-out").dispatchEvent("change");
    await A.fill("#rental-out-time", "10:00"); await A.locator("#rental-out-time").dispatchEvent("change");
    await A.fill("#rental-due", dayOff(-1)); await A.locator("#rental-due").dispatchEvent("change");
    await A.fill("#rental-due-time", "16:00"); await A.locator("#rental-due-time").dispatchEvent("change");
    await A.fill("#rental-deposit", "150");
    await A.waitForTimeout(300);
    check(/I agree/.test(await A.textContent("#agreement-missing")) && await A.locator("#sign-card.is-locked").count() === 1, "4. only 'I agree' is left; still locked");
    await A.locator("#agreement-agree").check();
    await A.waitForTimeout(300);
    check(/^Ready/.test(await A.textContent("#agreement-missing")) && await A.locator("#sign-card.is-locked").count() === 0, "4. ticking I agree says 'Ready' and opens the signature box");
    await signOn(A, "#sign-canvas");
    await A.waitForSelector("#sign-done:not([hidden])", { timeout: 8000 });
    await A.click("#sign-done");
    await A.waitForTimeout(2600);
    await A.waitForSelector("#rental-pickup-btn");
    check(/Overdue 1 day/.test(await A.textContent("#rental-pickup .rental-status")), "4. signed and Done: out, overdue 1 day");
    await shot(A, "4-signed");

    // ── Step 5 ─────────────────────────────────────────────────────────────────────────────────────────────────
    const sms = await A.getAttribute("#rental-send-sms", "href"), mail = await A.getAttribute("#rental-send-email", "href");
    const body = decodeURIComponent(sms.split("body=")[1] || "");
    check(sms.startsWith("sms:8765550199?") && /Test Rentals: your rental agreement No\. 0001/.test(body) && /20 × Folding chair/.test(body) && /Deposit \$150\.00/.test(body) && /Late fee \$30\.00 per day/.test(body) && /\/v#2~/.test(body),
      "5. Text: Messages to 876 555 0199 with the copy and its link", body.replace(/\n/g, " | "));
    check(mail.startsWith("mailto:kerryann%40example.com?subject=Rental%20agreement%20No.%200001"), "5. Email: Mail to kerryann@example.com with the copy", mail.slice(0, 80));
    const link = body.match(/https?:\/\/\S+/)[0];
    const V = await (await browser.newContext({ ...PHONE })).newPage();
    await V.goto(link);
    const vt = (await V.textContent("body")).replace(/\s+/g, " ");
    check(/Rented to/.test(vt) && /Kerry-Ann Brown/.test(vt) && /Deposit held/.test(vt), "5. the link in the copy opens the customer's page");
    await V.close();
    const [pdf1] = await Promise.all([A.waitForEvent("download"), A.click("#rental-send-pdf")]);
    const b1 = fs.readFileSync(await pdf1.path());
    check(b1.subarray(0, 5).toString() === "%PDF-" && b1.length > 30000, "5. Share PDF: a real PDF of the agreement", `${pdf1.suggestedFilename()} · ${b1.length} bytes`);
    const page1 = await A.evaluate(async () => { const db = await import("/js/db.js"); const L = await import("/js/letter.js"); return (await L.renderLetterCanvas(await db.invoices.get(await db.settings.get("currentId")))).toDataURL("image/png"); });
    fs.writeFileSync(path.join(OUT, "steps-5-agreement-pdf.png"), Buffer.from(page1.split(",")[1], "base64"));
    const m1 = await A.evaluate(async () => { const db = await import("/js/db.js"); const r = await import("/js/receipt.js"); const m = r.receiptModel(await db.invoices.get(await db.settings.get("currentId"))); return { ...m.rental, items: m.rental.items.map((i) => ({ ...i, photo: Boolean(i.photo), img: undefined })), pickupSignature: null, idPhoto: null, store: m.store, address: m.address }; });
    check(m1.store === "Kerry-Ann Brown" && m1.phone === "876 555 0199" && m1.email === "kerryann@example.com" && /Barbican/.test(m1.address) && m1.outWhen.endsWith("10:00") && m1.dueWhen.endsWith("16:00")
      && m1.depositText === "$150.00" && m1.lateFeeText === "$30.00 per day" && /I agree/.test(m1.agreedText) && /cost-if-lost/.test(m1.terms)
      && m1.items.map((i) => `${i.qtyText}×${i.name}:${i.lostText}:${i.condition}:${i.photo}`).join("|") === "20×Folding chair:$25.00:Fair: two have scuffs:false|1×Tent 20x20:$1,500.00:Good:true|4×Table:$80.00:Good:false",
      "5. the PDF has the whole agreement (contact, times, deposit, late fee, items with cost if lost, conditions, photo, terms, I agree)", JSON.stringify(m1.items));

    // ── Step 6 ─────────────────────────────────────────────────────────────────────────────────────────────────
    await A.click("#owner-link");
    await A.waitForSelector(".dash-key, .dash-tablist");
    if (await A.locator(".dash-key").isVisible().catch(() => false)) for (const d of "1357") await A.locator(`.dash-key[aria-label="${d}"]`).click();
    await A.waitForSelector(".dash-tablist");
    await A.getByRole("tab", { name: "Overview" }).click();
    await A.waitForSelector("#rental-board .rental-board-row");
    const rowEl = A.locator(".rental-board-row").first();
    const chip = await rowEl.locator(".rental-due-chip").evaluate((e) => ({ t: e.textContent, bg: getComputedStyle(e).backgroundColor }));
    const geo = await rowEl.evaluate((r) => { const a = r.querySelector(".dash-row-store").getBoundingClientRect(), b = r.querySelector(".dash-row-meta").getBoundingClientRect(); return { nameBottom: a.bottom, numTop: b.top, name: r.querySelector(".dash-row-store").textContent, num: r.querySelector(".dash-row-meta").textContent }; });
    check(chip.t === "Overdue 1 day" && chip.bg === "rgb(179, 38, 30)", "6. 'Rentals out now' shows it red: Overdue 1 day", JSON.stringify(chip));
    check(geo.name === "Kerry-Ann Brown" && /^No\. 0001/.test(geo.num) && geo.numTop >= geo.nameBottom, "6. the name is on one line and the number below it", JSON.stringify(geo));
    const look = await A.evaluate(() => { const ul = document.querySelector(".rental-board-list"), li = ul.querySelector("li"); return { bullet: getComputedStyle(li).listStyleType, ulPad: parseFloat(getComputedStyle(ul).paddingLeft) }; });
    check(look.bullet === "none" && look.ulPad === 0, "6. the rentals card has no stray bullet or extra indent", JSON.stringify(look));
    await shot(A, "6-dashboard");
    await rowEl.locator(".dash-row").click();
    await A.waitForSelector("#rental-pickup-btn");
    check(await A.inputValue("#store") === "Kerry-Ann Brown", "6. tapping it opens the rental");

    // ── Step 7 ─────────────────────────────────────────────────────────────────────────────────────────────────
    await A.getByRole("button", { name: "Return check: items back" }).click();
    await A.waitForSelector("dialog.rental-sheet[open]");
    const it = (n) => A.locator(".pickup-item", { hasText: n });
    await it("Folding chair").locator(".pickup-back").fill("18");
    await it("Folding chair").locator(".pickup-damaged").fill("1");
    await it("Folding chair").locator(".pickup-cond").selectOption("Damaged");
    await it("Folding chair").locator(".pickup-note").fill("one leg bent");
    await it("Tent 20x20").locator(".pickup-charge-in").fill("15");
    await it("Tent 20x20").locator(".pickup-charge-why").fill("cleaning");
    await A.waitForTimeout(300);
    const ch = (await A.locator(".pickup-charge").allTextContents()).map((t) => t.replace(/\s+/g, " "));
    // rent 20×$2 + $300 + 4×$10 = $380 over 2 days; 2 chairs missing × $25 = $50; 1 damaged × $25; cleaning $15; 1 day late × $30
    check(ch.join(" | ") === "Missing: Folding chair × 2$50.00 | Damaged: Folding chair$25.00 | Charge: Tent 20x20 (cleaning)$15.00 | Late return: 1 day$30.00", "7. charges worked out: 2 missing, 1 damaged, cleaning, 1 day late", ch.join(" | "));
    const sum = (await A.textContent("#pickup-sum")).replace(/\s+/g, " ");
    check(/Rent\$380\.00/.test(sum) && /Charges\$120\.00/.test(sum) && /Deposit paid-\$150\.00/.test(sum) && /Balance due\$350\.00/.test(sum), "7. rent $380 + charges $120 − deposit $150 = balance due $350", sum);
    await A.fill("#pickup-signer", "Kerry-Ann Brown");
    await signOn(A, "#pickup-canvas");
    await A.waitForFunction(() => !document.getElementById("pickup-finish").disabled);
    await shot(A, "7-return-check");
    for (const [i, sel] of [[1, ".pickup-items"], [2, "#pickup-charges"], [3, ".ret-sign"]]) { await A.locator(`dialog.rental-sheet ${sel}`).scrollIntoViewIfNeeded(); await A.screenshot({ path: path.join(OUT, `steps-7-view${i}.png`) }); }
    await A.getByRole("button", { name: "Finish pickup" }).click();
    await A.waitForSelector("dialog.rental-sheet", { state: "detached" });
    await A.waitForSelector("#rental-final-pdf");
    check(/Balance due\$350\.00/.test((await A.textContent("#rental-rows")).replace(/\s+/g, " ")), "7. Finish pickup: the invoice shows balance due $350.00");

    // ── Step 8 ─────────────────────────────────────────────────────────────────────────────────────────────────
    const [pdf2] = await Promise.all([A.waitForEvent("download"), A.getByRole("button", { name: "Share final invoice (PDF)" }).click()]);
    const b2 = fs.readFileSync(await pdf2.path());
    check(b2.subarray(0, 5).toString() === "%PDF-" && b2.length > 30000, "8. Share final invoice: a real PDF", `${pdf2.suggestedFilename()} · ${b2.length} bytes`);
    const m2 = await A.evaluate(async () => { const db = await import("/js/db.js"); const r = await import("/js/receipt.js"); const m = r.receiptModel(await db.invoices.get(await db.settings.get("currentId"))); return { items: m.items.map((i) => `${i.name} ${i.totalText}`), total: m.totalText, dep: m.rental.depositText, bal: m.rental.balanceLabel + " " + m.rental.balanceText, check: m.rental.check, by: m.rental.pickupBy }; });
    check(m2.items.includes("Missing: Folding chair $50.00") && m2.items.includes("Damaged: Folding chair $25.00") && m2.items.includes("Charge: Tent 20x20 (cleaning) $15.00") && m2.items.includes("Late return: 1 day $30.00")
      && m2.total === "$500.00" && m2.dep === "$200.00".replace("200", "150") && m2.bal === "BALANCE DUE $350.00" && /18 of 20 back, 2 missing, 1 damaged/.test(m2.check[0].text) && /Damaged: one leg bent/.test(m2.check[0].condition) && /Kerry-Ann Brown/.test(m2.by),
      "8. the final PDF has the return check, the charges, the deposit taken off and the balance due", JSON.stringify(m2).slice(0, 220));
    const page2 = await A.evaluate(async () => { const db = await import("/js/db.js"); const L = await import("/js/letter.js"); return (await L.renderLetterCanvas(await db.invoices.get(await db.settings.get("currentId")))).toDataURL("image/png"); });
    fs.writeFileSync(path.join(OUT, "steps-8-final-pdf.png"), Buffer.from(page2.split(",")[1], "base64"));
    check(!errors.length, "no errors on the page in all 8 steps", errors.join(" | "));
  } catch (e) {
    console.error(e);
    check(false, "all 8 steps ran to the end", e.message.split("\n")[0]);
  } finally {
    await browser.close();
    await w.stop();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll 8 steps passed");
  process.exit(failures ? 1 : 0);
})();

/**
 * Rental mode, end to end, with the real Worker (wrangler dev, local SQLite) and the real app at iPhone size:
 *   - a new company is asked once "What kind of business are you?" (Deliveries or Rentals); the server keeps the first
 *     answer and a phone can't change it;
 *   - Rentals: out date, due-back date and deposit on the invoice; the customer signs at drop-off; "Rentals out now" in
 *     the owner dashboard with overdue in red; pickup: tick off what came back, missing / damaged / late charges added
 *     automatically, the customer signs again, the final invoice and PDF with the deposit taken off; then it's locked;
 *   - a Deliveries company sees none of it (labels, screens, dashboard, QR link all as before);
 *   - the Rentals add-on is switched on only in the maker's console (price goes up, card shows the type), and the
 *     company then gets a Delivery / Rental switch;
 *   - works offline; works with Marlon Pro on; a team's rental reaches the boss dashboard's "Rentals out now".
 * Nothing here touches the live site.
 */
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { chromium } = require("playwright");
const { setUp, BUSINESS, acceptBossTerms, chooseType } = require("./fixture.cjs");

const PORT = 8831, BASE = `http://localhost:${PORT}`;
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
const savedInvoice = (page) => page.evaluate(async () => { const db = await import("/js/db.js"); const id = await db.settings.get("currentId"); return id ? db.invoices.get(id) : null; });

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const build = spawnSync(process.execPath, [path.join(APP, "scripts", "build-worker.cjs")], { cwd: APP, encoding: "utf8" });
  check(build.status === 0, "the app packs into the Worker");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "marlon-rental-"));
  const w = startWorker(stateDir);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => page.on("pageerror", (e) => { errors.push(`${who}: ${e.message}`); console.log(`PAGE ERROR (${who}): ${e.message}`); });
  try {
    await w.ready;
    const token = (await (await post("/api/console/claim", { passcode: "rental-test-passcode" })).json()).token;
    const buyers = async () => (await (await fetch(`${BASE}/api/console/buyers`, { headers: { Authorization: `Bearer ${token}` } })).json());
    const rent = (await (await post("/api/console/buyers", { name: "Island Party Rentals", devices: 2, amount: 120 }, token)).json());
    const deliv = (await (await post("/api/console/buyers", { name: "Island Fresh Distributors", devices: 1, amount: 60 }, token)).json());
    const team = (await (await post("/api/console/buyers", { name: "Coast Rentals", devices: 2, amount: 300, kind: "team" }, token)).json());
    let list = await buyers();
    check(list.buyers.every((b) => b.businessType === null && !b.bothTypes), "a new company has no business type until it opens Marlon");

    // ── A rental company sets up ────────────────────────────────────────────────────────────────────────────────
    const ctxA = await browser.newContext({ ...PHONE, acceptDownloads: true });
    const A = await ctxA.newPage();
    watch(A, "rentals");
    await A.goto(rent.link);
    await A.waitForFunction(() => window.__appReady === true);
    await require("./fixture.cjs").acceptTerms(A);
    await A.waitForSelector("#setup-choose");
    const q = (await A.textContent("#setup-choose")).replace(/\s+/g, " ").trim();
    check(/What kind of business are you\?/.test(q) && /Deliveries/.test(q) && /Rentals/.test(q) && /You can't change it later yourself\./.test(q),
      "first open: only 'What kind of business are you?', Deliveries or Rentals, and 'You can't change it later yourself.'", q);
    check(await A.locator("#setup-name").count() === 0 && await A.locator(".setup-prow").count() === 0 && await A.locator("#setup-choose button").count() === 2,
      "nothing else on that screen: no name, address or products, just the two choices");
    await A.screenshot({ path: path.join(OUT, "rental-1-business-type.png") });
    await A.click("#setup-type-deliveries");
    await A.waitForSelector("#setup-name");
    check(/Set up your delivery business/.test(await A.textContent("#setup-title")) && await A.locator(".setup-plost").count() === 0 && /Your products/.test(await A.textContent("#setup-h-products")),
      "tapping Deliveries opens the delivery setup screen (products, no 'cost if lost')");
    await A.fill("#setup-name", "Island Party Rentals");
    await A.click("#setup-back");
    await A.waitForSelector("#setup-choose");
    check(await A.locator("#setup-name").count() === 0, "Back returns to the choice before setup is finished");
    await A.click("#setup-type-rentals");
    await A.waitForSelector("#setup-name");
    check(/Set up your rental business/.test(await A.textContent("#setup-title")) && /Your rental items/.test(await A.textContent("#setup-h-products")) && await A.locator(".setup-plost").first().isVisible(),
      "tapping Rentals opens the rental setup screen: rental items, each with a 'cost if lost'");
    check(await A.inputValue("#setup-name") === "Island Party Rentals", "what was typed before going back is kept");
    await A.screenshot({ path: path.join(OUT, "rental-1b-rental-setup.png") });
    await setUp(A, RENTALS);
    list = await buyers();
    check(list.buyers.find((b) => b.id === rent.buyer.id).businessType === "rentals", "the server keeps the company's answer: Rentals");
    const lic = await A.evaluate(async () => (await import("/js/db.js")).settings.get("license"));
    const sw = await post("/api/business-type", { key: lic.key, device: lic.device, type: "deliveries" });
    check((await sw.json()).businessType === "rentals", "a phone can't switch itself to the other type afterwards (the first answer stays)");
    check((await A.textContent("#invoice-kind")) === "Rental invoice" && await A.locator("#rental-block").isVisible() && (await A.textContent('label[for="store"]')) === "Customer name",
      "the invoice screen is a Rental invoice: rental box, 'Customer name'");
    check(await A.locator("#type-switch").isHidden(), "one business type: no Delivery / Rental switch");
    check(await A.inputValue("#rental-out") === today && await A.inputValue("#rental-due") === dayOff(1), "a new rental starts out today, due back tomorrow", `${await A.inputValue("#rental-out")} → ${await A.inputValue("#rental-due")}`);

    // A rental that went out 3 days ago, due back yesterday: 50 chairs, 1 tent, 2 tables; $200 deposit.
    await A.fill("#store", "Andrea Campbell");
    await A.fill("#rental-out", dayOff(-3)); await A.locator("#rental-out").dispatchEvent("change");
    await A.fill("#rental-due", dayOff(-1)); await A.locator("#rental-due").dispatchEvent("change");
    await A.fill("#rental-deposit", "200");
    for (const [n, qty] of [["Folding chair", 50], ["Tent 20x20", 1], ["Table", 2]]) { await row(A, n).locator(".prod-check").click(); await row(A, n).locator(".qty-input").fill(String(qty)); }
    await A.waitForTimeout(1100);
    check((await A.textContent("#grand-amount")).trim() === "$420.00", "rent: 50 × $2 + $300 + 2 × $10 = $420.00");
    check(/Deposit held\s*\$200\.00/.test(await A.textContent("#rental-rows")), "under the total: 'Deposit held $200.00' (taken off at pickup)");
    check(/2 days rental/.test(await A.textContent("#rental-days")), "it says how long the rental is (2 days)");
    check(await A.locator("#rental-pickup").isHidden() && await A.locator("#send-sign-btn").isHidden(), "before drop-off: no pickup yet, and no 'send for signature' (rentals are signed in person)");
    await signOn(A, "#sign-canvas");
    await A.waitForTimeout(900);
    await A.click("#sign-done").catch(() => {});
    await A.waitForTimeout(2600);
    await A.waitForSelector("#rental-pickup-btn");
    const st = await A.textContent("#rental-pickup .rental-status");
    check(/Overdue 1 day/.test(st), "signed at drop-off and past the due-back date: 'Overdue 1 day' with a Pick up button", st);
    check(await A.locator("#finish-btn").isHidden(), "no payment page yet: a rental is finished after pickup");
    let inv = await savedInvoice(A);
    check(inv.rental.out === dayOff(-3) && inv.rental.due === dayOff(-1) && inv.rental.deposit === 200 && Boolean(inv.signature) && !inv.rental.returned,
      "saved on the phone: out date, due-back date, deposit and the drop-off signature", JSON.stringify(inv.rental));
    await A.screenshot({ path: path.join(OUT, "rental-2-out.png"), fullPage: true });

    // A second rental, due in 3 days (not overdue).
    await A.click("#new-btn");
    await A.waitForTimeout(400);
    check(await A.locator("dialog.pay[open]").count() === 0, "'New invoice' after a drop-off doesn't ask for payment (that comes at pickup)");
    await A.fill("#store", "Rohan Bailey");
    await A.fill("#rental-due", dayOff(3)); await A.locator("#rental-due").dispatchEvent("change");
    await row(A, "Table").locator(".prod-check").click(); await row(A, "Table").locator(".qty-input").fill("6");
    await A.waitForTimeout(800);
    await signOn(A, "#sign-canvas");
    await A.waitForTimeout(1200);

    // ── Owner dashboard: what's out now and due back, overdue in red ──────────────────────────────────────────────
    await openDashboard(A, true);
    await A.waitForSelector("#rental-board");
    const board = (await A.textContent("#rental-board")).replace(/\s+/g, " ");
    const rowsTxt = await A.locator(".rental-board-row").allTextContents();
    check(/2 rentals out now · 1 overdue/.test(board), "owner dashboard: 'Rentals out now' — 2 out, 1 overdue", board.slice(0, 120));
    check(rowsTxt.length === 2 && /Andrea Campbell/.test(rowsTxt[0]) && /Overdue 1 day/.test(rowsTxt[0]) && /Rohan Bailey/.test(rowsTxt[1]) && /Due back in 3 days/.test(rowsTxt[1]),
      "overdue first, then by due-back date", rowsTxt.map((t) => t.replace(/\s+/g, " ").slice(0, 70)).join(" | "));
    const red = await A.evaluate(() => getComputedStyle(document.querySelector(".rental-board-row.is-overdue .rental-due-chip")).backgroundColor);
    check(red === "rgb(179, 38, 30)", "the overdue one is in red", red);
    await A.screenshot({ path: path.join(OUT, "rental-3-dashboard.png"), fullPage: true });
    await A.locator(".rental-board-row.is-overdue .dash-row").click();
    await A.waitForSelector("#rental-pickup-btn");
    check((await A.inputValue("#store")) === "Andrea Campbell", "tapping it opens that rental");

    // ── Pickup ──────────────────────────────────────────────────────────────────────────────────────────────────
    await A.click("#rental-pickup-btn");
    await A.waitForSelector("dialog.rental-sheet[open]");
    const item = (n) => A.locator(".pickup-item", { hasText: n });
    check(await A.locator(".pickup-item").count() === 3 && (await item("Folding chair").locator(".pickup-back").inputValue()) === "50", "pickup lists each rented item, all ticked as back to start");
    check(/1 day late/.test(await A.textContent("#pickup-late")), "it knows it's 1 day late");
    await item("Folding chair").locator(".pickup-back").fill("47");
    await item("Folding chair").locator(".pickup-damaged").fill("2");
    await item("Folding chair").locator(".pickup-note").fill("2 chairs with bent legs");
    await item("Table").locator(".pickup-all").uncheck(); // one table didn't come back, and it has no cost saved yet
    await A.waitForTimeout(200);
    check(/Type the cost if lost for Table/.test(await A.textContent("#pickup-why")) && await A.locator("#pickup-finish").isDisabled(), "a missing item with no cost saved: it asks for the cost first");
    await item("Table").locator(".pickup-cost").fill("80");
    await A.waitForTimeout(200);
    const charges = (await A.locator(".pickup-charge").allTextContents()).map((t) => t.replace(/\s+/g, " "));
    // 3 chairs × $25 = $75 · 2 damaged × 50% of $25 = $25 · 1 table × $80 = $80 · 1 day late × one day's rent ($420 / 2 days = $210)
    check(charges.join(" | ") === "Missing: Folding chair × 3$75.00 | Missing: Table$80.00 | Damaged: Folding chair × 2$25.00 | Late return: 1 day$210.00",
      "charges added automatically: missing chairs, missing table, damaged chairs, 1 day late (one day's rent)", charges.join(" | "));
    const sum = (await A.textContent("#pickup-sum")).replace(/\s+/g, " ");
    check(/Rent\$420\.00/.test(sum) && /Charges\$390\.00/.test(sum) && /Deposit paid-\$200\.00/.test(sum) && /Balance due\$610\.00/.test(sum), "rent $420 + charges $390 − deposit $200 = balance due $610", sum);
    check(/The customer signs below/.test(await A.textContent("#pickup-why")), "the customer must sign again at pickup");
    await A.fill("#pickup-signer", "Andrea Campbell");
    await signOn(A, "#pickup-canvas");
    await A.waitForFunction(() => !document.getElementById("pickup-finish").disabled);
    await A.screenshot({ path: path.join(OUT, "rental-4-pickup.png"), fullPage: true });
    await A.click("#pickup-finish");
    await A.waitForSelector("dialog.rental-sheet", { state: "detached" });
    await A.waitForSelector("#rental-final-pdf");
    inv = await savedInvoice(A);
    const names = inv.items.map((it) => it.name);
    check(inv.rental.returned && inv.rental.pickupSignature?.startsWith("data:image/png") && inv.rental.pickupName === "Andrea Campbell" && inv.rental.lateDays === 1 && Boolean(inv.signature),
      "saved: returned, both signatures (drop-off and pickup), 1 day late");
    check(names.includes("Missing: Folding chair") && names.includes("Damaged: Folding chair") && names.includes("Late return: 1 day") && inv.total === 810,
      "the charges are on the invoice as lines; total $810.00", `${names.join(", ")} · $${inv.total}`);
    check(inv.rental.check.find((c) => c.name === "Folding chair").note === "2 chairs with bent legs", "the note about the damaged items is kept");
    const rowsNow = (await A.textContent("#rental-rows")).replace(/\s+/g, " ");
    check((await A.textContent("#grand-amount")).trim() === "$810.00" && /Deposit paid-\$200\.00/.test(rowsNow) && /Balance due\$610\.00/.test(rowsNow), "invoice screen: total $810.00, deposit −$200.00, balance due $610.00", rowsNow);
    const remembered = await A.evaluate(async () => (await (await import("/js/db.js")).products.all()).find((p) => p.name === "Table").replace);
    check(remembered === 80, "the table's cost typed at pickup is remembered for next time");
    await row(A, "Tent 20x20").locator(".prod-check").click();
    await A.waitForSelector("dialog.sheet[open]");
    check(/This rental is closed/.test(await A.textContent("dialog.sheet[open]")), "after pickup the invoice is locked");
    await A.locator("dialog.sheet[open] button").click();
    const model = await A.evaluate(async () => { const db = await import("/js/db.js"); const r = await import("/js/receipt.js"); return r.receiptModel(await db.invoices.get(await db.settings.get("currentId"))).rental; });
    check(model.returned && model.balanceLabel === "BALANCE DUE" && model.balanceText === "$610.00" && model.depositText === "$200.00" && /Signed at pickup by Andrea Campbell/.test(model.pickupBy),
      "receipt / PDF: deposit, balance due and 'Signed at pickup by …'", JSON.stringify({ ...model, pickupSignature: model.pickupSignature ? "…" : null }).slice(0, 160));
    const [pdf] = await Promise.all([A.waitForEvent("download"), A.click("#rental-final-pdf")]);
    const pdfBytes = fs.readFileSync(await pdf.path());
    check(pdfBytes.subarray(0, 5).toString() === "%PDF-" && pdfBytes.length > 20000, "Share final invoice makes a real PDF", `${pdf.suggestedFilename()} · ${pdfBytes.length} bytes`);
    const png = await A.evaluate(async () => { const db = await import("/js/db.js"); const L = await import("/js/letter.js"); const c = await L.renderLetterCanvas(await db.invoices.get(await db.settings.get("currentId"))); return c.toDataURL("image/png"); });
    fs.writeFileSync(path.join(OUT, "rental-5-final-invoice.png"), Buffer.from(png.split(",")[1], "base64"));
    check(png.length > 50000, "the final invoice page draws (saved as tests/output/rental-5-final-invoice.png)");
    const link = await A.evaluate(async () => { const db = await import("/js/db.js"); const c = await import("/js/codec.js"); return c.invoiceToUrl(await db.invoices.get(await db.settings.get("currentId"))); });
    const V = await (await browser.newContext({ ...PHONE })).newPage();
    await V.goto(link);
    const vt = (await V.textContent("body")).replace(/\s+/g, " ");
    check(/Rented to/.test(vt) && /Deposit paid-\$200\.00/.test(vt) && /Balance due\$610\.00/.test(vt), "the customer's QR page shows the deposit taken off and the balance due", vt.slice(vt.indexOf("Rented"), vt.indexOf("Rented") + 60));
    await V.close();
    await A.click("#finish-btn");
    await A.waitForSelector("dialog.pay[open]");
    check(/\$610\.00/.test(await A.textContent("dialog.pay .pay-total")), "the payment page asks for the balance ($610.00), not the whole total");
    await A.click("dialog.pay .pay-option[data-choice='cash']");
    await A.waitForTimeout(500);

    // Offline: Rental mode still works.
    await ctxA.setOffline(true);
    await A.reload();
    await A.waitForFunction(() => window.__appReady === true);
    await A.waitForSelector("#invoice-screen:not([hidden])");
    check((await A.textContent("#invoice-kind")) === "Rental invoice" && await A.locator("#rental-block").isVisible(), "offline: the app opens in Rental mode");
    await A.fill("#store", "Offline Customer");
    await row(A, "Folding chair").locator(".prod-check").click();
    await A.fill("#rental-deposit", "50");
    await A.waitForTimeout(900);
    inv = await savedInvoice(A);
    check(inv?.store === "Offline Customer" && inv.rental?.deposit === 50, "offline: a rental is saved on the phone like any invoice");
    await ctxA.setOffline(false);

    // ── A delivery company sees none of it ────────────────────────────────────────────────────────────────────────
    const ctxD = await browser.newContext({ ...PHONE });
    const D = await ctxD.newPage();
    watch(D, "deliveries");
    await D.goto(deliv.link);
    await setUp(D); // picks Deliveries (the made-up business delivers)
    list = await buyers();
    check(list.buyers.find((b) => b.id === deliv.buyer.id).businessType === "deliveries", "a Deliveries company: the server keeps 'deliveries'");
    check((await D.textContent("#invoice-kind")) === "Delivery invoice" && await D.locator("#rental-block").isHidden() && await D.locator("#type-switch").isHidden()
      && (await D.textContent('label[for="store"]')) === "Store name" && /Tick what you delivered/.test(await D.textContent(".block-hint")),
      "Deliveries: the invoice screen is exactly as before (no rental box, no switch, same labels)");
    await D.fill("#store", "Hill Top Grocery");
    await row(D, "Eggs").locator(".prod-check").click();
    await D.waitForTimeout(900);
    check(await D.locator("#rental-rows").isHidden() && !(await D.textContent("#grand-total")).includes("Deposit"), "no deposit rows on a delivery invoice");
    const dinv = await savedInvoice(D);
    check(dinv && !("rental" in dinv), "a delivery invoice is saved without any rental data");
    await openDashboard(D, true);
    check(await D.locator("#rental-board").count() === 0, "a Deliveries company's dashboard has no rentals board");
    await D.click(".dash-back");

    // ── The add-on: only the maker switches it on ────────────────────────────────────────────────────────────────
    const noAuth = await post("/api/console/business-type", { id: deliv.buyer.id, both: true });
    check(noAuth.status === 401, "only the maker's console can add the second type", `HTTP ${noAuth.status}`);
    const on = await (await post("/api/console/business-type", { id: deliv.buyer.id, both: true, addonCents: 1500 }, token)).json();
    check(on.buyer.bothTypes && on.buyer.addonMonthlyCents === 1500, "console: Rentals add-on switched on at $15.00 a month");
    list = await buyers();
    check(list.addonMonthlyCents === 1500, "'Add-ons each month' adds it up ($15.00)");
    const con = await (await browser.newContext({ ...PHONE })).newPage();
    watch(con, "console");
    await con.goto(`${BASE}/console`);
    await con.evaluate((t) => sessionStorage.setItem("marlon.console", t), token);
    await con.reload();
    await con.waitForSelector(".con-buyer");
    const dCard = (await con.locator(".con-buyer", { hasText: "Island Fresh Distributors" }).locator(".con-type").textContent()).replace(/\s+/g, " ");
    const rCard = (await con.locator(".con-buyer", { hasText: "Island Party Rentals" }).locator(".con-type").textContent()).replace(/\s+/g, " ");
    const tCard = (await con.locator(".con-buyer", { hasText: "Coast Rentals" }).locator(".con-type").textContent()).replace(/\s+/g, " ");
    check(/Deliveries \+ Rentals \(add-on · \$15\.00 a month\)/.test(dCard) && /Business type: Rentals$/.test(rCard) && /not chosen yet/.test(tCard),
      "each company's card shows its business type", `${dCard} | ${rCard} | ${tCard}`);
    check(/Add-ons each month/.test(await con.textContent(".con-tiles >> nth=1")) && await con.locator(".con-buyer", { hasText: "Island Party Rentals" }).locator(".con-type-btn").textContent() === "Add deliveries (paid add-on)".replace("deliveries", "Deliveries"),
      "the console shows 'Add-ons each month' and an 'Add Deliveries (paid add-on)' button on a Rentals company");
    await con.screenshot({ path: path.join(OUT, "rental-6-console.png"), fullPage: true });
    await D.reload();
    await D.waitForFunction(() => window.__appReady === true);
    await D.waitForSelector("#type-switch:not([hidden])", { timeout: 10000 });
    check(true, "the phone picks up the add-on when it's next online: a Delivery / Rental switch appears");
    await D.click("#new-btn"); await D.waitForTimeout(300);
    if (await D.locator("dialog.pay .pay-skip").count()) { await D.click("dialog.pay .pay-skip"); await D.waitForTimeout(300); }
    check((await D.textContent("#invoice-kind")) === "Delivery invoice", "with both, a Deliveries company still starts on a delivery invoice");
    await D.click('#type-switch [data-kind="rental"]');
    check((await D.textContent("#invoice-kind")) === "Rental invoice" && await D.locator("#rental-block").isVisible(), "tapping Rental turns this invoice into a rental");
    await D.click('#type-switch [data-kind="delivery"]');
    check(await D.locator("#rental-block").isHidden() && await D.locator("#send-sign-btn").isVisible(), "and Delivery turns it back (send for signature is back too)");
    const off = await (await post("/api/console/business-type", { id: deliv.buyer.id, both: false }, token)).json();
    check(!off.buyer.bothTypes && off.buyer.addonMonthlyCents === 0, "the add-on can be switched off again (price back down)");

    // ── Marlon Pro on a rental company ─────────────────────────────────────────────────────────────────────────
    await post("/api/console/pro", { id: rent.buyer.id, pro: true, reps: 1, discountPct: 0 }, token);
    await A.reload();
    await A.waitForFunction(() => window.__appReady === true);
    await A.waitForSelector("#pro-bar:not([hidden])", { timeout: 10000 });
    check(await A.locator("#rental-block").isVisible() && (await A.textContent("#invoice-kind")) === "Rental invoice", "with Marlon Pro on, Pro shows and Rental mode keeps working");

    // ── A team rental company: the rep's rentals reach the boss's "Rentals out now" ─────────────────────────────
    const bossKey = team.bossLink.split("b=")[1], bossDev = "e".repeat(32);
    await post("/api/boss/activate", { boss: bossKey, device: bossDev });
    const bt = (await (await post("/api/boss/claim", { boss: bossKey, device: bossDev, passcode: "boss-secret-1" })).json()).token;
    await post("/api/boss/terms-agree", { which: "marlon" }, bt);
    const ctxR = await browser.newContext({ ...PHONE });
    const R = await ctxR.newPage();
    watch(R, "rep");
    await R.goto(team.repLinks[0]);
    await chooseType(R, "rentals");
    await R.fill("#setup-rep", "Dana Reid");
    await setUp(R, { ...RENTALS, name: "Coast Rentals" });
    await R.fill("#store", "Beach Wedding");
    await R.fill("#rental-due", dayOff(-2)); await R.locator("#rental-due").dispatchEvent("change");
    await R.fill("#rental-out", dayOff(-4)); await R.locator("#rental-out").dispatchEvent("change");
    await R.fill("#rental-deposit", "100");
    await row(R, "Folding chair").locator(".prod-check").click(); await row(R, "Folding chair").locator(".qty-input").fill("80");
    await R.waitForTimeout(900);
    await signOn(R, "#sign-canvas");
    await R.waitForTimeout(1500);
    await R.evaluate(() => window.__teamSync?.());
    await R.evaluate(() => window.__teamSync?.());
    const bd = await (await fetch(`${BASE}/api/boss/data`, { headers: { Authorization: `Bearer ${bt}` } })).json();
    const synced = bd.invoices.find((x) => x.store === "Beach Wedding");
    check(bd.businessType === "rentals" && synced?.rental?.deposit === 100 && synced.rental.due === dayOff(-2) && !JSON.stringify(synced).includes("data:image"),
      "the rep's rental reaches the boss (dates and deposit, never a signature picture)", JSON.stringify(synced?.rental || null).slice(0, 120));
    const B = await (await browser.newContext({ ...PHONE })).newPage();
    watch(B, "boss");
    await B.goto(team.bossLink);
    await B.waitForSelector("#boss-pass");
    await B.fill("#boss-pass", "boss-secret-1");
    await B.click("button[type=submit]");
    await acceptBossTerms(B);
    await B.waitForSelector("#boss-rentals");
    const bb = (await B.textContent("#boss-rentals")).replace(/\s+/g, " ");
    check(/1 rental out now · 1 overdue/.test(bb) && /Beach Wedding/.test(bb) && /Overdue 2 days/.test(bb) && /by Dana Reid/.test(bb), "boss dashboard: 'Rentals out now' with the rep's overdue rental", bb.slice(0, 160));
    const bred = await B.evaluate(() => getComputedStyle(document.querySelector("#boss-rentals .rental-due-chip.is-overdue")).backgroundColor);
    check(bred === "rgb(179, 38, 30)", "overdue in red on the boss dashboard too", bred);
    await B.screenshot({ path: path.join(OUT, "rental-7-boss.png"), fullPage: true });

    check(!errors.length, "no page errors", errors.join(" | "));
  } catch (e) {
    console.error(e);
    check(false, "the rental test ran to the end", e.message.split("\n")[0]);
  } finally {
    await browser.close();
    await w.stop();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll rental checks passed");
  process.exit(failures ? 1 : 0);
})();

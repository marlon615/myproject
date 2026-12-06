/**
 * Marlon Rentals, end to end, on a new test rental company ("Test Rental") with the real Worker (wrangler dev) and real
 * phones at phone size. Nothing here touches the live site.
 *   1. Booking items: the owner adds, edits and deletes items (name, photo, price per day, how many they own) in the owner
 *      dashboard. That one list is the booking page's list and the staff phone's list (the staff can't type names).
 *   2. Holds: a staff rental that's out and bookings (one day or several) hold their items; the booking page offers only
 *      what's free on all the chosen days.
 *   3. Returns: on the owner dashboard, Return on a rental that's out: what came back, charges, deposit off, the customer
 *      signs again, a return receipt (PDF). The items are free to book again at once, and the staff phone takes the return.
 *   4. History: the owner opens any rental and sees the full signed agreement (items, condition, photos, ID photo, dates,
 *      deposit, signatures, return details) and its PDF.
 *   5. Wording: "Staff", not "Rep", on the rental company's owner dashboard and its console file.
 */
const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto"), fs = require("fs"), os = require("os"), path = require("path");
const { chromium } = require("playwright");
const { setUp, acceptBossTerms } = require("./fixture.cjs");

const PORT = 8861, BASE = `http://localhost:${PORT}`;
const APP = path.join(__dirname, ".."), OUT = path.join(__dirname, "output");
const WRANGLER = path.join(APP, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const post = (p, body, token) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function startWorker(stateDir) {
  const log = [];
  const vars = { ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64") };
  const child = spawn(WRANGLER, ["dev", "--port", String(PORT), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn",
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], {
    cwd: APP, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => log.push(String(d)));
  child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => {
    for (let i = 0; i < 120; i++) { try { if ((await fetch(`${BASE}/api/console/state`)).status) return; } catch { /* not yet */ } await new Promise((ok) => setTimeout(ok, 500)); }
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
/** A small real JPEG made in the browser, as an upload (a stand-in for a phone photo). */
async function photoFile(page, color) {
  const b64 = await page.evaluate((c) => { const k = document.createElement("canvas"); k.width = 640; k.height = 480; const x = k.getContext("2d"); x.fillStyle = c; x.fillRect(0, 0, 640, 480); x.fillStyle = "#fff"; x.fillRect(200, 150, 240, 180); return k.toDataURL("image/jpeg", 0.8).split(",")[1]; }, color);
  return { name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(b64, "base64") };
}
const freeOf = async (key, d, to, name) => { const r = await (await post("/api/book/info", { key, day: d, ...(to ? { dayTo: to } : {}) })).json(); return r.items.find((i) => i.name === name)?.free; };
const savedInvoice = (page) => page.evaluate(async () => { const db = await import("/js/db.js"); const id = await db.settings.get("currentId"); return id ? db.invoices.get(id) : null; });

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const build = spawnSync(process.execPath, [path.join(APP, "scripts", "build-worker.cjs")], { cwd: APP, encoding: "utf8" });
  check(build.status === 0, "the app packs into the Worker", build.stderr);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "marlon-rent-hist-"));
  const w = startWorker(stateDir);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => {
    page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(`${who}: ${m.text()}`); });
    page.on("dialog", (d) => d.accept());
  };
  try {
    await w.ready;
    const token = (await (await post("/api/console/claim", { passcode: "local-test-passcode" })).json()).token;
    const made = await (await post("/api/console/rental-company", { name: "Test Rental", amount: 0 }, token)).json();
    check(Boolean(made.ownerLink && made.staffLink && made.bookingLink), "a new test rental company, Test Rental, with its three links");
    const bookKey = made.bookingLink.split("c=")[1];

    // ── 1. Booking items in the owner dashboard ──────────────────────────────────────────────────────────────
    const own = await (await browser.newContext({ ...PHONE, acceptDownloads: true })).newPage(); watch(own, "owner");
    await own.goto(made.ownerLink);
    await own.fill("#boss-pass", "owner-pass-1"); await own.fill("#boss-pass2", "owner-pass-1");
    await own.click("button[type=submit]");
    await acceptBossTerms(own);
    await own.waitForSelector("#boss-book-items");
    check((await own.textContent("#boss-h-items")).trim() === "Booking items", "the owner dashboard has a Booking items section");
    await own.fill("#boss-item-name", "Chair"); await own.fill("#boss-item-price", "2"); await own.fill("#boss-item-qty", "10");
    await own.locator(".boss-item-photo-pick input[type=file]").setInputFiles(await photoFile(own, "#2b6cb0"));
    await own.waitForSelector("#boss-item-photo-preview");
    await own.click("#boss-item-save");
    await own.waitForSelector('.boss-item:has-text("Chair") img.boss-item-thumb');
    for (const [n, p, q] of [["Table", "10", "3"], ["Speaker", "50", "1"]]) {
      await own.fill("#boss-item-name", n); await own.fill("#boss-item-price", p); await own.fill("#boss-item-qty", q);
      await own.click("#boss-item-save");
      await own.waitForSelector(`.boss-item:has-text("${n}")`);
    }
    check(await own.locator(".boss-item").count() === 3, "the owner adds items: name, photo, price per day, how many they own");
    // Edit: a photo added afterwards, then a name and a number changed; delete one.
    await own.locator('.boss-item:has-text("Table") input[type=file]').setInputFiles(await photoFile(own, "#9c4221"));
    await own.waitForSelector('.boss-item:has-text("Table") img.boss-item-thumb');
    await own.locator('.boss-item:has-text("Table") .boss-item-edit').click();
    await own.fill("#boss-item-name", "Round table"); await own.fill("#boss-item-qty", "4");
    await own.click("#boss-item-save");
    await own.waitForSelector('.boss-item:has-text("Round table")');
    await own.locator('.boss-item:has-text("Speaker") .boss-item-delete').click();
    await own.waitForFunction(() => ![...document.querySelectorAll(".boss-item")].some((e) => /Speaker/.test(e.textContent)));
    const listed = await own.locator(".boss-item strong").allTextContents();
    check(JSON.stringify(listed) === JSON.stringify(["Chair", "Round table"]) && /4 owned/.test(await own.textContent('.boss-item:has-text("Round table")')),
      "the owner edits (photo, name, how many) and deletes items", listed.join(", "));
    await own.screenshot({ path: path.join(OUT, "rent-hist-1-booking-items.png"), fullPage: true });
    const strays = await own.evaluate(() => [...document.querySelectorAll("#boss-bookings, #boss-bookings *")].flatMap((e) => [...e.childNodes]).filter((n) => n.nodeType === 3 && /^(null|undefined|false)$/.test(n.textContent.trim())).length);
    check(strays === 0, "the bookings card shows no stray null text", String(strays));
    // Staff wording on a rental company's dashboard.
    const team = (await own.textContent("#boss-team")).replace(/\s+/g, " ");
    const whole = await own.evaluate(() => document.getElementById("boss").innerText);
    check(/^Staff/.test(team.trim()) && /Add staff/.test(team) && !/\brep(s)?\b/i.test(whole), "the owner dashboard says Staff, never Rep", team.slice(0, 90));

    // The booking page shows the same list, with photos.
    const info = await (await post("/api/book/info", { key: bookKey })).json();
    check(info.items.map((i) => i.name).join(",") === "Chair,Round table" && info.items.every((i) => /^\/api\/book\/photo\?/.test(i.photo || "")), "the booking page's items are the Booking items, with photos");
    const ph = await fetch(BASE + info.items[0].photo);
    check(ph.status === 200 && ph.headers.get("content-type") === "image/jpeg" && (await ph.arrayBuffer()).byteLength > 1000, "an item's photo loads on the booking page");

    // ── The staff phone uses the same list (nothing typed) ───────────────────────────────────────────────────
    const S = await (await browser.newContext({ ...PHONE, acceptDownloads: true })).newPage(); watch(S, "staff");
    await S.goto(made.staffLink);
    await S.waitForSelector("#setup-name, #setup-choose, .terms-screen, [data-which]", { timeout: 15000 });
    const setupHasItems = async () => S.locator("#setup-owner-items").count();
    await S.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 }).catch(() => {});
    const fill = async () => { if (await S.locator("#setup-rep").count()) await S.fill("#setup-rep", "Dana Reid"); };
    await S.waitForSelector("#setup-name, [data-which]", { timeout: 15000 });
    // setUp agrees to the terms, fills the business and starts (no products: they come from the owner).
    const origFill = S.fill.bind(S);
    S.fill = async (sel, v) => { if (sel === "#setup-address") await fill(); return origFill(sel, v); };
    await setUp(S, { name: "Test Rental", address: "2 Test Road", phone: "876 555 0200", type: "rentals", products: [] });
    S.fill = origFill;
    await S.evaluate(() => window.__catalogSync?.());
    await S.waitForFunction(() => document.querySelectorAll(".prod-row").length === 2, null, { timeout: 15000 });
    const staffList = await S.locator(".prod-row .prod-name").allTextContents();
    const hiddenAdd = await S.evaluate(() => getComputedStyle(document.getElementById("prod-add")).display === "none" && getComputedStyle(document.getElementById("mic-btn")).display === "none");
    check(staffList.map((t) => t.trim()).join(",") === "Chair,Round table" && await S.locator(".prod-row .prod-thumb").count() === 2 && hiddenAdd,
      "the staff phone's list is the owner's Booking items (with photos); typing or speaking a new item is switched off", staffList.join(", "));
    await S.screenshot({ path: path.join(OUT, "rent-hist-2-staff-list.png"), fullPage: true });

    // A rental: 4 chairs, out today, back in 2 days, deposit $20, ID photo, item photo, signed.
    await S.fill("#store", "Andrea Campbell");
    await S.fill("#address", "1 Test Lane, Kingston");
    await S.fill("#rental-phone", "876 555 0100");
    await S.fill("#rental-email", "andrea@example.com");
    await S.fill("#rental-due", day(2)); await S.locator("#rental-due").dispatchEvent("change");
    await S.fill("#rental-deposit", "20");
    await S.locator(".prod-row", { hasText: "Chair" }).first().locator(".prod-check").click();
    await S.locator(".prod-row", { hasText: "Chair" }).first().locator(".qty-input").fill("4");
    await S.waitForTimeout(700);
    await S.locator(".ag-item", { hasText: "Chair" }).locator(".ag-cond").selectOption("Fair");
    await S.locator(".ag-item", { hasText: "Chair" }).locator(".ag-note").fill("one wobbly leg");
    await S.locator(".ag-item", { hasText: "Chair" }).locator("input[type=file]").setInputFiles(await photoFile(S, "#38a169"));
    await S.waitForSelector('.ag-item:has-text("Chair") .ag-photo-img');
    await S.locator("#rental-id-file").setInputFiles(await photoFile(S, "#805ad5"));
    await S.waitForSelector(".rental-id-img");
    await S.check("#agreement-agree");
    await S.waitForTimeout(400);
    await signOn(S, "#sign-canvas");
    await S.waitForSelector("#sign-done:not([hidden])", { timeout: 8000 });
    await S.click("#sign-done");
    await S.waitForTimeout(2600);
    await S.waitForSelector("#rental-pickup-btn");
    check((await S.textContent("#rental-pickup-btn")).trim() === "Return", "the staff phone's rental that's out has a Return button");
    const inv = await savedInvoice(S);
    check(inv.items.length === 1 && /^bi_/.test(inv.items[0].productId), "the rental's item is the list item itself (picked, not typed)", inv.items[0].productId);
    await S.evaluate(() => window.__teamSync?.());
    await S.evaluate(() => window.__teamSync?.());

    // ── 2. Holds ─────────────────────────────────────────────────────────────────────────────────────────────
    check(await freeOf(bookKey, day(0), null, "Chair") === 6, "the staff rental that's out holds its 4 chairs (6 of 10 free today)");
    const bk = await (await post("/api/book/submit", { key: bookKey, day: day(1), dayTo: day(3), lines: [{ item: info.items[0].id, qty: 3 }], name: "Range Booker", phone: "876 555 0300", email: "range@example.com" })).json();
    check(bk.ok && bk.booking.dayTo === day(3), "a booking for three days (from one date to another)", JSON.stringify(bk).slice(0, 120));
    check(await freeOf(bookKey, day(1), day(3), "Chair") === 3 && await freeOf(bookKey, day(3), null, "Chair") === 7, "only what's free on every chosen day is offered (3 across days 1–3; 7 on day 3 alone)");
    const over = await post("/api/book/submit", { key: bookKey, day: day(2), lines: [{ item: info.items[0].id, qty: 4 }], name: "Too Many", phone: "876 555 0301", email: "many@example.com" });
    check(over.status === 409, "nobody can book more than is free (4 chairs on day 2 when 3 are free)", String(over.status));
    // The booking page itself: from/to dates, photos.
    const C = await (await browser.newContext({ ...PHONE })).newPage(); watch(C, "customer");
    await C.goto(made.bookingLink);
    await C.waitForSelector("#bk-day");
    await C.fill("#bk-day", day(1)); await C.locator("#bk-day").dispatchEvent("change");
    await C.fill("#bk-day-to", day(3)); await C.locator("#bk-day-to").dispatchEvent("change");
    await C.waitForFunction(() => /Free for all of/.test(document.getElementById("bk-day-note")?.textContent || ""), null, { timeout: 8000 });
    const chairMeta = await C.textContent('.bk-item:has-text("Chair") .bk-item-meta');
    check(/3 free/.test(chairMeta) && await C.locator(".bk-item .bk-item-photo").count() === 2, "the booking page: from and to dates, only what's free on all of them, with photos", chairMeta);
    await C.screenshot({ path: path.join(OUT, "rent-hist-3-booking-range.png"), fullPage: true });

    // ── 4. History: the full signed agreement ───────────────────────────────────────────────────────────────
    await own.getByRole("button", { name: "Refresh" }).click();
    await own.waitForSelector("#boss-rentals .rental-board-row");
    await own.locator("#boss-rentals .rental-board-open").first().click();
    await own.waitForSelector("#rental-file");
    const ft = (await own.textContent("#rental-file")).replace(/\s+/g, " ");
    check(await own.locator("#rf-wait").count() === 0 && await own.locator("#rf-sig-out").count() === 1 && await own.locator(".rf-id").count() === 1 && await own.locator(".rf-item .rf-photo").count() === 1
      && /Andrea Campbell/.test(ft) && /876 555 0100/.test(ft) && /andrea@example\.com/.test(ft) && /4 × Chair/.test(ft) && /Fair · one wobbly leg/.test(ft) && /Deposit\$20\.00/.test(ft.replace(/ /g, "")) && /I agree/.test(ft),
      "the owner sees the full signed agreement: customer, ID photo, items with condition and photo, dates, deposit, terms, signature", ft.slice(0, 200));
    const [pdf1] = await Promise.all([own.waitForEvent("download"), own.click("#rf-pdf")]);
    const b1 = fs.readFileSync(await pdf1.path());
    check(b1.subarray(0, 5).toString() === "%PDF-" && b1.length > 30000, "the agreement's PDF", `${pdf1.suggestedFilename()} · ${b1.length} bytes`);
    await own.screenshot({ path: path.join(OUT, "rent-hist-4-agreement.png"), fullPage: true });

    // ── 3. Return on the owner dashboard ────────────────────────────────────────────────────────────────────
    await own.click("#rf-return");
    await own.waitForSelector("dialog.rental-sheet[open]");
    const chairRow = own.locator('.pickup-item:has-text("Chair")');
    await chairRow.locator(".pickup-back").fill("3"); await chairRow.locator(".pickup-back").dispatchEvent("input");
    await chairRow.locator(".pickup-cond").selectOption("Worn");
    await chairRow.locator(".pickup-cost").fill("25"); await chairRow.locator(".pickup-cost").dispatchEvent("input");
    await signOn(own, "#pickup-canvas");
    await own.waitForFunction(() => !document.getElementById("pickup-finish").disabled, null, { timeout: 5000 });
    const sum = (await own.textContent("#pickup-sum")).replace(/\s+/g, " ");
    check(/Balance due ?\$13\.00/.test(sum), "the Return screen adds the missing chair ($25), takes off the $20 deposit: balance $13.00", sum);
    await own.screenshot({ path: path.join(OUT, "rent-hist-5-return.png"), fullPage: true });
    await own.click("#pickup-finish");
    await own.waitForSelector('#rental-file[data-status="returned"]', { timeout: 10000 });
    const rt = (await own.textContent("#rental-file")).replace(/\s+/g, " ");
    check(/Returned/.test(await own.textContent("#rf-status")) && (await own.textContent("#rf-balance")) === "$13.00" && await own.locator("#rf-sig-back").count() === 1 && /3 of 4 back · 1 missing/.test(rt) && /Missing: Chair/.test(rt),
      "after the return the file shows it: what came back, the charge, deposit off, the customer's second signature", rt.slice(0, 160));
    const [pdf2] = await Promise.all([own.waitForEvent("download"), own.click("#rf-pdf-return")]);
    const b2 = fs.readFileSync(await pdf2.path());
    check(b2.subarray(0, 5).toString() === "%PDF-" && /return/.test(pdf2.suggestedFilename()), "a return receipt (PDF)", pdf2.suggestedFilename());
    check(await freeOf(bookKey, day(0), null, "Chair") === 10 && await freeOf(bookKey, day(1), day(3), "Chair") === 7, "returned items are free to book again at once");
    await own.screenshot({ path: path.join(OUT, "rent-hist-6-returned.png"), fullPage: true });
    // The staff phone takes the owner's return.
    await S.evaluate(() => window.__teamSync?.());
    await S.waitForTimeout(800);
    const after = await savedInvoice(S);
    check(after.rental.returned && after.rental.returnedBy === "boss" && after.items.some((it) => it.name === "Missing: Chair" && /^rc:missing:bi_/.test(it.productId)) && /^data:image\/png/.test(after.rental.pickupSignature || ""),
      "the staff phone takes the owner's return (charges, signature) for its rental", JSON.stringify(after.items.map((i) => i.name)));
    await S.waitForFunction(() => /Returned/.test(document.querySelector("#rental-pickup .rental-status")?.textContent || ""), null, { timeout: 8000 }).then(() => check(true, "the open rental on the staff phone shows Returned"), () => check(false, "the open rental on the staff phone shows Returned"));
    // A second sync doesn't undo it on the dashboard.
    await S.evaluate(() => window.__teamSync?.());
    const bt = await own.evaluate(() => JSON.parse(sessionStorage.getItem("marlon.boss.token")));
    const bd = await (await fetch(`${BASE}/api/boss/data`, { headers: { Authorization: `Bearer ${bt}` } })).json();
    check(bd.invoices.find((x) => x.store === "Andrea Campbell")?.rental?.returned === true, "the return stays on the dashboard after the staff phone syncs");
    // Rental history: the invoices list opens any rental, past or present.
    await own.click(".rf-back");
    await own.waitForSelector(".boss-open-rental");
    check(/Open agreement and return/.test(await own.textContent(".boss-open-rental")), "every rental in the invoices list opens its agreement (and return)");

    // The owner's edits reach the staff phone.
    await own.locator('.boss-item:has-text("Round table") .boss-item-edit').click();
    await own.fill("#boss-item-name", "Long table");
    await own.click("#boss-item-save");
    await own.waitForSelector('.boss-item:has-text("Long table")');
    await S.evaluate(() => window.__catalogSync?.());
    await S.waitForFunction(() => [...document.querySelectorAll(".prod-row .prod-name")].some((e) => /Long table/.test(e.textContent)), null, { timeout: 10000 })
      .then(() => check(true, "an item renamed in Booking items is renamed on the staff phone"), () => check(false, "an item renamed in Booking items is renamed on the staff phone"));

    // ── 5. Console: the rental company's file says Staff ────────────────────────────────────────────────────
    const con = await (await browser.newContext({ ...PHONE })).newPage(); watch(con, "console");
    await con.goto(`${BASE}/console`);
    await con.fill("#con-pass", "local-test-passcode");
    await con.click("button[type=submit]");
    await con.waitForSelector(".con-tabbar .con-tab");
    await con.click('.con-tab[data-tab="rentals"]');
    await con.locator('[data-list="rentals"] .con-row', { hasText: "Test Rental" }).click();
    await con.waitForSelector("#file-booking-on");
    const cf = await con.evaluate(() => document.querySelector(".ed-page").innerText);
    check(/Links, phones and staff/.test(cf) && !/\brep(s)?\b/i.test(cf), "the console's rental company file says Staff, never Rep");

    check(!errors.length, "no page errors", errors.join(" | "));
  } catch (e) {
    console.error(e, errors, w.log.filter((l) => /api error/.test(l)).join(""));
    check(false, "the test ran to the end", e.message.split("\n")[0]);
  } finally {
    await browser.close();
    await w.stop();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll rental history checks passed");
  process.exit(failures ? 1 : 0);
})();

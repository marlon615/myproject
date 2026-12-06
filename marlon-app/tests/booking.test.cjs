/**
 * The Maker's Console tabs and the Marlon Rentals booking link, with the real Worker (wrangler dev) and real phones at
 * phone size. Nothing here touches the live site.
 *   - Console: five tabs in order, swipe or tap, alphabetical lists with a search as you type, a customer file with every
 *     control (on/off switch, links with Copy, contact, Pro, payments, delete), "Everything on one page" still there.
 *   - New rental company: owner dashboard link, staff link and booking link made together; booking link on/off.
 *   - Owner dashboard: booking link with Copy, items with how many, new bookings, Accept / Cancel, a filled-in text/email.
 *   - Booking page: company name and items, only what's free on the date, name/phone/email, submit; held items can't be
 *     double-booked; switched off → "bookings are closed".
 */
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path");
const { chromium } = require("playwright");
const { acceptBossTerms } = require("./fixture.cjs");

const PORT = 8851, BASE = `http://localhost:${PORT}`;
const APP = path.join(__dirname, ".."), OUT = path.join(__dirname, "output");
const WRANGLER = path.join(APP, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const post = (p, body, token) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function startWorker(stateDir) {
  const log = [];
  const child = spawn(WRANGLER, ["dev", "--port", String(PORT), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn"], {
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

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const build = spawnSync(process.execPath, [path.join(APP, "scripts", "build-worker.cjs")], { cwd: APP, encoding: "utf8" });
  check(build.status === 0, "the app packs into the Worker", build.stderr);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "marlon-booking-"));
  const w = startWorker(stateDir);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => { page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`)); page.on("dialog", (d) => d.accept()); };
  try {
    await w.ready;
    const token = (await (await post("/api/console/claim", { passcode: "local-test-passcode" })).json()).token;
    for (const [name, extra] of [["Zed Hardware", {}], ["alpha Foods", { phone: "+1 876 555 0101" }], ["Mango Traders", { kind: "team" }]]) {
      await post("/api/console/buyers", { name, devices: 1, amount: 50, ...extra }, token);
    }

    // ── The console: five tabs, alphabetical lists, search ───────────────────────────────────────────────────
    const ctx = await browser.newContext({ ...PHONE });
    const con = await ctx.newPage(); watch(con, "console");
    await con.goto(`${BASE}/console`);
    await con.fill("#con-pass", "local-test-passcode");
    await con.click("button[type=submit]");
    await con.waitForSelector(".con-tabbar .con-tab");
    const tabs = await con.locator(".con-tab").allTextContents();
    check(JSON.stringify(tabs) === JSON.stringify(["Marlon invoicing", "Marlon Pro", "Marlon Pay", "Marlon Inventory", "Marlon Rentals"]), "five tabs, in order", tabs.join(" | "));
    const names = await con.locator('[data-list="invoicing"] .con-row-name').allTextContents();
    check(JSON.stringify(names) === JSON.stringify(["alpha Foods", "Mango Traders", "Zed Hardware"]), "Marlon invoicing: a compact alphabetical list", names.join(", "));
    await con.fill("#con-search-invoicing", "man");
    const found = await con.locator('[data-list="invoicing"] .con-row-name').allTextContents();
    check(found.length === 1 && found[0] === "Mango Traders", "the search finds a customer as you type", found.join(", "));
    await con.fill("#con-search-invoicing", "555 0101");
    check((await con.locator('[data-list="invoicing"] .con-row-name').allTextContents())[0] === "alpha Foods", "the search also finds by phone");
    await con.fill("#con-search-invoicing", "");
    await con.screenshot({ path: path.join(OUT, "booking-1-console-tabs.png") });
    // Swipe: scroll the track sideways one screen and the Pro tab lights up.
    await con.evaluate(() => { const t = document.getElementById("con-track"); t.scrollTo({ left: t.clientWidth, behavior: "auto" }); });
    await con.waitForFunction(() => document.querySelector('.con-tab[data-tab="pro"]').classList.contains("is-on"), null, { timeout: 3000 }).then(() => check(true, "swiping sideways moves to the next tab (Marlon Pro)"), () => check(false, "swiping sideways moves to the next tab (Marlon Pro)"));
    await con.click('.con-tab[data-tab="inventory"]');
    await con.waitForFunction(() => /Inventory isn't connected|couldn't be reached|Linked|Unpaid|None yet/.test(document.querySelector('[data-list="inventory"]')?.textContent || ""), null, { timeout: 8000 });
    check(true, "the Inventory tab loads (here without Inventory running: it says so instead of breaking)", await con.textContent('[data-list="inventory"]'));

    // ── A customer's file has every control ─────────────────────────────────────────────────────────────────
    await con.click('.con-tab[data-tab="invoicing"]');
    await con.locator('[data-list="invoicing"] .con-row', { hasText: "Mango Traders" }).click();
    await con.waitForSelector(".ed-page #file-on");
    const file = await con.textContent(".ed-page");
    check(await con.locator("#file-on").count() === 1 && await con.locator("#ed-pro").count() === 1 && await con.locator("#ed-name").count() === 1 && await con.locator("#ed-phone").count() === 1
      && /Payments/.test(file) && await con.locator(".con-delete").count() === 1 && await con.locator(".con-file-card .con-copy-all, .con-file-card .con-copy").count() >= 1,
      "a customer's file: on/off switch, contact, Marlon Pro, links with Copy, payments and delete, on one screen");
    check(await con.locator(".con-slot .btn", { hasText: "Replace link" }).count() === 1, "the file keeps the rep link controls (Replace link)");
    await con.screenshot({ path: path.join(OUT, "booking-2-customer-file.png"), fullPage: true });
    await con.click(".con-file-switch .ed-switch-track");
    await con.waitForFunction(() => document.querySelector("#file-on") && !document.querySelector("#file-on").checked, null, { timeout: 5000 });
    const off = (await (await fetch(`${BASE}/api/console/buyers`, { headers: { Authorization: `Bearer ${token}` } })).json()).buyers.find((b) => b.name === "Mango Traders").off;
    check(off === true, "the file's switch switches the company off");
    await con.click(".con-file-switch .ed-switch-track");
    await con.waitForFunction(() => document.querySelector("#file-on")?.checked, null, { timeout: 5000 });
    await con.click(".ed-back");
    await con.waitForSelector('[data-list="invoicing"]');
    check(new URL(con.url()).hash === "#tab/invoicing", "‹ Back returns to the tab you came from", new URL(con.url()).hash);

    // ── New rental company: three links together ─────────────────────────────────────────────────────────────
    await con.click('.con-tab[data-tab="rentals"]');
    await con.click('#con-panel-rentals .con-new-btn');
    await con.fill("#rent-name", "Test Party Rentals");
    await con.fill("#rent-amount", "300");
    await con.click("#rent-create");
    await con.waitForSelector(".con-rent-created");
    const ownerLink = await con.inputValue(".con-rent-created .con-owner-link .con-link");
    const staffLink = await con.inputValue(".con-rent-created .con-staff-link .con-link");
    const bookLink = await con.inputValue(".con-rent-created .con-booking-link .con-link");
    check(/\/boss\?b=[0-9a-f]{32}$/.test(ownerLink) && /\/\?k=[0-9a-f]{32}$/.test(staffLink) && /\/book\?c=[0-9a-f]{32}$/.test(bookLink), "the owner dashboard, staff and booking links are made at the same time", [ownerLink, staffLink, bookLink].join(" "));
    await con.click(".con-open-file");
    await con.waitForSelector("#file-booking-on");
    check(await con.locator(".con-rental-box .con-copy").count() >= 3 && await con.isChecked("#file-booking-on"), "the company's file shows all three links with Copy, and the booking link switch (on)");
    await con.screenshot({ path: path.join(OUT, "booking-3-rental-file.png"), fullPage: true });
    const rent = (await (await fetch(`${BASE}/api/console/buyers`, { headers: { Authorization: `Bearer ${token}` } })).json()).buyers.find((b) => b.name === "Test Party Rentals");
    check(rent.kind === "team" && rent.devices === 1 && rent.businessType === "rentals", "a rental company is a team with one staff place, business type Rentals");

    // ── Owner dashboard: booking link, items ────────────────────────────────────────────────────────────────
    const octx = await browser.newContext({ ...PHONE });
    const own = await octx.newPage(); watch(own, "owner");
    await own.goto(ownerLink);
    await own.fill("#boss-pass", "owner-pass-1");
    await own.fill("#boss-pass2", "owner-pass-1");
    await own.click("button[type=submit]");
    await acceptBossTerms(own);
    await own.waitForSelector("#boss-book-link");
    check(await own.inputValue("#boss-book-link") === bookLink && await own.locator(".boss-book-copy").count() === 1, "the owner dashboard shows the booking link with a Copy button");
    for (const [n, p, q] of [["Folding chair", "5", "3"], ["Party tent", "120", "1"], ["Cooler", "", "2"]]) {
      await own.fill("#boss-item-name", n); await own.fill("#boss-item-price", p); await own.fill("#boss-item-qty", q);
      await own.click("#boss-item-save");
      await own.waitForSelector(`.boss-item:has-text("${n}")`);
    }
    check(await own.locator(".boss-item").count() === 3, "the owner adds the items customers can book, with how many they have");

    // ── The booking page ────────────────────────────────────────────────────────────────────────────────────
    const D = day(3);
    const cctx = await browser.newContext({ ...PHONE });
    const cus = await cctx.newPage(); watch(cus, "customer");
    await cus.goto(bookLink);
    await cus.waitForSelector("#bk-day");
    check(/Test Party Rentals/.test(await cus.textContent("h1")) && (await cus.locator(".bk-item").count()) === 3, "the booking page shows the company's name and its items");
    await cus.fill("#bk-day", D); await cus.dispatchEvent("#bk-day", "change");
    await cus.waitForSelector('.bk-item[data-item] .bk-plus');
    const plus = (name) => cus.locator(".bk-item", { hasText: name }).locator(".bk-plus");
    await plus("Folding chair").click(); await plus("Folding chair").click(); await plus("Party tent").click();
    check(await plus("Party tent").isDisabled(), "you can't pick more than are free that day (1 tent)");
    await cus.fill("#bk-name", "Test Customer One"); await cus.fill("#bk-phone", "876 555 0001"); await cus.fill("#bk-email", "one@example.com");
    await cus.screenshot({ path: path.join(OUT, "booking-4-booking-page.png"), fullPage: true });
    await cus.click("#bk-send");
    await cus.waitForSelector("#bk-done");
    const myLink = await cus.inputValue(".bk-link");
    check(/2 × Folding chair/.test(await cus.textContent("#bk-done")) && /\/book\?r=[0-9a-f]{32}$/.test(myLink), "the customer submits and gets their booking, with a link to check it");

    // The same date again: the held tent is gone, chairs left 1; booking beyond it is refused by the server.
    const key = bookLink.split("c=")[1];
    const info = await (await post("/api/book/info", { key, day: D })).json();
    const free = Object.fromEntries(info.items.map((i) => [i.name, i.free]));
    check(free["Party tent"] === 0 && free["Folding chair"] === 1 && free.Cooler === 2, "the booking holds its items for that date", JSON.stringify(free));
    const tent = info.items.find((i) => i.name === "Party tent").id;
    const dbl = await post("/api/book/submit", { key, day: D, lines: [{ item: tent, qty: 1 }], name: "Second", phone: "8765550002", email: "two@example.com" });
    check(dbl.status === 409, "nobody can double-book the tent for that date", `HTTP ${dbl.status}`);
    const same = await Promise.all([1, 2].map((n) => post("/api/book/submit", { key, day: D, lines: [{ item: info.items.find((i) => i.name === "Folding chair").id, qty: 1 }], name: `Race ${n}`, phone: "8765550003", email: "r@example.com" })));
    check(same.map((r) => r.status).sort().join(",") === "200,409", "two customers booking the last chair at the same moment: one gets it, the other is told it's taken", same.map((r) => r.status).join(","));
    const other = await (await post("/api/book/info", { key, day: day(4) })).json();
    check(other.items.find((i) => i.name === "Party tent").free === 1, "the next day the tent is free again");
    const c2 = await cctx.newPage(); watch(c2, "customer 2");
    await c2.goto(bookLink); await c2.waitForSelector("#bk-day");
    await c2.fill("#bk-day", D); await c2.dispatchEvent("#bk-day", "change");
    await c2.waitForFunction(() => /Free on/.test(document.getElementById("bk-day-note")?.textContent || ""));
    check(!(await c2.locator(".bk-item", { hasText: "Party tent" }).count()) && !(await c2.locator(".bk-item", { hasText: "Folding chair" }).count()), "a second customer sees only the items still free on that date");
    const bad = await post("/api/book/submit", { key, day: "2020-01-01", lines: [{ item: tent, qty: 1 }], name: "Old", phone: "8765550002", email: "two@example.com" });
    const noMail = await post("/api/book/submit", { key, day: day(5), lines: [{ item: tent, qty: 1 }], name: "X", phone: "8765550002", email: "nope" });
    check(bad.status === 400 && noMail.status === 400, "a past date or a bad email is refused");

    // ── The owner accepts / cancels; the customer is told ────────────────────────────────────────────────────
    await own.click("button:has-text('Refresh')");
    await own.waitForFunction(() => document.querySelectorAll(".boss-book-new .boss-booking").length === 2, null, { timeout: 10000 });
    check(/2 new/.test(await own.textContent("#boss-h-book")), "new bookings land in the owner dashboard");
    await own.locator(".boss-book-new .boss-booking", { hasText: "Test Customer One" }).locator(".boss-book-accept").click();
    await own.waitForSelector(".boss-book-notice.is-accepted");
    const sms = await own.getAttribute(".boss-book-notice .boss-book-sms", "href"), mail = await own.getAttribute(".boss-book-notice .boss-book-email", "href");
    check(/^sms:8765550001\?&body=.*confirmed/.test(decodeURIComponent(sms)) && /^mailto:one@example\.com\?subject=.*confirmed/.test(decodeURIComponent(mail)),
      "after Accept: a text and an email to the customer, already written", decodeURIComponent(sms).slice(0, 120));
    check(/^https:\/\/wa\.me\/18765550001\?text=/.test(await own.getAttribute(".boss-book-notice .boss-book-wa", "href")), "WhatsApp gets the number with its country code (+1 for a 10-digit local number)");
    await own.screenshot({ path: path.join(OUT, "booking-5-owner-accepted.png"), fullPage: true });
    const st1 = await (await post("/api/book/status", { ref: myLink.split("r=")[1] })).json();
    check(st1.booking.status === "accepted", "the customer's booking page says Accepted");
    await own.click(".boss-book-notice button:has-text('Done')");
    await own.locator(".boss-book-new .boss-booking", { hasText: "Race" }).locator(".boss-book-cancel").click();
    await own.waitForSelector(".boss-book-notice.is-cancelled");
    check(/cancelled/.test(decodeURIComponent(await own.getAttribute(".boss-book-notice .boss-book-sms", "href"))), "after Cancel: a cancellation text, already written");
    const after = await (await post("/api/book/info", { key, day: D })).json();
    check(after.items.find((i) => i.name === "Folding chair").free === 1, "a cancelled booking frees its items for that date");

    // ── Booking link off → bookings are closed ──────────────────────────────────────────────────────────────
    await con.reload();
    await con.waitForSelector("#file-booking-on");
    await con.click(".con-booking-switch .ed-switch-track");
    await con.waitForFunction(() => document.querySelector("#file-booking-on") && !document.querySelector("#file-booking-on").checked, null, { timeout: 5000 });
    await c2.goto(bookLink);
    await c2.waitForSelector('[data-state="closed"]');
    check(/closed/i.test(await c2.textContent("main")), "with the booking link off, the page says bookings are closed");
    await c2.screenshot({ path: path.join(OUT, "booking-6-closed.png") });
    const closedTry = await post("/api/book/submit", { key, day: day(6), lines: [{ item: tent, qty: 1 }], name: "Z", phone: "8765550002", email: "z@example.com" });
    check(closedTry.status === 409, "and no booking can be sent while it's off");
    await post("/api/console/booking", { id: rent.id, off: false }, token);
    check((await (await post("/api/book/info", { key })).json()).state === "open", "switched on again, it opens");

    // ── "Everything on one page" is still there ──────────────────────────────────────────────────────────────
    await con.goto(`${BASE}/console#more`);
    await con.waitForSelector(".con-all-btn");
    await con.click(".con-all-btn");
    await con.waitForSelector(".con-buyer");
    check(await con.locator(".con-new").count() === 1 && await con.locator(".con-buyer").count() === 4, "More → Everything on one page shows the old full console");
    const left = (await (await post("/api/console/delete-buyer", { id: rent.id }, token)).json()).left;
    check(left.bookings === 0 && left.bookItems === 0, "deleting a rental company removes its bookings and items too");
    check(errors.length === 0, "no page errors", errors.join("; "));
  } catch (e) { check(false, "the test ran to the end", e.stack); }
  finally { await browser.close(); await w.stop(); fs.rmSync(stateDir, { recursive: true, force: true }); }
  console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
  process.exit(failures ? 1 : 0);
})();

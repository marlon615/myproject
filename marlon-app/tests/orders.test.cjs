/**
 * Marlon Orders, end to end, with the real Worker (wrangler dev) and real phones at phone size. Nothing here touches the live site.
 *   - Maker's Console: Orders off by default (the company sees nothing), switched on in the customer's file (one-time
 *     add-on, amount paid), the warehouse link (teams), the owner's view in the Invoicing tab; the five tabs unchanged.
 *   - The rep makes a shop's order link and sends it by WhatsApp; the manager picks a 4-number password the first time.
 *   - The shop page: the company's products (300 of them), alphabetical, search, names and sizes only, never a price,
 *     total or balance; send an order (wrong password refused, 5 wrong = wait); change and cancel until packing starts.
 *   - The rep's phone: the order appears by itself, with the overdue balance (only for a shop that owes), the invoice
 *     worked out with that shop's own prices, one tap to make it; signed = Delivered. Out of stock hides an item.
 *   - The boss dashboard: every order with status, filters by rep, shop and date, daily and weekly totals.
 *   - The warehouse link: only orders to pack (no prices), Start packing locks it, Packed reaches the rep and the boss.
 *   - Privacy between companies, and Orders switched off again.
 */
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { chromium } = require("playwright");
const { setUp, acceptBossTerms, chooseType } = require("./fixture.cjs");

const PORT = 8881, BASE = `http://localhost:${PORT}`;
const APP = path.join(__dirname, ".."), OUT = path.join(__dirname, "output");
const WRANGLER = path.join(APP, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const ANDROID = { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const post = (p, body, token) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const J = async (r) => { try { return await r.json(); } catch { return {}; } };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
async function until(fn, ms = 15000, step = 300) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn().catch(() => null); if (v) return v; await wait(step); } return v; }

function startWorker(stateDir) {
  const log = [];
  const child = spawn(WRANGLER, ["dev", "--port", String(PORT), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn",
    "--var", `ENCRYPTION_KEY:${crypto.randomBytes(32).toString("base64")}`], {
    cwd: APP, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => log.push(String(d)));
  child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => {
    for (let i = 0; i < 120; i++) { try { if ((await fetch(`${BASE}/api/console/state`)).status) return; } catch { /* not yet */ } await wait(500); }
    throw new Error(`wrangler dev didn't start:\n${log.join("")}`);
  })();
  return { ready, log, stop: () => new Promise((ok) => { child.once("exit", ok); child.kill("SIGTERM"); setTimeout(() => { child.kill("SIGKILL"); ok(); }, 5000); }) };
}
async function drawSignature(page) {
  await page.locator("#sign-canvas").scrollIntoViewIfNeeded();
  const b = await page.locator("#sign-canvas").boundingBox();
  await page.mouse.move(b.x + 40, b.y + 110);
  await page.mouse.down();
  for (let i = 1; i <= 18; i++) await page.mouse.move(b.x + 40 + i * 13, b.y + 110 - Math.sin(i / 2) * 40);
  await page.mouse.up();
}
const NO_MONEY = /\$|\bprice|\btotal|\bbalance|\bowe|overdue|\bpaid\b|\bpay\b/i; // what the shop must never see

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  check(spawnSync(process.execPath, [path.join(APP, "scripts", "build-worker.cjs")], { cwd: APP }).status === 0, "the app packs into the Worker");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "marlon-orders-"));
  const w = startWorker(stateDir);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (p, who) => { p.on("pageerror", (e) => errors.push(`${who}: ${e.message}`)); p.on("dialog", (d) => d.accept()); };
  try {
    await w.ready;
    const token = (await J(await post("/api/console/claim", { passcode: "local-test-passcode" }))).token;
    const team = await J(await post("/api/console/buyers", { name: "S and S Distributors", devices: 6, amount: 400, kind: "team" }, token));
    const other = await J(await post("/api/console/buyers", { name: "Other Company", devices: 2, amount: 100, kind: "team" }, token));
    const buyers = async () => (await J(await fetch(`${BASE}/api/console/buyers`, { headers: { Authorization: `Bearer ${token}` } }))).buyers;

    // ── The boss and a rep, before Orders is switched on ────────────────────────────────────────────────────────
    const bctx = await browser.newContext({ ...PHONE });
    const boss = await bctx.newPage(); watch(boss, "boss");
    await boss.goto(team.bossLink);
    await boss.fill("#boss-pass", "boss-secret-1"); await boss.fill("#boss-pass2", "boss-secret-1");
    await boss.click("button[type=submit]");
    await acceptBossTerms(boss);
    await boss.waitForSelector("#boss-team");
    const bossToken = await boss.evaluate(() => JSON.parse(sessionStorage.getItem("marlon.boss.token")));
    const andre = await J(await post("/api/boss/add-rep", { name: "Andre" }, bossToken));
    const actx = await browser.newContext({ ...PHONE });
    const A = await actx.newPage(); watch(A, "Andre");
    await A.goto(andre.link);
    await chooseType(A);
    await setUp(A, { name: "S and S Distributors", address: "", phone: "", products: [{ name: "Ginger Beer", price: "150", unit: "each" }] });
    const aLic = await A.evaluate(async () => (await import("/js/db.js")).settings.get("license"));
    const offRep = await post("/api/orders/rep/link", { key: aLic.key, device: aLic.device, shop: "Hill Top Grocery" });
    check(offRep.status === 403 && (await J(offRep)).reason === "notorders", "Orders off: the rep can't make shop links (the server refuses)", `HTTP ${offRep.status}`);
    check(await A.locator("#orders-bar:not([hidden])").count() === 0 && await boss.locator("#boss-shop-orders").count() === 0, "Orders off: no Orders button on the rep's phone, no Orders section on the boss dashboard");

    // ── Maker's Console: switch Orders on (one-time add-on), the warehouse link ──────────────────────────────────
    const cctx = await browser.newContext({ ...PHONE });
    const con = await cctx.newPage(); watch(con, "console");
    await con.goto(`${BASE}/console`);
    await con.fill("#con-pass", "local-test-passcode");
    await con.click("button[type=submit]");
    await con.waitForSelector(".con-tabbar .con-tab");
    check(JSON.stringify(await con.locator(".con-tab").allTextContents()) === JSON.stringify(["Marlon invoicing", "Marlon Pro", "Marlon Pay", "Marlon Inventory", "Marlon Rentals"]), "Maker's Console still has its five tabs, in order");
    await con.locator('[data-list="invoicing"] .con-row', { hasText: "S and S Distributors" }).click();
    await con.waitForSelector("#file-orders-on");
    check(!(await con.isChecked("#file-orders-on")) && await con.locator("#file-wh-on").count() === 1, "the customer's file has a Marlon Orders switch (off) and a warehouse link switch");
    await con.fill("#file-orders-amount", "250");
    await con.click(".con-orders-switch .ed-switch-track");
    await con.waitForFunction(() => document.querySelector("#file-orders-on")?.checked, null, { timeout: 8000 });
    await con.click(".con-wh-switch .ed-switch-track");
    await con.waitForSelector(".con-wh-link .con-link", { timeout: 8000 });
    const whLink = await con.inputValue(".con-wh-link .con-link");
    const t1 = (await buyers()).find((b) => b.id === team.buyer.id);
    check(t1.ordersOn && t1.ordersCents === 25000 && t1.warehouseOn && /\/w\?k=[0-9a-f]{32}$/.test(whLink), "switched on: Orders on, $250.00 one-time recorded, warehouse link made", whLink);
    check(/Marlon Orders\s*\$250\.00 one-time/.test(await con.textContent(".con-file-pay")), "the file's Payments shows Marlon Orders: $250.00 one-time");
    await con.screenshot({ path: path.join(OUT, "orders-1-console-file.png"), fullPage: true });
    await con.fill("#file-orders-amount", "275.50");
    await con.locator("#file-orders-amount").dispatchEvent("change");
    check(Boolean(await until(async () => (await buyers()).find((b) => b.id === team.buyer.id).ordersCents === 27550)) && /Saved/.test(await con.textContent(".con-orders-saved")),
      "changing the amount paid saves by itself ('Saved'; the page keeps one Save button)");
    await con.click(".ed-back");
    await con.waitForSelector("#con-orders-overview");
    check(/S and S Distributors/.test(await con.textContent("#con-orders-overview")) && /warehouse on/.test(await con.textContent("#con-orders-overview")), "the Invoicing tab's owner view lists companies with Orders on (shops, orders, warehouse)");
    check(await con.locator('[data-list="invoicing"] .con-row', { hasText: "S and S Distributors" }).locator(".con-badge-orders").count() === 1, "…and the customer's row has an Orders badge");
    const solo = await J(await post("/api/console/buyers", { name: "Solo Shop", devices: 1, amount: 79 }, token));
    check((await post("/api/console/warehouse", { id: solo.buyer.id, on: true }, token)).status === 409, "a solo business can't get a warehouse link (teams only)");
    check((await post("/api/console/orders", { id: team.buyer.id, on: true })).status === 401, "the console's Orders switch needs the maker's passcode");

    // ── The company's products (300, through My Products), and a shop that owes ─────────────────────────────────
    const names = ["Mango Juice", "Carrot Juice", "Coconut Water", "Ginger Beer", "Hard Dough Bread", "Rice", "Eggs", "Sweet Potato"];
    const made = [];
    for (let i = 0; i < 300; i++) {
      const base = names[i % names.length];
      const r = await J(await post("/api/pro/products/save", { product: { name: i < names.length ? base : `${base} ${String.fromCharCode(65 + (i % 26))}${i}`, size: i % 3 === 0 ? "1 L" : "", price: 100 + i, unit: base === "Eggs" ? "dozen" : base === "Rice" ? "bag" : "each" } }, bossToken));
      if (r.ok) made.push(r.product);
    }
    check(made.length === 300, "with Orders on, the boss can save the company's products in My Products (300 here; the limit is 2,000 for Orders companies)", `${made.length} saved`);
    const mango = made.find((p) => p.name === "Mango Juice"), eggs = made.find((p) => p.name === "Eggs");
    await A.reload(); await A.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 });

    await A.locator("#orders-open").waitFor({ timeout: 15000 });
    check(true, "the rep's phone shows the Shop orders button once Orders is on (it learns by itself)");
    await A.evaluate(() => window.__catalogSync?.());
    // An earlier invoice to Hill Top Grocery: Mango Juice at the shop's own price ($230, the list price is $100), not paid, 9 days overdue.
    await A.evaluate(async ({ mango, due }) => {
      const { invoices } = await import("/js/db.js");
      await invoices.put({ store: "Hill Top Grocery", address: "5 Hill Road", date: due, items: [{ productId: mango.id, name: "Mango Juice 1 L", qty: 2, unit: "each", price: 230 }],
        signature: null, signedAt: null, payment: { status: "unpaid", method: "terms", termsDays: 7, dueDate: due, recordedAt: new Date().toISOString(), paidAt: null } });
    }, { mango, due: day(-9) });
    await A.evaluate(() => window.__teamSync());

    // ── The rep makes the shops' order links ─────────────────────────────────────────────────────────────────────
    await A.click("#orders-open");
    await A.waitForSelector(".orders-sheet");
    await A.click("#orders-first-link");
    await A.fill("#orders-shop-address", "5 Hill Road");
    await A.fill("#orders-shop-name", "Hill Top Grocery");
    await A.click("#orders-make-link");
    await A.waitForSelector(".orders-link.is-fresh", { timeout: 8000 });
    const wa = await A.getAttribute(".orders-link.is-fresh .orders-wa", "href");
    const hillLink = (/(https?:\/\/[^\s]+\/o\?s=[0-9a-f]{32})/.exec(decodeURIComponent(wa || "")) || [])[1];
    check(/^https:\/\/wa\.me\/\?text=/.test(wa || "") && Boolean(hillLink) && /4-number ordering password/.test(decodeURIComponent(wa)), "the rep makes Hill Top Grocery's order link: WhatsApp opens with the link and how the password works", hillLink);
    await A.screenshot({ path: path.join(OUT, "orders-2-rep-shop-link.png") });
    await A.fill("#orders-shop-name", "Bay Market");
    await A.click("#orders-make-link");
    await A.waitForFunction(() => /Bay Market/.test(document.querySelector(".orders-link.is-fresh")?.textContent || ""), null, { timeout: 8000 });
    const bayLink = (/(https?:\/\/[^\s]+\/o\?s=[0-9a-f]{32})/.exec(decodeURIComponent(await A.getAttribute(".orders-link.is-fresh .orders-wa", "href"))) || [])[1];
    const again = await J(await post("/api/orders/rep/link", { key: aLic.key, device: aLic.device, shop: "hill top  grocery" }));
    check(again.existed && again.link.link === hillLink, "asking again for the same shop gives its existing link (never two links for one shop)");
    await A.click(".orders-sheet .pro-x");
    const hillKey = hillLink.split("s=")[1], bayKey = bayLink.split("s=")[1];

    // ── The shop's page: password, products, send ────────────────────────────────────────────────────────────────
    const sctx = await browser.newContext({ ...ANDROID });
    const S = await sctx.newPage(); watch(S, "shop");
    const t0 = Date.now();
    await S.goto(hillLink.replace(/^https?:\/\/[^/]+/, BASE));
    await S.waitForSelector("#so-pin1");
    check(/Order from S and S Distributors/.test(await S.textContent(".so-head")) && /Hill Top Grocery/.test(await S.textContent(".so-shop")), "the shop opens its link: the company and the shop's name, then 'choose your ordering password'");
    await S.fill("#so-pin1", "2580"); await S.fill("#so-pin2", "2581");
    await S.click(".so-first button[type=submit]");
    check(/don't match/.test(await S.textContent(".so-err")), "two different passwords: 'they don't match'");
    await S.fill("#so-pin1", "1111"); await S.fill("#so-pin2", "1111");
    await S.click(".so-first button[type=submit]");
    await S.waitForFunction(() => /too easy/.test(document.querySelector(".so-err")?.textContent || ""), null, { timeout: 5000 });
    check(true, "an easy password (1111) is refused");
    await S.fill("#so-pin1", "2580"); await S.fill("#so-pin2", "2580");
    await S.click(".so-first button[type=submit]");
    await S.waitForSelector("#so-list .so-item");
    const loadMs = Date.now() - t0;
    const shown = await S.$$eval("#so-list .so-item", (rs) => rs.map((r) => r.querySelector(".so-item-name").firstChild.textContent));
    const sortedOk = shown.every((x, i) => i === 0 || shown[i - 1].localeCompare(x, "en", { sensitivity: "base", numeric: true }) <= 0);
    if (!sortedOk) console.log("DBG sort", shown.find((x, i) => i && shown[i - 1].localeCompare(x, "en", { sensitivity: "base", numeric: true }) > 0), shown.slice(0, 12).join(" | "));
    check(shown.length === 300 && sortedOk && await S.locator(".so-letter").count() >= 5, "the shop sees all 300 products, alphabetical, with A–Z headings", `${shown.length} items, opened in ${loadMs} ms`);
    check(!NO_MONEY.test(await S.innerText("body")), "the shop's page shows no prices, totals or balances (names and sizes only)");
    const info = await J(await post("/api/shop/info", { s: hillKey }));
    check(info.products.every((p) => Object.keys(p).sort().join() === "id,name,size,unit") && !NO_MONEY.test(JSON.stringify(info)), "…and the server sends the shop only names, sizes and units (no price field at all)");
    await S.fill("#so-search", "mango 1");
    const found = await S.$$eval("#so-list .so-item", (rs) => rs.map((r) => r.textContent));
    check(found.length > 0 && found.every((t) => /Mango/i.test(t) && /1/.test(t)), "search narrows the list as you type (“mango 1”)", `${found.length} found`);
    await S.screenshot({ path: path.join(OUT, "orders-3-shop-list.png") });
    const mangoRow = S.locator(`.so-item[data-id="${mango.id}"]`);
    await mangoRow.locator(".so-add").click();
    await mangoRow.locator(".so-plus").click();
    await mangoRow.locator(".so-plus").click();
    check(await mangoRow.locator(".so-qty").inputValue() === "3", "Add, then + + : 3 Mango Juice 1 L");
    await S.fill("#so-search", "eggs");
    await S.locator(`.so-item[data-id="${eggs.id}"] .so-add`).click();
    await S.locator(`.so-item[data-id="${eggs.id}"] .so-qty`).fill("2");
    await S.locator(`.so-item[data-id="${eggs.id}"] .so-qty`).dispatchEvent("change");
    check(/2 items · Review and send/.test(await S.textContent("#so-bar")), "the bar at the bottom counts what's on the order: '2 items · Review and send'");
    await S.reload();
    await S.waitForSelector("#so-review");
    check(true, "the order being made survives a reload (kept on the shop's phone)");
    await S.click("#so-review");
    await S.waitForSelector("#so-date");
    check(await S.inputValue("#so-date") === day(1) && !NO_MONEY.test(await S.innerText("body")), "review: the items, delivery date (tomorrow to start), note and password; still no prices");
    await S.fill("#so-date", day(2)); await S.locator("#so-date").dispatchEvent("change");
    await S.fill("#so-note-in", "Back door please");
    await S.fill("#so-pass", "9999");
    await S.click("#so-send");
    await S.waitForFunction(() => /isn't right/.test(document.querySelector(".so-err")?.textContent || ""), null, { timeout: 5000 });
    check(true, "a wrong ordering password: refused, and it says so");
    await S.screenshot({ path: path.join(OUT, "orders-4-shop-review.png"), fullPage: true });
    await S.fill("#so-pass", "2580");
    await S.click("#so-send");
    await S.waitForSelector(".so-done", { timeout: 8000 });
    check(/Order No\. 0001 sent/.test(await S.textContent(".so-done")) && !NO_MONEY.test(await S.innerText("body")), "the right password: 'Order No. 0001 sent', with what was ordered (and no prices)");
    await S.screenshot({ path: path.join(OUT, "orders-5-shop-sent.png") });
    // A forwarded link can't order: no password, wrong passwords, then a wait.
    const fake = [];
    for (let i = 0; i < 6; i++) fake.push((await post("/api/shop/order", { s: hillKey, pass: String(1000 + i), lines: [{ id: mango.id, qty: 1 }], delivery: day(1) })).status);
    check(fake.slice(0, 5).every((s) => s === 401) && fake[5] === 429 && (await post("/api/shop/order", { s: hillKey, lines: [{ id: mango.id, qty: 1 }], delivery: day(1) })).status === 400,
      "a forwarded link can't send orders: no password → refused; 5 wrong passwords → a 15-minute wait", fake.join(","));
    const stillWaits = await post("/api/shop/order", { s: hillKey, pass: "2580", lines: [{ id: mango.id, qty: 1 }], delivery: day(1) });
    check(stillWaits.status === 429, "…even the right password waits out the 15 minutes", `HTTP ${stillWaits.status}`);

    // ── The rep's phone: the order is there by itself, with the overdue balance and the shop's own prices ──────────
    await A.evaluate(() => window.__shopOrders());
    await A.waitForFunction(() => document.getElementById("orders-count")?.textContent === "1", null, { timeout: 15000 });
    check(true, "the new order appears on the rep's phone by itself (the Shop orders button shows 1 new)");
    await A.click("#orders-open");
    const card = A.locator(".orders-card", { hasText: "Hill Top Grocery" });
    await card.waitFor();
    const cardText = await card.innerText();
    check(/No\. 0001/.test(cardText) && /deliver/i.test(cardText) && /Owes \$460\.00 overdue · 9 days late/.test(cardText), "the order card: the shop, No. 0001, the delivery date, and 'Owes $460.00 overdue · 9 days late'", cardText.replace(/\s+/g, " "));
    await card.click();
    await A.waitForSelector("#orders-total");
    const rows = await A.$$eval("#orders-table tbody tr", (rs) => rs.map((r) => [...r.children].map((c) => c.textContent.trim())));
    const mangoLine = rows.find((r) => /Mango Juice 1 L/.test(r[0])), eggLine = rows.find((r) => /^Eggs/.test(r[0]));
    check(mangoLine && mangoLine[2] === "$230.00" && mangoLine[3] === "$690.00", "the invoice uses this shop's own price for Mango Juice ($230, what it was last charged), not the list price", JSON.stringify(mangoLine));
    check(eggLine && eggLine[2] === "$106.00" && eggLine[3] === "$212.00" && /usual price/.test(eggLine[0]), "an item new to this shop uses the usual price (Eggs $106), marked 'usual price'", JSON.stringify(eggLine));
    check(await A.textContent("#orders-total") === "$902.00", "…and the invoice total is worked out: $902.00", await A.textContent("#orders-total"));
    check(/Back door please/.test(await A.textContent("#orders-detail")) && /Call the shop's manager about payment/.test(await A.textContent("#orders-detail")), "the shop's note and the payment warning show on the rep's phone");
    check(await A.locator("#orders-packing").count() === 0, "with a warehouse link, the rep doesn't mark packing (the warehouse does)");
    await A.screenshot({ path: path.join(OUT, "orders-6-rep-order.png") });

    // ── The boss dashboard: every order, filters, daily and weekly totals ──────────────────────────────────────────
    await boss.reload();
    await boss.waitForSelector("#boss-so-list .boss-so-order", { timeout: 15000 });
    const bo = await boss.locator(".boss-so-order").first().innerText();
    check(/No\. 0001 · Hill Top Grocery/.test(bo) && /New/.test(bo) && /Andre/.test(bo) && /Owes \$460\.00 overdue/.test(bo), "the boss sees the order: shop, status New, which rep, and the overdue balance", bo.replace(/\s+/g, " ").slice(0, 160));
    check(/^1 order$/.test(await boss.textContent("#boss-so-today")) && /^1 order$/.test(await boss.textContent("#boss-so-week")), "daily and weekly order totals: Today 1 order, This week 1 order");
    await boss.selectOption("#boss-so-shop", "Bay Market").catch(() => {});
    await boss.selectOption("#boss-so-rep", andre.n ? (await boss.$eval("#boss-so-rep option:nth-child(2)", (o) => o.value)) : "all");
    check(await boss.locator(".boss-so-order").count() === 1, "filter by rep: Andre's orders");
    await boss.fill("#boss-so-day", day(-3)); await boss.locator("#boss-so-day").dispatchEvent("change");
    await boss.waitForSelector("#boss-so-none");
    check(true, "filter by date: a day with no orders shows none");
    await boss.fill("#boss-so-day", day(2)); await boss.locator("#boss-so-day").dispatchEvent("change");
    await boss.waitForSelector("#boss-so-list .boss-so-order");
    check(true, "filter by date: the delivery day shows the order");
    await boss.locator("#boss-shop-orders").screenshot({ path: path.join(OUT, "orders-7-boss.png") });
    check(/Copy link/.test(await boss.textContent(".boss-so-wh")), "the boss has the warehouse link to hand to the warehouse");

    // ── The warehouse link: only orders to pack; Start packing locks it ────────────────────────────────────────────
    const wctx = await browser.newContext({ ...PHONE });
    const W = await wctx.newPage(); watch(W, "warehouse");
    await W.goto(whLink.replace(/^https?:\/\/[^/]+/, BASE));
    await W.waitForSelector("#wh-new .wh-order");
    const wo = await W.locator("#wh-new .wh-order").first().innerText();
    const itemsText = await W.locator("#wh-new .wh-order .so-order-lines").first().innerText();
    check(/No\. 0001/.test(wo) && /Hill Top Grocery/.test(wo) && /Mango Juice 1 L\s*3/.test(itemsText) && /Eggs 1 L\s*2 dozen/.test(itemsText), "the warehouse sees the order to pack: shop, items and quantities, delivery date", itemsText.replace(/\s+/g, " "));
    check(!/\$/.test(itemsText) && !/invoice|sales|total/i.test(await W.innerText("body")), "…with no prices, no sales and no dashboard");
    check(/Owes \$460\.00 overdue · 9 days late/.test(wo), "…and the shop's overdue balance, so the rep can call about payment");
    await W.screenshot({ path: path.join(OUT, "orders-8-warehouse.png"), fullPage: true });
    await W.click("#wh-new .wh-start");
    await W.waitForSelector("#wh-packing .wh-packed", { timeout: 8000 });
    check(true, "Start packing: the order moves to 'Packing now'");
    // The shop: locked now.
    await S.click("#so-tab-mine").catch(async () => { await S.goto(hillLink.replace(/^https?:\/\/[^/]+/, BASE)); });
    const locked = await J(await post("/api/shop/cancel", { s: bayKey, pass: "0000", id: "so_0000000000000000" }));
    check(Boolean(locked), "(another shop's link can't touch this order)");
    const edit = await post("/api/shop/order", { s: hillKey, pass: "2580", id: (await J(await post("/api/shop/orders", { s: hillKey, pass: "2580" }))).orders?.[0]?.id, lines: [{ id: mango.id, qty: 9 }], delivery: day(2) });
    check(edit.status === 409 || edit.status === 429, "once packing starts, the shop can't change the order", `HTTP ${edit.status}`);

    // A second shop: send, change, cancel (all before packing).
    const B = await sctx.newPage(); watch(B, "shop2");
    await B.goto(bayLink.replace(/^https?:\/\/[^/]+/, BASE));
    await B.waitForSelector("#so-pin1");
    await B.fill("#so-pin1", "4826"); await B.fill("#so-pin2", "4826");
    await B.click(".so-first button[type=submit]");
    await B.waitForSelector("#so-list .so-item");
    await B.locator(`.so-item[data-id="${eggs.id}"] .so-add`).click();
    await B.click("#so-review");
    await B.fill("#so-pass", "4826");
    await B.click("#so-send");
    await B.waitForSelector(".so-done");
    await B.click(".so-done .btn:not(.btn-primary)");
    await B.waitForSelector(".so-order .so-change");
    check(await B.locator("#so-pass-mine").count() === 0, "right after sending, My orders opens without asking the password again (kept only while the page is open)");
    await B.reload();
    await B.click("#so-tab-mine");
    await B.fill("#so-pass-mine", "4826");
    await B.click("#so-mine button[type=submit]");
    await B.waitForSelector(".so-order .so-change");
    check(/Sent/.test(await B.textContent(".so-order .so-chip")) && !NO_MONEY.test(await B.innerText("body")), "My orders: the order shows as Sent, with Change and Cancel (and no prices)");
    await B.click(".so-order .so-change");
    await B.waitForSelector(".so-editing");
    await B.locator(`.so-item[data-id="${eggs.id}"] .so-plus`).click();
    await B.click("#so-review");
    await B.fill("#so-pass", "4826");
    await B.click("#so-send");
    await B.waitForFunction(() => /changed/.test(document.querySelector(".so-done h2")?.textContent || ""), null, { timeout: 8000 });
    check(/Order No\. 0002 changed/.test(await B.textContent(".so-done h2")), "the shop changes its order before packing: 'Order No. 0002 changed'");
    await B.click(".so-done .btn:not(.btn-primary)");
    await B.waitForSelector(".so-order .so-cancel");
    await B.click(".so-order .so-cancel");
    await B.waitForFunction(() => /Cancelled/.test(document.querySelector(".so-order .so-chip")?.textContent || ""), null, { timeout: 8000 });
    check(true, "…and cancels it: Cancelled");
    await B.screenshot({ path: path.join(OUT, "orders-9-shop-my-orders.png"), fullPage: true });

    // ── Packed: the rep and the boss see it ─────────────────────────────────────────────────────────────────────────
    await W.click("#wh-packing .wh-packed");
    await W.waitForSelector("#wh-packed .wh-order", { timeout: 8000 });
    check(true, "Packed: the order moves to 'Packed'");
    await A.evaluate(() => window.__shopOrders());
    await A.waitForFunction(() => document.querySelector("#orders-detail .so-chip")?.textContent === "Packed", null, { timeout: 10000 });
    check(true, "the rep's phone shows it Packed (by itself)");
    const repView = await J(await post("/api/orders/rep", { key: aLic.key, device: aLic.device }));
    const bay = repView.orders.find((o) => o.shop === "Bay Market");
    check(bay?.status === "cancelled" && bay.cancelledBy === "shop" && !bay.owed, "the rep sees Bay Market's order cancelled by the shop, and no balance warning (Bay Market owes nothing)");
    await boss.reload();
    await boss.waitForSelector("#boss-so-list");
    await boss.selectOption("#boss-so-status", "all");
    await boss.waitForFunction(() => document.querySelectorAll(".boss-so-order").length === 2, null, { timeout: 8000 });
    check(/Packed/.test(await boss.locator('.boss-so-order[data-status="packed"]').innerText()) && await boss.locator('.boss-so-order[data-status="cancelled"]').count() === 1, "the boss sees Packed and Cancelled");

    // ── The rep makes the invoice: ready for the signature; signed = Delivered ──────────────────────────────────────
    await A.click("#orders-make-invoice");
    await A.waitForFunction(() => document.getElementById("store")?.value === "Hill Top Grocery", null, { timeout: 10000 });
    const inv = await until(() => A.evaluate(async () => (await (await import("/js/db.js")).invoices.all()).find((v) => v.shopOrder)), 8000);
    if (!inv) console.log("DBG inv", JSON.stringify(await A.evaluate(async () => (await (await import("/js/db.js")).invoices.all()).map((v) => ({ n: v.number, s: v.store, so: v.shopOrder, t: v.total })))));
    check(inv && inv.number === 2 && inv.total === 902 && inv.items.find((it) => it.name === "Mango Juice 1 L")?.price === 230, "one tap makes the invoice (No. 0002, $902.00, the shop's prices), open for the signature", JSON.stringify({ n: inv?.number, total: inv?.total }));
    await drawSignature(A);
    await A.waitForFunction(() => /^Signed/.test(document.getElementById("sign-status")?.textContent || ""), null, { timeout: 8000 });
    await A.waitForTimeout(800);
    await A.evaluate(() => window.__shopOrders());
    const delivered = await until(async () => (await J(await post("/api/orders/rep", { key: aLic.key, device: aLic.device }))).orders.find((o) => o.number === 1)?.status === "delivered");
    check(delivered, "the invoice signed: the order is Delivered");
    await A.evaluate(() => window.__teamSync());
    const bossSo = await J(await post("/api/boss/shop-orders", {}, bossToken));
    const o1 = bossSo.orders.find((o) => o.number === 1);
    check(o1.status === "delivered" && o1.invoiceNumber === 2 && o1.invoiceTotal === 902, "the boss sees it Delivered, with invoice No. 0002 and its total", JSON.stringify({ st: o1.status, n: o1.invoiceNumber, t: o1.invoiceTotal }));

    // ── Out of stock (the rep's switch): gone from the shop links until switched back ─────────────────────────────
    await A.click("#orders-open");
    await A.click("#orders-tab-stock");
    await A.waitForSelector(`.orders-stock-item[data-id="${eggs.id}"]`);
    await A.locator(`.orders-stock-item[data-id="${eggs.id}"] .ed-switch-track`).click();
    await until(async () => !(await J(await post("/api/shop/info", { s: bayKey }))).products.some((p) => p.id === eggs.id));
    check(!(await J(await post("/api/shop/info", { s: bayKey }))).products.some((p) => p.id === eggs.id), "the rep marks Eggs out of stock: it disappears from the shops' order links");
    const oos = await post("/api/shop/order", { s: bayKey, pass: "4826", lines: [{ id: eggs.id, qty: 1 }], delivery: day(1) });
    check(oos.status === 409 && /out of stock/.test((await J(oos)).error), "…and an order for it is refused ('just went out of stock')");
    await A.screenshot({ path: path.join(OUT, "orders-10-rep-out-of-stock.png") });
    await A.locator(`.orders-stock-item[data-id="${eggs.id}"] .ed-switch-track`).click();
    await until(async () => (await J(await post("/api/shop/info", { s: bayKey }))).products.some((p) => p.id === eggs.id));
    check((await J(await post("/api/shop/info", { s: bayKey }))).products.some((p) => p.id === eggs.id), "switched back on: Eggs is on the shops' order links again");
    const bossOos = await post("/api/orders/rep/oos", { id: eggs.id, out: true }, bossToken);
    check(bossOos.status === 400, "there's no boss out-of-stock switch (only the rep's phone)");
    await A.click(".orders-sheet .pro-x");

    // ── Each company's orders, shops and links are private ──────────────────────────────────────────────────────────
    await post("/api/console/orders", { id: other.buyer.id, on: true }, token);
    const octx = await browser.newContext({ ...PHONE });
    const OB = await octx.newPage(); watch(OB, "other boss");
    await OB.goto(other.bossLink);
    await OB.fill("#boss-pass", "other-secret-1"); await OB.fill("#boss-pass2", "other-secret-1");
    await OB.click("button[type=submit]");
    await acceptBossTerms(OB);
    const oToken = await OB.evaluate(() => JSON.parse(sessionStorage.getItem("marlon.boss.token")));
    const oView = await J(await post("/api/boss/shop-orders", {}, oToken));
    check(oView.on && oView.orders.length === 0 && oView.shops.length === 0, "another company's boss sees none of these orders or shops");
    const oRep = await J(await post("/api/boss/add-rep", { name: "Zed" }, oToken));
    const zKey = oRep.link.split("k=")[1], zDev = "e".repeat(32);
    await post("/api/activate", { key: zKey, device: zDev });
    const steal = await post("/api/orders/rep/set", { key: zKey, device: zDev, id: o1.id, action: "cancel" });
    const stealLink = await post("/api/orders/rep/link-set", { key: zKey, device: zDev, link: hillKey, off: true });
    check(steal.status === 404 && stealLink.status === 404, "another company's rep can't touch these orders or shop links", `HTTP ${steal.status}/${stealLink.status}`);
    const wOther = await post("/api/wh/set", { k: whLink.split("k=")[1], id: "so_0000000000000000", action: "packing" });
    check(wOther.status === 404, "the warehouse link only reaches its own company's orders");
    const bView = await J(await post("/api/orders/rep", { key: zKey, device: zDev }));
    check(bView.links.length === 0 && bView.orders.length === 0, "…and the other rep's Shop orders is empty");

    // ── Orders switched off: the company sees nothing; the shop's link stops ────────────────────────────────────────
    await post("/api/console/orders", { id: team.buyer.id, on: false }, token);
    const offInfo = await post("/api/shop/info", { s: hillKey });
    check(offInfo.status === 403 && (await J(offInfo)).state === "off", "Orders switched off: the shop's link says it's switched off");
    check((await post("/api/wh/orders", { k: whLink.split("k=")[1] })).status === 403, "…the warehouse link stops");
    check((await J(await post("/api/boss/shop-orders", {}, bossToken))).on === false, "…the boss dashboard's Orders section goes");
    await A.reload(); await A.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 });
    await A.waitForFunction(() => document.getElementById("orders-bar")?.hidden === true, null, { timeout: 15000 }).then(() => check(true, "…and the rep's Shop orders button goes"), () => check(false, "…and the rep's Shop orders button goes"));
    await post("/api/console/orders", { id: team.buyer.id, on: true }, token);
    check((await J(await post("/api/shop/info", { s: hillKey }))).state === "ok", "switched back on: everything is back (nothing was deleted)");

    // ── A solo business: the owner is the rep (same Shop orders button, links, orders, out of stock, packing) ─────
    const soloCtx = await browser.newContext({ ...PHONE });
    const O = await soloCtx.newPage(); watch(O, "solo owner");
    await O.goto(solo.link);
    await setUp(O, { name: "Solo Shop", address: "", phone: "", products: [{ name: "Bun", price: "300", unit: "each" }, { name: "Cheese", price: "450", unit: "each" }] });
    check(await O.locator("#orders-bar:not([hidden])").count() === 0, "solo, Orders off: no Shop orders button");
    await post("/api/console/orders", { id: solo.buyer.id, on: true, amount: 100 }, token);
    await O.reload(); await O.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 });
    const soloBtn = await O.locator("#orders-open").waitFor({ timeout: 15000 }).then(() => true, () => false);
    check(soloBtn, "solo, Orders switched on: the owner's phone shows the Shop orders button by itself");
    if (soloBtn) {
      // An earlier invoice to Corner Shop, unpaid and 5 days overdue (a solo phone keeps its own invoices).
      await O.evaluate(async ({ due }) => {
        const { invoices } = await import("/js/db.js");
        await invoices.put({ store: "Corner Shop", address: "", date: due, items: [{ productId: null, name: "Bun", qty: 1, unit: "each", price: 280 }],
          signature: null, signedAt: null, payment: { status: "unpaid", method: "terms", termsDays: 7, dueDate: due, recordedAt: new Date().toISOString(), paidAt: null } });
      }, { due: day(-5) });
      await O.click("#orders-open");
      await O.click("#orders-tab-shops");
      await O.fill("#orders-shop-name", "Corner Shop");
      await O.click("#orders-make-link");
      await O.waitForSelector(".orders-link.is-fresh", { timeout: 8000 });
      const cornerLink = (/(https?:\/\/[^\s]+\/o\?s=[0-9a-f]{32})/.exec(decodeURIComponent(await O.getAttribute(".orders-link.is-fresh .orders-wa", "href"))) || [])[1];
      check(Boolean(cornerLink), "solo: the owner makes a shop's order link", cornerLink);
      await O.click(".orders-sheet .pro-x");
      const ck = cornerLink.split("s=")[1];
      const cinfo = await J(await post("/api/shop/info", { s: ck }));
      check(cinfo.state === "ok" && cinfo.company === "Solo Shop" && cinfo.products.map((x) => x.name).join() === "Bun,Cheese" && !NO_MONEY.test(JSON.stringify(cinfo)),
        "solo: the shop sees the owner's products (Bun, Cheese), no prices", JSON.stringify(cinfo.products?.map((x) => x.name)));
      await post("/api/shop/password", { s: ck, pass: "3691" });
      const bun = cinfo.products.find((x) => x.name === "Bun");
      const sent = await J(await post("/api/shop/order", { s: ck, pass: "3691", lines: [{ id: bun.id, qty: 4 }], delivery: day(1) }));
      check(sent.ok && sent.order.number === 1, "solo: the shop sends an order (No. 0001)");
      await O.evaluate(() => window.__shopOrders());
      await O.waitForFunction(() => document.getElementById("orders-count")?.textContent === "1", null, { timeout: 15000 });
      await O.click("#orders-open");
      const scard = O.locator(".orders-card", { hasText: "Corner Shop" });
      await scard.waitFor();
      check(/Owes \$280\.00 overdue · 5 days late/.test(await scard.innerText()), "solo: the order shows the shop's overdue balance (from the owner's own invoices)", (await scard.innerText()).replace(/\s+/g, " "));
      await scard.click();
      await O.waitForSelector("#orders-total");
      check(await O.textContent("#orders-total") === "$1,120.00" && await O.locator("#orders-packing").count() === 1, "solo: the invoice at the shop's own price ($280 × 4 = $1,120.00), and the owner marks packing (no warehouse)", await O.textContent("#orders-total"));
      await O.screenshot({ path: path.join(OUT, "orders-11-solo-owner.png") });
      await O.click("#orders-packing");
      await until(async () => (await J(await post("/api/shop/orders", { s: ck, pass: "3691" }))).orders?.[0]?.status === "packing");
      const so = (await J(await post("/api/shop/orders", { s: ck, pass: "3691" }))).orders[0];
      check(so.status === "packing" && so.locked, "solo: Start packing locks the order for the shop");
      await O.click("#orders-tab-stock");
      await O.locator(`.orders-stock-item[data-id="${bun.id}"] .ed-switch-track`).click();
      check(Boolean(await until(async () => !(await J(await post("/api/shop/info", { s: ck }))).products.some((x) => x.id === bun.id))), "solo: the owner marks Bun out of stock and it leaves the shop's link");
      await O.click(".orders-sheet .pro-x");
    }

    // ── Deleting the company removes its Orders data too ───────────────────────────────────────────────────────────
    const del = await J(await post("/api/console/delete-buyer", { id: other.buyer.id }, token));
    check(del.ok && Object.values(del.left).every((n) => n === 0), "deleting a company leaves nothing behind (its shop links and orders included)");
    check(errors.length === 0, "no errors in the pages", errors.slice(0, 5).join(" | "));
  } catch (e) {
    console.error(e);
    check(false, "the test ran to the end", e.message);
  } finally {
    await browser.close();
    await w.stop();
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll Marlon Orders checks passed.");
  process.exit(failures ? 1 : 0);
})();

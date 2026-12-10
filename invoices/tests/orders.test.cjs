/**
 * Shop order links in the invoice app, end to end with the real Worker (wrangler dev) at phone size. Nothing touches the live site.
 *   - The phone already has customers and invoices (one unpaid and overdue): nothing is lost or moved.
 *   - Before setup there's no Shop orders button, and the order API refuses anyone without this phone's key.
 *   - The one-time setup link turns it on for this phone only (a second phone with the same link is refused).
 *   - A shop link: password, products (names only, never prices), send; the owner sees the order with the overdue balance
 *     and the invoice priced from what that shop was last charged; one tap makes it; signed = Delivered.
 *   - Out of stock, packing locks the order, and the backup still holds every invoice.
 */
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { chromium } = require("playwright");

const PORT = 8793, BASE = `http://localhost:${PORT}`;
const APP = path.join(__dirname, ".."), OUT = path.join(__dirname, "output");
const WRANGLER = path.join(APP, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
const SETUP = crypto.randomBytes(24).toString("hex");
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const post = (p, body, token) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const J = async (r) => { try { return await r.json(); } catch { return {}; } };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
async function until(fn, ms = 15000) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn().catch(() => null); if (v) return v; await wait(300); } return v; }
const NO_MONEY = /\$|\bprice|\btotal|\bbalance|\bowe|overdue|\bpaid\b/i;

function startWorker(stateDir) {
  const log = [];
  const child = spawn(WRANGLER, ["dev", "--port", String(PORT), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn", "--var", `ORDERS_SETUP:${SETUP}`], {
    cwd: APP, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => log.push(String(d)));
  child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => {
    for (let i = 0; i < 120; i++) { try { if ((await fetch(`${BASE}/`)).status) return; } catch { /* not yet */ } await wait(500); }
    throw new Error(`wrangler dev didn't start:\n${log.join("")}`);
  })();
  return { ready, stop: () => new Promise((ok) => { child.once("exit", ok); child.kill("SIGTERM"); setTimeout(() => { child.kill("SIGKILL"); ok(); }, 5000); }) };
}
async function drawSignature(page) {
  await page.locator("#sign-canvas").scrollIntoViewIfNeeded();
  const b = await page.locator("#sign-canvas").boundingBox();
  await page.mouse.move(b.x + 40, b.y + 110);
  await page.mouse.down();
  for (let i = 1; i <= 18; i++) await page.mouse.move(b.x + 40 + i * 13, b.y + 110 - Math.sin(i / 2) * 40);
  await page.mouse.up();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  check(spawnSync(process.execPath, [path.join(APP, "scripts", "build-worker.cjs")], { cwd: APP }).status === 0, "the app packs into the Worker");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "mw-orders-"));
  const w = startWorker(stateDir);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (p, who) => { p.on("pageerror", (e) => errors.push(`${who}: ${e.message}`)); p.on("dialog", (d) => d.accept()); };
  try {
    await w.ready;
    const ctx = await browser.newContext({ ...PHONE });
    const A = await ctx.newPage(); watch(A, "owner");
    await A.goto(`${BASE}/`);
    await A.waitForFunction(() => window.__appReady === true, null, { timeout: 20000 });

    // ── The phone's existing records: customers, a paid invoice and an unpaid overdue one ─────────────────────────
    await A.evaluate(async ({ due, old }) => {
      const { invoices } = await import("/js/db.js");
      await invoices.put({ store: "Hill Top Grocery", address: "5 Hill Road", date: due, items: [{ productId: "p01", name: "Beetroot Juice", qty: 2, unit: "each", price: 230 }],
        signature: null, signedAt: null, payment: { status: "unpaid", method: "terms", termsDays: 7, dueDate: due, recordedAt: new Date().toISOString(), paidAt: null } });
      await invoices.put({ store: "Bay Market", address: "", date: old, items: [{ productId: "p02", name: "Cucumber Juice", qty: 3, unit: "each", price: 180 }],
        signature: null, signedAt: null, payment: { status: "paid", method: "cash", termsDays: 0, dueDate: null, recordedAt: new Date().toISOString(), paidAt: new Date().toISOString() } });
    }, { due: day(-9), old: day(-20) });
    const before = await A.evaluate(async () => (await (await import("/js/db.js")).invoices.all()).map((v) => `${v.number}:${v.store}:${v.total}:${v.payment?.status}`).sort().join("|"));
    await A.reload(); await A.waitForFunction(() => window.__appReady === true);
    check(await A.locator("#orders-open").count() === 0 && await A.locator("#orders-setup-open").count() === 1, "before setup: the Shop orders button only asks for the setup link (no orders on this phone yet)");
    check((await post("/api/own", {})).status === 401 && (await post("/api/own", {}, "a".repeat(64))).status === 401, "the order API refuses anyone without this phone's key");
    check((await post("/api/own/claim", { setup: "b".repeat(48), device: "c".repeat(32) })).status === 403, "a wrong setup code is refused");

    // ── Turning it on inside the app (an iPhone home-screen app has no address bar): paste the setup link ───────────
    await A.click("#orders-setup-open");
    await A.waitForSelector("#orders-setup-input");
    await A.fill("#orders-setup-input", "hello");
    await A.click("#orders-setup-go");
    check(/isn't the setup link/.test(await A.textContent(".orders-setup .orders-msg")), "pasting something else is refused with a clear message");
    await A.fill("#orders-setup-input", `Here it is: ${BASE}/?orders=${SETUP}`);
    await A.click("#orders-setup-go");
    await A.locator("#orders-open").waitFor({ timeout: 15000 });
    check(await A.locator(".orders-setup").count() === 0 && await A.locator(".orders-sheet").count() === 1, "pasting the setup link inside the app turns Shop orders on and opens it");
    await A.screenshot({ path: path.join(OUT, "orders-0-setup-done.png") });
    await A.click(".orders-sheet .pro-x");
    const after = await A.evaluate(async () => (await (await import("/js/db.js")).invoices.all()).map((v) => `${v.number}:${v.store}:${v.total}:${v.payment?.status}`).sort().join("|"));
    check(after === before && after.includes("Hill Top Grocery") && after.includes("unpaid") && after.includes("paid"), "every customer, invoice, unpaid and paid record is still there", after);

    // ── The same link on another phone (or Safari instead of the home-screen app) is refused ──────────────────────
    const ctxB = await browser.newContext({ viewport: { width: 360, height: 760 } });
    const B = await ctxB.newPage(); watch(B, "other phone");
    await B.goto(`${BASE}/?orders=${SETUP}`);
    await B.waitForFunction(() => window.__appReady === true);
    await B.waitForFunction(() => /already used/.test(document.body.innerText), null, { timeout: 15000 });
    check(!new URL(B.url()).search.includes("orders") && await B.locator("#orders-open").count() === 0 && await B.locator("#orders-setup-open").count() === 1,
      "on another phone the same link is refused, and the code leaves the address bar", B.url());
    await ctxB.close();
    const second = await post("/api/own/claim", { setup: SETUP, device: "d".repeat(32) });
    check(second.status === 409, "the API refuses the used setup link too (only your phone gets orders)", `HTTP ${second.status}`);
    const token = await A.evaluate(async () => (await (await import("/js/db.js")).settings.get("ordersOwner")).token);

    // ── A shop's link ──────────────────────────────────────────────────────────────────────────────────────────────
    await A.click("#orders-open");
    await A.waitForSelector(".orders-sheet");
    await A.click("#orders-first-link");
    await A.fill("#orders-shop-name", "Hill Top Grocery");
    await A.click("#orders-make-link");
    await A.waitForSelector(".orders-link.is-fresh", { timeout: 8000 });
    const wa = decodeURIComponent(await A.getAttribute(".orders-link.is-fresh .orders-wa", "href"));
    const link = (/(https?:\/\/[^\s]+\/o\?s=[0-9a-f]{32})/.exec(wa) || [])[1];
    check(Boolean(link) && /order from Marlon Williams/.test(wa) && /4-number ordering password/.test(wa), "the owner makes Hill Top Grocery's order link, ready for WhatsApp", link);
    await A.screenshot({ path: path.join(OUT, "orders-1-owner-link.png") });
    await A.click(".orders-sheet .pro-x");
    const key = link.split("s=")[1];

    const sctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const S = await sctx.newPage(); watch(S, "shop");
    await S.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
    await S.waitForSelector("#so-pin1");
    check(/Marlon Williams/.test(await S.textContent(".so-head")) && /Hill Top Grocery/.test(await S.textContent(".so-shop")), "the shop opens its link: Marlon Williams, the shop's name, choose a password");
    await S.fill("#so-pin1", "2580"); await S.fill("#so-pin2", "2580");
    await S.click(".so-first button[type=submit]");
    await S.waitForSelector("#so-list .so-item");
    const names = await S.$$eval("#so-list .so-item .so-item-name", (rs) => rs.map((r) => r.firstChild.textContent));
    check(names.length === 14 && names.includes("Beetroot Juice") && names.includes("Okra"), "the shop sees your 14 products, A to Z", names.slice(0, 4).join(", "));
    check(!NO_MONEY.test(await S.innerText("body")) && !NO_MONEY.test(JSON.stringify(await J(await post("/api/shop/info", { s: key })))), "no prices, totals or balances on the shop's page or in what the server sends");
    await S.locator('.so-item[data-id="p01"] .so-add').click();
    await S.locator('.so-item[data-id="p01"] .so-plus').click();
    await S.locator('.so-item[data-id="p03"] .so-add').click();
    const wide = await S.evaluate(() => { const W = document.documentElement.clientWidth; const bad = [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > W + 1).slice(0, 3).map((e) => e.tagName + "." + e.className + " " + Math.round(e.getBoundingClientRect().right)); const rows = [...document.querySelectorAll("#so-list .so-item")].filter((r) => r.scrollWidth > r.clientWidth + 1).map((r) => r.dataset.id); return { sw: document.documentElement.scrollWidth, W, x: scrollX, bad, rows }; });
    check(wide.sw <= wide.W && wide.x === 0 && !wide.rows.length, "the shop's page fits the phone screen (no sideways scrolling)", JSON.stringify(wide));
    await S.evaluate(() => scrollTo(0, 0));
    await S.screenshot({ path: path.join(OUT, "orders-2-shop.png") });
    await S.click("#so-review");
    await S.fill("#so-pass", "2580");
    await S.click("#so-send");
    await S.waitForSelector(".so-done", { timeout: 8000 });
    check(/Order No\. 0001 sent/.test(await S.textContent(".so-done")), "the shop sends Order No. 0001");

    // ── It lands in the invoice app ───────────────────────────────────────────────────────────────────────────────
    await A.evaluate(() => window.__shopOrders());
    await A.waitForFunction(() => document.getElementById("orders-count")?.textContent === "1", null, { timeout: 15000 });
    check(true, "the order lands in the app by itself (Shop orders shows 1 new)");
    await A.click("#orders-open");
    const card = A.locator(".orders-card", { hasText: "Hill Top Grocery" });
    await card.waitFor();
    check(/Owes \$460\.00 overdue · 9 days late/.test(await card.innerText()), "it shows the shop owes $460.00, 9 days late (from your own invoices)", (await card.innerText()).replace(/\s+/g, " "));
    await card.click();
    await A.waitForSelector("#orders-total");
    const rows = await A.$$eval("#orders-table tbody tr", (rs) => rs.map((r) => [...r.children].map((c) => c.textContent.trim())));
    check(rows.find((r) => /^Beetroot Juice/.test(r[0]))?.[2] === "$230.00" && await A.textContent("#orders-total") === "$460.00", "the invoice uses what you last charged this shop: Beetroot Juice 2 × $230 = $460.00", JSON.stringify(rows));
    await A.screenshot({ path: path.join(OUT, "orders-3-owner-order.png") });
    await A.click("#orders-packing");
    await until(async () => (await J(await post("/api/shop/orders", { s: key, pass: "2580" }))).orders?.[0]?.locked);
    check((await J(await post("/api/shop/orders", { s: key, pass: "2580" }))).orders[0].status === "packing", "Start packing: the shop can't change it any more");
    await A.click("#orders-make-invoice");
    await A.waitForFunction(() => document.getElementById("store")?.value === "Hill Top Grocery", null, { timeout: 10000 });
    const inv = await until(() => A.evaluate(async () => (await (await import("/js/db.js")).invoices.all()).find((v) => v.shopOrder)));
    check(inv && inv.number === 3 && inv.total === 460 && inv.items.length === 2, "one tap makes invoice No. 0003 for Hill Top Grocery (next number, nothing skipped), ready to sign", JSON.stringify({ n: inv?.number, t: inv?.total }));
    await drawSignature(A);
    await A.waitForFunction(() => /^Signed/.test(document.getElementById("sign-status")?.textContent || ""), null, { timeout: 8000 });
    await A.waitForTimeout(800);
    check(Boolean(await until(async () => { await A.evaluate(() => window.__shopOrders()); return (await J(await post("/api/own", {}, token))).orders?.[0]?.status === "delivered"; })), "signed: the order is Delivered");

    // ── Out of stock ───────────────────────────────────────────────────────────────────────────────────────────────
    await A.click("#orders-open");
    await A.click("#orders-tab-stock");
    await A.waitForSelector('.orders-stock-item[data-id="p14"]');
    await A.locator('.orders-stock-item[data-id="p14"] .ed-switch-track').click();
    check(Boolean(await until(async () => !(await J(await post("/api/shop/info", { s: key }))).products.some((p) => p.id === "p14"))), "Okra switched to Out: gone from the shop's link");
    await A.locator('.orders-stock-item[data-id="p14"] .ed-switch-track').click();
    check(Boolean(await until(async () => (await J(await post("/api/shop/info", { s: key }))).products.some((p) => p.id === "p14"))), "…and back when switched on");
    await A.click(".orders-sheet .pro-x");

    const backup = await A.evaluate(async () => (await (await import("/js/db.js")).exportBackup()));
    check(JSON.stringify(backup).includes("Bay Market") && JSON.stringify(backup).includes("Hill Top Grocery"), "the backup still holds every invoice");
    check(errors.length === 0, "no errors in the pages", errors.slice(0, 5).join(" | "));
  } catch (e) {
    console.error(e);
    check(false, "the test ran to the end", e.message);
  } finally {
    await browser.close();
    await w.stop();
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll shop order checks passed.");
  process.exit(failures ? 1 : 0);
})();

/**
 * Marlon Inventory ↔ Marlon invoicing, end to end, with BOTH real Workers running together locally (wrangler dev with
 * three configs: a test-only router, marlon-inventory and marlon-app; the two talk through their real service bindings),
 * the real Marlon app at iPhone size and the real Maker's Console for Inventory. Nothing here touches the live sites.
 *
 *   - "Link Marlon invoicing" switch in the Inventory console: picks the Marlon company, links it to the store;
 *   - one product list: the phone's own products merge in without duplicates (same name = same product);
 *     a Pro company's saved products merge in at link time without duplicates;
 *   - a price change / new product in Inventory reaches the phone; a new product / price change in Marlon reaches Inventory;
 *   - stock on the phone, "Only N in stock" / "Out of stock" warnings, and a warning (never a block) before printing;
 *   - every invoice takes stock off at the store; an edited invoice moves only the difference; a deleted one puts it back;
 *   - unlinking gives Marlon its own list back and stops sales;
 *   - InvLink and MarlonLink are not reachable from the internet; a wrong phone key is refused.
 */
const { spawn } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, ".."), APP = path.join(ROOT, "..", "marlon-app");
const { setUp, BUSINESS } = require(path.join(APP, "tests", "fixture.cjs"));
const WRANGLER = path.join(ROOT, "../chief-of-staff/node_modules/.bin/wrangler");
const PORT = 8871, M = `http://marlon.localhost:${PORT}`, I = `http://inv.localhost:${PORT}`, LOCAL = `http://127.0.0.1:${PORT}`;
const CK = "0123456789abcdef0123456789abcdef";
const OUT = path.join(ROOT, "tests", "output"); fs.mkdirSync(OUT, { recursive: true });
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const req = (app, p, body, headers = {}) => fetch(LOCAL + p, { method: body === undefined ? "GET" : "POST", headers: { "x-app": app, "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const jsonOf = async (r) => { try { return await r.json(); } catch { return {}; } };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(fn, ms = 25000, step = 500) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn().catch(() => null); if (v) return v; await wait(step); } return v; }

async function main() {
  // Each Worker reads the .dev.vars beside its own config.
  fs.writeFileSync(path.join(ROOT, ".dev.vars"), `CONSOLE_KEY=${CK}\nENCRYPTION_KEY=${crypto.randomBytes(32).toString("base64")}\n`);
  for (const dir of [ROOT, APP]) { const b = require("child_process").spawnSync("npm", ["run", "build"], { cwd: dir, encoding: "utf8" }); if (b.status) throw new Error(b.stderr || b.stdout); }
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), "link-test-"));
  const log = [];
  const dev = spawn(WRANGLER, ["dev", "-c", path.join(__dirname, "link-router", "wrangler.toml"), "-c", path.join(ROOT, "wrangler.toml"), "-c", path.join(APP, "wrangler.toml"),
    "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, "--log-level", "warn", "--show-interactive-dev-session=false"],
    { cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"] });
  dev.stdout.on("data", (d) => log.push(String(d))); dev.stderr.on("data", (d) => log.push(String(d)));
  const up = await until(async () => (await req("marlon", "/api/console/state")).status === 200 && (await req("inv", "/api/console/stores", { ck: CK })).status === 200, 60000);
  if (!up) { console.log(log.join("")); throw new Error("the Workers didn't start"); }
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP *.localhost 127.0.0.1"] });
  const errors = [];
  const watch = (page, who) => { page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`)); page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(`${who}: ${m.text()}`); }); };
  try {
    // ── Set up: a Marlon company (no Pro) and an Inventory store with its products and stock ──────────────────────
    const token = (await jsonOf(await req("marlon", "/api/console/claim", { passcode: "link-test-passcode" }))).token;
    const mPost = (p, body) => req("marlon", p, body, { Authorization: `Bearer ${token}` });
    const company = await jsonOf(await mPost("/api/console/buyers", { name: "Half Way Tree Phones", devices: 2, amount: 120 }));
    const proCo = await jsonOf(await mPost("/api/console/buyers", { name: "Pro Wholesale", devices: 1, amount: 60 }));
    check(company.buyer?.id && proCo.buyer?.id, "Marlon: two test companies made in the Maker's Console");
    const inv = (a, body = {}) => req("inv", `/api/console/${a}`, { ck: CK, ...body }).then(jsonOf);
    const store = (await inv("create", { name: "Half Way Tree (test)" })).store;
    await inv("set", { id: store.id, paid: true });
    const imp = await inv("import", { id: store.id, text: "Mango Juice 10\nPhone case black 5\nScreen protector 0" });
    check(imp.added === 3, "Inventory: test store made, paid, 3 products loaded (Mango Juice 10, Phone case black 5, Screen protector 0)", JSON.stringify({ added: imp.added }));
    const owner = store.ownerKey;
    const sync = async (ops = []) => jsonOf(await req("inv", "/api/sync", { key: owner, cursor: 0, ops }));
    const items = async () => { const s = await sync(); const stock = {}; for (const r of s.changes.stock) stock[r.item] = (stock[r.item] || 0) + r.qty;
      return s.changes.items.filter((i) => !i.archived).map((i) => ({ ...i, stock: stock[i.id] || 0 })); };
    const byName = async (n) => (await items()).find((i) => i.name.toLowerCase() === n.toLowerCase());
    const caseItem = await byName("Phone case black");
    await sync([{ id: "op_price1", type: "item.save", data: { id: caseItem.id, price: 1500 } }]);
    check((await byName("Phone case black")).price === 1500, "Inventory: Phone case black priced $15.00 in the Inventory app");

    // ── The Marlon phone, before the link: its own list ─────────────────────────────────────────────────────────
    const ctx = await browser.newContext({ ...PHONE });
    const P = await ctx.newPage(); watch(P, "phone");
    await P.goto(`${M}/?k=${company.buyer.id}`);
    await setUp(P);
    check(await P.locator(".prod-row", { hasText: "Phone case black" }).count() === 0 && await P.locator(".prod-stock").count() === 0, "before linking: the phone shows only its own products, no stock");

    // ── The Inventory console: "Link Marlon invoicing" ─────────────────────────────────────────────────────────
    const con = await (await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 })).newPage(); watch(con, "console");
    await con.goto(`${I}/console#${CK}`);
    const card = con.locator(`section.store[data-store="${store.id}"]`);
    await card.waitFor();
    check(!(await card.locator('[data-act="marlon"]').isChecked()) && /Off\./.test(await card.locator(".mlink small").innerText()), "console: every store has a 'Link Marlon invoicing' switch, off to start");
    await card.locator(".sw").click();
    await card.locator(`[data-mc="${store.id}"]`).waitFor();
    const opts = await card.locator(`[data-mc="${store.id}"] option`).allInnerTexts();
    check(opts.some((o) => /Half Way Tree Phones/.test(o)) && opts.some((o) => /Pro Wholesale/.test(o)), "switching it on lists the Marlon companies (read from Marlon, Worker to Worker)", opts.join(" | "));
    await card.locator(`[data-mc="${store.id}"]`).selectOption(company.buyer.id);
    await card.locator(`[data-go="${store.id}"]`).click();
    await con.waitForFunction(() => /Linked Half Way Tree \(test\) to Half Way Tree Phones/.test(document.getElementById("cm")?.textContent || ""), null, { timeout: 15000 });
    const card2 = con.locator(`section.store[data-store="${store.id}"]`);
    check(await card2.locator('[data-act="marlon"]').isChecked() && /Linked to Half Way Tree Phones/.test(await card2.locator(".mlink small").innerText()), "linked: the switch is on and names the company");
    await card2.scrollIntoViewIfNeeded(); await con.screenshot({ path: path.join(OUT, "link-console.png"), fullPage: false });

    // ── The phone picks up the link: one shared list, its own products merged in without duplicates ─────────────
    await P.reload(); await P.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 });
    const lic = await until(async () => { const l = await P.evaluate(async () => (await import("/js/db.js")).settings.get("license")); return l?.linked ? l : null; }, 15000);
    check(lic?.linked && lic.linkedStore === "Half Way Tree (test)", "the phone learns it's linked (and to which store)", JSON.stringify({ linked: lic?.linked, store: lic?.linkedStore }));
    await P.evaluate(() => window.__catalogSync?.());
    await P.locator(".prod-row", { hasText: "Phone case black" }).waitFor({ timeout: 20000 });
    const all = await items();
    const names = all.map((i) => i.name.toLowerCase());
    check(names.filter((n) => n === "mango juice").length === 1 && all.length === 3 + BUSINESS.products.length - 1,
      `merge without duplicates: the phone's ${BUSINESS.products.length} products joined the store's 3; Mango Juice (in both) is there once`, `${all.length} items`);
    const mango = await byName("Mango Juice");
    check(mango.price === 25000 && mango.stock === 10, "Mango Juice kept the store's stock (10) and got the phone's price ($250) because the store had none", JSON.stringify({ price: mango.price, stock: mango.stock }));
    const shown = await P.locator(".prod-row .prod-name").allInnerTexts();
    check(shown.length === all.length, "the phone's invoice list is exactly the store's list (one list, never two)", `${shown.length} on the phone, ${all.length} in Inventory`);
    const caseRow = P.locator(".prod-row", { hasText: "Phone case black" }).first();
    check(/5 in stock/.test(await caseRow.locator(".prod-stock").innerText()) && /Out of stock/.test(await P.locator(".prod-row", { hasText: "Screen protector" }).first().locator(".prod-stock").innerText()),
      "stock shows under each product (Phone case black: 5 in stock; Screen protector: Out of stock)");
    const phoneProd = async (n) => P.evaluate(async (n) => (await (await import("/js/db.js")).products.all()).find((p) => p.name === n), n);
    check((await phoneProd("Phone case black"))?.price === 15, "the store's price reached the phone ($15.00)");

    // ── Live both ways ───────────────────────────────────────────────────────────────────────────────────────────
    await sync([{ id: "op_price2", type: "item.save", data: { id: caseItem.id, price: 1800, barcode: "8901234567890" } }]);
    const t0 = Date.now();
    const got = await until(async () => (await phoneProd("Phone case black"))?.price === 18, 25000);
    check(got, "a price changed in Marlon Inventory shows on the phone by itself (the phone checks every 15 seconds)", `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    check((await phoneProd("Phone case black"))?.barcode === "8901234567890", "…with its barcode");
    await sync([{ id: "op_new1", type: "item.save", data: { id: "p_newinv01", name: "USB-C cable 1m", price: 900, qty: 12, loc: (await sync()).changes.locations[0].id } }]);
    check(await until(async () => (await phoneProd("USB-C cable 1m"))?.stock === 12, 25000), "a product added in Marlon Inventory shows on the phone with its stock (12)");
    // New product on the invoice screen → in the store's list.
    await P.fill("#prod-add-name", "Charger 20W"); await P.press("#prod-add-name", "Enter");
    await P.locator(".prod-row", { hasText: "Charger 20W" }).waitFor({ timeout: 10000 });
    check(Boolean(await byName("Charger 20W")), "a product added on the Marlon invoice screen is in Marlon Inventory straight away");
    await P.fill("#prod-add-name", "phone case BLACK"); await P.press("#prod-add-name", "Enter"); await wait(800);
    check((await items()).filter((i) => i.name.toLowerCase() === "phone case black").length === 1, "typing a name that's already there (any case) ticks it, never a duplicate");
    // Price change in Marlon (the dashboard's shared list uses the same call) → Inventory.
    const charger = await byName("Charger 20W");
    const saved = await P.evaluate(async (id) => (await (await import("/js/catalog.js")).catalogApi("/save", { product: { id, name: "Charger 20W", price: "35.00", unit: "each", barcode: "" } })), charger.id);
    check(saved.ok && (await byName("Charger 20W")).price === 3500, "a price changed in Marlon is the price in Marlon Inventory at once ($35.00)");

    // ── Stock warning ────────────────────────────────────────────────────────────────────────────────────────────
    // (The invoice above already has Charger 20W and Phone case black ticked: starting a new one sends it, and its
    //  items come off stock. The count after that is the starting point below.)
    await P.click("#new-btn").catch(() => {}); await wait(300);
    if (await P.locator("dialog.pay .pay-skip").count()) { await P.click("dialog.pay .pay-skip"); await wait(300); }
    await P.evaluate(async () => (await import("/js/inventory-link.js")).sendSales());
    await P.evaluate(() => window.__catalogSync?.());
    const base = (await byName("Phone case black")).stock;
    check(base === 4, "the first invoice (Phone case black × 1, ticked when it was typed again) took 1 off: 5 → 4", `stock ${base}`);
    await P.fill("#store", "Test customer");
    const pc = P.locator(".prod-row", { hasText: "Phone case black" }).first();
    await pc.locator(".prod-check").click(); await pc.locator(".qty-input").fill(String(base + 2)); await pc.locator(".qty-input").dispatchEvent("input"); await wait(300);
    check(await pc.locator(".stock-warn").isVisible() && new RegExp(`Only ${base} in stock`).test(await pc.locator(".stock-warn").innerText()), `asking for ${base + 2} when the store has ${base}: “Only ${base} in stock at the store. You can still invoice it.”`);
    const sp = P.locator(".prod-row", { hasText: "Screen protector" }).first();
    await sp.locator(".prod-check").click(); await wait(300);
    check(/Out of stock/.test(await sp.locator(".stock-warn").innerText()), "an item with none left: “Out of stock”");
    await pc.scrollIntoViewIfNeeded(); await P.screenshot({ path: path.join(OUT, "link-stock-warning.png") });
    await pc.locator(".price-input").fill("18"); await sp.locator(".price-input").fill("5"); await wait(300);
    await P.click("#print-btn");
    const sheet = await P.locator("dialog", { hasText: "short at the store" }).first().waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
    check(sheet, "printing with short items warns first (Continue anyway / Change quantities), never blocks");
    if (sheet) await P.locator("dialog button", { hasText: "Change quantities" }).click();
    await pc.locator(".qty-input").fill("2"); await pc.locator(".qty-input").dispatchEvent("input");
    await sp.locator(".prod-check").click(); await wait(1200); // autosave
    check(await pc.locator(".stock-warn").isHidden(), `2 of ${base}: no warning`);

    // ── Every invoice takes stock off; edits move the difference; delete puts it back ───────────────────────────
    const invId = await P.evaluate(async () => (await import("/js/db.js")).settings.get("currentId"));
    await wait(16000);
    check((await byName("Phone case black")).stock === base, "the invoice still being typed hasn't taken stock yet (it might change)");
    await P.click("#new-btn"); await wait(300);
    if (await P.locator("dialog.pay .pay-skip").count()) await P.click("dialog.pay .pay-skip");
    const afterSale = await until(async () => (await byName("Phone case black")).stock === base - 2 ? base - 2 : null, 25000);
    check(afterSale === base - 2, `moving on to a new invoice: it takes its items off stock at the store (${base} → ${base - 2}), by itself`, `stock ${(await byName("Phone case black")).stock}`);
    const hist = await jsonOf(await req("inv", "/api/history", { key: owner, source: "marlon" }));
    check(hist.rows?.some((r) => r.delta === -2 && /Marlon invoice No\. 2/.test(r.ref)), "Inventory's stock history names the Marlon invoice", hist.rows?.map((r) => `${r.delta} ${r.ref}`).join("; "));
    check(await until(async () => new RegExp(`^${base - 2} in stock`).test(await P.locator(".prod-row", { hasText: "Phone case black" }).first().locator(".prod-stock").innerText()), 20000), `the phone shows the new count (${base - 2} in stock)`);
    await P.evaluate(async (id) => { const { invoices } = await import("/js/db.js"); const v = await invoices.get(id); v.items = v.items.map((it) => (it.name === "Phone case black" ? { ...it, qty: 1 } : it)); await invoices.put(v); }, invId);
    await P.evaluate(async () => (await import("/js/inventory-link.js")).sendSales());
    check((await byName("Phone case black")).stock === base - 1, `the invoice edited from 2 to 1: only the difference goes back (${base - 2} → ${base - 1})`, `stock ${(await byName("Phone case black")).stock}`);
    await P.evaluate(async () => (await import("/js/inventory-link.js")).sendSales());
    check((await byName("Phone case black")).stock === base - 1, "sent again unchanged: nothing counts twice");
    await P.evaluate(async (id) => (await import("/js/db.js")).invoices.remove(id), invId);
    await P.evaluate(async () => (await import("/js/inventory-link.js")).sendSales());
    check((await byName("Phone case black")).stock === base, `the invoice deleted (voided): its stock goes back (${base - 1} → ${base})`, `stock ${(await byName("Phone case black")).stock}`);

    // ── Marlon Orders: a shop's order, made into an invoice, takes stock off at the store like any invoice ───────────
    check((await jsonOf(await mPost("/api/console/orders", { id: company.buyer.id, on: true, amount: 250 }))).buyer?.ordersOn === true, "Marlon Orders switched on for the linked company (Maker's Console)");
    const plic = await P.evaluate(async () => (await import("/js/db.js")).settings.get("license"));
    const sl = await jsonOf(await req("marlon", "/api/orders/rep/link", { key: plic.key, device: plic.device, shop: "Corner Shop" }));
    const sKey = (/\/o\?s=([0-9a-f]{32})$/.exec(sl.link?.link || "") || [])[1];
    const sInfo = await jsonOf(await req("marlon", "/api/shop/info", { s: sKey }));
    const caseP = sInfo.products?.find((x) => x.name === "Phone case black");
    check(Boolean(caseP) && !JSON.stringify(sInfo).match(/price|stock|\$/i), "the shop's order link lists the store's products from Marlon Inventory (names only: no prices, no stock)", `${sInfo.products?.length} products`);
    await req("marlon", "/api/shop/password", { s: sKey, pass: "2580" });
    const sOrder = await jsonOf(await req("marlon", "/api/shop/order", { s: sKey, pass: "2580", lines: [{ id: caseP.id, qty: 3 }], delivery: new Date(Date.now() + 86400000).toISOString().slice(0, 10) }));
    check(sOrder.ok && sOrder.order.number === 1, "the shop sends an order: 3 × Phone case black");
    await P.reload(); await P.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 });
    await P.locator("#orders-open").waitFor({ timeout: 20000 });
    await P.evaluate(() => window.__shopOrders());
    await P.click("#orders-open");
    await P.locator(`.orders-card[data-id="${sOrder.order.id}"]`).click();
    await P.locator("#orders-make-invoice").click();
    await P.waitForFunction(() => document.getElementById("store")?.value === "Corner Shop", null, { timeout: 10000 });
    check(await P.inputValue("#store") === "Corner Shop", "the rep makes the invoice from the order on the phone");
    await P.click("#new-btn"); await wait(300);
    if (await P.locator("dialog.pay .pay-skip").count()) await P.click("dialog.pay .pay-skip");
    await P.evaluate(async () => (await import("/js/inventory-link.js")).sendSales());
    const afterOrder = await until(async () => (await byName("Phone case black")).stock === base - 3 ? base - 3 : null, 25000);
    check(afterOrder === base - 3, `the invoice made from the shop's order takes its items off stock at the store, as normal (${base} → ${base - 3})`, `stock ${(await byName("Phone case black")).stock}`);
    const ordInv = await P.evaluate(async () => (await (await import("/js/db.js")).invoices.all()).find((v) => v.shopOrder));
    if (ordInv) await P.evaluate(async (id) => (await import("/js/db.js")).invoices.remove(id), ordInv.id);
    await P.evaluate(async () => (await import("/js/inventory-link.js")).sendSales());
    check((await byName("Phone case black")).stock === base, "…and deleting that invoice puts the stock back", `stock ${(await byName("Phone case black")).stock}`);
    await mPost("/api/console/orders", { id: company.buyer.id, on: false });

    // ── A Pro company's saved products merge in at link time, without duplicates ─────────────────────────────────
    await mPost("/api/console/pro", { id: proCo.buyer.id, pro: true, reps: 1, discountPct: 0 });
    const dev2 = "f".repeat(32);
    await req("marlon", "/api/activate", { key: proCo.buyer.id, device: dev2 });
    for (const p of [{ name: "Mango Juice", price: "2.50" }, { name: "Ackee", size: "540 g", price: "6.00" }])
      await req("marlon", "/api/pro/products/save", { key: proCo.buyer.id, device: dev2, product: p });
    const store2 = (await inv("create", { name: "Pro store (test)" })).store;
    await inv("set", { id: store2.id, paid: true });
    await inv("import", { id: store2.id, text: "mango juice 4" });
    const l2 = await inv("marlon-link", { id: store2.id, buyer: proCo.buyer.id });
    check(l2.ok && l2.merged.added === 1 && l2.merged.matched === 1, "a Pro company's saved products merge in when linked: Ackee 540 g added, Mango Juice matched (no duplicate)", JSON.stringify(l2.merged));
    const cat2 = await jsonOf(await req("marlon", "/api/pro/products", { key: proCo.buyer.id, device: dev2 }));
    check(cat2.linked && cat2.products.length === 2 && cat2.products.some((p) => p.name === "Ackee 540 g"), "…and Marlon now reads that store's list", cat2.products?.map((p) => p.name).join(", "));
    const relink = await inv("marlon-link", { id: store2.id, buyer: proCo.buyer.id });
    check(relink.merged.added === 0, "linking again adds nothing (no duplicates)");

    // ── Safety ───────────────────────────────────────────────────────────────────────────────────────────────────
    const bad = await req("marlon", "/api/link/sale", { key: "0".repeat(32), device: "1".repeat(32), invoices: [{ id: "x", lines: [{ name: "Phone case black", qty: 50 }] }] });
    check(bad.status === 403 && (await byName("Phone case black")).stock === base, "a sale from an unknown phone is refused and changes nothing", `HTTP ${bad.status}`);
    const noCk = await req("inv", "/api/console/marlon-link", { ck: "f".repeat(32), id: store.id, buyer: company.buyer.id });
    check(noCk.status === 403, "linking needs the Inventory console key", `HTTP ${noCk.status}`);
    const probes = await Promise.all([req("inv", "/InvLink/products", {}), req("marlon", "/MarlonLink/companies", {}), req("inv", "/api/link/products", { storeId: store.id })]);
    check(probes.every((r) => r.status === 404 || r.status === 403 || r.status === 405 || r.status === 200 && false), "the Worker-to-Worker links aren't reachable from the internet", probes.map((r) => r.status).join(","));

    // ── Unlink: Marlon gets its own list back; sales stop ────────────────────────────────────────────────────────
    const un = await inv("marlon-link", { id: store.id, buyer: null });
    check(un.ok && !un.store.marlon, "console: unlinked");
    const offCat = await jsonOf(await req("marlon", "/api/pro/products", { key: lic.key, device: lic.device }));
    check(offCat.pro === false && !offCat.linked, "Marlon no longer reads the store's list once unlinked");
    await P.reload(); await P.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 });
    await until(async () => !(await P.evaluate(async () => (await import("/js/db.js")).settings.get("license")))?.linked, 10000);
    await P.evaluate(() => window.__catalogSync?.());
    check(await until(async () => (await P.locator(".prod-row", { hasText: "Ginger Beer" }).count()) > 0 && (await P.locator(".prod-stock").count()) === 0, 15000), "the phone shows its own products again, without stock");
    const after = await req("marlon", "/api/link/sale", { key: lic.key, device: lic.device, invoices: [{ id: "y", lines: [{ name: "Phone case black", qty: 1 }] }] });
    check(after.status === 409 && (await byName("Phone case black")).stock === base, "after unlinking, invoices no longer change the store's stock", `HTTP ${after.status}`);

    // ── Marlon's Maker's Console, Marlon Inventory tab: the same stores and the same "Link Marlon invoicing" switch ─────
    const mc = await (await browser.newContext({ ...PHONE })).newPage(); watch(mc, "marlon console");
    mc.on("dialog", (d) => d.accept());
    await mc.goto(`${M}/console`);
    await mc.fill("#con-pass", "link-test-passcode"); await mc.click("button[type=submit]");
    await mc.waitForSelector('.con-tab[data-tab="inventory"]');
    await mc.click('.con-tab[data-tab="inventory"]');
    const invRow = mc.locator('[data-list="inventory"] .con-row', { hasText: "Half Way Tree (test)" });
    await invRow.waitFor({ timeout: 10000 });
    check(true, "Marlon console: the Inventory tab lists the Inventory stores (through InvAdmin, Worker to Worker)");
    await invRow.click();
    await mc.waitForSelector("#inv-marlon");
    check(!(await mc.isChecked("#inv-marlon")) && /Off\./.test(await mc.textContent(".inv-marlon-state")), "the store's file has the 'Link Marlon invoicing' switch, off");
    check(/\/\?k=[0-9a-f]{32}$/.test(await mc.inputValue(".con-file .con-link")) && await mc.isChecked("#inv-paid") && await mc.locator(".inv-new-owner").count() === 1 && await mc.locator("#inv-import-go").count() === 1,
      "…with the owner link (Copy, New link), the owner link switch, Paid and Import");
    await mc.click(".inv-marlon-card .ed-switch-track");
    await mc.waitForSelector("#inv-company");
    await mc.selectOption("#inv-company", proCo.buyer.id);
    await mc.click("#inv-link-go");
    await mc.waitForFunction(() => /Linked to Pro Wholesale/.test(document.querySelector(".inv-marlon-state")?.textContent || ""), null, { timeout: 15000 });
    const linkedNow = (await inv("stores")).stores.find((x) => x.id === store.id);
    const proLic = await jsonOf(await req("marlon", "/api/console/buyers", undefined, { Authorization: `Bearer ${token}` }));
    check(linkedNow.marlon?.id === proCo.buyer.id && proLic.buyers.find((b) => b.id === proCo.buyer.id).invStore === store.id && await mc.isChecked("#inv-marlon"),
      "switching it on from Marlon's console links the store exactly as the Inventory console does (both sides know)");
    await mc.screenshot({ path: path.join(OUT, "link-marlon-console-inventory-file.png"), fullPage: true });
    await mc.click(".inv-marlon-card .ed-switch-track");
    await mc.waitForFunction(() => /Unlinked/.test(document.querySelector(".inv-msg")?.textContent || ""), null, { timeout: 15000 });
    check(!(await inv("stores")).stores.find((x) => x.id === store.id).marlon, "…and switching it off unlinks it");
    await mc.click('summary:has-text("Import products")');
    await mc.fill("#inv-import", "Test cable 3");
    await mc.click("#inv-import-go");
    await mc.waitForFunction(() => /Loaded 1 products/.test(document.querySelector(".inv-msg")?.textContent || ""), null, { timeout: 15000 });
    check(Boolean(await byName("Test cable")), "Import from Marlon's console loads products into the store");

    check(errors.length === 0, "no errors in the pages", errors.slice(0, 5).join(" | "));
  } finally {
    await browser.close(); dev.kill(); fs.rmSync(path.join(ROOT, ".dev.vars"), { force: true });
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll link checks passed.");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); try { fs.rmSync(path.join(ROOT, ".dev.vars"), { force: true }); } catch { /* */ } process.exit(1); });

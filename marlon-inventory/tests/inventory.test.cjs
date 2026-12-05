/**
 * Marlon Inventory v2 end to end, on phone-sized Chromium against the real Worker under wrangler dev (fresh local data):
 * console (create, unpaid block, no staff link, import into a location, mark paid), owner app (A to Z list, search,
 * edit, low stock, stock in/out, locations, transfer sent → received, supplier, one-tap draft order from low stock,
 * sent, received in two deliveries, stock count with shrinkage), checkout connection (choose Shopify, keys saved
 * encrypted), a POS sale through the API (matched by SKU / name, unmatched line, re-sent = no double count, edited =
 * only the difference, bad keys refused), a signed Shopify webhook (and a forged one refused), a Marlon sale, linking
 * an unmatched line, a CSV sales file import, Excel read/write, history with sources, money report + PDF + Excel,
 * offline and back, camera barcode scan, owner link off / new link, and 10,000 items (load, scroll, search).
 * Run: node tests/inventory.test.cjs
 */
const { spawn, execFileSync } = require("child_process");
const crypto = require("crypto"), fs = require("fs"), os = require("os"), path = require("path");
const { chromium, devices } = require("playwright");
const ROOT = path.join(__dirname, ".."), PORT = 8867, BASE = `http://127.0.0.1:${PORT}`, CK = "0123456789abcdef0123456789abcdef";
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const post = async (p, body, headers = {}) => { const r = await fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }); return { status: r.status, headers: r.headers, data: await r.json().catch(() => ({})) }; };
const shot = (pg, name) => pg.screenshot({ path: path.join(__dirname, `output-${name}.png`) }).catch(() => {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { parseList } = await import("../worker/parse.mjs");
  const pl = parseList("iPhone 13 case black 12\nSamsung A15\nScreen protector iPhone 14, 35");
  check(pl.items.length === 3 && pl.items[0].count === 12 && pl.items[2].name === "Screen protector iPhone 14" && pl.noCount.join() === "Samsung A15", "product list lines read: name and count");
  const pos = await import("../worker/pos.mjs");
  const sq = pos.fromSquareOrder({ id: "ORD123456", state: "COMPLETED", line_items: [{ name: "Case", variation_name: "Black", quantity: "2", catalog_object_id: "V1", base_price_money: { amount: 2500 } }] });
  check(sq.lines[0].qty === 2 && sq.lines[0].name === "Case Black" && sq.lines[0].key === "square:V1" && sq.lines[0].priceCents === 2500 && !sq.skip, "Square order: string quantity, variation name, catalog key, price");
  check(pos.fromSquareOrder({ id: "X", state: "OPEN", line_items: [] }).skip === true && pos.fromSquareOrder({ id: "X", state: "CANCELED" }).lines.length === 0, "Square: open order waits, cancelled order puts stock back");
  const rf = pos.fromShopify("refunds/create", { id: 9, order_id: 5, refund_line_items: [{ quantity: 1, line_item: { sku: "A1", title: "Case", variant_id: 77 } }] });
  check(rf.type === "refund" && rf.ext === "refund:9" && rf.lines[0].key === "shopify:77", "Shopify refund becomes a refund (stock back)");
  const ly = pos.fromLoyverse({ receipts: [{ receipt_number: "1-1001", receipt_type: "REFUND", line_items: [{ item_name: "Case", quantity: 1 }] }] });
  check(ly.length === 1 && ly[0].type === "refund", "Loyverse receipt (refund) read");
  check(pos.fromCloverOrder({ id: "C1", state: "locked", lineItems: { elements: [{ name: "Case", price: 2500 }, { name: "Rice", unitQty: 1500 }] } }).lines.map((l) => l.qty).join() === "1,1.5", "Clover: one unit per line, weight in thousandths");
  check(pos.fromMarlon({ id: "inv1", number: "7", lines: [{ name: "Case", qty: 2, price: 20 }] }).lines[0].priceCents === 2000 && pos.fromMarlon({ id: "inv1", deleted: true }).lines.length === 0, "Marlon invoice read; deleted invoice puts stock back");

  execFileSync("node", [path.join(ROOT, "scripts/build.cjs")], { stdio: "inherit" });
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), "inv-test-"));
  fs.writeFileSync(path.join(ROOT, ".dev.vars"), `CONSOLE_KEY=${CK}\nENCRYPTION_KEY=${crypto.randomBytes(32).toString("base64")}\n`);
  const dev = spawn(path.join(ROOT, "../chief-of-staff/node_modules/.bin/wrangler"), ["dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, "--log-level", "warn"],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CLOUDFLARE_API_TOKEN: "", WRANGLER_SEND_METRICS: "false" } });
  let devLog = ""; dev.stdout.on("data", (d) => (devLog += d)); dev.stderr.on("data", (d) => (devLog += d));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + "/")).ok) break; } catch {} await wait(1000); }
  const browser = await chromium.launch();
  const errors = [];
  let own;
  try {
    // ── Console ──
    check((await post("/api/console/stores", { ck: "f".repeat(32) })).status === 403, "console refuses a wrong console key");
    const con = await (await browser.newContext({ viewport: { width: 1000, height: 900 } })).newPage();
    await con.goto(`${BASE}/console#${CK}`);
    await con.waitForSelector("#cn");
    await con.fill("#cn", "Half Way Tree"); await con.click("#cf button");
    await con.waitForSelector(".store h3");
    check((await con.textContent(".store h3")) === "Half Way Tree" && (await con.textContent(".pill")) === "Unpaid", "store created, starts Unpaid");
    check(!/staff/i.test(await con.textContent(".console")) && (await con.$$(".lk")).length === 1, "console: one owner link per store, no staff link");
    const st = (await post("/api/console/stores", { ck: CK })).data.stores[0];
    check(st.locations === 1 && st.staffKey === undefined, "store has one location to start, no staff key given out");
    const blocked = await post("/api/open", { key: st.ownerKey });
    check(blocked.status === 403 && blocked.data.reason === "unpaid", "unpaid store: the owner link doesn't open yet");
    await con.click("summary");
    await con.fill(`[data-imp="${st.id}"]`, "Screen protector iPhone 14, 35\niPhone 13 case black 12\nAirPods case 3\nzebra stand 2\n20W charger 6\nBattery pack");
    await con.click(`[data-act="import"][data-id="${st.id}"]`);
    await con.waitForFunction(() => /Loaded 6 products/.test(document.querySelector("#cm")?.textContent || ""));
    const imp = await con.textContent("#cm");
    check(/into Half Way Tree/.test(imp) && /6 new/.test(imp) && /6 products, 58 units/.test(imp) && /Battery pack/.test(imp), "import into the store's location: 6 products, 58 units", imp);
    await con.click(`[data-act="paid"][data-id="${st.id}"]`);
    await con.waitForFunction(() => document.querySelector(".pill")?.textContent === "Paid");
    check(/1 paid · US\$149 collected/.test(await con.textContent(".console .sub")), "Mark paid: Paid, US$149 counted");

    // Server-side helpers
    const K = st.ownerKey;
    const all = async () => {
      const out = { items: [], stock: [], locations: [], pos: [], transfers: [], unmatched: [] };
      let cursor = 0;
      for (;;) { const d = (await post("/api/sync", { key: K, cursor, ops: [] })).data; for (const k of Object.keys(out)) out[k].push(...d.changes[k]); cursor = d.cursor; if (!d.more) break; }
      return out;
    };
    const qty = async (name, locName = "Half Way Tree") => {
      const d = await all(), it = d.items.filter((i) => i.name === name).at(-1), loc = d.locations.filter((l) => l.name === locName).at(-1);
      const rows = d.stock.filter((s) => s.item === it?.id && s.loc === loc?.id); return rows.length ? rows.at(-1).qty : 0;
    };

    // ── Owner app ──
    const phone = devices["iPhone 13"];
    const ctx = await browser.newContext({ ...phone, acceptDownloads: true });
    own = await ctx.newPage();
    own.on("dialog", (d) => d.accept());
    own.on("pageerror", (e) => errors.push(e.message));
    await own.goto(`${BASE}/?k=${K}`);
    check((await own.textContent(".splash", { timeout: 3000 }).catch(() => "")) === "Marlon", "splash says only \"Marlon\"");
    await own.waitForSelector(".vrow");
    const names = await own.$$eval(".vrow .nm", (els) => els.map((e) => e.textContent));
    check(names.join("|") === "20W charger|AirPods case|Battery pack|iPhone 13 case black|Screen protector iPhone 14|zebra stand", "items A to Z (case ignored)", names.join("|"));
    check((await own.$$(".az b")).length === 27 && (await own.$$(".bnav button")).length === 5, "A to Z letter bar and the bottom bar (Items, Scan, Orders, Reports, More)");
    await own.fill("#q", "case"); await own.waitForTimeout(100);
    check((await own.$$(".vrow")).length === 2, "search filters as you type");
    await own.fill("#q", "");
    const sync = async () => { await own.evaluate(() => window.__invSync()); await own.waitForTimeout(150); };

    // Edit an item
    await own.click('.vrow:has-text("AirPods case")');
    await own.click("#edit");
    await own.fill("#f-sku", "AP-CASE"); await own.fill("#f-cost", "15"); await own.fill("#f-price", "25"); await own.fill("#f-low", "5");
    await own.click("#ef .btn.primary");
    await own.waitForSelector("#cnt");
    const dl = await own.textContent(".sheet dl");
    check(dl.includes("$15.00") && dl.includes("$25.00") && dl.includes("$10.00") && dl.includes("AP-CASE"), "edit: cost, selling price, profit each, SKU");
    await own.click("[data-close]");
    await own.waitForSelector("#lowbar");
    check(/1 item low on stock/.test(await own.textContent("#lowbar")) && (await own.textContent("#b-more")) === "1", "low-stock alert (3 at level 5) and the badge on More");

    // Stock in / out
    await own.click('.vrow:has-text("Screen protector")');
    await own.fill("#n", "50"); await own.click("#out");
    check(/Only 35 at Half Way Tree/.test(await own.textContent("#msg")), "can't stock out more than there is");
    await own.fill("#n", "2"); await own.click("#out");
    await own.waitForFunction(() => document.querySelector(".sheet .big b")?.textContent === "33");
    await own.click("[data-close]"); await sync();
    check((await qty("Screen protector iPhone 14")) === 33, "stock out 2: server 33");

    // Locations
    await own.click('[data-tab="more"]'); await own.click('[data-m="locs"]');
    await own.click("#addl"); await own.fill("#l-name", "Warehouse"); await own.click("#lf .btn.primary");
    await own.waitForFunction(() => document.querySelectorAll("#locpick option").length === 3);
    check((await own.$$eval("#locpick option", (o) => o.map((x) => x.textContent))).join("|") === "All locations|Half Way Tree|Warehouse", "second location added; picker: All locations + each");

    // Transfer
    await own.click('[data-tab="orders"]'); await own.click('[data-s="tr"]'); await own.click("#newtr");
    await own.click("#t-add"); await own.click('#sheet .vrow:has-text("Screen protector")');
    await own.fill('[data-q="0"]', "5"); await own.dispatchEvent('[data-q="0"]', "change");
    await own.click("#t-send");
    await own.waitForSelector('[data-tr]'); await sync();
    check((await qty("Screen protector iPhone 14")) === 28 && (await qty("Screen protector iPhone 14", "Warehouse")) === 0, "transfer sent: 5 left Half Way Tree, not at Warehouse yet");
    check(/On the way/.test(await own.textContent("#view")), "transfer shows On the way");
    await own.click("[data-tr]"); await own.click("#go"); await sync();
    check((await qty("Screen protector iPhone 14", "Warehouse")) === 5, "transfer received: 5 at Warehouse");

    // Supplier, then the item's supplier
    await own.click('[data-tab="orders"]'); await own.click('[data-s="sup"]'); await own.click("#newsup");
    await own.fill("#s-name", "Digicel Distributors"); await own.fill("#s-email", "orders@example.com"); await own.click("#sf .btn.primary");
    await own.waitForSelector('[data-sup]');
    await own.click('[data-tab="items"]'); await own.click('.vrow:has-text("AirPods case")'); await own.click("#edit");
    await own.selectOption("#f-sup", { label: "Digicel Distributors" }); await own.click("#ef .btn.primary"); await own.waitForSelector("#cnt"); await own.click("[data-close]");

    // Low stock → one-tap draft order → send → receive in two deliveries
    await shot(own, "items");
    await own.click("#lowbar");
    await own.waitForSelector("[data-g]");
    check(/order 7/.test(await own.textContent("#view")), "low stock: suggests ordering 7 (twice the level minus the 3 on hand)");
    await own.click("[data-g]");
    await own.waitForSelector("#p-send");
    check((await own.inputValue('[data-q="0"]')) === "7" && /Digicel/.test(await own.$eval("#p-sup", (s) => s.selectedOptions[0].textContent)), "one tap: draft order to Digicel with 7 AirPods case");
    await shot(own, "po-draft");
    await own.click("#p-send");
    await own.waitForSelector("#po-preview");
    await shot(own, "po-share");
    const poTxt = await own.textContent("#po-preview");
    check(/PURCHASE ORDER PO-0001/.test(poTxt) && /^Half Way Tree$/m.test(poTxt) && /Date: +\d{1,2} \w+ 20\d\d/.test(poTxt) && /Supplier: +Digicel Distributors/.test(poTxt)
      && /1\. AirPods case  \[AP-CASE\]/.test(poTxt) && /Qty 7  ×  \$15\.00  =  \$105\.00/.test(poTxt) && /TOTAL: \$105\.00/.test(poTxt), "order to supplier: business name, number PO-0001, date, supplier, lines, total", poTxt.slice(0, 300));
    const wa = decodeURIComponent((await own.getAttribute("#sh-wa", "href")).split("text=")[1]);
    check(/^\*PURCHASE ORDER PO-0001\*\n\*Half Way Tree\*/.test(wa) && /\*AirPods case\* \(AP-CASE\)\n    7 × \$15\.00 = \$105\.00/.test(wa) && /\*Total: \$105\.00\*/.test(wa), "WhatsApp message: bold title, business, each item, total");
    const mail = await own.getAttribute("#sh-mail", "href");
    check(mail.startsWith("mailto:orders%40example.com?subject=Purchase%20order%20PO-0001%20from%20Half%20Way%20Tree"), "email: to the supplier, subject with the number and business");
    const [pdfDl] = await Promise.all([own.waitForEvent("download"), own.click("#sv-pdf")]);
    const pdfB = fs.readFileSync(await pdfDl.path()); fs.writeFileSync(path.join(__dirname, "output-po.pdf"), pdfB);
    check(pdfB.slice(0, 5).toString() === "%PDF-" && pdfDl.suggestedFilename() === "PO-0001 Half Way Tree.pdf" && pdfB.length > 20000, `purchase order PDF (${pdfB.length} B, ${pdfDl.suggestedFilename()})`);
    await own.click("[data-close]");
    await own.fill('[data-n="0"]', "4"); await own.dispatchEvent('[data-n="0"]', "change");
    await shot(own, "po-receive");
    await own.click("#go"); await own.waitForTimeout(200); await sync();
    check((await qty("AirPods case")) === 7 && /Part received/.test(await own.textContent("#view")), "first delivery (4 of 7): stock 7, order Part received");
    await own.click("#all"); await own.click("#go"); await own.waitForTimeout(200); await sync();
    const po = (await all()).pos.at(-1);
    check((await qty("AirPods case")) === 10 && po.status === "received" && po.number === 1, "rest received: stock 10, PO 1 Received");

    // Stock count with shrinkage
    await own.click('[data-tab="more"]'); await own.click('[data-m="count"]');
    await own.click("#c-find"); await own.click('#sheet .vrow:has-text("AirPods case")');
    await own.fill("[data-k]", "9"); await own.dispatchEvent("[data-k]", "change");
    check(/1 missing/.test(await own.textContent("#view")) && /\$15.00/.test(await own.textContent(".sum")), "count: expected 10, counted 9 → 1 missing, $15.00 shrinkage");
    await shot(own, "count");
    await own.click("#c-go"); await own.waitForTimeout(200); await sync();
    check((await qty("AirPods case")) === 9, "count saved: stock fixed to 9");

    // Checkout connection: choose Shopify, save its key (kept encrypted)
    await own.click('[data-m="checkout"]');
    await own.waitForSelector('[data-p="shopify"]');
    await own.click('[data-p="shopify"]'); await own.click("#use");
    await own.waitForSelector('[data-p="shopify"] small');
    await own.fill('[data-sec="shopifySecret"]', "shpss_test_secret"); await own.click("#savekeys");
    await own.waitForSelector(".saved");
    check(/Settings → Notifications → Webhooks/.test(await own.textContent("#view")) && /\/hook\/shopify\//.test(await own.textContent("#view")), "checkout: Shopify chosen, step-by-step instructions with its webhook address, key saved ✓");
    await shot(own, "checkout");
    const conn = (await post("/api/conn", { key: K })).data;
    check(/^[0-9a-f]{32}$/.test(conn.apiKey) && conn.saved.shopifySecret === true && !JSON.stringify(conn).includes("shpss_test_secret"), "the saved key is never sent back");

    // A fake POS sale through the API
    const AUTH = { authorization: `Bearer ${conn.apiKey}` };
    const sale = { id: "R-1001", lines: [{ sku: "ap-case", quantity: 2, price: 25 }, { name: "20w CHARGER", quantity: 1 }, { name: "Mystery cable", quantity: 3 }] };
    const r1 = await post("/api/v1/sales", sale, AUTH);
    check(r1.status === 200 && r1.data.results[0].matched === 2 && r1.data.results[0].unmatched === 1 && r1.headers.get("access-control-allow-origin") === "*", "API sale: matched by SKU and by name, 1 line unmatched");
    check((await qty("AirPods case")) === 7 && (await qty("20W charger")) === 5, "API sale took stock off (AirPods 9→7, charger 6→5)");
    await post("/api/v1/sales", sale, AUTH);
    check((await qty("AirPods case")) === 7, "the same sale sent again: no double count");
    await post("/api/v1/sales", { ...sale, lines: [{ sku: "AP-CASE", quantity: 3, price: 25 }, ...sale.lines.slice(1)] }, AUTH);
    check((await qty("AirPods case")) === 6, "the sale edited (2→3): only the difference comes off");
    check((await post("/api/v1/sales", sale, { authorization: `Bearer ${"e".repeat(32)}` })).status === 403 && (await post("/api/v1/sales", sale)).status === 401, "wrong or missing API key refused");

    // A signed Shopify webhook (and a forged one)
    const order = JSON.stringify({ id: 4501, name: "#1001", created_at: new Date().toISOString(), line_items: [{ sku: "", title: "iPhone 13 case black", quantity: 1, price: "30.00", variant_id: 81 }] });
    const sig = crypto.createHmac("sha256", "shpss_test_secret").update(order).digest("base64");
    const sh = await post(`/hook/shopify/${conn.apiKey}`, order, { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sig });
    check(sh.status === 200 && (await qty("iPhone 13 case black")) === 11, "signed Shopify order: stock 12→11");
    const forged = await post(`/hook/shopify/${conn.apiKey}`, order.replace('"quantity":1', '"quantity":9'), { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sig });
    check(forged.status === 401 && (await qty("iPhone 13 case black")) === 11, "forged Shopify webhook refused, stock unchanged");

    // A Marlon sale (the invoice app, from the phone's browser)
    const pre = await fetch(`${BASE}/hook/marlon/${conn.apiKey}`, { method: "OPTIONS", headers: { origin: "https://marlon.example", "access-control-request-method": "POST" } });
    const mr = await post(`/hook/marlon/${conn.apiKey}`, { id: "inv_test_1", number: "17", at: new Date().toISOString(), lines: [{ name: "iPhone 13 case black", qty: 2, price: 20 }] }, { origin: "https://marlon.example" });
    check(pre.status === 204 && mr.status === 200 && mr.headers.get("access-control-allow-origin") === "*" && (await qty("iPhone 13 case black")) === 9, "Marlon sale: invoice 17 took 2 cases off (11→9), works from the phone (CORS)");

    // Unmatched sale line → link it
    await sync(); await own.click('[data-tab="items"]');
    await own.waitForSelector("#umbar");
    await own.click("#umbar"); await own.click('[data-a]:has-text("Mystery cable")');
    await own.click('#sheet .vrow:has-text("Screen protector")');
    await own.waitForTimeout(200); await sync();
    check((await qty("Screen protector iPhone 14")) === 25 && !(await own.$("[data-a]")), "unmatched \"Mystery cable\" linked: its 3 come off Screen protector (28→25)");
    await post("/api/v1/sales", { id: "R-1002", lines: [{ name: "Mystery cable", quantity: 1 }] }, AUTH);
    check((await qty("Screen protector iPhone 14")) === 24, "the next sale of \"Mystery cable\" matches by itself");

    // Sales file (CSV)
    await own.click('[data-tab="more"]'); await own.click('[data-m="file"]');
    await own.setInputFiles("#f", { name: "sales-day.csv", mimeType: "text/csv", buffer: Buffer.from("Item,Qty,Price\nScreen protector iPhone 14,4,15.00\n20W charger,2,\nUnknown thing,1,\n") });
    await own.waitForSelector("#fgo");
    check(/3<\/b> lines/.test(await own.innerHTML("#fp")) && /2<\/b> match/.test(await own.innerHTML("#fp")), "CSV preview: 3 lines, 2 match, 1 will wait to be linked");
    await shot(own, "file");
    await own.click("#fgo"); await own.waitForTimeout(200); await sync();
    check((await qty("Screen protector iPhone 14")) === 20 && (await qty("20W charger")) === 3, "CSV import took stock off (screen 24→20, charger 5→3)");
    // Excel: write a file and read it back (in the browser)
    const xl = await own.evaluate(async () => {
      const f = await import("/js/files.js");
      const blob = f.xlsxBlob([{ name: "Sales", rows: [["Product", "Barcode", "Qty Sold"], ["Phone stand", "0123", 2], ["Car mount", "", 1.5]] }]);
      const t = await f.readSheet(new File([blob], "s.xlsx")); return f.mapColumns(t).rows;
    });
    check(xl.length === 2 && xl[0].name === "Phone stand" && xl[0].barcode === "0123" && xl[1].qty === 1.5, "Excel sales file: written and read back (name, barcode, qty)", JSON.stringify(xl));

    // History with sources
    await own.click('[data-tab="more"]'); await own.click('[data-m="hist"]');
    await own.waitForSelector("#h-list li .hx");
    await shot(own, "history");
    const hist = await own.textContent("#h-list");
    const want = ["POS sale (API)", "Shopify sale", "Marlon sale", "Sales file", "Purchase order", "Transfer", "Stock count", "Manual change", "Product import"];
    check(want.every((w) => hist.includes(w)), "history shows every source", want.filter((w) => !hist.includes(w)).join(", ") || "all 9");
    check(/Marlon invoice No\. 17/.test(hist) && /PO-0001 received/.test(hist) && /Count: 1 missing/.test(hist), "history rows say what each was (invoice No. 17, PO-0001, count)");
    await own.selectOption("#h-src", "marlon"); await own.waitForSelector("#h-list li .hx");
    const mh = await own.$$eval("#h-list .hx small", (els) => els.map((e) => e.textContent));
    check(mh.length === 1 && mh[0].startsWith("Marlon sale"), "filter: only Marlon sales");

    // Money report, PDF and Excel
    await own.click('[data-tab="reports"]'); await own.waitForSelector(".tiles");
    await shot(own, "reports");
    const tiles = await own.textContent(".tiles");
    check(/Sales\$205\.00/.test(tiles) && /Profit\$160\.00/.test(tiles) && /Shrinkage loss\$15\.00/.test(tiles), "report: sales $205.00, profit $160.00, shrinkage $15.00", tiles);
    check(/Best sellers/.test(await own.textContent("#rb")) && (await own.textContent(".tbl tr:nth-child(2) td")) === "Screen protector iPhone 14", "best sellers list (screen protector first)");
    const [xd] = await Promise.all([own.waitForEvent("download"), own.click("#xls")]);
    const xb = fs.readFileSync(await xd.path());
    const [pd] = await Promise.all([own.waitForEvent("download"), own.click("#pdf")]);
    const pb = fs.readFileSync(await pd.path());
    check(xb.slice(0, 2).toString() === "PK" && xd.suggestedFilename().endsWith(".xlsx") && pb.slice(0, 5).toString() === "%PDF-" && pb.length > 20000, `report saved as Excel (${xb.length} B) and PDF (${pb.length} B)`);

    // Offline and back
    await own.click('[data-tab="items"]');
    await own.evaluate(() => navigator.serviceWorker.ready);
    await ctx.setOffline(true);
    await own.reload(); await own.waitForSelector(".vrow");
    await own.click('.vrow:has-text("zebra stand")'); await own.click("#in");
    await own.waitForFunction(() => document.querySelector(".sheet .big b")?.textContent === "3");
    check(/Offline · 1 to send/.test(await own.textContent("#st")), "offline: opens, stock in saved on the phone, 1 waiting", await own.textContent("#st"));
    await ctx.setOffline(false); await own.click("[data-close]");
    await sync(); await own.waitForFunction(() => document.querySelector("#st")?.textContent === "All saved");
    check((await qty("zebra stand")) === 3, "back online: sent, server 3");

    // Camera barcode scan
    await own.evaluate(fakeCamera, "5901234123457");
    await own.click('[data-tab="scan"]');
    await own.waitForSelector("text=Which item is this?", { timeout: 15000 });
    await own.click('#sheet .vrow:has-text("20W charger")');
    await own.waitForSelector("#cnt");
    check((await own.textContent(".sheet dl")).includes("5901234123457"), "unknown barcode → tap the item → barcode saved");
    await own.click("[data-close]"); await own.click("#again");
    await own.waitForSelector("#cnt", { timeout: 15000 });
    check((await own.textContent(".sheet h2")) === "20W charger", "known barcode opens the item");
    await own.click("[data-close]");
    // Take a photo (any browser; here the live camera is refused): a real product photo is read in the app
    await own.click('[data-tab="items"]');
    await own.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw Object.assign(new Error("no"), { name: "NotAllowedError" }); }; });
    await own.click('[data-tab="scan"]');
    await own.waitForSelector(".camtip:not([hidden])");
    const camTip = await own.textContent(".camtip"); await shot(own, "scan-tab");
    await own.setInputFiles(".camfile", path.join(__dirname, "fixtures", "barcodes", "ean13-2-b.webp"));
    await own.waitForSelector("text=Which item is this?", { timeout: 15000 });
    check(/isn't allowed/.test(camTip) && (await own.textContent("#sheet")).includes("9780140013993"), "camera refused → Take a photo: real product photo read in the app (9780140013993)", camTip);
    await shot(own, "photo-scan");
    await own.click("[data-close]");
    await own.screenshot({ path: path.join(__dirname, "output-owner.png") });

    // Owner link off / new link
    await post("/api/console/set", { ck: CK, id: st.id, ownerOff: true });
    check((await post("/api/open", { key: K })).data.reason === "off" && (await post("/api/v1/sales", sale, AUTH)).status === 403, "switched-off store: owner link and checkout sales stop");
    const fresh = (await post("/api/console/set", { ck: CK, id: st.id, newOwner: true })).data.store;
    check((await post("/api/open", { key: fresh.ownerKey })).data.ok === true && (await post("/api/open", { key: K })).data.reason === "unknown", "New link: the new owner link works, the old one never does");

    // 10,000 items
    const big = (await post("/api/console/create", { ck: CK, name: "Big Chain" })).data.store;
    await post("/api/console/set", { ck: CK, id: big.id, paid: true });
    const lines = Array.from({ length: 10000 }, (_, i) => `Product ${String(i + 1).padStart(5, "0")} ${i % 7 ? "case" : "cable"} ${(i % 50) + 1}`).join("\n");
    const bi = await post("/api/console/import", { ck: CK, id: big.id, text: lines });
    check(bi.data.added === 10000, "10,000 items imported", JSON.stringify({ added: bi.data.added, err: bi.data.error }));
    const bp = await (await browser.newContext({ ...phone })).newPage();
    const t0 = Date.now();
    await bp.goto(`${BASE}/?k=${big.ownerKey}`);
    await bp.waitForFunction(() => /10,000 items/.test(document.querySelector("#q")?.placeholder || ""), null, { timeout: 60000 });
    const loadMs = Date.now() - t0;
    const drawn = (await bp.$$(".vrow")).length;
    check(drawn > 5 && drawn < 80, `10,000 items: first open (download + save) ${(loadMs / 1000).toFixed(1)} s, only ${drawn} rows drawn at a time`);
    const t1 = Date.now(); await bp.reload(); await bp.waitForSelector(".vrow"); const reMs = Date.now() - t1;
    await bp.$eval(".vlist", (l) => (l.scrollTop = l.scrollHeight)); await bp.waitForTimeout(200);
    const last = await bp.$$eval(".vrow .nm", (e) => e.map((x) => x.textContent).at(-1));
    const t2 = Date.now(); await bp.fill("#q", "Product 09999"); await bp.waitForTimeout(50); const sMs = Date.now() - t2;
    check(reMs < 4000 && /Product 10000/.test(last) && (await bp.$$(".vrow")).length === 1, `10,000 items: opens again in ${(reMs / 1000).toFixed(1)} s, scrolls to the last item, search ${sMs} ms`);
    check(!errors.length, "no page errors", errors.join(" | "));
  } catch (e) { check(false, "test run", e.stack.split("\n").slice(0, 4).join(" ")); await own?.screenshot({ path: path.join(__dirname, "output-fail.png") }).catch(() => {}); console.log(devLog.slice(-1500)); }
  await browser.close(); dev.kill(); fs.rmSync(path.join(ROOT, ".dev.vars"), { force: true });
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll Marlon Inventory checks passed");
  process.exit(failures ? 1 : 0);
})();

/** In the page: the camera is a canvas showing an EAN-13 barcode, and the phone's own reader is removed (so ZXing reads it). */
function fakeCamera(code) {
  delete window.BarcodeDetector;
  const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
  const G = L.map((s) => s.split("").map((b) => (b === "0" ? "1" : "0")).reverse().join("")), R = L.map((s) => s.split("").map((b) => (b === "0" ? "1" : "0")).join(""));
  const P = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"][+code[0]];
  let bits = "101"; for (let i = 1; i <= 6; i++) bits += (P[i - 1] === "L" ? L : G)[+code[i]]; bits += "01010"; for (let i = 7; i <= 12; i++) bits += R[+code[i]]; bits += "101";
  const c = document.createElement("canvas"); c.width = 640; c.height = 480; const x = c.getContext("2d");
  const draw = () => { x.fillStyle = "#fff"; x.fillRect(0, 0, 640, 480); x.fillStyle = "#000"; for (let i = 0; i < bits.length; i++) if (bits[i] === "1") x.fillRect(84 + i * 5, 140, 5, 200); };
  draw(); setInterval(draw, 100);
  navigator.mediaDevices.getUserMedia = async () => c.captureStream(10);
}

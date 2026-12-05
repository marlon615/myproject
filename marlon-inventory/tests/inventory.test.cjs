/**
 * Marlon Inventory end to end, on phone-sized Chromium against the real Worker under wrangler dev (fresh local data):
 * console (create, unpaid block, import, mark paid, links off / new), owner (list, search, A-Z, price, low stock alert),
 * staff (name, stock out/in, offline and back, barcode scan: unknown → "Which item is this?" → remembered → known),
 * and what the server refuses (staff changing prices, a switched-off link).
 * Run: node tests/inventory.test.cjs
 */
const { spawn, execFileSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path");
const { chromium, devices } = require("playwright");
const ROOT = path.join(__dirname, ".."), PORT = 8867, BASE = `http://127.0.0.1:${PORT}`, CK = "0123456789abcdef0123456789abcdef";
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const post = async (p, body) => { const r = await fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { parseList } = await import("../worker/parse.mjs");
  const pl = parseList("iPhone 13 case black 12\nSamsung A15\nScreen protector iPhone 14, 35\n1. Tempered glass - 7\nUSB-C cable 1m x 40\nCharger 20W: 15 pcs");
  check(pl.items.length === 6 && pl.items[0].count === 12 && pl.items[2].name === "Screen protector iPhone 14" && pl.items[3].count === 7 && pl.items[4].name === "USB-C cable 1m" && pl.items[5].count === 15,
    "product list lines read: name and count", JSON.stringify(pl.items));
  check(pl.noCount.join() === "Samsung A15" && pl.items[1].count === 0, "a line with no count loads as 0 and is reported");

  execFileSync("node", [path.join(ROOT, "scripts/build.cjs")], { stdio: "inherit" });
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), "inv-test-"));
  fs.writeFileSync(path.join(ROOT, ".dev.vars"), `CONSOLE_KEY=${CK}\n`);
  const dev = spawn(path.join(ROOT, "../chief-of-staff/node_modules/.bin/wrangler"), ["dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, "--log-level", "warn"],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CLOUDFLARE_API_TOKEN: "", WRANGLER_SEND_METRICS: "false" } });
  let devLog = ""; dev.stdout.on("data", (d) => (devLog += d)); dev.stderr.on("data", (d) => (devLog += d));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + "/")).ok) break; } catch {} await wait(1000); }
  const browser = await chromium.launch();
  try {
    // ── Console ──
    check((await post("/api/console/stores", { ck: "f".repeat(32) })).status === 403, "console refuses a wrong console key");
    const con = await (await browser.newContext({ viewport: { width: 1000, height: 900 } })).newPage();
    await con.goto(`${BASE}/console#${CK}`);
    await con.waitForSelector("#cn");
    check(con.url().endsWith("/console"), "console key leaves the address bar after opening");
    await con.fill("#cn", "Test Phone Store"); await con.click("#cf button");
    await con.waitForSelector(".store h3");
    check((await con.textContent(".store h3")) === "Test Phone Store" && (await con.textContent(".pill")) === "Unpaid", "store created, starts Unpaid");
    const st = (await post("/api/console/stores", { ck: CK })).data.stores[0];
    check(st.ownerKey !== st.staffKey && /^[0-9a-f]{32}$/.test(st.staffKey), "store has its own owner link and staff link");
    const blocked = await post("/api/open", { key: st.ownerKey });
    check(blocked.status === 403 && blocked.data.reason === "unpaid", "unpaid store: links don't open yet", blocked.data.error);
    await con.click("summary");
    await con.fill(`[data-imp="${st.id}"]`, "Screen protector iPhone 14, 35\niPhone 13 case black 12\nAirPods case 3\nzebra stand 2\n20W charger 6\nBattery pack");
    await con.click(`[data-act="import"][data-id="${st.id}"]`);
    await con.waitForFunction(() => /Loaded 6 products/.test(document.querySelector("#cm")?.textContent || ""));
    const imp = await con.textContent("#cm");
    check(/6 new/.test(imp) && /6 products, 58 units/.test(imp) && /Battery pack/.test(imp), "import: 6 products, 58 units, prices blank, no-count line named", imp);
    const imp2 = await post("/api/console/import", { ck: CK, id: st.id, text: "AirPods case 5\nCar mount 4" });
    check(imp2.data.added === 1 && imp2.data.updated === 1 && imp2.data.store.products === 7 && imp2.data.store.units === 64, "import again: existing name gets the new count, new one added", JSON.stringify(imp2.data.store));
    await con.click(`[data-act="paid"][data-id="${st.id}"]`);
    await con.waitForFunction(() => document.querySelector(".pill")?.textContent === "Paid");
    check(/1 paid · US\$149 collected/.test(await con.textContent(".console .sub")), "Mark paid: Paid, US$149 counted");

    // ── Owner ──
    const phone = devices["iPhone 13"];
    const ownerCtx = await browser.newContext({ ...phone });
    const own = await ownerCtx.newPage();
    await own.goto(`${BASE}/?k=${st.ownerKey}`);
    check((await own.textContent(".splash", { timeout: 3000 }).catch(() => "")) === "Marlon", "splash says only \"Marlon\"");
    await own.waitForSelector(".list .row");
    const names = await own.$$eval(".list .row .nm", (els) => els.map((e) => e.textContent));
    check(names.join("|") === "20W charger|AirPods case|Battery pack|Car mount|iPhone 13 case black|Screen protector iPhone 14|zebra stand", "owner list A to Z (case ignored)", names.join("|"));
    check((await own.$$(".az b")).length === 27 && (await own.$$(".lh")).length >= 5, "A to Z letter bar and letter headings");
    await own.fill("#q", "case"); await own.waitForTimeout(100);
    check((await own.$$(".list .row")).length === 2, "search filters as you type");
    await own.fill("#q", "");
    await own.click('.row:has-text("AirPods case")');
    await own.click("#edit");
    await own.fill("#f-price", "2500"); await own.fill("#f-low", "5"); await own.click("#ef .btn.primary");
    await own.waitForSelector("#cnt");
    check((await own.textContent(".sheet dl")).includes("$2,500.00"), "owner sets a price");
    await own.click("[data-close]");
    await own.waitForSelector("#lowbar");
    check(/1 item low on stock/.test(await own.textContent("#lowbar")) && (await own.textContent("#badge-alerts")) === "1", "low-stock alert on the owner dashboard (5 at level 5)");
    await own.evaluate(() => window.__invSync());
    const prod = async () => (await post("/api/sync", { key: st.ownerKey, cursor: 0 })).data.changes.products;
    check((await prod()).find((p) => p.name === "AirPods case").priceCents === 250000, "price reached the server");

    // ── Staff ──
    const staffCtx = await browser.newContext({ ...phone });
    const stf = await staffCtx.newPage();
    await stf.goto(`${BASE}/?k=${st.staffKey}`);
    await stf.waitForSelector("#who");
    await stf.fill("#who", "Kemar"); await stf.click("#nm button");
    await stf.waitForSelector(".list .row");
    check(!(await stf.$("#add")) && !(await stf.$('[data-tab="alerts"]')), "staff link: no add item, no owner tabs");
    check((await stf.textContent('.row:has-text("AirPods case") .pr')) === "$2,500.00", "staff sees the owner's price");
    await stf.click('.row:has-text("Screen protector")');
    await stf.fill("#n", "2"); await stf.click("#out");
    await stf.waitForFunction(() => document.querySelector("#cnt")?.textContent === "33");
    check(!(await stf.$("#edit")), "staff: stock out 35 → 33, no edit buttons");
    await stf.fill("#n", "50"); await stf.click("#out");
    check(/Only 33 in stock/.test(await stf.textContent("#msg")), "can't stock out more than there is");
    await stf.evaluate(() => window.__invSync()); await stf.waitForTimeout(300);
    // Wait for the service worker so the app opens offline.
    await stf.evaluate(() => navigator.serviceWorker.ready);
    await staffCtx.setOffline(true);
    await stf.reload(); await stf.waitForSelector(".list .row");
    await stf.click('.row:has-text("Screen protector")');
    await stf.fill("#n", "5"); await stf.click("#in");
    await stf.waitForFunction(() => document.querySelector("#cnt")?.textContent === "38");
    check(/Offline · 1 to send/.test(await stf.textContent("#st")), "offline: opens, stock in saved on the phone, 1 waiting", await stf.textContent("#st"));
    await staffCtx.setOffline(false);
    await stf.evaluate(() => window.__invSync());
    await stf.waitForFunction(() => document.querySelector("#st")?.textContent === "All saved");
    check((await prod()).find((p) => p.name.startsWith("Screen")).count === 38, "back online: server count 38 (35 − 2 + 5)");

    // ── Barcode scan (camera fed a drawn EAN-13; the ZXing reader, as on iPhone) ──
    await stf.click("[data-close]").catch(() => {});
    await stf.evaluate(fakeCamera, "5901234123457");
    await stf.click('[data-tab="scan"]');
    await stf.waitForSelector("text=Which item is this?", { timeout: 15000 });
    check((await stf.textContent(".sheet .sub")).includes("5901234123457"), "unknown barcode: \"Which item is this?\"");
    await stf.click('#pick .row:has-text("20W charger")');
    await stf.waitForSelector("#cnt");
    check((await stf.textContent(".sheet dl")).includes("5901234123457"), "staff taps the item: barcode remembered");
    await stf.click("[data-close]");
    await stf.click("#again");
    await stf.waitForSelector("#cnt", { timeout: 15000 });
    check((await stf.textContent(".sheet h2")) === "20W charger", "known barcode: shows the item with stock in / stock out");
    await stf.click("#in");
    await stf.waitForFunction(() => document.querySelector("#cnt")?.textContent === "7");
    await stf.evaluate(() => window.__invSync()); await stf.waitForTimeout(300);
    await stf.click("[data-close]");
    await stf.fill("#typed", "5901234123457"); await stf.click("#tf button");
    check((await stf.textContent(".sheet h2", { timeout: 3000 })) === "20W charger", "typed barcode finds the item too");

    // ── Owner sees it all ──
    await own.evaluate(() => window.__invSync()); await own.waitForTimeout(400);
    await own.click('[data-tab="history"]');
    await own.waitForSelector("#view .hist");
    const hist = await own.textContent("#view");
    check(/Stock in · Kemar/.test(hist) && /Stock out · Kemar/.test(hist) && /Imported · Import/.test(hist), "history: who and when (Kemar's stock in/out, the import)", hist.slice(0, 400));
    await own.click('[data-tab="items"]');
    check((await own.textContent('.row:has-text("Screen protector") .ct')) === "38" && (await own.textContent('.row:has-text("20W charger") .ct')) === "7", "owner's list shows the staff's moves");
    await own.screenshot({ path: path.join(__dirname, "output-owner.png") });

    // ── What the server refuses ──
    const sneaky = await post("/api/sync", { key: st.staffKey, cursor: 0, products: [{ id: (await prod())[0].id, priceCents: 1 }], moves: [] });
    check(sneaky.data.rejected.products.length === 1 && sneaky.data.stored.products.length === 0, "staff link can't change a price");
    await post("/api/console/set", { ck: CK, id: st.id, staffOff: true });
    const off = await post("/api/open", { key: st.staffKey });
    check(off.status === 403 && off.data.reason === "off", "switched-off staff link stops working");
    const fresh = (await post("/api/console/set", { ck: CK, id: st.id, newStaff: true })).data.store;
    check(fresh.staffKey !== st.staffKey && (await post("/api/open", { key: fresh.staffKey })).data.role === "staff" && (await post("/api/open", { key: st.staffKey })).data.reason === "unknown",
      "New link: new staff link works, the old one never does");
  } catch (e) { check(false, "test run", e.stack); console.log(devLog.slice(-2000)); }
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

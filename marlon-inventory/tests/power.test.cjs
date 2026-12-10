/**
 * Power Dashboard end to end, with BOTH real Workers running locally (marlon-inventory + marlon-app through the test
 * router, their real service bindings), phone-sized Chromium, the real Maker's Console. Nothing touches the live sites.
 *
 * The S and S chain: a local test "Half Way Tree" (linked to a test Marlon invoicing company) and "Spanish Town (test)".
 *   - Maker's Console, Marlon Inventory tab: "+ New Power Dashboard", name, attach the stores; still five tabs
 *   - chain totals (stock, value at cost and at sell price, sales today / week / month) and a card per store
 *   - sales from the checkout API and from linked Marlon invoicing show up by themselves
 *   - move stock between stores (both counts change; the item is made in the other store if it isn't there)
 *   - change a price in one store, then in all stores
 *   - a manager's entry on the store link shows on the dashboard, and a boss change shows on the store link
 *   - open a store: everything the manager can do (stock out, edit the low-stock level) as "Boss"
 *   - low stock across stores with "Order more" (a draft purchase order in that store)
 *   - activity log: who (boss / manager link / invoicing link / checkout / Maker's Console), store, item, amount, time
 *   - daily and weekly reports (chain and per store) and the PDF
 *   - manager link off/on from the dashboard; 2 phones only; "Move to a new phone"; switch off; a store attached later
 */
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, ".."), APP = path.join(ROOT, "..", "marlon-app");
const WRANGLER = path.join(ROOT, "../chief-of-staff/node_modules/.bin/wrangler");
const PORT = 8873, M = `http://marlon.localhost:${PORT}`, I = `http://inv.localhost:${PORT}`, LOCAL = `http://127.0.0.1:${PORT}`;
const CK = "0123456789abcdef0123456789abcdef";
const OUT = path.join(ROOT, "tests", "output"); fs.mkdirSync(OUT, { recursive: true });
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true };
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const req = (app, p, body, headers = {}) => fetch(LOCAL + p, { method: body === undefined ? "GET" : "POST", headers: { "x-app": app, "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const jsonOf = async (r) => { try { return await r.json(); } catch { return {}; } };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(fn, ms = 20000, step = 400) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn().catch(() => null); if (v) return v; await wait(step); } return v; }
const txt = (s) => String(s || "").replace(/\s+/g, " ").trim();

async function main() {
  fs.writeFileSync(path.join(ROOT, ".dev.vars"), `CONSOLE_KEY=${CK}\nENCRYPTION_KEY=${crypto.randomBytes(32).toString("base64")}\n`);
  for (const dir of [ROOT, APP]) { const b = spawnSync("npm", ["run", "build"], { cwd: dir, encoding: "utf8" }); if (b.status) throw new Error(b.stderr || b.stdout); }
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), "power-test-"));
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
    // ── Set up the test stores (local only) ───────────────────────────────────────────────────────────────────
    const token = (await jsonOf(await req("marlon", "/api/console/claim", { passcode: "power-test-passcode" }))).token;
    const mPost = (p, body) => req("marlon", p, body, { Authorization: `Bearer ${token}` });
    const company = await jsonOf(await mPost("/api/console/buyers", { name: "S and S Invoicing", devices: 2, amount: 120 }));
    const inv = (a, body = {}) => req("inv", `/api/console/${a}`, { ck: CK, ...body }).then(jsonOf);
    const hwt = (await inv("create", { name: "Half Way Tree" })).store, st = (await inv("create", { name: "Spanish Town (test)" })).store;
    for (const s of [hwt, st]) await inv("set", { id: s.id, paid: true });
    await inv("import", { id: hwt.id, text: "iPhone 13 case black 12\nScreen protector iPhone 14, 35\n20W charger 6\nAirPods case 3" });
    await inv("import", { id: st.id, text: "iPhone 13 case black 4\n20W charger 2\nUSB-C cable 10" });
    const link = await inv("marlon-link", { id: hwt.id, buyer: company.buyer.id });
    check(link.ok, "test stores made: Half Way Tree (linked to Marlon invoicing) and Spanish Town (test)");
    const sync = async (key, ops = []) => {
      const out = { items: [], stock: [], locations: [] }; let cursor = 0;
      for (let first = true; ; first = false) { const d = await jsonOf(await req("inv", "/api/sync", { key, cursor, ops: first ? ops : [] })); for (const k of Object.keys(out)) out[k].push(...d.changes[k]); cursor = d.cursor; if (!d.more) break; }
      const items = new Map(); for (const i of out.items) items.set(i.id, i);
      const stock = {}; for (const r of out.stock) stock[`${r.item}|${r.loc}`] = r.qty;
      return { items: [...items.values()].filter((i) => !i.archived).map((i) => ({ ...i, stock: Object.entries(stock).filter(([k]) => k.startsWith(i.id + "|")).reduce((t, [, q]) => t + q, 0) })), loc: out.locations[0]?.id };
    };
    const item = async (key, name) => (await sync(key)).items.find((i) => i.name === name);
    const set = async (key, name, data) => { const it = await item(key, name); await sync(key, [{ id: `op_${crypto.randomBytes(6).toString("hex")}`, type: "item.save", data: { id: it.id, ...data } }]); };
    await set(hwt.ownerKey, "iPhone 13 case black", { cost: 500, price: 1500 });
    await set(hwt.ownerKey, "Screen protector iPhone 14", { cost: 100, price: 800, barcode: "8900000000014" });
    await set(hwt.ownerKey, "20W charger", { cost: 900, price: 2500, low: 8 });
    await set(hwt.ownerKey, "AirPods case", { low: 2 });
    await set(st.ownerKey, "iPhone 13 case black", { cost: 500, price: 1600, low: 5 });
    await set(st.ownerKey, "20W charger", { cost: 900, price: 2500 });
    await set(st.ownerKey, "USB-C cable", { cost: 200, price: 700 });

    // ── Maker's Console: + New Power Dashboard, attach the stores ──────────────────────────────────────────────
    const con = await (await browser.newContext({ ...PHONE })).newPage(); watch(con, "console");
    await con.goto(`${M}/console`);
    await con.fill("#con-pass", "power-test-passcode"); await con.click("button[type=submit]");
    await con.waitForSelector(".con-tabbar .con-tab");
    const tabs = (await con.locator(".con-tab").allTextContents()).map(txt);
    check(tabs.length === 5 && /Inventory/.test(tabs[3]), "Maker's Console still has its five tabs", tabs.join(" | "));
    await con.click('.con-tab[data-tab="inventory"]');
    await con.waitForSelector("#con-new-power");
    await con.click("#con-new-power");
    await con.fill("#power-new-name", "S and S"); await con.click("#power-create");
    await con.waitForSelector('[data-kind="power"] #power-attach-store');
    check(/Made the Power Dashboard for S and S/.test(await con.textContent(".inv-msg")), "+ New Power Dashboard: named S and S, made");
    for (const s of [hwt, st]) {
      await con.selectOption("#power-attach-store", s.id); await con.click("#power-attach");
      await con.waitForFunction((n) => [...document.querySelectorAll(".power-store .con-row-name")].some((e) => e.textContent === n), s.name);
    }
    const attached = (await con.locator(".power-store .con-row-name").allTextContents());
    check(attached.join() === "Half Way Tree,Spanish Town (test)", "Half Way Tree and Spanish Town attached in the console", attached.join(", "));
    const powerLink = await con.inputValue('[data-kind="power"] .con-link');
    check(/\/power\?k=[0-9a-f]{32}$/.test(powerLink), "the Power Dashboard link is shown with Copy");
    await con.screenshot({ path: path.join(OUT, "power-console.png"), fullPage: true });
    const PL = powerLink.replace(/^https?:\/\/[^/]+/, I);
    const pk = /k=([0-9a-f]{32})/.exec(powerLink)[1];

    // ── The dashboard: chain totals and the store cards ────────────────────────────────────────────────────────
    const ctxA = await browser.newContext({ ...PHONE }); const A = await ctxA.newPage(); watch(A, "dashboard");
    await A.goto(PL);
    await A.waitForSelector("#pw-totals");
    await A.waitForSelector(".splash", { state: "detached" });
    const tot = async () => ({ units: txt(await A.textContent("#pw-units")), cost: txt(await A.textContent("#pw-vcost")), retail: txt(await A.textContent("#pw-vretail")), sales: txt(await A.textContent("#pw-sales")) });
    let t = await tot();
    check(t.units === "72", "chain total stock: 72 units (56 at Half Way Tree + 16 at Spanish Town)", t.units);
    check(t.cost === "$207.00" && t.retail === "$794.00", "value at cost $207.00 and at sell price $794.00 (worked out by hand)", `${t.cost} / ${t.retail}`);
    check(/no cost price/.test(await A.textContent("#pw-totals")), "it says which value leaves out products with no cost price (AirPods case)");
    const cards = (await A.locator(".pw-store h3").allTextContents());
    check(cards.join() === "Half Way Tree,Spanish Town (test)", "a card for each store", cards.join(", "));
    const card = (n) => A.locator(".pw-store", { has: A.locator("h3", { hasText: n }) });
    check(/1 low/.test(await card("Half Way Tree").innerText()) && /1 low/.test(await card("Spanish Town").innerText()), "each card shows its low-stock count (charger at HWT, case at Spanish Town)");
    check(/56/.test(await card("Half Way Tree").locator(".pw-s-units").innerText()) && /Marlon invoicing/.test(await card("Half Way Tree").innerText()), "Half Way Tree card: 56 in stock, Marlon invoicing linked");
    check(await A.evaluate(() => document.documentElement.scrollWidth <= 390), "no sideways scrolling on a phone");
    await A.screenshot({ path: path.join(OUT, "power-1-stores.png"), fullPage: true });

    // ── Sales from a checkout and from linked Marlon invoicing show up by themselves ──────────────────────────
    const stApi = (await jsonOf(await req("inv", "/api/conn", { key: st.ownerKey }))).apiKey;
    const sale = await req("inv", "/api/v1/sales", { id: "pos-1", lines: [{ name: "USB-C cable", quantity: 2, price: 7 }] }, { Authorization: `Bearer ${stApi}` });
    check(sale.status === 200, "a checkout sale at Spanish Town: 2 × USB-C cable at $7.00");
    const dev1 = crypto.randomBytes(16).toString("hex");
    await req("marlon", "/api/activate", { key: company.buyer.id, device: dev1 });
    const hcase = await item(hwt.ownerKey, "iPhone 13 case black");
    const ms = await req("marlon", "/api/link/sale", { key: company.buyer.id, device: dev1, invoices: [{ id: "inv-1", number: "1", at: new Date().toISOString(), lines: [{ name: "iPhone 13 case black", qty: 1, productId: hcase.id, price: 15 }] }] });
    check(ms.status === 200, "a Marlon invoice at Half Way Tree: 1 × iPhone 13 case black at $15.00", `HTTP ${ms.status}`);
    await A.evaluate(() => window.__pwLoad());
    await A.waitForFunction(() => document.querySelector("#pw-units")?.textContent === "69", null, { timeout: 15000 }).catch(() => {});
    t = await tot();
    check(t.units === "69" && /Today\s*\$29\.00\s*3 items sold/.test(t.sales) && /This week\s*\$29\.00/.test(t.sales) && /This month\s*\$29\.00/.test(t.sales), "sales show up: today, this week and this month $29.00 (3 items); stock 69", `${t.units} · ${t.sales}`);
    check(/\$15\.00/.test(await card("Half Way Tree").locator(".pw-s-today").innerText()) && /\$14\.00/.test(await card("Spanish Town").locator(".pw-s-today").innerText()), "each store's own sales today: $15.00 and $14.00");

    // ── Move stock: 5 screen protectors from Half Way Tree to Spanish Town (which doesn't have the item) ───────
    await A.click("#pw-move");
    await A.waitForSelector("#mv-pick input");
    await A.fill("#mv-pick input", "screen");
    await A.locator("#mv-pick [data-it]").first().click();
    await A.selectOption("#mv-to", st.id);
    await A.fill("#mv-qty", "50"); await A.click("#mv-go");
    check(/has only 35/.test(await A.textContent("#mv-msg")), "moving more than the store has is refused (Half Way Tree has only 35)");
    await A.fill("#mv-qty", "5"); await A.click("#mv-go");
    await A.waitForSelector("#sheet[hidden]", { state: "attached" });
    const sp1 = await item(hwt.ownerKey, "Screen protector iPhone 14"), sp2 = await item(st.ownerKey, "Screen protector iPhone 14");
    check(sp1.stock === 30 && sp2?.stock === 5, "moved: Half Way Tree 35 → 30, Spanish Town 0 → 5 (both counts changed at once)", `${sp1.stock} / ${sp2?.stock}`);
    check(sp2?.price === 800 && sp2?.cost === 100 && sp2?.barcode === "8900000000014", "the item was made in Spanish Town with its price, cost and barcode");
    check(txt(await A.textContent("#pw-units")) === "69", "the chain total stays 69 (stock only moved)");

    // ── Change a price: all stores, then one store ────────────────────────────────────────────────────────────
    const changePrice = async (store, q, price, all) => {
      await A.click("#pw-price"); await A.waitForSelector("#pr-pick input");
      await A.selectOption("#pr-store", store); await A.waitForSelector("#pr-pick input");
      await A.fill("#pr-pick input", q); await A.locator("#pr-pick [data-it]").first().click();
      await A.fill("#pr-price", price); await A.check(`input[name="pr-all"][value="${all ? "all" : "one"}"]`);
      await A.click("#pr-go"); await A.waitForSelector("#sheet[hidden]", { state: "attached" });
    };
    await changePrice(hwt.id, "20W", "27.50", true);
    check((await item(hwt.ownerKey, "20W charger")).price === 2750 && (await item(st.ownerKey, "20W charger")).price === 2750, "20W charger set to $27.50 in all stores");
    await changePrice(hwt.id, "iPhone 13", "18.00", false);
    check((await item(hwt.ownerKey, "iPhone 13 case black")).price === 1800 && (await item(st.ownerKey, "iPhone 13 case black")).price === 1600, "iPhone 13 case set to $18.00 at Half Way Tree only (Spanish Town keeps $16.00)");

    // ── A manager's entry shows on the dashboard; the boss's move shows on the store link ─────────────────────
    const ctxM = await browser.newContext({ ...PHONE }); const MG = await ctxM.newPage(); watch(MG, "manager");
    await MG.goto(`${I}/?k=${hwt.ownerKey}`);
    await MG.waitForSelector("#q");
    await MG.fill("#q", "Screen protector");
    await MG.waitForFunction(() => /Screen protector iPhone 14/.test(document.querySelector("#il")?.textContent || ""));
    check(/30/.test(await MG.locator("#il .vrow").first().innerText()), "the boss's move shows on Half Way Tree's own store link (30)");
    await MG.fill("#q", "iPhone 13"); await MG.locator("#il .vrow").first().click();
    await MG.fill("#n", "10"); await MG.click("#in");
    await MG.waitForFunction(() => /All saved/.test(document.querySelector("#st")?.textContent || ""), null, { timeout: 15000 });
    await A.evaluate(() => window.__pwLoad());
    await A.waitForFunction(() => document.querySelector("#pw-units")?.textContent === "79", null, { timeout: 15000 }).catch(() => {});
    check(txt(await A.textContent("#pw-units")) === "79", "the manager's stock in (+10) shows on the dashboard: 69 → 79", txt(await A.textContent("#pw-units")));

    // ── Low stock across the chain, Order more ─────────────────────────────────────────────────────────────────
    await A.click("#tab-low"); await A.waitForSelector("#pw-low");
    const lows = (await A.locator("#pw-low .pw-lrow").allInnerTexts()).map(txt);
    check(lows.length === 2 && lows.some((l) => /20W charger/.test(l) && /Half Way Tree/.test(l)) && lows.some((l) => /iPhone 13 case black/.test(l) && /Spanish Town/.test(l)), "low stock: one list across stores, each with its store", lows.join(" | "));
    check(txt(await A.textContent("#pb-low")) === "2", "the Low stock tab shows 2");
    await A.screenshot({ path: path.join(OUT, "power-2-low.png"), fullPage: true });
    await A.locator("#pw-low .pw-lrow", { hasText: "Spanish Town" }).locator("[data-order]").click();
    await A.waitForSelector("#pf", { timeout: 20000 });
    const po = txt(await A.textContent("#view"));
    check(/New purchase order/.test(po) && /iPhone 13 case black/.test(po) && /Spanish Town/.test(txt(await A.textContent("#sname"))), "Order more opens a draft purchase order for that item in Spanish Town", po.slice(0, 120));
    await A.screenshot({ path: path.join(OUT, "power-3-order.png") });

    // ── Open a store: everything the manager can do, as the boss ──────────────────────────────────────────────
    await A.click("#pback"); await A.waitForSelector("#pw-view");
    await A.click("#tab-stores"); await A.waitForSelector(".pw-store");
    await card("Half Way Tree").locator(".pw-store-main").click();
    await A.waitForSelector("#q");
    check(/Boss/.test(await A.textContent("#st")) && (await A.locator("#pback").count()) === 1 && /Half Way Tree/.test(await A.textContent("#sname")), "tapping a store opens it (the store's full app) as Boss, with ‹ Stores back");
    await A.fill("#q", "AirPods"); await A.locator("#il .vrow").first().click();
    await A.fill("#n", "2"); await A.click("#out");
    await A.click("#edit"); await A.fill("#f-low", "5"); await A.click("#ef button.primary");
    const ap = await until(async () => { const x = await item(hwt.ownerKey, "AirPods case"); return x.low === 5 && x.stock === 1 ? x : null; }, 20000) || await item(hwt.ownerKey, "AirPods case");
    await A.click("#sheet .x");
    check(ap.stock === 1 && ap.low === 5, "the boss did a stock out (3 → 1) and set the low-stock level (5) inside the store", JSON.stringify({ stock: ap.stock, low: ap.low }));
    await A.screenshot({ path: path.join(OUT, "power-4-in-store.png") });
    await A.click("#pback"); await A.waitForSelector("#pw-totals");
    check(txt(await A.textContent("#pb-low")) === "3", "back on the dashboard: low stock now 3 (AirPods case added)");

    // ── Activity log ───────────────────────────────────────────────────────────────────────────────────────────
    await A.click("#tab-activity"); await A.waitForSelector("#pw-acts");
    const acts = (await A.locator("#pw-acts .pw-act").allInnerTexts()).map(txt);
    const has = (re) => acts.some((a) => re.test(a));
    check(has(/AirPods case.*Half Way Tree.*Stock out.*Boss \(Power Dashboard\)/), "activity: the boss's stock out, with store, item and who");
    check(has(/iPhone 13 case black.*Half Way Tree.*Stock in.*Manager link/) && has(/^\+10/), "activity: the manager's stock in (+10) by the manager link");
    check(has(/Screen protector.*Spanish Town.*Moved in.*Moved from Half Way Tree.*Boss/) && has(/Screen protector.*Half Way Tree.*Moved out/), "activity: the move, out of one store and into the other");
    check(has(/\$25\.00.*→ \$27\.50.*20W charger.*Price change.*Boss/), "activity: price changes, old → new, by the boss");
    check(has(/iPhone 13 case black.*Half Way Tree.*Sale.*Marlon invoice No\. 1.*Invoicing link · S and S Invoicing/), "activity: the Marlon invoice sale, by the invoicing link (with its name)");
    check(has(/USB-C cable.*Spanish Town.*Sale.*Checkout \(API\)/) && has(/\$14\.00/), "activity: the checkout sale with its money");
    check(has(/Import.*Maker's Console/) || has(/Maker's Console/), "activity: the product imports, by the Maker's Console");
    check(acts.every((a) => /(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+ \w+ · \d+:\d\d/.test(a)), "every row has the date and time");
    await A.screenshot({ path: path.join(OUT, "power-5-activity.png"), fullPage: true });
    await A.selectOption("#ac-kind", "price");
    await A.waitForFunction(() => [...document.querySelectorAll("#pw-acts .pw-act")].every((e) => e.dataset.kind === "price"));
    const prices = (await A.locator("#pw-acts .pw-act").allInnerTexts()).map(txt);
    check(prices.filter((x) => /Boss/.test(x)).length === 3 && prices.filter((x) => /Manager link/.test(x)).length === 12, "filter: Price changes only (the boss's 3, and the 12 prices the managers set up)", `${prices.length} rows`);
    await A.selectOption("#ac-kind", ""); await A.selectOption("#ac-store", st.id);
    await A.waitForFunction(() => [...document.querySelectorAll("#pw-acts .pw-act .pw-tag")].every((e) => /Spanish Town/.test(e.textContent)));
    check(true, "filter: one store's activity only");

    // ── Reports: daily and weekly, chain and store, PDF ────────────────────────────────────────────────────────
    await A.click("#tab-reports"); await A.waitForSelector("#rp-tiles");
    const rp = { sales: txt(await A.textContent("#rp-sales")), sold: txt(await A.textContent("#rp-sold")), in: txt(await A.textContent("#rp-in")), out: txt(await A.textContent("#rp-out")) };
    check(rp.sales === "$29.00" && rp.sold === "3" && rp.in === "87" && rp.out === "7", "daily report, whole chain: sales $29.00, 3 sold, 87 came in (72 imported + 5 moved + 10 stock in), 7 went out (5 moved + 2 stock out)", JSON.stringify(rp));
    check((await A.locator("#rp-stores tbody tr").count()) === 2, "by-store table in the chain report");
    await A.screenshot({ path: path.join(OUT, "power-6-report.png"), fullPage: true });
    const [dl] = await Promise.all([A.waitForEvent("download"), A.click("#rp-pdf")]);
    const pdf = fs.readFileSync(await dl.path());
    check(pdf.slice(0, 5).toString() === "%PDF-" && pdf.length > 20000 && /daily report/i.test(dl.suggestedFilename()), "Download PDF: a real PDF", `${dl.suggestedFilename()} · ${pdf.length} bytes`);
    fs.writeFileSync(path.join(OUT, "power-report.pdf"), pdf);
    await A.selectOption("#rp-store", st.id);
    await A.waitForFunction(() => document.querySelector("#rp-sales")?.textContent === "$14.00", null, { timeout: 10000 }).catch(() => {});
    check(txt(await A.textContent("#rp-sales")) === "$14.00", "daily report for one store (Spanish Town): $14.00");
    await A.click('[data-mode="week"]'); await A.waitForSelector("#rp-tiles");
    await A.waitForFunction(() => document.querySelector("#rp-sales")?.textContent === "$14.00", null, { timeout: 10000 }).catch(() => {});
    check(/–/.test(await A.textContent("#rp-when")) && txt(await A.textContent("#rp-sales")) === "$14.00", "weekly report (Monday to Sunday)", txt(await A.textContent("#rp-when")));
    await A.click("#rp-prev"); await A.waitForFunction(() => document.querySelector("#rp-sales")?.textContent === "$0.00", null, { timeout: 10000 }).catch(() => {});
    check(txt(await A.textContent("#rp-sales")) === "$0.00", "last week: nothing sold yet");

    // ── Manager link off and on from the dashboard ─────────────────────────────────────────────────────────────
    await A.click("#tab-stores"); await A.waitForSelector(".pw-store");
    A.once("dialog", (d) => d.accept());
    await card("Spanish Town").locator(".sw").click();
    await A.waitForFunction(() => /Off ·/.test([...document.querySelectorAll(".pw-store")].find((e) => /Spanish Town/.test(e.textContent))?.querySelector(".pw-mgr small")?.textContent || ""), null, { timeout: 10000 });
    const offOpen = await jsonOf(await req("inv", "/api/open", { key: st.ownerKey }));
    check(offOpen.reason === "off", "manager link switched off: Spanish Town's store link stops", JSON.stringify(offOpen));
    const bossStill = await jsonOf(await req("inv", "/api/open", { key: pk, store: st.id, dev: await A.evaluate(() => localStorage.getItem("marlon-power-dev")) }));
    check(bossStill.ok === true, "…the boss can still open Spanish Town");
    await card("Spanish Town").locator(".sw").click();
    await A.waitForFunction(() => /On ·/.test([...document.querySelectorAll(".pw-store")].find((e) => /Spanish Town/.test(e.textContent))?.querySelector(".pw-mgr small")?.textContent || ""), null, { timeout: 10000 });
    check((await jsonOf(await req("inv", "/api/open", { key: st.ownerKey }))).ok === true, "switched back on: the store link works again");

    // ── Two phones only; Move to a new phone; switch off ───────────────────────────────────────────────────────
    const B = await (await browser.newContext({ ...PHONE })).newPage(); watch(B, "phone B");
    await B.goto(PL); await B.waitForSelector("#pw-totals");
    check(true, "a second phone opens the Power Dashboard");
    const C = await (await browser.newContext({ ...PHONE })).newPage();
    await C.goto(PL); await C.waitForSelector(".gate");
    check(/already open on 2 phones/.test(await C.textContent(".gate")), "a third phone is refused (locked to 2 phones)", txt(await C.textContent(".gate")));
    await con.reload(); await con.waitForSelector("#power-move");
    check(/Phones \(2 of 2\)/.test(await con.textContent('[data-kind="power"]')), "the console shows 2 of 2 phones");
    con.once("dialog", (d) => d.accept());
    await con.click("#power-move");
    await con.waitForFunction(() => /new phone/.test(document.querySelector(".inv-msg")?.textContent || ""));
    await C.reload(); await C.waitForSelector("#pw-totals", { timeout: 15000 }).then(() => check(true, "Move to a new phone: the new phone opens it"), () => check(false, "Move to a new phone: the new phone opens it"));
    await A.reload(); await A.waitForSelector(".gate");
    check(/moved to a new phone/.test(await A.textContent(".gate")), "…and the old phone is told it was moved", txt(await A.textContent(".gate")));
    con.once("dialog", (d) => d.accept());
    await con.locator("#power-on").evaluate((e) => e.click());
    await con.waitForFunction(() => /Switched off/.test(document.querySelector(".inv-msg")?.textContent || ""));
    await C.reload(); await C.waitForSelector(".gate");
    check(/switched off/.test(await C.textContent(".gate")), "switched off in the console: the dashboard stops");
    await con.locator("#power-on").evaluate((e) => e.click()); await con.waitForFunction(() => /Switched on/.test(document.querySelector(".inv-msg")?.textContent || ""));

    // ── A store loaded later and attached shows straight away ─────────────────────────────────────────────────
    const later = (await inv("create", { name: "May Pen (test)" })).store;
    await inv("set", { id: later.id, paid: true }); await inv("import", { id: later.id, text: "Phone stand 7" });
    await con.reload(); await con.waitForSelector("#power-attach-store");
    await con.selectOption("#power-attach-store", later.id); await con.click("#power-attach");
    await con.waitForFunction(() => /attached/.test(document.querySelector(".inv-msg")?.textContent || ""));
    await C.reload(); await C.waitForSelector("#pw-totals");
    check((await C.locator(".pw-store h3").allTextContents()).includes("May Pen (test)") && txt(await C.textContent("#pw-units")) === "84", "a store attached later shows on the dashboard straight away (stock 77 + 7 = 84)", txt(await C.textContent("#pw-units")));
    await con.click('.con-file-back'); await con.waitForSelector('[data-list="power"] .con-row');
    check(/S and S/.test(await con.textContent('[data-list="power"]')) && /3 stores/.test(await con.textContent('[data-list="power"]')), "the Inventory tab lists the Power Dashboard (3 stores)");
    await con.screenshot({ path: path.join(OUT, "power-console-tab.png"), fullPage: true });

    // ── Wrong links ───────────────────────────────────────────────────────────────────────────────────────────
    check((await req("inv", "/api/power/overview", { k: "0".repeat(32), dev: "x".repeat(32) })).status === 403, "a wrong Power Dashboard link is refused");
    check((await req("inv", "/api/sync", { key: pk, store: "f".repeat(32), dev: "x".repeat(32), cursor: 0, ops: [] })).status === 403, "the Power Dashboard link can't open a store outside the chain");
    check(errors.length === 0, "no page errors", errors.join(" | "));
  } finally {
    await browser.close();
    dev.kill("SIGTERM");
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll Power Dashboard checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });

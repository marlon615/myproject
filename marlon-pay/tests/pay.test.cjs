/**
 * Marlon Pay, end to end: the real Marlon Pay Worker and the real Marlon Worker (for the maker's console and the
 * Marlon invoice page), both under `wrangler dev` with fresh local storage, and the app at phone size.
 * Covers the two links per store (boss: Dashboard + Records behind the PIN; store pay link: the Pay screen only, on one
 * device), the A to Z supplier list (fast with 3,500 suppliers), paying + signing, locked records, offline saving and
 * sync, correction notes, the dashboard and exports, privacy between stores, encryption at rest, the console section
 * (both links, pay link off, new pay link), and the hand-off from a Marlon invoice.   Usage: node tests/pay.test.cjs
 */
const { chromium } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os"), crypto = require("crypto");

const ROOT = path.join(__dirname, ".."), APP = path.join(ROOT, "..", "marlon-app"), OUT = path.join(__dirname, "output");
const WRANGLER = path.join(ROOT, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
const PAY = "http://localhost:8871", MARLON = "http://localhost:8872";
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const post = (base, p, body, token) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();

function startDev(cwd, port, inspector, vars, stateDir) {
  const log = [];
  const child = spawn(WRANGLER, ["dev", "--port", String(port), "--inspector-port", String(inspector), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn",
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => log.push(String(d))); child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => { for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://localhost:${port}/`)).status) return; } catch {} await new Promise((r) => setTimeout(r, 500)); } throw new Error(`wrangler dev (${cwd}) didn't start:\n${log.join("")}`); })();
  return { ready, log, stop: () => new Promise((ok) => { child.once("exit", ok); child.kill("SIGTERM"); setTimeout(() => { child.kill("SIGKILL"); ok(); }, 5000); }) };
}
async function sign(page) {
  const c = page.locator("#sign-canvas");
  await c.scrollIntoViewIfNeeded();
  const b = await c.boundingBox();
  await page.mouse.move(b.x + 40, b.y + b.height * 0.6); await page.mouse.down();
  for (let i = 1; i <= 18; i++) await page.mouse.move(b.x + 40 + i * 14, b.y + b.height * 0.6 - Math.sin(i / 2) * 30);
  await page.mouse.up();
}
async function pin(page, digits) { for (const d of digits) await page.click(`.pin-key[data-d="${d}"]`); }
async function unlock(page, digits = "1357") {
  await page.waitForSelector("#pin-title, #od-today, #rec-list, .rec-card", { timeout: 8000 });
  if (await page.locator("#pin-title").count()) { await pin(page, digits); await page.waitForSelector("#pin-title", { state: "detached", timeout: 8000 }); }
}
const dbAll = (page, store) => page.evaluate(async (s) => (await import("/js/db.js"))[s].all(), store);
async function choose(page, supplier) {
  await page.goto(`${PAY}/#/`);
  await page.waitForSelector(".sup-row");
  await page.locator(".sup-row", { hasText: supplier }).first().click();
  await page.waitForSelector(".sup-row.is-on");
}
async function pay(page, supplier, invoice, amount, method = "cash", chequeNo = "") {
  await choose(page, supplier);
  await page.click("#sup-pay");
  await page.waitForSelector("#pf-invoice");
  await page.fill("#pf-invoice", invoice);
  await page.click(`#pf-method-${method}`);
  if (method === "cheque") await page.fill("#pf-cheque", chequeNo);
  await page.fill("#pf-amount", amount);
  await page.click("#pf-next");
  await page.waitForSelector("#sign-canvas");
  if (method === "cheque") check(new RegExp(`received this payment by cheque no\\. ${chequeNo} for invoice ${invoice}`).test(await page.textContent(".sign-what")), `the supplier signs for a payment by cheque no. ${chequeNo}`, await page.textContent(".sign-what"));
  await sign(page);
  await page.waitForFunction(() => !document.getElementById("sign-done").disabled);
  await page.click("#sign-done");
  await page.waitForSelector(".rec-card");
}
const consoleStores = async (token) => (await (await fetch(`${MARLON}/api/console/pay`, { headers: { Authorization: `Bearer ${token}` } })).json()).stores;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const dir of [ROOT, APP]) check(spawnSync(process.execPath, [path.join(dir, "scripts", dir === ROOT ? "build.cjs" : "build-worker.cjs")], { cwd: dir }).status === 0, `${path.basename(dir)} builds`);
  const payState = fs.mkdtempSync(path.join(os.tmpdir(), "pay-")), appState = fs.mkdtempSync(path.join(os.tmpdir(), "payapp-"));
  const payDev = startDev(ROOT, 8871, 9371, { ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64") }, payState);
  await payDev.ready;
  const appDev = startDev(APP, 8872, 9372, { PAY_ORIGIN: PAY }, appState);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
  try {
    await appDev.ready;
    // ── The maker's console creates a store: exactly two links ──────────────────────────────────────────────────
    const token = (await (await post(MARLON, "/api/console/claim", { passcode: "pay-test-passcode" })).json()).token;
    const made = await (await post(MARLON, "/api/console/pay", { name: "Hill Top Grocery" }, token)).json();
    check(made.connected && made.store.name === "Hill Top Grocery" && made.store.ownerLink.startsWith(`${PAY}/?k=`) && made.store.payLink.startsWith(`${PAY}/?k=`) && made.store.ownerLink !== made.store.payLink && made.store.paid === false,
      "the maker's console creates a store with exactly two links, a boss link and a store pay link (unpaid to start)");
    check(!("places" in made.store) && !("staffNamed" in made.store), "there are no staff places any more");
    const ownerLink = made.store.ownerLink, storeId = made.store.id;
    let payLink = made.store.payLink;
    const other = (await (await post(MARLON, "/api/console/pay", { name: "Corner Shop" }, token)).json()).store;
    // Unpaid stores are blocked, with a message to contact us.
    const blockedTry = await post(PAY, "/api/activate", { key: ownerLink.split("k=")[1], device: "f".repeat(32) });
    const blockedMsg = (await blockedTry.json()).error || "";
    check(blockedTry.status === 403 && /isn't active for this store yet/.test(blockedMsg) && /contact us at marlonapp\.sales@gmail\.com/.test(blockedMsg), "an unpaid store is blocked, telling the owner to contact us (marlonapp.sales@gmail.com)", blockedMsg.slice(0, 90));
    check((await post(PAY, "/api/activate", { key: payLink.split("k=")[1], device: "f".repeat(32) })).status === 403, "…the store pay link too");
    const uctx = await browser.newContext({ ...PHONE });
    const U = await uctx.newPage();
    await U.goto(ownerLink);
    await U.waitForFunction(() => /can't be used here/.test(document.querySelector(".gate h1")?.textContent || ""));
    check(/contact us at marlonapp\.sales@gmail\.com/.test(await U.textContent(".gate")), "…and the app shows that message on the phone");
    await uctx.close();
    for (const id of [storeId, other.id]) await post(MARLON, "/api/console/pay/set", { id, paid: true }, token);
    check((await consoleStores(token)).find((x) => x.id === storeId).paid, "the maker marks the store paid in the console");
    // The public demo is switched off (no DEMO_ENABLED here, as on the live Worker).
    const demoLink = await fetch(`${PAY}/demo/owner`, { redirect: "manual" }), demoKey = await post(PAY, "/api/activate", { key: "de30de30de30de30de30de30de30de30", device: "e".repeat(32) });
    check(demoLink.status === 404 && demoKey.status === 403 && (await demoKey.json()).reason === "unknown", "with the demo switched off, its links lead nowhere and its keys are unknown", `${demoLink.status} / ${demoKey.status}`);
    for (const p of ["/api/staff", "/api/staff/add"]) check((await post(PAY, p, { key: ownerLink.split("k=")[1], device: "e".repeat(32) })).status === 404, `the old staff API is gone (${p})`);

    // ── The store pay link: the Pay screen only, on one company device ────────────────────────────────────────
    const payTexts = [];
    const grab = async (pg) => payTexts.push(await pg.evaluate(() => document.body.innerText));
    const pctx = await browser.newContext({ ...PHONE });
    await pctx.addInitScript((pay) => { try { localStorage.setItem("marlon.payOrigin", pay); } catch {} }, PAY);
    const P = await pctx.newPage(); watch(P, "pay device");
    await P.goto(payLink);
    // The Marlon Pay terms: nothing opens until the store owner accepts them on the boss link.
    await P.waitForSelector("#terms-check, #sup-add");
    check(await P.locator("#terms-check").count() === 1 && await P.locator("#sup-add").count() === 0 && /store owner needs to accept the Marlon Pay terms/.test(await P.textContent(".gate")),
      "the store pay link is blocked (“Waiting for the store owner”) until the store has accepted the Marlon Pay terms");
    await grab(P);
    const octx = await browser.newContext({ ...PHONE, acceptDownloads: true });
    await octx.addInitScript((pay) => { try { localStorage.setItem("marlon.payOrigin", pay); } catch {} }, PAY);
    const O = await octx.newPage(); watch(O, "boss");
    await O.goto(ownerLink);
    await O.waitForSelector("#terms-agree");
    await O.waitForFunction(() => !document.querySelector(".terms-loading"));
    check(await O.locator("#pin-title, #od-today").count() === 0 && /Each store gets two links/.test(await O.textContent(".terms-box")) && await O.isDisabled("#terms-agree"),
      "the boss link shows the Marlon Pay terms first (nothing else opens); “I agree” waits for the tick");
    await O.screenshot({ path: path.join(OUT, "pay-0b-terms.png") });
    await O.check("#terms-tick"); await O.click("#terms-agree");
    await O.waitForSelector("#pin-title");
    check((await consoleStores(token)).find((x) => x.id === storeId).termsAt, "after “I agree”, the date is saved for the store, and the owner goes on to choose a PIN");
    await P.click("#terms-check");
    await P.waitForSelector("#sup-add");
    check(true, "the pay device opens once the store has agreed (“Check again”)");
    check(/Hill Top Grocery/.test(await P.textContent(".brand")) && new URL(P.url()).search === "", "the store pay link opens the Pay screen for the store (the link leaves the address bar)");
    check(await P.locator("nav, #nav-owner, #nav-records, #nav-staff, #nav-pay").count() === 0, "…with no tabs: no Dashboard, no Records, no Staff");
    await grab(P);
    for (const hash of ["#/records", "#/owner", "#/staff", "#/record/x"]) {
      await P.goto(`${PAY}/${hash}`); await P.waitForSelector("#sup-add");
      check(await P.locator("#od-today, #rec-list, #pin-title").count() === 0, `the pay device can't open ${hash}: it stays on the Pay screen`);
    }
    const p2 = await (await browser.newContext({ ...PHONE })).newPage();
    await p2.goto(payLink);
    await p2.waitForFunction(() => { const t = document.querySelector(".gate h1")?.textContent || ""; return t && !/Setting up|Marlon Pay$/.test(t); });
    check(/can't be used here/.test(await p2.textContent(".gate h1")) && /already open on another device/.test(await p2.textContent(".gate")) && /Safari and a Home Screen icon count as two devices/.test(await p2.textContent(".gate")), "a second device opening the store pay link is turned away");

    // Suppliers: add (small button), no duplicates, A to Z, edit, archive.
    for (const [n, ph] of [["Island Fresh Distributors", "+1 876 555 0101"], ["Bay Foods", ""], ["Coastline Juices", "876 555 0199"], ["Zeta Wholesale", ""], ["Ébène Traders", ""], ["7 Star Meats", ""]]) {
      await P.click("#sup-add"); await P.fill("#sf-name", n); await P.fill("#sf-phone", ph); await P.click("#sf-save"); await P.waitForSelector("#sup-add");
    }
    await grab(P);
    const names = await P.locator(".sup-row .sup-name").allTextContents();
    check(JSON.stringify(names) === JSON.stringify(["7 Star Meats", "Bay Foods", "Coastline Juices", "Ébène Traders", "Island Fresh Distributors", "Zeta Wholesale"]), "the supplier list is compact rows in A to Z order (accents sorted with their letter)", JSON.stringify(names));
    const rowH = await P.locator(".sup-row").first().evaluate((e) => e.getBoundingClientRect().height);
    check(rowH <= 60, "rows are compact (one line each)", `${rowH}px`);
    const addH = await P.locator("#sup-add").evaluate((e) => e.getBoundingClientRect().height);
    const listH = await P.locator("#sup-list").evaluate((e) => e.getBoundingClientRect().height);
    check(addH <= 44 && listH >= 844 * 0.45, "“Add a supplier” is small and the list gets most of the screen", `add ${addH}px, list ${listH}px of 844`);
    await P.click("#sup-add"); await P.fill("#sf-name", "bay foods"); await P.click("#sf-save");
    await P.waitForSelector(".error:not([hidden])");
    check(/already have a supplier called Bay Foods/.test(await P.textContent(".error")), "the same supplier can't be added twice");
    await grab(P);
    await choose(P, "Bay Foods");
    check((await P.textContent(".sup-row.is-on")).includes("Bay Foods") && /Pay Bay Foods/.test(await P.textContent("#sup-pay")) && await P.locator(".sup-row.is-on").count() === 1, "tapping a supplier highlights it, and the Pay button names it");
    await P.screenshot({ path: path.join(OUT, "pay-2-suppliers.png") });
    await P.click("#sup-edit");
    await P.fill("#sf-notes", "Delivers Tuesdays"); await P.fill("#sf-phone", "+1 876 555 0177"); await P.click("#sf-save"); await P.waitForSelector("#sup-add");
    check(/\+1 876 555 0177/.test(await P.textContent(".sup-row:has-text('Bay Foods')")) && (await P.textContent(".sup-row.is-on")).includes("Bay Foods"), "a supplier can be edited (and stays highlighted after)");
    await choose(P, "Coastline Juices");
    await P.click("#sup-edit"); await P.click("#sf-archive"); await P.click("#confirm-yes"); await P.waitForSelector("#sup-add");
    check(await P.locator(".sup-row", { hasText: "Coastline Juices" }).count() === 0 && await P.locator("#sup-archived").count() === 1 && await P.locator('.az-btn[data-l="C"]').isDisabled(), "archiving a supplier takes them out of the list (the letter C greys out; records are kept)");
    // The A to Z letter bar.
    await P.click('.az-btn[data-l="Z"]');
    check(JSON.stringify(await P.locator(".sup-row .sup-name").allTextContents()) === '["Zeta Wholesale"]' && /1 supplier starting with Z/.test(await P.textContent("#sup-count")), "tapping Z shows only suppliers starting with Z");
    await P.click('.az-btn[data-l="E"]');
    check(JSON.stringify(await P.locator(".sup-row .sup-name").allTextContents()) === '["Ébène Traders"]', "É counts as E");
    await P.click('.az-btn[data-l="#"]');
    check(JSON.stringify(await P.locator(".sup-row .sup-name").allTextContents()) === '["7 Star Meats"]', "names starting with a number are under #");
    await P.fill("#sup-search", "island");
    check(await P.locator(".sup-row").count() === 1 && await P.locator(".az-btn.az-all.is-on").count() === 1, "search finds a supplier by name (and goes back to All letters)");
    await P.fill("#sup-search", "0101");
    check(await P.locator(".sup-row").count() === 1, "search finds a supplier by phone number");
    await P.click('.az-btn[data-l="B"]');
    check(await P.inputValue("#sup-search") === "" && JSON.stringify(await P.locator(".sup-row .sup-name").allTextContents()) === '["Bay Foods"]', "tapping a letter clears the search");
    await P.click(".az-btn.az-all");
    await P.evaluate(() => window.__paySync());

    // ── Paying a supplier: details, signature, Done ────────────────────────────────────────────────────────────
    await choose(P, "Island Fresh");
    await P.click("#sup-pay");
    await P.waitForSelector("#pf-date");
    check(await P.inputValue("#pf-date") === today, "the date starts as today");
    await P.click("#pf-next");
    check(/invoice number/.test(await P.textContent(".pf-error")), "it asks for the invoice number");
    await P.fill("#pf-invoice", "INV-101"); await P.click("#pf-next");
    check(/Tap Cash or Cheque/.test(await P.textContent(".pf-error")) && await P.getAttribute("#pf-method-cash", "aria-checked") === "false" && await P.getAttribute("#pf-method-cheque", "aria-checked") === "false",
      "nothing is pre-chosen: it asks the store to tap Cash or Cheque");
    check(await P.locator("#pf-cheque").isHidden(), "the cheque number box only shows for cheques");
    await P.click("#pf-method-cheque");
    check(await P.locator("#pf-cheque").isVisible() && /Amount of the cheque/.test(await P.textContent("form")), "tapping Cheque shows the cheque number box");
    await P.screenshot({ path: path.join(OUT, "pay-2b-cheque.png") });
    await P.click("#pf-next");
    check(/cheque number/.test(await P.textContent(".pf-error")), "a cheque needs its cheque number, like the invoice number");
    await P.click("#pf-method-cash");
    check(await P.locator("#pf-cheque").isHidden() && await P.getAttribute("#pf-method-cash", "aria-checked") === "true" && /Amount paid in cash/.test(await P.textContent("form")), "tapping Cash hides the cheque box");
    await P.fill("#pf-amount", "abc"); await P.click("#pf-next");
    check(/amount paid/.test(await P.textContent(".pf-error")), "and a real amount");
    await grab(P);
    await P.fill("#pf-amount", "1,250.50"); await P.click("#pf-next");
    await P.waitForSelector("#sign-canvas");
    check(/\$1,250\.50/.test(await P.textContent(".sign-screen h1")) && /I, Island Fresh Distributors, received this cash payment for invoice INV-101/.test(await P.textContent(".sign-what")) && await P.locator("#sign-done").isDisabled(),
      "the signing screen shows the amount and what the supplier is signing for; Done waits for a signature");
    await sign(P);
    await grab(P);
    await P.screenshot({ path: path.join(OUT, "pay-3-signing.png") });
    await P.click("#sign-done");
    await P.waitForSelector(".rec-card");
    check(/Saved and locked/.test(await P.textContent("main h1")) && await P.locator(".rec-sig img").count() === 1 && /Locked/.test(await P.textContent(".rec-lock")) && /Store pay device/.test(await P.textContent(".rec-card")) && await P.textContent(".rec-method") === "Cash",
      "Done saves a locked record with the signature (paid on the store pay device, paid with cash)");
    check(await P.locator(".rec-card button, main button:has-text('Delete'), main button:has-text('Edit')").count() === 0, "a record has no Edit or Delete button");
    await grab(P);
    await P.screenshot({ path: path.join(OUT, "pay-4-saved.png") });
    await P.evaluate(() => window.__paySync());
    let pRecs = await dbAll(P, "payouts");
    check(pRecs.length === 1 && pRecs[0].synced === true && pRecs[0].amountCents === 125050, "with signal, the payment goes to the boss straight away");

    // ── Offline: saved on the device, sent when the signal is back ─────────────────────────────────────────────
    await pctx.setOffline(true);
    await pay(P, "Bay Foods", "B-77", "300", "cheque", "004512");
    check(/Saved on this device/.test(await P.textContent("main")), "offline: Done still saves the payment on the device");
    check(await P.textContent(".rec-method") === "Cheque no. 004512", "a cheque payment's receipt shows “Cheque no. 004512”");
    await P.screenshot({ path: path.join(OUT, "pay-4b-cheque-receipt.png"), fullPage: true });
    await P.reload();
    await P.waitForSelector("#sync-pill");
    check(/1 waiting to send/.test(await P.textContent("#sync-pill")), "offline: after reloading the app, it's still there, waiting to send", await P.textContent("#sync-pill"));
    await grab(P);
    await pctx.setOffline(false);
    await P.evaluate(() => window.__paySync());
    pRecs = await dbAll(P, "payouts");
    check(pRecs.length === 2 && pRecs.every((p) => p.synced), "back online: it sends itself, nothing lost");
    check(pRecs.find((p) => p.invoiceNo === "B-77")?.method === "cheque" && pRecs.find((p) => p.invoiceNo === "B-77")?.chequeNo === "004512" && pRecs.find((p) => p.invoiceNo === "INV-101")?.method === "cash",
      "each record keeps how it was paid (cash, or cheque with its number)");

    // ── Locked: no way to change or delete a signed record ─────────────────────────────────────────────────────
    const first = pRecs.find((p) => p.invoiceNo === "INV-101");
    const recreate = await P.evaluate(async (p) => { try { await (await import("/js/db.js")).payouts.create(p); return "saved"; } catch (e) { return e.message; } }, first);
    check(/already saved and locked/.test(recreate), "on the device, a signed record can't be saved over", recreate);
    const pLic = await P.evaluate(async () => (await import("/js/db.js")).meta.get("license"));
    check(pLic.role === "pay", "the pay device's link is the store pay link (role: pay)", pLic.role);
    const forged = await (await post(PAY, "/api/sync", { key: pLic.key, device: pLic.device, cursor: 0, suppliers: [], notes: [], payouts: [{ ...first, amountCents: 1000, synced: undefined }] })).json();
    check(forged.rejected.payouts[0]?.reason === "locked" && forged.stored.payouts.length === 0, "the server refuses a changed copy of a signed record ($1,250.50 → $10)");
    check(forged.changes.payouts.length === 0 && forged.changes.suppliers.length === 6, "the pay device gets the suppliers back, never the store's records");
    check((await post(PAY, "/api/payouts/delete", { key: pLic.key, device: pLic.device, id: first.id })).status === 404, "and the server has no way to delete one");
    const chequeRec = pRecs.find((p) => p.invoiceNo === "B-77");
    const swapped = await (await post(PAY, "/api/sync", { key: pLic.key, device: pLic.device, cursor: 0, suppliers: [], notes: [], payouts: [{ ...chequeRec, chequeNo: "999999", synced: undefined }] })).json();
    const toCash = await (await post(PAY, "/api/sync", { key: pLic.key, device: pLic.device, cursor: 0, suppliers: [], notes: [], payouts: [{ ...chequeRec, method: "cash", chequeNo: "", synced: undefined }] })).json();
    check(swapped.rejected.payouts[0]?.reason === "locked" && toCash.rejected.payouts[0]?.reason === "locked", "the server refuses a signed cheque record with a changed cheque number, or switched to cash");
    const noNumber = await (await post(PAY, "/api/sync", { key: pLic.key, device: pLic.device, cursor: 0, suppliers: [], notes: [], payouts: [{ ...chequeRec, id: "po_nonumber1", chequeNo: "", synced: undefined }] })).json();
    check(noNumber.rejected.payouts[0]?.reason === "invalid", "and refuses a cheque record without a cheque number");

    // ── The boss link: Dashboard and Records only, behind the PIN ─────────────────────────────────────────────
    await O.goto(ownerLink);
    await O.waitForSelector("#pin-title");
    check(/Choose an owner PIN/.test(await O.textContent("#pin-title")), "the boss link opens straight to choosing the owner PIN");
    check(await O.locator("#nav-owner").count() === 1 && await O.locator("#nav-records").count() === 1 && await O.locator("#nav-pay, #nav-staff, #sup-add, #sup-list").count() === 0, "the boss link has only Dashboard and Records: no Pay and no Staff tabs");
    await pin(O, "1357"); await O.click("#pin-ok");
    await O.waitForFunction(() => /Enter the same PIN again/.test(document.getElementById("pin-title")?.textContent || ""));
    await pin(O, "1357"); await O.click("#pin-ok");
    await O.waitForSelector("#od-today");
    for (const hash of ["#/", "#/supplier/new", "#/pay/x", "#/staff"]) {
      await O.goto(`${PAY}/${hash}`); await O.waitForSelector("#od-today");
      check(await O.locator("#sup-add, #pf-invoice, #sf-name, #st-name").count() === 0, `the boss device can't open the Pay screen (${hash} shows the Dashboard)`);
    }
    await O.evaluate(() => window.__paySync());
    await O.click("#nav-owner"); await O.waitForSelector("#od-today");
    // Lock, a wrong PIN, then the right one.
    await O.click("#od-lock");
    await O.waitForSelector("#pin-title");
    await pin(O, "0000");
    await O.waitForFunction(() => /isn't right\. 4 more tries/.test(document.getElementById("pin-msg")?.textContent || ""));
    check(await O.locator("#od-today").count() === 0, "after Lock, the dashboard needs the PIN again; a wrong PIN is refused (4 more tries before a wait)");
    await O.screenshot({ path: path.join(OUT, "pay-5a-pin.png") });
    await pin(O, "1357");
    await O.waitForSelector("#od-today");
    check(true, "the right PIN opens the dashboard");
    const tiles = { today: await O.textContent("#od-today strong"), week: await O.textContent("#od-week strong"), month: await O.textContent("#od-month strong") };
    check(tiles.today === "$1,550.50" && tiles.week === "$1,550.50" && tiles.month === "$1,550.50", "every payment from the pay device is on the boss's dashboard: today, this week, this month ($1,250.50 + $300)", JSON.stringify(tiles));
    const bySup = (await O.locator("#od-by-supplier tbody tr").allTextContents()).map((t) => t.replace(/\s+/g, " "));
    check(bySup[0] === "Island Fresh Distributors1$1,250.50" && bySup[1] === "Bay Foods1$300.00", "totals by supplier", JSON.stringify(bySup));
    check(await O.locator("#od-by-staff").count() === 0 && !/staff/i.test(await O.textContent("#owner")), "no staff totals and no mention of staff on the dashboard");
    await O.fill("#od-from", "2020-01-01"); await O.locator("#od-from").dispatchEvent("change");
    await O.waitForFunction(() => /1 Jan 2020/.test(document.getElementById("od-range-total")?.textContent || ""));
    await O.fill("#od-to", "2020-12-31"); await O.locator("#od-to").dispatchEvent("change");
    await O.waitForFunction(() => /0 payments/.test(document.getElementById("od-range-total")?.textContent || ""), null, { timeout: 5000 }).catch(() => {});
    check(/\$0\.00 paid in 0 payments/.test(await O.textContent("#od-range-total")), "any date range: dates with no payments show $0.00", await O.textContent("#od-range-total"));
    await O.fill("#od-to", today); await O.locator("#od-to").dispatchEvent("change");
    await O.waitForTimeout(300);
    await O.fill("#od-from", today); await O.locator("#od-from").dispatchEvent("change");
    await O.waitForFunction(() => /2 payments/.test(document.getElementById("od-range-total")?.textContent || ""), null, { timeout: 5000 }).catch(() => {});
    check(/\$1,550\.50 paid in 2 payments/.test(await O.textContent("#od-range-total")), "any date range: today = $1,550.50 in 2 payments");
    await O.screenshot({ path: path.join(OUT, "pay-5-dashboard.png"), fullPage: true });
    await O.fill("#od-search", "INV-101");
    check(await O.locator("#od-results .rec-row").count() === 1, "search by invoice number");
    await O.fill("#od-search", "004512");
    check(await O.locator("#od-results .rec-row").count() === 1 && /Cheque no\. 004512/.test(await O.textContent("#od-results")), "search by cheque number; the list shows how each payment was made");
    check(/\$1,250\.50 cash · \$300\.00 by cheque/.test(await O.textContent("#od-range-total")), "the date range total splits cash and cheque", await O.textContent("#od-range-total"));
    await O.fill("#od-search", "bay");
    check(await O.locator("#od-results .rec-row").count() === 1, "search by supplier");
    await O.fill("#od-search", today);
    check(await O.locator("#od-results .rec-row").count() === 2, "search by date");
    await O.click("#nav-records"); await O.waitForSelector("#rec-list .rec-row");
    check(await O.locator("#rec-list .rec-row").count() === 2 && /All records/.test(await O.textContent("main h1")), "Records lists every payment for the boss");
    await O.fill("#rec-search", "INV-101");
    await O.click("#rec-list .rec-row");
    await O.waitForSelector(".rec-sig img");
    check((await O.getAttribute(".rec-sig img", "src")).startsWith("data:image/png;base64,"), "the boss opens a record made on the pay device and sees its signature (decrypted from the store's server copy)");
    await O.fill("#note-text", "Supplier says the invoice number is INV-110.");
    await O.click("#note-add"); await O.click("#confirm-yes");
    await O.waitForSelector(".rec-note");
    await O.evaluate(() => window.__paySync());
    check(/INV-110/.test(await O.textContent(".rec-note")) && /1,250\.50/.test(await O.textContent(".rec-amt")), "the boss adds a dated correction note; the record itself is unchanged");
    await O.screenshot({ path: path.join(OUT, "pay-6-record-note.png"), fullPage: true });
    const payNote = await (await post(PAY, "/api/sync", { key: pLic.key, device: pLic.device, cursor: 0, suppliers: [], payouts: [], notes: [{ id: "nt_pay1", payoutId: first.id, text: "note" }] })).json();
    check(payNote.rejected.notes[0]?.reason === "owner", "the pay device can't add correction notes (boss only)");

    // ── Exports for the accountant ────────────────────────────────────────────────────────────────────────────
    await O.click("#nav-owner"); await O.waitForSelector("#od-csv");
    const [csvDl] = await Promise.all([O.waitForEvent("download"), O.click("#od-csv")]);
    const csv = fs.readFileSync(await csvDl.path(), "utf8");
    check(/Hill Top Grocery — paid out \(cash and cheque\)/.test(csv) && /Invoice number,Amount paid,Paid with,Cheque number,Paid by/.test(csv) && /,Island Fresh Distributors,INV-101,1250\.50,Cash,,Store pay device,/.test(csv) && /,B-77,300\.00,Cheque,004512,/.test(csv) && /INV-110/.test(csv) && /Total,,,,1550\.50/.test(csv), "Download CSV: every payment with supplier, invoice, amount, correction notes and the total", csvDl.suggestedFilename());
    const [pdfDl] = await Promise.all([O.waitForEvent("download"), O.click("#od-pdf")]);
    const pdf = fs.readFileSync(await pdfDl.path());
    check(pdf.subarray(0, 5).toString() === "%PDF-" && /\/Count 1/.test(pdf.toString("latin1")) && pdf.length > 50000, "Download PDF: a PDF of the payments with their signatures", `${pdf.length} bytes`);
    const many = await O.evaluate(async () => { const { pagesToPdfBlob } = await import("/js/pdf.js"); const c = () => { const x = document.createElement("canvas"); x.width = 200; x.height = 260; return x; }; return new TextDecoder("latin1").decode(await (await pagesToPdfBlob([c(), c(), c()])).arrayBuffer()).match(/\/Count (\d+)/)[1]; });
    check(many === "3", "long reports run over several pages", many);

    // Forgot PIN: type RESET, choose a new one; records untouched.
    await O.click("#od-lock"); await O.waitForSelector("#pin-forgot");
    await O.click("#pin-forgot"); await O.fill("#pin-reset-text", "reset"); await O.click("#pin-reset-go");
    await O.waitForFunction(() => /Choose a new PIN/.test(document.getElementById("pin-title")?.textContent || ""));
    await pin(O, "2468"); await O.click("#pin-ok");
    await O.waitForFunction(() => /Enter the new PIN again/.test(document.getElementById("pin-title")?.textContent || ""));
    await pin(O, "2468"); await O.click("#pin-ok");
    await O.waitForSelector("#od-today");
    check(/Owner PIN last reset on/.test(await O.textContent("#od-pin-reset")) && (await O.textContent("#od-today strong")) === "$1,550.50", "Forgot PIN: type RESET, choose a new PIN; the dashboard says when it was reset and the records are untouched");

    // ── Encryption at rest and privacy between stores ──────────────────────────────────────────────────────────
    const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } }; walk(payState);
    check(files.length > 0 && !files.some((f) => fs.readFileSync(f).includes("iVBORw0KGgo")), "signatures are stored encrypted (no signature picture readable in the server's storage files)", `${files.length} files searched`);
    const otherLic = { key: other.ownerLink.split("k=")[1], device: "c".repeat(32) };
    await post(PAY, "/api/activate", otherLic);
    check((await post(PAY, "/api/terms/agree", otherLic)).status === 200, "(the other store's owner accepts its terms)");
    check((await post(PAY, "/api/terms/agree", { key: pLic.key, device: pLic.device })).status === 403, "the pay device can't accept the terms for the store (the owner does, on the boss link)");
    const otherSync = await (await post(PAY, "/api/sync", { ...otherLic, cursor: 0, suppliers: [], payouts: [], notes: [] })).json();
    const otherSig = await (await post(PAY, "/api/signatures", { ...otherLic, ids: [first.id] })).json();
    check(otherSync.changes.suppliers.length === 0 && otherSync.changes.payouts.length === 0 && Object.keys(otherSig.signatures).length === 0, "each store's data is private: another store sees none of its suppliers, records or signatures");
    check((await post(PAY, "/api/signatures", { key: pLic.key, device: pLic.device, ids: [first.id] })).status === 403, "the pay device can't download signatures (boss only)");
    // Records from an older app version (no Cash/Cheque choice) are cash and keep matching their locked copy (on a separate test store, so Hill Top's totals stay as they are).
    const legacyStore = (await (await post(MARLON, "/api/console/pay", { name: "Legacy Check" }, token)).json()).store;
    await post(MARLON, "/api/console/pay/set", { id: legacyStore.id, paid: true }, token);
    const legacyOwner = { key: legacyStore.ownerLink.split("k=")[1], device: "e".repeat(32) };
    await post(PAY, "/api/activate", legacyOwner); await post(PAY, "/api/terms/agree", legacyOwner);
    const otherPay = { key: legacyStore.payLink.split("k=")[1], device: "d".repeat(32) };
    await post(PAY, "/api/activate", otherPay);
    const { method: _m, chequeNo: _c, synced: _s, ...oldStyle } = { ...first, id: "po_oldstyle1" };
    const old1 = await (await post(PAY, "/api/sync", { ...otherPay, cursor: 0, suppliers: [], notes: [], payouts: [oldStyle] })).json();
    const old2 = await (await post(PAY, "/api/sync", { ...otherPay, cursor: 0, suppliers: [], notes: [], payouts: [{ ...oldStyle, method: "cash", chequeNo: "" }] })).json();
    check(old1.stored?.payouts[0] === "po_oldstyle1" && old2.stored?.payouts[0] === "po_oldstyle1" && !old2.rejected.payouts.length,
      "a record from an older app version (no payment method) is kept as cash and still matches its cash copy (old records keep syncing)", JSON.stringify([old1, old2]).slice(0, 300));

    // ── The maker's console: both links, pay link off, new pay link, paid/unpaid, counts, problems ──────────────
    const cctx = await browser.newContext({ ...PHONE });
    const C = await cctx.newPage(); watch(C, "console");
    C.on("dialog", (d) => d.accept());
    await C.goto(`${MARLON}/console`);
    await C.evaluate((t) => sessionStorage.setItem("marlon.console", t), token);
    await C.reload();
    await C.waitForSelector(".con-pay-store");
    const card = () => C.locator(".con-pay-store", { hasText: "Hill Top Grocery" });
    const cardText = (await card().textContent()).replace(/\s+/g, " ");
    check(await card().locator(".pay-boss-link .con-link").inputValue() === ownerLink && await card().locator(".pay-device-link .con-link").inputValue() === payLink
      && await card().locator(".pay-boss-link .con-copy").count() === 1 && await card().locator(".pay-device-link .con-copy").count() === 1, "each store card shows both links, the boss link and the store pay link, each with Copy");
    check(/Boss link/.test(cardText) && /Store pay link/.test(cardText) && /In use on/.test(cardText) && !/staff/i.test(cardText), "…saying what each link opens and which device it's on (no staff anywhere)");
    check(/Marlon Pay terms: ?agreed \d{1,2} [A-Z][a-z]{2} \d{4}/.test(cardText), "the console shows the date the store agreed to the Marlon Pay terms", (cardText.match(/Marlon Pay terms[^·]{0,40}/) || [""])[0]);
    check(/Paid/.test(cardText) && /Suppliers ?5/.test(cardText) && /Payments signed ?2 in all · 2 in 30 days/.test(cardText) && /2 devices in use/.test(cardText), "the console lists the store with its counts (active suppliers, payments, devices)", cardText.slice(0, 160));
    await card().locator(".con-pay-problems summary").click();
    const probs = await card().locator(".con-pay-problems").textContent();
    check(/second device tried to open a link/.test(probs) && /changed copy of a signed record/.test(probs), "the console shows the store's problems (second device, changed record refused)");
    check(!/Island Fresh|INV-101|1,250|Bay Foods/.test(cardText + probs), "the console never shows the store's supplier names, invoice numbers or amounts");
    await C.screenshot({ path: path.join(OUT, "pay-7-console.png"), clip: await card().boundingBox() });
    // Switch the pay link off: the pay device stops; its payments are kept.
    await card().locator(".pay-link-off").click();
    await C.waitForFunction(() => [...document.querySelectorAll(".con-pay-store")].some((c) => /Hill Top/.test(c.textContent) && c.querySelector(".pay-device-link.is-off")));
    await P.goto(`${PAY}/#/`); await P.waitForSelector("#sync-pill");
    await P.evaluate(() => window.__paySync());
    await P.waitForSelector(".gate h1");
    check(/switched off/.test(await P.textContent(".gate h1")) && /Payments already on this device are kept/.test(await P.textContent(".gate")), "switching off the pay link in the console stops the pay device; its payments are kept");
    await grab(P);
    check((await dbAll(P, "payouts")).length === 2, "…and its 2 payments are still on the device");
    await card().locator(".pay-link-off").click();
    await C.waitForFunction(() => [...document.querySelectorAll(".con-pay-store")].some((c) => /Hill Top/.test(c.textContent) && !c.querySelector(".pay-device-link.is-off")));
    await P.reload(); await P.waitForSelector("#sup-add");
    check((await P.evaluate(() => window.__paySync())).ok === true, "switching it back on lets the same device work again");
    // Lost or stolen: make a new pay link.
    await card().locator(".pay-new-link").click();
    await C.waitForFunction((old) => [...document.querySelectorAll(".con-pay-store")].some((c) => /Hill Top/.test(c.textContent) && c.querySelector(".pay-device-link .con-link")?.value !== old), payLink);
    const newPayLink = await card().locator(".pay-device-link .con-link").inputValue();
    check(newPayLink !== payLink && newPayLink.startsWith(`${PAY}/?k=`) && /Not opened yet/.test(await card().locator(".pay-device-link").textContent()), "“Make a new pay link” gives a new store pay link, not opened yet");
    await P.evaluate(() => window.__paySync());
    await P.waitForSelector(".gate h1");
    check(/switched off/.test(await P.textContent(".gate h1")) && (await dbAll(P, "payouts")).length === 2, "the old pay device stops working straight away (its payments stay on it)");
    const oldTry = await post(PAY, "/api/activate", { key: payLink.split("k=")[1], device: "a".repeat(32) });
    check(oldTry.status === 403 && (await oldTry.json()).reason === "unknown", "the old pay link can't be opened on any other device either");
    check(/A new store pay link was made/.test(await card().locator(".con-pay-problems").textContent()), "the console notes that a new pay link was made");
    payLink = newPayLink;
    const nctx = await browser.newContext({ ...PHONE });
    await nctx.addInitScript((pay) => { try { localStorage.setItem("marlon.payOrigin", pay); } catch {} }, PAY);
    const N = await nctx.newPage(); watch(N, "new pay device");
    await N.goto(payLink);
    await N.waitForSelector("#sup-add");
    await N.evaluate(() => window.__paySync());
    await N.goto(`${PAY}/#/`); await N.waitForSelector(".sup-row");
    check(await N.locator(".sup-row").count() === 5, "the new pay link works on a new device, with the store's suppliers");
    // Paid / unpaid and store off still work.
    await card().locator("button", { hasText: "Mark unpaid" }).click();
    await C.waitForFunction(() => [...document.querySelectorAll(".con-pay-store")].some((c) => /Hill Top/.test(c.textContent) && c.querySelector(".pay-paid-badge")?.textContent === "Unpaid"));
    await O.goto(`${PAY}/#/owner`); await O.waitForSelector("#sync-pill");
    await O.evaluate(() => window.__paySync());
    await O.waitForFunction(() => /isn't active yet/.test(document.querySelector(".gate h1")?.textContent || ""), null, { timeout: 8000 });
    check(/contact us at marlonapp\.sales@gmail\.com/.test(await O.textContent(".gate")), "marking a store unpaid in the console blocks it: the owner is told to contact us");
    await card().locator("button", { hasText: "Mark paid" }).click();
    await C.waitForFunction(() => [...document.querySelectorAll(".con-pay-store")].some((c) => /Hill Top/.test(c.textContent) && c.querySelector(".pay-paid-badge")?.textContent === "Paid"));
    await O.reload(); await O.waitForSelector("#pin-title, #od-today");
    check((await O.evaluate(() => window.__paySync())).ok === true, "marking it paid again lets the store work again");
    await C.fill("#pay-name", "Sunrise Mart"); await C.click("#pay-create");
    await C.waitForSelector("#pay-created");
    check(/Links for Sunrise Mart/.test(await C.textContent("#pay-created")) && await C.locator("#pay-created .con-link").count() === 2 && await C.locator("#pay-places").count() === 0, "a new store is created from the console with its two links (no staff places box)");
    await C.locator(".con-pay-store", { hasText: "Sunrise Mart" }).locator("button", { hasText: "Switch store off" }).click();
    await C.waitForFunction(() => [...document.querySelectorAll(".con-pay-store")].some((c) => /Sunrise Mart/.test(c.textContent) && /Switched off/.test(c.querySelector(".con-buyer-head").textContent)));
    const sun = (await consoleStores(token)).find((s) => s.name === "Sunrise Mart");
    const sunTry = await post(PAY, "/api/activate", { key: sun.payLink.split("k=")[1], device: "d".repeat(32) });
    check(sunTry.status === 403 && /switched off for this store/.test((await sunTry.json()).error), "a store switched off in the console can't be used");

    const terms = await (await fetch(`${MARLON}/marlon-pay-terms`)).text(), proTerms = await (await fetch(`${MARLON}/pro-terms`)).text(), marlonTerms = await (await fetch(`${MARLON}/terms`)).text();
    const paySec = terms.slice(terms.indexOf('id="marlon-pay"'), terms.indexOf("</section>", terms.indexOf('id="marlon-pay"')));
    check(/id="marlon-pay"/.test(terms) && /one-time payment, with no monthly plan/.test(terms) && /the record is locked: nobody can change or delete it/.test(terms) && /Each store gets two links/.test(paySec) && !/staff/i.test(paySec)
      && /id="marlon-pro"/.test(proTerms) && /\$25<\/strong> \(US dollars\) per rep, per month/.test(proTerms) && !/Marlon Pay/.test(marlonTerms),
      "Marlon Pay's terms are on their own page and describe the two links (no staff); the Pro terms are on theirs; the Marlon terms don't include them");

    // ── From Marlon: the rep's invoice opens on the store pay device, filled in ────────────────────────────────
    const vUrl = await (async () => { const V0 = await nctx.newPage(); await V0.goto(`${MARLON}/v`); const u = await V0.evaluate(async () => (await import("/js/codec.js")).invoiceToUrl({ seller: "Coastline Foods", sellerPhone: "+1 876 555 0300", number: 42, date: new Date().toISOString().slice(0, 10), store: "Hill Top Grocery",
      items: [{ name: "Mango Juice", qty: 24, unit: "each", price: 2.5 }, { name: "Eggs", qty: 5, unit: "dozen", price: 4.8 }], signature: "x" })); await V0.close(); return u; })();
    const V = await nctx.newPage(); watch(V, "marlon invoice page");
    await V.goto(vUrl);
    await V.waitForSelector("#pay-link");
    check(/^Paying\? Record it in Marlon Pay/.test(await V.textContent("#pay-link")), "a Marlon invoice page has “Paying? Record it in Marlon Pay”");
    await V.screenshot({ path: path.join(OUT, "pay-8-marlon-invoice.png"), fullPage: true });
    await V.click("#pay-link");
    await V.waitForSelector("#pf-invoice");
    check(await V.inputValue("#pf-invoice") === "0042" && await V.getAttribute("#pf-invoice", "readonly") !== null && await V.inputValue("#pf-amount") === "84.00" && /From Marlon/.test(await V.textContent(".from-marlon")) && /Pay Coastline Foods/.test(await V.textContent("main h1")),
      "on the store pay device it opens with the supplier (added automatically), invoice number and total ($84.00) filled in");
    await V.screenshot({ path: path.join(OUT, "pay-9-from-marlon.png") });
    await V.click("#pf-method-cash"); await V.click("#pf-next"); await V.waitForSelector("#sign-canvas"); await sign(V);
    await V.waitForFunction(() => !document.getElementById("sign-done").disabled);
    await V.click("#sign-done"); await V.waitForSelector(".rec-card");
    const fm = (await dbAll(V, "payouts")).find((p) => p.invoiceNo === "0042");
    check(fm?.fromMarlon?.seller === "Coastline Foods" && fm.fromMarlon.totalCents === 8400 && fm.amountCents === 8400 && /From Marlon/.test(await V.textContent(".rec-card")), "the supplier just signs; the record notes it came from a Marlon invoice");
    await grab(V);
    const OB = await octx.newPage(); watch(OB, "boss handoff");
    await OB.goto(`${PAY}/#/marlon?s=Coastline%20Foods&n=0043&t=10.00`);
    await OB.waitForSelector("#pin-title, #od-today");
    check(await OB.locator("#pf-invoice").count() === 0 && /recorded on the store's pay device/.test(await OB.textContent("#toast")), "on the boss device, a Marlon invoice link doesn't open Pay: it says payments are recorded on the store's pay device");
    // No word "staff" anywhere on the pay device.
    const staffy = payTexts.filter((t) => /staff/i.test(t));
    check(payTexts.length >= 9 && staffy.length === 0, `the word “staff” appears nowhere on the store pay device (${payTexts.length} screens checked)`, staffy.map((t) => t.slice(0, 80)).join(" | "));
    const shell = await (await fetch(`${PAY}/`)).text() + await (await fetch(`${PAY}/manifest.webmanifest`)).text();
    check(!/staff/i.test(shell), "…nor in the page or the app's install details");

    // ── Both links on one phone (for testing): separate tabs, kept apart ───────────────────────────────────────
    const two = (await (await post(MARLON, "/api/console/pay", { name: "Test Shop" }, token)).json()).store;
    await post(MARLON, "/api/console/pay/set", { id: two.id, paid: true }, token);
    const tctx = await browser.newContext({ ...PHONE });
    const T2 = await tctx.newPage(); watch(T2, "same phone: boss tab");
    await T2.goto(two.ownerLink);
    await T2.waitForSelector("#terms-agree");
    await T2.waitForFunction(() => !document.querySelector(".terms-loading"));
    await T2.check("#terms-tick"); await T2.click("#terms-agree");
    await T2.waitForSelector("#pin-title");
    await pin(T2, "1357"); await T2.click("#pin-ok"); await T2.waitForFunction(() => /again/.test(document.getElementById("pin-title")?.textContent || "")); await pin(T2, "1357"); await T2.click("#pin-ok");
    await T2.waitForSelector("#od-today");
    const T1 = await tctx.newPage(); watch(T1, "same phone: pay tab");
    await T1.goto(two.payLink);
    await T1.waitForFunction(() => document.querySelector("#sup-add") || (document.querySelector(".gate h1") && !/Setting up|Marlon Pay$/.test(document.querySelector(".gate h1").textContent)));
    check(await T1.locator("#sup-add").count() === 1, "on one phone, the store pay link opens in a new tab of the same browser as the boss link", await T1.locator(".gate").textContent().catch(() => ""));
    await T1.click("#sup-add"); await T1.fill("#sf-name", "MD Williams"); await T1.click("#sf-save"); await T1.waitForSelector(".sup-row");
    await pay(T1, "MD Williams", "MDW-1", "3000");
    await T1.evaluate(() => window.__paySync());
    for (let i = 0; i < 6 && (await T2.textContent("#od-today strong")) !== "$3,000.00"; i++) {
      await T2.evaluate(() => window.__paySync()); await T2.click("#nav-owner"); await T2.waitForSelector("#od-today"); await T2.waitForTimeout(300);
    }
    check(await T2.textContent("#od-today strong") === "$3,000.00", "…and the boss tab's dashboard shows the $3,000 paid to MD Williams in the pay tab", await T2.textContent("#od-today strong"));
    await T1.goto(`${PAY}/#/`); await T1.reload(); await T1.waitForSelector("#sup-add, #pin-title, .gate h1");
    check(await T1.locator("#sup-add").count() === 1 && await T1.locator("nav").count() === 0, "the pay tab stays the Pay screen after the boss link was opened (the two links don't mix)");
    await T2.reload(); await T2.waitForSelector("#pin-title, #od-today");
    check(await T2.locator("#sup-add").count() === 0 && await T2.locator("#nav-owner").count() === 1, "the boss tab stays the boss's after a reload");
    const t1Lic = await T1.evaluate(async () => (await import("/js/db.js")).meta.get("license")), t2Lic = await T2.evaluate(async () => (await import("/js/db.js")).meta.get("license"));
    check(t1Lic.role === "pay" && t2Lic.role === "owner" && t1Lic.device !== t2Lic.device, "each link keeps its own storage on the phone");
    const T3 = await tctx.newPage(); watch(T3, "same phone: fresh tab");
    await T3.goto(`${PAY}/`); await T3.waitForSelector("#pin-title, #od-today, #sup-add");
    check(await T3.locator("#pin-title, #od-today").count() >= 1, "a fresh tab with no link opens the link used last (the boss's, reloaded last)");
    await tctx.close();

    // ── 3,500 suppliers: still fast ───────────────────────────────────────────────────────────────────────────
    const bigLink = (await consoleStores(token)).find((s) => s.name === "Corner Shop").payLink;
    const bctx = await browser.newContext({ ...PHONE });
    const B = await bctx.newPage(); watch(B, "3,500 suppliers");
    await B.goto(bigLink); await B.waitForSelector("#sup-add");
    const expect = await B.evaluate(async () => {
      const words = ["Fresh", "Island", "Bay", "Coast", "Hill", "Sun", "Star", "Royal", "Green", "Blue", "Gold", "Prime", "Valley", "River", "Ocean", "Zion", "Quality", "Unity", "Kingston", "Xtra", "Yard", "Jubilee", "Ever", "Delta", "Apex", "Mega"];
      const kinds = ["Foods", "Distributors", "Traders", "Wholesale", "Farms", "Supplies", "Meats", "Bakery", "Drinks", "Imports"];
      const list = [];
      for (let i = 0; i < 3500; i++) list.push({ id: `su_big${i}`, name: `${words[(i * 7) % words.length]} ${kinds[(i * 3) % kinds.length]} ${i + 1}`, phone: `876 555 ${String(1000 + i).slice(-4)}`, notes: "", archived: false, updatedAt: new Date().toISOString(), dirty: false });
      const db = await new Promise((ok, no) => { const r = indexedDB.open("marlon-pay"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      await new Promise((ok, no) => { const t = db.transaction("suppliers", "readwrite"); for (const s of list) t.objectStore("suppliers").put(s); t.oncomplete = ok; t.onerror = () => no(t.error); });
      db.close();
      const coll = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
      const sorted = list.map((s) => s.name).sort((a, b) => coll.compare(a.toLowerCase(), b.toLowerCase()));
      return { z: list.filter((s) => s.name.startsWith("Z")).length, first: sorted[0], last: sorted[sorted.length - 1], fresh: list.filter((s) => /fresh/i.test(s.name)).length };
    });
    const t0 = Date.now();
    await B.goto(`${PAY}/?r=1#/`); await B.waitForSelector(".sup-row");
    const openMs = Date.now() - t0;
    const rowsInDom = await B.locator(".sup-row").count();
    check(/3,500 suppliers/.test(await B.textContent("#sup-count")) && rowsInDom < 60 && (await B.locator(".sup-row .sup-name").first().textContent()) === expect.first,
      "with 3,500 suppliers the list opens A to Z, drawing only the rows on screen", `${openMs} ms to open the app, ${rowsInDom} rows drawn`);
    check(openMs < 4000, "…and opens quickly", `${openMs} ms`);
    const typeMs = await B.evaluate(() => { const s = document.getElementById("sup-search"); const t = performance.now(); s.value = "fresh"; s.dispatchEvent(new Event("input")); return performance.now() - t; });
    check(Number((await B.textContent("#sup-count")).replace(/\D/g, "")) === expect.fresh && typeMs < 150, "search through 3,500 suppliers is instant", `${typeMs.toFixed(1)} ms, ${expect.fresh} found`);
    const zMs = await B.evaluate(() => { const t = performance.now(); document.querySelector('.az-btn[data-l="Z"]').click(); return performance.now() - t; });
    const zNames = await B.locator(".sup-row .sup-name").allTextContents();
    check(new RegExp(`^${expect.z.toLocaleString("en-US")} suppliers starting with Z`).test(await B.textContent("#sup-count")) && zNames.length > 0 && zNames.every((n) => n.startsWith("Z")) && zMs < 150, "tapping Z among 3,500 shows only the Z suppliers, instantly", `${expect.z} suppliers, ${zMs.toFixed(1)} ms`);
    await B.click(".az-btn.az-all");
    await B.locator("#sup-list").evaluate((e) => { e.scrollTop = e.scrollHeight; });
    await B.waitForFunction((last) => [...document.querySelectorAll(".sup-row .sup-name")].some((n) => n.textContent === last), expect.last, { timeout: 3000 }).catch(() => {});
    const lastRow = await B.locator(".sup-row .sup-name").last().textContent();
    check(lastRow === expect.last && await B.locator(".sup-row").count() < 60, "scrolling to the bottom reaches the last supplier (Z), still drawing only a few rows", lastRow);
    await B.locator(".sup-row").last().click();
    check(new RegExp(`Pay ${expect.last}`).test(await B.textContent("#sup-pay")), "a supplier far down the list can be tapped and paid");
    await B.screenshot({ path: path.join(OUT, "pay-10-3500-suppliers.png") });

    // ── Phone layout ──────────────────────────────────────────────────────────────────────────────────────────
    const small = await (await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })).newPage();
    await small.goto(ownerLink.replace(/k=.*/, "")); // (no link: the gate)
    for (const [pg, url] of [[N, `${PAY}/#/`], [N, `${PAY}/#/supplier/new`], [O, `${PAY}/#/owner`], [O, `${PAY}/#/records`], [small, `${PAY}/`]]) {
      await pg.goto(url); await pg.waitForTimeout(600);
      const sw = await pg.evaluate(() => [Math.max(document.documentElement.scrollWidth, innerWidth), screen.width]); // (a too-wide page also widens innerWidth on a phone)
      check(sw[0] <= Math.min(sw[1], pg.viewportSize().width), `no sideways scrolling at ${sw[1]} px: ${url.replace(PAY, "")}`, `${sw[0]}px`);
    }
    await B.setViewportSize({ width: 320, height: 568 }); await B.goto(`${PAY}/#/`); await B.waitForSelector(".sup-row");
    const sm = await B.evaluate(() => ({ list: document.getElementById("sup-list").getBoundingClientRect().height, pay: document.getElementById("sup-pay").getBoundingClientRect().bottom, sw: document.documentElement.scrollWidth }));
    check(sm.list >= 150 && sm.pay <= 568 && sm.sw <= 320, "on a small 320 × 568 phone the list still has room, the Pay button is on screen, no sideways scrolling", JSON.stringify(sm));
    // ── The boss link moves to a new device (new phone, or opened somewhere else first) ────────────────────────
    await C.goto(`${MARLON}/console`); await C.waitForSelector(".con-pay-store");
    await card().locator(".pay-move-boss").click();
    await C.waitForFunction(() => [...document.querySelectorAll(".con-pay-store")].some((c) => /Hill Top/.test(c.textContent) && /Not opened yet/.test(c.querySelector(".pay-boss-link")?.textContent || "")));
    check(await card().locator(".pay-boss-link .con-link").inputValue() === ownerLink, "“Move boss link to a new device” keeps the same boss link");
    await O.goto(`${PAY}/#/owner`); await O.waitForSelector("#sync-pill");
    await O.evaluate(() => window.__paySync());
    await O.waitForSelector(".gate h1");
    check(/switched off/.test(await O.textContent(".gate h1")), "…the old boss device stops");
    const mctx = await browser.newContext({ ...PHONE });
    const M = await mctx.newPage(); watch(M, "moved boss");
    await M.goto(ownerLink); await M.waitForFunction(() => document.querySelector("#pin-title") || (document.querySelector(".gate h1") && !/Setting up|Marlon Pay$/.test(document.querySelector(".gate h1").textContent)));
    check(await M.locator("#pin-title").count() === 1, "…and the boss link opens on the new device");
    check(errors.length === 0, "no page errors", errors.join(" | "));
  } catch (e) {
    console.error(e); failures++;
  } finally {
    await browser.close(); await appDev.stop(); await payDev.stop();
    fs.rmSync(payState, { recursive: true, force: true }); fs.rmSync(appState, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll Marlon Pay checks passed");
  process.exit(failures ? 1 : 0);
})();

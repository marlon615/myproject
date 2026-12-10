/**
 * Updates reach the phone by themselves: a new deploy installs in the background and takes over at once.
 * During the splash the app reloads into it unseen (no second splash); mid-work it offers "Refresh" instead.
 */
const { chromium } = require("playwright");
const { start } = require("./serve.cjs");
const { setUp, appUrl } = require("./fixture.cjs");
const fs = require("fs"), os = require("os"), path = require("path");

const PORT = 8796;
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "marlon-app-update-"));
  fs.cpSync(path.join(__dirname, "..", "public"), root, { recursive: true });
  const SW = path.join(root, "sw.js");
  const deploy = (v) => fs.writeFileSync(SW, fs.readFileSync(SW, "utf8").replace(/const VERSION = "[^"]*";/, `const VERSION = "${v}";`));
  const srv = await start(PORT, { root });
  const browser = await chromium.launch();
  try {
    deploy("v1");
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // First visit: installs offline support without reloading.
    await page.goto(appUrl(srv, "splash"));
    await page.evaluate(() => { window.__marker = 1; });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 10000 });
    await page.waitForTimeout(500);
    check(await page.evaluate(() => window.__marker === 1), "first visit: offline copy installs without reloading the page");
    const keys1 = await page.evaluate(() => caches.keys());
    check(keys1.includes("marlon-app-v1"), "version 1 stored on the phone", keys1.join(","));
    await page.goto(`${srv.url}/`);
    await setUp(page); // the business sets itself up (the app starts blank)

    // Second launch (controlled), a new version is deployed while the splash shows → reload into it unseen.
    await page.goto(`${srv.url}/?splash`);
    await page.waitForSelector("#splash");
    deploy("v2");
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
    await page.waitForFunction(() => performance.getEntriesByType("navigation")[0]?.type === "reload", null, { timeout: 10000 });
    await page.waitForFunction(() => window.__appReady === true, null, { timeout: 10000 });
    const after = await page.evaluate(async () => ({ splash: Boolean(document.getElementById("splash")), keys: await caches.keys() }));
    check(after.keys.includes("marlon-app-v2") && !after.keys.includes("marlon-app-v1"), "update during the splash: new version installed, old one removed", after.keys.join(","));
    check(!after.splash, "…and the app reloaded into it without showing the splash a second time");

    // Mid-work (splash gone): a newer version is offered with "Refresh", nothing reloads under the user.
    await page.evaluate(() => { window.__marker = 2; });
    await page.fill("#store", "Bay Market");
    deploy("v3");
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
    await page.waitForSelector("#update-banner:not([hidden])", { timeout: 10000 });
    check(await page.evaluate(() => window.__marker === 2) && await page.inputValue("#store") === "Bay Market", "update mid-work: no reload, typing untouched, 'Refresh' offered");
    await page.click("#update-btn");
    // Wait for the NEW page (the old one had window.__marker) to finish starting.
    await page.waitForFunction(() => window.__marker === undefined && window.__appReady === true, null, { timeout: 10000 });
    const st = await page.inputValue("#store"), ks = await page.evaluate(() => caches.keys());
    check(st === "Bay Market" && ks.includes("marlon-app-v3"), "'Refresh' loads the new version and keeps the invoice", `store="${st}" caches=${ks.join(",")}`);

    // A phone app that's resumed, not relaunched: an update that came in mid-work is put in when the owner
    // comes back after a while away (work saved first), so new features reach them without tapping Refresh.
    await page.waitForSelector("#splash", { state: "detached", timeout: 15000 });
    await page.evaluate(() => { window.__marker = 4; });
    await page.fill("#store", "Hill Top");
    deploy("v4");
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
    await page.waitForSelector("#update-banner:not([hidden])", { timeout: 10000 });
    const flip = (state, ahead = 0) => page.evaluate(({ state, ahead }) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      if (ahead) { const real = Date.now.bind(Date); Date.now = () => real() + ahead; }
      document.dispatchEvent(new Event("visibilitychange"));
    }, { state, ahead });
    await flip("hidden"); await flip("visible");
    await page.waitForTimeout(800);
    check(await page.evaluate(() => window.__marker === 4), "back within a few seconds: no reload (the banner still offers it)");
    await flip("hidden"); await flip("visible", 60000);
    await page.waitForFunction(() => window.__marker === undefined && window.__appReady === true, null, { timeout: 10000 });
    const st4 = await page.inputValue("#store"), ks4 = await page.evaluate(() => caches.keys());
    check(st4 === "Hill Top" && ks4.includes("marlon-app-v4") && !(await page.locator("#splash").count()), "back after a while away: the new version is put in by itself, invoice kept, no second splash", `store="${st4}" caches=${ks4.join(",")}`);
    check(errors.length === 0, "no page errors", errors.join(" | "));
    await ctx.close();
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll update checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

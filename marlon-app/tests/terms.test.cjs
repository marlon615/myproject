/**
 * Terms, end to end, with the real Worker (wrangler dev, local SQLite) and the real app at phone size:
 *   - two pages: /terms (Marlon only, nothing about Pro) and /pro-terms (returns and credit notes, Shelf photo,
 *     My Products, Shelf Order, and "Shelf photos are not used to train AI models"); Marlon Pay on its own page;
 *   - a solo business agrees to the Marlon terms before Marlon opens (also offline: sent when back online);
 *   - Marlon Pro: the Pro terms appear only once Pro is on, before any Pro feature opens (the phone's Pro bar, the solo
 *     dashboard's Pro tab, the boss dashboard), and the server refuses shelf photos until they're agreed;
 *   - a team: the boss agrees for the company (Marlon terms before the dashboard, Pro terms before Pro); a rep's phone is
 *     blocked until the boss has agreed, and its Pro waits for the boss; an offline boss can't skip the terms;
 *   - the date each customer agreed is saved and shown in the maker's console;
 *   - pull down to refresh in the console shows a change without reopening it.
 */
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { chromium } = require("playwright");
const { setUp, BUSINESS } = require("./fixture.cjs");

const PORT = 8821, BASE = `http://localhost:${PORT}`;
const APP = path.join(__dirname, ".."), OUT = path.join(__dirname, "output");
const WRANGLER = path.join(APP, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const post = (p, body, token) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const todayText = (() => { const d = new Date(); return `${d.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getFullYear()}`; })();

function startWorker(stateDir) {
  const log = [];
  const child = spawn(WRANGLER, ["dev", "--port", String(PORT), "--inspector-port", "9821", "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn",
    "--var", `ENCRYPTION_KEY:${crypto.randomBytes(32).toString("base64")}`, "--var", "GEMINI_API_KEY:test-not-used"], {
    cwd: APP, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => log.push(String(d))); child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => {
    for (let i = 0; i < 120; i++) { try { if ((await fetch(`${BASE}/api/console/state`)).status) return; } catch { /* not yet */ } await new Promise((ok) => setTimeout(ok, 500)); }
    throw new Error(`wrangler dev didn't start:\n${log.join("")}`);
  })();
  return { ready, stop: () => new Promise((ok) => { child.once("exit", ok); child.kill("SIGTERM"); setTimeout(() => { child.kill("SIGKILL"); ok(); }, 5000); }) };
}
const lic = (page) => page.evaluate(async () => (await import("/js/db.js")).settings.get("license", null));
async function agree(page, which) {
  await page.waitForSelector(`#terms-agree-${which}`);
  await page.waitForFunction((w) => !document.querySelector(`[data-which="${w}"] .terms-loading`), which);
  await page.check(`#terms-tick-${which}`);
  await page.click(`#terms-agree-${which}`);
  await page.waitForSelector(`[data-which="${which}"]`, { state: "detached", timeout: 10000 });
}
/** The phone checks with the server again (as it does on each start and when it comes online). */
const recheck = async (page) => { await page.reload(); await page.waitForFunction(() => window.__appReady === true); await page.waitForTimeout(1200); };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  check(spawnSync(process.execPath, [path.join(APP, "scripts", "build-worker.cjs")], { cwd: APP }).status === 0, "the app packs into the Worker");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "marlon-terms-"));
  const w = startWorker(stateDir);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
  try {
    await w.ready;
    // ── The pages ─────────────────────────────────────────────────────────────────────────────────────────────
    const marlonTerms = await (await fetch(`${BASE}/terms`)).text(), proTerms = await (await fetch(`${BASE}/pro-terms`)).text(), payTerms = await (await fetch(`${BASE}/marlon-pay-terms`)).text();
    const text = (html) => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    check(!/\bPro\b/.test(text(marlonTerms)) && !/Marlon Pay/.test(text(marlonTerms)) && /\$79 \(US dollars\) one-time, per rep/.test(text(marlonTerms)) && /Personal links and phones/.test(text(marlonTerms)) && /Your data/.test(text(marlonTerms)),
      "/terms has the Marlon terms only: price, links and phones, data, with nothing about Pro (or Marlon Pay)");
    const pt = text(proTerms);
    check(/Returns and credit notes/.test(pt) && /CN-0001/.test(pt) && /Shelf photo/.test(pt) && /My Products/.test(pt) && /Shelf Order/.test(pt) && /\$25 \(US dollars\) per rep, per month/.test(pt),
      "/pro-terms covers returns and credit notes, Shelf photo, My Products and Shelf Order (and the Pro price)");
    check(/Shelf photos are not used to train AI models\./.test(pt), "/pro-terms says “Shelf photos are not used to train AI models.”");
    check(/Each store gets two links/.test(text(payTerms)), "Marlon Pay's terms are on their own page (/marlon-pay-terms)");

    const token = (await (await post("/api/console/claim", { passcode: "terms-test-passcode" })).json()).token;
    const buyers = async () => (await (await fetch(`${BASE}/api/console/buyers`, { headers: { Authorization: `Bearer ${token}` } })).json()).buyers;
    const solo = (await (await post("/api/console/buyers", { name: "Sample Solo (test)", devices: 2, amount: 79 }, token)).json());
    const soloLink = solo.link || `${BASE}/?k=${solo.buyer.id}`;

    // ── A solo business: the Marlon terms before Marlon opens ───────────────────────────────────────────────────
    const sctx = await browser.newContext({ ...PHONE });
    const S = await sctx.newPage(); watch(S, "solo phone");
    await S.goto(soloLink);
    await S.waitForSelector("#terms-agree-marlon");
    await S.waitForFunction(() => !document.querySelector(".terms-loading"));
    const gateText = await S.textContent(".terms-gate");
    check(await S.locator("#setup-name").isVisible().catch(() => false) === false && /Marlon terms and conditions/.test(gateText) && !/\bPro\b/.test(gateText), "a new solo phone shows the Marlon terms (nothing about Pro) before Marlon opens");
    check(await S.isDisabled("#terms-agree-marlon"), "“I agree” waits for “I have read and agree”");
    await S.screenshot({ path: path.join(OUT, "terms-1-marlon.png") });
    await agree(S, "marlon");
    await setUp(S, { ...BUSINESS, name: "Sample Solo (test)" });
    check(true, "after agreeing, Marlon opens (first-run setup, then the invoice screen)");
    let b = (await buyers()).find((x) => x.id === solo.buyer.id);
    check(Boolean(b.termsAt) && !b.proTermsAt, "the date the customer agreed is saved on the server", b.termsAt);
    await S.reload(); await S.waitForSelector("#invoice-screen:not([hidden])");
    check(await S.locator("#terms-agree-marlon").count() === 0 && await S.locator("#pro-bar:not([hidden])").count() === 0, "it isn't asked again, and with no Pro there's no Pro bar");
    // A second phone of the same business: already agreed for the business, so not asked.
    const S2 = await (await browser.newContext({ ...PHONE })).newPage(); watch(S2, "solo phone 2");
    await S2.goto(soloLink); await S2.waitForSelector("#setup-name, #terms-agree-marlon");
    check(await S2.locator("#terms-agree-marlon").count() === 0, "the business's second phone isn't asked again (the business already agreed)");

    // ── Pro switched on: the Pro terms, before any Pro feature ─────────────────────────────────────────────────
    await post("/api/console/pro", { id: solo.buyer.id, pro: true, reps: 1, discountPct: 0 }, token);
    await recheck(S);
    await S.waitForSelector("#pro-terms");
    check(await S.locator("#pro-return, #pro-shelf, #pro-orders").count() === 0, "Pro on: the phone shows “read and accept the Pro terms”, and no Pro feature opens yet");
    const l1 = await lic(S);
    const shot = await post("/api/pro/shelf", { key: l1.key, device: l1.device, image: "A".repeat(200), mime: "image/jpeg" });
    check(shot.status === 403 && /Pro terms/.test((await shot.json()).error), "the server refuses a shelf photo until the Pro terms are agreed");
    await S.click("#pro-terms");
    await S.waitForSelector("#terms-agree-pro");
    await S.waitForFunction(() => !document.querySelector('[data-which="pro"] .terms-loading'));
    check(/Shelf photos are not used to train AI models/.test(await S.textContent('[data-which="pro"] .terms-box')), "the Pro terms open on the phone (with the AI training line)");
    await S.screenshot({ path: path.join(OUT, "terms-2-pro.png") });
    await agree(S, "pro");
    await S.waitForSelector("#pro-return");
    check(await S.locator("#pro-shelf").count() === 1 && await S.locator("#pro-orders").count() === 1, "after agreeing, Return, Shelf photo and Orders open");
    b = (await buyers()).find((x) => x.id === solo.buyer.id);
    check(Boolean(b.proTermsAt), "the date the customer agreed to the Pro terms is saved", b.proTermsAt);

    // The solo dashboard's Pro tab, for a business that hasn't agreed yet.
    const solo2 = (await (await post("/api/console/buyers", { name: "Sample Shop (test)", devices: 1, amount: 79 }, token)).json());
    await post("/api/console/pro", { id: solo2.buyer.id, pro: true, reps: 1, discountPct: 0 }, token);
    const D = await (await browser.newContext({ ...PHONE })).newPage(); watch(D, "solo dashboard");
    await D.goto(solo2.link || `${BASE}/?k=${solo2.buyer.id}`);
    await setUp(D, { ...BUSINESS, name: "Sample Shop (test)" });
    await D.click("#owner-link");
    const pinKeys = async () => { for (const d of "1357") await D.locator(`.dash-key[aria-label="${d}"]`).click(); };
    await D.waitForSelector(".dash-key"); await pinKeys(); await D.getByRole("button", { name: "Continue" }).click();
    await D.waitForSelector("text=Enter the same PIN again"); await pinKeys();
    await D.waitForSelector(".dash-kpi");
    await D.getByRole("tab", { name: "Pro" }).click();
    await D.waitForSelector("#terms-agree-pro");
    check(await D.locator("#dash-accountant, #my-products").count() === 0, "the solo dashboard's Pro tab shows the Pro terms first, not the Pro features");
    await agree(D, "pro");
    await D.waitForSelector("#dash-accountant");
    check(Boolean((await buyers()).find((x) => x.id === solo2.buyer.id).proTermsAt), "…agreeing there opens the accountant summary and saves the date");
    await D.getByRole("tab", { name: "Settings" }).click();
    check(await D.locator(".dash-terms a[href='/terms']").count() === 1 && await D.locator(".dash-terms a[href='/pro-terms']").count() === 1, "Settings links to the Marlon terms, and (with Pro) the Pro terms");

    // ── Offline: agreeing is kept on the phone and sent when it's back online ─────────────────────────────────
    const solo3 = (await (await post("/api/console/buyers", { name: "Sample Road (test)", devices: 1, amount: 79 }, token)).json());
    const octx = await browser.newContext({ ...PHONE });
    const OF = await octx.newPage(); watch(OF, "offline phone");
    await OF.goto(solo3.link || `${BASE}/?k=${solo3.buyer.id}`);
    await OF.waitForSelector("#terms-agree-marlon");
    await OF.waitForFunction(() => !document.querySelector(".terms-loading"));
    await octx.setOffline(true);
    await agree(OF, "marlon");
    await OF.waitForSelector("#setup-name");
    check(!(await buyers()).find((x) => x.id === solo3.buyer.id).termsAt && Boolean((await lic(OF)).termsPending), "offline: agreeing opens Marlon and is kept on the phone");
    await octx.setOffline(false);
    await OF.evaluate(() => window.dispatchEvent(new Event("online")));
    let sent = null;
    for (let i = 0; i < 20 && !sent; i++) { await OF.waitForTimeout(300); sent = (await buyers()).find((x) => x.id === solo3.buyer.id).termsAt; }
    check(Boolean(sent) && !(await lic(OF)).termsPending, "back online, the agreement is sent and saved on the server", sent || "");

    // ── A team: the boss agrees for the company; reps wait for that ───────────────────────────────────────────
    const team = (await (await post("/api/console/buyers", { name: "Sample Team (test)", devices: 2, amount: 158, kind: "team" }, token)).json());
    const R = await (await browser.newContext({ ...PHONE })).newPage(); watch(R, "rep");
    await R.goto(team.repLinks[0]);
    await R.waitForSelector("#terms-wait, #setup-name");
    check(await R.locator("#terms-wait").count() === 1 && await R.locator("#setup-name").isVisible().catch(() => false) === false && /boss needs to accept the Marlon terms/.test(await R.textContent("#terms-wait")),
      "a team rep's phone is blocked, “Waiting for your boss”, until the company's boss accepts the Marlon terms");
    await R.click("#terms-wait-check");
    await R.waitForTimeout(800);
    check(await R.locator("#terms-wait").count() === 1, "…“Check again” keeps it blocked while the boss hasn't agreed");
    await R.screenshot({ path: path.join(OUT, "terms-4-rep-waits.png") });
    const B = await (await browser.newContext({ ...PHONE })).newPage(); watch(B, "boss");
    await B.goto(team.bossLink);
    await B.waitForSelector("#boss-pass2");
    await B.fill("#boss-pass", "boss-secret-1"); await B.fill("#boss-pass2", "boss-secret-1");
    await B.click("button[type=submit]");
    await B.waitForSelector("#terms-agree-marlon");
    check(await B.locator("#boss-reps").count() === 0, "the boss sees the Marlon terms before the boss dashboard opens");
    await agree(B, "marlon");
    await B.waitForSelector("#boss-reps");
    check(Boolean((await buyers()).find((x) => x.id === team.buyer.id).termsAt), "the boss agreeing saves the company's date");
    await R.click("#terms-wait-check");
    await R.waitForSelector("#setup-rep", { timeout: 8000 });
    check(true, "once the boss has agreed, the rep's phone opens (setup)");
    await R.fill("#setup-rep", "Sample Rep");
    await setUp(R, { ...BUSINESS, name: "Sample Team (test)" });
    // A boss dashboard whose saved copy is from before the agreement, opened offline, stays closed (it can't check).
    await B.evaluate(() => { const d = JSON.parse(localStorage.getItem("marlon.boss.data")); delete d.termsAt; localStorage.setItem("marlon.boss.data", JSON.stringify(d)); });
    await B.context().setOffline(true);
    await B.reload(); await B.waitForSelector("#boss-terms-offline, #boss-reps", { timeout: 10000 });
    check(await B.locator("#boss-terms-offline").count() === 1 && await B.locator("#boss-reps").count() === 0, "offline, a boss phone whose saved copy has no agreement shows “connect to accept the terms”, not the dashboard");
    await B.context().setOffline(false);
    await B.reload(); await B.waitForSelector("#boss-reps");
    await post("/api/console/pro", { id: team.buyer.id, pro: true, reps: 2, discountPct: 0 }, token);
    await recheck(R);
    await R.waitForSelector("#pro-wait");
    check(await R.locator("#pro-return, #pro-shelf, #pro-terms").count() === 0 && /boss accepts the Marlon Pro terms/.test(await R.textContent("#pro-wait")), "Pro on: a rep's Pro waits for the boss to accept the Pro terms");
    await B.reload(); await B.waitForSelector("#terms-agree-pro");
    check(await B.locator("#boss-accountant, #my-products").count() === 0, "the boss dashboard shows the Pro terms in place of the Pro sections");
    await agree(B, "pro");
    await B.waitForSelector("#boss-accountant");
    check(Boolean((await buyers()).find((x) => x.id === team.buyer.id).proTermsAt), "…and agreeing opens them and saves the date");
    await recheck(R);
    await R.waitForSelector("#pro-return", { timeout: 8000 });
    check(true, "the rep's phone opens Pro once the boss has agreed");

    // ── The maker's console shows the dates, and pull down to refresh ────────────────────────────────────────────
    const C = await (await browser.newContext({ ...PHONE })).newPage(); watch(C, "console");
    await C.goto(`${BASE}/console`);
    await C.evaluate((t) => sessionStorage.setItem("marlon.console", t), token);
    await C.reload();
    await C.waitForSelector(".con-buyer");
    const cardOf = (name) => C.locator(".con-buyer", { hasText: name }).first();
    const soloLine = (await cardOf("Sample Solo (test)").locator(".con-terms-line").textContent()).replace(/\s+/g, " ");
    check(soloLine.includes(`Marlon terms: agreed ${todayText}`) && soloLine.includes(`Pro terms: agreed ${todayText}`), "the console shows the date each customer agreed (Marlon and Pro terms)", soloLine);
    const fresh = await (await post("/api/console/buyers", { name: "Sample New (test)", devices: 1, amount: 79 }, token)).json();
    const newLine = async () => (await C.locator(".con-buyer", { hasText: "Sample New (test)" }).count()) ? (await C.locator(".con-buyer", { hasText: "Sample New (test)" }).locator(".con-terms-line").textContent()) : null;
    check(await newLine() === null, "(a customer added elsewhere isn't on the open console yet)");
    await C.evaluate(() => { window.__noReload = true; window.scrollTo(0, 0); });
    // Pull down from the top with a finger.
    await C.evaluate(async () => {
      const t = (y) => new Touch({ identifier: 1, target: document.body, clientX: 200, clientY: y });
      document.body.dispatchEvent(new TouchEvent("touchstart", { touches: [t(120)], bubbles: true, cancelable: true }));
      for (let y = 130; y <= 320; y += 10) { document.body.dispatchEvent(new TouchEvent("touchmove", { touches: [t(y)], bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 16)); }
      document.body.dispatchEvent(new TouchEvent("touchend", { touches: [], bubbles: true, cancelable: true }));
    });
    await C.waitForFunction(() => [...document.querySelectorAll(".con-buyer")].some((c) => c.textContent.includes("Sample New (test)")), null, { timeout: 8000 }).catch(() => {});
    check(/Marlon terms: not agreed yet/.test(await newLine() || "") && await C.evaluate(() => window.__noReload === true), "pulling down refreshes the console in place: the new customer shows, “not agreed yet”", fresh.buyer?.name);
    await C.screenshot({ path: path.join(OUT, "terms-3-console.png") });
    check(errors.length === 0, "no page errors", errors.join(" | "));
  } catch (e) {
    console.error(e); failures++;
    if (errors.length) console.log("page errors:", errors.join(" | "));
  } finally {
    await browser.close(); await w.stop(); fs.rmSync(stateDir, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll terms checks passed");
  process.exit(failures ? 1 : 0);
})();

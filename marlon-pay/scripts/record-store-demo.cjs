/**
 * Records the Demo Store video: the REAL Marlon Pay app and its public demo (the same code as the live demo links),
 * under `wrangler dev` with fresh local storage, in an iPhone-sized window. Short captions, no voice, sample data only.
 *   node scripts/record-store-demo.cjs   → demo/marlon-pay-demo-store.mp4 (+ demo/marlon-pay-demo-store-poster.jpg)
 * The story: the Demo Store Pay screen → a supplier is paid and signs → the payment on the Demo Owner dashboard → the PDF.
 */
const { chromium } = require("playwright");
const { spawn, execFileSync } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os"), crypto = require("crypto");

const ROOT = path.join(__dirname, ".."), WRANGLER = path.join(ROOT, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
const PAY = "http://localhost:8895", OUT = path.join(ROOT, "demo"), TMP = path.join(ROOT, ".video-tmp-store");
const PAYMENT = { search: "wisynco", invoice: "WIS-20417", amount: "48,250" };

function startDev(port, inspector, stateDir) {
  const log = [];
  const child = spawn(WRANGLER, ["dev", "--port", String(port), "--inspector-port", String(inspector), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn",
    "--var", `ENCRYPTION_KEY:${crypto.randomBytes(32).toString("base64")}`, "--var", "DEMO_ENABLED:1"], { // (the demo is off unless switched on) cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => log.push(String(d))); child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => { for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://localhost:${port}/`)).status) return; } catch {} await new Promise((r) => setTimeout(r, 500)); } throw new Error(`wrangler dev didn't start:\n${log.join("")}`); })();
  return { ready, stop: () => new Promise((ok) => { child.once("exit", ok); child.kill("SIGTERM"); setTimeout(() => { child.kill("SIGKILL"); ok(); }, 5000); }) };
}
// A caption pill over the recording (the app itself is untouched). pos: "high" (above the bottom buttons), "low"
// (at the very bottom) or "top".
const CAPTION_JS = ([t, pos]) => {
  let c = document.getElementById("__cap");
  if (!c) {
    c = document.createElement("div"); c.id = "__cap";
    c.style.cssText = "position:fixed;left:14px;right:14px;z-index:2147483647;background:rgba(10,20,15,.93);color:#fff;font:700 17px/1.35 -apple-system,Segoe UI,Roboto,sans-serif;padding:12px 16px;border-radius:14px;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.3);transition:opacity .25s;pointer-events:none";
    document.documentElement.appendChild(c);
  }
  c.style.top = pos === "top" ? "96px" : "auto"; c.style.bottom = pos === "top" ? "auto" : pos === "low" ? "16px" : "176px";
  c.style.opacity = t ? "1" : "0"; if (t) c.textContent = t;
};

(async () => {
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "build.cjs")], { cwd: ROOT, stdio: "ignore" });
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "storedemo-"));
  const dev = startDev(8895, 9395, state);
  await dev.ready;
  const browser = await chromium.launch();
  // iPhone-sized: 390 × 844 points, 2× pixels, touch, iPhone Safari's browser identity.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, bypassCSP: true, acceptDownloads: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1" });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, "vibrate", { configurable: true, value: () => true }); });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page), frames = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = path.join(TMP, `f${String(frames.length).padStart(5, "0")}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, "base64"));
    frames.push({ file, t: f.metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  const marks = []; let t0 = 0;
  const cap = async (t, ms = 0, pos = "high") => { await page.evaluate(CAPTION_JS, [t, pos]).catch(() => {}); if (t) marks.push([((Date.now() - t0) / 1000).toFixed(1), t]); if (ms) await page.waitForTimeout(ms); };
  const pause = (ms) => page.waitForTimeout(ms);
  try {
    // Open the Demo Store Pay link and let the sample data load before recording starts.
    await page.goto(`${PAY}/demo/pay`);
    await page.waitForFunction(() => /^40 suppliers/.test(document.getElementById("sup-count")?.textContent || ""), null, { timeout: 30000 });
    await pause(400);
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 780, maxHeight: 1688, everyNthFrame: 1 });
    t0 = Date.now();
    await cap("Marlon Pay: the store's cash-payout book.", 2400);
    await cap("The store's suppliers, A to Z.", 1600);
    await page.locator("#sup-list").evaluate((e) => e.scrollBy({ top: 520, behavior: "smooth" })); await pause(1000);
    await page.locator("#sup-list").evaluate((e) => e.scrollTo({ top: 0, behavior: "smooth" })); await pause(700);
    await cap("Find the supplier being paid.", 400);
    await page.type("#sup-search", PAYMENT.search, { delay: 110 });
    await pause(500);
    await page.locator(".sup-row").first().click();
    await cap("Tap it, then Pay.", 1300);
    await page.click("#sup-pay");
    await page.waitForSelector("#pf-invoice");
    await cap("Type the invoice number and the cash paid.", 500);
    await page.type("#pf-invoice", PAYMENT.invoice, { delay: 90 });
    await page.click("#pf-method-cash");
    await page.type("#pf-amount", PAYMENT.amount, { delay: 120 });
    await pause(900);
    await page.click("#pf-next");
    await page.waitForSelector("#sign-canvas");
    await cap("The supplier reads it and signs.", 1500, "low");
    const b = await page.locator("#sign-canvas").boundingBox();
    const x0 = b.x + 34, y0 = b.y + b.height * 0.58;
    await page.mouse.move(x0, y0); await page.mouse.down();
    for (let i = 1; i <= 70; i++) { const t = i / 70; await page.mouse.move(x0 + t * (b.width - 80), y0 - Math.sin(t * Math.PI * 5) * 26 - Math.sin(t * Math.PI) * 10); await pause(14); }
    await page.mouse.up();
    await page.mouse.move(x0 + b.width * 0.22, y0 + 22); await page.mouse.down(); await page.mouse.move(x0 + b.width * 0.62, y0 + 18, { steps: 12 }); await page.mouse.up();
    await pause(700);
    await page.click("#sign-done");
    await page.waitForSelector(".rec-card");
    await page.evaluate(async () => { await window.__paySync?.(); window.dispatchEvent(new HashChangeEvent("hashchange")); });
    await page.waitForFunction(() => /Saved to the store/.test(document.querySelector(".rec-status")?.textContent || ""), null, { timeout: 10000 }).catch(() => {});
    await cap("Saved and locked. It can't be changed or deleted.", 2800);
    await page.evaluate(() => window.scrollBy({ top: 300, behavior: "smooth" })); await pause(1400);

    // The Demo Owner link: the boss dashboard.
    await cap("Meanwhile, on the boss's phone…", 0);
    await page.goto(`${PAY}/demo/owner`);
    await page.waitForSelector("#od-today", { timeout: 20000 });
    await page.waitForFunction(() => document.querySelector("#od-today strong")?.textContent === "$48,250.00", null, { timeout: 20000 }).catch(() => {});
    await cap("The payment is already on the boss's dashboard.", 2800);
    await page.evaluate(() => document.getElementById("od-by-supplier")?.scrollIntoView({ behavior: "smooth", block: "center" })); await pause(1100);
    await cap("Totals by supplier, for any dates.", 2200);
    // The record with its signature.
    await page.click("#nav-records"); await page.waitForSelector("#rec-list .rec-row");
    await cap("Every record, with the supplier's signature.", 500);
    await page.locator("#rec-list .rec-row", { hasText: PAYMENT.invoice }).click();
    await page.waitForSelector(".rec-sig img");
    await pause(2200);
    // The PDF.
    await page.click("#nav-owner"); await page.waitForSelector("#od-pdf");
    await page.evaluate(() => document.getElementById("od-pdf")?.scrollIntoView({ behavior: "smooth", block: "center" })); await pause(900);
    await cap("Download the PDF for the accountant.", 600);
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#od-pdf")]);
    const pdfFile = path.join(TMP, "report.pdf");
    await dl.saveAs(pdfFile);
    await pause(700);
    // Page 1 of the PDF, as its left and right halves one above the other (big enough to read on a phone).
    execFileSync("pdftoppm", ["-png", "-r", "150", "-f", "1", "-l", "1", "-x", "40", "-y", "40", "-W", "640", "-H", "520", "-singlefile", pdfFile, path.join(TMP, "left")]);
    execFileSync("pdftoppm", ["-png", "-r", "150", "-f", "1", "-l", "1", "-x", "640", "-y", "40", "-W", "600", "-H", "520", "-singlefile", pdfFile, path.join(TMP, "right")]);
    const b64 = (f) => fs.readFileSync(path.join(TMP, f)).toString("base64");
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#3a3f36;min-height:100vh">
      <div style="padding:150px 10px 0"><p style="margin:0 0 10px;color:#e8efe9;font:700 15px -apple-system,Segoe UI,Roboto,sans-serif;text-align:center">marlon-pay-report.pdf</p>
      <img src="data:image/png;base64,${b64("left.png")}" style="width:100%;display:block;border-radius:6px 6px 0 0;background:#fff">
      <img src="data:image/png;base64,${b64("right.png")}" style="width:100%;display:block;border-radius:0 0 6px 6px;border-top:2px dashed #cfc8b8;box-shadow:0 10px 30px rgba(0,0,0,.45);background:#fff"></div></body></html>`);
    await cap("Every payment, with its signature, in one PDF.", 3600, "low");
    await cap("Marlon Pay. Try the Demo Store on your phone.", 2800, "low");
    console.log("pdf pages:", (fs.readFileSync(pdfFile, "latin1").match(/\/Count (\d+)/) || [])[1]);
  } finally {
    await cdp.send("Page.stopScreencast").catch(() => {});
    const endT = Date.now() / 1000;
    await ctx.close(); await browser.close(); await dev.stop();
    fs.rmSync(state, { recursive: true, force: true });
    if (frames.length) {
      const mp4 = path.join(OUT, "marlon-pay-demo-store.mp4");
      const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, ((frames[i + 1]?.t ?? endT) - f.t)).toFixed(3)}`).join("\n") + `\nfile '${frames[frames.length - 1].file}'\n`;
      fs.writeFileSync(path.join(TMP, "list.txt"), list);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", path.join(TMP, "list.txt"),
        "-vf", "scale=540:1168:flags=lanczos,setsar=1,fps=30", "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", mp4]);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "14", "-i", mp4, "-frames:v", "1", "-q:v", "4", path.join(OUT, "marlon-pay-demo-store-poster.jpg")]);
      console.log("frames:", frames.length, "· video:", mp4, fs.statSync(mp4).size, "bytes");
      for (const [t, c] of marks) console.log(`  ${t}s  ${c}`);
    }
    fs.rmSync(TMP, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });

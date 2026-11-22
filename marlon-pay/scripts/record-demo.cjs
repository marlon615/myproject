/**
 * Records the Marlon Pay demo video from the REAL apps (Marlon Pay and the Marlon maker's console, both under
 * `wrangler dev` with fresh local storage), at phone size, with made-up sample data that is labelled as such.
 *   node scripts/record-demo.cjs   → demo/marlon-pay-demo.mp4 (+ demo/marlon-pay-demo-poster.jpg)
 * The story: create a store in the console → pay a supplier in cash on the store's pay device, the supplier signs →
 * the payment lands on the boss's dashboard → download the PDF.
 */
const { chromium } = require("playwright");
const { spawn, execFileSync } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os"), crypto = require("crypto");

const ROOT = path.join(__dirname, ".."), APP = path.join(ROOT, "..", "marlon-app");
const WRANGLER = path.join(ROOT, "..", "chief-of-staff", "node_modules", ".bin", "wrangler");
const PAY = "http://localhost:8891", MARLON = "http://localhost:8892";
// The console shows store links on Marlon Pay's real address (made-up keys from this local recording: they open
// nothing on the live site); the recording itself opens them on the local copy.
const SHOWN_ORIGIN = "https://marlon-pay.marlon615.workers.dev";
const local = (link) => link.replace(SHOWN_ORIGIN, PAY);
const OUT = path.join(ROOT, "demo"), TMP = path.join(ROOT, ".video-tmp");
const SAMPLE = { store: "Sample Mart (demo)", supplier: "Sample Supplies (demo)", phone: "+1 000 000 0000", invoice: "DEMO-1001", amount: "1,250.00" };

function startDev(cwd, port, inspector, vars, stateDir) {
  const log = [];
  const child = spawn(WRANGLER, ["dev", "--port", String(port), "--inspector-port", String(inspector), "--persist-to", stateDir, "--show-interactive-dev-session=false", "--log-level", "warn",
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "placeholder-not-used-locally" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => log.push(String(d))); child.stderr.on("data", (d) => log.push(String(d)));
  const ready = (async () => { for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://localhost:${port}/`)).status) return; } catch {} await new Promise((r) => setTimeout(r, 500)); } throw new Error(`wrangler dev (${cwd}) didn't start:\n${log.join("")}`); })();
  return { ready, stop: () => new Promise((ok) => { child.once("exit", ok); child.kill("SIGTERM"); setTimeout(() => { child.kill("SIGKILL"); ok(); }, 5000); }) };
}
const post = (base, p, body, token) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }).then((r) => r.json());

// A caption pill drawn over the recording (the apps themselves are untouched).
const CAPTION_JS = ([t, pos]) => {
  let c = document.getElementById("__cap");
  if (!c) {
    c = document.createElement("div"); c.id = "__cap";
    c.style.cssText = "position:fixed;left:12px;right:12px;bottom:18px;z-index:2147483647;background:rgba(10,20,15,.92);color:#fff;font:600 16px/1.35 -apple-system,Segoe UI,Roboto,sans-serif;padding:12px 16px;border-radius:14px;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.3);transition:opacity .25s;pointer-events:none";
    document.documentElement.appendChild(c);
  }
  c.style.top = pos === "top" ? "62px" : "auto"; c.style.bottom = pos === "top" ? "auto" : "18px";
  c.style.opacity = t ? "1" : "0"; if (t) c.textContent = t;
};

(async () => {
  for (const dir of [ROOT, APP]) execFileSync(process.execPath, [path.join(dir, "scripts", dir === ROOT ? "build.cjs" : "build-worker.cjs")], { cwd: dir, stdio: "ignore" });
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
  const payState = fs.mkdtempSync(path.join(os.tmpdir(), "paydemo-")), appState = fs.mkdtempSync(path.join(os.tmpdir(), "paydemoapp-"));
  const payDev = startDev(ROOT, 8891, 9391, { ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64") }, payState);
  await payDev.ready;
  const appDev = startDev(APP, 8892, 9392, { PAY_ORIGIN: SHOWN_ORIGIN }, appState);
  await appDev.ready;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, bypassCSP: true, acceptDownloads: true });
  await ctx.addInitScript(() => { Object.defineProperty(navigator, "vibrate", { configurable: true, value: () => true }); });
  const page = await ctx.newPage();
  // Chrome's own screen capture at full pixel size; each frame is kept with its time and shown until the next one.
  const cdp = await ctx.newCDPSession(page), frames = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = path.join(TMP, `f${String(frames.length).padStart(5, "0")}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, "base64"));
    frames.push({ file, t: f.metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  const marks = [];
  let t0 = 0;
  const cap = async (t, ms = 0, pos = "bottom") => { await page.evaluate(CAPTION_JS, [t, pos]).catch(() => {}); if (t) marks.push([((Date.now() - t0) / 1000).toFixed(1), t]); if (ms) await page.waitForTimeout(ms); };
  const pause = (ms) => page.waitForTimeout(ms);
  const scrollTo = (sel) => page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ behavior: "smooth", block: "start" }), sel);
  let pdfPng = null;
  try {
    // The maker's console, signed in (a local passcode for this recording only).
    const token = (await post(MARLON, "/api/console/claim", { passcode: "demo-recording-only" })).token;
    await page.goto(`${MARLON}/console`);
    await page.evaluate((t) => sessionStorage.setItem("marlon.console", t), token);
    await page.reload();
    await page.waitForSelector("#pay-name");
    await page.evaluate(() => document.getElementById("con-pay").scrollIntoView({ block: "start" }));
    await pause(300);
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 780, maxHeight: 1688, everyNthFrame: 1 });
    t0 = Date.now();
    await cap("Marlon Pay: the store's signed cash-payout book. Create a store in the Maker's Console.", 2600);
    await page.type("#pay-name", SAMPLE.store, { delay: 55 });
    await pause(400);
    await page.click("#pay-create");
    await page.waitForSelector("#pay-created");
    await scrollTo("#pay-created"); await pause(700);
    await cap("Each store gets two links: the boss link and the store pay link.", 2800);
    const card = page.locator(".con-pay-store", { hasText: SAMPLE.store });
    await card.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy({ top: -80 }));
    await cap("Mark it paid, and the store is ready.", 900);
    await card.locator("button", { hasText: "Mark paid" }).click();
    await page.waitForFunction((n) => [...document.querySelectorAll(".con-pay-store")].some((c) => c.textContent.includes(n) && c.querySelector(".pay-paid-badge")?.textContent === "Paid"), SAMPLE.store);
    await pause(1400);
    const store = (await (await fetch(`${MARLON}/api/console/pay`, { headers: { Authorization: `Bearer ${token}` } })).json()).stores.find((s) => s.name === SAMPLE.store);

    // The store owner accepts the Marlon Pay terms once, on the boss link (nothing opens before that).
    await cap("The store owner opens the boss link and accepts the Marlon Pay terms, once.", 0);
    await page.goto(local(store.ownerLink));
    await page.waitForSelector("#terms-agree");
    await page.waitForFunction(() => !document.querySelector(".terms-loading"));
    await cap("The store owner opens the boss link and accepts the Marlon Pay terms, once.", 1800, "top");
    await page.evaluate(() => document.querySelector(".terms-box")?.scrollBy({ top: 260, behavior: "smooth" })); await pause(1100);
    await page.evaluate(() => document.getElementById("terms-tick")?.scrollIntoView({ behavior: "smooth", block: "center" })); await pause(700);
    await page.check("#terms-tick"); await pause(500);
    await page.click("#terms-agree");
    await page.waitForSelector("#pin-title");
    await pause(500);

    // The store's pay device: the Pay screen only.
    await cap("On the store's pay device: tablet, company phone or laptop.", 0);
    await page.goto(local(store.payLink));
    await page.waitForSelector("#sup-add");
    await cap("On the store's pay device: tablet, company phone or laptop.", 2200);
    await cap("Add a supplier once.", 600);
    await page.click("#sup-add");
    await page.waitForSelector("#sf-name");
    await page.type("#sf-name", SAMPLE.supplier, { delay: 45 });
    await page.type("#sf-phone", SAMPLE.phone, { delay: 30 });
    await pause(400);
    await page.click("#sf-save");
    await page.waitForSelector(".sup-row");
    await cap("Tap the supplier, then Pay.", 1000, "top");
    await page.locator(".sup-row", { hasText: SAMPLE.supplier }).click();
    await pause(1300);
    await page.click("#sup-pay");
    await page.waitForSelector("#pf-invoice");
    await cap("Today's date is filled in. Type the invoice number and the cash paid.", 800);
    await page.type("#pf-invoice", SAMPLE.invoice, { delay: 70 });
    await page.click("#pf-method-cash");
    await page.type("#pf-amount", SAMPLE.amount, { delay: 90 });
    await pause(900);
    await page.click("#pf-next");
    await page.waitForSelector("#sign-canvas");
    await cap("Hand the device to the supplier: they read it and sign with a finger.", 1600);
    const c = page.locator("#sign-canvas");
    const b = await c.boundingBox();
    const x0 = b.x + 34, y0 = b.y + b.height * 0.58;
    await page.mouse.move(x0, y0); await page.mouse.down();
    for (let i = 1; i <= 70; i++) {
      const t = i / 70;
      await page.mouse.move(x0 + t * (b.width - 80), y0 - Math.sin(t * Math.PI * 5) * 26 - Math.sin(t * Math.PI) * 10);
      await pause(14);
    }
    await page.mouse.up();
    await page.mouse.move(x0 + b.width * 0.22, y0 + 22); await page.mouse.down(); await page.mouse.move(x0 + b.width * 0.62, y0 + 18, { steps: 12 }); await page.mouse.up();
    await pause(700);
    await page.click("#sign-done");
    await page.waitForSelector(".rec-card");
    await page.evaluate(async () => { await window.__paySync?.(); window.dispatchEvent(new HashChangeEvent("hashchange")); }); // sent: the record says so
    await page.waitForFunction(() => /Saved to the store/.test(document.querySelector(".rec-status")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
    await cap("Saved and locked: nobody can change or delete it.", 2600);
    await page.evaluate(() => window.scrollBy({ top: 320, behavior: "smooth" })); await pause(1500);

    // The boss link: Dashboard and Records, behind the owner's PIN.
    await cap("The boss opens the boss link, behind the owner's PIN.", 0);
    await page.goto(local(store.ownerLink));
    await page.waitForSelector("#pin-title");
    await cap("The boss opens the boss link, behind the owner's PIN.", 1200);
    const pin = async () => { for (const d of "2468") { await page.click(`.pin-key[data-d="${d}"]`); await pause(170); } };
    await pin(); await page.click("#pin-ok");
    await page.waitForFunction(() => /again/.test(document.getElementById("pin-title")?.textContent || ""));
    await pin(); await page.click("#pin-ok");
    await page.waitForSelector("#od-today");
    await page.evaluate(() => window.__paySync?.()); await page.click("#nav-owner"); await page.waitForSelector("#od-today");
    await page.waitForFunction(() => /1,250\.00/.test(document.querySelector("#od-today strong")?.textContent || ""), null, { timeout: 15000 });
    await cap("The payment is already on the boss's dashboard: today, this week, this month.", 3000);
    await scrollTo("#od-by-supplier"); await pause(900);
    await cap("Totals by supplier, for any dates.", 2200);
    await cap("Download the PDF for the accountant, with every signature.", 600);
    await page.evaluate(() => document.getElementById("od-pdf")?.scrollIntoView({ behavior: "smooth", block: "center" })); await pause(900);
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#od-pdf")]);
    const pdfFile = path.join(TMP, "report.pdf");
    await dl.saveAs(pdfFile);
    await pause(900);
    // The top of the PDF's first page (the store, dates, total and the payment with its signature), big enough to read.
    // (At 150 dpi a page is the report's own 1275 px canvas: shown as its left and right halves, one above the other.)
    execFileSync("pdftoppm", ["-png", "-r", "150", "-f", "1", "-l", "1", "-x", "40", "-y", "40", "-W", "640", "-H", "300", "-singlefile", pdfFile, path.join(TMP, "left")]);
    execFileSync("pdftoppm", ["-png", "-r", "150", "-f", "1", "-l", "1", "-x", "640", "-y", "40", "-W", "600", "-H", "300", "-singlefile", pdfFile, path.join(TMP, "right")]);
    pdfPng = "left.png";
    const b64 = (f) => fs.readFileSync(path.join(TMP, f)).toString("base64");
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#3a3f36;display:grid;place-items:start center;min-height:100vh">
      <div style="width:100%;padding:70px 10px 0;box-sizing:border-box"><p style="margin:0 0 10px;color:#e8efe9;font:700 15px -apple-system,Segoe UI,Roboto,sans-serif;text-align:center">marlon-pay-report.pdf</p>
      <img src="data:image/png;base64,${b64("left.png")}" style="width:100%;display:block;border-radius:6px 6px 0 0;background:#fff">
      <img src="data:image/png;base64,${b64("right.png")}" style="width:100%;display:block;border-radius:0 0 6px 6px;border-top:2px dashed #cfc8b8;box-shadow:0 10px 30px rgba(0,0,0,.45);background:#fff"></div></body></html>`);
    await cap(`The PDF: ${SAMPLE.store}, ${SAMPLE.invoice}, $${SAMPLE.amount}, with the supplier's signature.`, 3400);
    await cap("Marlon Pay. The signed cash-payout book for stores.", 2800);
  } finally {
    await cdp.send("Page.stopScreencast").catch(() => {});
    const endT = Date.now() / 1000;
    await ctx.close(); await browser.close(); await appDev.stop(); await payDev.stop();
    fs.rmSync(payState, { recursive: true, force: true }); fs.rmSync(appState, { recursive: true, force: true });
    if (frames.length) {
      const mp4 = path.join(OUT, "marlon-pay-demo.mp4");
      const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, ((frames[i + 1]?.t ?? endT) - f.t)).toFixed(3)}`).join("\n") + `\nfile '${frames[frames.length - 1].file}'\n`;
      fs.writeFileSync(path.join(TMP, "list.txt"), list);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", path.join(TMP, "list.txt"),
        "-vf", "scale=540:1168:flags=lanczos,setsar=1,fps=30", "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", mp4]);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "20", "-i", mp4, "-frames:v", "1", "-q:v", "4", path.join(OUT, "marlon-pay-demo-poster.jpg")]);
      console.log("frames:", frames.length, "· video:", mp4, fs.statSync(mp4).size, "bytes");
      for (const [t, c] of marks) console.log(`  ${t}s  ${c}`);
    }
    fs.rmSync(TMP, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });

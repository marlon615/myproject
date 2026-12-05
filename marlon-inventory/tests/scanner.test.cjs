/**
 * The barcode scanner, tested the way phones use it, in two browser engines:
 *   - Chromium (Android Chrome's engine) through Playwright, and
 *   - WebKit (Safari's engine) through WebKitWebDriver + Xvfb when installed (apt: webkit2gtk-driver xvfb).
 * The page is served with the app's real security rules (CSP from public/_headers).
 *
 * Cases:
 *   - drawn barcodes shown as a live camera: blurry, grainy, tilted, portrait, small, outside the aim box, 1080p;
 *   - 12 real phone photos of product barcodes (tests/fixtures/barcodes) shown as a live camera;
 *   - the same photos through "Take a photo" with the live camera refused;
 *   - "Take a photo" in a browser with no camera API at all;
 *   - WebAssembly blocked by the page's rules (as on old browsers): the JavaScript reader must take over.
 *
 *   node tests/scanner.test.cjs              (both engines; WebKit skipped with a note if not installed)
 *   node tests/scanner.test.cjs chromium     (one engine)
 */
const http = require("http"), fs = require("fs"), path = require("path"), { execSync, spawn } = require("child_process");
const { chromium } = require("playwright");
const PUB = path.join(__dirname, "..", "public"), FIX = path.join(__dirname, "fixtures", "barcodes");
const ONLY = process.argv[2], PICK = process.env.CASE ? new RegExp(process.env.CASE) : null; // CASE=regex runs only matching cases
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const TYPES = { ".js": "text/javascript", ".html": "text/html", ".wasm": "application/wasm", ".webp": "image/webp", ".json": "application/json" };
const CSP = /Content-Security-Policy:\s*(.+)/.exec(fs.readFileSync(path.join(PUB, "_headers"), "utf8"))[1].trim();
const PHOTOS = JSON.parse(fs.readFileSync(path.join(FIX, "list.json"), "utf8"));
const same = (got, want) => !!got && (got === want || got === want.replace(/^0(\d{12})$/, "$1"));

const DRAWN = [
  { name: "camera 1280×720, soft-focus grainy barcode tilted 4°", w: 1280, h: 720, module: 3, blur: 1.0, tilt: 4 },
  { name: "phone reader exists but finds nothing (as on some phones)", w: 1280, h: 720, module: 3, blur: 0.6, tilt: 2, native: "broken" },
  { name: "portrait video 720×1280 (phone held upright), tilted −3°", w: 720, h: 1280, module: 3, blur: 0.9, tilt: -3 },
  { name: "barcode held near the top, outside the aim box", w: 1280, h: 720, module: 3, blur: 0.5, tilt: 0, y: 0.12 },
  { name: "1920×1080 camera, tilted 3°", w: 1920, h: 1080, module: 3, blur: 1.0, tilt: 3 },
  { name: "small barcode far away (2 px bars)", w: 1280, h: 720, module: 2, blur: 0.8, tilt: 0 },
];
const CASES = [
  ...DRAWN.map((c) => ({ ...c, kind: "drawn", want: "5901234123457" })),
  ...PHOTOS.map((p) => ({ kind: "photo-camera", name: `real photo as live camera: ${p.file}`, file: p.file, want: p.code })),
  ...PHOTOS.map((p) => ({ kind: "photo-file", name: `real photo through "Take a photo" (camera refused): ${p.file}`, file: p.file, want: p.code, camera: "denied" })),
  { kind: "photo-file", name: '"Take a photo" in a browser with no camera API', file: PHOTOS[1].file, want: PHOTOS[1].code, camera: "none" },
  { kind: "drawn", name: "WebAssembly blocked: JavaScript reader takes over (tilted 4°)", w: 1280, h: 720, module: 3, blur: 1.0, tilt: 4, want: "5901234123457", nowasm: true },
  { kind: "photo-camera", name: "WebAssembly blocked: real photo as live camera", file: PHOTOS[1].file, want: PHOTOS[1].code, nowasm: true },
  { kind: "photo-file", name: "WebAssembly blocked: real photo through Take a photo", file: PHOTOS[2].file, want: PHOTOS[2].code, nowasm: true, camera: "denied" },
];

/** Runs inside the page: sets up the fake camera (or none), starts the scanner, returns what it read. */
async function inPage(c) {
  const T0 = performance.now(), LIMIT = 10000;
  const loadImg = async (src) => { const i = new Image(); i.src = src; await i.decode(); return i; };
  let cv = null;
  if (c.kind === "drawn") {
    const code = c.want, L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
    const G = L.map((s) => s.split("").map((b) => (b === "0" ? "1" : "0")).reverse().join("")), R = L.map((s) => s.split("").map((b) => (b === "0" ? "1" : "0")).join(""));
    const P = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"][+code[0]];
    let bits = "101"; for (let i = 1; i <= 6; i++) bits += (P[i - 1] === "L" ? L : G)[+code[i]]; bits += "01010"; for (let i = 7; i <= 12; i++) bits += R[+code[i]]; bits += "101";
    const bw = bits.length * c.module, bh = Math.round(bw * 0.45), cy = c.h * (c.y ?? 0.5);
    cv = document.createElement("canvas"); cv.width = c.w; cv.height = c.h;
    const frames = Array.from({ length: 4 }, () => {
      const f = document.createElement("canvas"); f.width = c.w; f.height = c.h; const y = f.getContext("2d");
      y.fillStyle = "#8a8578"; y.fillRect(0, 0, c.w, c.h);
      y.save(); y.translate(c.w / 2, cy); y.rotate((c.tilt * Math.PI) / 180); y.filter = `blur(${c.blur}px)`;
      y.fillStyle = "#f4f1ea"; y.fillRect(-bw / 2 - 12 * c.module, -bh / 2 - 8, bw + 24 * c.module, bh + 16);
      y.fillStyle = "#1a1a1a"; for (let i = 0; i < bits.length; i++) if (bits[i] === "1") y.fillRect(-bw / 2 + i * c.module, -bh / 2, c.module, bh);
      y.restore(); y.filter = "none";
      for (let i = 0; i < 2500; i++) { const g = (Math.random() * 255) | 0; y.fillStyle = `rgba(${g},${g},${g},0.18)`; y.fillRect(Math.random() * c.w, Math.random() * c.h, 2, 2); }
      return f;
    });
    let fi = 0; const x = cv.getContext("2d"); const draw = () => x.drawImage(frames[fi++ % 4], 0, 0); draw(); setInterval(draw, 100);
  } else if (c.kind === "photo-camera") {
    // The real photo as the camera sees it: at its own size (they were taken with phone cameras) in the middle of a
    // 1280×720 picture whose surroundings carry on in the label's own edge colour, with fine sensor noise.
    const img = await loadImg(`/fixtures/${c.file}`), W = 1280, H = 720, iw = img.naturalWidth, ih = img.naturalHeight;
    const t = document.createElement("canvas"); t.width = iw; t.height = ih; const tx = t.getContext("2d"); tx.drawImage(img, 0, 0);
    let er = 0, eg = 0, eb = 0, en = 0;
    for (const xx of [0, 1, iw - 2, iw - 1]) { const d = tx.getImageData(xx, 0, 1, ih).data; for (let i = 0; i < d.length; i += 4) { er += d[i]; eg += d[i + 1]; eb += d[i + 2]; en++; } }
    const edge = `rgb(${(er / en) | 0},${(eg / en) | 0},${(eb / en) | 0})`;
    cv = document.createElement("canvas"); cv.width = W; cv.height = H; const x = cv.getContext("2d");
    const frames = Array.from({ length: 4 }, () => {
      const f = document.createElement("canvas"); f.width = W; f.height = H; const y = f.getContext("2d");
      y.fillStyle = edge; y.fillRect(0, 0, W, H); y.drawImage(img, Math.round((W - iw) / 2), Math.round((H - ih) / 2));
      const px = y.getImageData(0, 0, W, H), d = px.data;
      for (let i = 0; i < d.length; i += 4) { const nz = (Math.random() - 0.5) * 16; d[i] += nz; d[i + 1] += nz; d[i + 2] += nz; }
      y.putImageData(px, 0, 0); return f;
    });
    let fi = 0; const draw = () => x.drawImage(frames[fi++ % 4], 0, 0);
    draw(); setInterval(draw, 100);
  }
  if (c.camera === "none") { try { Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true }); } catch { navigator.mediaDevices.getUserMedia = undefined; } }
  else if (c.camera === "denied") navigator.mediaDevices.getUserMedia = async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); };
  else navigator.mediaDevices.getUserMedia = async () => cv.captureStream(10);
  if (c.native === "broken") window.BarcodeDetector = class { static async getSupportedFormats() { return ["ean_13", "qr_code"]; } async detect() { return []; } };
  else delete window.BarcodeDetector;

  const { startScanner } = await import("/js/scan.js");
  const video = document.getElementById("v");
  return await new Promise(async (ok) => {
    let stop, tip = "";
    const timer = setTimeout(() => { stop?.(); ok({ code: null, ms: LIMIT, frames: self.__scanFrames, tip: document.querySelector(".camtip")?.textContent }); }, LIMIT);
    stop = await startScanner(video, (got) => { clearTimeout(timer); ok({ code: got, ms: Math.round(performance.now() - T0), frames: self.__scanFrames, tip }); });
    tip = document.querySelector(".camtip")?.hidden === false ? document.querySelector(".camtip").textContent : "";
    if (c.kind === "photo-file") {
      // What the phone does after "Take a photo": the file input gets the photo and fires change.
      const blob = await (await fetch(`/fixtures/${c.file}`)).blob();
      const input = document.querySelector(".camfile"), dt = new DataTransfer();
      dt.items.add(new File([blob], c.file, { type: blob.type }));
      input.files = dt.files; input.dispatchEvent(new Event("change"));
    }
  });
}

// ── Engines ─────────────────────────────────────────────────────────────────────────────────────────────────────────
async function chromiumEngine() {
  const browser = await chromium.launch();
  return { name: "Chromium", close: () => browser.close(), run: async (url, c) => { const pg = await browser.newPage(); try { await pg.goto(url); return await pg.evaluate(inPage, c); } finally { await pg.close(); } } };
}
async function webkitEngine() {
  try { execSync("command -v WebKitWebDriver && command -v Xvfb", { stdio: "ignore" }); } catch { return null; }
  const MB = ["/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser", "/usr/lib/aarch64-linux-gnu/webkit2gtk-4.1/MiniBrowser"].find((f) => fs.existsSync(f));
  if (!MB) return null;
  const disp = `:${90 + Math.floor(Math.random() * 9)}`, port = 4500 + Math.floor(Math.random() * 400);
  const xv = spawn("Xvfb", [disp, "-screen", "0", "1280x1024x24"], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 800));
  const drv = spawn("WebKitWebDriver", [`--port=${port}`], { stdio: "ignore", env: { ...process.env, DISPLAY: disp } });
  await new Promise((r) => setTimeout(r, 800));
  const D = `http://127.0.0.1:${port}`;
  const j = async (m, p, b) => (await (await fetch(D + p, { method: m, headers: { "content-type": "application/json" }, body: b && JSON.stringify(b) })).json()).value;
  return {
    name: "WebKit (Safari engine)",
    close: async () => { drv.kill(); xv.kill(); },
    run: async (url, c) => {
      const s = await j("POST", "/session", { capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary: MB, args: ["--automation", "--enable-media-stream=true"] } } } });
      if (!s?.sessionId) throw new Error("WebKit session: " + JSON.stringify(s));
      const id = s.sessionId;
      try {
        await j("POST", `/session/${id}/timeouts`, { script: 60000, pageLoad: 30000 });
        await j("POST", `/session/${id}/url`, { url });
        return await j("POST", `/session/${id}/execute/async`, { script: `const done = arguments[arguments.length - 1]; (${inPage})(${JSON.stringify(c)}).then(done, (e) => done({ code: null, err: String(e && (e.stack || e)) }));`, args: [] });
      } finally { await j("DELETE", `/session/${id}`); }
    },
  };
}

(async () => {
  const srv = http.createServer((q, r) => {
    const u = new URL(q.url, "http://x"), p = u.pathname;
    if (p === "/") {
      // The app's real rules; "nowasm" removes the WebAssembly permission, as an old browser that doesn't know it would.
      const csp = u.searchParams.has("nowasm") ? CSP.replace(" 'wasm-unsafe-eval'", "") : CSP;
      r.writeHead(200, { "content-type": "text/html", "content-security-policy": csp });
      return r.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/css/inv.css"><div class="scanbox"><video id="v"></video></div>');
    }
    const f = p.startsWith("/fixtures/") ? path.join(FIX, p.slice(10)) : path.join(PUB, p);
    if (!f.startsWith(PUB) && !f.startsWith(FIX)) { r.writeHead(404); return r.end(); }
    fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { "content-type": TYPES[path.extname(f)] || (f.endsWith(".css") ? "text/css" : "application/octet-stream") }); r.end(b); });
  }).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const engines = [];
  if (!ONLY || ONLY === "chromium") engines.push(await chromiumEngine());
  if (!ONLY || ONLY === "webkit") { const wk = await webkitEngine(); if (wk) engines.push(wk); else console.log("NOTE  WebKit not installed here (apt: webkit2gtk-driver xvfb) — Safari-engine cases skipped"); }
  for (const eng of engines) {
    console.log(`\n── ${eng.name} ──`);
    for (const c of CASES.filter((x) => !PICK || PICK.test(x.name))) {
      let res;
      try { res = await Promise.race([eng.run(base + (c.nowasm ? "?nowasm" : ""), c), new Promise((_, no) => setTimeout(() => no(new Error("hung: no answer in 30 s")), 30000))]); } catch (e) { res = { code: null, err: e.message }; }
      const ok = same(res?.code, c.want);
      const extra = ok ? `read in ${(res.ms / 1000).toFixed(1)} s${res.frames ? ` (${res.frames} frames)` : ""}` : res?.err || `got ${res?.code ?? "nothing"} in ${(res?.ms ?? 0) / 1000} s (${res?.frames ?? 0} frames), want ${c.want}${res?.tip ? `; tip: ${res.tip}` : ""}`;
      check(ok, `${eng.name}: ${c.name}`, extra);
      if (c.camera === "denied" && c.kind === "photo-file" && c.file === PHOTOS[0].file) check(/isn't allowed/.test(res?.tip || ""), `${eng.name}: camera refused → the box says so and offers Take a photo`, res?.tip);
      if (c.camera === "none") check(/can't show the live camera/.test(res?.tip || ""), `${eng.name}: no camera API → the box says so and offers Take a photo`, res?.tip);
    }
    await eng.close();
  }
  srv.close();
  console.log(failures ? `\n${failures} scanner check(s) failed` : "\nAll scanner checks passed");
  process.exit(failures ? 1 : 0);
})();

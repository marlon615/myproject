/**
 * The camera scanner under iPhone-like conditions (Chromium with the phone's reader removed or broken, a real camera
 * size, the barcode small, soft-focus, grainy and tilted). Each case must read within a few seconds.
 *   node tests/scanner.test.cjs            (the app's scanner)
 *   node tests/scanner.test.cjs old.js     (compare another scanner file)
 */
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const PUB = path.join(__dirname, "..", "public"), OTHER = process.argv[2];
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
const TYPES = { ".js": "text/javascript", ".html": "text/html" };
const CASES = [
  { name: "iPhone camera 1280×720, soft-focus grainy barcode tilted 4°, no phone reader", w: 1280, h: 720, module: 3, blur: 1.0, tilt: 4, native: "none" },
  { name: "phone reader exists but finds nothing (as on some iPhones)", w: 1280, h: 720, module: 3, blur: 0.6, tilt: 2, native: "broken" },
  { name: "portrait video 720×1280 (iPhone held upright), tilted −3°", w: 720, h: 1280, module: 3, blur: 0.9, tilt: -3, native: "none" },
  { name: "barcode held near the top, outside the aim box", w: 1280, h: 720, module: 3, blur: 0.5, tilt: 0, y: 0.12, native: "none" },
  { name: "1920×1080 camera, tilted 3°", w: 1920, h: 1080, module: 3, blur: 1.0, tilt: 3, native: "none" },
  { name: "small barcode far away (2 px bars, 15% of the picture)", w: 1280, h: 720, module: 2, blur: 0.8, tilt: 0, native: "none" },
];
(async () => {
  const srv = http.createServer((q, r) => {
    const p = q.url.split("?")[0];
    if (p === "/") { r.writeHead(200, { "content-type": "text/html" }); return r.end("<!doctype html><video id=v></video>"); }
    const f = p === "/js/scan-under-test.js" ? (OTHER ? path.resolve(OTHER) : path.join(PUB, "js/scan.js")) : path.join(PUB, p);
    if (!f.startsWith(PUB) && f !== path.resolve(OTHER || "")) { r.writeHead(404); return r.end(); }
    fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(b); });
  }).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  try {
    for (const c of CASES) {
      const pg = await browser.newPage();
      await pg.goto(base);
      const res = await pg.evaluate(async (c) => {
        const code = "5901234123457";
        const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
        const G = L.map((s) => s.split("").map((b) => (b === "0" ? "1" : "0")).reverse().join("")), R = L.map((s) => s.split("").map((b) => (b === "0" ? "1" : "0")).join(""));
        const P = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"][+code[0]];
        let bits = "101"; for (let i = 1; i <= 6; i++) bits += (P[i - 1] === "L" ? L : G)[+code[i]]; bits += "01010"; for (let i = 7; i <= 12; i++) bits += R[+code[i]]; bits += "101";
        const cv = document.createElement("canvas"); cv.width = c.w; cv.height = c.h; const x = cv.getContext("2d");
        const bw = bits.length * c.module, bh = Math.round(bw * 0.45), cy = c.h * (c.y ?? 0.5);
        // Four camera pictures drawn once (each with its own grain), shown in turn like a live camera.
        const frames = Array.from({ length: 4 }, () => {
          const f = document.createElement("canvas"); f.width = c.w; f.height = c.h; const y = f.getContext("2d");
          y.fillStyle = "#8a8578"; y.fillRect(0, 0, c.w, c.h); // a counter top
          y.save(); y.translate(c.w / 2, cy); y.rotate((c.tilt * Math.PI) / 180); y.filter = `blur(${c.blur}px)`;
          y.fillStyle = "#f4f1ea"; y.fillRect(-bw / 2 - 12 * c.module, -bh / 2 - 8, bw + 24 * c.module, bh + 16);
          y.fillStyle = "#1a1a1a"; for (let i = 0; i < bits.length; i++) if (bits[i] === "1") y.fillRect(-bw / 2 + i * c.module, -bh / 2, c.module, bh);
          y.restore(); y.filter = "none";
          for (let i = 0; i < 2500; i++) { const g = (Math.random() * 255) | 0; y.fillStyle = `rgba(${g},${g},${g},0.18)`; y.fillRect(Math.random() * c.w, Math.random() * c.h, 2, 2); }
          return f;
        });
        let fi = 0; const draw = () => x.drawImage(frames[fi++ % 4], 0, 0);
        draw(); setInterval(draw, 100);
        navigator.mediaDevices.getUserMedia = async () => cv.captureStream(10);
        if (c.native === "none") delete window.BarcodeDetector;
        else window.BarcodeDetector = class { static async getSupportedFormats() { return ["ean_13", "qr_code"]; } async detect() { return []; } };
        const { startScanner } = await import("/js/scan-under-test.js");
        const t0 = performance.now();
        return await new Promise(async (ok) => {
          const timer = setTimeout(() => { stop?.(); ok({ code: null, ms: 8000, frames: self.__scanFrames }); }, 8000);
          let stop; try { stop = await startScanner(document.getElementById("v"), (got) => { clearTimeout(timer); ok({ code: got, ms: Math.round(performance.now() - t0), frames: self.__scanFrames }); }); } catch (e) { clearTimeout(timer); ok({ code: null, err: e.message }); }
        });
      }, c);
      check(res.code === "5901234123457", c.name, (res.code ? `read in ${(res.ms / 1000).toFixed(1)} s` : res.err || "not read in 8 s") + (res.frames ? ` (${res.frames} frames, ${Math.round(res.frames / (res.ms / 1000))}/s)` : ""));
      await pg.close();
    }
  } catch (e) { check(false, "scanner run", e.stack); }
  await browser.close(); srv.close();
  console.log(failures ? `\n${failures} scanner check(s) failed` : "\nAll scanner checks passed");
  process.exit(failures ? 1 : 0);
})();

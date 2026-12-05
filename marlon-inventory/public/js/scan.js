/**
 * Barcode scanning on every phone and browser.
 *
 * Two ways to read, both always offered inside the camera box:
 *  1. Live camera (getUserMedia). Each frame's aim box (and often the whole frame) is read by:
 *       - the phone's own reader (BarcodeDetector: Android Chrome) where it exists and works, and
 *       - zxing-cpp compiled to WebAssembly (/vendor/zxing-wasm-reader.js + zxing_reader.wasm): fast and strong on real
 *         camera pictures, so iPhone Safari (which has no reader of its own) reads as well as Android;
 *       - if WebAssembly can't run (very old browsers), the JavaScript ZXing reader instead.
 *     iPhone: the video plays inline and muted (set before the camera is attached), the multi-lens back camera is chosen
 *     where offered (it switches lens to focus close) and the picture is zoomed in a little where allowed, so the barcode
 *     can be held far enough away to be sharp. If nothing reads for a few seconds, a tip says to move back or take a photo.
 *  2. "Take a photo": the phone's own camera app takes a sharp, focused photo (works in every browser, in-app browsers,
 *     and when the live camera isn't allowed), and the photo is read the same way.
 * startScanner never throws: if the live camera can't start, the box explains why and the photo button still works.
 */
const NATIVE = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "itf", "codabar", "qr_code", "data_matrix"];
const WASM_FORMATS = ["EAN-13", "EAN-8", "UPC-A", "UPC-E", "Code128", "Code39", "Code93", "ITF", "Codabar", "QRCode", "DataMatrix"];
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scripts = {};
function loadScript(src, name) {
  return (scripts[src] ||= new Promise((ok, no) => {
    if (self[name]) return ok(self[name]);
    const s = document.createElement("script"); s.src = src;
    s.onload = () => (self[name] ? ok(self[name]) : no(new Error("not loaded"))); s.onerror = () => { delete scripts[src]; no(new Error("The scanner couldn't load.")); };
    document.head.appendChild(s);
  }));
}

// ── Readers: each takes (canvas, ctx) and returns the text or null ────────────────────────────────────────────────
async function nativeReader() {
  if (!("BarcodeDetector" in self)) return null;
  try {
    const have = await BarcodeDetector.getSupportedFormats();
    const fm = NATIVE.filter((f) => have.includes(f));
    if (!fm.length) return null;
    const d = new BarcodeDetector({ formats: fm });
    return async (canvas) => { try { return (await d.detect(canvas))[0]?.rawValue || null; } catch { return null; } };
  } catch { return null; }
}
let wasmP = null;
function wasmReader() {
  return (wasmP ||= (async () => {
    const Z = await loadScript("/vendor/zxing-wasm-reader.js", "ZXingWASM");
    const ready = Z.prepareZXingModule({ overrides: { locateFile: (p, pre) => (p.endsWith(".wasm") ? "/vendor/zxing_reader.wasm" : pre + p) }, fireImmediately: true });
    await Promise.race([ready, sleep(20000).then(() => { throw new Error("slow"); })]);
    // Three ways of turning the picture black-and-white; each copes with different light, print and focus.
    const opts = ["LocalAverage", "GlobalHistogram", "FixedThreshold"].map((binarizer) => ({ formats: WASM_FORMATS, tryHarder: true, maxNumberOfSymbols: 1, binarizer }));
    // Proves WebAssembly really runs here (a page's security rules or an old browser can block it).
    await Z.readBarcodes(new ImageData(8, 8), opts[0]);
    /** mode: 0-2 = one way (live frames take turns), "all" = every way (a still photo) */
    return async (canvas, ctx, mode = "all") => {
      try {
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        for (const o of mode === "all" ? opts : [opts[mode % 3]]) { const r = await Z.readBarcodes(data, o); const t = r.find((x) => x.isValid && x.text)?.text; if (t) return t; }
        return null;
      } catch { return null; }
    };
  })());
}
let jsP = null;
function jsReader() {
  return (jsP ||= (async () => {
    const Z = await loadScript("/vendor/zxing.min.js", "ZXing"), F = Z.BarcodeFormat;
    const make = (formats) => { const h = new Map(); h.set(Z.DecodeHintType.POSSIBLE_FORMATS, formats); h.set(Z.DecodeHintType.TRY_HARDER, true); const r = new Z.MultiFormatReader(); r.setHints(h); return r; };
    const shop = [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR];
    const all = make([...shop, F.QR_CODE, F.DATA_MATRIX]);
    // decodeWithState keeps the hints (decode() would reset them and drop "try harder").
    const read = (src, Bin) => { try { return all.decodeWithState(new Z.BinaryBitmap(new Bin(src))).getText(); } catch { return null; } };
    return (canvas) => { try { const src = new Z.HTMLCanvasElementLuminanceSource(canvas); return read(src, Z.HybridBinarizer) || read(src, Z.GlobalHistogramBinarizer); } catch { return null; } };
  })().catch((e) => { jsP = null; throw e; }));
}
/** The readers to use now: the phone's own, then zxing-cpp; the JavaScript reader only while/if zxing-cpp can't run. */
async function readers() {
  const r = { native: await nativeReader(), wasm: null, js: null };
  const w = wasmReader().then((f) => { r.wasm = f; }, () => {});
  await Promise.race([w, sleep(1500)]);
  if (!r.wasm) { r.js = await jsReader().catch(() => null); w.then(() => { if (r.wasm) r.js = null; }); }
  return r;
}

// ── A still photo (from the phone's camera app or the photo library) ──────────────────────────────────────────────
/** Reads a barcode from an image file. Returns the text or null. */
export async function readPhoto(file, r) {
  r ||= await readers();
  if (!r.wasm) await Promise.race([wasmReader().then((f) => { r.wasm = f; }, () => {}), sleep(4000)]);
  if (!r.wasm && !r.js) r.js = await jsReader().catch(() => null);
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight, c = document.createElement("canvas"), ctx = c.getContext("2d", { willReadFrequently: true });
    // Whole photo, the middle of it in more detail, and a smaller copy; turned a quarter for the JavaScript reader (zxing-cpp turns by itself).
    const got = new Map();
    const tries = [[0, 0, W, H, 2000], [W * 0.2, H * 0.25, W * 0.6, H * 0.5, 2000], [0, 0, W, H, 1000]];
    for (const [sx, sy, sw, sh, max] of tries) for (const turn of r.wasm ? [0] : [0, 90]) {
      const k = Math.min(1, max / Math.max(sw, sh)), w = Math.round(sw * k), h = Math.round(sh * k);
      c.width = turn ? h : w; c.height = turn ? w : h; ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (turn) { ctx.translate(h, 0); ctx.rotate(Math.PI / 2); }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
      if (r.native) { const t = await r.native(c); if (t) return t; }
      for (const mode of r.wasm ? [0, 1, 2] : [0]) {
        const t = r.wasm ? await r.wasm(c, ctx, mode) : r.js ? r.js(c) : null;
        if (t) { got.set(t, (got.get(t) || 0) + 1); if (got.get(t) >= 2) return t; }
      }
    }
    // Read only once: trusted only if no pass read something different.
    return got.size === 1 ? [...got.keys()][0] : null;
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

// ── Live camera ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function openCamera() {
  const gum = (video) => navigator.mediaDevices.getUserMedia({ audio: false, video });
  const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
  let s;
  try { s = await gum({ facingMode: { ideal: "environment" }, ...size }); }
  catch (e) {
    if (e?.name === "NotAllowedError" || e?.name === "SecurityError") throw e;
    try { s = await gum({ facingMode: "environment" }); } catch { s = await gum(true); }
  }
  let multi = false;
  if (IOS) { // iPhone Pro: the plain back camera can't focus closer than ~20 cm; the multi-lens one switches lens to focus close.
    try {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && !/front/i.test(d.label));
      const pick = [/triple/i, /dual wide/i, /dual/i].map((re) => cams.find((d) => re.test(d.label))).find(Boolean);
      if (pick && pick.deviceId !== s.getVideoTracks()[0]?.getSettings?.().deviceId) {
        s.getTracks().forEach((t) => t.stop());
        try { s = await gum({ deviceId: { exact: pick.deviceId }, ...size }); multi = true; } catch { s = await gum({ facingMode: { ideal: "environment" }, ...size }); }
      }
    } catch { /* keep the camera we have */ }
  }
  const track = s.getVideoTracks()[0], caps = track?.getCapabilities?.() || {};
  const adv = [];
  if (caps.focusMode?.includes("continuous")) adv.push({ focusMode: "continuous" });
  if (IOS && caps.zoom && caps.zoom.max >= 1.5) adv.push({ zoom: Math.max(caps.zoom.min || 1, Math.min(caps.zoom.max, multi ? 2 : 1.5)) });
  for (const a of adv) { try { await track.applyConstraints({ advanced: [a] }); } catch { /* not offered */ } }
  return s;
}

const TIP = "Not reading? Hold the phone about 20 cm (8 in) from the barcode so it can focus, or tap Take a photo.";
/** Starts scanning in `video` (inside its camera box) and calls onCode(text) once for the first barcode read. Returns stop(). */
export async function startScanner(video, onCode) {
  const box = video.parentElement;
  const tip = document.createElement("p"); tip.className = "camtip"; tip.hidden = true;
  const btn = document.createElement("button"); btn.type = "button"; btn.className = "btn small camphoto"; btn.textContent = "Take a photo";
  const input = document.createElement("input"); input.type = "file"; input.accept = "image/*"; input.setAttribute("capture", "environment"); input.hidden = true; input.className = "camfile";
  box.append(tip, btn, input);
  const say = (t) => { tip.textContent = t; tip.hidden = !t; };
  let stopped = false, done = false, stream = null, tipTimer = 0;
  const stop = () => { stopped = true; clearTimeout(tipTimer); stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; tip.remove(); btn.remove(); input.remove(); };
  // The code is handed over on the next turn: never before startScanner has returned its stop() to the caller, and a
  // mistake in the caller's onCode shows up as an error instead of being swallowed by the scan loop.
  const finish = (code) => { if (done || stopped || !code) return; done = true; navigator.vibrate?.(60); stop(); setTimeout(() => onCode(String(code).trim()), 0); };
  const rP = readers();

  btn.onclick = () => { input.value = ""; input.click(); };
  input.onchange = async () => {
    const f = input.files?.[0]; if (!f || stopped) return;
    say("Reading the photo…");
    const code = await readPhoto(f, await rP);
    if (code) return finish(code);
    if (!stopped) say("No barcode found in that photo. Take it again with the barcode filling the middle, about 20 cm (8 in) away.");
  };

  video.setAttribute("playsinline", ""); video.setAttribute("webkit-playsinline", ""); video.setAttribute("muted", ""); video.setAttribute("autoplay", "");
  video.muted = true; video.playsInline = true;
  if (!navigator.mediaDevices?.getUserMedia) { say("This browser can't show the live camera. Tap Take a photo, or type the barcode."); return stop; }
  try { stream = await openCamera(); }
  catch (e) {
    if (!stopped) say(e?.name === "NotAllowedError" ? "The camera isn't allowed for this site. Tap Take a photo, or allow the camera in the phone's settings." : "The live camera couldn't start. Tap Take a photo, or type the barcode.");
    return stop;
  }
  if (stopped) { stream.getTracks().forEach((t) => t.stop()); return stop; }
  stream.getVideoTracks()[0]?.addEventListener("ended", () => { if (!stopped && !done) say("The camera stopped. Tap Take a photo, or close and scan again."); });
  video.srcObject = stream;
  await new Promise((ok) => { if (video.readyState >= 1) ok(); else { video.onloadedmetadata = () => ok(); setTimeout(ok, 3000); } });
  await video.play().catch(() => {});
  const r = await rP;
  if (!r.native && !r.wasm && !r.js) say("The scanner couldn't load. Tap Take a photo, or type the barcode.");
  tipTimer = setTimeout(() => { if (!stopped && !done && tip.hidden) say(TIP); }, 7000);

  const box1 = document.createElement("canvas"), c1 = box1.getContext("2d", { willReadFrequently: true });
  const full = document.createElement("canvas"), c2 = full.getContext("2d", { willReadFrequently: true });
  const zoom = document.createElement("canvas"), c3 = zoom.getContext("2d", { willReadFrequently: true });
  let n = 0, fromNative = false;
  const seen = new Map();
  const read = async (canvas, ctx, mode) => { const t = r.native && (await r.native(canvas)); if (t) { fromNative = true; return t; } fromNative = false; return r.wasm ? r.wasm(canvas, ctx, mode) : r.js ? r.js(canvas) : null; };
  (async function loop() {
    while (!stopped) {
      try {
        const w = video.videoWidth, h = video.videoHeight;
        if (w && h && video.readyState >= 2) {
          n++; self.__scanFrames = n; // (frame count, read by the tests)
          // The aim box: the middle 84% wide, 40% high, kept sharp (not shrunk below the camera's detail).
          const sx = Math.round(w * 0.08), sy = Math.round(h * 0.3), sw = w - 2 * sx, sh = Math.round(h * 0.4), k = Math.min(1, 1600 / sw);
          box1.width = Math.round(sw * k); box1.height = Math.round(sh * k);
          // The JavaScript reader can't read slanted barcodes well, so for it frames take turns straight and turned 5° each way.
          const turn = r.wasm || r.native ? 0 : [0, 5, -5][n % 3];
          c1.setTransform(1, 0, 0, 1, 0, 0);
          if (turn) { c1.translate(box1.width / 2, box1.height / 2); c1.rotate((turn * Math.PI) / 180); c1.translate(-box1.width / 2, -box1.height / 2); }
          c1.drawImage(video, sx, sy, sw, sh, 0, 0, box1.width, box1.height);
          let code = await read(box1, c1, n);
          if (!code && r.wasm && n % 3 === 0) { // the middle of the box enlarged twice, for a small or far-away barcode
            const zx = Math.round(w * 0.25), zy = Math.round(h * 0.38), zw = Math.round(w * 0.5), zh = Math.round(h * 0.24), zk = Math.min(2, 1600 / zw);
            zoom.width = Math.round(zw * zk); zoom.height = Math.round(zh * zk);
            c3.imageSmoothingQuality = "high"; c3.drawImage(video, zx, zy, zw, zh, 0, 0, zoom.width, zoom.height);
            code = await read(zoom, c3, n / 3);
          }
          if (!code && n % (r.wasm ? 2 : 4) === 0) { // the whole picture, for a barcode held outside the box
            const fk = Math.min(1, 1280 / Math.max(w, h)); full.width = Math.round(w * fk); full.height = Math.round(h * fk);
            c2.drawImage(video, 0, 0, full.width, full.height);
            code = await read(full, c2, n + 1);
          }
          if (code) {
            // A code counts once it has been read twice (a smudged or tilted barcode can, rarely, be misread as another
            // valid code; the same mistake twice is far less likely). The phone's own reader is trusted at once.
            seen.set(code, (seen.get(code) || 0) + 1);
            if (seen.get(code) >= 2 || fromNative) return finish(code);
          }
        } else if (video.paused && !stopped) video.play().catch(() => {});
      } catch { /* one bad frame never stops scanning */ }
      await sleep(r.wasm ? 50 : 80);
    }
  })();
  return stop;
}

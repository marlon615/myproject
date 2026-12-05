/**
 * Barcode scanning with the phone's camera.
 *
 * Built for iPhone Safari as well as Android Chrome:
 *  - the video is set to play inline and muted BEFORE the camera is attached (Safari otherwise shows no frames);
 *  - the camera is asked for a sharp picture (up to 1920 × 1080) and each frame is read twice: the aim box at
 *    full detail (where people hold the barcode), and every fourth frame the whole picture; the aim box is also read turned 5° each way;
 *  - ZXing (kept on the phone at /vendor/zxing.min.js, so it works offline) always reads. The phone's own reader
 *    (BarcodeDetector) is used as well where it exists, but never alone: on some phones it exists yet finds nothing.
 */
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "itf", "codabar", "qr_code", "data_matrix"];
let zxing = null;
function loadZxing() {
  return (zxing ||= new Promise((ok, no) => {
    if (self.ZXing) return ok(self.ZXing);
    const s = document.createElement("script"); s.src = "/vendor/zxing.min.js";
    s.onload = () => ok(self.ZXing); s.onerror = () => { zxing = null; no(new Error("The scanner couldn't load.")); };
    document.head.appendChild(s);
  }));
}
async function nativeReader() {
  if (!("BarcodeDetector" in self)) return null;
  try {
    const have = await BarcodeDetector.getSupportedFormats();
    const fm = FORMATS.filter((f) => have.includes(f));
    if (!fm.length) return null;
    const d = new BarcodeDetector({ formats: fm });
    return async (canvas) => { try { return (await d.detect(canvas))[0]?.rawValue || null; } catch { return null; } };
  } catch { return null; }
}
async function zxingReader() {
  const Z = await loadZxing(), F = Z.BarcodeFormat;
  const make = (formats) => { const hints = new Map(); hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, formats); hints.set(Z.DecodeHintType.TRY_HARDER, true); const r = new Z.MultiFormatReader(); r.setHints(hints); return r; };
  const shop = make([F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR]); // shop barcodes: fast
  const all = make([F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR, F.QR_CODE, F.DATA_MATRIX]);
  // decodeWithState keeps the hints (decode() would reset them, dropping "try harder": the whole picture, tilted barcodes).
  const read = (reader, src, Bin) => { try { return reader.decodeWithState(new Z.BinaryBitmap(new Bin(src))).getText(); } catch { return null; } };
  // Two ways of turning the picture black-and-white: one copes with uneven light, the other with soft focus.
  return (canvas, { qr = false, both = true } = {}) => {
    const src = new Z.HTMLCanvasElementLuminanceSource(canvas), r = qr ? all : shop;
    return read(r, src, Z.HybridBinarizer) || (both ? read(r, src, Z.GlobalHistogramBinarizer) : null);
  };
}


/** Starts the camera in `video` and calls onCode(text) once for the first barcode it reads. Returns stop(). */
export async function startScanner(video, onCode) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser can't use the camera. Type the barcode instead.");
  // Safari: inline + muted must be set before the stream is attached, or the video never gives frames.
  video.setAttribute("playsinline", ""); video.setAttribute("webkit-playsinline", ""); video.setAttribute("muted", ""); video.setAttribute("autoplay", "");
  video.muted = true; video.playsInline = true;
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } }); }
  catch (e) { if (e?.name === "NotAllowedError" || e?.name === "SecurityError") throw e; stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "environment" } }); }
  let stopped = false;
  const stop = () => { stopped = true; stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; };
  const track = stream.getVideoTracks()[0];
  try { if (track?.getCapabilities?.().focusMode?.includes("continuous")) await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch { /* not offered */ }
  video.srcObject = stream;
  await new Promise((ok) => { if (video.readyState >= 1) ok(); else { video.onloadedmetadata = () => ok(); setTimeout(ok, 3000); } });
  await video.play().catch(() => {});
  const [native, zx] = await Promise.all([nativeReader(), zxingReader()]);
  const box = document.createElement("canvas"), boxCtx = box.getContext("2d", { willReadFrequently: true });
  const full = document.createElement("canvas"), fullCtx = full.getContext("2d", { willReadFrequently: true });
  let n = 0;
  (async function loop() {
    while (!stopped) {
      const w = video.videoWidth, h = video.videoHeight;
      if (w && h && !video.paused) {
        n++; self.__scanFrames = n; // (frame count, read by the tests)
        // The aim box (middle 84% wide, middle 40% high) at full detail (not shrunk). Frames take turns
        // reading it straight and turned 5° each way, so a barcode held at a slant reads too.
        const sx = Math.round(w * 0.08), sy = Math.round(h * 0.3), sw = w - 2 * sx, sh = Math.round(h * 0.4), k = Math.min(1, 1920 / sw);
        box.width = Math.round(sw * k); box.height = Math.round(sh * k);
        const turn = [0, 5, -5][n % 3];
        boxCtx.setTransform(1, 0, 0, 1, 0, 0);
        if (turn) { boxCtx.translate(box.width / 2, box.height / 2); boxCtx.rotate((turn * Math.PI) / 180); boxCtx.translate(-box.width / 2, -box.height / 2); }
        boxCtx.drawImage(video, sx, sy, sw, sh, 0, 0, box.width, box.height);
        let code = (native && !turn && (await native(box))) || zx(box, { both: n % 2 === 0 });
        if (!code && n % 4 === 0) { // the whole picture, for a barcode held outside the box
          const fk = Math.min(1, 1280 / Math.max(w, h)); full.width = Math.round(w * fk); full.height = Math.round(h * fk);
          fullCtx.drawImage(video, 0, 0, full.width, full.height);
          code = (native && (await native(full))) || zx(full, { qr: true, both: false });
        }
        if (code && !stopped) { navigator.vibrate?.(60); stop(); onCode(String(code).trim()); return; }
      } else if (video.paused && !stopped) video.play().catch(() => {});
      await new Promise((r) => setTimeout(r, 80));
    }
  })();
  return stop;
}

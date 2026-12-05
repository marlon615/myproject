/**
 * Barcode scanning with the phone's camera. Uses the phone's own barcode reader where the browser has one (Android
 * Chrome), otherwise ZXing (kept on the phone at /vendor/zxing.min.js, so it works offline; iPhone Safari uses this).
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
async function makeDecoder() {
  if ("BarcodeDetector" in self) {
    try {
      const have = await BarcodeDetector.getSupportedFormats();
      const fm = FORMATS.filter((f) => have.includes(f));
      if (fm.length) { const d = new BarcodeDetector({ formats: fm }); return async (canvas) => (await d.detect(canvas))[0]?.rawValue || null; }
    } catch { /* fall back to ZXing */ }
  }
  const Z = await loadZxing();
  const hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E, Z.BarcodeFormat.CODE_128,
    Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.CODE_93, Z.BarcodeFormat.ITF, Z.BarcodeFormat.CODABAR, Z.BarcodeFormat.QR_CODE, Z.BarcodeFormat.DATA_MATRIX]);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  const reader = new Z.MultiFormatReader(); reader.setHints(hints);
  return async (canvas) => {
    try { return reader.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)))).getText(); }
    catch { return null; } finally { reader.reset(); }
  };
}

/** Starts the camera in `video` and calls onCode(text) once for the first barcode it reads. Returns stop(). */
export async function startScanner(video, onCode) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser can't use the camera. Type the barcode instead.");
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  let stopped = false;
  const stop = () => { stopped = true; stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; };
  video.srcObject = stream; video.setAttribute("playsinline", ""); video.muted = true;
  await video.play().catch(() => {});
  const decode = await makeDecoder();
  const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true });
  (async function loop() {
    while (!stopped) {
      const w = video.videoWidth, h = video.videoHeight;
      if (w && h) {
        const cw = Math.min(w, 960), ch = Math.round((h * cw) / w);
        canvas.width = cw; canvas.height = ch; ctx.drawImage(video, 0, 0, cw, ch);
        const code = await decode(canvas);
        if (code && !stopped) { navigator.vibrate?.(60); stop(); onCode(String(code).trim()); return; }
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  })();
  return stop;
}

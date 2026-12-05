/** Draws public/icons/icon.svg into the PNG icons (192, 512, Apple 180) with the pre-installed Chromium. */
const { chromium } = require("playwright"); const fs = require("fs"), path = require("path");
(async () => {
  const svg = fs.readFileSync(path.join(__dirname, "../public/icons/icon.svg"), "utf8"), b = await chromium.launch();
  for (const [n, f, sq] of [[192, "icon-192.png"], [512, "icon-512.png"], [180, "apple-touch-icon.png", 1]]) {
    const p = await b.newPage({ viewport: { width: n, height: n } });
    await p.setContent(`<body style="margin:0;background:${sq ? "#17633f" : "transparent"}">${svg.replace("<svg ", `<svg width="${n}" height="${n}" `).replace(sq ? 'rx="114"' : "@@", 'rx="0"')}</body>`);
    await p.screenshot({ path: path.join(__dirname, "../public/icons", f), omitBackground: !sq }); await p.close();
  }
  await b.close(); console.log("icons ok");
})();

// Builds two stand-alone previews for Marlon to open on his phone (claude.ai pages, private to him):
//   preview/demo/  the app with sample data, running the real server code inside the page (nothing is sent anywhere)
//   preview/site/  the website, with the questions and answers filled in; its form says it is a preview
// Usage: node dev/build-preview.mjs [demo-url]
import { rmSync, mkdirSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME } from '../public/shared/brand.js';
import { faqHtml } from '../src/lib/site.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'preview');
const demoUrl = process.argv[2] || '/demo';
rmSync(out, { recursive: true, force: true });

// Demo
const demo = join(out, 'demo');
mkdirSync(demo, { recursive: true });
cpSync(join(root, 'public'), join(demo, 'public'), { recursive: true });
cpSync(join(root, 'src'), join(demo, 'src'), { recursive: true });
let app = readFileSync(join(root, 'public/app.html'), 'utf8').replaceAll('{{APP}}', APP_NAME);
app = app.replace('<link rel="manifest" href="/public/manifest.webmanifest">\n', '')
  .replace('<link rel="apple-touch-icon" href="/public/icons/icon-192.png">\n', '')
  .replaceAll('href="/public/', 'href="public/').replaceAll('src="/public/', 'src="public/')
  .replace(`<title>${APP_NAME}</title>`, `<title>${APP_NAME} demo</title>\n<meta name="claude:search" content="A working demo of a gas station fuel delivery app with sample stations. Try the station manager's guided truck delivery with a wrong-fuel stop check, tank level warnings and ordering, the owner dashboard with shortages in litres and dollars, and the fuel company and driver side. Clean blue and amber mobile app screens.">`)
  .replace('<script type="module"', '<script>window.FUEL_LOCAL = true;</script>\n<script type="module"');
writeFileSync(join(demo, 'index.html'), app);

// Website
const site = join(out, 'site');
mkdirSync(site, { recursive: true });
const icon = 'data:image/svg+xml;base64,' + readFileSync(join(root, 'public/icons/icon.svg')).toString('base64');
let html = readFileSync(join(root, 'public/index.html'), 'utf8').replace('{{FAQ}}', faqHtml()).replaceAll('{{APP}}', APP_NAME);
html = html.replace('<link rel="apple-touch-icon" href="/public/icons/icon-192.png">\n', '')
  .replaceAll('/public/icons/icon.svg', icon)
  .replaceAll('href="/demo"', `href="${demoUrl}" target="_blank" rel="noopener"`)
  .replace(/<title>([^<]*)<\/title>/, `<title>$1</title>\n<meta name="claude:search" content="A preview of the sales website for a fuel delivery checking app for gas stations: the problem with paper delivery tickets and short drops, the step-by-step guided delivery, shortages in litres and dollars, the owner dashboard, tank gauges, a fuel company section, a long questions and answers list and a demo request form. Deep navy and amber design.">`)
  .replace('<script type="module" src="/public/site.js"></script>', `<script>window.FUEL_PREVIEW = true;</script>\n<script type="module">\n${readFileSync(join(root, 'public/site.js'), 'utf8')}\n</script>`);
writeFileSync(join(site, 'index.html'), html);
console.log('preview/demo and preview/site ready');

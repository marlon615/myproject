// Drives the real screens in a simulated browser (happy-dom): the demo, the station app with a full delivery,
// the owner dashboard, the fuel company and driver side, and the website. Run node dev/server.mjs first.
// happy-dom has no camera, canvas drawing, voice or service worker, so those parts are checked elsewhere or by hand.
import { Browser } from '/tmp/hd/node_modules/happy-dom/lib/index.js';
const base = process.env.BASE || 'http://localhost:8788';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = new Browser({ settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true, navigator: { userAgent: 'Mozilla/5.0 (iPhone)' } } });
const errors = [];
async function open(path) {
  const page = browser.newPage();
  page.virtualConsolePrinter.addEventListener('print', () => {
    for (const l of page.virtualConsolePrinter.readAsString().split('\n')) if (/error/i.test(l)) errors.push(l.slice(0, 300));
    page.virtualConsolePrinter.clear();
  });
  await page.goto(base + path);
  await sleep(1500);
  page.mainFrame.window.__page = page;
  return page.mainFrame.window;
}
async function reopen(w, path) { const page = w.__page; await page.goto(base + path); await sleep(1500); page.mainFrame.window.__page = page; return page.mainFrame.window; }
const all = (w, sel) => [...w.document.querySelectorAll(sel)];
const btn = (w, text) => all(w, 'button, a').find((b) => b.textContent.replace(/\s+/g, ' ').trim().startsWith(text));
const text = (w) => w.document.body.textContent.replace(/\s+/g, ' ').trim();
const fails = [];
let n = 0;
const check = (ok, msg) => { n++; console.log(ok ? 'PASS' : 'FAIL', msg); if (!ok) fails.push(msg); };
const click = async (w, label, ms = 250) => { const b = btn(w, label); if (!b) { check(false, `button "${label}" found`); return false; } b.click(); await sleep(ms); return true; };
const type = (w, el, v) => { el.value = String(v); el.dispatchEvent(new w.Event('input', { bubbles: true })); el.dispatchEvent(new w.Event('change', { bubbles: true })); };

// ---------- the demo chooser ----------
let w = await open('/demo');
check(text(w).includes('See it in action'), 'demo chooser shows');
check(['Station manager', 'Owner', 'Fuel company', 'Driver'].every((x) => text(w).includes(x)), 'four demo views offered');
check(all(w, 'details.q').length >= 45, `questions and answers in the demo: ${all(w, 'details.q').length}`);
const search = w.document.querySelector('.faq input[type=search]');
type(w, search, 'gauge');
check(all(w, 'details.q').length >= 2 && all(w, 'details.q').length < 10, `question search narrows the list: ${all(w, 'details.q').length}`);

// ---------- station ----------
await click(w, 'Station manager', 1500);
check(text(w).includes('Northgate Service Station'), 'station app opens on Northgate');
check(/Diesel runs out (today|tomorrow|[A-Z][a-z]+day)\. Order (today|now)\./.test(text(w)), 'diesel run-out warning shows');
check(text(w).includes('Coastal Petroleum loaded'), 'truck on the way banner shows');
check(all(w, '.tank').length === 3, 'three tank cards');
check(text(w).includes("Truck's here"), "Truck's here button");

// Morning readings
(btn(w, "Add this morning's readings") || btn(w, 'Add another')).click(); await sleep(300);
if (!w.document.querySelector('.reading')) console.log(errors.slice(-5).join('\n'));
const rin = all(w, '.reading input[type=number]');
check(rin.length === 3, 'a reading box per tank');
type(w, rin[0], 120);
check(/= [\d,]+ L/.test(w.document.querySelector('.reading .conv').textContent), 'stick depth turns into litres: ' + w.document.querySelector('.reading .conv').textContent);
type(w, all(w, 'input').find((i) => i.placeholder === 'Your name'), 'Kim');
await click(w, 'Save readings', 600);
check(text(w).includes("This morning's readings are in") || text(w).includes('tanks still to dip today'), 'readings saved, back on today');

// Order
w.document.querySelectorAll('nav.tabs button')[1].click(); await sleep(400);
check(text(w).includes('Order fuel'), 'order screen');
const lines = all(w, '.orderline input');
check(lines.length === 3, 'one line per fuel');
check(Number(lines[2].value) > 0, `diesel order suggested: ${lines[2].value} L`);
check(w.document.querySelector('.preview').textContent.includes('Fuel order from Northgate Service Station'), 'order message preview');
check(!!btn(w, 'Send by WhatsApp to Coastal Petroleum') && !!btn(w, 'Send to Coastal Petroleum in the app'), 'WhatsApp and in-app send buttons');
await click(w, 'Save and copy the order', 600);
check(/FO-[A-Z0-9]+ · for/.test(text(w)), 'order logged in the list');

// Delivery: the whole guided flow
w.document.querySelectorAll('nav.tabs button')[0].click(); await sleep(400);
await click(w, "Truck's here", 500);
check(text(w).includes('Who brought the fuel?'), 'step 1: who brought it');
check(text(w).includes('loading ticket is already filled in'), 'truck sent through the app is recognised');
await click(w, 'Next: the ticket', 400);
check(text(w).includes("The driver's ticket"), 'step 2: ticket');
check(all(w, '.comp').length === 3, 'loading ticket compartments carried over from the driver');
type(w, all(w, 'input').find((i) => i.parentElement && i.previousElementSibling?.textContent === 'Ticket number') || all(w, 'input')[0], '52188');
await click(w, 'Next: right fuel, right tank', 400);
check(text(w).includes('Right fuel, right tank'), 'step 3: fuel check');
const pick = (i, tankName) => { const sel = all(w, '.matchrow select')[i]; const opt = [...sel.options].find((o) => o.textContent.startsWith(tankName)); sel.value = opt.value; sel.dispatchEvent(new w.Event('change', { bubbles: true })); };
pick(2, 'Tank 1'); await sleep(200); // compartment 3 is Premium 90; Tank 1 holds Regular 87
check(!!w.document.querySelector('.stop-bg:not(.go)') && text(w).includes('STOP'), 'wrong tank shows STOP');
check(text(w).includes('Compartment 3 is Premium 90. Tank 1 holds Regular 87.'), 'STOP says what is wrong');
await click(w, 'I understand', 200);
check(!all(w, '.matchrow')[2].classList.contains('ok'), 'wrong pick is not accepted');
await click(w, 'Next: dip before', 200);
check(text(w).includes('Right fuel, right tank'), 'cannot move on until every compartment matches');
pick(0, 'Tank 1'); await sleep(100); w.document.querySelector('.stop-bg')?.remove();
pick(1, 'Tank 1'); await sleep(100); w.document.querySelector('.stop-bg')?.remove();
pick(2, 'Tank 2'); await sleep(100); w.document.querySelector('.stop-bg')?.remove();
check(all(w, '.matchrow.ok').length === 3, 'all three compartments matched');
await click(w, 'Next: dip before', 400);
check(text(w).includes('Dip before the hose goes on'), 'step 4: dip before');
let dips = all(w, '.reading input[type=number]');
check(dips.length === 2, 'two tanks to dip');
type(w, dips[0], 90); type(w, dips[1], 100);
await click(w, 'Saved. The hose can go on', 400);
check(text(w).includes('Fuel going in'), 'step 5: fuel going in');
const sold = all(w, '.card input[type=number]');
type(w, sold[0], 60);
await click(w, 'The drop is finished', 400);
check(text(w).includes('Let the fuel settle') && /\d+:\d\d/.test(w.document.querySelector('.clock').textContent), 'step 6: settle countdown');
check(btn(w, 'Dip the tanks now').disabled, 'cannot dip again before the wait');
await click(w, 'Skip the wait', 200);
[...w.document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Skip the wait').click(); await sleep(400); // confirm in the dialog
check(text(w).includes('Dip again, after it settled'), 'step 7: dip after');
dips = all(w, '.reading input[type=number]');
// Tank 1 (Regular): set an after-dip that comes up short; Tank 2 (Premium): about right.
const litresAt = (el) => Number((el.closest('.reading').querySelector('.conv').textContent.match(/[\d,]+/) || ['0'])[0].replace(/,/g, ''));
type(w, dips[0], 150); type(w, dips[1], 135);
await click(w, 'Next: see the result', 500);
check(text(w).includes('Ticket') && all(w, '.resline').length === 2, 'step 8: result per tank');
const banner = w.document.querySelector('.result');
check(!!banner && /^(Short [\d,]+ L|All there|More than the ticket)/.test(banner.textContent), 'result banner: ' + banner?.textContent);
await click(w, 'Next: signatures', 400);
check(text(w).includes('Station manager') && text(w).includes('Driver would not sign'), 'step 9: sign');
const sigs = all(w, '.typed-sig');
check(sigs.length === 2, 'signature boxes (typed, as this test browser cannot draw)');
await click(w, 'Save the delivery', 300);
check(text(w).includes('Ask the driver to sign') || text(w).includes('Please sign'), 'cannot save without signatures');
type(w, sigs[0], 'Andre Brown'); type(w, sigs[1], 'Kim Lewis');
await click(w, 'Save the delivery', 1500);
check(text(w).includes('Delivery saved'), 'delivery saved');
const res2 = w.document.querySelector('.result')?.textContent || '';
if (/Short/.test(res2)) {
  check(!!btn(w, 'Send by WhatsApp to Coastal Petroleum') && !!btn(w, 'Copy the message'), 'shortage: send the proof buttons');
}
await click(w, 'Back to today', 500);
check(all(w, '.listrow').length >= 1 && text(w).includes('Recent deliveries'), 'new delivery listed on today');

// More: tanks, stickers, gauge, Q&A
w.document.querySelectorAll('nav.tabs button')[3].click(); await sleep(300);
await click(w, 'Tanks', 300);
check(all(w, '.listrow').length === 3, 'tank list');
await click(w, 'Add a tank', 300);
type(w, all(w, 'input[type=number]')[0], 15000);
const dims = all(w, 'details input[type=number]');
type(w, dims[0], 200); type(w, dims[1], 480);
check(/full to the top that is 15,080 L/.test(text(w)), 'tank size check from width and length: ' + (text(w).match(/Check: [^.]+\./) || [''])[0]);
await click(w, 'Save tank', 400);
check(all(w, '.listrow').length === 4, 'new tank saved');
w.document.querySelectorAll('nav.tabs button')[3].click(); await sleep(300);
await click(w, 'Electronic tank gauge', 300);
await click(w, 'Make a gauge key', 600);
check(all(w, '.copybox input').some((i) => i.value.length >= 24), 'gauge key made and shown once');
w.document.querySelectorAll('nav.tabs button')[3].click(); await sleep(300);
await click(w, 'Questions and answers', 300);
check(all(w, 'details.q').length >= 30, 'questions and answers inside the station app');

// ---------- owner ----------
await click(w, 'Switch view', 400);
await click(w, 'Owner', 1500);
check(text(w).includes('Short this week') && text(w).includes('Short this month'), 'owner big numbers');
check(all(w, '.stat').length === 4, 'four big numbers');
check(all(w, '.stationcard').length === 3, 'three station cards');
check(text(w).includes('Running low'), 'running low list');
check(text(w).includes('New shortage') || text(w).includes('New shortages'), 'new shortage alert');
w.document.querySelectorAll('nav.tabs button')[1].click(); await sleep(400);
const ownerRows = all(w, '.listrow').length;
check(ownerRows >= 20, `owner sees every delivery: ${ownerRows}`);
const sel = all(w, 'select')[1]; sel.value = 'short'; sel.dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(300);
check(all(w, '.listrow').length >= 4 && all(w, '.listrow').length < ownerRows, `filter to short only: ${all(w, '.listrow').length}`);
all(w, '.listrow')[0].click(); await sleep(400);
check(text(w).includes('Tank by tank') && w.document.querySelector('.result.short'), 'owner opens the full record of a short delivery');
w.document.querySelectorAll('nav.tabs button')[2].click(); await sleep(300);
type(w, all(w, 'input').find((i) => i.placeholder === 'Station name'), 'Bayview Station');
await click(w, 'Add station', 800);
check(all(w, '.copybox input').some((i) => i.value.includes('/station#key=')), 'new station gets its manager link');
w.document.querySelectorAll('nav.tabs button')[3].click(); await sleep(300);
check(text(w).includes('What you pay per litre') && all(w, '.card input[type=number]').length >= 4, 'owner settings with prices');
check(text(w).includes('Email alerts') && all(w, '#email-alerts input[type=email]')[0]?.value === 'owner@harborpointfuels.example', 'email alerts in settings, with the owner address');
check(text(w).includes('In this demo no email is sent'), 'demo says no email is sent');
await click(w, 'Save settings', 600);
check(!text(w).includes('Please check'), 'settings save');

// ---------- fuel company and driver ----------
await click(w, 'Switch view', 400);
await click(w, 'Fuel company', 1500);
check(text(w).includes('Orders from stations'), 'fuel company dashboard');
check(text(w).includes('Northgate Service Station'), 'the station order shows for the fuel company');
w.document.querySelectorAll('nav.tabs button')[1].click(); await sleep(400);
check(!!w.document.querySelector('.mapbox svg') && text(w).includes('Delivered'), 'trucks page: map drawing, and the truck the station just received shows as delivered');
await click(w, 'Switch view', 400);
await click(w, 'Driver', 1500);
check(text(w).includes('Hi Andre') && text(w).includes('Delivered'), 'driver app shows the finished trip');
await click(w, 'Start a new trip', 300);
type(w, all(w, 'input').find((i) => i.placeholder === 'Station name'), 'Corner Gas');
await click(w, 'Start the trip', 600);
check(text(w).includes('To Corner Gas') && text(w).includes('Loading'), 'driver: new trip to a station not on the app');
await click(w, 'Loading ticket: photo and compartments', 300);
await click(w, '+ Add a compartment', 200);
type(w, all(w, '.comp input')[0], 8000);
await click(w, 'Save the loading ticket', 600);
await click(w, 'Loaded, leaving now', 600);
check(text(w).includes('On the way'), 'driver: loaded, leaving now');
await click(w, "I've arrived at the station", 600);
await click(w, 'Record the drop (station not on the app)', 300);
type(w, all(w, 'input').find((i) => i.placeholder === 'Name of the person at the station'), 'Lee Grant');
type(w, w.document.querySelector('.typed-sig'), 'Lee Grant');
await click(w, 'Save the drop', 800);
check(text(w).includes('Done today') && !text(w).includes('To Corner Gas'), 'driver: drop recorded alone, trip closed');

// ---------- real server: station link and the website ----------
w = await open('/station#key=demo-station-3');
check(text(w).includes('Hillcrest Gas & Go'), 'real station link opens (server, not the demo)');
check(w.location.hash === '', 'the key is taken out of the address bar');
check(w.localStorage.getItem('fuel:key:station') === '"demo-station-3"', 'station link kept on the device (this test browser clears storage between page loads, so reopening is checked by hand)');
w = await open('/');
check(text(w).includes('Every litre on the ticket'), 'website loads');
check(all(w, 'details.q').length >= 45, `website questions and answers: ${all(w, 'details.q').length}`);
check(!/jamaica/i.test(w.document.documentElement.outerHTML), 'no mention of Jamaica on the website');
check(!/\+?1?\s?\(?876\)?/.test(text(w)), 'no phone number on the website');
check(!/video call|zoom|meeting|15 minutes/i.test(text(w)), 'no calls or meetings offered');
const f = w.document.querySelector('#leadform');
type(w, f.querySelector('#f-name'), 'Ana Ruiz'); type(w, f.querySelector('#f-email'), 'ana@example.com');
f.dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await sleep(800);
check(w.document.querySelector('#formmsg').textContent.includes('Your request is in'), 'demo request form sends: ' + w.document.querySelector('#formmsg').textContent);

console.log(`\n${n - fails.length} of ${n} checks passed.`);
if (errors.length) console.log('Console errors:\n' + [...new Set(errors)].slice(0, 15).join('\n'));
if (fails.length) { console.log('FAILED:\n- ' + fails.join('\n- ')); }
await browser.close();
process.exit(fails.length ? 1 : 0);

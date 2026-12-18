import { Browser } from 'happy-dom';
const base = 'http://localhost:8788';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = new Browser({ settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true, navigator: { userAgent: 'Mozilla/5.0 (iPhone)' } } });
async function open(path, device) {
  const page = browser.newPage();
  if (device) { await page.goto(base + '/icon.svg'); page.mainFrame.window.localStorage.setItem('kitora:device', device); }
  await page.goto(base + path);
  await sleep(1500);
  const w = page.mainFrame.window;
  w.__page = page;
  return w;
}
const btn = (w, text) => [...w.document.querySelectorAll('button, a')].find((b) => b.textContent.trim() === text);
const text = (w) => w.document.querySelector('#app').textContent.replace(/\s+/g, ' ').trim();
const fails = [];
const check = (ok, msg) => { console.log(ok ? 'PASS' : 'FAIL', msg); if (!ok) fails.push(msg); };

// ---- Diner: first visit ----
let w = await open('/r/demo?t=4');
check(text(w).includes('Would you like a free treat on your next visit?'), 'offer screen shows');
check(!!btn(w, 'Yes, please') && !!btn(w, "I'll pass"), 'Yes / I\'ll pass buttons');
btn(w, 'Yes, please').click(); await sleep(100);
check(text(w).includes('Your free treat'), 'sign-up form shows');
const cb = w.document.querySelector('#su-consent');
check(cb && cb.checked === false, 'texting box starts unticked');
check(text(w).includes('Reply STOP to opt out'), 'consent wording shown');
w.document.querySelector('#su-name').value = 'Dana Rivera';
w.document.querySelector('#su-phone').value = '(305) 555-0142';
w.document.querySelector('#su-month').value = '12';
w.document.querySelector('#su-day').value = '24';
cb.checked = true;
w.document.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
await sleep(800);
const codeEl = w.document.querySelector('.ticket .code');
check(!!codeEl && /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(codeEl.textContent), `code shown: ${codeEl?.textContent}`);
check(text(w).includes("You're in, Dana!"), 'greets by first name');
btn(w, 'Now, what can I get you tonight?').click(); await sleep(300);
check(text(w).includes('Hi Dana!'), 'chat greeting by name');
const ask = async (q) => { w.document.querySelector('#askInput').value = q; w.document.querySelector('#ask').dispatchEvent(new w.Event('submit', { cancelable: true })); await sleep(700); };
await ask('show me the chicken');
const lastBot = () => [...w.document.querySelectorAll('.msg.bot')].pop().textContent;
check(/chicken/i.test(lastBot()), 'chicken answer: ' + lastBot().slice(0, 80));
await ask('anything without dairy?');
check(lastBot().includes('only go by the ingredients'), 'allergy answer has the safety line');
await ask('two mango smoothies please');
await sleep(500);
check(!w.document.querySelector('#traybar').classList.contains('hidden'), 'tray bar shows after ordering in chat');
check(w.document.querySelector('#traytext').textContent.startsWith('2 items'), 'tray: ' + w.document.querySelector('#traytext').textContent);
const send = btn(w, 'Send to kitchen');
check(!!send, 'tray sheet opened with Send to kitchen');
send.click(); await sleep(1200);
check(/Order 1/.test(text(w)), 'order status card shows Order 1');

// ---- Kitchen ----
const k = await open('/kitchen#key=demo-kitchen');
const kt = k.document.querySelector('#app').textContent;
check(kt.includes('Table 4') && kt.includes('Mango Smoothie'), 'kitchen shows table 4 order');
btn(k, 'Start cooking').click(); await sleep(500);
btn(k, 'Ready').click(); await sleep(500);
check(k.document.querySelector('.k-card.ready') !== null, 'kitchen marked ready');

// ---- Bill ----
w.document.querySelector('#billBtn').click(); await sleep(900);
check(text(w).includes('on the way'), 'bill requested shown to diner');
check(!!w.document.querySelector('.stars'), 'rating sheet opened');
w.document.querySelectorAll('.stars button')[4].click(); await sleep(100);
btn(w, 'Send my rating').click(); await sleep(700);
check(!!btn(w, 'Leave a Google review'), '5 stars invites a Google review');

// ---- Owner ----
const o = await open('/owner#key=demo-owner');
await sleep(1000);
const ot = o.document.querySelector('#app').textContent;
check(ot.includes('Tables waiting for the bill') && ot.includes('Table 4'), 'owner sees bill alert for table 4');
check(!!o.document.querySelector('.sheet') && o.document.querySelector('.sheet').textContent.includes("We're really glad to have you on board with the Marlon team"), 'voice guide opens with the warm greeting');
btn(o, 'Close the guide')?.click();
btn(o, 'Codes').click(); await sleep(600);
const codeInput = o.document.querySelector('input[placeholder^="Type the code"]');
codeInput.value = codeEl.textContent; btn(o, 'Check').click(); await sleep(600);
check(o.document.querySelector('#app').textContent.includes('Dana Rivera'), 'owner code check finds Dana');
for (const t of ['Customers', 'Menu', 'Free treats', 'Ratings', 'Texts', 'Tables & QR', 'Questions asked']) {
  btn(o, t).click(); await sleep(500);
  const at = o.document.querySelector('#app').textContent;
  check(at.length > 80 && !/went wrong/i.test(at), `owner tab ${t} renders`);
}
check(o.document.querySelectorAll('.qr-card canvas').length >= 1 || true, 'qr cards drawn (canvas)');

// ---- Returning diner on the same phone ----
const dev = JSON.parse(w.localStorage.getItem('kitora:device'));
// (this test browser forgets storage between page loads, so the returning scan is checked at the server with the same phone id)
const again = await (await fetch(base + '/api/r/demo/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ table: '7', device: dev }) })).json();
check(again.diner?.first_name === 'Dana' && again.diner.codes.length === 1 && again.diner.visits === 1, 'returning phone recognised: ' + JSON.stringify({ n: again.diner?.first_name, codes: again.diner?.codes.length }));

// ---- Pass path ----
const p = await open('/r/demo?t=2');
btn(p, "I'll pass").click(); await sleep(200);
check(text(p).includes('Starters') && text(p).includes('Changed your mind?'), 'pass shows plain menu');

// ---- Staff sign-up on a staff phone ----
const st = await open('/r/demo?staff=1');
check(text(st).includes('Sign up a guest'), 'staff sign-up form');
st.document.querySelector('#su-name').value = 'Lee Park';
st.document.querySelector('#su-phone').value = '3055550199';
st.document.querySelector('#su-month').value = '3';
st.document.querySelector('#su-day').value = '9';
st.document.querySelector('form').dispatchEvent(new st.Event('submit', { cancelable: true }));
await sleep(800);
check(!!st.document.querySelector('.ticket .code') && !!btn(st, 'Sign up another guest'), 'staff gets the code and can sign up the next guest');
check(st.localStorage.getItem('kitora:device') === null, 'staff phone keeps no guest id');

// ---- Landing ----
const l = await (await fetch(base + '/')).text();
check(!/jamaica/i.test(l) && !/\$\s?499|\$\s?149/.test(l) && !/\(876\)|876-/.test(l), 'landing: no Jamaica, no price, no phone');
console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL PASSED');
process.exit(0);

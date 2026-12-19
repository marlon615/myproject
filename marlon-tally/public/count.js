// The counting screen (counting links and the boss): film the front, the name shows; go over the top, the count
// goes up; Total; Add. Add saves on the phone (works with no signal). Finish count sends it all to the boss.
// The shelf photo is saved with each line for the boss, and never shown here.
import { api, $, esc, toast, sheet, confirmSheet, newId, registerSw } from './common.js';
import * as store from './shared/idb.js';
import { APP_NAME } from './shared/core.js';
import { say, COUNT_TIP } from './shared/voice.js';

const app = $('#app');
const S = {
  me: null, count: null, products: [], byId: new Map(), byCode: new Map(),
  engine: null, engineState: 'off', engineMsg: '', stream: null,
  step: 'front', pick: null, across: 0, deep: 0, total: 0, method: 'camera', shot: null,
  loop: 0, busy: false, sending: false, queued: 0,
};

// ---------- start ----------
async function start() {
  registerSw();
  const m = /^\/c\/([a-f0-9]{40})\/?$/.exec(location.pathname);
  if (m) {
    try { await api('POST', '/api/auth/link', { token: m[1] }); history.replaceState(null, '', '/count'); }
    catch (e) { if (e.status) return message('This counting link does not work', e.message); }
  }
  try { S.me = await api('GET', '/api/me'); await store.put('kv', 'me', S.me); }
  catch (e) {
    if (e.status === 401) return message('Open your counting link', 'Your boss sends each person their own counting link. Open it on this phone and it stays signed in. Boss? <a href="/app">Log in here</a>.', true);
    S.me = await store.get('kv', 'me').catch(() => null);
    if (!S.me) return message('No signal', 'Open this page again when you have signal. After that it works with no signal.');
  }
  if (S.me.user.role === 'chain') { location.href = '/power'; return; }
  if (S.me.access && !S.me.access.usable) return message('Counting is paused', S.me.user.role === 'boss' ? 'Your subscription is not paid yet. Open your dashboard to pay.' : 'Please ask your boss.');
  await loadProducts();
  await refreshCount();
  S.queued = (await store.all('queue')).length;
  setInterval(sendQueue, 8000);
  window.addEventListener('online', sendQueue);
  home();
}

function message(title, html, raw = false) {
  app.innerHTML = `<div class="wrap" style="padding-top:60px;text-align:center"><div class="brand" style="justify-content:center;margin-bottom:20px"><span class="dot">✓</span>${esc(APP_NAME)}</div>
    <h1>${esc(title)}</h1><p class="soft">${raw ? html : esc(html)}</p></div>`;
}

async function loadProducts() {
  const cached = (await store.get('kv', 'products').catch(() => null)) || { at: 0, list: [] };
  try {
    const r = await api('GET', `/api/products?since=${cached.at}`, undefined, { timeoutMs: 20000 });
    const map = new Map(cached.list.map((p) => [p.id, p]));
    for (const p of r.products) map.set(p.id, p);
    for (const id of r.removed || []) map.delete(id);
    cached.list = [...map.values()]; cached.at = r.at;
    await store.put('kv', 'products', cached);
  } catch { /* no signal: use the phone's copy */ }
  setProducts(cached.list);
}
function setProducts(list) {
  S.products = list.sort((a, b) => a.name.localeCompare(b.name));
  S.byId = new Map(list.map((p) => [p.id, p]));
  S.byCode = new Map(list.filter((p) => p.barcode).map((p) => [p.barcode, p]));
  if (S.engine && S.engineState === 'ready') S.engine.setProducts(S.products);
}

async function refreshCount() {
  try {
    const r = await api('GET', '/api/counts/current');
    S.count = r.count; S.recount = r.recount || [];
    await store.put('kv', 'count', { count: r.count, recount: S.recount });
  } catch {
    const c = await store.get('kv', 'count').catch(() => null);
    S.count = c?.count || null; S.recount = c?.recount || [];
  }
}

// ---------- the engine (loads quietly in the background) ----------
function loadEngine() {
  if (S.engineState !== 'off') return;
  S.engineState = 'loading'; S.engineMsg = 'Getting the camera ready';
  const url = document.querySelector('meta[name="engine"]')?.content || '/engine.js';
  import(/* @vite-ignore */ url).then(async (eng) => {
    S.engine = eng;
    const r = await eng.load((p) => { S.engineMsg = `Getting the camera ready (first time only) ${Math.round(p * 100)}%`; paintPanel(); });
    S.engineInfo = r;
    S.engineState = 'ready';
    eng.setProducts(S.products);
    paintPanel();
  }).catch((e) => {
    S.engineState = 'failed'; S.engineMsg = 'The camera finder could not load on this phone. Scan barcodes or type the numbers.';
    console.error(e); paintPanel();
  });
}

// ---------- home ----------
function home() {
  stopCamera();
  const boss = S.me.user.role === 'boss';
  const canSetup = boss || S.me.user.can_setup;
  const recount = S.recount?.length ? `<div class="card" style="border-color:var(--amber)"><b>Please count these again</b><p class="soft" style="margin:6px 0 0">${S.recount.map((p) => esc(p.name)).join(', ')}</p></div>` : '';
  app.innerHTML = `<div class="top"><div class="in"><div class="brand"><span class="dot">✓</span>${esc(APP_NAME)}</div><span style="flex:1"></span>${pill()}</div></div>
  <div class="wrap">
    <p class="soft" style="margin-top:6px">Hi ${esc(S.me.user.name)} · ${esc(S.me.store?.name || '')}</p>
    ${S.count ? `<div class="card"><h2>${esc(S.count.name)}</h2><p class="soft">The stock take is open. Count your shelves, then tap Finish count.</p>
      <button class="btn primary xl" id="go" style="width:100%;min-height:64px;font-size:20px">Start counting</button></div>${recount}`
      : `<div class="card"><h2>No stock take open</h2><p class="soft">${boss ? 'Start one when your team is ready to count.' : 'Your boss starts the stock take. Ask them to tap Start, then check again.'}</p>
      ${boss ? '<button class="btn primary" id="startCount" style="width:100%">Start a stock take</button>' : '<button class="btn" id="again" style="width:100%">Check again</button>'}</div>`}
    ${canSetup ? `<div class="card"><h3>Set up products</h3><p class="soft">Scan the barcode, type the name and how many are on the shelf, and take one photo so the camera learns its look.</p><button class="btn" id="setup" style="width:100%">Set up products</button></div>` : ''}
    <div class="card"><div class="row" style="display:flex;justify-content:space-between;align-items:center"><span>My list today</span><b id="myn">…</b></div>
      <div class="btns" style="margin-top:10px"><button class="btn" id="mine">See my list</button>${S.count ? '<button class="btn primary" id="finish">Finish count</button>' : ''}</div></div>
    <p class="mute" style="text-align:center;font-size:13px">${S.products.length} products on this phone${S.products.length ? `, ${S.products.filter((p) => p.faces?.length).length} with a photo` : ''}</p>
  </div>`;
  myCount().then((n) => { const el = $('#myn'); if (el) el.textContent = n; });
  $('#go')?.addEventListener('click', countScreen);
  $('#again')?.addEventListener('click', async () => { await refreshCount(); home(); });
  $('#startCount')?.addEventListener('click', async () => { try { await api('POST', '/api/counts', {}); await refreshCount(); home(); } catch (e) { toast(e.message, true); } });
  $('#setup')?.addEventListener('click', () => setupScreen());
  $('#mine')?.addEventListener('click', showMine);
  $('#finish')?.addEventListener('click', finish);
  loadEngine();
}

function pill() {
  if (!navigator.onLine) return `<span class="sync off">No signal${S.queued ? ` · ${S.queued} waiting` : ''}</span>`;
  return S.queued ? `<span class="sync wait">${S.queued} to send</span>` : '<span class="sync ok">All sent</span>';
}

async function myCount() {
  const [q, sent] = await Promise.all([store.all('queue'), store.all('sent')]);
  return [...q, ...sent].filter((l) => l.count_id === S.count?.id && !l.removed).length;
}

// ---------- camera ----------
async function startCamera(video) {
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera access. Use Chrome or Safari.');
  S.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
  video.srcObject = S.stream;
  video.setAttribute('playsinline', ''); video.muted = true;
  await video.play().catch(() => {});
  // the first time on this phone, the voice gives the one tip that matters most
  try { if (!localStorage.getItem('tally_tip')) { localStorage.setItem('tally_tip', '1'); say(COUNT_TIP(APP_NAME)); } } catch { /* private mode */ }
}
function stopCamera() {
  cancelAnimationFrame(S.loop); clearTimeout(S.loop); S.loop = 0;
  S.stream?.getTracks().forEach((t) => t.stop());
  S.stream = null;
}
async function torch(on) {
  const t = S.stream?.getVideoTracks()[0];
  try { await t.applyConstraints({ advanced: [{ torch: on }] }); return true; } catch { return false; }
}

let detector = null;
function barcodeDetector() {
  if (detector !== null) return detector;
  try { detector = 'BarcodeDetector' in window ? new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'] }) : false; } catch { detector = false; }
  return detector;
}
async function readBarcode(video) {
  const d = barcodeDetector();
  if (!d) return null;
  try { const r = await d.detect(video); return r[0]?.rawValue || null; } catch { return null; }
}
function matchCode(code) {
  if (!code) return null;
  return S.byCode.get(code) || S.byCode.get(code.replace(/^0+/, '')) || S.byCode.get('0' + code) || null;
}

/** A small picture of the shelf, kept with the line for the boss. */
function snapshot(video, longSide = 800) {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return null;
  const sc = Math.min(1, longSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * sc); c.height = Math.round(h * sc);
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.62);
}

// ---------- the counting screen ----------
function countScreen() {
  app.innerHTML = `<div class="cam"><video muted playsinline></video><canvas class="over"></canvas>
    <div class="bar"><button class="iconbtn" id="back" aria-label="Back">‹</button><div class="title">${esc(S.count?.name || '')}</div><span id="pill">${pill()}</span><button class="iconbtn" id="light" aria-label="Light">💡</button></div>
    <div class="hint" id="hint"></div>
    <div class="panel" id="panel"></div></div>`;
  const video = $('video');
  $('#back').onclick = () => home();
  let lit = false;
  $('#light').onclick = async () => { lit = !lit; if (!(await torch(lit))) toast('This phone has no light the app can switch on', true); };
  reset();
  startCamera(video).then(() => run(video)).catch((e) => { toast(e.message || 'Allow the camera to count', true); paintPanel(); });
  loadEngine();
}

function reset() {
  Object.assign(S, { step: 'front', pick: null, across: 0, deep: 0, total: 0, method: 'camera', shot: null, boxes: [], streak: null, why: '' });
  paintPanel();
}

function setHint(t) { const h = $('#hint'); if (h) h.innerHTML = t ? `<span>${esc(t)}</span>` : ''; }

function drawBoxes(boxes) {
  const c = $('canvas.over'), v = $('video');
  if (!c || !v) return;
  const W = c.clientWidth, H = c.clientHeight;
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  if (!boxes?.length || !v.videoWidth) return;
  // object-fit: cover mapping
  const sc = Math.max(W / v.videoWidth, H / v.videoHeight);
  const dw = v.videoWidth * sc, dh = v.videoHeight * sc, ox = (W - dw) / 2, oy = (H - dh) / 2;
  g.strokeStyle = '#34d399'; g.lineWidth = 3;
  for (const b of boxes) g.strokeRect(ox + b.x * dw, oy + b.y * dh, b.w * dw, b.h * dh);
}

function paintPanel() {
  const p = $('#panel');
  if (!p) return;
  const dots = `<div class="dots"><i class="on"></i><i class="${S.step !== 'front' ? 'on' : ''}"></i><i class="${S.step === 'total' ? 'on' : ''}"></i></div>`;
  const name = S.pick ? esc(S.pick.name) : '';
  const engineLine = S.engineState === 'loading' ? `<p class="soft" style="margin:0 0 6px">${esc(S.engineMsg)}</p>`
    : S.engineState === 'failed' ? `<p class="soft" style="margin:0 0 6px">${esc(S.engineMsg)}</p>` : '';
  if (S.step === 'front') {
    setHint(S.pick ? '' : 'Fit the whole row in the picture');
    p.innerHTML = `${dots}${engineLine}
      ${S.pick ? `<div class="pname">${name}</div><div class="live"><b>${S.across || 1}</b> across the front</div>
        <button class="btn primary xl" id="over">Now go over the top ›</button>
        <div class="row2" style="margin-top:10px"><button class="btn" id="tight">Gap too tight</button><button class="btn" id="notit">Not this one</button></div>`
      : `<div class="pname wait">${S.engineState === 'ready' && !S.products.some((x) => x.faces?.length) ? 'No product has a photo yet. Set up products first, or pick one.' : 'Looking…'}</div>
        <div class="row2" style="margin-top:10px"><button class="btn" id="pickit">Pick product</button><button class="btn" id="typeit">Type a code</button></div>`}`;
  } else if (S.step === 'top') {
    setHint('Move slowly over the top, to the back');
    p.innerHTML = `${dots}<div class="pname">${name}</div><div class="live"><b>${S.across}</b> across × <b>${S.deep}</b> deep</div>
      <div class="total">${S.across * S.deep}</div>
      <button class="btn primary xl" id="atback" style="margin-top:10px">I'm at the back</button>`;
  } else {
    setHint('');
    p.innerHTML = `${dots}<div class="pname">${name}</div><div class="live">${S.why ? esc(S.why) : S.method === 'sweep' ? `${S.across} across × ${S.deep} deep` : S.method === 'tap' ? 'Typed in' : `${S.across} across`}</div>
      <div style="text-align:center"><div class="soft">Total</div><div class="total" id="tot">${S.total}</div></div>
      <div class="stepper"><button id="minus" aria-label="One less">−</button><button id="plus" aria-label="One more">+</button></div>
      <button class="btn primary xl" id="add">Add</button>
      <div class="row2" style="margin-top:10px"><button class="btn" id="redo">Count again</button><button class="btn" id="typetotal">Type the total</button></div>`;
  }
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on('over', startSweep);
  on('tight', () => askNumber('How many deep?', 'Count the front row with the camera, then tap how many go back.', (n) => { S.deep = n; S.total = Math.max(1, S.across) * n; S.method = 'camera'; S.why = `${Math.max(1, S.across)} across × ${n} deep`; S.across = Math.max(1, S.across); S.step = 'total'; paintPanel(); }));
  on('notit', () => pickProduct((pr) => { S.pick = pr; S.streak = { id: pr.id, n: 9 }; S.locked = true; paintPanel(); }));
  on('pickit', () => pickProduct((pr) => { S.pick = pr; S.locked = true; S.across = S.across || 1; paintPanel(); }));
  on('typeit', () => askCode());
  on('atback', endSweep);
  on('minus', () => { S.total = Math.max(0, S.total - 1); $('#tot').textContent = S.total; });
  on('plus', () => { S.total += 1; $('#tot').textContent = S.total; });
  on('add', addLine);
  on('redo', reset);
  on('typetotal', () => askNumber('Total on the shelf', name, (n) => { S.total = n; S.method = 'tap'; paintPanel(); }));
}

/** Step 1 runs again and again while the front is in view: name and front-row count. */
async function run(video) {
  const tick = async () => {
    if (!S.stream) return;
    if (S.step === 'front' && !S.busy) {
      S.busy = true;
      try { await lookOnce(video); } catch (e) { console.error(e); }
      S.busy = false;
    }
    if (S.step === 'top') sweepTick(video);
    S.loop = S.step === 'top' ? requestAnimationFrame(tick) : setTimeout(tick, 120);
  };
  tick();
}

async function lookOnce(video) {
  // A barcode in view settles the name straight away.
  if (!S.locked) {
    const code = await readBarcode(video);
    const hit = matchCode(code);
    if (hit && hit.id !== S.pick?.id) { S.pick = hit; S.locked = true; buzz(); paintPanel(); }
  }
  if (S.engineState !== 'ready') return;
  const r = await S.engine.lookFront(video);
  if (!r) return;
  S.lastMs = r.ms;
  (window.__tallyTimes ||= []).push(r.ms); if (window.__tallyTimes.length > 50) window.__tallyTimes.shift(); // speed check (read in tests)
  if (S.locked) {
    // Name already settled: only update how many are across the front.
    if (r.id === S.pick.id) { S.across = r.across; S.boxes = r.boxes; drawBoxes(r.boxes); const l = document.querySelector('.live b'); if (l && S.step === 'front') l.textContent = S.across; }
    return;
  }
  if (!r.id) { S.streak = null; drawBoxes([]); if (S.pick) { S.pick = null; paintPanel(); } return; }
  // The same product twice in a row before the name shows, so it does not flicker.
  S.streak = S.streak?.id === r.id ? { id: r.id, n: S.streak.n + 1 } : { id: r.id, n: 1 };
  drawBoxes(r.boxes);
  if (S.streak.n >= 2) {
    const pr = S.byId.get(r.id);
    const changed = S.pick?.id !== r.id;
    S.pick = pr; S.across = r.across; S.boxes = r.boxes;
    if (changed) { buzz(); paintPanel(); } else { const l = document.querySelector('.live b'); if (l) l.textContent = S.across; }
  }
}

function buzz() { try { navigator.vibrate?.(35); } catch { /* none */ } }

function startSweep() {
  S.shot = snapshot($('video'));
  S.frontBoxes = S.boxes;
  S.across = Math.max(1, S.across);
  S.step = 'top'; S.deep = 1;
  drawBoxes([]);
  S.engine?.sweepStart?.();
  S.lastPaint = 0;
  paintPanel();
}
function sweepTick(video) {
  if (!S.engine?.sweepAdd) return;
  const r = S.engine.sweepAdd(video);
  const now = performance.now();
  if (r && now - S.lastPaint > 250) {
    S.lastPaint = now;
    S.deep = Math.max(1, r.n || 1);
    const live = document.querySelector('.live'), tot = document.querySelector('.total');
    if (live) live.innerHTML = `<b>${S.across}</b> across × <b>${S.deep}</b> deep`;
    if (tot) tot.textContent = S.across * S.deep;
  }
}
function endSweep() {
  const r = S.engine?.sweepResult?.() || { n: S.deep };
  S.deep = Math.max(1, r.n || S.deep);
  S.total = S.across * S.deep;
  S.method = 'sweep';
  S.why = r.sure ? '' : 'check the number';
  S.step = 'total';
  paintPanel();
}

async function addLine() {
  if (!S.pick) return toast('Pick the product first', true);
  if (!S.count) return toast('No stock take is open', true);
  const line = {
    id: newId(), count_id: S.count.id, product_id: S.pick.id, name: S.pick.name, qty: S.total,
    across: S.method === 'tap' ? null : S.across, deep: S.method === 'sweep' || S.deep ? S.deep || null : null,
    method: S.method, photo: S.shot || snapshot($('video')), boxes: S.frontBoxes || S.boxes || [], at: Date.now(),
  };
  await store.put('queue', line.id, line);
  S.queued++;
  $('#pill') && ($('#pill').innerHTML = pill());
  toast(`Added ${S.pick.name}: ${S.total}`);
  $('#panel')?.classList.add('flash');
  S.locked = false;
  reset();
  sendQueue();
}

// ---------- sending ----------
async function sendQueue() {
  if (S.sending || !navigator.onLine) return;
  S.sending = true;
  try {
    for (;;) {
      const q = (await store.all('queue')).sort((a, b) => a.at - b.at);
      S.queued = q.length;
      if (!q.length) break;
      const byCount = q.filter((l) => l.count_id === q[0].count_id).slice(0, 8);
      const r = await api('POST', `/api/counts/${byCount[0].count_id}/lines`, { lines: byCount }, { timeoutMs: 30000 });
      const saved = new Set(r.saved);
      for (const l of byCount) {
        await store.del('queue', l.id);
        // Kept on the phone without its photo, for "My list".
        if (saved.has(l.id)) await store.put('sent', l.id, { ...l, photo: undefined, boxes: undefined, sent: true });
      }
    }
  } catch (e) {
    if (e.code === 'closed') toast('The stock take was closed. Ask your boss.', true);
  } finally {
    S.sending = false;
    S.queued = (await store.all('queue')).length;
    const p = $('#pill'); if (p) p.innerHTML = pill();
  }
}

async function finish() {
  const n = await myCount();
  if (!(await confirmSheet('Finish count?', `This sends your ${n} line${n === 1 ? "" : "s"} to your boss.`, { yes: 'Finish count' }))) return;
  await sendQueue();
  if (S.queued) return toast(`${S.queued} lines are still on this phone. They send when you have signal. Try again then.`, true);
  try {
    const r = await api('POST', `/api/counts/${S.count.id}/done`, {});
    app.innerHTML = `<div class="wrap" style="padding-top:60px;text-align:center"><div style="font-size:56px">✅</div><h1>Sent to your boss</h1><p class="soft">${r.lines} lines from you are on the boss dashboard. Thank you.</p><button class="btn" id="more">Keep counting</button></div>`;
    $('#more').onclick = home;
  } catch (e) { toast(e.message, true); }
}

async function showMine() {
  const lines = [...(await store.all('queue')), ...(await store.all('sent'))].filter((l) => l.count_id === S.count?.id && !l.removed).sort((a, b) => b.at - a.at);
  const s = sheet(`<h2>My list today</h2><p class="soft">${lines.length} lines. Tap Undo to take one off.</p>
    <div class="plist">${lines.map((l) => `<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)"><div style="flex:1"><b>${esc(l.name)}</b><br><small>${l.sent ? 'Sent' : 'On this phone'}</small></div><b style="font-size:20px">${l.qty}</b><button class="btn" data-undo="${esc(l.id)}">Undo</button></div>`).join('') || '<p class="soft">Nothing yet.</p>'}</div>
    <button class="btn" data-close style="width:100%">Close</button>`);
  s.el.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-undo]')?.dataset.undo;
    if (!id) return;
    const l = lines.find((x) => x.id === id);
    try {
      if (l.sent) await api('DELETE', `/api/counts/${l.count_id}/lines/${l.id}`);
      await store.del('queue', id); await store.del('sent', id);
      S.queued = (await store.all('queue')).length;
      toast('Taken off'); s.close(); showMine();
    } catch (err) { toast(err.message, true); }
  });
}

// ---------- small sheets ----------
function askNumber(title, text, done) {
  let v = '';
  const s = sheet(`<h2>${esc(title)}</h2><p class="soft">${esc(text)}</p><div class="total" id="nv" style="text-align:center;font-size:48px;font-weight:900">0</div>
    <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((n) => `<button data-n="${n}">${n}</button>`).join('')}<button data-n="del">⌫</button><button data-n="ok" style="background:var(--accent);color:var(--accent-ink)">OK</button></div>`);
  s.el.addEventListener('click', (e) => {
    const n = e.target.closest('[data-n]')?.dataset.n;
    if (n === undefined) return;
    if (n === 'del') v = v.slice(0, -1);
    else if (n === 'ok') { const x = parseInt(v || '0', 10); s.close(); done(x); return; }
    else if (v.length < 6) v = (v + n).replace(/^0+(?=\d)/, '');
    s.el.querySelector('#nv').textContent = v || '0';
  });
}

function pickProduct(done) {
  const s = sheet(`<h2>Pick the product</h2><input class="in" id="q" placeholder="Search name or barcode" style="width:100%;padding:14px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text);font-size:16px"><div class="plist" id="pl"></div>`);
  const draw = () => {
    const q = s.el.querySelector('#q').value.trim().toLowerCase();
    const list = S.products.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.barcode || '').includes(q)).slice(0, 60);
    s.el.querySelector('#pl').innerHTML = list.map((p) => `<button data-id="${esc(p.id)}">${esc(p.name)}<small>${esc(p.barcode || '')}</small></button>`).join('') || '<p class="soft">No product with that name.</p>';
  };
  s.el.querySelector('#q').addEventListener('input', draw);
  s.el.addEventListener('click', (e) => { const id = e.target.closest('[data-id]')?.dataset.id; if (id) { s.close(); done(S.byId.get(id)); } });
  draw();
}

function askCode() {
  const s = sheet(`<h2>Type the barcode</h2><input id="code" inputmode="numeric" autocomplete="off" style="width:100%;padding:14px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text);font-size:20px"><div class="btns" style="margin-top:12px"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Find</button></div>`);
  const go = () => {
    const p = matchCode(s.el.querySelector('#code').value.trim());
    if (!p) return toast('No product has that barcode', true);
    s.close(); S.pick = p; S.locked = true; S.across = S.across || 1; paintPanel();
  };
  s.el.querySelector('#ok').onclick = go;
  s.el.querySelector('#code').focus();
}

// ---------- set up products ----------
const SHAPES = { can: { label: 'Can', w: 0.42, h: 0.5 }, tall: { label: 'Bottle', w: 0.3, h: 0.62 }, box: { label: 'Box', w: 0.56, h: 0.5 }, wide: { label: 'Wide', w: 0.7, h: 0.36 } };

function setupScreen(prefill = null) {
  const P = { code: prefill?.barcode || '', product: prefill, shape: localStorage.getItem('mt-shape') || 'can', step: prefill ? 'photo' : 'scan' };
  app.innerHTML = `<div class="cam"><video muted playsinline></video><div class="guide hidden" id="guide"></div>
    <div class="bar"><button class="iconbtn" id="back" aria-label="Back">‹</button><div class="title">Set up products</div><button class="iconbtn" id="light" aria-label="Light">💡</button></div>
    <div class="hint" id="hint"></div><div class="panel" id="panel"></div></div>`;
  const video = $('video');
  $('#back').onclick = () => home();
  let lit = false;
  $('#light').onclick = async () => { lit = !lit; if (!(await torch(lit))) toast('This phone has no light the app can switch on', true); };
  loadEngine();
  startCamera(video).then(() => { paint(); scanLoop(); }).catch((e) => { toast(e.message || 'Allow the camera', true); paint(); });

  function guide() {
    const g = $('#guide'), sh = SHAPES[P.shape];
    g.classList.toggle('hidden', P.step !== 'photo');
    const W = innerWidth, H = innerHeight, m = Math.min(W, H);
    g.style.width = `${sh.w * m * 1.4}px`; g.style.height = `${sh.h * m * 1.4}px`;
  }
  async function scanLoop() {
    if (!S.stream || P.step !== 'scan') return;
    const code = await readBarcode(video);
    if (code) { P.code = code; P.product = matchCode(code); P.step = 'details'; buzz(); paint(); return; }
    S.loop = setTimeout(scanLoop, 250);
  }
  function paint() {
    guide();
    const p = $('#panel');
    if (P.step === 'scan') {
      setHint(barcodeDetector() ? 'Point at the barcode' : 'Type the barcode below');
      p.innerHTML = `<div class="pname wait">Scan the barcode</div><div class="row2" style="margin-top:10px"><button class="btn" id="type">Type it</button><button class="btn" id="none">No barcode</button></div>`;
      $('#type').onclick = () => {
        const s = sheet(`<h2>Barcode</h2><input id="code" inputmode="numeric" style="width:100%;padding:14px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text);font-size:20px"><div class="btns" style="margin-top:12px"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Next</button></div>`);
        s.el.querySelector('#ok').onclick = () => { P.code = s.el.querySelector('#code').value.trim(); if (!P.code) return; P.product = matchCode(P.code); P.step = 'details'; s.close(); paint(); };
      };
      $('#none').onclick = () => { P.code = ''; P.step = 'details'; paint(); };
    } else if (P.step === 'details') {
      setHint('');
      const ex = P.product;
      p.innerHTML = `<div class="soft">${P.code ? 'Barcode ' + esc(P.code) : 'No barcode'}</div>
        ${ex ? `<div class="pname">${esc(ex.name)}</div><p class="soft">Already set up${ex.faces?.length ? ` with ${ex.faces.length} photo${ex.faces.length > 1 ? 's' : ''}` : ', no photo yet'}.</p>
          <button class="btn primary xl" id="photo">Take ${ex.faces?.length ? 'another' : 'its'} photo</button><button class="btn" id="next" style="width:100%;margin-top:10px">Next product</button>`
        : `<label class="f"><span>Product name</span><input id="name" autocomplete="off" placeholder="e.g. Betty Tin Milk 395g"></label>
          <label class="f"><span>How many are on the shelf now</span><input id="qty" inputmode="numeric" placeholder="Leave empty if you don't know"></label>
          <button class="btn primary xl" id="save">Save and take photo</button>`}`;
      $('#photo') && ($('#photo').onclick = () => { P.step = 'photo'; paint(); });
      $('#next') && ($('#next').onclick = () => { P.step = 'scan'; P.code = ''; P.product = null; paint(); scanLoop(); });
      $('#save') && ($('#save').onclick = async () => {
        const name = $('#name').value.trim();
        if (!name) return toast('Type the product name', true);
        const qty = $('#qty').value.trim();
        try {
          const r = await api('POST', '/api/products', { name, barcode: P.code || null, on_hand: qty === '' ? null : qty });
          P.product = { id: r.id, name, barcode: P.code || null, faces: [] };
          setProducts([...S.products, P.product]);
          P.step = 'photo'; paint();
        } catch (e) { toast(e.message, true); }
      });
    } else if (P.step === 'photo') {
      setHint('Fill the box with one item, label facing you');
      p.innerHTML = `<div class="pname" style="font-size:22px">${esc(P.product.name)}</div>
        <div class="shapes">${Object.entries(SHAPES).map(([k, v]) => `<button data-shape="${k}" class="${k === P.shape ? 'on' : ''}">${v.label}</button>`).join('')}</div>
        ${S.engineState !== 'ready' ? `<p class="soft">${esc(S.engineMsg || 'Getting the camera ready')}</p>` : ''}
        <button class="btn primary xl" id="snap" ${S.engineState !== 'ready' ? 'disabled' : ''}>Take photo</button>
        <button class="btn" id="skip" style="width:100%;margin-top:10px">Skip the photo</button>`;
      p.querySelectorAll('[data-shape]').forEach((b) => { b.onclick = () => { P.shape = b.dataset.shape; localStorage.setItem('mt-shape', P.shape); paint(); }; });
      $('#skip').onclick = () => { P.step = 'scan'; P.code = ''; P.product = null; paint(); scanLoop(); };
      $('#snap').onclick = snap;
      if (S.engineState === 'loading') setTimeout(() => { if (P.step === 'photo' && S.engineState === 'ready') paint(); }, 1500);
    }
  }
  async function snap() {
    const btn = $('#snap'); btn.disabled = true; btn.textContent = 'Learning its look…';
    try {
      // The guide box on screen, as a share of the video picture (object-fit: cover).
      const g = $('#guide').getBoundingClientRect(), v = video.getBoundingClientRect();
      const sc = Math.max(v.width / video.videoWidth, v.height / video.videoHeight);
      const dw = video.videoWidth * sc, dh = video.videoHeight * sc, ox = v.left + (v.width - dw) / 2, oy = v.top + (v.height - dh) / 2;
      const box = { x: (g.left - ox) / dw, y: (g.top - oy) / dh, w: g.width / dw, h: g.height / dh };
      const still = document.createElement('canvas');
      still.width = video.videoWidth; still.height = video.videoHeight;
      still.getContext('2d').drawImage(video, 0, 0);
      const faces = await S.engine.teachFrom(still, box);
      // A small picture of the item for the product list.
      const t = document.createElement('canvas'); const tw = 240, th = Math.round(240 * (box.h * still.height) / (box.w * still.width));
      t.width = tw; t.height = th;
      t.getContext('2d').drawImage(still, box.x * still.width, box.y * still.height, box.w * still.width, box.h * still.height, 0, 0, tw, th);
      const r = await api('POST', `/api/products/${P.product.id}/faces`, { faces, photo: t.toDataURL('image/jpeg', 0.7) }, { timeoutMs: 20000 });
      P.product.faces = [...(P.product.faces || []), faces];
      setProducts(S.products.map((x) => (x.id === P.product.id ? P.product : x)));
      buzz();
      toast(`Saved. The camera knows ${P.product.name} now (${r.photos} photo${r.photos > 1 ? 's' : ''}).`);
      P.step = 'details'; paint();
    } catch (e) { toast(e.message || 'That did not work. Try again.', true); btn.disabled = false; btn.textContent = 'Take photo'; }
  }
}

start();

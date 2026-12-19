// Talking job slip: the driver taps the big mic and says the job ("Toyota Corolla, plate 1234 HJ, Spanish Town to the
// pound"), and the job slip fills itself. It uses the phone's own free speech recognition (no paid service).
// What it heard always goes to the Check page first, so the driver can fix anything before Save. It never saves by itself.
// Phones without speech recognition simply don't show the mic, and typing works exactly as before.
import { esc, toast } from '../common.js';
import { parseSpeech, joinPieces } from '../shared/speech.js';
import { S } from './state.js';

const KEY = 'mt-voice';
const KEEP_MS = 15 * 60000; // what was said waits this long for the driver to pick the kind of job
const QUIET_MS = 3500; // stop after this long with nothing new said
const FIRST_WORD_MS = 9000; // give up if nothing is said at all
const MAX_MS = 60000;

const Rec = () => (typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)) || null;
export const voiceSupported = () => !!Rec();

/** What the parser needs to know about this company: its extras and its yards and pounds. */
function ctxFor(type) {
  return {
    type: type || null,
    extras: (S.company?.prices?.extras || []).map((e) => ({ code: e.code, label: e.label })),
    places: (S.me?.places || []).map((p) => ({ name: p.name, kind: p.kind })),
  };
}

/** The big mic button, or nothing on a phone that can't listen (the driver types as before). */
export function micCard(hint = 'Say the car, plate, where from and where to') {
  if (!voiceSupported()) return '';
  return `<button type="button" class="mic" id="mic" aria-label="Say the job">
      <span class="ring" aria-hidden="true">🎤</span>
      <span class="grow"><b id="mic-title">Say the job</b><small id="mic-sub">${esc(hint)}</small></span>
    </button>
    <div class="heard" id="mic-heard" hidden></div>`;
}

/** The language to listen in: Jamaican English for Jamaica, else the phone's own. */
function langFor() {
  const c = S.company?.country;
  if (c === 'JM') return 'en-JM';
  return (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
}

const ERRORS = {
  'not-allowed': 'The microphone is blocked for Marlon Tow. Allow it in your browser settings, or type the job instead.',
  'service-not-allowed': 'This phone won\'t let the browser listen. Type the job instead.',
  'audio-capture': 'No microphone found. Type the job instead.',
  'no-speech': 'I didn\'t hear anything. Tap the mic and try again, or type it.',
  network: 'Talking needs signal on this phone. Type the job instead, it saves the same way.',
};

/**
 * Listen once. Calls onUpdate(text) while the driver talks and onDone({ text, result }) at the end,
 * or onFail(message) when the phone can't listen. Returns { stop() }.
 */
export function listen({ type, onUpdate, onDone, onFail }) {
  const R = Rec();
  if (!R) { onFail(ERRORS['service-not-allowed']); return { stop() {} }; }
  const ctx = ctxFor(type);
  let rec = null;
  let finals = []; // [[best, alt2, alt3], ...] one per finished piece
  let interim = '';
  let ended = false;
  let stoppedByUs = false;
  let heardAny = false;
  let lang = langFor();
  let quietT = null;
  const started = Date.now();
  const firstT = setTimeout(() => { if (!heardAny) finish('no-speech'); }, FIRST_WORD_MS);
  const maxT = setTimeout(() => finish(), MAX_MS);

  const textNow = () => joinPieces([...finals.map((a) => a[0]), interim].filter(Boolean));

  // The phone gives up to three guesses per piece: try swapping each in, keep the reading that fills the most boxes.
  function bestReading() {
    const base = finals.map((a) => a[0]);
    if (interim) base.push(interim);
    const tries = [base];
    finals.forEach((alts, i) => { for (const a of alts.slice(1, 3)) { const t = base.slice(); t[i] = a; tries.push(t); } });
    let best = null;
    for (const t of tries.slice(0, 25)) {
      const text = joinPieces(t);
      const r = parseSpeech(text, ctx);
      const score = r.found.length + Object.keys(r.extras).length * 0.5 + (r.type ? 0.5 : 0) + (r.fields.plate ? 1 : 0) + (t === base ? 0.25 : 0);
      if (!best || score > best.score) best = { text, result: r, score };
    }
    return best;
  }

  function finish(code) {
    if (ended) return;
    ended = true;
    clearTimeout(firstT); clearTimeout(maxT); clearTimeout(quietT);
    stoppedByUs = true;
    try { rec && rec.stop(); } catch { /* already stopped */ }
    const text = textNow();
    if (!text.trim()) { onFail(ERRORS[code] || ERRORS['no-speech']); return; }
    const best = bestReading();
    onDone({ text: best.text, result: best.result });
  }

  function start() {
    rec = new R();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.onresult = (e) => {
      heardAny = true;
      const done = [];
      let live = '';
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        const alts = [];
        for (let k = 0; k < res.length; k++) if (res[k] && res[k].transcript) alts.push(res[k].transcript.trim());
        if (!alts.length) continue;
        if (res.isFinal) done.push(alts); else live += (live ? ' ' : '') + alts[0];
      }
      // Keep pieces from before a restart, add this session's.
      finals = [...(start.prev || []), ...done];
      interim = live;
      onUpdate(textNow());
      clearTimeout(quietT);
      quietT = setTimeout(() => finish(), QUIET_MS);
    };
    rec.onerror = (e) => {
      const code = e && e.error;
      if (code === 'aborted' && stoppedByUs) return;
      if (code === 'language-not-supported' && lang !== 'en-US') { lang = 'en-US'; restart(); return; }
      if (code === 'no-speech' && heardAny) { finish(); return; }
      if (ended) return;
      if (code === 'network' && textNow().trim()) { finish(); return; } // signal went mid-way: use what we have
      ended = true;
      clearTimeout(firstT); clearTimeout(maxT); clearTimeout(quietT);
      onFail(ERRORS[code] || 'The phone stopped listening. Tap the mic to try again, or type the job.');
    };
    rec.onend = () => {
      if (ended) return;
      // Some phones stop after each sentence even when asked to keep going: carry on until it's quiet.
      if (!stoppedByUs && Date.now() - started < MAX_MS - 1000) { restart(); return; } // the quiet timer ends it
      finish();
    };
    try { rec.start(); } catch { ended = true; clearTimeout(firstT); clearTimeout(maxT); onFail('The phone could not start listening. Tap the mic again, or type the job.'); }
  }
  function restart() {
    start.prev = finals.slice();
    interim = '';
    try { rec.onend = null; rec.onerror = null; rec.onresult = null; rec.abort(); } catch { /* fine */ }
    if (!ended) start();
  }
  start.prev = [];
  start();
  return { stop: () => finish() };
}

/** Wire the mic on a page. onHeard({ text, result }) gets what was said. */
export function wireMic(root, { type, onHeard }) {
  const btn = root.querySelector('#mic');
  if (!btn) return;
  const title = root.querySelector('#mic-title');
  const sub = root.querySelector('#mic-sub');
  const heard = root.querySelector('#mic-heard');
  const subText = sub.textContent;
  let live = null;
  const reset = () => { live = null; btn.classList.remove('live'); title.textContent = 'Say the job'; sub.textContent = subText; };
  btn.onclick = () => {
    if (live) { live.stop(); return; } // a second tap means "done"
    btn.classList.add('live');
    title.textContent = 'Listening… tap when done';
    sub.textContent = navigator.onLine === false ? 'No signal: some phones can\'t listen without it.' : 'Say it like you would on the radio.';
    heard.hidden = false;
    heard.innerHTML = '<span class="soft">Go ahead…</span>';
    live = listen({
      type,
      onUpdate: (text) => { heard.innerHTML = `<q>${esc(text)}</q>`; },
      onDone: (got) => {
        reset();
        heard.innerHTML = `<q>${esc(got.text)}</q>`;
        if (!got.result.found.length && !got.result.type && !Object.keys(got.result.extras).length && !got.result.no_owner) {
          heard.innerHTML += '<br><span class="soft">I couldn\'t pick out the car or places. Try again slower, or type it.</span>';
          return;
        }
        onHeard(got);
      },
      onFail: (msg) => {
        reset();
        heard.hidden = false;
        heard.innerHTML = `<span class="soft">${esc(msg)}</span>`;
      },
    });
  };
  // Leaving the page stops the mic.
  const stopOnLeave = () => { if (live) { const l = live; live = null; l.stop(); } window.removeEventListener('hashchange', stopOnLeave); };
  window.addEventListener('hashchange', stopOnLeave);
}

/** Keep what was said for the job form (the driver may still have to pick the kind of job). */
export function storeVoice(got) {
  const r = got.result;
  sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), heard: got.text, type: r.type, fields: r.fields, extras: r.extras, no_owner: r.no_owner }));
}

/** What was said on the New tow page, once (it's removed so it can't fill a later job). */
export function takeVoice() {
  let v = null;
  try { v = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { v = null; }
  sessionStorage.removeItem(KEY);
  if (!v || !v.at || Date.now() - v.at > KEEP_MS || typeof v.fields !== 'object') return null;
  return v;
}

/**
 * Put what was said into the job form. Only empty boxes, or ones an earlier saying filled, are changed: never what the
 * driver typed. Filled boxes are marked so the driver sees what to check. Returns the list of boxes filled.
 */
export function fillForm(f, v, t, filledBefore = {}) {
  const fields = { ...v.fields };
  // A drop-off said for the other kind of job still belongs in this form's drop-off box.
  if (t === 'impound' && !fields.pound_name && fields.taken_to) fields.pound_name = fields.taken_to;
  if (t === 'crash' && !fields.taken_to && fields.pound_name) fields.taken_to = fields.pound_name;
  if (t === 'impound') delete fields.taken_to; else delete fields.pound_name;
  const got = [];
  for (const [k, val] of Object.entries(fields)) {
    const box = f.elements[k];
    if (!box || box.type === 'checkbox' || val == null || val === '') continue;
    const cur = String(box.value || '').trim();
    const gpsOnly = k === 'pickup_location' && /^GPS -?\d/.test(cur); // the quiet GPS fill gives way to a spoken place
    if (cur && cur !== filledBefore[k] && !gpsOnly) continue;
    box.value = val;
    filledBefore[k] = val;
    box.classList.add('ai');
    box.dispatchEvent(new Event('change'));
    got.push(k);
  }
  for (const [code, on] of Object.entries(v.extras || {})) {
    const box = f.elements['x_' + code];
    if (box && box.type === 'checkbox' && box.checked !== !!on) { box.checked = !!on; box.dispatchEvent(new Event('change')); got.push('x_' + code); }
  }
  if (v.no_owner && f.elements.no_owner && !String(f.elements.owner_name?.value || '').trim()) {
    f.elements.no_owner.checked = true;
    f.elements.no_owner.dispatchEvent(new Event('change'));
    got.push('no_owner');
  }
  return got;
}

/** The line on top of the Check page: what was heard, and a switch when the words say the other kind of job. */
export function heardBanner(v, t) {
  if (!v) return '';
  const other = v.type && v.type !== t ? v.type : null;
  return `<div class="heard" id="heard-banner">🎤 I heard: <q>${esc(v.heard)}</q><br><span class="soft">Check each box below and fix anything I got wrong. Nothing is saved until you tap Save.</span>
    ${other ? `<br><b>That sounds like a ${other === 'crash' ? 'crash recovery' : 'police impound'}.</b> <a href="#" id="heard-switch">Switch to ${other === 'crash' ? 'crash recovery' : 'police impound'}</a>` : ''}</div>`;
}

/** The New tow page: listen first, then open the right form, or ask which kind of job when the words don't say. */
export function wirePickType(main, go) {
  wireMic(main, {
    type: null,
    onHeard: (got) => {
      storeVoice(got);
      if (got.result.type) { go(`#/new/${got.result.type}`); return; }
      const heard = main.querySelector('#mic-heard');
      heard.innerHTML += '<br><b>Got it. Now tap the kind of job.</b>';
      main.querySelector('.types')?.classList.add('pulse');
      toast('Now tap police impound or crash recovery');
    },
  });
}

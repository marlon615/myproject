// First-time setup guide for a new business: services and prices, then hours, then the booking link.
// It talks with the device's own built-in voice (free, nothing downloaded), and only during this first setup.
import { h } from '/common.js';

export const WELCOME = "Hi, welcome to FullChair, I'm your assistant to guide you through the setup.";
export const ALL_DONE = "You're all done, enjoy FullChair.";
export const STEPS = ['services', 'hours', 'link'];
const KEY = 'fc-setup-step';
const SHOWN = 'fc-setup-shown';

export const STEP_TEXT = {
  services: 'Step 1 of 3, your services and prices. Tap a service to change its name, price or how long it takes. Tap Add a service for anything missing, and delete what you do not offer. Every service needs a price. Then tap Next at the bottom.',
  hours: 'Step 2 of 3, your hours. Switch on the days you work, set your times, and add breaks if you take them. Then tap Save hours and continue at the bottom.',
  link: 'Step 3 of 3, your booking link. This is where clients book you. Tap Copy or Share, and put it in your Instagram bio and WhatsApp status. Then tap Finish setup.',
};
const NEXT_LABEL = { services: 'Next: your hours', hours: 'Save hours and continue', link: 'Finish setup' };

const canTalk = () => typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function';
const muted = () => localStorage.getItem('fc-mute') === '1';
let lastSaid = [];
let alreadySaid = null; // the step whose words were already said on the Start tap

/** Say the lines out loud (unless muted). Phones only allow this after a tap, so the guide starts on a button. */
export function say(...lines) {
  lastSaid = lines;
  if (!canTalk() || muted()) return;
  try {
    speechSynthesis.cancel();
    for (const line of lines) {
      const u = new SpeechSynthesisUtterance(line);
      u.lang = 'en-US';
      u.rate = 1;
      speechSynthesis.speak(u);
    }
  } catch { /* no voice on this device: the words are on screen anyway */ }
}

export function hush() {
  if (!lastSaid.length) return;
  lastSaid = [];
  try { if (canTalk()) speechSynthesis.cancel(); } catch { /* nothing to stop */ }
}

export const setupStep = () => { try { return sessionStorage.getItem(KEY) || ''; } catch { return ''; } };
const setStep = (s) => { try { if (s) sessionStorage.setItem(KEY, s); else sessionStorage.removeItem(KEY); } catch { /* private mode */ } };

/** True once per session for a business that has not finished setup, so the guide opens by itself the first time. */
export function shouldOpenGuide(me) {
  if (!me || me.setup_done !== 0) return false;
  try {
    if (sessionStorage.getItem(SHOWN)) return false;
    sessionStorage.setItem(SHOWN, '1');
  } catch { /* private mode: open it anyway */ }
  return true;
}

function muteButton() {
  if (!canTalk()) return null;
  const b = h('button.btn.xs.ghost.mute', { type: 'button' });
  const paint = () => { b.textContent = muted() ? '🔇 Voice off' : '🔊 Mute'; b.setAttribute('aria-label', muted() ? 'Turn voice on' : 'Mute voice'); };
  b.onclick = () => {
    localStorage.setItem('fc-mute', muted() ? '0' : '1');
    paint();
    if (muted()) { const keep = lastSaid; hush(); lastSaid = keep; } else say(...lastSaid);
  };
  paint();
  return b;
}

/** The first screen of setup. Nothing is said until they tap Start (devices need a tap first). */
export function welcomeView(me, go) {
  return h('div.stack',
    h('div.card.gold.stack-sm.center',
      h('div', { style: { fontSize: '44px' } }, '👋'),
      h('h2', 'Welcome to FullChair'),
      h('p.muted', 'Three quick steps: your services and prices, your hours, and your booking link. I will talk you through each one.')),
    h('button.btn.primary.block', {
      onclick: () => {
        setStep('services');
        alreadySaid = 'services';
        say(WELCOME, STEP_TEXT.services);
        go('services');
      },
    }, 'Start setup'),
    h('div.center', muteButton()),
    h('p.tiny.faint.center', `${me.business_name || 'Your business'} · the voice uses your device's own speaker`));
}

/** Shown after the last step. Marks setup as done on the server so the guide never comes back. */
export async function doneView({ api, loadMe, mount, view, go }) {
  setStep('');
  hush();
  say(ALL_DONE);
  mount(view, h('div.stack',
    h('div.card.gold.stack-sm.center',
      h('div', { style: { fontSize: '44px' } }, '✅'),
      h('h2', "You're all done"),
      h('p.muted', 'Enjoy FullChair. Clients can now book you on your link, and new bookings show on Today.')),
    h('button.btn.primary.block', { onclick: () => go('today') }, 'Go to Today')));
  try { await api('PATCH', '/api/me', { setup_done: true }); await loadMe(); } catch { /* tried again next time they open the app */ }
}

/**
 * After a screen is drawn: on a setup step, put the guide card on top and the Next button at the bottom;
 * on any other screen, a small banner that brings them back to the step they were on.
 */
export function decorate(name, { me, view, go, onNext }) {
  if (!me || me.setup_done !== 0) return;
  let step = setupStep();
  if (!step || name === 'welcome') return;
  const root = view.firstElementChild;
  if (!root) return;
  if (STEPS.includes(name)) {
    step = name;
    setStep(step);
    const n = STEPS.indexOf(step) + 1;
    root.prepend(h('div.guide',
      h('div.grow', h('small', `Setup ${n} of 3`), h('div', STEP_TEXT[step].replace(/^Step \d of 3, /, '').replace(/^./, (c) => c.toUpperCase()))),
      muteButton()));
    if (step !== 'hours') {
      root.append(h('div.sticky-cta.over-tabs', h('button.btn.primary.block', { onclick: (e) => onNext(step, e.currentTarget) }, NEXT_LABEL[step])));
    }
    if (alreadySaid === step) alreadySaid = null; else say(STEP_TEXT[step]);
    return;
  }
  hush();
  const n = STEPS.indexOf(step) + 1;
  root.prepend(h('button.guide.slim', { onclick: () => go(step) },
    h('div.grow', h('small', `Setup ${n} of 3`), h('div', 'Tap to finish setting up FullChair')), h('span.chev', '›')));
}

/** Move to the next step, or to the done screen after the last one. */
export function nextStep(step, go) {
  const i = STEPS.indexOf(step);
  if (i < STEPS.length - 1) { setStep(STEPS[i + 1]); go(STEPS[i + 1]); } else go('welcome?done=1');
}

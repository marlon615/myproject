// The warm, step-by-step voice setup guide. It talks with the device's own built-in voice (free, nothing downloaded),
// shows every word on screen too, and can be muted. Phones only allow speech after a tap, so it starts on a button.
import { h, put, store } from './common.js';
import { WELCOME_LINE, APP_NAME } from './shared/brand.js';

const canTalk = () => typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function';
const muted = () => store.get('fuel:mute', false);

export function say(...lines) {
  if (!canTalk() || muted()) return;
  try {
    speechSynthesis.cancel();
    for (const line of lines) {
      const u = new SpeechSynthesisUtterance(line);
      u.lang = 'en-US'; u.rate = 0.97; u.pitch = 1.02;
      speechSynthesis.speak(u);
    }
  } catch { /* no voice on this device: the words are on screen anyway */ }
}
export function hush() { try { if (canTalk()) speechSynthesis.cancel(); } catch { /* nothing to stop */ } }

export const STATION_STEPS = [
  { title: 'Your tanks', say: 'Step 1, your tanks. Add each tank at your station: its name, the fuel it holds, and its size. If you have the dip chart, paste it in. If not, the tank\'s width and length are enough for a round tank, and I\'ll work out the litres for you. Take your time, you can always change it later.', go: 'tanks' },
  { title: 'Your fuel company', say: 'Step 2, your fuel company. Type the WhatsApp number or the email address you use to order fuel. When you order, I\'ll write the order out neatly and have it ready to send to them. You always press send yourself.', go: 'supplier' },
  { title: 'Stickers for the fill pipes', say: 'Step 3, the stickers. I\'ve made a QR sticker for each tank. Print them and stick each one by its fill pipe. When a truck comes, you scan the sticker before the hose goes on, and I\'ll tell you to stop if the fuel is wrong for that tank.', go: 'stickers' },
  { title: 'Morning readings', say: 'Step 4, morning readings. Each morning, dip your tanks and put in the readings. That is how I learn how much you sell, and I\'ll warn you before a tank runs out, so you can order in good time.', go: 'readings' },
];
export const STATION_DONE = `You're all set. When a truck arrives, just tap Truck's here, and I'll walk you through the delivery step by step. We're glad you're here, enjoy ${APP_NAME}.`;

export const OWNER_STEPS = [
  { title: 'Your prices', say: 'Step 1, your prices. Put in what you pay per litre for each fuel. I use it to show every shortage in dollars, so you can see exactly what it costs you. You can also set how small a difference still counts as matching.', go: 'settings' },
  { title: 'Your stations', say: 'Step 2, your stations. Add each of your stations. For each one you get a private link for the manager. Send it to them, and they\'ll get their own friendly guide to set up their tanks.', go: 'stations' },
  { title: 'Your dashboard', say: 'Step 3, your dashboard. This front screen shows your shortages this week and this month, in litres and dollars, every delivery at every station, low tanks and orders. Shortages show up here as soon as a station sends them, and I\'ll email you straight away at the address you put in Settings, under Email alerts.', go: 'home' },
];
export const OWNER_DONE = `You're all set. We're really glad to have you with the Marlon team. Enjoy ${APP_NAME}, and come back to this guide any time from More.`;

/**
 * Show the guide as a card at the top of the screen. onGo(stepKey) opens the screen for a step.
 * Returns nothing; the guide remembers where it was on this device.
 */
export function openGuide({ steps, done, onGo, onFinish, storeKey }) {
  document.querySelector('.guide-bg')?.remove();
  let i = Math.max(-1, Math.min(steps.length, store.get(storeKey, -1)));
  const bg = h('div', { class: 'guide-bg' });
  const card = h('div', { class: 'guide-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Setup guide' });
  bg.append(card);
  const close = () => { hush(); bg.remove(); };
  const muteBtn = () => canTalk() ? h('button', { class: 'btn-plain btn-small', onclick: (e) => { store.set('fuel:mute', !muted()); e.target.textContent = muted() ? 'Voice off' : 'Mute voice'; if (muted()) hush(); else draw(true); } }, muted() ? 'Voice off' : 'Mute voice') : null;
  function draw(speak) {
    store.set(storeKey, i);
    card.replaceChildren();
    if (i < 0) {
      put(card, h('div', { class: 'guide-ic', 'aria-hidden': 'true' }, '⛽'), h('h2', {}, `Welcome to ${APP_NAME}`), h('p', {}, WELCOME_LINE),
        h('p', { class: 'muted' }, `${steps.length} short steps. I'll talk you through each one${canTalk() ? '' : ' (this device can\'t speak, so the guide is written out)'}.`),
        h('button', { class: 'btn-block', onclick: () => { i = 0; say(WELCOME_LINE, steps[0].say); draw(false); } }, 'Start the guide'),
        h('div', { class: 'row between' }, muteBtn(), h('button', { class: 'btn-plain btn-small', onclick: close }, 'Later')));
      return;
    }
    if (i >= steps.length) {
      put(card, h('div', { class: 'guide-ic', 'aria-hidden': 'true' }, '✅'), h('h2', {}, 'All done'), h('p', {}, done),
        h('button', { class: 'btn-block', onclick: () => { close(); onFinish?.(); } }, 'Go to my app'));
      if (speak) say(done);
      return;
    }
    const st = steps[i];
    put(card, h('div', { class: 'small muted' }, `Step ${i + 1} of ${steps.length}`), h('h2', {}, st.title), h('p', {}, st.say),
      h('div', { class: 'dots' }, steps.map((_, k) => h('i', { class: k <= i ? 'on' : '' }))),
      h('button', { class: 'btn-block', onclick: () => { hush(); bg.classList.add('mini'); onGo?.(st.go); } }, `Open ${st.title.toLowerCase()}`),
      h('div', { class: 'row between' },
        h('button', { class: 'btn-plain btn-small', onclick: () => { i -= 1; draw(true); } }, 'Back'),
        muteBtn(),
        h('button', { class: 'btn-soft btn-small', onclick: () => { i += 1; draw(true); } }, i === steps.length - 1 ? 'Finish' : 'Next step')));
    if (speak) say(st.say);
  }
  // A small "back to the guide" pill while the person works on a step's screen.
  const pillBtn = h('button', { class: 'guide-pill', onclick: () => { bg.classList.remove('mini'); draw(true); } }, 'Back to the setup guide');
  bg.append(pillBtn);
  document.body.append(bg);
  draw(false);
}

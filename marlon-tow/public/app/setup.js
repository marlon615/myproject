// First-time setup guide for a new boss: prices, then drivers, then trucks, one screen at a time.
// It talks with the phone's own built-in voice (free, nothing downloaded), only during this first setup.
import { api, esc } from '../common.js';
import { S, screen, go } from './state.js';

export const WELCOME = "Hi, welcome to Marlon Tow, I'm your assistant to guide you through the setup.";
export const ALL_DONE = "You're all done, enjoy Marlon Tow.";

const canTalk = () => typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function';
const muted = () => localStorage.getItem('mt-mute') === '1';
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
  } catch { /* no voice on this phone: the words are on screen anyway */ }
}

export function hush() {
  if (!lastSaid.length) return; // nothing was said on this page
  lastSaid = [];
  try { if (canTalk()) speechSynthesis.cancel(); } catch { /* nothing to stop */ }
}

/** What the guide says on each setup screen. */
export function stepText(step) {
  const unit = S.company?.unit === 'km' ? 'kilometre' : 'mile';
  return {
    prices: `Step 1 of 3, your prices. Put in what you charge for a police impound tow and a crash recovery, your price per ${unit}, storage per day, and any extras like winching. Then tap Save prices.`,
    team: 'Step 2 of 3, your drivers. Tap Add a driver, type their name and phone, then send them their sign-in link. Add as many drivers as you like. Tap Continue when you are done.',
    trucks: 'Step 3 of 3, your trucks. Tap Add a truck and give it a name. Add each truck you have. Tap Continue when you are done.',
  }[step];
}

/** The guide card at the top of a setup screen, with the mute button. */
export function guideCard(main, step) {
  const card = document.createElement('div');
  card.className = 'guide';
  card.innerHTML = `<div class="t"><small>Setup ${{ prices: 1, team: 2, trucks: 3 }[step]} of 3</small>${esc(stepText(step))}</div>${muteButton()}`;
  main.prepend(card);
  wireMute(card);
  if (alreadySaid === step) { alreadySaid = null; return; }
  say(stepText(step));
}

function muteButton() {
  if (!canTalk()) return '';
  return `<button type="button" class="mute" id="mute" aria-label="${muted() ? 'Turn voice on' : 'Mute voice'}">${muted() ? '🔇 Voice off' : '🔊 Mute'}</button>`;
}

function wireMute(root) {
  const b = root.querySelector('#mute');
  if (!b) return;
  b.onclick = () => {
    const nowMuted = !muted();
    localStorage.setItem('mt-mute', nowMuted ? '1' : '0');
    b.textContent = nowMuted ? '🔇 Voice off' : '🔊 Mute';
    b.setAttribute('aria-label', nowMuted ? 'Turn voice on' : 'Mute voice');
    if (nowMuted) hush(); else say(...lastSaid);
  };
}

/** The first screen a new boss sees. Nothing is said until they tap Start (phones need a tap first). */
export function welcome() {
  const main = screen({ title: 'Welcome', nav: false });
  main.innerHTML = `<div class="welcome"><div class="ic">🚛</div><h2>Welcome to Marlon Tow</h2>
    <p class="soft">Three quick steps: your prices, your drivers and your trucks. I'll talk you through each one.</p></div>
    <button class="btn primary block" id="start">Start setup</button>
    ${canTalk() ? `<div class="center mt">${muteButton()}</div>` : ''}`;
  wireMute(main);
  main.querySelector('#start').onclick = () => {
    // Said here, on the tap, because phones only start the voice from a tap.
    say(WELCOME, stepText('prices'));
    alreadySaid = 'prices';
    go('#/setup/prices');
  };
}

/** Last screen: mark setup done so it never shows again. */
export async function done() {
  const main = screen({ title: 'All set', nav: false });
  main.innerHTML = `<div class="welcome"><div class="ic">✅</div><h2>You're all done</h2>
    <p class="soft">Enjoy Marlon Tow. Tap New tow at the bottom to start your first job. You can change prices, drivers and trucks any time under More.</p></div>
    <button class="btn primary block" id="go">Go to my dashboard</button>`;
  say(ALL_DONE);
  main.querySelector('#go').onclick = () => { hush(); go('#/'); };
  try {
    await api('PATCH', '/api/company', { setup_done: true });
    if (S.company) S.company.setup_done = 1;
    await S.refreshMe?.();
  } catch { /* tried again next time they open the app */ }
}

/** A new boss who hasn't finished setup is sent to the guide once each time they open the app. */
export function needsSetup() {
  return Boolean(S.boss && S.company && S.company.setup_done === 0 && !S.locked && sessionStorage.getItem('mt-setup-shown') !== '1');
}

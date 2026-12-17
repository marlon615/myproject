// The website demo: watch only. It plays real screens from a sample store, one step at a time, with the warm voice
// if the visitor wants it. No camera, no sign-in, nothing saved, nothing sent. Words are easy to change here.
import { APP_NAME } from './shared/core.js';
import { say, hush } from './shared/voice.js';

const STEPS = [
  { img: '1-name', title: 'Set up a product once',
    text: `Here's our sample store. First, the product goes in one time. Scan the barcode, or tap No barcode, then type the name, Betty Tin Milk, and how many should be on the shelf. Or upload the list from your till and every product comes in at once.` },
  { img: '2-photo', title: 'One photo teaches the camera',
    text: `Next, one clear photo of the front of the tin, inside the box on the screen. That's all ${APP_NAME} needs to know Betty Tin Milk from now on. It only takes a few seconds.` },
  { img: '3-front', title: 'Point at the front of the row',
    text: `Now it's stock take day. The worker holds the phone up to the front of the row, with the whole row in the picture. In about a second, Betty Tin Milk pops up on the screen, with 6 across the front.` },
  { img: '4-over', title: 'Go over the top, to the back',
    text: `Then they move the phone slowly over the top of the row, toward the back. The count goes up as they go. Here it's 6 across and 2 deep, so 12 so far.` },
  { img: '5-total', title: 'Total: 18 tins',
    text: `At the back, the app shows the total. 18 tins. The worker checks it and taps Add. It saves right on the phone, so it works with no signal too.` },
  { img: '6-finish', title: 'Finish the count',
    text: `When their shelves are done, the worker taps Finish count, and everything goes straight to the boss. Up to 5 workers can count at the same time, each on their own phone.` },
  { img: '7-boss', title: 'The boss sees it all',
    text: `Now the boss's dashboard. The stock value at cost, the missing stock, the losses and how many items were counted, all worked out for you. This part is for the boss only.` },
  { img: '8-lines', title: 'Every line checked',
    text: `Each product shows what it should be, what was counted, and the money difference. Short lines get a reason, like damaged or theft, and anything odd can be counted again.` },
  { img: '9-proof', title: 'Photo proof',
    text: `Every count keeps the shelf photo it came from, so the boss can look back and see exactly what was on the shelf. Only the boss can open these.` },
  { img: '10-reports', title: 'Reports for the accountant',
    text: `When the boss approves, the report is ready. A PDF and a spreadsheet, with the stock value and the losses, to send to the accountant in one tap. That's ${APP_NAME}. Thank you so much for watching.` },
];

const $ = (id) => document.getElementById(id);
let i = 0, playing = false, timer = null;
// Fetch the next picture early so each step shows at once.
const warm = (n) => { if (STEPS[n]) { const im = new Image(); im.src = `/demo/${STEPS[n].img}.webp`; } };

function show(n) {
  i = Math.max(0, Math.min(STEPS.length - 1, n));
  const s = STEPS[i];
  $('shot').src = `/demo/${s.img}.webp`;
  $('shot').alt = s.title;
  $('step').textContent = `Step ${i + 1} of ${STEPS.length}`;
  $('title').textContent = s.title;
  $('text').textContent = s.text;
  $('dots').innerHTML = STEPS.map((_, k) => `<i class="${k <= i ? 'on' : ''}"></i>`).join('');
  $('back').disabled = i === 0;
  const last = i === STEPS.length - 1;
  $('next').textContent = last ? 'Watch again' : 'Next ›';
  $('end').classList.toggle('on', last);
  $('play').classList.toggle('off', last && !playing);
  warm(i + 1);
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' }); // the new picture is always in view
  clearTimeout(timer);
  if (playing) {
    const go = () => { if (!playing) return; if (last) stop(); else show(i + 1); };
    const spoke = say(s.text, { onEnd: () => { timer = setTimeout(go, 900); } });
    if (!spoke) timer = setTimeout(go, 7000); // no voice on this device: move on by itself
  }
}
function stop() { playing = false; clearTimeout(timer); hush(); $('play').textContent = '▶ Play it for me, with voice'; }

$('next').onclick = () => { const wasPlaying = playing; if (i === STEPS.length - 1) { stop(); show(0); return; } if (!wasPlaying) hush(); show(i + 1); };
$('back').onclick = () => { if (!playing) hush(); show(i - 1); };
$('play').onclick = () => {
  if (playing) { stop(); return; }
  playing = true; $('play').textContent = '❚❚ Pause';
  show(i === STEPS.length - 1 ? 0 : i);
};
document.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') $('next').click(); if (e.key === 'ArrowLeft') $('back').click(); });
show(0);

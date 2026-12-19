// The voice set-up guide: the phone or computer reads each step out loud, warmly, at an easy pace.
export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

function pickVoice() {
  const vs = speechSynthesis.getVoices();
  const en = vs.filter((v) => /^en/i.test(v.lang));
  return en.find((v) => /natural|neural|premium|enhanced/i.test(v.name)) || en.find((v) => /samantha|google us english|aria|jenny/i.test(v.name)) || en[0] || vs[0] || null;
}

export function say(text, { onEnd } = {}) {
  if (!canSpeak()) return false;
  speechSynthesis.cancel();
  const parts = String(text).split(/(?<=[.!?])\s+/);
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p);
    const v = pickVoice(); if (v) u.voice = v;
    u.rate = 0.95; u.pitch = 1.02;
    if (i === parts.length - 1 && onEnd) u.onend = onEnd;
    speechSynthesis.speak(u);
  });
  return true;
}
export function hush() { if (canSpeak()) speechSynthesis.cancel(); }

// Said once on each counting phone, the first time the camera opens.
export const COUNT_TIP = (app) => `Hi, and thank you for counting with ${app} today. Here's the one thing to remember: fit the whole row in the picture, so nothing is cut off at the edges. Hold still for a moment, and the product's name will pop up. Then move slowly over the top, to the back, and I'll count as you go.`;

// Warm and friendly all the way through, like a friend welcoming them in. Wording is easy to change here.
export const GUIDE = (app) => [
  { key: 'welcome', title: `Welcome to ${app}`,
    text: `Hi, welcome to ${app}. It's so nice to have you here with the Marlon team. I hope you really enjoy your time with us. I'm right here to help you get set up, step by step, so take your time. There are just four easy steps, and you can stop whenever you like and pick up right where you left off.` },
  { key: 'products', title: 'Step 1. Your products',
    text: `Let's start with your products. If your till can give you a product list as a spreadsheet, just upload it on the Products page, and every name, barcode, cost price and stock number comes in at once. No till list? That's perfectly fine. Open the counting app on your phone, tap Set up products, scan each barcode, and type the name and how many are on the shelf. You're doing great.` },
  { key: 'photos', title: 'Step 2. Teach the camera',
    text: `Next, let's help the camera get to know your products. On your phone, tap Set up products, scan the barcode, and take one photo of the front of the product inside the box on the screen. One clear photo is all it needs. If you like, a second photo in different light makes it even sharper.` },
  { key: 'costs', title: 'Step 3. Cost prices',
    text: `Now for the money side, and this part is just for you. Put in each product's cost price once, on the Products page, or bring them in with your till list. Only you can see cost prices, stock values and losses. Your counting team never sees them. After every count, ${app} works out what your stock is worth, what's missing, and what it cost you, so you don't have to.` },
  { key: 'team', title: 'Step 4. Your counting team',
    text: `Last step, and you're nearly there. On the Team page, add each person who counts. Each one gets their own counting link. Send it to their phone, and it opens the counting app, already signed in. Your package comes with five counting links. When they count, the one thing to remember is to fit the whole row in the picture, so nothing is cut off at the edges. Whenever you're ready, tap Start a stock take, and your team can begin.` },
  { key: 'thanks', title: "You're all set",
    text: `And that's it, you're all set. Thank you so much for choosing ${app}. We're here for you every step of the way, and we're really excited to grow with you. Here's to easy stock takes from now on.` },
];

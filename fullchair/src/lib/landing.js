// Parts of the front page that depend on settings: the plan price, the demo video and the AI card.
import { escapeHtml, planPrice } from './util.js';
import { aiReady } from './features.js';

/** The demo video built into the site (public/media), used when DEMO_VIDEO_URL is not set. */
export const BUILT_IN_DEMO = '<div class="video-frame video-phone"><video src="/media/fullchair-demo.mp4" poster="/media/fullchair-demo-poster.jpg" '
  + 'controls playsinline muted preload="none" width="540" height="1318" aria-label="FullChair demo: a client books, then the business\'s day, payment, receipt, money and QR code"></video></div>';

/** The demo video from DEMO_VIDEO_URL: a YouTube or Vimeo link, or a direct .mp4/.webm file. Otherwise the built-in demo. */
export function demoVideoHtml(url) {
  const u = String(url || '').trim();
  let m;
  if ((m = /^https:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/.exec(u))) {
    return `<div class="video-frame"><iframe src="https://www.youtube-nocookie.com/embed/${m[1]}" title="FullChair demo video" loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>`;
  }
  if ((m = /^https:\/\/(?:www\.)?vimeo\.com\/(\d{4,12})/.exec(u))) {
    return `<div class="video-frame"><iframe src="https://player.vimeo.com/video/${m[1]}" title="FullChair demo video" loading="lazy" allow="fullscreen; picture-in-picture" allowfullscreen></iframe></div>`;
  }
  if (/^https:\/\/[^\s"'<>]+\.(?:mp4|webm|mov)(?:\?[^\s"'<>]*)?$/i.test(u)) {
    return `<div class="video-frame"><video src="${escapeHtml(u)}" controls playsinline preload="metadata"></video></div>`;
  }
  return BUILT_IN_DEMO;
}

const AI_TEXT = 'Answers booking messages on WhatsApp Business and Instagram and books clients into your free times. Never answers partners, friends or family.';

/** The AI card among the features, only once AI replies really work in this deployment. */
export function aiFeatureHtml(env) {
  if (!aiReady(env)) return '';
  return `<article class="feature"><div class="ico">💬</div><h3>AI booking replies</h3><p>${AI_TEXT}</p></article>`;
}

/** What is coming next, said plainly. Parts that already work here are left out; nothing left, no section. */
export function onTheWayHtml(env) {
  const items = [];
  if (!aiReady(env)) {
    items.push(['💬', 'AI booking replies', `${AI_TEXT} This starts once Meta approves FullChair for WhatsApp Business and Instagram.`]);
    items.push(['📤', 'Reminders and receipts that send by themselves', 'From your WhatsApp Business number, with no tap needed. Until then, they open in your WhatsApp or texts, written and ready to send.']);
  }
  items.push(['💳', 'Pay for your plan online', 'For now, the My plan page in the app shows how to pay.']);
  return '<section class="sec soon-sec" id="soon"><h2>On the way <span class="soon">Coming soon</span></h2>'
    + '<p class="lead">Not in the app yet. We will say so in the app when each one is ready.</p><div class="soon-list">'
    + items.map(([ico, t, d]) => `<div class="soon-item"><div class="ico">${ico}</div><div><h3>${t}</h3><p>${d}</p></div></div>`).join('')
    + '</div></section>';
}

export async function planPriceText(env) {
  const p = await env.DB.prepare(`SELECT price_cents, currency FROM plans WHERE id = 'standard'`).first().catch(() => null);
  return planPrice(p ? p.price_cents : 2500, p ? p.currency : 'USD');
}

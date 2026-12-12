// Parts of the front page that depend on settings: the plan price, the demo video and the AI card.
import { escapeHtml, planPrice } from './util.js';
import { aiReady } from './features.js';

/** The demo video from DEMO_VIDEO_URL: a YouTube or Vimeo link, or a direct .mp4/.webm file. Otherwise a placeholder. */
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
  return '<div class="video-frame video-soon"><div class="play">▶</div><p>Demo video coming soon</p></div>';
}

export function aiFeatureHtml(env) {
  const ready = aiReady(env);
  return `<div class="ico">💬</div><h3>AI booking replies${ready ? '' : ' <span class="soon">Coming soon</span>'}</h3>`
    + '<p>Answers booking messages on WhatsApp Business and Instagram and books clients into free slots. Never answers friends or family.</p>';
}

export async function planPriceText(env) {
  const p = await env.DB.prepare(`SELECT price_cents, currency FROM plans WHERE id = 'standard'`).first().catch(() => null);
  return planPrice(p ? p.price_cents : 2500, p ? p.currency : 'USD');
}

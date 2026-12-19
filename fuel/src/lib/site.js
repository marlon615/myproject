// The website's questions and answers, made from the same list the app shows (public/shared/faq.js).
import { FAQ } from '../../public/shared/faq.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function faqHtml() {
  const groups = [...new Set(FAQ.map((f) => f.group))];
  return groups.map((g) => `<div class="qgroup"><h3>${esc(g)}</h3>${FAQ.filter((f) => f.group === g).map((f) => `<details class="q"><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('')}</div>`).join('\n');
}

/** For search engines: the questions as structured data. */
export function faqJsonLd(appName) {
  return JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q.replaceAll('{{APP}}', appName), acceptedAnswer: { '@type': 'Answer', text: f.a.replaceAll('{{APP}}', appName) } })) });
}

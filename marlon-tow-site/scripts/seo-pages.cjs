/**
 * Search pages for the Marlon Tow website. Each page answers one thing tow companies type into Google
 * ("towing software", "tow truck app", "towing invoice", "impound yard software", "towing software Jamaica"):
 * the problem first, then how Marlon Tow fixes it, a few questions and answers, and the free-trial button.
 * Writes public/<slug>.html for each page, plus public/sitemap.xml and public/robots.txt.
 * Only features the app has today. No prices here (they live on the home page).
 * Usage: node scripts/seo-pages.cjs   (npm run pack, test, deploy and check run it first)
 */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), PUB = path.join(ROOT, 'public');
const SITE = (process.env.SITE_URL || 'https://marlon-tow-site.marlon615.workers.dev').replace(/\/$/, '');
const APP_LOGIN = 'https://marlon-tow.marlon615.workers.dev/?login=1';
const EMAIL = 'marlonappsales@gmail.com';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const strip = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

const PAGES = [
  {
    slug: 'towing-software',
    title: 'Towing software for tow and wrecker companies | Marlon Tow',
    description: 'Towing software that replaces the paper tow book: every tow, photo, bill and receipt in one app, on any computer, laptop, tablet or phone. 14 days free.',
    h1: 'Towing software that replaces the paper tow book',
    lead: 'Marlon Tow is towing software for tow and wrecker companies of any size. Every tow, photo, bill and receipt is in one place, from the first call to the moment the car leaves your yard.',
    problemTitle: 'Where a tow company loses money today',
    problems: [
      'Tow slips are written by hand, then get wet, torn or lost.',
      'Damage photos sit in drivers\' phones, so there is no proof when an owner complains.',
      'Storage days are counted by hand and never billed in full.',
      'The boss can\'t see how many tows each driver did, or what each one brought in.',
    ],
    fixTitle: 'How Marlon Tow fixes it',
    fixes: [
      ['Every tow saved at once', 'The time, place, driver, car and plate are saved the moment the tow starts. Take a photo of the car and the plate and car details fill in.'],
      ['Photos on the job', 'Damage photos are saved on the tow itself, with the date and time, so the proof is one tap away.'],
      ['The bill works itself out', 'Tow, distance, extras like winching, and storage by the day, all from your own prices.'],
      ['Paid, signed and receipted', 'The owner signs on the screen and gets a receipt with a QR code by WhatsApp or as a PDF.'],
      ['Boss dashboard', 'Tows today, cars in the yard, money collected, money owed, and each driver\'s jobs.'],
      ['Works anywhere', 'Any computer, laptop, tablet or phone, right in the web browser. Drivers keep working with no signal.'],
    ],
    faq: [
      ['Is Marlon Tow for small tow companies?', 'Yes. It works for one truck or a whole fleet. Every plan has every feature, with unlimited drivers and unlimited tows.'],
      ['Do I need to install anything?', 'No. It runs in the web browser on any computer, laptop, tablet or phone. The office can use a computer while drivers use their phones.'],
      ['How long does it take to set up?', 'Minutes. A built-in voice guide walks you through your prices, drivers and trucks, step by step.'],
      ['Can I try it first?', 'Yes. You get 14 days free with every feature. Cancel before then and you pay nothing.'],
    ],
  },
  {
    slug: 'tow-truck-app',
    title: 'Tow truck app for drivers: photos, signatures, receipts | Marlon Tow',
    description: 'A tow truck app your drivers learn in minutes. Car photo fills in the plate, damage photos, signature on screen and QR receipts. Works with no signal.',
    h1: 'The tow truck app your drivers learn in minutes',
    lead: 'Drivers get in with one link you send them. No passwords. From then on, every tow they do is in the app, with photos, the bill and the receipt.',
    problemTitle: 'What goes wrong on the road today',
    problems: [
      'Drivers write slips by hand at the roadside, and half of them can\'t be read later.',
      'Plates and car details are copied wrong, so the car is hard to find in the yard.',
      'There is no signal on the highway, so phone apps stop working.',
      'Cash and payments taken by drivers are hard to track back at the office.',
    ],
    fixTitle: 'What your drivers get',
    fixes: [
      ['One link to get in', 'You add a driver and send their own sign-in link by WhatsApp or text. One tap and they\'re in.'],
      ['Car photo fills it in', 'Snap the car and the plate, make, model and colour fill in for the driver.'],
      ['Damage photos', 'Proof of the car\'s condition, saved on the tow with the date and time.'],
      ['Signature on screen', 'The owner signs on the screen when they pay and collect the car.'],
      ['Works with no signal', 'Jobs, drop-offs and payments are kept on the device and send by themselves when signal comes back.'],
      ['Office sees it live', 'The boss sees each driver\'s tows and the money taken, on a computer, laptop, tablet or phone.'],
    ],
    faq: [
      ['How many drivers can I add?', 'As many as you like, on every plan. There is no charge per driver or per tow.'],
      ['Do drivers need a new phone?', 'No. The app runs in the web browser of the phone they already have.'],
      ['What if a driver leaves the company?', 'Switch their access off in the app. Their past tows stay in your records.'],
      ['Can I try it first?', 'Yes. 14 days free with every feature, for every driver.'],
    ],
  },
  {
    slug: 'towing-invoice',
    title: 'Towing invoice and receipt app with QR codes | Marlon Tow',
    description: 'Make towing invoices and receipts in seconds: tow, distance, winching and storage from your own prices, a signature on screen, and a QR receipt by WhatsApp or PDF.',
    h1: 'Towing invoices and receipts, worked out for you',
    lead: 'Marlon Tow works out the whole tow bill from your own prices, takes the payment and the signature, and gives the owner a receipt with a QR code.',
    problemTitle: 'Why tow bills come out short',
    problems: [
      'Bills are added up by hand, so winching, after-hours and extras get missed.',
      'Storage days are guessed when the car is finally collected.',
      'Paper receipts are lost, and copies are hard to find when someone disputes a charge.',
      'The pound has to phone you to ask whether a tow is paid.',
    ],
    fixTitle: 'How the bill and receipt work',
    fixes: [
      ['Your own prices', 'Set your tow price, price per mile or kilometre, extras and storage per day once. The app uses them on every job.'],
      ['Storage adds itself up', 'Storage counts by itself every day the car is in the yard, and it is on the bill when the car is released.'],
      ['Signed on the screen', 'The owner signs when they pay and collect, and the signature goes on the receipt.'],
      ['QR receipt', 'Send the receipt by WhatsApp or as a PDF. Anyone can scan the QR code to see paid or not paid.'],
      ['Who owes you', 'Your dashboard shows money collected and money still owed.'],
      ['Any currency', 'Pick your country and the app uses your currency and miles or kilometres.'],
    ],
    faq: [
      ['Can I change my prices later?', 'Yes. Change them any time. New tows use the new prices.'],
      ['How does the pound check a receipt?', 'They scan the QR code with any camera and see at once whether the tow is paid, part paid or already released.'],
      ['Can I send the receipt by WhatsApp?', 'Yes, by WhatsApp or as a PDF.'],
      ['Can I try it first?', 'Yes. 14 days free with every feature.'],
    ],
  },
  {
    slug: 'impound-yard-management',
    title: 'Impound and storage yard software for tow companies | Marlon Tow',
    description: 'Know every car in your yard: days held, storage owed, damage photos and release with payment. Pounds check paid tows by QR code, with no phone call.',
    h1: 'Know every car in your yard, and what it owes',
    lead: 'Marlon Tow keeps a live yard list: every car you hold, how many days it has been there, and the storage owed on each one.',
    problemTitle: 'Where yard and impound money leaks',
    problems: [
      'Nobody is sure how long a car has been in the yard.',
      'Storage is billed short because the days were never written down.',
      'Owners dispute damage, and the photos can\'t be found.',
      'Releases are slow because the pound phones to check every payment.',
    ],
    fixTitle: 'How Marlon Tow runs the yard',
    fixes: [
      ['Yard list', 'Every car you hold, with the days held and the storage owed, in one list.'],
      ['Storage by the day', 'Mark a car dropped off and storage starts counting by itself.'],
      ['Release and pay', 'The app works out the bill, takes the payment and the signature, and releases the car.'],
      ['Pound checks by QR', 'The pound scans the receipt and sees paid or not paid in seconds. You can also give a pound its own link to look cars up.'],
      ['Photos on file', 'Damage photos stay on the job, with the date and time.'],
      ['Boss dashboard', 'Cars held, money collected and money owed, on any computer, laptop, tablet or phone.'],
    ],
    faq: [
      ['Does it handle police impounds?', 'Yes. Each job has a job type, and police impounds are kept and billed the same way, with storage by the day.'],
      ['Can the pound look cars up?', 'Yes. Give a pound its own link and it can look cars up by plate, job or receipt number.'],
      ['Does storage count on weekends?', 'Storage counts every day the car is held, from your own daily price.'],
      ['Can I try it first?', 'Yes. 14 days free with every feature.'],
    ],
  },
  {
    slug: 'towing-software-jamaica',
    title: 'Towing and wrecker software in Jamaica | Marlon Tow',
    description: 'Wrecker and tow company software made in Jamaica. Replace the paper book with one app for tows, photos, bills, storage and QR receipts. Any device, works offline.',
    h1: 'Wrecker and tow software, made in Jamaica',
    lead: 'Most wrecker companies in Jamaica still run on paper books. Marlon Tow puts every tow, photo, bill and receipt in one app, made by The Marlon Team, M. D. Williams Enterprise.',
    problemTitle: 'Running a wrecker company on a paper book',
    problems: [
      'Wrecker slips get wet, torn and lost, and nobody can read the plate.',
      'Storage at the yard is counted by hand and billed short.',
      'Drivers lose signal on country roads and the job is never written down.',
      'The boss only finds out what came in at the end of the week.',
    ],
    fixTitle: 'How Marlon Tow helps',
    fixes: [
      ['One app for the whole company', 'Tows, photos, bills, storage, payments and receipts, all in one place.'],
      ['Works offline', 'No signal? Jobs are kept on the device and send by themselves when signal is back.'],
      ['Jamaican dollars or US dollars', 'Pick your country and the app uses your currency and phone number format.'],
      ['QR receipts', 'Send receipts by WhatsApp. The pound scans the QR code to see if a tow is paid.'],
      ['Any device', 'Any computer, laptop, tablet or phone, right in the web browser. Nothing to install.'],
      ['Set up with a voice guide', 'A built-in voice walks you through your prices, drivers and trucks.'],
    ],
    faq: [
      ['Who makes Marlon Tow?', 'The Marlon Team, M. D. Williams Enterprise, in Jamaica.'],
      ['Does it work in Kingston, St. Andrew, St. Catherine and the rest of the island?', 'Yes. It works anywhere, and keeps working with no signal.'],
      ['How do I pay for it?', 'Plans are monthly in US dollars through PayPal, after 14 days free.'],
      ['Can I try it first?', 'Yes. 14 days free with every feature, for every driver and truck.'],
    ],
  },
];

const MARK = '<svg class="mark" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="10" fill="#f5a524"/><path d="M11 27V13h4l5 7 5-7h4v14h-4.5v-7l-4.5 6-4.5-6v7z" fill="#1a1203"/></svg>';

function render(p) {
  const url = `${SITE}/${p.slug}`;
  const graph = [
    { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'M. D. Williams Enterprise', url: SITE, email: EMAIL, address: { '@type': 'PostalAddress', addressCountry: 'JM' } },
    { '@type': 'SoftwareApplication', name: 'Marlon Tow', applicationCategory: 'BusinessApplication', operatingSystem: 'Any web browser: computer, laptop, tablet or phone', url: SITE, publisher: { '@id': `${SITE}/#org` }, description: 'Software for tow and wrecker companies: tows, photos, bills, storage, payments and QR receipts in one app.' },
    { '@type': 'FAQPage', mainEntity: p.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
    { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Marlon Tow', item: `${SITE}/` }, { '@type': 'ListItem', position: 2, name: strip(p.h1), item: url }] },
  ];
  const others = PAGES.filter((o) => o.slug !== p.slug);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}">
<meta name="robots" content="index, follow">
<link rel="canonical" href="${url}">
<meta name="theme-color" content="#0b1220">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Marlon Tow">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:url" content="${url}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/site.css">
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')}</script>
<script src="/site.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="wrap">
    <a class="brand" href="/" aria-label="Marlon Tow home">${MARK}<span>Marlon Tow<small>by The Marlon Team</small></span></a>
    <span class="spacer"></span>
    <a class="login" href="${APP_LOGIN}" data-app-login>Log in</a>
    <a class="btn btn-primary btn-sm" href="/start">Start free trial</a>
  </div>
</header>
<main id="main" class="page"><div class="wrap narrow"><article class="card legal seo">
<p class="mute crumbs"><a href="/">Marlon Tow</a> / ${esc(strip(p.h1))}</p>
<h1>${esc(p.h1)}</h1>
<p class="seo-lead">${esc(p.lead)}</p>
<div class="seo-cta"><a class="btn btn-primary" href="/start">Start free trial</a><a class="btn btn-ghost" href="/#demo-sec">Watch the demo</a></div>
<p class="mute">14 days free. Unlimited drivers and tows. Works on any computer, laptop, tablet or phone.</p>

<h2>${esc(p.problemTitle)}</h2>
<ul>
${p.problems.map((x) => `<li>${esc(x)}</li>`).join('\n')}
</ul>

<h2>${esc(p.fixTitle)}</h2>
<div class="seo-grid">
${p.fixes.map(([t, d]) => `<div><h3>${esc(t)}</h3><p>${esc(d)}</p></div>`).join('\n')}
</div>

<h2>Questions</h2>
${p.faq.map(([q, a]) => `<h3>${esc(q)}</h3>\n<p>${esc(a)}</p>`).join('\n')}

<div class="seo-end">
<h2>Put your tow company in one app today</h2>
<p>14 days free with every feature. Cancel any time.</p>
<div class="seo-cta"><a class="btn btn-primary" href="/start">Start free trial</a><a class="btn btn-ghost" href="/#pricing">See pricing</a></div>
</div>

<h2>More about Marlon Tow</h2>
<ul class="seo-more">
${others.map((o) => `<li><a href="/${o.slug}">${esc(strip(o.h1))}</a></li>`).join('\n')}
</ul>
<p class="sign"><b>The Marlon Team</b><br>M. D. Williams Enterprise</p>
</article></div></main>
<footer class="foot">
  <div class="wrap">
    <div class="links"><a href="/">Home</a><a href="/#pricing">Pricing</a><a href="/#faq">FAQ</a><a href="/#contact">Contact</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a></div>
    <div class="copy">&copy; <span data-year>2026</span> M. D. Williams Enterprise. The Marlon Team.</div>
  </div>
</footer>
</body>
</html>
`;
}

for (const p of PAGES) {
  if (p.description.length > 170) throw new Error(`${p.slug}: description is ${p.description.length} characters (keep it under 170)`);
  if (/\$\d/.test(JSON.stringify(p))) throw new Error(`${p.slug}: no prices on search pages`);
  fs.writeFileSync(path.join(PUB, `${p.slug}.html`), render(p));
}
const today = new Date().toISOString().slice(0, 10);
const urls = ['/', ...PAGES.map((p) => `/${p.slug}`), '/start', '/terms', '/privacy'];
fs.writeFileSync(path.join(PUB, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
  .map((u) => `  <url><loc>${SITE}${u}</loc><lastmod>${today}</lastmod></url>`).join('\n')}\n</urlset>\n`);
fs.writeFileSync(path.join(PUB, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /owner\nDisallow: /api/\n\nSitemap: ${SITE}/sitemap.xml\n`);
module.exports = { PAGES };
if (require.main === module) console.log(`seo: ${PAGES.length} search pages, sitemap with ${urls.length} addresses, for ${SITE}`);

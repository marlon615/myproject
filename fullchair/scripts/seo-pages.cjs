/**
 * Search pages for the FullChair website. Each page answers one thing people type into Google
 * ("barber booking app", "hair stylist booking app", "nail tech booking app", "booking link for Instagram",
 * "appointment booking app"): the problem first, then how FullChair fixes it, questions and answers, and the
 * free-trial button. FullChair is for anyone who works by appointment, so the trade pages all point to the general one.
 * Writes public/<slug>.html for each page, plus public/sitemap.xml and public/robots.txt.
 * The server fills __APP_NAME__, __PLAN_PRICE__, __COMPANY__ and __YEAR__ when it sends a page.
 * Only features the app has today.
 * Usage: node scripts/seo-pages.cjs   (npm run pack, dev, deploy and check run it first)
 */
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, ".."), PUB = path.join(ROOT, "public");
const SITE = (process.env.SITE_URL || "https://fullchair.marlon615.workers.dev").replace(/\/$/, "");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const DEVICES = "any computer, laptop, tablet or phone";

const COMMON_FAQ = [
  ["Do my clients need to download an app?", "No. They open your booking link or scan your QR code and book in their browser. They only give their name and mobile number."],
  ["Does it work on a computer?", `Yes. __APP_NAME__ works in the web browser on ${DEVICES}. On a phone you can add it to your home screen and it opens like an app.`],
  ["What does it cost?", "__PLAN_PRICE__ a month, with everything included. Your first 14 days are free, and no card is needed to start."],
];

const PAGES = [
  {
    slug: "barber-booking-app",
    title: "Barber booking app: your own booking link | FullChair",
    description: "A booking app for barbers. Clients book themselves from your link or QR code, you see who is next, mark them paid and send the receipt. 14 days free.",
    h1: "The booking app for barbers",
    lead: "Clients book their cut from your own booking link, straight from your Instagram bio or WhatsApp status. You see who is in the chair, who is next, and who paid.",
    problems: [
      "Booking messages come in all day on WhatsApp and Instagram while you are cutting.",
      "Two clients turn up for the same time, or a slot sits empty after a no-show.",
      "Cash, Cash App and transfers mix together, and you lose track of who owes you.",
      "Regulars forget to come back until their cut has grown out.",
    ],
    fixes: [
      ["Your own booking link and QR code", "Clients pick a cut, see the price and book only times you are really free. Print the QR code for the mirror so walk-ins book themselves."],
      ["Today, at a glance", "Who is in the chair, who is next and the time until they arrive. One tap for Arrived, Done, No-show and Mark paid."],
      ["Money you can see", "Cash, card on your own machine, Cash App, Zelle or transfer. Today, this week and this month, and who owes you."],
      ["Receipts in one tap", "Once a cut is paid, the receipt is written for you. Send it on WhatsApp or by text, with your booking link at the end."],
      ["Reminders and rebooking", "Tomorrow's reminders are ready to send. Regulars who are due back get a \"time for your next cut\" message in one tap."],
      ["Walk-ins and time off", "Add walk-ins and phone bookings in a few taps. Block time for lunch, an errand or a whole day."],
    ],
    faq: [
      ["Can I add my prices for each cut?", "Yes. Add every service with its own price and length, like a haircut, a beard trim or a kids cut. Clients can pick more than one, booked as one visit."],
      ["Can clients cancel?", "Yes, online, up to the cutoff in your own cancel rule. They see the rule before they confirm."],
    ],
  },
  {
    slug: "hair-stylist-booking-app",
    title: "Booking app for hair stylists and braiders | FullChair",
    description: "A booking app for hair stylists and braiders. Long services booked as one slot, your own booking link, reminders, receipts and who owes you. 14 days free.",
    h1: "The booking app for hair stylists and braiders",
    lead: "Braids, silk presses, color and cuts each take their own time. __APP_NAME__ books every service for its real length, so your day never overlaps.",
    problems: [
      "A five-hour braid booking lands on top of another client.",
      "Clients ask \"how much?\" and \"you free Saturday?\" in your DMs all day.",
      "Part payments and tips are hard to keep track of.",
      "There is no record of what each client had done last time.",
    ],
    fixes: [
      ["Real lengths for every service", "Set how long each service takes. Clients only see times that fit, and services picked together are booked as one longer slot."],
      ["Your booking page", "Your name, photo or logo, address and prices. Share the link in your Instagram bio and WhatsApp status."],
      ["Part payments and tips", "Change the amount when you mark a visit paid, and see who still owes you."],
      ["A card for every client", "Their visits, what they paid, what they owe, no-shows and your notes."],
      ["Reminders and rebooking", "Reminders before each visit, and a message for regulars who are due back, set by service."],
      ["Your own rules", "Your cancel rule, how much notice you need, how far ahead clients can book, and a gap between bookings."],
    ],
    faq: [
      ["Does it work for braiders with very long appointments?", "Yes. Each service has its own length, so a six-hour knotless set blocks six hours and nothing overlaps it."],
      ["Can I keep notes on a client's hair?", "Yes. Every client has a card with your notes and their full visit history."],
    ],
  },
  {
    slug: "nail-tech-booking-app",
    title: "Booking app for nail techs and lash artists | FullChair",
    description: "A booking app for nail techs and lash artists. Clients book fills and full sets from your link, get reminders, and come back on time. 14 days free.",
    h1: "The booking app for nail techs and lash artists",
    lead: "Fills, full sets and lifts need clients back on time. __APP_NAME__ takes the bookings, sends the reminders and tells you who is due back.",
    problems: [
      "Clients miss their fill and come back with a full set that takes twice as long.",
      "No-shows leave a two-hour gap in your day.",
      "You answer the same price questions again and again.",
      "You don't know which services make you the most money.",
    ],
    fixes: [
      ["Booking link with prices", "Clients see every set, fill and extra with its price before they book."],
      ["Reminders", "Tomorrow's reminders open in your WhatsApp or text messages, already written. You just press send."],
      ["Due-back list", "Set how many weeks until each service is due again, and send a rebooking message in one tap."],
      ["No-shows tracked", "Mark a no-show in one tap, and see each client's no-shows on their card."],
      ["Your dashboard", "Bookings, money made, new clients, top services, busiest hour and busiest days."],
      ["QR code for walk-ins", "Print your QR code for the counter so walk-ins can book from their own phone."],
    ],
    faq: [
      ["Can I set when a fill is due?", "Yes. Set the weeks until each service is due again, and the app shows who to remind."],
      ["Can clients pick a set and nail art together?", "Yes. They can pick more than one service, booked together as one visit."],
    ],
  },
  {
    slug: "instagram-booking-link",
    title: "Booking link for your Instagram bio and WhatsApp | FullChair",
    description: "Put one booking link in your Instagram bio and WhatsApp status. Clients see your prices and real free times and book in about a minute. 14 days free.",
    h1: "One booking link for your Instagram bio and WhatsApp",
    lead: "Stop answering \"you free today?\" in your DMs. Put your __APP_NAME__ link in your bio, and clients book themselves into your real free times.",
    problems: [
      "Clients DM you to ask for prices and times, and you reply between appointments.",
      "By the time you answer, they have booked with someone else.",
      "A link in your bio that only shows a menu still means a long chat to book.",
      "Paper and screenshots make it easy to double book.",
    ],
    fixes: [
      ["Your booking page", "Your name, photo or logo, address, services and prices, on one page."],
      ["Only real free times", "Clients only see times you are free, based on your hours, breaks, time off and the notice you need."],
      ["Booked in about a minute", "They pick services and a time, add their name and mobile number, and they are booked."],
      ["Everything they need after", "The time, price, your address with a map link, the cancel cutoff, and buttons to add it to their calendar."],
      ["QR code", "The same link as a QR code to print for your counter, mirror or business card."],
      ["Pause any time", "Taking a break? Pause your link and it stops taking bookings."],
    ],
    faq: [
      ["Does my link work on WhatsApp too?", "Yes. Put it in your WhatsApp status, send it in a chat, or share it anywhere you post."],
      ["Do clients need an account?", "No. No app to download and no account to make. Just their name and mobile number."],
    ],
  },
  {
    slug: "appointment-booking-app",
    title: "Appointment booking app for anyone who works by appointment | FullChair",
    description: "An appointment booking app for trainers, tutors, cleaners, massage therapists, tattoo artists and more. Booking link, reminders, money and receipts. 14 days free.",
    h1: "The appointment booking app for anyone who works by appointment",
    lead: "Personal trainers, tutors, cleaners, massage therapists, tattoo artists, makeup artists and more. If clients book your time, __APP_NAME__ runs your day.",
    problems: [
      "Bookings are spread across texts, DMs, calls and a paper diary.",
      "Clients forget their appointment, and the time is lost.",
      "You don't know at a glance who has paid and who still owes you.",
      "Weekly regulars drop off and nobody notices.",
    ],
    fixes: [
      ["Set up for your kind of work", "Pick your kind of work when you sign up and starter services fill in. Set your own prices."],
      ["Calendar and Today screen", "Every booking in a calendar, and today's clients in order with one-tap Arrived, Done and Paid."],
      ["Reminders and rebooking", "Reminders before each visit, and a message for regulars who are due back."],
      ["Money and receipts", "Record how each client paid, see who owes you, and send a receipt in one tap."],
      ["Your dashboard", "The last 7, 30 or 90 days: bookings, money, new clients, no-shows and where bookings came from."],
      ["Any country", "Prices, phone codes and time zones for the US, Canada, the UK and more."],
    ],
    faq: [
      ["Which kinds of work is it for?", "Barbers, hairstylists, braiders, nail techs, lash artists, makeup artists, tattoo artists, massage therapists, personal trainers, tutors, cleaners, doctors, dentists, therapists and more. Pick Other and type your own."],
      ["Does __APP_NAME__ take payments for me?", "No. Clients pay you directly, any way you agree. You record how they paid, so your totals and receipts stay right."],
    ],
  },
];

function render(p) {
  const url = `${SITE}/${p.slug}`;
  const faq = [...p.faq, ...COMMON_FAQ];
  const fill = (s) => s.replace(/__APP_NAME__/g, "FullChair").replace(/__PLAN_PRICE__/g, "One low price");
  const graph = [
    { "@type": "Organization", "@id": `${SITE}/#org`, name: "M. D. Williams Enterprise", url: SITE },
    { "@type": "SoftwareApplication", name: "FullChair", applicationCategory: "BusinessApplication", operatingSystem: "Any web browser: computer, laptop, tablet or phone", url: SITE, publisher: { "@id": `${SITE}/#org` }, description: "The booking app for anyone who works by appointment: booking link and QR code, Today screen, clients, money, receipts, reminders and rebooking." },
    { "@type": "FAQPage", mainEntity: faq.filter(([q, a]) => !/__PLAN_PRICE__/.test(q + a)).map(([q, a]) => ({ "@type": "Question", name: fill(q), acceptedAnswer: { "@type": "Answer", text: fill(a) } })) },
    { "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "FullChair", item: `${SITE}/` }, { "@type": "ListItem", position: 2, name: fill(p.h1), item: url }] },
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
<meta property="og:type" content="website">
<meta property="og:site_name" content="__APP_NAME__">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:url" content="${url}">
<meta name="theme-color" content="#0B0B0D">
<link rel="icon" href="/icons/icon-192.png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="stylesheet" href="/ui.css">
<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c")}</script>
<script src="/visit.js" defer></script>
</head>
<body>
<div class="landing legal seo">
  <header>
    <a class="logo brand" href="/" aria-label="__APP_NAME__ home">Full<b>Chair</b></a>
    <a class="btn sm" href="/#login">Log in</a>
  </header>
  <article>
    <p class="faint small crumbs"><a href="/">__APP_NAME__</a> / ${esc(p.h1)}</p>
    <h1>${esc(p.h1)}</h1>
    <p class="seo-lead">${esc(p.lead)}</p>
    <div class="seo-cta"><a class="btn primary" href="/#signup">Start free for 14 days</a><a class="btn" href="/#features">See every feature</a></div>
    <p class="faint small">First 14 days free, no card needed. Then __PLAN_PRICE__ a month. Works on ${DEVICES}.</p>

    <h2>The problem today</h2>
    <ul>
${p.problems.map((x) => `      <li>${esc(x)}</li>`).join("\n")}
    </ul>

    <h2>How __APP_NAME__ fixes it</h2>
    <div class="seo-grid">
${p.fixes.map(([t, d]) => `      <div><h3>${esc(t)}</h3><p>${esc(d)}</p></div>`).join("\n")}
    </div>

    <h2>Questions</h2>
${faq.map(([q, a]) => `    <h3>${esc(q)}</h3>\n    <p>${esc(a)}</p>`).join("\n")}

    <div class="seo-end">
      <h2>Ready to fill your schedule?</h2>
      <p>Set up in a few minutes. Your first 14 days are free.</p>
      <div class="seo-cta"><a class="btn primary" href="/#signup">Start free for 14 days</a></div>
    </div>

    <h2>More about __APP_NAME__</h2>
    <ul class="seo-more">
${others.map((o) => `      <li><a href="/${o.slug}">${esc(o.h1)}</a></li>`).join("\n")}
    </ul>
  </article>
  <footer class="foot">
    <nav class="foot-links"><a href="/">Home</a> · <a href="/#pricing">Pricing</a> · <a href="/#faq">FAQ</a> · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></nav>
    <div>© __YEAR__ __APP_NAME__ · __COMPANY__</div>
  </footer>
</div>
</body>
</html>
`;
}

for (const p of PAGES) {
  if (p.description.length > 170) throw new Error(`${p.slug}: description is ${p.description.length} characters (keep it under 170)`);
  fs.writeFileSync(path.join(PUB, `${p.slug}.html`), render(p));
}
const today = new Date().toISOString().slice(0, 10);
const urls = ["/", ...PAGES.map((p) => `/${p.slug}`), "/terms", "/privacy"];
fs.writeFileSync(path.join(PUB, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
  .map((u) => `  <url><loc>${SITE}${u}</loc><lastmod>${today}</lastmod></url>`).join("\n")}\n</urlset>\n`);
fs.writeFileSync(path.join(PUB, "robots.txt"), `User-agent: *\nAllow: /\nDisallow: /owner\nDisallow: /app\nDisallow: /api/\nDisallow: /c/\n\nSitemap: ${SITE}/sitemap.xml\n`);
module.exports = { PAGES, SITE };
if (require.main === module) console.log(`seo: ${PAGES.length} search pages, sitemap with ${urls.length} addresses, for ${SITE}`);

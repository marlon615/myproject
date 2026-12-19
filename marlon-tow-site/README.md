# Marlon Tow website

The sales site for Marlon Tow (by M. D. Williams Enterprise): home page, 14-day free-trial sign-up with PayPal monthly
payments, terms, privacy, and a private owner page at /owner. It is its own Cloudflare Worker with its own D1 database.
It never changes the Marlon Tow app: it makes each new company through the app's own sign-up, and (with the app's owner
key) sets the plan the customer picked and marks each PayPal payment paid, the same as Marlon would on the app's owner page.

Not live yet. Marlon said yes on Dec 15: deploy it with the steps below.

## Check it

    npm install
    npm test        # 26 checks: pages, sign-up, PayPal (pretend), webhook, owner page, and the pages run in a pretend browser
    npm run check   # Cloudflare dry run (builds the Worker, deploys nothing)
    npm run preview # a static copy in preview/ for looking at (no server, sample owner data)

## Put it live (only after Marlon says yes)

1. `npx wrangler d1 create marlon_tow_site_db`, then put the database id in wrangler.toml.
2. `npm run db:migrate:remote`
3. Secrets: `npx wrangler secret put OWNER_KEY` (a long key, at least 16 characters, for /owner) and
   `npx wrangler secret put APP_OWNER_KEY` (the Marlon Tow app's own owner key; without it plans and payments are not
   put into the app by themselves, and the owner page says so).
4. `npm run deploy`. The Worker is named marlon-tow-site and needs the service binding to the "marlon-tow" Worker
   (already in wrangler.toml) on the same Cloudflare account.
5. Open /owner, log in with OWNER_KEY, and connect PayPal (Client ID and Secret from developer.paypal.com, Apps &
   Credentials, Live). The site makes the product, the three monthly plans and the payment webhook by itself.
   Test once with Sandbox first if you like.
6. Optional: paste the demo video link (YouTube, Vimeo or .mp4) on /owner.

## How a sign-up works

1. Pick a plan (Solo $34, Fleet $90, Enterprise $235 a month; every plan has every feature, unlimited drivers and tows).
2. Company details and password: the Marlon Tow account and boss login are made at once, with a 14-day free trial.
3. PayPal: $0 today; PayPal takes the first monthly payment on the day the trial ends, then every month until cancelled.
4. Done screen with "Open Marlon Tow and log in". If PayPal is not connected yet, the trial still starts and the
   customer can set up payment later at /pay with their email.

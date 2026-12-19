# Fuel (working name)

Fuel deliveries from the truck to the tank, with proof. Built for The Marlon Team, M. D. Williams Enterprise.
The name lives in one place: `public/shared/brand.js` (pages use `{{APP}}`, filled in by the server). Change it there,
plus `name` in `wrangler.toml` and `package.json` if the address should change too.

## What it does

**Station side (on now)**, one private link per station, opens on any phone, tablet or computer:
- **Today**: each tank's level, daily sales and run-out date in plain words ("Diesel runs out Thursday. Order today."),
  low-tank warnings, morning readings, the truck-on-the-way banner, recent deliveries.
- **Morning readings**: stick depth (cm or inches) turned into litres from the tank's dip chart, or from its width and
  length for a round tank; or litres typed; or a photo of the stick (read by Claude when the key is set); or straight
  from an electronic tank gauge.
- **Ordering**: suggested amounts per fuel, a neat order message opened in WhatsApp or email for the fuel company's
  usual number or address (the manager presses send), or sent in the app when the fuel company is on it. Every order is logged.
- **"Truck's here"**, a 9-step guided delivery, saved on the phone at every step:
  1 who brought it (and which order) · 2 ticket photo, read by Claude or typed, compartments and seals ·
  3 scan each fill pipe's QR sticker and pick the compartment: **STOP** screen if the fuel doesn't match the tank ·
  4 dip before · 5 fuel going in, litres the pumps sold during the drop · 6 settle countdown (can be skipped, recorded) ·
  7 dip after · 8 result per tank: green, or **short in litres and dollars** · 9 driver and manager sign on screen
  ("driver would not sign" is recorded). Then a proof report to send by WhatsApp or email, and an alert on the owner's dashboard.
- Signed deliveries can never be changed (the server refuses). The server works out every result again itself.
- QR sticker sheet per station (fuel-coloured, printable). Electronic tank gauge key. Questions and answers. Voice guide.

**Owner dashboard** (`/owner#key=…`): short this week and this month in litres and dollars (big, on the front screen),
deliveries, low tanks, open orders, every station's tanks, new-shortage alerts (with a chime while open), every delivery's
full proof, shortage alerts by email, a spreadsheet download, stations and their manager links (new link = old link stops), prices per litre or
gallon, allowance, settle time, low level, lead days, units, currency, time zone. Voice setup guide.

**Fuel company and drivers (built, switched off)**: each fuel company account has `fleet_on = 0` until Marlon turns it on
in `/admin`. Then: the company dashboard (orders from linked stations, give an order to a driver, drivers and their links,
trucks on a map), and the driver's own link (loading ticket photo, "Loaded, leaving now" which alerts the station,
location shared every 30 seconds while the app is open, arrived, and recording a drop alone at a station that isn't on the app,
with the station person signing on the driver's phone).

**Marlon's dashboard** (`/admin#key=ADMIN_KEY`): customers, owner links, pause, the fuel company switch, linking a
station to its fuel company, demo requests from the website.

**Website** (`/`): the problem, the delivery step by step, shortages explained with a worked example, the wrong-fuel
check, run-out warnings, owners, proof, tank gauges, devices and offline, fuel companies (coming), 53 questions and
answers (from `public/shared/faq.js`, the same list the app shows), and a demo request form (saved for `/admin`).
No prices, no phone number, no meetings, no mention of the country.

**Demo** (`/demo`): the real server code runs inside the visitor's page with sample data (3 stations, a month of
readings and deliveries, short deliveries, a truck on the way). Nothing is sent anywhere; closing the page resets it.

## Shortage alerts by email (no texts)
When a delivery is short, the server emails the owner's alert addresses (Settings › Email alerts, up to 5, on by
default) once, as soon as the station's record reaches it: station, fuel, litres and dollars short, the ticket and a
link to the proof report. Each address gets its own email. Sent through Resend with the secrets `RESEND_API_KEY` and
`EMAIL_FROM` (a domain verified with Resend). Without them nothing breaks: the alert is marked held, it still shows
on the dashboard (with the chime), and the dashboard says email alerts need setting up. Owners can send themselves a
test email from Settings. Code: `src/lib/email.js`.

## Offline
The station's phone keeps everything (`public/sync.js`): records go into an outbox, photos into IndexedDB, and both
send themselves when signal is back. The service worker (`public/sw.js`) keeps the app's files.

## Tank gauges (ATG)
`POST /api/atg/readings?make=veeder-root&unit=gal` with the station's gauge key in `x-key`, body = the gauge's
In-Tank Inventory report (`i201`). Adapters in `src/lib/atg.js`: `veeder-root` (TLS computer format), `franklin`
(same format, to be confirmed on site), `json` (`{ "tanks": [{ "tank_no": 1, "litres": 9000 }] }`). Each tank is matched by
the gauge tank number set on it. A small bridge at the station (mini PC or the gauge's network port) has to send the
report: that piece is set up per site and has not been tried against a real gauge yet.

## Photo reading
With `ANTHROPIC_API_KEY` set, tickets and dip sticks are read from photos (`AI_MODEL`, default `claude-sonnet-5-5`),
at most 60 photos per station per hour. The manager always checks the numbers. Without the key, people type them.

## Run and test
- `npm test`: 45 tests (maths, every API on both the real database and the demo's in-memory store, offline outbox, QR read-back).
- `node dev/server.mjs` then `node dev/ui-check.mjs` (needs happy-dom in /tmp/hd): 76 screen checks through the demo,
  the full delivery, the owner, fuel company and driver, a real station link and the website.
- `node dev/build-preview.mjs`: the two stand-alone previews (demo and website) used for the claude.ai pages.

## Going live (not done; waits for Marlon's yes)
Cloudflare Worker + D1. `wrangler deploy` runs `dev/build.mjs` first (copies `public/` and `src/` into `dist/`).
1. `npx wrangler d1 create fuel_db`, put the id in `wrangler.toml`
2. `npm run db:migrate:remote`
3. `npx wrangler secret put ADMIN_KEY` (32+ random characters); for alert emails `RESEND_API_KEY` and `EMAIL_FROM`; optional `ANTHROPIC_API_KEY`
4. Check `APP_URL` in `wrangler.toml`, then `npm run deploy`
5. Optional: `DEMO = "off"` in `[vars]` turns off the sample accounts behind `demo-…` keys (the `/demo` page runs in the browser and stays on).

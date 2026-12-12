# FullChair

The booking app for barbers, hairdressers and hair and makeup artists who work by appointment.
Made by M. D. Williams Enterprise.

FullChair runs on Cloudflare Workers with a D1 database. It installs on the phone's home screen (PWA).

## What is in it

- **Booking link** for every worker (`/b/their-name`) for the Instagram bio and WhatsApp status, with each service's price shown. Clients see only truly free times: no overlaps, no breaks, nothing outside working hours. A double booking is blocked inside the database itself.
- **My QR code**: the booking link as a big QR code for walk-ins to scan, with a download to print for the mirror or counter. Made on the phone itself, no outside service.
- **Service menu** with set lengths, breathing space between clients that the worker sets, and combined services booked as one longer slot.
- **Today screen**: today's clients in order, who is next, a countdown, and one-tap Arrived, Done, No-show and Mark paid.
- **Money**: cash, transfer or card. Card only records the payment; the worker uses their own card machine. Who owes and how much, plus daily and weekly totals split by method.
- **Receipts**: after Done and Paid, a receipt fills itself from the visit (client, services, price, date, how they paid). One tap opens it in the worker's WhatsApp; once WhatsApp is connected it sends by itself (the worker can switch that off in Settings).
- **Reminders and rebooking**: a reminder before every visit (sent automatically through the WhatsApp API once connected, or in one tap from the worker's own WhatsApp before that), and rebook nudges for regulars ready to send in one tap.
- **Clients list**: visits, services, payments, money owed and notes for every client.
- **AI booking replies** on WhatsApp Business and Instagram DMs. The AI only handles bookings, never replies to anyone marked partner, friend or family, and hands anything else back to the worker. Connection screens included.
- **Worker dashboard**: bookings, money, clients, no-shows and busiest days.
- **Owner dashboard** at `/owner`: every worker, plan, paid this month, join date and usage. Switch workers on or off, mark them paid, send a payment notice.
- **App fees** by bank transfer, Lynk or cash. 14-day trial, then a 3-day grace period, then the account locks until paid.

## Put it live

Needs Node 22 or newer.

```bash
npm install
npx wrangler login
npx wrangler d1 create fullchair_db        # copy the database_id it prints into wrangler.toml
npm run db:migrate:remote
npx wrangler secret put OWNER_KEY          # a long random key; it opens /owner
npx wrangler secret put PAY_BANK_DETAILS
npx wrangler secret put PAY_LYNK_HANDLE
npx wrangler secret put OWNER_WHATSAPP     # number for payment questions, digits with country code
npm run deploy
```

Then set `APP_URL` in `wrangler.toml` to the live address (for example `https://fullchair.marlon615.workers.dev`) and run `npm run deploy` again.

### Optional secrets (each switches on one feature)

| Secret | What it does |
|---|---|
| `ANTHROPIC_API_KEY` | Lets the AI understand booking messages in any wording. Without it, simple rules are used. |
| `META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID`, `META_VERIFY_TOKEN` | WhatsApp Business connection (Embedded Signup, keeping the worker's own number) and automatic reminders. |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | Instagram DM connection. |

Set each with `npx wrangler secret put NAME`. Never put secrets in `wrangler.toml` or in the code.

## Meta setup (WhatsApp and Instagram)

Only the business owner can do these steps in Meta's own tools:

1. Meta Business portfolio for M. D. Williams Enterprise, with Business Verification.
2. A Meta app (type Business) with the **WhatsApp** product and **Facebook Login for Business**.
3. A Facebook Login for Business configuration for **WhatsApp Embedded Signup** with the WhatsApp Business app (coexistence) option, so workers keep their own number. Its ID is `META_CONFIG_ID`.
4. Become a **Tech Provider** for WhatsApp, and pass App Review for `whatsapp_business_management` and `whatsapp_business_messaging`.
5. Webhook: callback URL `https://YOUR-APP/webhooks/meta`, verify token = `META_VERIFY_TOKEN`. Subscribe to `messages` and `smb_message_echoes`.
6. Add the live domain to the app's allowed domains for the JavaScript SDK.
7. **Instagram API with Instagram Login**: redirect URL `https://YOUR-APP/connect/instagram/callback`, webhook on the same `/webhooks/meta` URL subscribed to `messages`, and App Review for `instagram_business_basic` and `instagram_business_manage_messages`.

When a worker connects WhatsApp, FullChair submits two templates (category Utility) to their WhatsApp Business Account: `appointment_reminder` and `visit_receipt`. Meta reviews them, usually within minutes; reminders and receipts go out automatically once they are approved. The names can be changed with the `WA_REMINDER_TEMPLATE` and `WA_RECEIPT_TEMPLATE` settings in `wrangler.toml`.

## Addresses

| Address | What |
|---|---|
| `/` | FullChair home page and sign up |
| `/app` | The worker app (installs on the home screen) |
| `/b/:slug` | A worker's booking link |
| `/c/:token` | A client's own booking page (view, add to calendar, cancel) |
| `/owner` | Owner dashboard (needs `OWNER_KEY`) |
| `/webhooks/meta` | WhatsApp and Instagram webhooks |
| `/health` | Health check |

## Tests

```bash
npm test          # every feature, using a local SQLite stand-in for D1
npm run check     # Cloudflare build check (no deploy)
npm run dev       # local run at http://localhost:8787 (put local values in .dev.vars)
```

## Project layout

- `src/index.js`: routes, cron job and security headers
- `src/api/`: worker, public booking, owner, connection and webhook endpoints
- `src/lib/`: availability, booking, money, reminders, rebooking, billing, auth and stats
- `src/ai/`: reading booking messages and replying from fixed templates
- `src/messaging/meta.js`: WhatsApp Cloud API and Instagram messaging
- `public/`: the worker app, booking page, owner dashboard, service worker and icons
- `migrations/`: D1 database tables. `0002` adds receipts and card payments; `npm run db:migrate:remote` applies whatever is new, so run it before every deploy.
- `public/vendor/qrcode.js`: QR Code Generator for JavaScript (MIT licence), served from the app itself
- `test/`: the tests

© M. D. Williams Enterprise

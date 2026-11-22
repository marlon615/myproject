# Greetwell Desk — the AI phone receptionist for churches

When nobody at a church picks up, Greetwell Desk answers in a warm voice. It answers only from the church's own details,
takes messages and prayer requests, books meetings with the pastor, flags urgent calls (death, hospital, crisis),
and texts and emails a summary of every call straight away.

- **Website, sign-up and church dashboard:** `/`, `/signup`, `/app`
- **Private owner console:** `/owner` (not linked anywhere; the first visitor sets the passcode, so open it first)
- **Webhooks:** Telnyx → `/hooks/telnyx`, Stripe → `/hooks/stripe`

## How it works

- One Cloudflare Worker (`steeple-receptionist`) with one Durable Object (`SteepleHub`, SQLite) for all data.
- **Telnyx** for numbers, calls (Call Control: answer, record, speak, transcribe), texts and recordings.
- **Claude** (Anthropic API) is the receptionist and writes the summaries. **Stripe** handles subscriptions with a
  14-day trial. **Resend** sends email.
- Each church forwards its unanswered calls to its Greetwell Desk number (conditional call forwarding).

## Setup (once)

1. **Telnyx:** create a Call Control application with webhook URL `https://<your-worker>/hooks/telnyx`, a messaging
   profile, and register for US texting (10DLC). Note the API key, public key, connection (application) id and
   messaging profile id.
2. **Stripe:** create three monthly prices ($49 Solo Pastor, $149 Church, $349 Large Church), turn on the
   customer portal, and add a webhook to `https://<your-worker>/hooks/stripe` for `checkout.session.completed` and
   `customer.subscription.*`.
3. **Resend:** verify a sending domain.
4. **Anthropic:** create an API key.
5. Add the secrets (never in code or chat):
   `wrangler secret put NAME` for each of `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY`, `TELNYX_CONNECTION_ID`,
   `TELNYX_MESSAGING_PROFILE_ID`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_SOLO`,
   `STRIPE_PRICE_CHURCH`, `STRIPE_PRICE_LARGE`, `RESEND_API_KEY`, `ANTHROPIC_API_KEY`, `EMAIL_FROM`
   (e.g. `Greetwell Desk <calls@yourdomain.com>`), `APP_ORIGIN` (your site address).
6. Open `/owner` and set your passcode. The console shows which services are still not connected.

## Develop and test

```
npm install
npm test        # builds, runs the Worker locally against stand-ins for Telnyx, Stripe, Resend and Claude
npm run deploy  # builds and deploys the Worker
```

The test signs real webhooks, runs full simulated calls, billing, the owner switch, privacy between churches,
and checks every screen at iPhone 15 and iPhone SE sizes (Chromium emulation).

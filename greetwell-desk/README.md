# Greetwell Desk — the AI phone receptionist for churches

When nobody at a church picks up, Greetwell Desk answers in a warm voice. It answers only from the church's own details,
takes messages and prayer requests, books meetings with the pastor, flags urgent calls (death, hospital, crisis),
and texts and emails a summary of every call straight away.

- **Address:** https://greetwell-desk.marlon615.workers.dev (the app's first address redirects here; see `redirect/`)
- **Website, sign-up and church dashboard:** `/`, `/signup`, `/app`
- **Private owner console:** `/owner` (not linked anywhere)
- **Webhooks:** Telnyx → `/hooks/telnyx`, PayPal → `/hooks/paypal` (created automatically by "Connect PayPal")

## Plans

- **Church:** $79 a month, up to 100 calls a month. **Growing Church:** $199 a month, up to 300 calls a month.
- Both include every feature and start with a 14-day free trial (once per church).
- A call counts when Greetwell Desk answers it for a live church and the caller says something. Calls over the limit
  are still answered; each extra call is $0.25, billed through PayPal after the month ends (added to the
  subscription's outstanding balance, then captured; if the capture fails PayPal bills it with the next payment).
  Extra calls during the free trial are free.

## How it works

- One Cloudflare Worker (`greetwell-desk`) with one Durable Object (`GreetwellHub`, SQLite) for all data.
- **Telnyx** for numbers, calls (Call Control: answer, record, speak, transcribe), texts and recordings.
- **Claude** (Anthropic API) is the receptionist and writes the summaries. **PayPal** subscriptions handle billing.
  **Resend** sends email.
- Each church forwards its unanswered calls to its Greetwell Desk number (conditional call forwarding).

## Setup (once)

1. **PayPal:** in a PayPal Business account, create a Live app at developer.paypal.com (Apps & Credentials) and add
   its `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET` as secrets. Then open `/owner` and tap **Connect PayPal**: it
   creates the product, both plans (with and without the trial) and the webhook. Optional: `PAYPAL_ENV = "sandbox"`.
2. **Telnyx:** create a Call Control application with webhook URL `https://<your-worker>/hooks/telnyx`, a messaging
   profile, and register for US texting (10DLC). Secrets: `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY`,
   `TELNYX_CONNECTION_ID`, `TELNYX_MESSAGING_PROFILE_ID`.
3. **Resend:** verify a sending domain. Secrets: `RESEND_API_KEY`, `EMAIL_FROM` (e.g. `Greetwell Desk <calls@yourdomain.com>`).
4. **Anthropic:** `ANTHROPIC_API_KEY`.

Secrets go in Cloudflare (Workers & Pages → greetwell-desk → Settings → Variables and Secrets), never in code or chat.

## Develop and test

```
npm install
npm test        # builds, runs the Worker locally against stand-ins for Telnyx, PayPal, Resend and Claude
npm run deploy  # builds and deploys the Worker
```

The test signs real webhooks, runs full simulated calls, PayPal sign-up, plan changes, cancelling, extra-call
billing, the owner switch, privacy between churches, and checks every screen at iPhone 15 and iPhone SE sizes
(Chromium emulation).

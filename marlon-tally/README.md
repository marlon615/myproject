# Marlon Tally

Stock taking with the phone camera, plus everything after the count: missing stock, losses, stock value,
reorder list, PDF and spreadsheet reports, photo proof, and a one-tap send to the accountant.

- Website: `/` (sales page, $99 a month store package, Power Dashboard section, questions)
- Boss dashboard: `/app` (sign up, voice set-up guide, products, team links, stock takes, reports, settings)
- Counting link: `/c/<link>` (one per worker; the camera count; works offline, sends when there is signal)
- Accountant view: `/r/<token>` (read-only report the boss chose to share)
- Power Dashboard: `/power` (chains of 5 or more stores; switched on by Marlon from the owner dashboard)
- Owner dashboard: `/owner` (Marlon only: stores, payments, prices, Power Dashboards)

Built as one Cloudflare Worker with a D1 database. The camera AI runs on the phone (TensorFlow.js, MobileNet V2);
no cloud AI bill. Never connects to a store's till.

## Test

    npm install
    npm test                 # server checks (node:test)
    node scripts/pack-assets.cjs

## Go live (only after Marlon says yes)

1. `npx wrangler d1 create marlon_tally_db` and put the id in `wrangler.toml`.
2. `npx wrangler d1 migrations apply marlon_tally_db --remote`
3. `npx wrangler secret put OWNER_KEY` (a long private key for the owner dashboard).
4. Set `SUPPORT_EMAIL` in `wrangler.toml`. PayPal: paste the Client ID and Secret on the owner dashboard (/owner) once it is live.
5. `npm run deploy`

Prices are changed on the owner dashboard (no code change). No free trial, no discounts.

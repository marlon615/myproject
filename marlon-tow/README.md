# Marlon Tow

Jobs, billing, receipts, pound checks and dashboards for tow truck and wrecker companies anywhere in the world.
Runs on Cloudflare Workers with a D1 database.

## What's in it

- **Sign-up** (`/`): country picker, United States first. The country sets the currency, miles or km, and phone format.
- **Company app** (`/app`), one app for the boss and the drivers, made for phones:
  - Two job types picked at the start: **police impound** (officer, badge, station, reason, pound) and
    **crash recovery** (crash location, owner or driver, insurance, where it's taken).
  - Only plate or vehicle description, job type and pickup location are required. Everything else is optional:
    make, colour, drop-off, driver, truck, damage photos, signature, notes.
  - **Billing**: base fee per job type, distance with included miles or km, extras (winching, no key or dollies, after
    hours, and any the boss adds), storage per day with free days, tax and discount. The boss sets every price.
  - **Release and pay**: takes full or part payment (cash, card, bank transfer, cheque, insurance, other), freezes storage, and makes a
    receipt R-00001 with a QR code. The receipt opens as a PDF or goes by WhatsApp.
  - **Yard and pound list**: every vehicle held, days held, storage adding up by itself.
  - **Boss dashboard**: tows today, vehicles held, money collected, money owed, each driver's jobs, money by method.
  - **Driver app works offline**: jobs, drop-offs and payments are saved on the phone and sent once when signal is back.
- **Pound link** (`/pound/<token>`): no account needed. The pound finds a vehicle by receipt, job number or plate,
  sees whether the wrecker fee is paid, records its own pound fee and releases the car. Unpaid cars can't be released.
- **Receipt check** (`/v/<token>`): what the QR code opens. Shows paid, not paid in full, released or void.
- **Your owner dashboard** (`/owner`): every company, its plan, trial, payments and status. Mark paid, extend trial,
  change plan, reset a boss password, switch a company off or on. Plans: Solo $39 (1 truck), Fleet $99 (10 trucks),
  Enterprise $249 (no limit). Companies pay you by PayPal link; you mark them paid here.

## Checks

```
npm install
npm test                 # 75 tests, including a full click-through of every screen in a simulated phone browser
npm run check            # wrangler build check (dry run, deploys nothing)
npm run db:migrate:local
npm run dev              # local copy at http://localhost:8787
```

## Going live

Runs on Cloudflare Workers with a D1 database. The web files are packed into the Worker (`npm run pack`), like
FullChair. Damage photos are kept in the database while R2 is off on the account.

1. `npx wrangler d1 create marlon_tow_db` and put the id it prints in `wrangler.toml`.
2. `npx wrangler secret put OWNER_KEY` (16+ characters, your private owner dashboard key).
3. `npm run db:migrate:remote` then `npm run deploy`.

Live address: https://marlon-tow.marlon615.workers.dev, owner dashboard at /owner.
PayPal is off until `PAYPAL_LINK` is set.

### Update of 14 Dec 2026 (13 fixes)

Deploy only after Marlon says go:

1. `npm test` (93 tests) and `npm run check`.
2. `npm run db:migrate:remote` (adds migration 0003: first-time setup guide flag, signature on receipts).
   Companies that already exist are marked as set up, so they never see the guide.
3. `npm run deploy`.
4. Clean up the 1234HJ test duplicates (keeps J-00016 with R-00001):
   `npx wrangler d1 execute marlon_tow_db --remote --file ops/2026-12-14-delete-1234HJ-duplicates.sql`
5. Optional, for the car photo read-out: `npx wrangler secret put ANTHROPIC_API_KEY`. About 1 US cent a
   photo, at most 120 photos per company per hour. Without it the photo is still saved and the driver types
   the details. The model is `claude-opus-5-5` unless the `AI_MODEL` variable says otherwise.

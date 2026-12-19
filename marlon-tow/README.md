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
  change plan, reset a boss password, switch a company off or on. Plans: Solo $34 (1 truck), Fleet $90 (10 trucks),
  Enterprise $235 (no limit). Companies pay you by PayPal link; you mark them paid here.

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
PayPal is off until Marlon pastes the PayPal Client ID and Secret on the owner dashboard (/owner), the FullChair way.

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

### Update of 15 and 19 Dec 2026 (five additions plus PayPal, one go-live)

Job sharing between companies, the talking job slip, live truck tracking, the proof pack PDF, new plan
prices (Solo $34, Fleet $90, Enterprise $235 a month), and Pay with PayPal set up the FullChair way (Dec 19).
Deploy only after Marlon says go. The steps are in `DEPLOY-PROMPT.txt`:

1. `npm test` (130 tests) and `npm run check`.
2. `npm run db:migrate:remote` (adds 0004: job sharing; 0005: truck locations and the new plan prices;
   0006: the settings table for the PayPal keys).
3. `npm run deploy`.
4. Deploy the website too (`marlon-tow-site`: `npm test`, 29 tests, then `npm run deploy`), so its prices match.

PayPal: Marlon pastes the PayPal app's Client ID and Secret in the PayPal keys card on the owner dashboard (/owner).
Marlon Tow checks them with PayPal and keeps the Secret locked. Bosses then tap Pay with PayPal on Plan and payment,
pick 1, 3, 6 or 12 months, and pay on PayPal's page; back in the app the payment is read back from PayPal, counted
once, and the months are added (after any free trial days left). A company paying monthly by PayPal subscription from
the website is not shown the in-app button, so nobody pays twice. `PAYPAL_LINK` is no longer used.

Notes:
- Talking job slip uses the phone's own free speech recognition (Chrome, Safari). On many Android phones it
  needs signal; the app says so and the driver types instead. Phones without it show no mic.
- Tracking only runs while Marlon Tow is open on the driver's phone (phones stop web apps using GPS in the
  background). Map pictures come from OpenStreetMap and need signal; the truck list works without them.
- Plans already connected to PayPal at the old prices get new PayPal plans at the new prices the next time
  someone subscribes. People who already pay keep their old price until they change plan.

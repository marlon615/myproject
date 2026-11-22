# Marlon Pay

The store's signed payout book (cash or cheque): the store-side partner to Marlon. A separate app (its own Cloudflare Worker,
`marlon-pay`) that works on phone, tablet and laptop in the browser and can be added to the home screen.

- **Two links per store:** the **boss link** opens only the Dashboard and Records, behind the owner's PIN; the
  **store pay link** is for one company device (tablet, company phone or laptop) and opens only the Pay screen. Each
  locks to the first device that opens it (iPhone: add to Home Screen first, like Marlon). Every payment goes straight
  to the boss's Dashboard.
- **Suppliers:** saved once (name, phone, notes) on the pay device; add, edit or archive. The Pay screen's list works
  like Marlon's product list: compact rows, A to Z, search plus an A to Z letter bar, tap one (it highlights), then Pay.
  It only draws the rows on screen, so it stays fast with thousands of suppliers (tested with 3,500).
- **Paying:** tap a supplier, then Pay → date (today), invoice number, amount → turn the device to the supplier → they sign →
  Done. The record **locks**: the device storage only ever creates records, the server keeps its own fingerprint
  (SHA-256) and refuses any changed copy (logged as a problem), and there is no edit or delete anywhere. The owner can
  add dated **correction notes**. No receipt is handed out: the signed record is the store's proof of payment.
- **From Marlon:** a rep's Marlon invoice page (`/v#…` in marlon-app) has "Paying cash? Record it in Marlon Pay",
  which opens `#/marlon?s=&n=&t=&d=&p=` here with the supplier (added if new), invoice number and total filled in.
  The details travel after "#" (never to a server). No scanning, no AI, no running costs.
- **Offline:** everything saves in IndexedDB first; `js/sync.js` sends new records when there's signal (every 15 s,
  on reconnect, after each save). Records stay on the device until the server confirms them, and after.
- **Boss:** dashboard with today / this week / this month / any dates, totals by supplier, search (supplier, invoice
  number, date), each record with its signature, CSV and multi-page PDF exports.
- **Privacy:** every request is checked against the store's own link + device. Signatures are encrypted at rest
  (AES-256-GCM, `ENCRYPTION_KEY` secret; without it sync refuses and records stay on the devices).
- **Maker's console** (in marlon-app): the "Marlon Pay stores" section creates stores, shows counts and problems
  (never names or amounts), both links of each store with Copy, a switch for the pay link and "Make a new pay link"
  (lost or stolen device: the old link and its device stop working), a paid/unpaid switch (unpaid stores are blocked,
  asked to contact us) and a store switch-off. It reaches
  this Worker through the `PayAdmin` entrypoint (service binding `PAY` in marlon-app; not on the internet).

## Public demo (for store owners to try): switched off

The demo is **off** on the live Worker: it only works when the Worker has `DEMO_ENABLED = "1"` (and the nightly
cron is set in wrangler.toml). The tests and `scripts/record-store-demo.cjs` switch it on in their local copies.


- **Demo Owner link:** `/demo/owner` (the boss dashboard, no PIN). **Demo Store Pay link:** `/demo/pay` (the Pay
  screen). No sign-up, no payment, any phone (demo links aren't locked to one device; iPhone opens in Safari).
- "Demo Store" with 40 sample Jamaican suppliers and 30 signed payments from the last two weeks (`worker/demo.js`;
  sample signatures drawn by `scripts/make-demo-signatures.cjs`). Visitors can pay and sign; it shows on the Demo
  Owner dashboard, and the PDF works. A gold banner on top, and a WhatsApp button ("Reply YES") at the bottom.
- Fully separate: its own Durable Object ("demo-store"), never the real stores' one, so it can't touch real data and
  never appears in the maker's console. Limits: 300 visitor payments a day, 150 suppliers in all.
- Reset every night at 2 AM Jamaica time (cron `0 7 * * *` = 07:00 UTC; Jamaica has no daylight saving). If a reset
  was missed, the first demo request after 2 AM does it. Demo phones clear their own copy when the reset stamp changes.
- `node tests/demo.test.cjs` tests it end to end on iPhone- and Android-sized phones (Chromium).

## Develop and deploy

```bash
npm run build            # stamps the service worker version and packs public/ into the Worker
npm test                 # end to end with both Workers under wrangler dev (Marlon Pay + Marlon)
npm run deploy           # deploy marlon-pay FIRST, then marlon-app (its console binds to PayAdmin)
```
Before the first deploy: `wrangler secret put ENCRYPTION_KEY` (32 random bytes, base64).

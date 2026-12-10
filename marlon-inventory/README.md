# Marlon Inventory

A store's stock book: a separate product (its own Cloudflare Worker, `marlon-inventory`), built like Marlon Pay. It does
not touch Marlon, Marlon Pro or Marlon Pay. Live at https://marlon-inventory.marlon615.workers.dev

- **Price:** US$149 per store, one-time. New stores start **Unpaid** and their links don't open until the maker taps
  **Mark paid** in the console.
- **Two links per store:** the **owner link** (everything: prices, add/edit/remove items, correct counts, low-stock
  alerts, history) and the **staff link** (item list, stock in / stock out, barcode scanner; staff may teach an item its
  barcode, nothing else). Links are not tied to one phone: several staff phones can share the staff link; each phone asks
  for the person's name once, so every stock move records **who and when**.
- **Items:** name, count, price (owner), barcode, low-stock level. The list is A to Z (case ignored, numbers natural),
  compact, with a search bar and an A–Z letter bar.
- **Counts** change only through moves (stock in, stock out, the owner's "Correct count", imports). Each move has its own
  id and is applied once, so phones that were offline add up correctly when they reconnect.
- **Low stock:** an item at or below its low-stock level shows red; the owner gets a banner, a badge and a "Low" tab.
- **Scanner:** the phone camera (the browser's own barcode reader on Android Chrome, otherwise ZXing kept on the phone,
  which is what iPhone Safari uses). Unknown barcode → "Which item is this?" → staff tap the item → remembered (a barcode
  belongs to one item only). Known barcode → the item with stock in / stock out. Typing the barcode also works.
- **Offline:** the app's files are kept by the service worker and every change is saved in IndexedDB first, then sent
  by `js/sync.js` (on open, every 15 s, when the signal returns, after each save).
- **Splash:** "Marlon" only.

## Maker's Console (Inventory)

At `/console`, opened with the private console link (`/console#<CONSOLE_KEY>`; the key is then kept in that browser and
removed from the address bar). "Marlon Inventory stores": type a name → Create; each store shows Paid/Unpaid with
**Mark paid**, its owner and staff links with **Copy**, **Switch off/on** and **New link** (the old link stops at once),
counts (products, units, low, moves, last used), and **Import products**: paste one product per line, name then count
(`iPhone 13 case black 12`, `Screen protector, 35`, `Tempered glass - 7`). Prices stay blank. A name the store already
has gets its count set to the new number (recorded as "Import" in its history); lines with no count load as 0 and are listed.

## Power Dashboard (store chains)

One link for the boss of a store chain, at `/power?k=<power key>`. Only the maker can set it up, in Marlon's Maker's Console:
Marlon Inventory tab → **+ New Power Dashboard** → name the chain → attach its Inventory stores (a store loaded later can
be attached at any time and shows at once). The link opens on up to **2 phones** (on iPhone, Safari and the Home Screen
icon count as two); the console can switch it off, **Move to a new phone**, or make a **New link**.

The boss sees chain totals (stock, value at cost and at sell price, sales today / this week / this month), a card per
store (its totals, low-stock count, manager link on/off), one low-stock list across stores with **Order more**, an
activity log (stock in/out, counts, price changes, sales: store, item, amount, time and who: Boss, Manager link,
Invoicing link with the person's name, a checkout, Maker's Console), and daily/weekly reports per store and for the chain
with PDF. **Move stock** between stores (both counts change; the item is made in the other store if missing) and **Change
a price** in one store or all. Tapping a store opens the store's own app (`/?p=<power key>&s=<store id>`), so the boss can
do everything the manager can; managers keep using their own store links, and changes show on both within about 10 seconds.

## Develop, test, deploy

```bash
npm test         # end to end on phone-sized Chromium against wrangler dev (fresh local data)
node tests/power.test.cjs   # Power Dashboard end to end (both Workers, the real Maker's Console)
npm run deploy   # build (stamps the service worker version, packs public/) and deploy
```
Secret (set once, never in files): `wrangler secret put CONSOLE_KEY` (32 hex characters).
`node scripts/make-icons.cjs` redraws the PNG icons from `public/icons/icon.svg`.

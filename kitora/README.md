# Kitora (working name)

A QR table menu with an AI chat menu that brings guests back. Built for The Marlon Team, M. D. Williams Enterprise.
The name is used in one place (`public/shared/brand.js`, `src/lib/util.js`, page titles) and can be changed.

## What it does
- **Guest scans the table code** → "Would you like a free treat on your next visit?" (owner picks about 3 treats) → **Yes** or **I'll pass**.
- **I'll pass** → the plain menu (they can still order, and can change their mind).
- **Yes** → sign-up: name, mobile, email (optional), birthday month and day, and a texting consent box that starts unticked.
- → a **one-time code**, good for 21 days. Two days before it runs out: one reminder and 7 more days. Then nothing until their birthday.
- → the **AI chat menu**: shows only the section asked for, suggests dishes, takes kitchen notes ("less salt"), takes orders in plain words ("two mango smoothies please").
  Food and allergy answers come **only from the ingredients the owner typed**. No ingredients listed = "please ask your server". It never guesses.
- Orders go **straight to the kitchen screen**, by table. The guest sees "cooking" and "ready" on their phone.
- **Get the bill** → the owner dashboard chimes with the table number. No payment in the app.
- **Rating 1 to 5**: 4 or 5 → invited to leave a Google review. 1 to 3 → goes privately to the owner.
- **Returning guests** are greeted by name on the same phone and see their codes.
- **Second visit**: bring-a-friend card with a personal invite link (WhatsApp button). When the friend uses their treat, the inviter's bigger reward is issued automatically.
- **Birthday**: a text a week before (with a birthday code), and a follow-up 2 to 3 days before if they haven't come in.
- **Staff phone sign-up** for paper-menu guests: `/r/<restaurant>?staff=1` (nothing is saved on the staff phone).
- Works offline as far as possible: the menu and assistant keep working on the guest's phone, and orders send themselves when the connection is back.

## Links per restaurant
- Table menu: `/r/<slug>?t=<table>` (printed on the table cards from the owner dashboard)
- Owner dashboard (private): `/owner#key=<owner key>` — today, bill alerts, codes, customers (+ spreadsheet), menu with ingredients, free treats, rewards, ratings, held texts, table QR cards, questions guests asked, voice setup guide
- Kitchen screen (private): `/kitchen#key=<kitchen key>`
- The Marlon Team's own dashboard: `/admin#key=<ADMIN_KEY>` — every restaurant, add one, new links, pause

## Demo (sample restaurant "The Copper Pot")
- Guest: `/r/demo?t=4` · Owner: `/owner#key=demo-owner` · Kitchen: `/kitchen#key=demo-kitchen`
- Turn the demo off on a live site with the variable `DEMO=off`.

## Texting
Nothing is ever sent. Texts are written and **held** (owner dashboard → Texts) and only for guests who ticked the box.
Sending needs a texting provider and, for US marketing texts, 10DLC registration. That waits for Marlon's yes.

## The AI
The assistant runs as plain code on the server **and** on the guest's phone (offline). If `ANTHROPIC_API_KEY` is set, Claude
(`AI_MODEL`, default claude-haiku-5-5) words suggestions and searches more naturally; allergy and ingredient questions never go to it.

## Run and test on a computer
- `npm test` — server and assistant tests (node:test, no installs).
- `node dev/server.mjs` → http://localhost:8788/ (in-memory database).
- Screen checks: `dev/ui-check.mjs` and `dev/admin-check.mjs` drive the real pages with happy-dom (`npm i happy-dom` in a scratch folder).

## Going live (not done; waits for Marlon's yes)
Cloudflare Worker + D1, same as FullChair:
1. `wrangler d1 create kitora_db` → put the id in `wrangler.toml`
2. `wrangler d1 migrations apply kitora_db --remote`
3. `wrangler secret put ADMIN_KEY` (a long random key) · optional `wrangler secret put ANTHROPIC_API_KEY`
4. Set `APP_URL` in `wrangler.toml` to the real address, then `wrangler deploy`

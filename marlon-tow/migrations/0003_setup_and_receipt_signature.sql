-- First-time setup guide: new companies start with setup_done = 0 and the boss is walked through prices, drivers and trucks.
-- Companies that already exist have set up already, so they skip the guide.
ALTER TABLE companies ADD COLUMN setup_done INTEGER NOT NULL DEFAULT 0;
UPDATE companies SET setup_done = 1;

-- The customer's signature taken when they pay, printed on that receipt's PDF.
ALTER TABLE payments ADD COLUMN signature TEXT;
ALTER TABLE payments ADD COLUMN signed_by TEXT;

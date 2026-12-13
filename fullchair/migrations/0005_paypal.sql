-- PayPal monthly subscriptions for the FullChair plan.
-- settings: owner-level values (PayPal keys, kept encrypted, and the ids of the PayPal product, plan and webhook).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- The barber's PayPal subscription: its id, PayPal status and next charge date.
ALTER TABLE workers ADD COLUMN paypal_sub_id TEXT;
ALTER TABLE workers ADD COLUMN paypal_status TEXT;
ALTER TABLE workers ADD COLUMN paypal_next_billing TEXT;
ALTER TABLE workers ADD COLUMN paypal_synced_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_workers_paypal ON workers(paypal_sub_id);

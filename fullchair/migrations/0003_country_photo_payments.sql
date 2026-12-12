-- FullChair update: country (phone code, money, time zone), photo or logo, login by WhatsApp number,
-- Cash App and Zelle, and online plan payments ready for a payment provider.
-- Works on a new database and on one that already has 0001 and 0002 applied. The workers table is never rebuilt.

-- Country. New accounts default to the United States; existing accounts get the country that matches their money.
ALTER TABLE workers ADD COLUMN country TEXT NOT NULL DEFAULT 'US';
UPDATE workers SET country = CASE currency
  WHEN 'JMD' THEN 'JM' WHEN 'CAD' THEN 'CA' WHEN 'GBP' THEN 'GB' WHEN 'TTD' THEN 'TT' WHEN 'BBD' THEN 'BB'
  WHEN 'BSD' THEN 'BS' WHEN 'KYD' THEN 'KY' WHEN 'GYD' THEN 'GY' WHEN 'BMD' THEN 'BM' ELSE 'US' END;

-- Photo or logo, shown at the top of the app and on the booking page. photo_version changes with each new photo.
ALTER TABLE workers ADD COLUMN photo_version INTEGER;
CREATE TABLE worker_photos (
  worker_id TEXT PRIMARY KEY REFERENCES workers(id) ON DELETE CASCADE,
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Log in with the WhatsApp number.
CREATE INDEX idx_workers_phone ON workers(phone);

-- Cash App and Zelle next to cash, transfer and card. FullChair only records how the client paid.
CREATE TABLE payments_new (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','transfer','card','cashapp','zelle')),
  paid_at INTEGER NOT NULL,
  paid_date TEXT NOT NULL
);
INSERT INTO payments_new (id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date)
  SELECT id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date FROM payments;
DROP TABLE payments;
ALTER TABLE payments_new RENAME TO payments;
CREATE INDEX idx_payments_worker_date ON payments(worker_id, paid_date);
CREATE INDEX idx_payments_appointment ON payments(appointment_id);

-- The US$25 plan paid online through a payment provider: 'online', with the provider's own reference so a
-- payment is never counted twice. The owner can still mark bank, cash, card or free payments by hand.
CREATE TABLE subscription_payments_new (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('bank','lynk','cash','free','card','online')),
  months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 24),
  period_from TEXT NOT NULL,
  period_to TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  provider TEXT,
  provider_ref TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
INSERT INTO subscription_payments_new (id, worker_id, amount_cents, currency, method, months, period_from, period_to, note, created_at)
  SELECT id, worker_id, amount_cents, currency, method, months, period_from, period_to, note, created_at FROM subscription_payments;
DROP TABLE subscription_payments;
ALTER TABLE subscription_payments_new RENAME TO subscription_payments;
CREATE INDEX idx_subpay_worker ON subscription_payments(worker_id, created_at);

-- The plan's description, now that AI booking replies are not switched on yet.
UPDATE plans SET description = 'Everything: booking link, Today screen, money, clients, reminders and rebooking. AI booking replies coming soon.' WHERE id = 'standard';

-- A visit only counts as done from its start time. Any visit marked done before it started goes back to booked
-- (its payment stays recorded).
UPDATE appointments SET status = 'booked', done_at = NULL
  WHERE status = 'done' AND start_at > CAST(strftime('%s', 'now') AS INTEGER) * 1000;

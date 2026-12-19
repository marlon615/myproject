-- Marlon Tow (M. D. Williams Enterprise), Dec 15: live truck tracking and the new plan prices.

-- Where each driver's phone was while they had a job on the road. Sent by the phone (queued when there is no
-- signal). Kept 30 days, then removed by the app.
CREATE TABLE locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  job_id TEXT,
  truck_id TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  acc REAL,
  speed REAL,
  heading REAL,
  at INTEGER NOT NULL,          -- when the phone read it (ms)
  created_at INTEGER NOT NULL
);
CREATE INDEX locations_company_at ON locations(company_id, at);
CREATE INDEX locations_user_at ON locations(user_id, at);
CREATE UNIQUE INDEX locations_once ON locations(user_id, at);  -- the same point sent twice is kept once

-- New plan prices: Solo $34, Fleet $90, Enterprise $235 a month (were $39, $99, $249).
UPDATE plans SET price_usd_cents = 3400 WHERE id = 'solo';
UPDATE plans SET price_usd_cents = 9000 WHERE id = 'fleet';
UPDATE plans SET price_usd_cents = 23500 WHERE id = 'enterprise';

-- Marlon Tow (M. D. Williams Enterprise): first schema.
-- Money is always stored in the currency's smallest unit (cents for USD, none for JPY, fils for KWD).

CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_usd_cents INTEGER NOT NULL,
  max_trucks INTEGER,                 -- NULL means no limit
  sort INTEGER NOT NULL DEFAULT 0
);
INSERT INTO plans (id, name, price_usd_cents, max_trucks, sort) VALUES
  ('solo', 'Solo', 3900, 1, 1),
  ('fleet', 'Fleet', 9900, 10, 2),
  ('enterprise', 'Enterprise', 24900, NULL, 3);

CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  country TEXT NOT NULL,              -- ISO code, e.g. US, JM, GB
  currency TEXT NOT NULL,             -- ISO code, e.g. USD, JMD
  unit TEXT NOT NULL DEFAULT 'mi',    -- 'mi' or 'km'
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  phone TEXT,
  email TEXT,
  address TEXT,
  tax_label TEXT,
  tax_bp INTEGER NOT NULL DEFAULT 0,  -- basis points: 1500 = 15%
  receipt_note TEXT,
  open_min INTEGER NOT NULL DEFAULT 420,    -- normal hours start (minutes after midnight), 7:00
  close_min INTEGER NOT NULL DEFAULT 1080,  -- normal hours end, 18:00
  weekends_after_hours INTEGER NOT NULL DEFAULT 1,
  prices_json TEXT NOT NULL,
  prices_set INTEGER NOT NULL DEFAULT 0,
  plan_id TEXT NOT NULL DEFAULT 'fleet' REFERENCES plans(id),
  status TEXT NOT NULL DEFAULT 'active',    -- 'active' or 'off' (switched off by the owner)
  trial_ends TEXT NOT NULL,                 -- YYYY-MM-DD
  paid_until TEXT,                          -- YYYY-MM-DD
  job_seq INTEGER NOT NULL DEFAULT 0,
  receipt_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_active_at INTEGER
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                 -- 'boss' or 'driver'
  name TEXT NOT NULL,
  email TEXT UNIQUE,                  -- only for people who sign in with a password
  phone TEXT,
  password_hash TEXT,
  join_token_hash TEXT,
  join_expires_at INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE INDEX users_company ON users(company_id);
CREATE INDEX users_join ON users(join_token_hash);

CREATE TABLE places (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                 -- 'yard' (ours, we charge storage) or 'pound' (police or other pound, charges its own fee)
  name TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  daily_fee_minor INTEGER,            -- a pound's own daily fee, only used to suggest its fee
  link_token_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX places_company ON places(company_id);
CREATE INDEX places_link ON places(link_token_hash);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                 -- 'user', 'owner' or 'pound'
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  place_id TEXT REFERENCES places(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE trucks (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  plate TEXT,
  kind TEXT,                          -- flatbed, wheel-lift, heavy, other
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX trucks_company ON trucks(company_id);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,                -- made on the phone so jobs can be saved offline
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  job_no INTEGER NOT NULL,
  type TEXT NOT NULL,                 -- 'impound' or 'crash'
  status TEXT NOT NULL,               -- 'towing', 'held', 'delivered', 'released', 'cancelled'
  plate TEXT,
  vehicle_desc TEXT,
  make TEXT,
  model TEXT,
  colour TEXT,
  vin TEXT,
  pickup_location TEXT NOT NULL,
  pickup_lat REAL,
  pickup_lng REAL,
  picked_up_at INTEGER NOT NULL,
  dropoff_location TEXT,
  dropoff_lat REAL,
  dropoff_lng REAL,
  dropped_at INTEGER,
  place_id TEXT REFERENCES places(id),
  held_kind TEXT,                     -- 'yard' or 'pound' while held
  driver_id TEXT REFERENCES users(id),
  truck_id TEXT REFERENCES trucks(id),
  -- police impound
  officer_name TEXT,
  badge_no TEXT,
  police_station TEXT,
  reason TEXT,
  pound_name TEXT,
  pound_address TEXT,
  -- crash recovery
  crash_location TEXT,
  owner_name TEXT,
  owner_phone TEXT,
  insurance_company TEXT,
  claim_no TEXT,
  crash_details TEXT,
  taken_to TEXT,
  -- both
  notes TEXT,
  signature TEXT,                     -- PNG data URL
  signed_by TEXT,
  distance_x100 INTEGER,              -- in the company's unit, times 100
  distance_source TEXT,               -- 'gps', 'manual' or 'estimate'
  extras_json TEXT NOT NULL DEFAULT '{}',
  prices_json TEXT NOT NULL,          -- the price list when the job was made, so later price changes never change old bills
  adjust_minor INTEGER NOT NULL DEFAULT 0,
  adjust_note TEXT,
  storage_from INTEGER,
  storage_until INTEGER,              -- set at release, so storage stops adding up
  paid_minor INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0,  -- 1 once nothing is owed and nothing more can be added
  release_approved INTEGER NOT NULL DEFAULT 0,
  release_approved_note TEXT,
  pound_fee_minor INTEGER,
  pound_fee_method TEXT,
  pound_fee_ref TEXT,
  pound_fee_at INTEGER,
  released_at INTEGER,
  released_to TEXT,
  released_by TEXT,
  release_note TEXT,
  created_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (company_id, job_no)
);
CREATE INDEX jobs_company_time ON jobs(company_id, picked_up_at);
CREATE INDEX jobs_company_status ON jobs(company_id, status);
CREATE INDEX jobs_company_open ON jobs(company_id, closed);
CREATE INDEX jobs_plate ON jobs(company_id, plate);
CREATE INDEX jobs_place ON jobs(place_id, status);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  receipt_no INTEGER NOT NULL,
  verify_token TEXT NOT NULL UNIQUE,
  amount_minor INTEGER NOT NULL,
  method TEXT NOT NULL,
  payer_name TEXT,
  payer_phone TEXT,
  bill_json TEXT NOT NULL,            -- the bill as it stood when paid
  taken_by TEXT REFERENCES users(id),
  paid_at INTEGER NOT NULL,
  paid_date TEXT NOT NULL,            -- local date in the company's time zone
  void INTEGER NOT NULL DEFAULT 0,
  void_reason TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (company_id, receipt_no)
);
CREATE INDEX payments_job ON payments(job_id);
CREATE INDEX payments_company_date ON payments(company_id, paid_date);

CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX photos_job ON photos(job_id);

CREATE TABLE job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  who TEXT,
  text TEXT NOT NULL
);
CREATE INDEX job_events_job ON job_events(job_id);

CREATE TABLE sync_ops (
  op_id TEXT PRIMARY KEY,             -- made on the phone; the same op sent twice is only applied once
  company_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE subscription_payments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL,      -- US dollars
  months INTEGER NOT NULL,
  method TEXT NOT NULL,               -- paypal, bank, cash, other
  note TEXT,
  paid_at INTEGER NOT NULL
);
CREATE INDEX subpay_company ON subscription_payments(company_id);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

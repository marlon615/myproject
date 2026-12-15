-- Marlon Tow website (M. D. Williams Enterprise): sign-ups, PayPal subscriptions and payments, owner settings.
-- The tow app keeps its own database. This one only knows who signed up on the website and how they pay.

CREATE TABLE signups (
  id TEXT PRIMARY KEY,
  company_name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  country TEXT NOT NULL,
  plan TEXT NOT NULL,                     -- 'solo', 'fleet' or 'enterprise'
  app_company_id TEXT,                    -- the company's id in the Marlon Tow app
  plan_in_app INTEGER NOT NULL DEFAULT 0, -- 1 once the plan was set in the app as well
  trial_ends TEXT NOT NULL,               -- YYYY-MM-DD
  paypal_sub_id TEXT UNIQUE,              -- PayPal subscription id (I-...)
  sub_status TEXT NOT NULL DEFAULT 'none',-- none, pending, active, suspended, cancelled, expired
  next_billing_at TEXT,
  last_paid_at INTEGER,
  paid_total_cents INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX signups_created ON signups(created_at);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,                    -- PayPal sale or capture id, so a repeated webhook is counted once
  signup_id TEXT NOT NULL REFERENCES signups(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  marked_in_app INTEGER NOT NULL DEFAULT 0,
  paid_at INTEGER NOT NULL
);
CREATE INDEX payments_signup ON payments(signup_id);

-- Owner settings: PayPal keys, the PayPal plan ids made for each plan, the webhook id, the demo video link.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE TABLE rate (
  key TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

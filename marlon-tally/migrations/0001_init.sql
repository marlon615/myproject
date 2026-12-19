-- Marlon Tally: stores, people, products (with their taught "faces"), counts, lines, shelf photos, reports.
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE chains (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE stores (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  accountant_email TEXT,
  status TEXT NOT NULL DEFAULT 'unpaid',   -- unpaid | active | off
  paid_until TEXT,                           -- YYYY-MM-DD, last day paid for
  extra_links INTEGER NOT NULL DEFAULT 0,
  rules TEXT,                                -- JSON: recount rules
  setup_done INTEGER NOT NULL DEFAULT 0,
  chain_id TEXT REFERENCES chains(id),
  created_at INTEGER NOT NULL,
  last_active_at INTEGER
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  store_id TEXT REFERENCES stores(id),
  chain_id TEXT REFERENCES chains(id),
  role TEXT NOT NULL,                        -- boss | counter | chain
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT,
  link_hash TEXT UNIQUE,                     -- counting link (counters)
  can_setup INTEGER NOT NULL DEFAULT 1,      -- counter may photograph products for set-up
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE INDEX users_store ON users(store_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE rate_limits (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  amount INTEGER NOT NULL,
  months INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  barcode TEXT,
  name TEXT NOT NULL,
  category TEXT,
  unit_cost INTEGER,           -- cents, boss only
  sell_price INTEGER,          -- cents, boss only
  on_hand INTEGER,             -- what should be there now (till list, or the last approved count)
  reorder_level INTEGER,
  reorder_to INTEGER,
  faces TEXT,                  -- JSON list of packed faces (from set-up photos)
  photo TEXT,                  -- small picture (data URL) from set-up
  active INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX products_store ON products(store_id, active);
CREATE UNIQUE INDEX products_barcode ON products(store_id, barcode) WHERE barcode IS NOT NULL;

CREATE TABLE counts (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',   -- open | review | done
  expected TEXT NOT NULL,                -- JSON {productId: qty} frozen when the count starts
  has_expected INTEGER NOT NULL DEFAULT 1,
  costs TEXT NOT NULL DEFAULT '{}',      -- JSON {productId: unit cost} frozen when the count is approved
  decisions TEXT NOT NULL DEFAULT '{}',  -- JSON {productId: {final_qty, reason, note}}
  totals TEXT,                           -- JSON totals frozen when approved
  share_hash TEXT,                       -- report link for the accountant
  started_by TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  approved_at INTEGER,
  sent_at INTEGER
);
CREATE INDEX counts_store ON counts(store_id, started_at);

CREATE TABLE count_photos (
  id TEXT PRIMARY KEY,
  count_id TEXT NOT NULL REFERENCES counts(id),
  store_id TEXT NOT NULL,
  data TEXT NOT NULL,          -- small JPEG data URL of the shelf, as the camera saw it
  boxes TEXT,                  -- JSON: where the app saw each item
  created_at INTEGER NOT NULL
);
CREATE INDEX count_photos_count ON count_photos(count_id);

CREATE TABLE count_lines (
  id TEXT PRIMARY KEY,         -- made on the phone, so a line sent twice is kept once
  count_id TEXT NOT NULL REFERENCES counts(id),
  store_id TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL,
  across INTEGER,
  deep INTEGER,
  method TEXT NOT NULL,        -- camera | sweep | scan | tap
  area TEXT,
  photo_id TEXT,
  user_id TEXT NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX count_lines_count ON count_lines(count_id, product_id);

-- Each worker taps "Finish count" on their phone when their part is done.
CREATE TABLE count_done (
  count_id TEXT NOT NULL REFERENCES counts(id),
  user_id TEXT NOT NULL,
  lines INTEGER NOT NULL DEFAULT 0,
  done_at INTEGER NOT NULL,
  PRIMARY KEY (count_id, user_id)
);

-- Kitora (working name). The Marlon Team, M. D. Williams Enterprise: QR menu, AI chat menu, free-treat codes,
-- bring-a-friend links, birthday texts, owner dashboard and kitchen screen. Cloudflare D1 (SQLite).

CREATE TABLE restaurants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  owner_key_hash TEXT NOT NULL UNIQUE,
  kitchen_key_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',            -- active | paused
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  tables_count INTEGER NOT NULL DEFAULT 12,
  welcome_line TEXT NOT NULL DEFAULT '',
  google_review_url TEXT NOT NULL DEFAULT '',
  friend_reward TEXT NOT NULL DEFAULT '',           -- the bigger reward for bringing a friend
  birthday_gift TEXT NOT NULL DEFAULT '',
  offer_days INTEGER NOT NULL DEFAULT 21,
  extension_days INTEGER NOT NULL DEFAULT 7,
  setup_done INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sections_r ON sections(restaurant_id, sort);

CREATE TABLE dishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  section_id INTEGER REFERENCES sections(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL DEFAULT 0,
  ingredients TEXT NOT NULL DEFAULT '',             -- comma list, entered by the owner; the only source for food questions
  tags TEXT NOT NULL DEFAULT '',                    -- comma list: fried, grilled, spicy, vegetarian, vegan, kids, ...
  featured INTEGER NOT NULL DEFAULT 0,              -- the chat suggests these first
  available INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX dishes_r ON dishes(restaurant_id, section_id, sort);

CREATE TABLE offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                               -- e.g. "A fresh muffin"
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE diners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  bday_month INTEGER,
  bday_day INTEGER,
  text_consent INTEGER NOT NULL DEFAULT 0,
  consent_at INTEGER,
  consent_text TEXT NOT NULL DEFAULT '',
  device_hash TEXT,                                 -- recognises them when they scan again on the same phone
  invite_token TEXT NOT NULL UNIQUE,                -- their personal bring-a-friend link
  referred_by INTEGER REFERENCES diners(id) ON DELETE SET NULL,
  signed_up_by TEXT NOT NULL DEFAULT 'self',        -- self | staff
  visits INTEGER NOT NULL DEFAULT 1,
  last_visit_day TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (restaurant_id, phone)
);
CREATE INDEX diners_device ON diners(restaurant_id, device_hash);

CREATE TABLE codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  diner_id INTEGER NOT NULL REFERENCES diners(id) ON DELETE CASCADE,
  code TEXT NOT NULL,                               -- stored without the dash, e.g. K7Q3MX
  kind TEXT NOT NULL,                               -- welcome | friend | birthday
  reward TEXT NOT NULL,                             -- what they get, copied at the time it was given
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  extended INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER,
  for_friend_id INTEGER REFERENCES diners(id) ON DELETE SET NULL,
  UNIQUE (restaurant_id, code)
);
CREATE INDEX codes_diner ON codes(diner_id);
CREATE INDEX codes_open ON codes(restaurant_id, used_at, expires_at);

CREATE TABLE visits (                               -- one per table sitting (a scan)
  id TEXT PRIMARY KEY,                              -- random, held by the diner's phone
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_no TEXT NOT NULL DEFAULT '',
  diner_id INTEGER REFERENCES diners(id) ON DELETE SET NULL,
  started_at INTEGER NOT NULL
);

CREATE TABLE chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  visit_id TEXT NOT NULL,
  diner_id INTEGER,
  role TEXT NOT NULL,                               -- diner | assistant
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_visit ON chat(visit_id);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,                          -- the number the chef calls out: "order 5, table 3"
  visit_id TEXT NOT NULL,
  diner_id INTEGER,
  table_no TEXT NOT NULL,
  items TEXT NOT NULL,                              -- JSON [{dish_id, name, qty, price_cents, note}]
  note TEXT NOT NULL DEFAULT '',
  total_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new',               -- new | cooking | ready | served
  client_ref TEXT NOT NULL,                         -- stops a double send when a phone retries after being offline
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (restaurant_id, client_ref)
);
CREATE INDEX orders_open ON orders(restaurant_id, status, created_at);

CREATE TABLE bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  visit_id TEXT NOT NULL,
  table_no TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);

CREATE TABLE ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  visit_id TEXT NOT NULL,
  diner_id INTEGER,
  table_no TEXT NOT NULL DEFAULT '',
  stars INTEGER NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (visit_id)
);

CREATE TABLE texts (                                -- every text the app would send; held until texting is switched on
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  diner_id INTEGER NOT NULL REFERENCES diners(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                               -- welcome | extension | birthday_week | birthday_followup | friend_reward
  body TEXT NOT NULL,
  dedupe TEXT NOT NULL,                             -- one of each kind per diner per period
  status TEXT NOT NULL DEFAULT 'held',              -- held | sent | skipped
  created_at INTEGER NOT NULL,
  UNIQUE (restaurant_id, dedupe)
);

CREATE TABLE hits (                                 -- simple per-address limits on sign-ups and chat
  key TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

-- Fuel (working name). The Marlon Team, M. D. Williams Enterprise.
-- Accounts are either a station owner (one or more gas stations) or a fuel company (trucks and drivers).
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('stations', 'fuel_company')),
  name TEXT NOT NULL,
  owner_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',          -- active | paused
  key_hash TEXT NOT NULL UNIQUE,                  -- the owner's private dashboard link
  settings TEXT NOT NULL DEFAULT '{}',            -- prices, units, tolerance, fuel types, time zone
  fleet_on INTEGER NOT NULL DEFAULT 0,            -- fuel company side switched on (Marlon turns it on per account)
  setup_done INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE stations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  key_hash TEXT NOT NULL UNIQUE,                  -- the manager's link
  supplier TEXT NOT NULL DEFAULT '{}',            -- usual fuel company: name, WhatsApp number, email
  fuel_company_id TEXT REFERENCES accounts(id),   -- set when the fuel company is on the app too
  lat REAL, lng REAL,
  atg_key_hash TEXT UNIQUE,                       -- for a tank gauge bridge that sends readings by itself
  status TEXT NOT NULL DEFAULT 'active',
  setup_done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX stations_account ON stations(account_id);

-- Everything a station records, as JSON documents the phone can keep offline and send later:
-- tank, reading, order, delivery, alert.
CREATE TABLE docs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  at INTEGER NOT NULL,                            -- when it happened (reading time, delivery finish, order time)
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX docs_station ON docs(station_id, updated_at);
CREATE INDEX docs_account ON docs(account_id, kind, at);

-- Photos (tickets, dips, the drop) kept in the database, one per row, shrunk on the phone first.
CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  station_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX photos_station ON photos(station_id);

-- Shareable proof pages for a delivery (the shortage report).
CREATE TABLE reports (
  token TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL UNIQUE,
  station_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Fuel company side (built, switched off until fleet_on = 1).
CREATE TABLE drivers (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  truck TEXT NOT NULL DEFAULT '',
  key_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL
);
CREATE TABLE trips (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  driver_id TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  station_id TEXT,                                -- a station on the app, or null for one that isn't
  order_id TEXT,
  status TEXT NOT NULL DEFAULT 'loading',         -- loading | on_way | arrived | done | cancelled
  data TEXT NOT NULL DEFAULT '{}',                -- loading ticket, compartments, the drop at a station without the app
  lat REAL, lng REAL, loc_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX trips_account ON trips(account_id, updated_at);
CREATE INDEX trips_station ON trips(station_id, status);

-- Photo reading limits (only used when an AI key is set).
CREATE TABLE ai_use (
  station_id TEXT NOT NULL,
  hour INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (station_id, hour)
);

-- Demo requests from the website.
CREATE TABLE leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  business TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  stations TEXT NOT NULL DEFAULT '',
  gauge TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

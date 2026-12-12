-- Booking app schema. M. D. Williams Enterprise.
-- Money is stored in cents (integer). Times of day are minutes from midnight in the worker's time zone.

CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO plans (id, name, price_cents, currency, description) VALUES
  ('standard', 'Standard', 2500, 'USD', 'Everything: booking link, Today screen, money, clients, reminders, rebooking, AI booking replies.');

CREATE TABLE workers (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  business_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  trade TEXT NOT NULL DEFAULT 'barber',
  bio TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  instagram TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'America/Jamaica',
  currency TEXT NOT NULL DEFAULT 'JMD',
  buffer_min INTEGER NOT NULL DEFAULT 10,
  slot_step_min INTEGER NOT NULL DEFAULT 15,
  min_notice_min INTEGER NOT NULL DEFAULT 60,
  booking_window_days INTEGER NOT NULL DEFAULT 30,
  cancel_notice_hours INTEGER NOT NULL DEFAULT 3,
  reminder_hours INTEGER NOT NULL DEFAULT 24,
  rebook_min_visits INTEGER NOT NULL DEFAULT 2,
  accepting_bookings INTEGER NOT NULL DEFAULT 1,
  ai_enabled INTEGER NOT NULL DEFAULT 0,
  auto_reminders INTEGER NOT NULL DEFAULT 1,
  plan TEXT NOT NULL DEFAULT 'standard' REFERENCES plans(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','off')),
  trial_ends TEXT,
  paid_until TEXT,
  created_at INTEGER NOT NULL,
  last_active_at INTEGER
);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min BETWEEN 5 AND 720),
  price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  rebook_weeks INTEGER,
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_services_worker ON services(worker_id, active, sort);

CREATE TABLE work_hours (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  CHECK (start_min >= 0 AND end_min <= 1440 AND start_min < end_min)
);
CREATE INDEX idx_hours_worker ON work_hours(worker_id, weekday);

CREATE TABLE breaks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  label TEXT NOT NULL DEFAULT 'Break',
  CHECK (start_min >= 0 AND end_min <= 1440 AND start_min < end_min)
);
CREATE INDEX idx_breaks_worker ON breaks(worker_id, weekday);

CREATE TABLE time_off (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  start_min INTEGER NOT NULL DEFAULT 0,
  end_min INTEGER NOT NULL DEFAULT 1440,
  note TEXT NOT NULL DEFAULT '',
  CHECK (start_min >= 0 AND end_min <= 1440 AND start_min < end_min)
);
CREATE INDEX idx_timeoff_worker ON time_off(worker_id, date);

CREATE TABLE clients (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  instagram_id TEXT,
  instagram_handle TEXT,
  notes TEXT NOT NULL DEFAULT '',
  relation TEXT NOT NULL DEFAULT 'client' CHECK (relation IN ('client','partner','friend','family','blocked')),
  last_nudged_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_clients_phone ON clients(worker_id, phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX idx_clients_ig ON clients(worker_id, instagram_id) WHERE instagram_id IS NOT NULL;
CREATE INDEX idx_clients_name ON clients(worker_id, name);

CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id),
  date TEXT NOT NULL,
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  start_at INTEGER NOT NULL,
  total_cents INTEGER NOT NULL DEFAULT 0,
  paid_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','arrived','done','no_show','cancelled')),
  source TEXT NOT NULL DEFAULT 'link' CHECK (source IN ('link','manual','ai_whatsapp','ai_instagram')),
  note TEXT NOT NULL DEFAULT '',
  manage_token TEXT NOT NULL UNIQUE,
  reminder_sent_at INTEGER,
  arrived_at INTEGER,
  done_at INTEGER,
  cancelled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (start_min >= 0 AND end_min <= 1440 AND start_min < end_min)
);
CREATE INDEX idx_appt_worker_date ON appointments(worker_id, date, start_min);
CREATE INDEX idx_appt_client ON appointments(client_id, date);
CREATE INDEX idx_appt_reminder ON appointments(status, reminder_sent_at, start_at);

CREATE TABLE appointment_services (
  appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  service_id TEXT,
  name TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  rebook_weeks INTEGER,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_apptsvc_appt ON appointment_services(appointment_id);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','transfer')),
  paid_at INTEGER NOT NULL,
  paid_date TEXT NOT NULL
);
CREATE INDEX idx_payments_worker_date ON payments(worker_id, paid_date);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('worker','owner')),
  worker_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE subscription_payments (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('bank','lynk','cash','free')),
  months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 24),
  period_from TEXT NOT NULL,
  period_to TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_subpay_worker ON subscription_payments(worker_id, created_at);

CREATE TABLE notices (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'payment',
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX idx_notices_worker ON notices(worker_id, read_at);

CREATE TABLE activity_days (
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  PRIMARY KEY (worker_id, date)
);

CREATE TABLE channels (
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('whatsapp','instagram')),
  external_id TEXT NOT NULL,
  display TEXT NOT NULL DEFAULT '',
  waba_id TEXT,
  access_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected',
  connected_at INTEGER NOT NULL,
  PRIMARY KEY (worker_id, kind)
);
CREATE UNIQUE INDEX idx_channels_external ON channels(kind, external_id);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  client_id TEXT,
  state TEXT NOT NULL DEFAULT '{}',
  human_until INTEGER NOT NULL DEFAULT 0,
  ai_paused INTEGER NOT NULL DEFAULT 0,
  last_message TEXT NOT NULL DEFAULT '',
  last_outcome TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  UNIQUE (worker_id, channel, contact_id)
);

CREATE TABLE message_log (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out','echo')),
  body TEXT NOT NULL DEFAULT '',
  external_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_msg_external ON message_log(channel, direction, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX idx_msg_contact ON message_log(worker_id, channel, contact_id, created_at);

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

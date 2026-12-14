-- 1. Website visits for the owner dashboard. One row per visitor per day: a random number kept in the visitor's own
--    browser (no cookies, no IP address, nothing from other companies), the page they came in on and where from.
CREATE TABLE site_visits (
  visitor TEXT NOT NULL,
  day TEXT NOT NULL,
  entry_page TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'direct',
  pages INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (visitor, day)
);
CREATE INDEX idx_site_visits_day ON site_visits(day);

-- The visitor number from the sign-up page, so the dashboard can tell which visits went on to a free trial.
ALTER TABLE workers ADD COLUMN signup_visitor TEXT;
CREATE INDEX idx_workers_signup_visitor ON workers(signup_visitor);

-- 2. First-time voice setup guide. Businesses that already exist are set up (1); new sign-ups start at 0
--    and the guide runs until they finish it once.
ALTER TABLE workers ADD COLUMN setup_done INTEGER NOT NULL DEFAULT 1;

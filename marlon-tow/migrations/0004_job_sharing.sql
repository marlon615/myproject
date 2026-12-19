-- Job sharing: a busy tow company passes a job to a nearby Marlon Tow company with one tap. Free: no money changes
-- hands between companies. The company that takes the job tows it and charges the customer as normal.

-- Whether the company is in job sharing, whether it is free to take passed jobs now, and where it is based
-- (used only to work out how far away it is; other companies see the distance, never the spot).
ALTER TABLE companies ADD COLUMN share_on INTEGER NOT NULL DEFAULT 0;
ALTER TABLE companies ADD COLUMN share_free INTEGER NOT NULL DEFAULT 1;
ALTER TABLE companies ADD COLUMN base_lat REAL;
ALTER TABLE companies ADD COLUMN base_lng REAL;
CREATE INDEX companies_share ON companies(share_on, base_lat);

-- On a job that came from another company: that company's name. On a job passed away: who took it.
ALTER TABLE jobs ADD COLUMN shared_from TEXT;
ALTER TABLE jobs ADD COLUMN passed_to TEXT;

-- One offer of one job to one or more nearby companies. The first to accept gets it.
CREATE TABLE job_shares (
  id TEXT PRIMARY KEY,                -- made on the phone, so a job can be passed on with no signal
  from_company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  from_job_id TEXT NOT NULL,          -- the passing company's job (kept even if that job is later deleted)
  from_user TEXT,
  reason TEXT,                        -- 'busy', 'far' or NULL
  details_json TEXT NOT NULL,         -- the vehicle and pickup, as they were when passed
  status TEXT NOT NULL,               -- 'open', 'taken' or 'withdrawn'
  taken_by_company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  taken_job_id TEXT,
  taken_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX job_shares_from_job ON job_shares(from_job_id, status);
CREATE INDEX job_shares_from ON job_shares(from_company_id, status);
CREATE INDEX job_shares_taken ON job_shares(taken_by_company_id, status);

CREATE TABLE job_share_targets (
  share_id TEXT NOT NULL REFERENCES job_shares(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  declined_at INTEGER,
  PRIMARY KEY (share_id, company_id)
);
CREATE INDEX job_share_targets_company ON job_share_targets(company_id);

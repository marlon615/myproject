-- FullChair is for anyone who works by appointment. trade holds the kind of work picked on sign-up;
-- trade_label holds the words a business typed when it picked "Other".
ALTER TABLE workers ADD COLUMN trade_label TEXT;

-- Marlon Tow (M. D. Williams Enterprise), Dec 19: PayPal set up the FullChair way.
-- Marlon pastes the PayPal app's Client ID and Secret on the owner dashboard; they are kept here (Secret encrypted).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

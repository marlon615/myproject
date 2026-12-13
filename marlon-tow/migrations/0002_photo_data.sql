-- Damage photos can be kept in the database when no R2 bucket is set up (R2 is off on the account).
-- Photos are shrunk on the phone first (1600 px JPEG), so each is well under D1's 2 MB row limit.
CREATE TABLE photo_data (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  data BLOB NOT NULL
);

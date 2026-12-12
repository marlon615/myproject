-- FullChair update: receipts and card payments.
-- Works on a new database and on one that already has 0001 applied.

-- Receipts: when one was sent and how ('whatsapp_api' or 'manual'), and the worker's on/off switch for automatic receipts.
ALTER TABLE appointments ADD COLUMN receipt_sent_at INTEGER;
ALTER TABLE appointments ADD COLUMN receipt_via TEXT;
ALTER TABLE workers ADD COLUMN auto_receipts INTEGER NOT NULL DEFAULT 1;

-- Card payments: the worker's own card machine; FullChair only records it.
-- SQLite can't change a CHECK in place, so the payments table is rebuilt with its rows kept.
CREATE TABLE payments_new (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','transfer','card')),
  paid_at INTEGER NOT NULL,
  paid_date TEXT NOT NULL
);
INSERT INTO payments_new (id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date)
  SELECT id, worker_id, appointment_id, client_id, amount_cents, method, paid_at, paid_date FROM payments;
DROP TABLE payments;
ALTER TABLE payments_new RENAME TO payments;
CREATE INDEX idx_payments_worker_date ON payments(worker_id, paid_date);
CREATE INDEX idx_payments_appointment ON payments(appointment_id);

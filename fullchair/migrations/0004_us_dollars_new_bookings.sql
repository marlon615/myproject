-- FullChair update: US dollars everywhere, and new online bookings shown to the barber right away.
-- Works on a database that has 0001 to 0003 applied (including one created before 0002 or 0003 ran).

-- 1. US dollars everywhere. Shops that were in Jamaican dollars get their amounts converted at about
--    J$160 to US$1 (the rate in December 2026). Service prices are rounded to whole dollars, at least US$1.
--    Past visits and payments keep their exact converted cents. Shops in any other money are relabelled only.
UPDATE services SET price_cents = CASE WHEN price_cents = 0 THEN 0
    ELSE MAX(100, CAST(ROUND(price_cents / 16000.0) AS INTEGER) * 100) END
  WHERE worker_id IN (SELECT id FROM workers WHERE currency = 'JMD');
UPDATE appointments SET total_cents = CAST(ROUND(total_cents / 160.0) AS INTEGER), paid_cents = CAST(ROUND(paid_cents / 160.0) AS INTEGER)
  WHERE worker_id IN (SELECT id FROM workers WHERE currency = 'JMD');
UPDATE appointment_services SET price_cents = CAST(ROUND(price_cents / 160.0) AS INTEGER)
  WHERE appointment_id IN (SELECT a.id FROM appointments a JOIN workers w ON w.id = a.worker_id WHERE w.currency = 'JMD');
UPDATE payments SET amount_cents = MAX(1, CAST(ROUND(amount_cents / 160.0) AS INTEGER))
  WHERE worker_id IN (SELECT id FROM workers WHERE currency = 'JMD');
UPDATE subscription_payments SET amount_cents = CAST(ROUND(amount_cents / 160.0) AS INTEGER), currency = 'USD' WHERE currency = 'JMD';
UPDATE subscription_payments SET currency = 'USD' WHERE currency <> 'USD';
UPDATE workers SET currency = 'USD' WHERE currency <> 'USD';
UPDATE plans SET currency = 'USD' WHERE currency <> 'USD';

-- 2. New bookings. seen_at is empty until the barber has seen a booking a client made (online or by AI),
--    or a cancellation a client made. Bookings the barber added themselves count as seen.
ALTER TABLE appointments ADD COLUMN seen_at INTEGER;
UPDATE appointments SET seen_at = COALESCE(updated_at, created_at)
  WHERE source = 'manual' OR status IN ('arrived', 'done', 'no_show', 'cancelled')
     OR start_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000;
CREATE INDEX idx_appt_worker_seen ON appointments(worker_id, seen_at);
CREATE INDEX idx_appt_worker_updated ON appointments(worker_id, updated_at);

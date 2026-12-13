-- M3: optional historical valuation evidence on each investment holding.
--
-- Additive only: existing rows keep every field; `valuations` is NULL for
-- legacy holdings (missing history remains unknown, never fabricated).
-- RLS on `panam.investments` (owner_only, migration 004) covers the new
-- column automatically — owner isolation preserved.
ALTER TABLE panam.investments ADD COLUMN valuations jsonb;

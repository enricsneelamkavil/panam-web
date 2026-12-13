-- MD15: persistent same-date valuation conflict resolution on each holding.
--
-- Additive only: existing rows keep every field; `valuation_conflict` is NULL
-- for legacy holdings and for holdings without an explicit resolution (missing
-- conflict metadata remains unknown, never fabricated).
-- RLS on `panam.investments` (owner_only, migration 004) covers the new
-- column automatically — owner isolation preserved.
ALTER TABLE panam.investments ADD COLUMN valuation_conflict jsonb;
ALTER TABLE panam.investments
  ADD CONSTRAINT investment_valuation_conflict_object
    CHECK (jsonb_typeof(valuation_conflict) = 'object');

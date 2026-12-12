-- M2: optional acquisition facts belong to their existing investment holding.
-- Existing rows remain NULL, with no history inferred from contributions or valuations.
-- The shared workspace codec validates lot contents for commands and publication.
-- The existing investment row revision, account FK and owner-only RLS apply.
ALTER TABLE panam.investments
  ADD COLUMN acquisition jsonb,
  ADD CONSTRAINT investment_acquisition_object
    CHECK (jsonb_typeof(acquisition) = 'object');

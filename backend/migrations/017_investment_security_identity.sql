-- M1: optional investment security identity (ISIN + symbol).
--
-- Additive only: existing rows keep every field; `isin` and `symbol` are NULL
-- for legacy investments (missing identifiers remain unknown, never fabricated).
-- No owner-wide ISIN uniqueness constraint (MD02: the same ISIN may exist in
-- multiple investment accounts; one security per investment account via
-- `account_id`). RLS on `panam.investments` (owner_only, migration 004) covers
-- the new columns automatically — owner isolation preserved.
ALTER TABLE panam.investments ADD COLUMN isin text NULL;
ALTER TABLE panam.investments ADD COLUMN symbol text NULL;

-- FI2.7: persist owner-confirmed payment-method mappings in the owner settings row.
--
-- The owner-scoped settings row (`paymentMappings`) is the single authoritative
-- mapping representation (see `src/data/repositories/account-mappings.ts`). It
-- already rides the local settings row, v2 backup/restore and the settings sync
-- path. This column lets the same settings row be persisted to PostgreSQL and
-- synchronized across devices through the existing authorized infrastructure.
--
-- Migration 023 is reserved for M5. This migration does not touch migrations
-- 001-022 and does not create a separate mapping table or API.

ALTER TABLE panam.settings
  ADD COLUMN payment_mappings jsonb NOT NULL DEFAULT '[]';

-- FI2.6.1: persist owner-confirmed account mappings in the owner settings row.
--
-- The owner-scoped settings row (`accountMappings`) is the single authoritative
-- mapping representation (see `src/data/repositories/account-mappings.ts`). It
-- already rides the local settings row, v2 backup/restore and the settings sync
-- boundary. This column lets the same settings row be persisted to PostgreSQL
-- and synchronized across devices through the existing authorized infrastructure.
--
-- Migration 021 is reserved for M4. This migration does not touch migrations
-- 001-020 and does not create a separate mapping table or API.

ALTER TABLE panam.settings
  ADD COLUMN account_mappings jsonb NOT NULL DEFAULT '[]';

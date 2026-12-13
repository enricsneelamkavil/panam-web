-- FI2.6: persistent confirmed financial account mappings (owner-scoped).
--
-- Reserved migration 022. Migration 021 is reserved for M4 and may or may not
-- be used; this migration does not touch migrations 001-020 and does not
-- modify investment acquisition or valuation schemas.
--
-- Additive only: creates `panam.account_mappings` with row-level security so
-- every mapping is bound to its owner. Local (IndexedDB) persistence reuses
-- the existing `settings` row (`accountMappings`) and needs no migration;
-- cloud server persistence targets this table and is deferred until a backend
-- API/sync wiring is separately authorized (see FI2.6 report).
--
-- One confirmed mapping per source identity per owner. `source_key` is derived
-- from normalised institution + account type + masked last-four digits only --
-- full account/card numbers are never stored.

CREATE TABLE panam.account_mappings (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL DEFAULT gen_random_uuid()::panam.entity_id,
  source_key text NOT NULL,
  institution text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('bank', 'creditCard')),
  last_four_digits char(4) NULL,
  target_account_id panam.entity_id NOT NULL REFERENCES panam.accounts(id),
  confirmed_at_ms panam.safe_integer NOT NULL,
  PRIMARY KEY (owner_id, id)
);

CREATE UNIQUE INDEX account_mappings_source_key_unique
  ON panam.account_mappings(owner_id, source_key);

CREATE INDEX account_mappings_owner_target
  ON panam.account_mappings(owner_id, target_account_id);

DO $$
BEGIN
  EXECUTE format('ALTER TABLE panam.account_mappings ENABLE ROW LEVEL SECURITY');
  EXECUTE format('ALTER TABLE panam.account_mappings FORCE ROW LEVEL SECURITY');
  EXECUTE format(
    'CREATE POLICY account_mappings_owner_only ON panam.account_mappings TO panam_app
     USING (owner_id = nullif(current_setting(''panam.owner_id'', true), '''')::uuid)
     WITH CHECK (owner_id = nullif(current_setting(''panam.owner_id'', true), '''')::uuid)'
  );
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON panam.account_mappings TO panam_app');
END $$;

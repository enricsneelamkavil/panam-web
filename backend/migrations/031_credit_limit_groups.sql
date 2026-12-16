-- CC2-B: owner-scoped shared credit-limit groups.
--
-- Adds a dedicated `credit_limit_groups` table with one authoritative limit per
-- group, and a nullable `credit_limit_group_id` reference on `accounts`. Group
-- membership is expressed solely by `accounts.credit_limit_group_id` (no
-- separate membership table), consistent with the local Dexie schema (CC2-A).
--
-- Same-owner referential integrity: `accounts.credit_limit_group_id` references
-- `credit_limit_groups(owner_id, id)`, so a card can only reference a group
-- owned by the same owner. Credit-card-only membership is enforced by the
-- application layer (a SQL CHECK cannot reference another table).
--
-- Forced RLS follows the `panam.accounts` convention (owner_id = current
-- `panam.owner_id` setting).

CREATE TABLE panam.credit_limit_groups (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  name text NOT NULL,
  credit_limit_minor panam.nonnegative_paise NOT NULL,
  PRIMARY KEY (owner_id, id)
);

ALTER TABLE panam.accounts
  ADD COLUMN credit_limit_group_id panam.entity_id;

ALTER TABLE panam.accounts
  ADD CONSTRAINT accounts_credit_limit_group_fk
    FOREIGN KEY (owner_id, credit_limit_group_id)
    REFERENCES panam.credit_limit_groups(owner_id, id);

CREATE INDEX accounts_credit_limit_group_id_idx ON panam.accounts(credit_limit_group_id);

ALTER TABLE panam.credit_limit_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE panam.credit_limit_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON panam.credit_limit_groups TO panam_app
  USING (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid)
  WITH CHECK (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON panam.credit_limit_groups TO panam_app;

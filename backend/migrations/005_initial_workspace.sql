ALTER TABLE panam.settings ADD COLUMN has_upi_logos boolean NOT NULL DEFAULT false;

CREATE TABLE panam.legacy_sync_log (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  entity text NOT NULL,
  entity_id panam.entity_id NOT NULL,
  op text NOT NULL CHECK (op IN ('upsert', 'delete')),
  at_ms panam.safe_integer NOT NULL,
  device_id text NOT NULL,
  PRIMARY KEY (owner_id, id)
);
ALTER TABLE panam.legacy_sync_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE panam.legacy_sync_log FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON panam.legacy_sync_log TO panam_app
  USING (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid)
  WITH CHECK (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid);

-- Each owner can publish exactly one initial workspace. Database uniqueness
-- backs the per-owner publication lock and prevents an accidental replacement.
CREATE UNIQUE INDEX one_initial_workspace ON panam.migration_runs(owner_id)
  WHERE status = 'initial_committed';

GRANT SELECT, INSERT ON
  panam.accounts, panam.categories, panam.people, panam.transactions,
  panam.transaction_payment_methods, panam.lending_entries, panam.split_allocations,
  panam.recurring_payments, panam.recurring_occurrences, panam.investments,
  panam.investment_occurrences, panam.credit_card_emis, panam.emi_installments,
  panam.loans, panam.loan_installments, panam.card_payments, panam.settings,
  panam.account_artwork, panam.upi_logos, panam.import_batches, panam.import_candidates,
  panam.job_runs, panam.legacy_sync_log, panam.migration_runs
TO panam_app;
GRANT INSERT ON panam.objects TO panam_app;

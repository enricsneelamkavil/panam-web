CREATE TABLE panam.sync_tombstones (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  store text NOT NULL,
  id panam.entity_id NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  PRIMARY KEY (owner_id, store, id)
);
ALTER TABLE panam.sync_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE panam.sync_tombstones FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON panam.sync_tombstones TO panam_app
  USING (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid)
  WITH CHECK (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid);

GRANT SELECT, INSERT ON panam.sync_tombstones, panam.sync_changes, panam.command_receipts TO panam_app;
GRANT SELECT, INSERT, UPDATE ON panam.owner_sync_state TO panam_app;
GRANT UPDATE, DELETE ON
  panam.accounts, panam.categories, panam.people, panam.transactions,
  panam.lending_entries, panam.split_allocations, panam.recurring_payments,
  panam.recurring_occurrences, panam.investments, panam.investment_occurrences,
  panam.credit_card_emis, panam.emi_installments, panam.loans,
  panam.loan_installments, panam.card_payments, panam.import_batches,
  panam.import_candidates, panam.job_runs, panam.legacy_sync_log
TO panam_app;
GRANT UPDATE ON panam.settings TO panam_app;
GRANT DELETE ON panam.transaction_payment_methods, panam.account_artwork, panam.upi_logos TO panam_app;

ALTER TABLE panam.import_candidates ALTER CONSTRAINT import_candidates_owner_id_batch_id_fkey
  DEFERRABLE INITIALLY DEFERRED;

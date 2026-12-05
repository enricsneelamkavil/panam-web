CREATE TABLE panam.transaction_email_reviews (
  owner_id uuid NOT NULL,
  message_id uuid NOT NULL,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  extraction jsonb,
  confirmed jsonb,
  decision text CHECK (decision IN ('imported', 'ignored')),
  transaction_id panam.entity_id,
  reference_key text,
  PRIMARY KEY (owner_id, message_id),
  FOREIGN KEY (owner_id, message_id) REFERENCES panam.email_import_messages(owner_id, id),
  -- Keep the historical link even if the ledger transaction is later deleted.
  UNIQUE (owner_id, transaction_id),
  UNIQUE (owner_id, reference_key),
  CHECK ((decision IS NOT DISTINCT FROM 'imported') = (transaction_id IS NOT NULL)),
  CHECK (reference_key IS NULL OR transaction_id IS NOT NULL)
);

CREATE INDEX ON panam.email_import_messages (owner_id, received_at DESC, id DESC);
CREATE INDEX ON panam.email_import_matches (owner_id, message_id, run_id, rule_id);

ALTER TABLE panam.transaction_email_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE panam.transaction_email_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON panam.transaction_email_reviews TO panam_app
  USING (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid)
  WITH CHECK (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON panam.transaction_email_reviews TO panam_app;

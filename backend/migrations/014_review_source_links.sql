-- A source row still has one terminal decision and one ledger link. Multiple
-- independent sources may share that link. Retain existing rows and reliable
-- Gmail reference-key uniqueness, including links to removed ledger entries.
ALTER TABLE panam.transaction_email_reviews
  DROP CONSTRAINT transaction_email_reviews_owner_id_transaction_id_key,
  ADD COLUMN linked_existing boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT linked_existing OR transaction_id IS NOT NULL);
ALTER TABLE panam.statement_review_lines
  DROP CONSTRAINT statement_review_lines_owner_id_transaction_id_key,
  ADD COLUMN linked_existing boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT linked_existing OR transaction_id IS NOT NULL);

CREATE INDEX transaction_email_reviews_ledger_link
  ON panam.transaction_email_reviews(owner_id, transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX statement_review_lines_ledger_link
  ON panam.statement_review_lines(owner_id, transaction_id) WHERE transaction_id IS NOT NULL;

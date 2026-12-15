-- Portable approved-source references on the ledger. Historical reviews are retained as-is.
ALTER TABLE panam.transactions
  ADD COLUMN financial_import_evidence jsonb,
  ADD CONSTRAINT transaction_financial_import_evidence_array
    CHECK (jsonb_typeof(financial_import_evidence) = 'array');

-- Keep reliable network reference comparisons available after removing the PDF source.
ALTER TABLE panam.statement_review_lines
  ADD COLUMN network_reference_hash text,
  ADD CONSTRAINT statement_network_reference_hash_format
    CHECK (network_reference_hash ~ '^[0-9a-f]{64}$');

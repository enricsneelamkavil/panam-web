ALTER TABLE panam.statement_imports
  ADD COLUMN section_review jsonb
    CHECK (section_review IS NULL OR (
      jsonb_typeof(section_review) = 'object' AND
      (section_review->>'mode' IN ('single', 'sections')) IS TRUE
    ));

ALTER TABLE panam.statement_review_lines
  ADD COLUMN section_id text CHECK (section_id ~ '^section-[1-9][0-9]*$');

CREATE INDEX statement_review_section
  ON panam.statement_review_lines (owner_id, statement_id, section_id, ordinal);

CREATE UNIQUE INDEX statement_section_document_ledger_link
  ON panam.statement_review_lines (owner_id, statement_id, transaction_id)
  WHERE section_id IS NOT NULL AND transaction_id IS NOT NULL;

-- Existing attachment staging times are unknown. Give legacy rows a full
-- grace period from migration rather than using the Gmail message's age.
ALTER TABLE panam.email_import_attachments
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT statement_timestamp();

CREATE INDEX email_import_attachments_retention_age
  ON panam.email_import_attachments (owner_id, created_at, id);

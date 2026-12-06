-- B4.3b.1: server-side single-use unlock authorization for PDF password remembering.
-- Short-lived signed proof + persisted consumption; NOT synced; NOT in backups;
-- NOT encryption material; no plaintext passwords.
CREATE TABLE panam.unlock_proofs (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  token_id uuid NOT NULL,
  document_type text NOT NULL CHECK (document_type IN ('statement','investment')),
  document_id uuid NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  password_hash bytea NOT NULL CHECK (octet_length(password_hash)=32),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  operation_hash bytea CHECK (operation_hash IS NULL OR octet_length(operation_hash)=32),
  result_credential_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, token_id)
);
CREATE INDEX unlock_proofs_expiry ON panam.unlock_proofs(expires_at);
ALTER TABLE panam.unlock_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE panam.unlock_proofs FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON panam.unlock_proofs TO panam_app
  USING (owner_id=nullif(current_setting('panam.owner_id',true),'')::uuid)
  WITH CHECK (owner_id=nullif(current_setting('panam.owner_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON panam.unlock_proofs TO panam_app;

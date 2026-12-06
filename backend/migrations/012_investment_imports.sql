-- B4.3a: reviewable investment/demat import candidates. Reuses owner-private
-- staged attachments + existing panam.investments; NOT a parallel investment
-- model. Extraction evidence is owner-scoped; approval is explicit + atomic.
CREATE TABLE panam.investment_imports (
  owner_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  message_id uuid,
  attachment_id uuid,
  source_name text NOT NULL CHECK (length(source_name) BETWEEN 1 AND 2048),
  source_bytes bytea CHECK (source_bytes IS NULL OR octet_length(source_bytes) BETWEEN 1 AND 4194304),
  sha256 bytea NOT NULL CHECK (octet_length(sha256)=32),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id,id),
  UNIQUE (owner_id,sha256),
  FOREIGN KEY (owner_id,message_id) REFERENCES panam.email_import_messages(owner_id,id),
  FOREIGN KEY (owner_id,attachment_id) REFERENCES panam.email_import_attachments(owner_id,id),
  CHECK (source_bytes IS NULL OR attachment_id IS NULL)
);
CREATE TABLE panam.investment_review_lines (
  owner_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  import_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal>=0),
  kind text NOT NULL CHECK (kind IN ('holding-snapshot','investment-transaction','valuation-update','cash-flow-event')),
  fingerprint text NOT NULL CHECK (length(fingerprint)=64),
  extracted jsonb NOT NULL,
  confirmed jsonb,
  investment_id panam.entity_id,
  transaction_id panam.entity_id,
  decision text CHECK (decision IN ('applied','ignored')),
  PRIMARY KEY (owner_id,id),
  UNIQUE (owner_id,import_id,ordinal),
  FOREIGN KEY (owner_id,import_id) REFERENCES panam.investment_imports(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id,investment_id) REFERENCES panam.investments(owner_id,id)
);
-- overlapping-statement dedup evidence: stable per-security fingerprint retained after source deletion.
CREATE INDEX investment_review_security ON panam.investment_review_lines(owner_id,fingerprint);

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['investment_imports','investment_review_lines']
  LOOP
    EXECUTE format('ALTER TABLE panam.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE panam.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format(
      'CREATE POLICY owner_only ON panam.%I TO panam_app USING (owner_id=nullif(current_setting(''panam.owner_id'',true),'''')::uuid) WITH CHECK (owner_id=nullif(current_setting(''panam.owner_id'',true),'''')::uuid)',
      relation
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON panam.%I TO panam_app',relation);
  END LOOP;
END $$;

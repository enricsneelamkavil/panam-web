CREATE TABLE panam.statement_imports (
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
  CHECK (message_id IS NULL OR attachment_id IS NULL)
  ,CHECK (source_bytes IS NULL OR attachment_id IS NULL)
);
CREATE TABLE panam.statement_review_lines (
  owner_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  statement_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal>=0),
  fingerprint text NOT NULL CHECK (length(fingerprint)=64),
  extracted jsonb NOT NULL,
  confirmed jsonb,
  transaction_id panam.entity_id,
  decision text CHECK (decision IN ('imported','ignored')),
  PRIMARY KEY (owner_id,id),
  UNIQUE (owner_id,statement_id,ordinal),
  FOREIGN KEY (owner_id,statement_id) REFERENCES panam.statement_imports(owner_id,id) ON DELETE CASCADE,
  UNIQUE (owner_id,transaction_id),
  CHECK ((decision IS NOT DISTINCT FROM 'imported') = (transaction_id IS NOT NULL))
);
CREATE TABLE panam.statement_passwords (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id panam.entity_id,
  rule_id uuid,
  institution_key text,
  key_id text NOT NULL,
  nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
  tag bytea NOT NULL CHECK (octet_length(tag)=16),
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 2048),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id,id),
  FOREIGN KEY (owner_id,account_id) REFERENCES panam.accounts(owner_id,id),
  FOREIGN KEY (owner_id,rule_id) REFERENCES panam.email_import_rules(owner_id,id),
  CHECK (account_id IS NOT NULL OR rule_id IS NOT NULL OR institution_key IS NOT NULL)
);
CREATE UNIQUE INDEX statement_password_scope ON panam.statement_passwords
  (owner_id,coalesce(account_id,''),coalesce(rule_id,'00000000-0000-0000-0000-000000000000'::uuid),coalesce(institution_key,''));

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['statement_imports','statement_review_lines','statement_passwords']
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
GRANT SELECT, INSERT, UPDATE, DELETE ON panam.objects TO panam_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON panam.email_import_messages, panam.email_import_attachments TO panam_app;

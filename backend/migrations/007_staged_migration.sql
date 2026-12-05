CREATE TABLE panam.migration_uploads (
  owner_id uuid PRIMARY KEY REFERENCES panam.owners(id),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 25165824),
  touched_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE panam.migration_chunks (
  owner_id uuid NOT NULL REFERENCES panam.migration_uploads(owner_id) ON DELETE CASCADE,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 47),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 524288),
  PRIMARY KEY (owner_id, ordinal)
);
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['migration_uploads', 'migration_chunks'] LOOP
    EXECUTE format('ALTER TABLE panam.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE panam.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format(
      'CREATE POLICY owner_only ON panam.%I TO panam_app
       USING (owner_id = nullif(current_setting(''panam.owner_id'', true), '''')::uuid)
       WITH CHECK (owner_id = nullif(current_setting(''panam.owner_id'', true), '''')::uuid)',
      relation
    );
  END LOOP;
END
$$;
GRANT SELECT, INSERT, UPDATE, DELETE ON panam.migration_uploads TO panam_app;
GRANT SELECT, INSERT, DELETE ON panam.migration_chunks TO panam_app;
GRANT DELETE ON panam.objects TO panam_app;
GRANT SELECT (owner_id, object_id) ON panam.source_documents TO panam_app;

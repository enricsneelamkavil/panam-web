ALTER TABLE panam.google_oauth_states
  ADD COLUMN return_to_imports boolean NOT NULL DEFAULT false;

CREATE TABLE panam.email_import_rules (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  sender text NOT NULL,
  subject_contains text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('transaction', 'statement', 'demat')),
  target_id panam.entity_id,
  enabled boolean NOT NULL,
  scan_from timestamptz,
  scanned_through timestamptz,
  PRIMARY KEY (owner_id, id)
);

CREATE TABLE panam.email_import_runs (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  google_subject text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending', 'rate_limited', 'reauthorize', 'retry', 'complete', 'stopped')),
  retry_at timestamptz,
  PRIMARY KEY (owner_id, id)
);
CREATE UNIQUE INDEX one_active_email_run ON panam.email_import_runs(owner_id) WHERE finished_at IS NULL;
CREATE INDEX email_run_history ON panam.email_import_runs(owner_id, started_at DESC, id DESC);

CREATE TABLE panam.email_import_tasks (
  owner_id uuid NOT NULL,
  run_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  rule_version uuid NOT NULL,
  sender text NOT NULL,
  subject_contains text NOT NULL,
  kind text NOT NULL,
  target_id panam.entity_id,
  range_start timestamptz NOT NULL,
  range_end timestamptz NOT NULL,
  page_token text,
  next_page_token text,
  remaining_ids text[],
  done boolean NOT NULL DEFAULT false,
  PRIMARY KEY (owner_id, run_id, rule_id),
  FOREIGN KEY (owner_id, run_id) REFERENCES panam.email_import_runs(owner_id, id) ON DELETE CASCADE
);

CREATE TABLE panam.email_import_messages (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  gmail_id text NOT NULL,
  sender text NOT NULL,
  subject text NOT NULL,
  received_at timestamptz NOT NULL,
  body text,
  body_format text CHECK (body_format IN ('plain', 'html')),
  content_omitted boolean NOT NULL DEFAULT false,
  omitted_attachments integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'staged' CHECK (status = 'staged'),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, gmail_id)
);

CREATE TABLE panam.email_import_attachments (
  owner_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL,
  gmail_part_id text NOT NULL,
  gmail_attachment_id text,
  filename text NOT NULL,
  sha256 text NOT NULL,
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 4194304),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, message_id, gmail_part_id),
  FOREIGN KEY (owner_id, message_id) REFERENCES panam.email_import_messages(owner_id, id)
);

CREATE TABLE panam.email_import_matches (
  owner_id uuid NOT NULL,
  run_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  message_id uuid NOT NULL,
  newly_staged boolean NOT NULL,
  PRIMARY KEY (owner_id, run_id, rule_id, message_id),
  FOREIGN KEY (owner_id, run_id, rule_id) REFERENCES panam.email_import_tasks(owner_id, run_id, rule_id),
  FOREIGN KEY (owner_id, message_id) REFERENCES panam.email_import_messages(owner_id, id)
);
CREATE INDEX email_run_matches ON panam.email_import_matches(owner_id, run_id, message_id);

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['email_import_rules', 'email_import_runs', 'email_import_tasks',
    'email_import_messages', 'email_import_attachments', 'email_import_matches']
  LOOP
    EXECUTE format('ALTER TABLE panam.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE panam.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format(
      'CREATE POLICY owner_only ON panam.%I TO panam_app
       USING (owner_id = nullif(current_setting(''panam.owner_id'', true), '''')::uuid)
       WITH CHECK (owner_id = nullif(current_setting(''panam.owner_id'', true), '''')::uuid)',
      relation
    );
    EXECUTE format('GRANT SELECT, INSERT ON panam.%I TO panam_app', relation);
  END LOOP;
END $$;

GRANT UPDATE, DELETE ON panam.email_import_rules TO panam_app;
GRANT UPDATE ON panam.email_import_runs, panam.email_import_tasks TO panam_app;

CREATE TABLE panam.objects (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  object_key text NOT NULL UNIQUE CHECK (object_key LIKE owner_id::text || '/%'),
  sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
  byte_length bigint NOT NULL CHECK (byte_length > 0),
  mime_type text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('artwork', 'source_document')),
  status text NOT NULL CHECK (status IN ('pending', 'ready', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id)
);
CREATE TABLE panam.account_artwork (
  owner_id uuid NOT NULL,
  account_id panam.entity_id NOT NULL,
  role text NOT NULL CHECK (role IN ('logo', 'card')),
  object_id uuid NOT NULL,
  PRIMARY KEY (owner_id, account_id, role),
  FOREIGN KEY (owner_id, account_id) REFERENCES panam.accounts(owner_id, id),
  FOREIGN KEY (owner_id, object_id) REFERENCES panam.objects(owner_id, id)
);
CREATE TABLE panam.upi_logos (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  app_key text NOT NULL,
  object_id uuid NOT NULL,
  PRIMARY KEY (owner_id, app_key),
  FOREIGN KEY (owner_id, object_id) REFERENCES panam.objects(owner_id, id)
);
CREATE TABLE panam.integrations (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('gmail', 'drive', 'upstox')),
  subject text NOT NULL,
  scopes text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('connected', 'reauthorization_required', 'disconnected')),
  cursor text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, provider)
);
CREATE TABLE panam.vault_secrets (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  integration_id uuid,
  purpose text NOT NULL CHECK (purpose IN ('google_refresh', 'statement_password')),
  key_id text NOT NULL,
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  tag bytea NOT NULL CHECK (octet_length(tag) = 16),
  ciphertext bytea NOT NULL,
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, integration_id, purpose),
  FOREIGN KEY (owner_id, integration_id) REFERENCES panam.integrations(owner_id, id),
  CHECK (purpose <> 'google_refresh' OR integration_id IS NOT NULL)
);
CREATE TABLE panam.fetch_rules (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('email', 'statement', 'demat')),
  sender text NOT NULL,
  subject_match text,
  account_id panam.entity_id,
  investment_id panam.entity_id,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, account_id) REFERENCES panam.accounts(owner_id, id),
  FOREIGN KEY (owner_id, investment_id) REFERENCES panam.investments(owner_id, id)
);
CREATE TABLE panam.fetch_runs (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL,
  status text NOT NULL,
  checkpoints jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, integration_id) REFERENCES panam.integrations(owner_id, id)
);
CREATE TABLE panam.source_documents (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL,
  provider_document_id text NOT NULL,
  provider_attachment_id text NOT NULL DEFAULT '',
  object_id uuid,
  sha256 bytea CHECK (octet_length(sha256) = 32),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, integration_id, provider_document_id, provider_attachment_id),
  FOREIGN KEY (owner_id, integration_id) REFERENCES panam.integrations(owner_id, id),
  FOREIGN KEY (owner_id, object_id) REFERENCES panam.objects(owner_id, id)
);
CREATE TABLE panam.import_batches (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  fetch_run_id uuid,
  kind text NOT NULL CHECK (kind IN ('email', 'statement', 'demat')),
  status text NOT NULL CHECK (status IN ('fetching', 'review', 'done', 'failed', 'expired')),
  created_at_ms panam.safe_integer NOT NULL,
  source_label text NOT NULL,
  error text,
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, fetch_run_id) REFERENCES panam.fetch_runs(owner_id, id)
);
CREATE TABLE panam.import_candidates (
  owner_id uuid NOT NULL,
  id panam.entity_id NOT NULL,
  batch_id panam.entity_id NOT NULL,
  kind text NOT NULL CHECK (kind IN ('transaction', 'statementLine', 'holding')),
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'edited')),
  fingerprint text NOT NULL,
  payload jsonb NOT NULL,
  payload_version integer NOT NULL DEFAULT 1,
  created_at_ms panam.safe_integer NOT NULL,
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, batch_id) REFERENCES panam.import_batches(owner_id, id)
);
CREATE INDEX ON panam.import_candidates(owner_id, batch_id, status);
CREATE INDEX ON panam.import_candidates(owner_id, fingerprint);
CREATE TABLE panam.import_provenance (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL,
  candidate_id panam.entity_id NOT NULL,
  source_locator text NOT NULL,
  parser_version text NOT NULL,
  evidence jsonb NOT NULL,
  transaction_id panam.entity_id,
  investment_id panam.entity_id,
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, document_id, source_locator, parser_version),
  FOREIGN KEY (owner_id, document_id) REFERENCES panam.source_documents(owner_id, id),
  FOREIGN KEY (owner_id, candidate_id) REFERENCES panam.import_candidates(owner_id, id),
  FOREIGN KEY (owner_id, transaction_id) REFERENCES panam.transactions(owner_id, id),
  FOREIGN KEY (owner_id, investment_id) REFERENCES panam.investments(owner_id, id)
);
CREATE TABLE panam.job_runs (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  last_run_at_ms panam.safe_integer,
  last_run_local_date date,
  last_result text NOT NULL CHECK (last_result IN ('ok', 'error', 'skipped')),
  error text,
  lease_until timestamptz,
  PRIMARY KEY (owner_id, id)
);
CREATE TABLE panam.devices (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  acknowledged_sequence bigint NOT NULL DEFAULT 0,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id)
);
CREATE TABLE panam.owner_sync_state (
  owner_id uuid PRIMARY KEY REFERENCES panam.owners(id),
  epoch uuid NOT NULL DEFAULT gen_random_uuid(),
  sequence bigint NOT NULL DEFAULT 0 CHECK (sequence >= 0)
);
CREATE TABLE panam.sync_changes (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  sequence bigint NOT NULL CHECK (sequence > 0),
  changes jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, sequence)
);
CREATE TABLE panam.command_receipts (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL,
  request_sha256 bytea NOT NULL CHECK (octet_length(request_sha256) = 32),
  sequence bigint NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (owner_id, id)
);
CREATE TABLE panam.migration_runs (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id uuid NOT NULL,
  payload_sha256 bytea NOT NULL CHECK (octet_length(payload_sha256) = 32),
  status text NOT NULL,
  manifest jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, payload_sha256)
);

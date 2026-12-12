GRANT SELECT (owner_id) ON panam.identity_audit TO panam_auth;
CREATE INDEX ON panam.identity_audit(owner_id);

ALTER TABLE panam.google_oauth_states
  DROP CONSTRAINT google_oauth_states_purpose_check,
  ADD CONSTRAINT google_oauth_states_purpose_check CHECK (purpose IN ('link', 'gmail', 'recovery')),
  ADD COLUMN recovery_owner_id uuid REFERENCES panam.owners(id),
  ADD COLUMN recovery_subject text,
  ADD COLUMN recovery_browser_digest bytea,
  ADD COLUMN recovery_verified boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT google_recovery_binding CHECK (
    (purpose = 'recovery' AND recovery_owner_id IS NOT NULL
      AND recovery_subject IS NOT NULL AND recovery_browser_digest IS NOT NULL)
    OR (purpose <> 'recovery' AND recovery_owner_id IS NULL
      AND recovery_subject IS NULL AND recovery_browser_digest IS NULL AND NOT recovery_verified)
  );

CREATE UNIQUE INDEX ON panam.google_oauth_states(recovery_owner_id) WHERE purpose = 'recovery';

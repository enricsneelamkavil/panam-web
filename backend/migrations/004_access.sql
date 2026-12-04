-- Login roles inherit exactly one of these groups. The migrator owns schemas.
CREATE ROLE panam_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE panam_auth NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE panam_vault NOLOGIN NOSUPERUSER NOBYPASSRLS;

REVOKE ALL ON SCHEMA panam FROM PUBLIC;
GRANT USAGE ON SCHEMA panam TO panam_app, panam_auth, panam_vault;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public."user", public.session, public.account, public.verification TO panam_auth;
GRANT SELECT, INSERT ON panam.owners TO panam_auth;
GRANT SELECT, INSERT, UPDATE ON panam.owner_identities TO panam_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON panam.guest_recovery, panam.google_oauth_states TO panam_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON panam.auth_rate_limits TO panam_auth;
GRANT INSERT ON panam.identity_audit TO panam_auth;
GRANT SELECT ON panam.objects TO panam_app;
GRANT SELECT, INSERT, UPDATE ON panam.integrations, panam.vault_secrets TO panam_vault;

ALTER TABLE panam.owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE panam.owners FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_bootstrap ON panam.owners FOR ALL TO panam_auth USING (true) WITH CHECK (true);

DO $$
DECLARE relation text;
BEGIN
  -- Identity lookups and recovery must work before an owner is known. The
  -- identity role has no ledger, object, integration or vault privileges.
  FOREACH relation IN ARRAY ARRAY['owner_identities', 'guest_recovery', 'identity_audit'] LOOP
    EXECUTE format('ALTER TABLE panam.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE panam.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY identity_only ON panam.%I TO panam_auth USING (true) WITH CHECK (true)', relation);
  END LOOP;

  FOR relation IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'panam' AND column_name = 'owner_id'
      AND table_name NOT IN ('owner_identities', 'guest_recovery', 'identity_audit')
  LOOP
    EXECUTE format('ALTER TABLE panam.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE panam.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format(
      'CREATE POLICY owner_only ON panam.%I TO panam_app, panam_vault
       USING (owner_id = nullif(current_setting(''panam.owner_id'', true), '''')::uuid)
       WITH CHECK (owner_id = nullif(current_setting(''panam.owner_id'', true), '''')::uuid)',
      relation
    );
  END LOOP;
END
$$;

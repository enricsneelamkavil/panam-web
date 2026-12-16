-- Add integrity constraints without changing migration 031's recorded checksum.
ALTER TABLE panam.accounts
  ADD CONSTRAINT accounts_credit_limit_group_card_check
    CHECK (credit_limit_group_id IS NULL OR (type = 'creditCard' AND deleted_at_ms IS NULL)),
  ALTER CONSTRAINT accounts_credit_limit_group_fk DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE panam.credit_limit_groups
  ADD CONSTRAINT credit_limit_groups_active_check CHECK (deleted_at_ms IS NULL);

-- Group and member rows may change in either order. Validate the final
-- transaction state under the workspace command's existing owner lock.
CREATE FUNCTION panam.require_credit_limit_group_member()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  group_id text;
  workspace_owner uuid;
BEGIN
  IF TG_TABLE_NAME = 'credit_limit_groups' THEN
    group_id := NEW.id;
    workspace_owner := NEW.owner_id;
  ELSE
    -- The FK covers the destination. Only removal can empty the source.
    group_id := OLD.credit_limit_group_id;
    workspace_owner := OLD.owner_id;
  END IF;
  IF group_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM panam.credit_limit_groups
      WHERE owner_id = workspace_owner AND id = group_id)
    AND NOT EXISTS (SELECT 1 FROM panam.accounts
      WHERE owner_id = workspace_owner AND credit_limit_group_id = group_id)
  THEN
    RAISE EXCEPTION 'A shared credit-limit group must have a member'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER credit_limit_group_member_required
  AFTER INSERT OR UPDATE ON panam.credit_limit_groups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION panam.require_credit_limit_group_member();

CREATE CONSTRAINT TRIGGER credit_limit_group_member_removed
  AFTER UPDATE ON panam.accounts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.credit_limit_group_id IS DISTINCT FROM NEW.credit_limit_group_id)
  EXECUTE FUNCTION panam.require_credit_limit_group_member();

CREATE CONSTRAINT TRIGGER credit_limit_group_member_deleted
  AFTER DELETE ON panam.accounts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.credit_limit_group_id IS NOT NULL)
  EXECUTE FUNCTION panam.require_credit_limit_group_member();

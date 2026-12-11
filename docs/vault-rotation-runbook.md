# S4 vault rotation runbook

S3 implements and tests the batch tool on disposable PostgreSQL. The checked-in command accepts a direct loopback URL for an isolated database only. Hosted execution, changing keyring configuration, and retiring keys are separate S4 operations. The tool creates no route or startup task and requires no database migration.

## Credential scope

| Store | Encryption identity |
| --- | --- |
| `panam.vault_secrets`, `google_refresh` | AES-256-GCM authenticates owner ID, integration ID, vault row ID, purpose and key ID. Gmail OAuth refresh can already lazily rewrite an old envelope after a successful provider refresh. |
| `panam.statement_passwords` | AES-256-GCM authenticates the owner and the existing account, rule and institution scope. Statement and investment PDF passwords share this store. Existing scope encoding and password read behavior are preserved. |

The database reserves a `statement_password` purpose in `vault_secrets`, with no matching writer or readable format on this branch. Any such row is reported as unsupported and blocks retirement. Guest recovery digests and PDF unlock proofs are not ciphertext. Guest recovery uses its separate HMAC configuration. PDF unlock proofs are short-lived and use the active vault key for signing and verification. Session/OAuth state, client-side secrets and provider-side OAuth tokens are outside this credential rewrite.

## Introduce the new active key

1. Confirm the authorized environment, restore point, operator access and recovery procedure. Retain the old key securely with the prior recovery material. Keep existing containment and Gmail restrictions in force.
2. Add a distinct new key under a unique ID in `VAULT_KEYS_JSON` while keeping the previous key material and IDs. Ensure readers have the complete keyring before any writer switches.
3. Set `VAULT_ACTIVE_KEY_ID` to the new ID and verify every writer and background process uses it. Retire old writer instances before verification so they cannot reintroduce old envelopes. Preserve the old key until the final retirement checks pass. A proof signed before the active-key change may need a fresh PDF unlock before saving a password.

## Inventory and apply

Use a direct, dedicated operator connection with visibility across both credential tables and UPDATE permission on the four envelope columns for apply. Ordinary runtime roles retain their owner-scoped row-level security. The batch fails when RLS would filter the inventory. Keep the URL and keyring in the operator secret environment and out of command arguments and captured logs. Set `PANAM_VAULT_ROTATION_DATABASE_URL`, `VAULT_KEYS_JSON` and `VAULT_ACTIVE_KEY_ID` for the authorized disposable local rehearsal.

```sh
node backend/rotate-vault.mjs --limit 25
node backend/rotate-vault.mjs --apply --limit 25
node backend/rotate-vault.mjs --apply --limit 25 --cursor '<nextCursor from the last committed apply batch>'
```

- Inventory is the default and runs read-only. It authenticates every envelope in the page, including rows already on the active key. It reports aggregate counts by stored key ID and credential type. Process every page using its `nextCursor` until it is null, with the same mode and active key. Start apply from the beginning using a fresh cursor chain.
- Apply has a hard cap of 100 rows per invocation. It locks each selected row and updates only the key ID, nonce, tag and ciphertext in one transaction. An already-active row is authenticated without a rewrite. The cursor identifies the last processed row and is returned only after commit. Treat it as private operational metadata.
- Exit code 0 indicates the page has no blockers. Exit code 2 indicates a completed page with retirement blockers. Inventory counts readable old rows as blockers pending migration. Unknown keys, malformed envelopes, failed authentication and unsupported purposes block retirement in both modes. These rows remain stored. Exit code 1 returns no new cursor and keeps the last confirmed checkpoint in effect. A full page can require an extra terminal request.

## Verify, recover and retire

- After applying all pages, start a fresh inventory from the beginning. Require zero accumulated retirement blockers, no old key IDs in either store, and successful authentication of all active envelopes. Confirm both credential paths work with the active key, then repeat inventory on the same quiescent writer set using only the keys that would remain. This verification does not change the running application keyring.
- Delay retirement while any writer can still use the old key, while an inventory page is missing or failed, or while an envelope is unknown, malformed, unauthenticatable or unsupported. Retain separate instructions for restoring backups whose ciphertext still needs it.
- A lock timeout, error or interruption rolls back the page, or leaves it committed if the interruption came after commit. Retry from the last saved cursor with the same active key. Already-rotated rows are safe to revisit. If a cursor is lost, restart the pass from the beginning. Keep both keys available and investigate unreadable rows using the relevant owner-bound replacement or recovery procedure. Continue with the new active key after remediation, then run the full verification again.
- Retiring an encryption key does not revoke a potentially compromised Google OAuth refresh token. Provider-side token revocation and re-consent require separate authorization and planning. Re-encryption preserves the token value by design.

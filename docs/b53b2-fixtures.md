# B5.3b.2 — Hosted Synthetic Acceptance Fixture Setup

**Test infrastructure, not product feature.** Isolated only: project `snowy-water-81475825`, branch `br-icy-star-biwr5ffz`, database `panam_b1_dev`, function `panamb2`, bucket `panam-private`. **No production; no real Gmail; no real documents; no investment; no FP-1.2; no vault key rotation; no provider orphan deletion; no schema migration; no public seeding endpoint; no authentication bypass; no fabricated Google identity/OAuth/session; no weakened financial-import authorization; no secrets printed; `PANAM_GMAIL_VERIFICATION=locked`.** Local commit records this; no git push. No unnecessary deployment.

## Synthetic owner
- Real `POST /api/auth/sign-in/anonymous` on isolated DB creates a **synthetic** owner (not fabricated); verify `panam.owners`. `--owner <uuid>`. Separate synthetic owner for cross-user isolation. (Our test owner used here + **signed out** + temp bypass revoked.)
- **Existing dedicated synthetic Google-linked owner:** `panam_b1_dev` has `public.account` `providerId='google'` rows on synthetic owners (`0` real access tokens; no production), but **no guaranteed dedicated reusable synthetic Google-linked owner with an active authenticated session**, and **no fabrication**. `financialImport` requires **non-guest** + `linkedSubject` (exactly one `public.account` `providerId='google'` for `userId`) + correct `x-panam-workspace-owner`.
- **Manual Google steps (real Google + owner consent; not run; pause `financialImport` portion):**
  1. Create a **synthetic** Google account (not a real person's), no real financial mail.
  2. On isolated preview, sign in `POST /api/auth/sign-in/social`, then **Link Google from profile** `POST /api/google/link`, complete Google consent for callbacks `https://panam-b2-preview-fundesigns-projects.vercel.app/api/auth/callback/google` + `/api/integrations/google/callback` (Google Cloud External/Testing + synthetic test user; `openid email profile`; **no `gmail.readonly` live** — `PANAM_GMAIL_VERIFICATION=locked` blocks live Gmail).
  3. Verify `linkedSubject` (one google account), non-guest, then seed staged emails (below). **No Gmail fetch.**
- Registering `gmail.readonly`, any Google OAuth client/secret creation, and callback registration are **manual owner** (not run; not stored). 

## Synthetic workspace (exact paise; integer; no floats)
Reuse the existing **hosted-verified historical ignored** `.vercel/b2-hosted-sync.mjs` helper (`POST /api/workspace/migration`, `validateWorkspace`, `payloadSchema`); it is a git-ignored deployment artifact, not a tracked repository deliverable, and is not reimplemented here. Existing **cloud workspace + synthetic bank** required before `approve` (`approveLine` `receipt` + `panam.accounts` bank/creditCard + `panam.categories`).
- bank `b53b2-bank` type `bank` balanceMinor **100000** (₹1000.00).
- creditCard `b53b2-card` type `creditCard` balanceMinor **25000** (₹250.00 **debt; inverted positive=debt**).
- categories `b53b2-food` (expense), `b53b2-salary` (income).
- existing manual `b53b2-manual-1` expense **25000** paise bank→food → bank **75000**.
- duplicate / ambiguous / stale / discrepancy sources; **no silent overwrite; no balance adjustment; no duplicate ledger**; explicit linking; repeated approval idempotent.
- **Use existing financial APIs** for accounts/categories/transactions/cloud workspace; **not** raw-SQL approved ledger. See `scripts/b53b2-fixture-manifest.json`.

## Synthetic financial-import fixtures
Staged synthetic emails (bank debit/credit; card purchase/refund; duplicate; ambiguous; overlapping; **specialized card-payment / transfer / EMI** — *not* plain expense; safeguards), `kind transaction|statement`, synthetic `@example.invalid` sender, synthetic `gmail_id`, `received_at`, body. **Synthetic PDFs** (no real documents): `e2e/fixtures/panam-b31-q7k4m2.pdf` unencrypted; synthetic encrypted PDFs generated at runtime (`backend/unlock-proofs.test.ts` `encryptedPdf`, synthetic password; **not committed; never printed**); bank + credit-card; **shared attachment**; malformed; statement balance discrepancy. Source sha256 integrity. **No Gmail fetch.** Encrypted saved-password AES-GCM; `unlockToken` not printed. Synthetic-only.

## Controlled fixture seeding — test-only operator script
`scripts/seed-b53b2-synthetic.mjs`. **NOT a public endpoint; NOT a prod flag; NOT an auth bypass; NOT a schema migration.**
- Seeds **only** `panam.email_import_rules|runs|tasks|messages|attachments|matches`. **No approved ledger raw SQL** (no `panam.transactions`/`panam.accounts`); **no Google/OAuth/session fabrication**; `linkedSubject` still enforced. `PANAM_GMAIL_VERIFICATION=locked`.
- **Target lock:** `PANAM_B53B2_ALLOW_ISOLATED=1`; project `snowy-water-81475825` (`PANAM_B53B2_TARGET_PROJECT`); db `panam_b1_dev`; operator `panam_b1_dev_owner`; direct non-pooled `*.neon.tech`; **reject production/unknown/pooled**; verify `current_database`+`current_user`+owner **before** mutation; explicit `--owner <uuid>`. 
- Unique `b53b2-<tag>-`; **idempotent**; preserve unrelated; **dry-run**; **fixture-specific cleanup**. No secrets printed; sanitized errors. Runtime credentials/vault keys untouched.
```sh
# dry-run
PANAM_B53B2_ALLOW_ISOLATED=1 PANAM_B1_DATABASE=panam_b1_dev \
  node --env-file=backend/.env.b22-isolated scripts/seed-b53b2-synthetic.mjs --owner <uuid> --tag demo --dry-run
# seed
PANAM_B53B2_ALLOW_ISOLATED=1 PANAM_B1_DATABASE=panam_b1_dev \
  node --env-file=backend/.env.b22-isolated scripts/seed-b53b2-synthetic.mjs --owner <uuid> --tag demo
# fixture-specific cleanup (only own b53b2 rows)
PANAM_B53B2_ALLOW_ISOLATED=1 PANAM_B1_DATABASE=panam_b1_dev \
  node --env-file=backend/.env.b22-isolated scripts/seed-b53b2-synthetic.mjs --owner <uuid> --tag demo --cleanup
```

## Verification (not full acceptance rerun)
Script prints verify: `messages`, `matches_with_task`, `attachments`, `attachments_linked`, `cross_owner_leak=0`, `preserved_ledger_counts`, sha256 prefix, `preserve_unrelated`. Confirm: ownership; task↔match relationships; source sha256; initial paise balances; **authenticated hosted** visibility (`GET /api/workspace`, `GET /api/sync/pull`, `GET /api/financial-imports/reviews` `linkedSubject`, `x-panam-workspace-owner`); **cross-owner denied** (401/403/404/409); `PANAM_GMAIL_VERIFICATION=locked`; protection `all_except_custom_domains`; `protectionBypassCount=0`. **`financialImport` reviews hosted need synthetic Google-linked owner (manual above).** Stop; no full B5.3b suite.

## Fixture manifest
`scripts/b53b2-fixture-manifest.json`. No secrets.

## Remaining blockers
Synthetic Google-linked synthetic owner (real Google + owner consent; not fabricated); no hosted `email_import_*` seeding without operator script; downstream hosted `approve`/reconciliation acceptance not run here; B5.3c provider-level; etc. See `docs/14-known-issues.md`.


## B5.3b.2c — adapted to actual verified synthetic workspace (supersedes B53B2 names/openings)
Owner `f288c378-a6cb-4045-8280-f69cd1b39aa4` confirms **all synthetic** + authorizes actual baseline. **No rename/replace/recreate/delete.** 
- **Committed cloud workspace** `migration_runs initial_committed`. 
- **Actual verified baseline (integer paise):** `Bank` bank `32ecf7c3-223b-4102-b7d5-8b1c87afae49` **1202300**; `Card` creditCard `4c07c989-4bb5-425e-81d8-f57019129247` **23300** debt; **21 preset categories** (no expense/income `type`; any owner id; example `00a8a32e-f990-4df9-98ac-92e935183fb3`); **3 existing transactions**. 
- **`b53b2-bank`/`b53b2-card`/`b53b2-food`/`b53b2-salary` names + `100000→75000`/`25000`/`25000-manual` SUPERSEDED.** 
- **Recalculated expected (seeding `panam.email_import_*` does NOT change ledger):** after seeding bank **1202300**, card **23300**, no additional approved txn, no balance adjustment; `email_import_tasks.target_id`→verified `--account`. 
- **Duplicate target:** actual `0f371534-01fe-4aad-86cf-f235215cd841` expense **11200** bank `32ecf7c3…` `2026-12-06`; synthetic `duplicate` email matches. 
- `scripts/seed-b53b2-synthetic.mjs` **does NOT assume predefined account/category IDs**; optional `--account/--card/--category` **read-only verify owner-scoped** + set `email_import` `target_id`; no ledger mutation. **`--tag b53b2a`.** Retain. 
- `scripts/b53b2-fixture-manifest.json`.

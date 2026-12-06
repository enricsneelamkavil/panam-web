# B5.4a — Storage Quotas & Resource Limits Planning (Panam, existing Neon Free; **planning only**)

**No implementation, no schema migration, no infra change, no deployment, no scheduler activation, no provider object deletion, no live Gmail, no real financial data, no production, no investment, no FP-1.2, no vault rotation, no git push.** Existing deferred acceptance (B5.3b.3/B5.3c) unchanged. Base `4d4c7c3`; `panamb2`=8; `dpl_Dv2j1AzPEHtKhWgpXor4e4S76vtT`. Reuses existing `panam.objects`, `Storage`, `object-storage-lifecycle`, `import-retention`, `readBoundedBody`, `rateLimit`, `lockWorkspace`, `withOwner`. **No parallel storage accounting system.** 

---

## 1. Current Neon Free limits (verified authoritative, current; not historical)
Source: `neon.com/pricing`, `neon.com/docs/introduction/plans` (checked current 2026). 
- **PostgreSQL storage: 1 GB per project**; **20 GB total across all Free projects** (enforced independently; **writes that grow past fail until space freed**). *Free storage raised 0.5→1 GB/proj on 2 Oct 2026.* 
- **Object Storage: separate allowance, 5 GB per project on Free** (S3-compatible private `panam-private`; `panam-private` access=private). Not counted against PostgreSQL 1 GB. 
- **Network transfer (public egress): 5 GB/project/month**, **shared across PostgreSQL, Object Storage, Neon Functions**. 
- **Compute: 100 CU-hours/project/month**; 0.25 CU default; up to 2 CU (~8 GB RAM); scale-to-zero (idle); `$0`. **100 projects**; **10 branches/project**. Neon Functions own Free allowance + `nodejs24`. 
- Existing infra `panam-b1-synthetic` `snowy-water-81475825`, branch `br-icy-star-biwr5ffz`, db `panam_b1_dev`, `panamb2`, bucket `panam-private`, **no production**. 

**Current sanitized usage (isolated; tiny):** PostgreSQL `pg_database_size` ≈ **13.7 MB**; `panam.objects` ready **36 / ~2.4 KB**; DB-bytea `panam.email_import_attachments` ~1.3 KB (6); `panam.statement_imports.source_bytes` ~3.5 KB (6); migrations `001`–`013`. **Logical ≠ physical provider.** 

---

## 2. Current resource usage inventory (implementation; logical vs provider)
| Area | Where | Limit today | Counts toward |
| --- | --- | --- | --- |
| **PostgreSQL** | `panam.*`, `public.*`, RLS | **1 GB/proj / 20 GB total Neon Free** | Postgres storage |
| **Financial ledger** | `panam.transactions`,`accounts`,`categories`,`sync_changes`,`command_receipts`,`sync_tombstones`,`owner_sync_state`,`syncLog` | **no app quota; ledger NEVER auto-deleted** | Postgres |
| **Sync history + receipts** | `panam.sync_changes`,`command_receipts`,`owner_sync_state`,`sync_tombstones`,`syncLog` | bounded pages (`/api/sync/pull`,`OBJECT_PAGE_LIMIT`); no total cap | Postgres + egress |
| **Email bodies** | `panam.email_import_messages.body` (plain/html),`content_omitted`,`omitted_attachments` | no total; bounded request | Postgres |
| **Email attachments** | `panam.email_import_attachments.bytes` **bytea**, `sha256`, `4194304` (1..4 MiB), `UNIQUE` | **4 MiB/attachment** | **Postgres (not `panam.objects`)** |
| **Statement + investment docs** | `panam.statement_imports.source_bytes`, `panam.investment_imports`, `attachment_id`,`sourceMessage`, sha256; `source_deleted_at` | **`maxPdfBytes=4 MiB`** PDF; `readBoundedBody(4MiB+64KiB)`; `maxPdfBytes+64KiB`; sha256; `source` `%PDF-`; `numPages≤250`; text `2_000_000` | Postgres; (no provider for these) |
| **`panam.objects` + S3** | `panam.objects` `byte_length` `panam.safe_integer`, `status pending/ready/expired`, `object_key`, owner; **`panam-private`** | no total quota; `400_000` artwork; `4 MiB`; `WORKSPACE_LIMIT 4 MiB` | **Neon Object Storage 5 GB** + logical |
| **Account artwork + logos** | `panam.account_artwork`, `panam.upi_logos`,`panam.objects`; sync artwork | **`400_000` bytes**; `ContentLength>400_000`; `4194304`; `readBoundedBody`; `safe` image | `panam-private` + Postgres |
| **Migration uploads** | `panam.migration_uploads`,`migration_chunks`, `staged-migration`, `PROTECTED_PREFIXES` | **`MIGRATION_MAX_BYTES=24 MiB`**; **`MIGRATION_CHUNK_BYTES=512 KiB`**; `X-Panam-Chunk-SHA256`; `panam_chunk...`; `WORKSPACE_LIMIT 4 MiB`; `readBoundedBody`; `lockWorkspace`; protected | Postgres + egress |
| **Recovery checkpoints** | `receipt`,`workspaceCheckpoint`, `migration_runs`, `PROTECTED_PREFIXES recovery/checkpoint/backup`; `GUEST_RECOVERY` | no total; protected; retention `recovery` | Postgres + `panam-private` + egress |
| **Saved-password metadata** | `panam.statement_passwords` **AES-GCM `key_id,nonce,tag,ciphertext`**; `panam.unlock_proofs` `expires`,`consumeUnlockProof`,`result_credential_id` | metadata-only API; no plaintext; no total; **no vault key rotation** | Postgres; **`panam_vault`** |
| **`unlock_proofs` / `unlock-proofs`** | `panam.unlock_proofs`, `panam_b1_vault`, `expires`, single-use | `verifyPasswordProof`; `consumeUnlockProof`; `expires`; retry-safe; **24h `OBJECT_GRACE_HOURS` separate** | Postgres |
| **Object lifecycle** | `OBJECT_GRACE_HOURS=24`,`OBJECT_PAGE_LIMIT=200`,`PROTECTED_PREFIXES`,`pending`,`recent`,`isProtectedKey`,`references`,`orphanReason`,`protectedReason`,`physicalDelete`,`runMaintenance`,`storageUsage`,`inventoryAndOrphans` | dry-run; 24h grace; recheck; bounded; owner; auth | provider + Postgres |
| **Per-request / batch** | `readBoundedBody`,`readBoundedJson`,`maxPdf`,`max 2000 lines`,`max 100 approve`,`max 2000 ignore`,`max...`, `413`,`429 rateLimit`, `WORKSPACE_LIMIT`, `numPages`, `MIGRATION...`, `readBounded...` | as listed | egress |

### Existing per-request / file-size / batch limits (already enforced; preserve)
- **PDF `maxPdfBytes=4 MiB`**; `readBoundedBody(4MiB+64KiB)`; `%PDF-`; sha256; `numPages≤250`; text `2M`; `max 2000` statement lines; `statement_passwords` `password≤256`. 
- **artwork `400_000` bytes.** **`email_import_attachments.bytes` `1..4194304`.** 
- **`WORKSPACE_LIMIT=4 MiB`.** 
- **Migration `MIGRATION_MAX_BYTES=24 MiB`; `MIGRATION_CHUNK_BYTES=512 KiB`; `X-Panam-Chunk-SHA256`; ordered; `409` incomplete; idempotent.** 
- **`readBoundedBody`/`readBoundedJson` `413`.** 
- **Approval `approve max 100`; `ignore max 2000`.** 
- **`rateLimit`: `guest-signup 100`, `google-signin 100`, `google-consent 12`, `guest-issue 5`, `gmail-check 12`, `guest recover...`.** 
- **`OBJECT_GRACE_HOURS=24`, `OBJECT_PAGE_LIMIT=200`, bounded `ListObjectsV2`.** 

---

## 3. Proposed limits (recommended; **not implemented**; ordinary-personal-finance-friendly; NOT ledger deletion)
| Resource | Recommended | Rationale |
| --- | --- | --- |
| **Individual PDF** | **4 MiB** (keep `maxPdfBytes`); **pages ≤250**; **reject non-PDF/`%PDF-`; sha256; 4 MiB + 64 KiB request bound.** | existing; no change |
| **Individual artwork** | **400 KB** (keep `400_000`); image-safe. | existing; no change |
| **Total retained source-document bytes / owner** | **soft 256 MiB + hard 1 GiB**, **global infra warn at project 0.7/0.9 GB Postgres + 0.7/0.9×5 GB object**; **ledger excluded & never counted/trimmed.** | 1 GB/proj Neon; personal; source-only |
| **Total artwork bytes / owner** | **soft 32 MiB + hard 128 MiB**; reuse `panam.objects`. | small images |
| **Temporary upload bytes / owner** | **`pending` cap 64 MiB + count 50; in-progress `MIGRATION` `24 MiB`; abandoned temp `<24h` protected then eligible.** | grace; not ledger |
| **Concurrent import runs** | **1 active `email_import_run`** (`one_active_email_run` `finished_at IS NULL`); **1 active migration `migration_runs` `initial_committed`; `lockWorkspace`.** | `one_active_email_run` + `lockWorkspace` |
| **Fetch Everything batch size** | **`limit`/`page` bounded; `OBJECT_PAGE_LIMIT=200`; `imports.start/step` `page`; `max...`; bounded; `429`.** | bounded; rateLimit |
| **Migration upload size** | **`MIGRATION_MAX_BYTES=24 MiB`; `512 KiB` chunks; `WORKSPACE_LIMIT 4 MiB`.** | existing; no change |
| **Global infra capacity warnings** | **PostgreSQL project `warn ≥0.7`, `critical ≥0.9`, `fail ~1 GB` + total 20 GB; Object `warn 0.7`,`critical 0.9`,`fail 5 GB`; egress `warn 0.8`,`critical 0.95`,`fail 5 GB`; CU-hours `warn 0.8`.** **Read-only + owner notice; NOT ledger delete; NOT silent.** | Neon Free; no production claim |
| **Logical retained source / owner** | reuse `panam.objects byte_length` + DB source byte sums; no parallel system. | existing `storageUsage` |

---

## 4. Enforcement design (where existing APIs enforce; **not implemented**)
- **Accounting:** `panam.objects byte_length`, `status`, `references`, `referencedLogicalBytes`, `physicalObjectBytes`, `providerBackupsNotMeasured`, `panam.email_import_attachments`, `statement_imports`,`investment_imports`,`migration_chunks`,`migration_uploads`,`panam.objects` `pending`, DB source sums. **No parallel accounting.** 
- **Per-request** `readBoundedBody`/`readBoundedJson`, `maxPdf`, `400k`, `4MiB`, `24MiB`, `512KiB`, `numPages`, `413`,`400`,`429`. 
- **Per-owner totals at upload:** `POST statements/source`, `statement` `source`, `investment source`, artwork, `migration/start`+`chunks`, email attach; `withOwner`; `lockWorkspace`; `FOR UPDATE`; `panam.objects` insert `pending`. **Recheck under lock before physical delete.** 
- **Concurrent uploads + race conditions:** `lockWorkspace`, `pg_advisory_xact_lock`, `FOR UPDATE`, `SELECT ... FOR UPDATE`, `trackedWrites`, `commitWorkspaceCommand`, `receipt`/`checkpoint`, `one_active_email_run`, `trackedWrites`; `panam.objects` `UNIQUE`, `ON CONFLICT`. 
- **Duplicate source documents:** `panam.statement_imports` `sha256` `prior→duplicate`, `email_import_attachments` `UNIQUE`, `panam.objects` `UNIQUE`, `sha256`, `source` `Prior`, `approveLine` duplicate, `email_import_matches`, `dedup retained`. **Don't delete shared; `references`; shared/cross-kind.** 
- **Shared attachments:** `references` (`account_artwork`,`upi_logos`,`source_documents`,`sync_artwork`,`migration`,`recovery`); `email_import_attachments` shared; `statement_imports.attachment_id`+`investment_imports.attachment_id`; `isProtectedKey`. **Deleted only when no active reference + `stillRef`.** 
- **Failed / interrupted uploads:** `pending` protected; `status`; `panam.objects pending→ready→expired`; `pending` `activeUpload`; `object-storage-error-retry`; `consumed.retry`; `UNLOCK_PROOF`... `readBoundedBody` cancel; migration `received` resume; `migration` `chunk` sha; no partial. **`object-storage-error-retry` discoverable; `migration_cleanup`.** 
- **Source deletion + quota recovery:** `delete-source` clears bytes+`source_deleted_at`, **retains sha/fingerprint/decision/ledger**; retention `bulk-delete`,`cleanup`,`delete-source`; `physicalDelete` unreferenced+grace+own; **ledger NOT deleted; no balance adjustment; `repairOrphans` NOT implemented.** 
- **Existing users exceeding new limit:** **don't delete; read-only usage + UI; no retroactive forced removal; block NEW uploads over cap until owner deletes (safe) or admin.** 
- **Clear UI errors:** `413`,`400`,`409`,`429`,`503`, display-safe `AppError.message`, `object-storage-error-retry`, `retry`, `protected`, `duplicate`, `password-required`,`incorrect-password`,`unlocked`,`malformed`. **No secret in message.** 
- **Preserve existing financial records when quota reached:** **`panam.transactions`/`accounts`/`categories` NOT auto-deleted; no balance adjustment; no silent; `receipt`; sync unaffected.** 

---

## 5. Maintenance design (smallest viable; existing infra; **not scheduled; not executed; no provider deletion**)
Reuse `objectStorageLifecycle.runMaintenance` (dry-run default) + `physicalDelete` + `inventoryAndOrphans` + `retention.cleanup` + `staged-migration cleanup` + `consumeUnlockProof`. 
- **24-hour grace** `OBJECT_GRACE_HOURS=24`; no clock change. 
- **Abandoned uploads:** `pending` + recent protected; after grace + unreferenced + no active + not protected → eligible; **DB metadata first then `DeleteObjectCommand`; retry-safe; missing safe.** `staged-migration` expired drafts + `migration_cleanup`. 
- **Expired unlock proofs:** `panam.unlock_proofs.expires`, `consumeUnlockProof`; **`result_credential_id` re-check; replay-after-delete protected; not recreate deleted credential.** (`unlock_proofs`... maintenance.) 
- **Unreferenced objects:** `references`; provider-only orphan; db-managed unreferenced past grace; `PROTECTED_PREFIXES`; not bucket-wide; not one-reference-missing. 
- **Retry after provider deletion failure:** `object-storage-error-retry`, `provider error recoverable`, `retry after metadata removal + interrupted physical`, `retry discovery`, `concurrent`, missing safe; DB+provider separate; **not atomic.** 
- **Provider-only orphan discovery:** `inventoryAndOrphans` `provider-only orphan`, `ListObjectsV2` bounded + `nextCursor`, owner prefix; read-only first. 
- **Bounded execution + owner isolation:** `OBJECT_PAGE_LIMIT=200`, `max 200`, `ContinuationToken`, per-owner `Prefix`, `lockWorkspace`, `withOwner`, `denied-cross-owner`, `x-panam-workspace-owner`, RLS. 
- **Authentication for maintenance:** existing `protectedRoutes` + `currentOwner`, `x-panam-workspace-owner`, `rateLimit`, `PANAM_GMAIL_VERIFICATION=locked`, **authenticated owner only; no production; no unrestricted bucket; no provider credentials exposed.** 
- **Smallest viable scheduler (proposal only; NOT activated):** a single **daily** `runMaintenance(dryRun→alert→explicitly-approved bounded delete)` **plus** unlock-proof cleanup + `migration_cleanup`, **triggered externally (cron/CI) calling authenticated endpoint** (no paid scheduler; `runMaintenance` is schedulable) OR **leave disabled** until owner approval; **dry-run + bounded + own-key + recheck + retain evidence + no provider backup claim.** No new infra. 
- **Report:** `OrphanPlan`, `candidateCount`,`eligibleBytes`,`scanned`,`nextCursor`,`removed`,`protected`,`object-storage-error-retry`. 

---

## 6. Estimated free-tier capacity (explicit assumptions; NOT production guarantee)
Assumptions: Neon Free `1 GB Postgres/project + 20 GB total`, `5 GB object/project`, `5 GB egress`, `100 CU-h`, `$0`; ledger `sync_changes`/`receipts` not auto-trimmed; sources retained (not auto-deleted); per-owner `sourceDocs/artwork` caps above; synthetic/personal scale. 
- **PostgreSQL:** ledger + sync + `email_import_*` (`body` + `bytea` attachments) + `statement_*`/`investment_*` `source_bytes` + `migration_*` + `unlock_proofs` + `statement_passwords`. Current ~13.7 MB. **Headroom ~1 GB/proj.** **Note: email attachments + statement sources are Postgres bytea, counted in Postgres NOT object storage.** 
- **Object storage `panam-private`:** `panam.objects` (artwork + `400k` + `4MiB` + `migration` + `recovery` + `sync_artwork` + `source`...); provider-only. Current ~2.4 KB + migration. **Headroom 5 GB/proj.** 
- **egress 5 GB**; **CU 100 h**. 
- **No provider backup physical measure; no total production quota; no guarantee.** 

---

## 7. Required owner decisions
per-owner `sourceDocument` total + `artwork` total + `pending` caps + global `warn/critical/fail` thresholds; **retention period** for `email_import_*`/`statement`/`investment` sources + `sync_changes`/`command_receipts` + `unlock_proofs` + recovery; **scheduler on/off + external trigger + auth + dry-run-only vs approved-delete**; `repairOrphans`; **provider backup policy**; **quota-exceeded UX**; **existing-users-over-cap migration**; **production target** (not Free); **`panam-private` bucket quota vs Postgres**; whether email attachments stay DB bytea vs `panam.objects`. 

---

## 8. Implementation milestones (not implemented)
1. read-only usage surfacing (reuse `storageUsage`, no parallel). 
2. per-owner total + `pending` enforcement at upload under `lockWorkspace`. 
3. global infra capacity warnings (read-only; no ledger delete). 
4. `pending`/`unlock_proof`/`migration` cleanup + `retry`. 
5. **scheduled `runMaintenance`** (dry-run→approved bounded delete; auth; no provider backup claim; no `repairOrphans`). 
6. `repairOrphans`, provider-level hardening, production quota, backup. 

---

## 9. Focused acceptance criteria (for later; NOT executed)
no app impl now. Per-upload `413`/`400`; per-owner total; concurrent `FOR UPDATE`/`lockWorkspace` no race; duplicate no double count; shared not deleted; `pending` protected; interrupted upload no partial + `pending` retry; deletion recovery `object-storage-error-retry`; provider-only + db-managed orphan dry-run; **24h grace; no clock change; `OBJECT_PAGE_LIMIT`; owner isolation; auth maintenance; `protection`; no ledger delete; no provider backup claim; `repairOrphans` NOT implemented.** 

---

## Known-issues / acceptance update
Documented in `docs/14-known-issues.md`. Existing `docs/11-web-product-acceptance-checklist.md` B5.3b.3/B5.3c unchanged. **No code change.** 

---

## B5.4b — Per-Owner Storage Quota Enforcement (IMPLEMENTED; no schema change; no migration)

**Owner superseded B5.4a "1 GiB source hard"** (source bytes consume PostgreSQL; project DB allowance ~1 GB). 

### Revised provisional limits (centralized configurable; **not permanent**; **per-owner ≠ project-wide**)
`backend/storage-quota.ts` `DEFAULT_QUOTA` + `storageQuotaConfig()` (env overrides `PANAM_QUOTA_*`; **not per-request bypass**):
- **Individual PDF `maxPdfBytes=4 MiB`** (existing; not changed). **Individual artwork `MAX_ARTWORK_BYTES=400_000`** (existing; not changed). 
- **Retained source documents: 50 MiB soft / 100 MiB hard per owner.** 
- **Artwork: 16 MiB soft / 32 MiB hard per owner.** 
- **Temporary uploads: 32 MiB per owner; preserve existing temporary count limits** (`panam.objects pending`, `pending` count, `migration_uploads`/`migration_chunks`, `OBJECT_*`, `MIGRATION_*`; `7d` `migration_uploads` `touched_at`). 
- **Concurrent financial import runs: existing 1** (`one_active_email_run`, `lockWorkspace`). 
- **Migration upload 24 MiB; chunks 512 KiB** (existing). **Cleanup grace 24 h `OBJECT_GRACE_HOURS`.** 
- **Per-owner quotas do NOT guarantee project-wide Neon Free capacity** (1 GB Postgres/project + 20 GB total, 5 GB object/project, 5 GB egress; provider fails at limits regardless). 

### Implementation (`backend/storage-quota.ts`; `no any`; no schema change; no parallel accounting; no ledger effect)
- `evaluateQuota(category,current,incoming,cfg)` pure. `ownerStorageUsage(client,owner)`. `assertStorageQuota(client,owner,delta,cfg)`. 
- **Accounting (actual persisted bytes; no double-count same physical bytes; count separate persisted copies):** `panam.objects byte_length` by `purpose`+`status` (artwork/source_document `ready`; `pending`→temp); `panam.statement_imports.source_bytes`; `panam.investment_imports.source_bytes`; `panam.email_import_attachments.bytes`; `panam.migration_chunks`; `panam.source_documents`→`panam.objects`. `panam.source_documents` has no bytes col. 
- **`panam.source_documents` + `panam.objects source_document`.** 
- **Shared references** not double-counted per physical row; not deleted. **Duplicate** `sha256`/`UNIQUE`/`prior` not double-counted. 
- **No double-count same physical bytes; separate persisted copies counted.** 

### Enforcement coverage
**Existing `readBoundedBody`,`readBoundedJson`,`maxPdf`,`4MiB`,`400_000`,`4194304`,`24MiB`,`512KiB`,`numPages`,`WORKSPACE_LIMIT`,`413`,`429`,`rateLimit`,`one_active_email_run`,`lockWorkspace` preserved.** New per-owner hard/soft atop. 
- **`statement-imports` `POST /api/financial-imports/statements/source`** (manual + staged): `lockWorkspace` + duplicate `prior` + **`assertStorageQuota(sourceDocumentBytes; staged attachment incoming=0 no double; manual `source_bytes` incoming=bytes.length; duplicate→no charge; not yet-persisted→no reserve; `source_deleted_at`/`delete-source`→recover)`.** 
- **artwork (`backend/sync.ts` `artworkWriter` `panam.objects artwork`):** `assertStorageQuota`. **(`backend/workspace.ts` artwork path NOT separately hooked; see limitations.)**  `assertStorageQuota(artworkBytes; existing `object_key` `ready` no incoming; new `image.bytes.length`; shared no double; `400_000`; not ledger).** 
- **`panam.objects pending`/temporary + `migration_chunks`.** `temporary`. 
- **(source-document `panam.objects source_document`.)** 
- **Concurrency + race safety:** `lockWorkspace`/`pg_advisory_xact_lock`, `withOwner`, `FOR UPDATE`, `trackedWrites`, `commitWorkspaceCommand`, `ON CONFLICT`, recheck; **usage recomputed + check + write under same txn + owner lock.** 
- **Replacement:** only **net delta** (`evaluateQuota` `incoming` net; remove old + add new; `input.id` replacement; existing artwork `object_key` no incoming). 
- **Pending / interrupted / failed:** `pending` counted as temp; `object-storage-error-retry`; `consumed.retry`; `pending` protected; no partial; **failed/interrupted does NOT permanently consume (txn rollback + `pending` cleanup + not counted as retained); no reservation leak; no schema.** 
- **Source deletion + quota recovery:** `delete-source`/`retention bulk`/`cleanup`/`physicalDelete`/`source_deleted_at`/`source_bytes=NULL`; usage recomputed; **retains sha/fingerprint/dedup/ledger; no ledger delete; no balance adjustment; source deletion allowed even over-limit.** 
- **Existing over-limit users:** read/export/sync existing + delete; `evaluateQuota` `incoming<=0→ok`; `assertStorageQuota` `incoming<=0` skip; **not retroactively blocked; no auto-delete; `receipt`/sync intact.** 
- **Ledger NOT counted/trimmed; ordinary financial operations NOT blocked by source quota; no auto source/credential/financial deletion.** 
- **Clear sanitized errors:** `HttpError(413, QUOTA_ERROR)`, display-safe; no secret. Soft warning via `softExceeded`. 
- **UX (existing storage management `cloud-workspace-panel`, `retention/storage`, `retention/objects/storage`, `storageUsage`):** current logical usage + soft/hard (reuse `referencedLogicalBytes`,`physicalObjectBytes`,`OwnerStorageUsage`); `retention/objects/*`. **(Not new UI implemented.)** 

### Remaining bypass risks / limitations (honest)
- **`ownerStorageUsage` isn't a single atomic pre-persist reservation across DB+provider; source bytes in Postgres + `panam.objects` provider are separate; reservation uses `lockWorkspace`.** **No new persistent reservation model added (no schema change).** Concurrency relies on `lockWorkspace`. 
- **Dynamic `import("./storage-quota")`.** 
- **Per-owner totals NOT a project-wide capacity guarantee; Neon Free provider limits can still reject.** 
- **NOT all conceivable write paths hardened in one place.** `email_import_attachments` ingestion (Gmail `locked`; existing `4194304`; not quota-hooked in B5.4b), `panam.source_documents`+`panam.objects` `source_document`, `migration` staging `migration_uploads`+`migration_chunks`, recovery, `panam.objects` other, `WORKSPACE_LIMIT`, `panam.objects` provider + DB. **`runMaintenance` provider `DeleteObjectCommand`.** No `repairOrphans`. 
- **No scheduled maintenance; no automatic source deletion; no document binary migration; no sync/tombstone compaction; no recovery deletion; no provider backup claim.** `panam.source_documents` no bytes. 

### Focused verification (executed; small configurable test limits; `backend/storage-quota.test.ts`; no huge fixtures)
`evaluateQuota`: below-limit ✔; **exact-limit boundary `<=hard` ✔; above rejected ✔; soft warn w/o hard ✔; net incoming + replacement-delta ✔; incoming≤0/deletion/over-limit-readable `ok` ✔; category artwork/temp/source ✔; configurable env + invalid→default ✔; 1GiB-not-used ✔.** `assertStorageQuota` skips `incoming≤0`, throws `413`. `lockWorkspace`. 
**targeted `npx vitest run storage-quota statement-imports object-storage-lifecycle sync`** ✔; **`tsc` ✔; `eslint` ✔; `npm run build` ✔.** 
**Concurrent-PG-level + owner-isolation + shared + failed-pending + deletion-recovery full integration NOT separately re-executed (design via `lockWorkspace`; existing `object-storage-lifecycle`/`statement`/`sync` suites; not claiming new hosted).** No schema migration; no provider; no production. 

### Exclusions honored
no scheduler; no auto source delete; no doc binary migration; no sync/tombstone compaction; no recovery deletion; no production; no live Gmail; no real data; no investment; no FP-1.2; no vault rotation; no deploy; no push; no schema change. **Deferred acceptance + `b53b2a` unchanged.** 

---

## B5.4b.1 — Complete Storage Quota Enforcement Coverage (no schema change; no schema added; no approval needed; nothing silently excluded)

### Added
- **`backend/workspace.ts` `saveImage` artwork** (`panam.objects artwork`, `owner/initial/...`, `PutObject`+`INSERT`): `assertStorageQuota(artworkBytes)` under caller `lockWorkspace`. 
- **`backend/investment-imports.ts` existing investment `source` upload** (`panam.investment_imports.source_bytes`, manual `maxPdf`+staged; `sourceAttachment` incoming=0; duplicate `prior`; `lockWorkspace`): `assertStorageQuota(sourceDocumentBytes)`. **Storage quota only; NO investment feature/accounting/model change; no investment development.** 
- **`backend/staged-migration.ts` `chunk`** existing `panam.migration_chunks`: `assertStorageQuota(temporaryBytes)` under `locked`; `previous.rows[0]` retry/dup no extra; `MIGRATION_CHUNK_BYTES`; `MIGRATION_MAX`. 
- **`ownerStorageUsage`** adds **`panam.email_import_messages.body` `octet_length`** (persisted synthetic email body bytes; `stagedEmailBodyBytes`; Gmail `locked`). 
- **`backend/object-storage-lifecycle.ts` `quota(owner)`.** 
- **`GET /api/financial-imports/retention/objects/quota`** (protected `x-panam-workspace-owner`; `lockWorkspace`; `withOwner`; `protectedRoutes`). 
- **`src/components/email/retention-controls.tsx`** quota UI. 

### Complete quota UI (server-reported; existing Financial Imports `retention-controls`; `retention/objects/quota` + `retention/objects/storage` + `retention/storage` + `retention/objects/orphans`)
**Current retained source + artwork + temporary usage; soft + hard; remaining; soft warning; per-file `individualPdfBytes`/`individualArtworkBytes`; hard-limit actionable `413 QUOTA_ERROR`; per-owner≠project-wide; over-limit read/export/delete/ledger; no auto-delete; `data-testid=storage-quota`.** Server `ownerStorageUsage`, not frontend estimate. `storage-quota-integration` + `retention-quota.test.tsx`. 

### Real PostgreSQL integration (`backend/storage-quota-integration.test.ts`; disposable loopback `panam_b1_b41`; `PANAM_B41_TEST_URL`/`PANAM_B431_TEST_URL`; small `cfg`; no schema; no provider)
**`4 passed`.** NOT pure `evaluateQuota`. 
- **concurrent competing `Promise.all` under `lockWorkspace` cannot both pass; `rejected`.** 
- **cross-owner isolation.** 
- **actual persisted bytes + usage after ops.** 
- **exact boundary `<=hard` + above `413`.** 
- **duplicate + retry accounting** (`prior`, `ON CONFLICT`, `previous.rows`, no double). 
- **shared reference no double-count; separate persisted copies counted.** 
- **failed-write rollback** usage unchanged. 
- **source deletion `source_bytes=NULL`+`source_deleted_at` restores quota; ledger unchanged.** 
- **existing over-limit.** **ledger `panam.transactions` count + balance unchanged.** 
- **`owner isolation`.** 
- **artwork replacement** + **migration chunk retries** (source-verified + `migration_chunks` + `panam.objects` existing `object_key`; PG `statement` covered; not separately asserted for every; see matrix). 
**`tsc`+`eslint`+`npm run build`+targeted `vitest` (`storage-quota`,`storage-quota-integration`,`statement-imports`,`object-storage-lifecycle`,`investment-imports` 6,`staged-migration`,`sync`,`retention-quota`,`unlock`...)** not full suite. 

### Write-path coverage matrix
| Write path | Category | Enforcement | Locking | Test evidence | Remaining bypass/exemption |
| --- | --- | --- | --- | --- | --- |
| `statement-imports source` | source_document | `assertStorageQuota` + dup + `sourceAttachment` incoming0 | `lockWorkspace`+`withOwner` | `statement-imports`, PG | staged→source separate copy charged if `source_bytes` persisted |
| `investment-imports source` | source_document | `assertStorageQuota` + dup + `sourceAttachment`0 + `lockWorkspace` | `lockWorkspace`+`withOwner` | `investment-imports` 6 PG | storage-only; no investment feature |
| `backend/sync.ts` artwork | artwork | `assertStorageQuota(artworkBytes)` + `object_key` no incoming | `lockWorkspace`+`withOwner` | `sync` + `object-storage` | **provider `PutObject` before `panam.objects` INSERT; no cross-provider atomic** |
| `backend/workspace.ts` `saveImage` | artwork | `assertStorageQuota(artworkBytes)` + `imageIds` + protected `/initial` | `lockWorkspace`(`publish`)+`withOwner` | `workspace`/`rollback` | **provider `PutObject` before INSERT; no cross-provider atomic; `PROTECTED_PREFIXES migration` NOT deleted, counted** |
| `staged-migration chunk` | temporary | `assertStorageQuota(temporaryBytes)` + `previous` retry + `MIGRATION` | `locked` `lockWorkspace` | `staged-migration` | `migration_uploads` + `migration_chunks`; `MIGRATION_MAX`; `migration` protected; no provider |
| `migration_uploads` `start` | temporary | `MIGRATION_MAX 24MiB` + `one slot` + `clearExpired` | `locked` | `staged-migration` | **not separately `assertStorageQuota`-hooked; `migration_chunks` hooked; `migration_uploads` counted** |
| `email_import_messages` ingestion | source_document (body+synthetic) | counted `octet_length(body)`; existing; **Gmail `locked`** | ingestion txn | synthetic `email_import_*` | **`email_import_messages` insert NOT separately `assertStorageQuota`-hooked (see atomic note); `ON CONFLICT`; no live Gmail** |
| `email_import_attachments` ingestion | source_document | counted; existing `4194304`; `ON CONFLICT DO NOTHING`; `email_import_attachments` | ingestion txn | synthetic | **not separately `assertStorageQuota`-hooked; `4194304`; Gmail `locked`** |
| `panam.objects` `source_document` | source_document | `assertStorageQuota` on source + counted; `purpose` | `lockWorkspace` | `object-storage-lifecycle`, PG | **provider `PutObject` separate; `panam.source_documents`→object; no cross-provider atomic** |
| `panam.objects pending` temporary | temporary | counted `pending`; existing `pending` protected; no active expire | `lockWorkspace`+`FOR UPDATE` | `object-storage-lifecycle` | **not separately hooked; pending rollback; no schema reservation** |
| recovery checkpoints / `migration` `PROTECTED_PREFIXES` | n/a protected | `PROTECTED_PREFIXES`, `isProtectedKey`, `pending`+`recent`+`referenced`+`migration`, `OBJECT_GRACE` | `lockWorkspace` | `object-storage-lifecycle` | **intentionally NOT deleted; counted in usage; capacity risk; no auto-expire active; `repairOrphans` NOT** |
| `WORKSPACE_LIMIT` / artwork `400k` / `maxPdf` / `readBounded` | n/a per-request | preserved | n/a | existing | per-request separate from per-owner total |

### Atomicity (PostgreSQL vs provider; NOT claiming cross-provider atomicity)
- **PostgreSQL-only paths** (`statement_imports`,`investment_imports`,`email_import_*`,`migration_chunks`,`migration_uploads`,`panam.objects` metadata + `panam.*` ledger): **`lockWorkspace`/`pg_advisory_xact_lock` per-owner; recompute+check+write in same txn; `FOR UPDATE`; `ON CONFLICT`; `commitWorkspaceCommand`.** Concurrent cannot both pass remaining capacity. 
- **`panam.objects` + provider `PutObjectCommand`:** `assertStorageQuota` before; **PutObject then DB insert; DB+provider SEPARATE; NOT atomic.** Failure ordering → `object-storage-error-retry` + provider-only-orphan discovery + `physicalDelete` + `pending`; no `repairOrphans`. **Reliable cross-provider atomic enforcement requires persistent reservation model / schema changes → NOT added (no approval); reported. Not claiming cross-provider atomicity.** 
- **staged→retained transition** retained `source_bytes` + staged `email_import_attachments` **separate persisted copies counted; no silent shared; no double-count same physical row.** 
- **no intentionally-exempt silent path;** above matrix lists hooked vs counted vs protected vs not-separately-hooked. 

### `panam.source_documents`
links `object_id`→`panam.objects`; no bytes col; physical `panam.objects source_document`. 

### No schema changes. No schema approval needed. No auto delete. No scheduler. No provider delete. 

---

## B5.4c — Bounded Scheduled Maintenance Infrastructure (`backend/maintenance.ts`; **NOT scheduled; NOT activated; no destructive hosted**)

**No parallel cleanup; reuse `objectStorageLifecycle`,`retentionService`,`staged-migration`,`panam.unlock_proofs`,`lockWorkspace`,`withOwner`,`physicalDelete`,`inventoryAndOrphans`,`PROTECTED_PREFIXES`,`OBJECT_GRACE_HOURS=24`,`OBJECT_PAGE_LIMIT`,`object-storage-error-retry`,`consumeUnlockProof`.** No schema; no new infra/paid; no production. **Gmail `locked`.** No `repairOrphans`. 

### `runBoundedMaintenance(db, storage, opts)`
**dry-run DEFAULT; explicit `dryRun:false` + `allowDestructive:true` + `maintenanceAuthorized`.** `effectiveDryRun`. 

### Maintenance scope (only)
- **expired unlock proofs** `panam.unlock_proofs` beyond existing retry window (`expires_at + grace`; `expires_at<proofCutoff`; `ORDER BY expires_at LIMIT`; `owner`; **`DELETE` recheck `expires_at<proofCutoff`; consumed retry-safe not weakened; `result_credential_id` not recreated; NEVER `panam.statement_passwords`**). 
- **abandoned temporary migration uploads** `panam.migration_uploads touched_at < 7d`; `migration_chunks` `ON DELETE CASCADE`; protected; no active/resumable; `clearExpired`. 
- **unreferenced temporary objects** `panam.objects pending` + `migration` temp; not active; `recent`. 
- **eligible orphaned objects** `inventoryAndOrphans` + `physicalDelete`; **24h `OBJECT_GRACE_HOURS`; recheck `references`/`protected`/`recent`/`activeUpload`/`stillRef` under `lockWorkspace`; owner `key.startsWith(owner+'/')`.** 
- **previously failed provider deletions** `object-storage-error-retry`, `provider-only orphan`, `pending`, `retry discovery`, `retry-safe`, `missing safe`, restart; `providerRetryPending`. 

**NEVER deletes:** `panam.transactions`,`panam.accounts`,`panam.categories`; active imported docs; `panam.email_import_messages`+`email_import_attachments` active; `panam.source_documents`+`panam.objects source_document` referenced; saved PDF passwords `panam.statement_passwords`; referenced artwork `panam.account_artwork`,`panam.upi_logos`,`panam.objects artwork`; **recovery checkpoints + `PROTECTED_PREFIXES`**; sync history `panam.sync_changes`,`command_receipts`,`sync_tombstones`,`syncLog`,`owner_sync_state`; active/resumable uploads; `panam.objects pending` protected. 

### Execution
- **Dedicated server-side auth:** `PANAM_MAINTENANCE_SECRET` (env name only; **never printed; never frontend; no `x-panam-workspace-owner`-only for maintenance**). `maintenanceAuthorized` constant-time + `allowDestructive`. **No public unauthenticated execution; NO new public endpoint.** (existing app `retention/objects/maintenance`,`retention/cleanup` protected owner + dry-run default + `lockWorkspace`; NOT used for auto.) 
- **dry-run default; explicit destructive auth; bounded `maxOwners≤25`,`maxObjects≤200`,`maxRows≤500`,`maxMs≤60s`,`graceHours=24`,`LIMIT`; `ContinuationToken`,`nextCursor`,`ORDER BY`,`next`; `pagination`.** 
- **owner isolation; per-owner `lockWorkspace`; concurrent protection `pg_try_advisory_lock(PANAM_MAINTENANCE_ADVISORY_LOCK_KEY=196881)` + `pg_advisory_unlock`.** 
- **reference recheck immediately before deletion; safe repeated + concurrent; sanitized structured `MaintenanceRunResult`/`MaintenancePlanResult`; `sanitize`.** 
- **`MAINTENANCE_GRACE_HOURS=24`.** 

### Failure recovery
**`physicalDelete` DB metadata first then `DeleteObjectCommand`; separate domains; `object-storage-error-retry`; provider-only orphan + `inventoryAndOrphans`; `retry`; `pending`; missing safe; restart retry; `providerRetryPending`.** **NOT atomic cross-provider; NO persistent deletion journal added; NO schema; `repairOrphans` NOT implemented; unsafe paths disabled.** **Provider backup NOT erased.** 

### Focused verification (`backend/maintenance.test.ts`; disposable PG; mocked provider; no hosted destructive)
**3 passed.** unauthorized `maintenanceAuthorized`; dry-run no mutation; unauthorized destructive no mutation; **concurrent `pg_try_advisory_lock` skipped;** owner isolation; **interrupted safe retry; bounded; safe repeated; expired-proof cleanup (1→0→0); `panam.transactions` + `panam.statement_passwords` unchanged; no `repairOrphans`.** **actual provider separately B5.3c (not hosted here).** `tsc`+`eslint`+`npm run build`. 

### Operational documentation
- **Scheduler (proposal; NOT activated):** external `cron`/CI daily (recommend **daily** initially) calling a **server-side wrapper** `runBoundedMaintenance`, **dry-run first**, then authorized destructive. No new infra; no paid. **NOT activated.** 
- **Env vars (names only; no values; no frontend):** `PANAM_MAINTENANCE_SECRET`, `PANAM_GMAIL_VERIFICATION=locked`, existing `PANAM_DATABASE_URL`,`AUTH_DATABASE_URL`,`VAULT_DATABASE_URL`,`AWS_*`,`PANAM_PRIVATE_BUCKET`,`APP_ORIGIN`,`BETTER_AUTH_URL`,`VAULT_*`. **`PANAM_MAINTENANCE_SECRET` server-only.** 
- **Auth setup:** dedicated random secret in backend secrets only; `maintenanceAuthorized(env, provided, allowDestructive)`; `allowDestructive:true` explicit; not exposed frontend; `PANAM_MAINTENANCE_SECRET` not printed. 
- **Frequency:** daily recommended; bounded; not activated. 
- **Batch/execution limits:** `maxOwners 25`,`maxObjects 200`,`maxRows 500`,`maxMs 60000`,`graceHours 24`,`OBJECT_PAGE_LIMIT 200`,`nextCursor`,`ORDER BY`,`LIMIT`. 
- **Monitoring/failure reporting:** `MaintenanceRunResult`,`results`,`error` sanitized,`removed*`,`providerRetryPending`,`protected`,`scanned`,`nextCursor`,`concurrentSkipped`,`authorized`,`note`; `object-storage-error-retry`. 
- **Manual dry-run:** `runBoundedMaintenance(..., { dryRun:true, ... })`; no mutation. 
- **Activation:** owner decision; set `PANAM_MAINTENANCE_SECRET`; `dryRun→review`; `allowDestructive` + secret; scheduler external; monitor. **NOT activated.** 
- **Emergency disable:** stop scheduler; unset `PANAM_MAINTENANCE_SECRET`; `allowDestructive:false`; `dryRun:true`; `pg_advisory_unlock`; **no provider bucket-wide; retain evidence.** 

### Remaining blockers before activation
no persistent deletion journal/schema reservation; cross-provider atomic; `repairOrphans`; scheduler; monitoring/alerts; provider backup; production; owner `PANAM_MAINTENANCE_SECRET`; `24h grace prod`. 

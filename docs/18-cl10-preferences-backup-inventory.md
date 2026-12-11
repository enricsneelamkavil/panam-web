# 18 — CL10.1 preferences classification and backup inventory

**Status:** documentation-only checkpoint (CL10.1) on `cloud-cl10-preferences-backup`, starting from accepted `main` at `d163e93` (CL9) with S1.2 (`6160bf1`) in ancestry. No production code, schema, dependency, authentication or recovery change. All 424 functional checklist entries unchanged. Governing decisions: **D-CL-08** (synchronize financial preferences; device-local items never leave the device; exact field classification verified here) and **D-CL-09** (manual backup download/upload only; no cloud backup system, no Drive integration, no scheduled backups — removal executes in CL10.3).

Method: every claim below was verified against the cited source at `d163e93`. Ambiguities are flagged as unresolved decisions (§7) instead of invented policy.

## 1. Where preferences live today (storage map)

| Location | Contents | Published | Hydrated | Incremental sync | Manual backup |
| --- | --- | --- | --- | --- | --- |
| IndexedDB `settings` row (`id:"app"`) | 27 fields (`src/domain/models/supporting.ts` `Settings`) | Yes (`backup.settings`) | Yes | Yes (`syncTables` includes `settings`) | V2: full row; V1: 4 lists + optional `upiLogos` only |
| IndexedDB `secrets` table | AES-GCM `{ciphertext,iv}` records | **No** | **No** | **No** | **No** (`secretsIncluded:false`, `src/data/repositories/backup.ts`) |
| IndexedDB `meta` table | master key, schema version, cloud sync state | **No** | Only sync keys inside a new cloud copy | **No** | **No** |
| IndexedDB `jobRuns` | on-open job last-run records | Yes (`supportTables`) | Yes | Yes | **No** (not in v1/v2 payload schema) |
| `localStorage` | theme, sidebar, session markers | **No** | **No** | **No** | **No** |
| Cookies | Better Auth session, offline-owner, access-lock | **No** | **No** | **No** | **No** |
| IndexedDB `panam-b1-device` | device→workspace bindings | **No** | **No** | **No** | **No** |

Sync wiring: `src/data/cloud/sync.ts` (`syncTables = workspaceTables + supportTables + settings`); outbox `src/data/repositories/sync-outbox.ts` (`recordCloudWrite` tracks all sync stores, queue in `meta`); scheduler `src/state/use-workspace-sync.ts` (visible-tab only); server `backend/sync.ts` (validates settings changes with `payloadSchema.shape.settings`, stores `upiLogos` in `panam.upi_logos` object storage, per-owner revision, tombstones). Publication/hydration: `captureWorkspace`/`hydrateWorkspace` in `src/data/repositories/cloud-workspace.ts` (entities + settings + import/candidate/job/sync-log rows; **never** `secrets`, `meta`, `events`); server `backend/workspace.ts` `load`/`publishWorkspace` with digest + staged-chunk upload (`src/data/repositories/local-workspace-migration.ts`, 24 MiB cap).

## 2. Field-level preference classification (Task A)

Legend — Classification: **OS** owner-synchronized (D-CL-08), **DL** device-local, **CR** credential/security-sensitive (always DL), **D** derived/temporary. "Change" is what CL10.2 must implement; "—" means current behavior already matches.

### 2.1 `settings` row (`src/data/repositories/settings.ts`; edits via `SettingsScreen` → `settings.update` → `UnitOfWork`)

| Field(s) | Edited at | Sync/pub/hydrate/backup today | Proposed | Change / risk |
| --- | --- | --- | --- | --- |
| `salaryDay`, `salaryDayMode` | /settings → Money & accounts | all four | **OS** financial period | — |
| `timezone`, `currency` | read-only display | all four | **OS** (INR-only invariant) | — |
| `autopayHour` | /settings → Automation | all four | **OS** (financial scheduling) | — |
| `autoEmailFetchEnabled`, `autoEmailFetchHour` | /settings → Connections | all four | **OS** (email imports are financial data) | — |
| `gmailSenderTerms`, `gmailStatementSenderTerms`, `gmailDematSenderTerms` | /settings → Connections | all four (V1: yes) | **OS** | — |
| `knownUPIApps`, `upiLogos` | /settings/upi-apps | all four; `upiLogos` stored server-side as objects (`backend/workspace.ts`, `backend/sync.ts`) | **OS** | Size: data-URL images inside the row; bounded by 4 MiB workspace limit and 400 KB/object server bound |
| `dashboardSectionOrder`, `dashboardHiddenSections` | /settings/dashboard (`dashboard-settings.tsx`) | all four | **OS** (workspace layout preference) | — |
| `hideAutoRecurringTransactions` | /settings → Preferences | all four | **OS** (FP-ST-015 limitation unchanged) | — |
| `amountsHidden` | /settings, dashboard | all four | **OS** — flagged UD-4 (privacy display pref could be argued DL) | — |
| `categoryColorPaletteOrder` | **no web UI** (carried field; `supporting.ts`, `v2.ts` only) | all four | **OS** carried | — |
| `aiProvider` | display-only (`aiProvider: "none"` default) | all four | **OS** enum; `aiApiKey` secret kind reserved, unused | — |
| `dailyReminderEnabled/Hour/Minute` | /settings → Automation | all four | **DL candidate** — device notification behaviour (`notification-panel.tsx` claims `jobRuns.dailyReminder` and fires browser notifications when the app is open) — flagged UD-4 | Exclusion would need per-field sync merge |
| `biometricLockEnabled`, `autoLockMinutes` | /settings → Security | **all four — leaves the device** | **DL** per D-CL-08 "lock" example — flagged UD-1 | Exclusion is a code change (§6); passphrase itself is already DL (`secrets`, kind `appLock`) |
| `autoBackupEnabled`, `autoBackupHour` | /settings → Automation | all four | **Backup-specific**; fate per D-CL-09 removal — flagged UD-2 | CL10.3 removes the UI + job; field disposition decided first |
| `onboardingCompleted` | `app-init.tsx` (`completeOnboarding`), seeded by `open.ts` `ensureSeeded` | all four | **OS** (a hydrated workspace must open ready; local-mode login gate reads it) | — |
| `id`, `updatedAt` | technical | all four | technical | — |

Settings apply semantics: restore — V2 replaces the full row (`settings.replace`), V1 merges exactly the four lists + optional `upiLogos` (`applyV1Lists`); hydration — full row via `importV2Backup`; sync pull — whole-row `table.put` (`workspace-sync.ts`), so a pulled settings change **overwrites all fields** (no field merge; see UD-6).

### 2.2 Credentials and security-sensitive state (all **CR/DL**, verified never to leave the device)

| Item | Source | Storage | Notes |
| --- | --- | --- | --- |
| AES-256 master key | `src/data/secrets/aes.ts` | `meta.masterKey` (non-extractable `CryptoKey`) | Never exported, published or synced |
| Google Drive/Gmail GIS access token | `src/integrations/google.ts` (`connectGoogle`, `getValidGoogleToken`) | `secrets` kind `oauth`, refId `google` | Scopes `openid email profile` + `gmail.readonly` + `drive.appdata` (`GOOGLE_SCOPES`); no refresh token |
| Local Google display identity | `src/integrations/google-identity.ts` | `secrets` kind `oauth`, refId `google-identity` | Unverified claims, display profile only (local mode) |
| App-lock passphrase | `src/integrations/app-lock.ts` | `secrets` kind `appLock`, refId `app-lock` | UI gate only (D-CL-12); WebAuthn registration is not persisted |
| Statement PDF password | `src/components/email/statement-import-screen.tsx`, `gmail-panel.tsx` | `secrets` kind `pdfStatement` | `pdfDemat`, `aiApiKey` kinds reserved — **no current writes** (proposed only) |
| Cloud session + offline marker + access lock | `src/lib/cloud-session.ts` | Better Auth cookie; `localStorage` `panam.cloud.offline-owner`, `panam.cloud.signed-out`; cookies `panam_offline_owner`, `panam_cloud_access_lock` | Expire with the seven-day authorization (D-CL-10) |

### 2.3 Device-local appearance / UI state (**DL**, D-CL-08-compliant)

- Theme: `localStorage` `panam-theme` (`src/components/layout/theme-toggle.tsx`, inlined boot script in `src/app/layout.tsx`). Not a `settings` field. ✓
- Sidebar collapse: `localStorage` `panam:sidebar-collapsed` (`src/components/layout/app-shell.tsx`). ✓

### 2.4 Device-local sync/binding metadata (**DL/CR**)

- `meta` sync keys: `cloud.initialWorkspaceDigest`, `cloud.sync.checkpoint`, `cloud.sync.conflict`, `cloud.sync.order`, `cloud.sync.command.*`, `cloud.sync.parked.*`, `cloud.sync.archive.*` (`src/data/repositories/sync-outbox.ts`); `meta.schemaVersion`. Never published; never in backups. ✓
- Device bindings: IndexedDB `panam-b1-device` — `legacy-owner`, `downloaded:<ownerId>` (`src/data/repositories/local-workspace.ts`). ✓

### 2.5 Job execution records (`jobRuns`) — **flagged UD-5**

`jobRuns` rows (`autoBackup`, `autoEmailFetch`, `dailyReminder`, `statementCheck:<id>`; `src/data/repositories/job-runs.ts`) are device execution state but are **synchronized and published** (`supportTables`) and count toward the workspace digest. Only the `lastRun*`/`lastResult` of a run is recorded — this is **not** a backup history.

### 2.6 Profile information — no stored profile fields exist

There is no profile name/email/picture field anywhere (`docs/14-known-issues.md` FP-12: "no invented profile name"). `/profile` (`profile-screen.tsx`, `use-profile-identity.ts`) derives display identity at render time from the cloud session (server-owned) or, in local mode, from the `google-identity` secret. `onboardingCompleted` is the only persisted profile-adjacent field. Nothing to migrate.

## 3. Synchronization and backup gaps (current state)

1. **G1 — Lock preferences leave the device.** `biometricLockEnabled`/`autoLockMinutes` are inside the synchronized settings row (sync, publication, hydration, V2 backup). D-CL-08 names "lock" as device-local. Harmless in content (the passphrase never leaves), but not yet decision-conformant. → UD-1.
2. **G2 — Settings row has no field-level scope.** Sync and pull apply the whole row; one device's change to any field overwrites all fields on pull (row-level last-write-wins). Excluding any field per D-CL-08 requires explicit per-field merge/stripping at four boundaries. → UD-1/UD-4/UD-6 + §6.
3. **G3 — `jobRuns` sync despite being device execution records.** → UD-5.
4. **G4 — Auto-backup is not cloud-aware.** `processOnOpenIntegrations` (`src/state/app-init.tsx`) runs in cloud mode too; with `autoBackupEnabled` (synced from a local workspace) it claims `jobRuns.autoBackup` in the cloud copy and fails with `not-connected` because `secrets` never publish. The Automation settings card also shows backup controls in cloud mode while the Drive panel is hidden. → UD-2 + §7 removal.
5. **G5 — `upiLogos` size exposure.** Data-URL images ride inside the settings row; bounded by `WORKSPACE_LIMIT` 4 MiB (client) and 400 KB/object (server). No current defect; noted as a risk for CL11 volume checks.
6. **G6 — `deviceId` fidelity.** `exportV2Backup` uses `deviceId: "web"` default (`v2.ts`); the runtime passes the constant `"web"` (`app-init.tsx`). The v2 `deviceId` field is not a real per-device identifier. No action required for CL10.
7. **G7 — No backup history exists** (verified): neither app-managed history nor run log; only the single `jobRuns.autoBackup` last-run row and Drive's own file listing.
8. **G8 — Scheduled backup exists today.** On-open auto backup to Drive is implemented (`on-open-integrations.ts`: once-per-local-date `jobRuns` claim → V2 export → Drive upload, `autoBackupEnabled` default **false**). It is D-12 on-open only (no background/closed-tab). D-CL-09 removes it in CL10.3.

## 4. Exact backup functionality inventory (Task B)

### 4.1 Manual backup export and restore — **RETAIN (D-CL-09)**

- Route/UI: `/backup` (`src/app/(app)/backup/page.tsx`) → `BackupScreen` (`src/components/backup/backup-screen.tsx`); entry points: Settings → Data & backup link (`settings-screen.tsx`), `/health` cross-link. Download helper `src/components/backup/backup-download.ts` (Blob; `panam-{v1|v2}-{date}.json`).
- Repository: `backupRepository` (`src/data/repositories/backup.ts`) — `exportJson(v1|v2)`, `summary` (`secretsIncluded:false`), `integrity`, `restore`, `reset`. UI never touches Dexie.
- Codecs: `src/data/backup/v2.ts` (strict `z.strictObject`, full settings row, no `events`/secrets/meta, deterministic `json.ts`), `v1-export.ts`, `v1-codec.ts` (permissive + `V1ParseReport`), `import.ts` (`parseBackupJson`), `restore.ts` (parse-first, single all-store transaction, events rebuilt, structural verification, no rollback, `settingsApplied`).
- Guards: restore and reset refused on cloud database copies (`cloudCopyError`, `isCloudDatabase`) — the owner-bound restore safeguard (D-CL-09) plus explicit confirmation + "export current V2 first" affordance in the UI.
- V1 compatibility: import applies only `gmailSenderTerms`, `gmailStatementSenderTerms`, `gmailDematSenderTerms`, `knownUPIApps` (+ optional `upiLogos`); every other key keeps its current value (`applyV1Lists`). V1 export remains lossy by design (D-07).

### 4.2 Google Drive backup — **backup-specific; CL10.3 removal candidate**

- UI: `DriveBackupPanel` (`src/components/google/drive-backup-panel.tsx`), mounted in `/backup/page.tsx` **only when `!cloudAuthEnabled`**. Functions: Discover (`listDriveBackups`), legacy mobile discovery (`discoverMobileDriveBackups`, read-only `panam_backup.json` finder), Manual V2/V1 upload (`uploadDriveBackup` — separate web filenames, never overwrites a mobile file), download + restore preview/confirm.
- Integration: `src/integrations/google-api.ts` (Drive `appdata` REST over the GIS token); scope `GOOGLE_DRIVE_SCOPE` (`google.ts`); connection UI `GoogleConnectionPanel` (default scope Drive; also used with the Gmail scope by the email screens).
- No file deletion anywhere — code and UI never delete Drive files. ✓ ("Never automatically delete existing external backup files" is already true.)

### 4.3 Scheduled backup — **exists today; CL10.3 removal candidate**

- Settings: `autoBackupEnabled` (default false), `autoBackupHour` (default 3) — edited in the Automation card (`settings-screen.tsx`).
- Job: `processOnOpenIntegrations` (`src/data/repositories/on-open-integrations.ts`) — on-open only (D-12), per-local-date `jobRuns` claim, requires a valid Drive token, uploads a V2 export, records success/failure. Last run surfaced in `DriveBackupPanel`.
- **No other scheduling exists** (no service-worker cron, no closed-tab work — per FP-12/FP-ST-034).

### 4.4 Backup history — **does not exist** (verified). Only the `jobRuns.autoBackup` last-run row (§4.3) and Drive-side file listing.

### 4.5 Google authentication — **RETAIN**

- Cloud mode: Better Auth (`backend/auth.ts`, `disableRefresh`, seven-day expiry D-CL-10) + Google OAuth2 code flow (`backend/google.ts`; server client secret in the vault via `vault-credentials.ts`; purposes `link` and `gmail`; guest recovery codes; owner identity binding — CL9). UI: `CloudLogin` at `/login` (`src/components/google/cloud-login.tsx`), `GoogleSignInButton`.
- Local mode: `GoogleIdentityPanel` — local display-only identity (§2.2). Not authentication.

### 4.6 Gmail authorization — **RETAIN**

- Local mode: `GoogleConnectionPanel` with `gmail.readonly`; token in `secrets`; `GmailPanel` on `/email`, `/email/transactions`, `/email/statements`, `/email/demat`; `autoEmailFetch` on-open job (unchanged by CL10).
- Cloud mode: server-side Gmail (`backend/google.ts` purpose `gmail`, refresh token sealed in the vault; verification locked per CL9; `backend/financial-gmail.ts` import pipeline).

### 4.7 Cloud workspace publication and synchronization — **RETAIN (not user-facing cloud backup)**

- UI: `CloudWorkspacePanel` + `CloudMigrationOffer` (`src/components/backup/cloud-workspace-panel.tsx`) at `/backup/#cloud-workspace` (cloud mode only): auto-detect local records (D-CL-03), review preview + report, staged chunked publish (D-CL-04: never auto-publish; 24 MiB cap), receipt install.
- Data: `captureWorkspace`/`hydrateWorkspace` (`cloud-workspace.ts`) — entities + settings + support tables; **never** secrets/meta/events; digest-verified; refuse-non-empty hydration; per-owner server storage with artwork/UPI-logo objects (`backend/workspace.ts`).
- Sync: `recordCloudWrite` outbox → `syncWorkspace` (`workspace-sync.ts`: enroll legacy copy, push with preimages, pull ordered commits, conflicts explicit) → `backend/sync.ts`; scheduler `use-workspace-sync.ts` (visible tab; stops when hidden — documented).

### 4.8 Shared vs backup-specific split (D-CL-09)

- **Shared / retain:** §4.1 manual backup download + upload (file), V1/V2 validation + compatibility, authorized offline export (local-file restore works offline; cloud-copy guard), owner-bound restore safeguards, §4.5 Google authentication, §4.6 Gmail integration, §4.7 publication/sync, Google connection plumbing (`connectGoogle`/`getValidGoogleToken`/`GoogleConnectionPanel` with Gmail scope), `secrets` service.
- **Backup-specific / obsolete under D-CL-09:** `DriveBackupPanel` (+ its `/backup` mount), Drive helpers in `google-api.ts` (`listDriveBackups`, `discoverMobileDriveBackups`, `downloadDriveBackup`, `uploadDriveBackup`), the Drive-scope default of `GoogleConnectionPanel`, the auto-backup settings controls + `processOnOpenIntegrations` autoBackup branch + `jobRuns.autoBackup` usage. The legacy mobile discovery finder is flagged UD-3 (see §7) because repository priorities also name "existing mobile backup discovery + restoration".

## 5. Minimal CL10.2 implementation plan (preferences)

Scope is conditional on §7 decisions; with every decision resolved as "accept current behavior", CL10.2 is documentation-only. If any device-local exclusion (UD-1, and any UD-4/UD-5 exclusion the owner approves) is confirmed:

1. **Keep the `Settings` row shape and schema unchanged** (no migration; no IndexedDB schema version bump). Device-local fields stay in the row for local use.
2. **Strip device-local fields at the publication boundary** — `captureWorkspace`/`snapshot` in `src/data/repositories/cloud-workspace.ts` (and the local-migration preview in `local-workspace-migration.ts`, which must hash the same stripped shape) replace them with `defaultSettings` values before `workspaceText`.
3. **Server pass-through needs no change** if stripping happens client-side (`backend/workspace.ts` and `backend/sync.ts` keep validating with `payloadSchema.shape.settings`; stripped fields simply always carry defaults). Verify `insert`/`encode` handle the defaults unchanged.
4. **Preserve device-local values on apply** — hydration (`hydrateWorkspace`, which runs `importV2Backup`) and sync pull (`workspace-sync.ts` settings `put`) must re-apply the local device-local values after writing the incoming row (read-before-write merge inside the existing transaction; no new store).
5. **Incremental push** — `recordCloudWrite` already diffs row snapshots; the post-write normalization in (4) keeps device-local fields constant so no spurious commands are queued. Add a test for this.
6. **Manual backups unchanged** (V2 still carries the full row; V1 still carries the four lists) unless the owner decides otherwise — flag in the CL10.2 note if so.
7. **Cloud-mode auto-backup guard** (G4) is resolved by CL10.3 removal (§6), not by CL10.2.

No dependency changes; no route changes; no new stores; presentation untouched.

## 6. Minimal CL10.3 removal plan (D-CL-09)

Removal is code-only; **no external file deletion of any kind** (no Drive delete calls exist or may be added):

1. `/backup/page.tsx`: remove the `DriveBackupPanel` mount (both modes; the page keeps `BackupScreen` and, in cloud mode, `CloudWorkspacePanel`).
2. Delete `src/components/google/drive-backup-panel.tsx` (and its tests).
3. Delete Drive helpers from `src/integrations/google-api.ts` (`listDriveBackups`, `discoverMobileDriveBackups`, `downloadDriveBackup`, `uploadDriveBackup`) — verified no other consumer. UD-3 decides whether `discoverMobileDriveBackups` is retained for read-only mobile-backup discovery; if retained it moves behind a non-backup-labelled entry point.
4. `GoogleConnectionPanel`: stop defaulting to `GOOGLE_DRIVE_SCOPE` (Gmail screens pass the Gmail scope explicitly). Do not churn the stored-token scope set beyond what the owner approves; existing tokens keep working for Gmail.
5. `settings-screen.tsx` Automation card: remove the "Enable automatic backup checks" / "Auto backup hour" controls (keep autopay + daily reminder + autoEmailFetch).
6. `on-open-integrations.ts`: remove the autoBackup branch (keep `autoEmailFetch` untouched); `job-runs.ts` and `jobRuns` storage unchanged.
7. `domain/models/supporting.ts` + `v2.ts` settings fields `autoBackupEnabled`/`autoBackupHour`: disposition per UD-2. Default proposal: keep the fields in the types/schemas (V2 compatibility, no migration) and mark them dormant; do not write new UI.
8. Docs: update `docs/14-known-issues.md` (FP-12/FP-14 backup notes) and the roadmap; checklist count untouched.
9. Retained and untouched: §4.1, §4.5, §4.6, §4.7; cloud-copy restore guard; "export current V2 first" flow.

## 7. Required focused regression tests

Run the targeted existing suites listed below plus the new cases; no full E2E per module.

1. **T1 Settings sync round-trip (existing + focused):** a settings `update` in a cloud copy enqueues exactly one command containing the settings change; server accepts (`backend/sync.ts` validation); a second device's pull applies it and advances the checkpoint. Suites: `backend/sync.test.ts`, `backend/browser-sync.test.ts`, `src/data/repositories/workspace-conflict.test.ts`.
2. **T2 Pull-apply of settings does not rebuild events** (existing guard in `workspace-sync.ts`) — assert `rebuildEvents` untouched for settings-only commits.
3. **T3 Publication/hydration envelope:** `captureWorkspace` output contains settings + support tables and **no** `secrets`/`meta`/`events` rows; hydration of the same workspace reproduces the digest; refuse-non-empty still aborts. Suites: `src/data/repositories/cloud-workspace.test.ts`, `backend/workspace.test.ts`.
4. **T4 Manual backup envelope (existing, keep green):** `v2-round-trip.test.ts` (deterministic, strict, no secrets/events), `v1-import.test.ts` (four lists only; other settings untouched), `restore.test.ts`/`restore-cash.test.ts`/`restore-concurrency.test.ts` (single transaction, verification, no rollback).
5. **T5 Owner-bound guard (existing):** `backup-restore-guards.test.ts` — restore/reset refused on cloud copies; local copies unaffected.
6. **T6 CL10.2 (new, if exclusions approved):** published settings carry default values for the approved device-local fields; hydration and pull merge preserve the local values; no spurious sync command is queued when only device-local fields change; local V2 export/import of those fields unchanged.
7. **T7 CL10.3 (new):** `/backup` renders manual export/restore (and the cloud panel in cloud mode) with no Drive panel in either mode; Automation card exposes no backup controls; `processOnOpenIntegrations` records no `autoBackup` claim while `autoEmailFetch` still runs; `jobRuns` history of prior `autoBackup` rows neither crashes nor syncs new entries.
8. **T8 Gmail regression:** `gmail-panel.test.tsx` + email-screen flows still authorize with `gmail.readonly` and `getValidGoogleToken` scope checks pass after the Drive default removal.

## 8. Unresolved product decisions (owner approval required — none implemented here)

- **UD-1 Lock preference scope (G1).** D-CL-08 lists "lock" as device-local, but `biometricLockEnabled`/`autoLockMinutes` currently sync, publish and ride in V2 backups. Options: (a) exclude per decision text (§5 plan, code change), or (b) accept as synchronized with the rationale that only the UI gate travels while the credential stays local (D-CL-12 defers lock hardening). Recommend (a) as the decision-conformant reading; owner to confirm.
- **UD-2 Fate of `autoBackupEnabled`/`autoBackupHour` after CL10.3.** Remove the fields from the type/schema (migration + V2 compatibility risk), keep them dormant in the row (recommended; no schema change), or repurpose later. Also whether the stale `jobRuns.autoBackup` rows should be ignored (recommended) or actively cleaned.
- **UD-3 Legacy mobile backup discovery.** D-CL-09 removes Drive integration, while the Phase-1 priority list names "existing mobile backup discovery + restoration". Retain the read-only `panam_backup.json` Drive finder (not a cloud *backup* of this app) or remove it with the Drive panel? Owner to decide; if retained, scope it to discovery + manual file save (no restore-into-cloud-copy without the existing guards).
- **UD-4 Display/notification preference scope.** Confirm `amountsHidden`, `dashboardSectionOrder`/`dashboardHiddenSections`, `dailyReminder*` remain owner-synchronized (recommended default: keep current behavior) or move to device-local.
- **UD-5 `jobRuns` synchronization.** Confirm device execution records stay in the synced/published set (current; recommended for CL10 minimalism) or move device-local (larger change; overlaps CL11 verification).
- **UD-6 Settings conflict granularity.** Row-level last-write-wins on pull is current behavior; field-level merge (or per-field conflict records) is deferred to CL11 unless the owner requests it now.
- **UD-7 Manual-backup contents after classification.** If device-local fields are excluded from sync (UD-1), should V2 manual backups also exclude them, or keep the full row (current; recommended for restore-completeness)? Owner to confirm.

## 9. CL10.1 record

Documentation-only. Branch `cloud-cl10-preferences-backup` from `d163e93`; docs reference validation, staged secret scan and `git diff --check` run before commit; no production, schema, dependency, auth or backup-behaviour change; 424 checklist entries unchanged; CL10.2/CL10.3 not implemented.

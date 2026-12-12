# 18 — CL10.1 preferences classification and backup inventory

CL10.1 recorded the baseline on `cloud-cl10-preferences-backup` from `d163e93`. CL10.2
implements the approved UD1–UD7 data boundaries from the integrated AL1 base `fcae8bc`.
Sections 1 and 3–4 retain the CL10.1 baseline for context. Sections 2 and 5 describe the
implemented settings classification and behavior. D-CL-08 governs preferences. D-CL-09 governs
the manual backup direction and the CL10.3 work.

## 1. CL10.1 storage map (historical baseline)

| Location | Contents | Published | Hydrated | Incremental sync | Manual backup |
| --- | --- | --- | --- | --- | --- |
| IndexedDB `settings` row (`id:"app"`) | 28 fields (`src/domain/models/supporting.ts` `Settings`) | Yes (`backup.settings`) | Yes | Yes (`syncTables` includes `settings`) | V2: full row; V1: 4 lists + optional `upiLogos` only |
| IndexedDB `secrets` table | AES-GCM `{ciphertext,iv}` records | **No** | **No** | **No** | **No** (`secretsIncluded:false`, `src/data/repositories/backup.ts`) |
| IndexedDB `meta` table | master key, schema version, cloud sync state | **No** | Only sync keys inside a new cloud copy | **No** | **No** |
| IndexedDB `jobRuns` | on-open job last-run records | Yes (`supportTables`) | Yes | Yes | **No** (not in v1/v2 payload schema) |
| `localStorage` | theme, sidebar, session markers | **No** | **No** | **No** | **No** |
| Cookies | Better Auth session, offline-owner, access-lock | **No** | **No** | **No** | **No** |
| IndexedDB `panam-b1-device` | device→workspace bindings | **No** | **No** | **No** | **No** |

Sync wiring: `src/data/cloud/sync.ts` (`syncTables = workspaceTables + supportTables + settings`); outbox `src/data/repositories/sync-outbox.ts` (`recordCloudWrite` tracks all sync stores, queue in `meta`); scheduler `src/state/use-workspace-sync.ts` (visible-tab only); server `backend/sync.ts` (validates settings changes with `payloadSchema.shape.settings`, stores `upiLogos` in `panam.upi_logos` object storage, per-owner revision, tombstones). Publication/hydration: `captureWorkspace`/`hydrateWorkspace` in `src/data/repositories/cloud-workspace.ts` (entities + settings + import/candidate/job/sync-log rows; **never** `secrets`, `meta`, `events`); server `backend/workspace.ts` `load`/`publishWorkspace` with digest + staged-chunk upload (`src/data/repositories/local-workspace-migration.ts`, 24 MiB cap).

## 2. Final settings classification

| Class | Fields |
| --- | --- |
| Owner-synchronized (20) | `salaryDay`, `salaryDayMode`, `timezone`, `currency`, `autopayHour`, `autoEmailFetchEnabled`, `autoEmailFetchHour`, `hideAutoRecurringTransactions`, `aiProvider`, `gmailSenderTerms`, `gmailStatementSenderTerms`, `gmailDematSenderTerms`, `knownUPIApps`, `upiLogos`, `dashboardSectionOrder`, `dashboardHiddenSections`, `categoryColorPaletteOrder`, `biometricLockEnabled`, `autoLockMinutes`, `onboardingCompleted` |
| Device-local (4) | `amountsHidden`, `dailyReminderEnabled`, `dailyReminderHour`, `dailyReminderMinute` |
| Obsolete (2) | `autoBackupEnabled`, `autoBackupHour` |
| Technical (2) | `id`, `updatedAt` |

The existing IndexedDB row and schema version are retained. The shared projection is in
`src/data/settings-boundary.ts`. The technical row identifier stays fixed at `app`. The local
write timestamp stays in IndexedDB, and the compatibility representation uses zero.

### 2.2 Credentials and security-sensitive state (all **CR/DL**, verified never to leave the device)

| Item | Source | Storage | Notes |
| --- | --- | --- | --- |
| AES-256 master key | `src/data/secrets/aes.ts` | `meta.masterKey` (non-extractable `CryptoKey`) | Never exported, published or synced |
| Google Drive/Gmail GIS access token | `src/integrations/google.ts` (`connectGoogle`, `getValidGoogleToken`) | `secrets` kind `oauth`, refId `google` | Scopes `openid email profile` + `gmail.readonly` + `drive.appdata` (`GOOGLE_SCOPES`); no refresh token |
| Local Google display identity | `src/integrations/google-identity.ts` | `secrets` kind `oauth`, refId `google-identity` | Unverified claims, display profile only (local mode) |
| App-lock passphrase and verified device binding | `src/data/repositories/app-lock.ts` | `secrets` kind `appLock`, refId `app-lock`, and device-local enrollment in `meta` | Strict AL1 readiness gates financial access and CL6 summaries and exports |
| Statement PDF password | `src/components/email/statement-import-screen.tsx`, `gmail-panel.tsx` | `secrets` kind `pdfStatement` | `pdfDemat`, `aiApiKey` kinds reserved — **no current writes** (proposed only) |
| Cloud session + offline marker + access lock | `src/lib/cloud-session.ts` | Better Auth cookie; `localStorage` `panam.cloud.offline-owner`, `panam.cloud.signed-out`; cookies `panam_offline_owner`, `panam_cloud_access_lock` | Expire with the seven-day authorization (D-CL-10) |

### 2.3 Device-local appearance / UI state (**DL**, D-CL-08-compliant)

- Theme: `localStorage` `panam-theme` (`src/components/layout/theme-toggle.tsx`, inlined boot script in `src/app/layout.tsx`). Not a `settings` field. ✓
- Sidebar collapse: `localStorage` `panam:sidebar-collapsed` (`src/components/layout/app-shell.tsx`). ✓

### 2.4 Device-local sync/binding metadata (**DL/CR**)

- `meta` sync keys: `cloud.initialWorkspaceDigest`, `cloud.sync.checkpoint`, `cloud.sync.conflict`, `cloud.sync.order`, `cloud.sync.command.*`, `cloud.sync.parked.*`, `cloud.sync.archive.*` (`src/data/repositories/sync-outbox.ts`); `meta.schemaVersion`. Never published; never in backups. ✓
- Device bindings: IndexedDB `panam-b1-device` — `legacy-owner`, `downloaded:<ownerId>` (`src/data/repositories/local-workspace.ts`). ✓

### 2.5 Device job execution records

`jobRuns` are local to the device and owner cache. Workspace v1 retains an empty compatibility
array. It never carries job entries in new publications, downloads, digests, or sync changes.
Prior cloud-cache job rows had mixed provenance. They stay in storage until a local execution
replaces the row. Only newly labeled runs count as current-device history in a cloud cache.
Local-only job history continues to be read. V1 and V2 omit job history.

### 2.6 Profile information — no stored profile fields exist

There is no profile name/email/picture field anywhere (`docs/14-known-issues.md` FP-12: "no invented profile name"). `/profile` (`profile-screen.tsx`, `use-profile-identity.ts`) derives display identity at render time from the cloud session (server-owned) or, in local mode, from the `google-identity` secret. `onboardingCompleted` is the only persisted profile-adjacent field. Nothing to migrate.

## 3. CL10.1 synchronization and backup gaps (historical baseline)

1. **G1 — Lock preferences leave the device.** `biometricLockEnabled`/`autoLockMinutes` are inside the synchronized settings row (sync, publication, hydration, V2 backup). D-CL-08 names "lock" as device-local. Harmless in content (the passphrase never leaves), but not yet decision-conformant. → UD-1.
2. **G2 — Settings row has no field-level scope.** Sync and pull apply the whole row; one device's change to any field overwrites all fields on pull (row-level last-write-wins). Excluding any field per D-CL-08 requires explicit per-field merge/stripping at four boundaries. → UD-1/UD-4/UD-6 + §6.
3. **G3 — `jobRuns` sync despite being device execution records.** → UD-5.
4. **G4 — Auto-backup is not cloud-aware.** `processOnOpenIntegrations` (`src/state/app-init.tsx`) runs in cloud mode too; with `autoBackupEnabled` (synced from a local workspace) it claims `jobRuns.autoBackup` in the cloud copy and fails with `not-connected` because `secrets` never publish. The Automation settings card also shows backup controls in cloud mode while the Drive panel is hidden. → UD-2 + §7 removal.
5. **G5 — `upiLogos` size exposure.** Data-URL images ride inside the settings row; bounded by `WORKSPACE_LIMIT` 4 MiB (client) and 400 KB/object (server). No current defect; noted as a risk for CL11 volume checks.
6. **G6 — `deviceId` fidelity.** `exportV2Backup` uses `deviceId: "web"` default (`v2.ts`); the runtime passes the constant `"web"` (`app-init.tsx`). The v2 `deviceId` field is not a real per-device identifier. No action required for CL10.
7. **G7 — No backup history exists** (verified): neither app-managed history nor run log; only the single `jobRuns.autoBackup` last-run row and Drive's own file listing.
8. **G8 — Scheduled backup exists today.** On-open auto backup to Drive is implemented (`on-open-integrations.ts`: once-per-local-date `jobRuns` claim → V2 export → Drive upload, `autoBackupEnabled` default **false**). It is D-12 on-open only (no background/closed-tab). D-CL-09 removes it in CL10.3.

## 4. CL10.1 backup functionality inventory (historical baseline)

### 4.1 Manual backup export and restore — **RETAIN (D-CL-09)**

- Route/UI: `/backup` (`src/app/(app)/backup/page.tsx`) → `BackupScreen` (`src/components/backup/backup-screen.tsx`); entry points: Settings → Data & backup link (`settings-screen.tsx`), `/health` cross-link. Download helper `src/components/backup/backup-download.ts` (Blob; `panam-{v1|v2}-{date}.json`).
- Repository: `backupRepository` (`src/data/repositories/backup.ts`) — `exportJson(v1|v2)`, `summary` (`secretsIncluded:false`), `integrity`, `restore`, `reset`. UI never touches Dexie.
- Codecs: `src/data/backup/v2.ts` (strict `z.strictObject`, full settings row, no `events`/secrets/meta, deterministic `json.ts`), `v1-export.ts`, `v1-codec.ts` (permissive + `V1ParseReport`), `import.ts` (`parseBackupJson`), `restore.ts` (parse-first, single all-store transaction, events rebuilt, structural verification, no rollback, `settingsApplied`).
- Guards: restore and reset refused on cloud database copies (`cloudCopyError`, `isCloudDatabase`) — the owner-bound restore safeguard (D-CL-09) plus explicit confirmation + "export current V2 first" affordance in the UI.
- V1 compatibility: import applies only `gmailSenderTerms`, `gmailStatementSenderTerms`, `gmailDematSenderTerms`, `knownUPIApps` (+ optional `upiLogos`); every other key keeps its current value (`applyV1Lists`). V1 export remains lossy by design (D-07).

### 4.2 Google Drive backup — **backup-specific; CL10.3 removal candidate**

- UI: `DriveBackupPanel` (`src/components/google/drive-backup-panel.tsx`) **removed in CL10.3**; `/backup` keeps `BackupScreen` and, in cloud mode, `CloudWorkspacePanel`. Ordinary web Drive backup creation/upload/download-history UI removed. The narrow legacy iOS Google Drive discovery capability (`discoverMobileDriveBackups`, read-only `panam_backup.json` finder) is retained in `src/integrations/google-api.ts` and is now exposed through a user-accessible legacy-migration entry ("Import from legacy iOS app", `src/components/backup/legacy-ios-migration-panel.tsx`) added in CL10.3.1 — no new migration architecture. No external Drive files deleted. ✓
- Integration: `src/integrations/google-api.ts` (Drive `appdata` REST over the GIS token); scope `GOOGLE_DRIVE_SCOPE` (`google.ts`); `uploadDriveBackup` removed in CL10.3; `GoogleConnectionPanel` no longer defaults to `GOOGLE_DRIVE_SCOPE` (Gmail screens pass `GOOGLE_GMAIL_SCOPE` explicitly; scope set unchanged, no token churn). Legacy migration uses `GoogleConnectionPanel` with `GOOGLE_DRIVE_SCOPE` for authorization.
- No file deletion anywhere — code and UI never delete Drive files. ✓ ("Never automatically delete existing external backup files" is already true.)

### 4.3 Scheduled backup — **retired in CL10.3**

- Settings: `autoBackupEnabled` (default false), `autoBackupHour` (default 3) remain as **dormant
  compatibility fields** (no UI, per UD-2); they never trigger Drive upload or any scheduled
  execution.
- Job: `processOnOpenIntegrations` (`src/data/repositories/on-open-integrations.ts`) no longer
  runs an `autoBackup` branch; only the on-open `autoEmailFetch` job runs (unchanged by CL10).
  Last run is no longer surfaced by a Drive panel.
- **No scheduling exists** (no service-worker cron, no closed-tab work — per FP-12/FP-ST-034).

### 4.4 Backup history — **does not exist** (verified). Only the `jobRuns.autoBackup` last-run row
(§4.3) and Drive-side file listing; no app-managed backup history UI.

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
- **Backup-specific / obsolete under D-CL-09 (removed in CL10.3):** `DriveBackupPanel` (+ its
  `/backup` mount), `uploadDriveBackup` and the web-backup `listDriveBackups` history listing
  in `google-api.ts`, the Drive-scope default of `GoogleConnectionPanel`, the auto-backup
  settings controls + `processOnOpenIntegrations` autoBackup branch. `jobRuns.autoBackup`
  usage removed from on-open; `jobRuns` storage and the `autoBackup` job-id mechanism unchanged.
  **Retained legacy-migration access:** `discoverMobileDriveBackups` (read-only
  `panam_backup.json` finder) and `downloadDriveBackup` (flagged UD-3 — see §7); repository
  priorities name "existing mobile backup discovery + restoration", so this access is
  conservatively preserved with no new migration architecture.

## 5. CL10.2 publication, sync, app lock and backup behavior

- **Publication and hydration.** Workspace capture and hashing use the owner projection.
  Workspace v1, PostgreSQL's required columns, and strict V2 use fixed defaults for the four
  device fields and the obsolete schedule. New server writes store those defaults. Existing
  revision-zero receipts keep their original hash. The server verifies that legacy hash against
  the stored legacy snapshot when needed and returns a digest of the canonical download.
  Hydration and pull merge the owner preferences into the destination row. An existing cache
  keeps its device preferences. Initial installation can carry the four device preferences from
  an authorized original on the same browser for the same owner.
- **Sync and conflicts.** Local-only updates write IndexedDB and enqueue no command. An untouched
  owner digest also survives a local job update. Owner settings reuse the existing atomic revision
  and postimage command format. A settings-only rejection at a newer revision can rebase through
  CL6 review automatically when the changed groups are independent. Changes to the same group
  keep the explicit cloud or reapply choice. Reapply uses the complete value for salary day and
  mode, email enabled and hour, dashboard order and visibility, and the UPI list and logo map.
  Other arrays and objects are whole values. A queue containing financial changes or parked work
  follows the established review flow.
- **Legacy commands.** An unsubmitted command keeps its ID and queue position when its settings
  are projected. The original is archived if the command is normalized. Device-only no-ops are
  archived. A missing settings preimage that prevents safe normalization keeps the original
  command in review. A command with a persisted base retries exactly as recorded. The server
  hashes that original request before applying only owner settings and ignoring obsolete job
  writes. A job-only legacy replay can acknowledge an empty owner revision. Reapplication after
  rejection uses a new ID and retains the original request in the archive.
- **Effective local protection.** The synchronized Boolean expresses a workspace preference.
  Strict AL1 readiness uses verified local enrollment, credentials, and owner binding for access.
  Turning off protection here requires explicit confirmation and freshly entering the current
  local passphrase. A device with an unenrolled marker can open and enroll at its owner's choice.
  The existing supported idle values (0, 1, 5, 15 or 30 minutes) apply to configured protection.
  Unsupported legacy idle values use five minutes locally. The zero-minute policy still locks
  when the document is hidden. Recovery and verified WebAuthn continue under AL1.
- **Portable backups.** V2 preserves the 20 owner preferences with the compatibility placeholders
  above. V1 retains its existing four lists and optional UPI artwork. V1/V2 restore keeps the
  destination device preferences, keys, enrollments, and credentials, and retains the existing
  atomic financial restore and cloud-copy guard. Old backup schedule fields have no restore
  effect. Scheduled Drive backup was retired in CL10.3 (`autoBackupEnabled`/`autoBackupHour`
  dormant, never executed); it no longer runs from the local workspace.
- **Email checks.** The local on-open Gmail search has a device-level daily claim and uses local
  authorization. Multiple authorized devices may repeat that read-only search. The separate
  financial-import API keeps its per-owner advisory lock, one-active-run constraint, and owner/Gmail
  message uniqueness. It does not use the device job history.

## 6. CL10.3 removal plan (D-CL-09) — completed

Removal is code-only; **no external file deletion of any kind** (no Drive delete calls exist or
may be added). All items complete on `cloud-cl10-preferences-backup`:

1. `/backup/page.tsx`: `DriveBackupPanel` mount removed; the page keeps `BackupScreen` and, in cloud mode, `CloudWorkspacePanel`. ✓
2. `src/components/google/drive-backup-panel.tsx` deleted (no tests existed for it). ✓
3. `uploadDriveBackup` deleted from `src/integrations/google-api.ts`; `listDriveBackups` web-history listing removed from use (retained only as the legacy finder's underlying Drive lister); `discoverMobileDriveBackups` (read-only `panam_backup.json` finder) and `downloadDriveBackup` retained per UD-3 as the narrow legacy iOS discovery/import path, behind no new entry point and no new migration architecture. ✓
4. `GoogleConnectionPanel`: no longer defaults to `GOOGLE_DRIVE_SCOPE` (defaults to `GOOGLE_GMAIL_SCOPE`; Gmail screens pass the Gmail scope explicitly). Scope set unchanged; no token churn. ✓
5. `settings-screen.tsx` Automation card: "Enable automatic backup checks" / "Auto backup hour" removed (autopay + daily reminder + autoEmailFetch kept). ✓
6. `on-open-integrations.ts`: autoBackup branch removed (`autoEmailFetch` untouched); `job-runs.ts` and `jobRuns` storage unchanged. ✓
7. `domain/models/supporting.ts` + `v2.ts`: `autoBackupEnabled`/`autoBackupHour` kept for V2 compatibility (UD-2), dormant, no migration, no new UI. ✓
8. Docs: `docs/14-known-issues.md` (FP-12/FP-14 backup notes) and `docs/10-implementation-roadmap.md` updated; checklist count untouched. ✓
9. Retained and untouched: §4.1, §4.5, §4.6, §4.7; cloud-copy restore guard; "export current V2 first" flow. ✓

## 7. Required focused regression tests

Run the targeted existing suites listed below plus the new cases; no full E2E per module.

1. **T1 Settings sync round-trip (existing + focused):** a settings `update` in a cloud copy enqueues exactly one command containing the settings change; server accepts (`backend/sync.ts` validation); a second device's pull applies it and advances the checkpoint. Suites: `backend/sync.test.ts`, `backend/browser-sync.test.ts`, `src/data/repositories/workspace-conflict.test.ts`.
2. **T2 Pull-apply of settings does not rebuild events** (existing guard in `workspace-sync.ts`) — assert `rebuildEvents` untouched for settings-only commits.
3. **T3 Publication/hydration envelope:** `captureWorkspace` output contains settings + support tables and **no** `secrets`/`meta`/`events` rows; hydration of the same workspace reproduces the digest; refuse-non-empty still aborts. Suites: `src/data/repositories/cloud-workspace.test.ts`, `backend/workspace.test.ts`.
4. **T4 Manual backup envelope (existing, keep green):** `v2-round-trip.test.ts` (deterministic, strict, no secrets/events), `v1-import.test.ts` (four lists only; other settings untouched), `restore.test.ts`/`restore-cash.test.ts`/`restore-concurrency.test.ts` (single transaction, verification, no rollback).
5. **T5 Owner-bound guard (existing):** `backup-restore-guards.test.ts` — restore/reset refused on cloud copies; local copies unaffected.
6. **T6 CL10.2:** canonical owner publication and portable exports use placeholders; hydration, pull and restore preserve local values; local-only edits create no command and leave the owner digest unchanged.
7. **T7 CL10.3 (new):** `/backup` renders manual export/restore (and the cloud panel in cloud mode) with no Drive panel in either mode; Automation card exposes no backup controls; `processOnOpenIntegrations` records no `autoBackup` claim while `autoEmailFetch` still runs; `jobRuns` history of prior `autoBackup` rows neither crashes nor syncs new entries.
8. **T8 Gmail regression:** `gmail-panel.test.tsx` + email-screen flows still authorize with `gmail.readonly` and `getValidGoogleToken` scope checks pass after the Drive default removal.

## 8. Approved User Decisions

UD1 keeps lock preferences owner-synchronized and enforcement local. UD2 keeps obsolete schedule
fields for compatibility. UD3 leaves Drive discovery and the backup UI decisions to CL10.3.
UD4 makes amount visibility and daily reminders device-local and keeps dashboard layout with the
owner. UD5 keeps job history on the device. UD6 requires field-level owner preference rebasing.
UD7 applies the owner preference boundary to portable backups.

## 9. CL10.1 record

Documentation-only. Branch `cloud-cl10-preferences-backup` from `d163e93`; docs reference validation, staged secret scan and `git diff --check` run before commit; no production, schema, dependency, auth or backup-behaviour change; 424 checklist entries were unchanged at the CL10.1 checkpoint.

# PX0 — Profile and gamification implementation audit

**Branch:** `px0-profile-gamification-audit` (detached from baseline `9658126`, identical to `main` HEAD)
**Worktree:** `/private/tmp/panam-web-px0-profile-gamification-audit`
**Status:** Documentation only. No application code, schema changes, new dependencies, or financial-logic changes.
**Checklist:** All 424 entries in `docs/13-functional-feature-checklist.md` are preserved with existing statuses; none are added, removed, or re-marked.

## 1. Scope, method, and baseline

Verified `main` HEAD is `9658126` (matches expected baseline) before branching. No push, no remote access, no changes to concurrent worktrees (CC2-B's `DEP3-COMPLETION-REPORT.md`, `FI2.8-COMPLETION-REPORT.md`, `cl11-m02-integration-worktree/`, `src/data/backup/debug-dist.test.ts` left untouched).

Read: `AGENTS.md`, `docs/10-implementation-roadmap.md`, `docs/13-functional-feature-checklist.md`, `docs/14-known-issues.md`, `docs/08-decisions.md` (D-04/D-05/D-12/D-18/D-22/D-29/D-34), `docs/09-web-architecture.md`, `docs/03-data-models.md`, `docs/05-business-logic.md`, `docs/11-web-product-acceptance-checklist.md`, `docs/archive/01-feature-inventory.md`, `docs/archive/02-screen-navigation.md`, `docs/archive/04-local-storage-audit.md`, `docs/archive/05-business-logic.md`.

Inspected the actual web implementation under `src/`. The original read-only iOS source at `~/Downloads/Panam` does not exist in this environment, and `AGENTS.md` hard-rules prohibit accessing/modifying the original iOS repository; the archived mobile audit under `docs/archive/` was used as the functional reference, consistent with existing checkpoints (e.g. CL10.3).

## 2. Summary of findings

| Area | Finding |
|------|---------|
| Profile screens | `/profile` and `/settings` are implemented, wired in the shell (`settingsNav`), reachable from Today and the avatar `ProfileMenu`. Status: **Partially functional** (not `Verified`). |
| Settings persistence | Single `settings` row (`id: "app"`) in IndexedDB via `settingsRepository` + `UnitOfWork`; `localStorage` never used for settings (D-22). Device prefs (theme, sidebar) remain in `localStorage`; secrets AES-GCM in `secrets` table (D-05). |
| Privacy amount masking | `amountsHidden` exists and is honored by the Settings screen and the Profile chart Y-axis/tooltip; "mask money everywhere" is not fully implemented across all screens (FP-AS-012 still `Not started`). |
| Gamification / achievements / milestones | **None exist.** No achievements, milestones, badges, streaks, points, levels, rewards, or leaderboards anywhere in `src/` or active docs (only unrelated investment M1–M9 milestone references). Per instructions, no gamification features are invented. |
| Financial statistics used by profile | Reuses the shared aggregation engine (`flowTotals`, `categoryTotals`) — no screen-local math. Refunds reduce spending, transfers/card settlements/lending repayments excluded. Calendar year and Indian financial year (Apr 1–Mar 31) periods; elapsed-day averages; zero-safe. |
| Backup / sync compatibility | Settings ride V1 (four lists, lossy) and V2 (strict full-fidelity) backups; restore is single-transaction, verify-before-write, no rollback, explicit confirmation. No secrets/credentials in backup. CL10 classifies owner vs device preferences. |
| Responsive / dark mode / a11y | Existing shadcn/Tailwind/Lucide design system: semantic tokens, mobile-first breakpoints, `dark` class, focus-visible rings, `aria-label`/`role`, keyboard menu navigation in `ProfileMenu`, `DataState` empty/error/loading states. Profile uses `recharts` only in presentation. |

## 3. PX milestone inventory

"PX" has no literal ID prefix in this repository; the profile/gamification track is represented by the profile, settings, and privacy checklist rows below. For each: exact documented requirement, current status, missing functionality, source paths, dependencies, financial-correctness risk, proposed implementation, and acceptance tests.

### FP-AS-010 — Profile entry (Application shell)

- **Documented requirement:** Profile sheet from Today; account/email/backup/logout. Wire `/profile`; local profile + integrations + backup. Real data; no invented account.
- **Status:** `Partially functional`.
- **Implementation:** `/profile` route (`src/app/(app)/profile/page.tsx`) → `ProfileScreen` (`src/components/settings/profile-screen.tsx`). Identity section (avatar, display name, email, account type, Guest badge, `CloudSyncStatus`), annual spending (calendar/financial-year toggle, `recharts` bar chart), personal financial statistics, connections/integrations, data & preferences, sign-out/return-to-sign-in.
- **Missing:** Not `Verified` (no dedicated E2E for `/profile`; fp12 E2E covers settings persist/restore only). "Year in Review" explicitly deferred (`profile-screen.tsx:462`). No profile photo upload (none in original; do not invent).
- **Source paths:** `src/app/(app)/profile/page.tsx`, `src/components/settings/profile-screen.tsx`, `src/components/profile/profile-menu.tsx`, `src/components/profile/use-profile-identity.ts`, `src/components/profile/profile-stats.ts`, `src/components/profile/profile-avatar.tsx`, `src/components/layout/app-shell.tsx` (menu trigger, line 338), `src/components/layout/nav.ts` (`settingsNav` includes `/profile`).
- **Dependencies:** `useProfileIdentity` (cloud session or local Google identity), `app.settings` (via `useAppInit`), `transactionsRepository`/`categoriesRepository`, aggregation (`flowTotals`/`categoryTotals`), dates (`profilePeriod`, `elapsedDaysInPeriod`), `cloudAuthEnabled`/`useCloudSession`, `GoogleIdentityPanel`/`CloudIdentityPanel`.
- **Financial-correctness risk:** None — read-only statistics; reuses shared aggregation engine; no screen-local math; no writes.
- **Proposed implementation:** Harden existing `/profile` (loading/error/empty states already present); keep deferred Year in Review; no gamification.
- **Acceptance tests:** E2E: open `/profile` from Today and from avatar menu; identity renders; calendar vs financial-year toggle; spending chart present; statistics non-negative and consistent with aggregation; amounts hidden when `amountsHidden` set; sign-out returns to `/login/`. Unit: existing `profile-stats.test.ts` coverage is sufficient.

### FP-AS-011 — Settings entry (Application shell)

- **Documented requirement:** Settings sheet from Today; wire `/settings` to persisted settings. Changes persist; validation.
- **Status:** `Partially functional`.
- **Implementation:** `/settings` route (`src/app/(app)/settings/page.tsx`) → `SettingsScreen` (`src/components/settings/settings-screen.tsx`). Groups: Preferences, Money & accounts, Organization, Automation, Connections, Data & backup, Security, Profile. Saves via `runUnitOfWork(ctx, uow => uow.settings.update(patch))` + `app.reload()`; success/error toasts.
- **Missing:** Not `Verified`; fp12 E2E covers salary day persist + V2 restore but not every settings group.
- **Source paths:** `src/app/(app)/settings/page.tsx`, `src/components/settings/settings-screen.tsx`, `src/data/repositories/settings.ts`, `src/domain/models/supporting.ts` (`Settings`).
- **Dependencies:** `settingsRepository`, `runUnitOfWork`, `useAppInit`, `useRepoContext`, `ThemeToggle`, `LocalAppLockSettings`, `GoogleIdentityPanel`.
- **Financial-correctness risk:** None — settings are non-financial preferences; `amountsHidden` affects display only, not stored amounts.
- **Proposed implementation:** Keep as-is; extend E2E coverage.
- **Acceptance tests:** E2E: change a preference (salary day/mode, `hideAutoRecurringTransactions`), reload, value persists; invalid backup rejected before writes (already in fp12).

### FP-AS-012 — Privacy amount masking (Application shell)

- **Documented requirement:** Hide/Show amounts; masks all currency; persisted; no amounts leak in label/title; keyboard toggle.
- **Status:** `Not started`.
- **Implementation:** `amountsHidden` field exists in `Settings` (`defaultSettings: false`), Settings screen has "Hide amounts on Overview" toggle, Profile chart masks Y-axis/tooltip when `amountsHidden` (`compactRupees.format` → `"••••"`). Not yet applied "everywhere" (labels/titles across screens).
- **Missing:** Masking across all currency labels/titles is incomplete; no keyboard toggle beyond the checkbox.
- **Source paths:** `src/domain/models/supporting.ts` (`amountsHidden`), `src/data/repositories/settings.ts`, `src/components/settings/settings-screen.tsx` (Preferences card), `src/components/settings/profile-screen.tsx` (chart masking).
- **Dependencies:** `settings.amountsHidden`, `useDisplayAmount` (if used elsewhere), format helpers.
- **Financial-correctness risk:** Display-only; does not alter stored paise. Risk is inconsistency (some screens masked, others not), not incorrect financial results.
- **Proposed implementation:** Complete masking consistently across currency displays behind the persisted `amountsHidden` toggle; keep `Intl` INR `en-IN` formatting; no floating money.
- **Acceptance tests:** Unit: `amountsHidden` round-trips through settings repo; E2E: toggle hides amounts on Overview/Profile chart, persists after reload, no raw currency in masked labels.

### FP-TD-026 — Profile sheet link (Today)

- **Documented requirement:** Profile link from Today (`/profile`). Real.
- **Status:** `Partially functional`.
- **Implementation:** Today dashboard links to `/profile` (via `settingsNav`/shell and Today sections).
- **Missing:** Not `Verified`; link target real, no E2E specifically asserting Today → `/profile`.
- **Source paths:** `docs/archive/02-screen-navigation.md`, Today dashboard components, `src/components/layout/nav.ts` (`settingsNav`).
- **Dependencies:** `/profile` route (FP-AS-010).
- **Financial-correctness risk:** None — navigation only.
- **Proposed implementation:** Keep; add E2E assertion.
- **Acceptance tests:** E2E: from Today, open Profile; URL `/profile/`; identity and statistics render.

### FP-TD-027 — Settings sheet link (Today)

- **Documented requirement:** Settings link from Today (`/settings`). Real.
- **Status:** `Partially functional`.
- **Implementation:** Same as above via shell/settingsNav.
- **Missing:** Not `Verified`.
- **Source paths:** `src/components/layout/nav.ts` (`settingsNav`), Today dashboard.
- **Dependencies:** `/settings` route (FP-AS-011).
- **Financial-correctness risk:** None.
- **Proposed implementation:** Keep; add E2E assertion.
- **Acceptance tests:** E2E: from Today, open Settings; URL `/settings/`; a preference persists after reload.

### FP-TD-028 — Privacy toggle (Today)

- **Documented requirement:** Hide/show amounts; persist.
- **Status:** `Partially functional`.
- **Implementation:** `amountsHidden` persisted in settings row; toggled from Settings Preferences card; Today references privacy toggle.
- **Missing:** Not `Verified`; masking completeness (see FP-AS-012).
- **Source paths:** `src/domain/models/supporting.ts`, `src/components/settings/settings-screen.tsx`.
- **Dependencies:** `settingsRepository.update`.
- **Financial-correctness risk:** Display-only.
- **Proposed implementation:** Keep; extend masking coverage (FP-AS-012).
- **Acceptance tests:** E2E: toggle persists; amounts masked consistently when on.

### Related Module 12 settings rows (FP-ST-001…FP-ST-043)

All `Partially functional`, not `Verified`; backed by the single settings row, `settingsRepository`, V1/V2 backup, `rebuildEvents`, integrity scans. Settings relevant to profile: FP-ST-001 (settings root), FP-ST-002 (single settings row), FP-ST-005/006 (app lock), FP-ST-016 (privacy mode / `amountsHidden`), FP-ST-019 (timezone/currency — INR/Asia/Kolkata, no new feature), FP-ST-021 (secrets encrypted), FP-ST-025/026 (backup/restore). No changes required by this audit; they are carried into the FP-12 batch per `docs/14-known-issues.md` §FP-12.

## 4. Gamification findings

No gamification, achievement, milestone, streak, badge, point, level, reward, or leaderboard feature exists in `src/` or active docs. The archived mobile audit (`docs/archive/`) is the functional reference and contains no gamification requirement that Panam Web must reproduce. The Profile screen deliberately defers "Year in Review" (`profile-screen.tsx:462`) with no snapshot, scheduling, or dead CTA.

**Decision:** Do not invent gamification features. The PX track delivers profile + settings + privacy masking only. If the owner later requests gamification, it must be introduced as a new, approved decision with documented requirements — not inferred here.

## 5. Financial statistics used by profile features

`ProfileScreen` / `profile-stats.ts` consume only these shared, tested domain services:

- `flowTotals(transactions, period).netExpenseMinor` → total spending (expense-like minus refunds; transfers/adjustments/lending repayments/card settlements excluded; card purchases count, settlements don't double-count).
- `categoryTotals(transactions, period)` → top spending category (positive totals only; uncategorized `categoryId: null` handled; `null` when no positive totals).
- `periodContains(period, t.localDate)` → period filtering using Asia/Kolkata `localDate`.
- `profilePeriod(mode, today)` → calendar year (Jan 1) or Indian financial year (Apr 1–Mar 31).
- `elapsedDaysInPeriod(period, today)` → elapsed calendar days, never future; zero-safe `roundDivInteger` for average daily spending.

Risk: none beyond the existing aggregation invariants (D-09 corrections X-1…X-10, canonical net worth D-08, one aggregation engine). Profile performs no writes and no screen-local math.

## 6. Local and authenticated preference persistence

- **Settings (IndexedDB, D-22):** one row `id: "app"`; `settingsRepository.get/update/applyOwner/applyV1Lists`; writes through `runUnitOfWork` + `UnitOfWork`; survives backup/restore. `localStorage` is never used for settings.
- **Device preferences (localStorage):** theme (`panam-theme`), sidebar collapsed (`panam:sidebar-collapsed`), cloud sign-out/session markers. Per CL10, theme/sidebar/effective lock enrollment/secrets stay local and are not synced.
- **Secrets (D-05):** AES-GCM encrypted in `secrets` table (`SecretRecord`; kinds `pdfStatement`/`pdfDemat`/`aiApiKey`/`oauth`/`appLock`); plaintext never leaves the encryption service; never in `localStorage`; never backed up.
- **Owner vs device split (`src/data/settings-boundary.ts`):** `ownerSettingsGroups` synced (salary cycle, email fetch, sender terms, mappings, dashboard order, app lock, onboarding, account/payment mappings); `device` fields (`amountsHidden`, `dailyReminder*`) not synced; `autoBackup*` obsolete/dormant.
- **Authenticated (cloud):** `cloudAuthEnabled`/`useCloudSession` gate identity; `useProfileIdentity` derives guest/Google/local identity from the cloud session or local Google identity; owner settings groups sync under CL10; device fields remain local.

## 7. Backup and synchronization compatibility

- **V1 backup:** lossy by design (D-07); carries only the four settings lists (`gmailSenderTerms`, `gmailStatementSenderTerms`, `gmailDematSenderTerms`, `knownUPIApps` + `upiLogos`); defaults for missing fields; settings-only, no secrets/credentials.
- **V2 backup:** strict full-fidelity; all settings + `schemaVersion`; unknown/dangling keys rejected; no `events`, secrets, Keychain, OAuth, or PDF passwords.
- **Restore:** parse-first, single all-store `UnitOfWork`, verify, explicit confirmation, no rollback, app reload, `settingsApplied`; unsupported cloud restore operations explained accurately; cloud-copy guard.
- **Sync:** CL10/CL10.2 synchronize owner settings groups; device preferences retained across hydration/sync/restore; device job history excluded from owner workspace; backup formats keep compatible shapes.
- **Profile-specific:** Profile screen reads transactions + settings but writes nothing; restore/rebuild does not affect profile presentation. `repairOrphans` is not implemented (no silent repair).

## 8. Responsive layouts, dark mode, accessibility

- **Design system (roadmap §4):** semantic color tokens, 4pt spacing/radius/elevation, Lucide icons, shadcn-compatible controls (`ui-button`, `ui-dialog`, `Check`, `TextArea`), mobile-first breakpoints (`sm`/`md`/`lg`/`xl`/`2xl`), dark mode via `dark` class + `color-scheme: dark`, focus-visible outlines, skip links.
- **ProfileScreen:** responsive grid (`sm:grid-cols-2`/`lg:grid-cols-4`), `aria-labelledby` section headings, `role="group"` for period toggle, truncate, focus-visible rings, `DataState` loading/empty/error, compact rupee formatting, `amountsHidden` masking.
- **ProfileMenu:** keyboard navigation (Escape, ArrowUp/Down, Home, End), focus returns to trigger, outside-click dismiss, `aria-haspopup`/`aria-expanded`/`aria-controls`, `role="menu"`/`menuitem`, `aria-label` on avatar trigger.
- **ThemeToggle:** light/dark appearance persisted in `localStorage` (device pref).
- No hardcoded financial values; no novel animations; simple consistent UI per AGENTS.md.

## 9. Financial-correctness risks

None identified that require a financial-logic change:
- Profile is read-only: reads transactions/categories/settings; no writes, no transfers, no balance mutation.
- Reuses the single aggregation engine; no screen-local math; `isExpenseLike`/`isExcludedFromFlow` applied consistently (refunds reduce spending; card settlements excluded to avoid double-counting).
- Integer paise throughout; `Intl` INR `en-IN` for display; `roundDivInteger` zero-safe for averages.
- Period boundaries use `localDate` (Asia/Kolkata) inclusive-start/exclusive-end; no future scheduled payments counted.

## 10. Dependencies and independence from CC2–CC5 and TX1–TX5

**Dependencies (all already present):**
- Domain: aggregation (`flowTotals`/`categoryTotals`), dates, enums.
- Persistence: `transactionsRepository`, `categoriesRepository`, `settingsRepository`, `UnitOfWork`.
- UI: `recharts` (presentation only), Lucide, shadcn primitives, `useDisplayAmount`.
- Cloud/session: `cloudAuthEnabled`, `useCloudSession`, `useProfileIdentity`, `GoogleIdentityPanel`/`CloudIdentityPanel`.

**Independence:**
- PX does **not** depend on CC2–CC5 (cloud-connected sync): owner-settings sync already exists under CL10; profile reads existing settings/transactions; `CloudSyncStatus`/`CloudIdentityPanel` are already wired.
- PX does **not** depend on TX1–TX5 (transactions): it only reads existing persisted transactions via the repository; no transaction-writing behavior is added.
- PX milestones can be implemented **together** as one batch (profile + settings + privacy masking) and **independently** of CC2–CC5 and TX1–TX5.

## 11. Recommended execution batches

All batches are documentation-verified against existing source; no novel features; no changes to the 424 checklist entries or statuses.

### Batch A — Profile + settings hardening + privacy masking (implement together; independent of CC/TX)

Items: FP-AS-010, FP-AS-011, FP-AS-012, FP-TD-026, FP-TD-027, FP-TD-028, FP-ST-001, FP-ST-002, FP-ST-016.

Work:
1. Keep `/profile` and `/settings` as implemented; no new screens or gamification.
2. Complete `amountsHidden` currency masking consistently across displays (FP-AS-012 / FP-TD-028 / FP-ST-016), display-only, persisted via `settingsRepository`.
3. Add E2E coverage for `/profile` (identity, period toggle, chart, statistics, masking, sign-out) and `/settings` (preference persist after reload).
4. Keep Year in Review deferred; no snapshot/scheduling/CTA.

Verification: typecheck, lint, targeted unit tests (`profile-stats.test.ts` already covers statistics), new/extended E2E, build, static export. Mark the relevant rows `Verified` only after passing tests; do not retroactively mark unrelated items.

### Batch B — Verification and sign-off

- Run `npm run verify:fast` (typecheck → lint → docs references → tracked secrets) and `verify:frontend` (coverage + static export) to confirm no regression.
- Confirm `docs/13-functional-feature-checklist.md` remains at 424 entries with unchanged statuses (this audit adds no rows).
- Record any residual gaps in `docs/14-known-issues.md` without changing existing statuses.

### Not in scope (per instructions)

- No gamification/achievements/milestones/points/levels/rewards/leaderboards.
- No profile photo upload, no Year in Review, no social/leaderboard features.
- No cloud infrastructure, schema migration, new dependency, or financial-logic change.
- No changes to CC2–CC5 or TX1–TX5 workstreams; no push, no deployment, no production access.

## 12. Checklist preservation

`grep -c "^| FP-") docs/13-functional-feature-checklist.md = 424` on baseline `9658126`. This audit adds no checklist rows, changes no statuses, and introduces no new requirements. `docs/14-known-issues.md` is the only doc that may receive a concise residual-gap note; existing entries are not edited.

# 16 — CL3 automatic workspace hydration implementation

**Status:** implementation preparation only; base `c165520`; branch `cloud-cl3-hydration`.
CL1 architecture and CL2 decisions are fixed. No production/test change is made here; the 424-entry checklist is untouched.
Scope is online initial resolution only. Offline session/expiry rules, CL4 routing, CL5 migration and CL6 coexistence UX are unchanged.

## 1. Existing path and exact manual gates

- `CloudLogin.signIn()` (`src/components/google/cloud-login.tsx`) navigates to `/today/`; `WorkspaceGate` (`src/state/cloud-workspace.tsx`) then calls `readCloudSession()` → `GET /api/session` → `currentOwner()` (`backend/auth.ts`). `currentOwner` transactionally binds an existing owner or creates `owners` + `owner_identities`; it does not create a financial workspace.
- `CloudWorkspace.validate()` reads `legacyWorkspaceOwner()` and `downloadedWorkspaceSelected()` (`src/data/repositories/local-workspace.ts`). It opens `panam-cloud-<ownerId>` only when the cloud-selection flag is true; otherwise it opens a bound `panam`, an isolated `panam-owner-<ownerId>`, or `null`.
- `databaseName: null` displays **Use this device’s workspace**. `claim()` explicitly binds the legacy DB. Thus a fresh/unbound sign-in currently requires a manual claim even when no local financial data exists.
- **Open cloud copy** (`openCopy` and the download action in `src/components/backup/cloud-workspace-panel.tsx`) is the only production hydration entry: recheck session → `GET /api/workspace` → validate payload/owner → `validateWorkspace` → SHA-256 over `workspaceText` → recheck session → `hydrateWorkspace` → persist cloud selection → reload.
- `hydrateWorkspace()` (`src/data/repositories/cloud-workspace.ts`) writes `panam-cloud-<ownerId>` in one all-store `write` transaction. It imports strict v2, restores support rows, rebuilds events, re-snapshots/compares canonical text, then commits `initialDigestKey` and the server checkpoint. It refuses a non-empty uninstalled target and is idempotent for an installed copy; it never deletes the legacy DB.
- `backend/workspace.ts:download()` returns 404 when no initial commit exists. `publishWorkspace()` is the existing locked, reconstruct-and-compare initial commit; revision zero is `{epoch: receipt.id, revision: 0}`.
- Only after selection does `AppInitProvider` open the chosen DB and expose readiness (`src/state/app-init.tsx`). `useWorkspaceSync()` then reuses the installed checkpoint and outbox (`src/state/use-workspace-sync.ts`). `recordCloudWrite` preserves queued commands, preimages and revisions in `meta`.
- A stale cloud-selection flag with no installed digest can currently open/seed an empty cloud DB online because `hasDownloadedWorkspace()` is checked only for offline access. CL3 must close that gate.

## 2. Required online resolution

| Case | CL3 behaviour |
| --- | --- |
| Selected, installed authorized cache | Open it without rehydration; normal sync drains pending commands and pulls revisions. Never rewrite the cache. |
| New owner; no cloud or local financial data | Create the initial empty cloud workspace, hydrate its verified revision-zero copy, select it, then mount `AppInitProvider`. No claim/download click. |
| Returning owner on a new device | Download, digest-verify and hydrate the authoritative workspace automatically; preserve IDs, paise balances, settings and checkpoint. |
| Existing local financial data | Do not publish, bind, replace or delete it automatically. Retain the current bound-local path or explicit claim; migration offer is CL5. |
| Both cloud and local financial data | Preserve both; no automatic merge, hydration selection, overwrite or deletion. Coexistence selection is CL6. |
| Interrupted hydration | Before commit, transaction abort leaves no installed digest; retry into the preserved target. After commit/before selection, reuse the installed copy rather than importing again. |
| Auth/network/validation/digest/storage failure | Render the existing retryable gate; do not mount financial children or an empty cloud workspace. A verified 401 retains current sign-out/login handling. |

An explicit **Return to original workspace** (`downloaded:<ownerId> = false`) must not be overridden. Automatic resolution applies only to an unset selection, or to repairing `true` with a missing/partial cache when the local candidate is empty. Offline startup never bootstraps, enrolls or downloads.

## 3. Narrow production implementation

| File | Required change |
| --- | --- |
| `src/data/repositories/local-workspace.ts` | Add a read-only tri-state selection helper (`true \| false \| undefined`) so an explicit return-to-local is distinguishable from first run. Keep `legacyWorkspaceOwner`, `downloadedWorkspaceSelected` and all binding semantics unchanged. |
| `src/data/repositories/cloud-workspace.ts` | Extract the panel’s GET/schema/owner/digest/session-recheck/hydrate sequence into `downloadAndHydrateWorkspace(ownerId)`, returning a distinct `missing` result only for 404. Add a narrowly named empty-bootstrap helper using the existing owner-headed `POST /api/workspace`; on 409, resolve a concurrent initializer by downloading, never overwriting. Add a local-candidate inspector that leaves financial rows unchanged. Reuse `sha256` from `src/data/cloud/migration.ts`. |
| `src/state/cloud-workspace.tsx` | Extend `validate()` to resolve cache/local/cloud before `setWorkspace`; show progress/retry in the existing gate. Run automation only after an online verified session. Require an installed digest before mounting any cloud DB. Keep claim as the explicit fallback for unbound local data; retain request cancellation, focus/online invalidation and expiry behavior. |
| `src/components/backup/cloud-workspace-panel.tsx` | Replace its duplicated download/digest/hydrate block with `downloadAndHydrateWorkspace`; keep explicit switching and staged migration unchanged as CL5/CL6 fallbacks. |

**No changes required:** `backend/auth.ts`, `backend/index.ts`, `backend/workspace.ts`, `src/state/app-init.tsx`, `src/data/repositories/workspace-sync.ts`, `src/state/use-workspace-sync.ts`, `src/data/repositories/sync-outbox.ts`, backup codecs, or schema/migrations.

### Empty-data predicate and bootstrap

Inspect only the current owner’s candidate: bound `panam`; otherwise `panam-owner-<ownerId>` when another owner owns the legacy DB; for an unbound legacy DB, inspect `panam` without claiming it. Use `openDatabase` + `captureWorkspace`, then close it; do not mount `AppInitProvider` or run on-open jobs.

“Empty” means no rows in user financial/master-data stores, including tombstones and import review rows; non-preset categories count as user data. DB existence, default settings, preset categories, secrets, derived events, `meta`, `jobRuns` and preset-generated sync history do not alone prove financial data. If non-empty, stop automatic cloud work.

Only after a 404 and a second empty check, reuse `seedPresetCategories()` on the local candidate and recapture a consistent snapshot. Recheck the predicate and owner immediately before POST. This publishes no accounts, transactions or other user financial records, while ensuring a new workspace receives the normal 21 presets. The legacy snapshot remains untouched.

## 4. Initialization order and race boundaries

1. Validate session online; determine owner, selection tri-state, installed digest and local candidate without changing financial data.
2. If selected+installed, open cache. If explicitly local, retain current local behavior. Otherwise inspect the candidate; non-empty enters CL5/CL6 fallback.
3. With an empty candidate and unset/repairable cloud selection, reuse an installed cache if present; otherwise GET. Treat only 404 as bootstrap eligibility.
4. For bootstrap: re-open/recheck empty → seed presets → recapture/recheck → revalidate owner → POST. A 409 means another initializer won; GET that authoritative copy. Never POST a non-empty snapshot.
5. Validate owner/schema/digest; revalidate owner; hydrate. Recheck that the local candidate is still empty and session/attempt is current before persisting selection and `rememberCloudSession`.
6. Set the final workspace only after selection persistence. `AppInitProvider` opens the DB; sync starts only after readiness.

Use the existing `cancelled`/request counter plus a single in-flight preparation per component owner. Check currency after every await and before every binding/selection side effect. Cross-tab races are backstopped by the server advisory lock, idempotent/409 publication, and IndexedDB hydration transaction/installed-digest guard. Local writes arriving during network work cancel automatic selection; both copies remain preserved. Never clear a non-empty target, queue, conflict, parked command or selection to make retry succeed.

## 5. Tests to reuse and add during implementation

**Reuse unchanged:** `src/state/cloud-workspace.test.tsx` (delayed session/offline denial); `src/state/app-init.test.tsx` (startup gate); `src/data/repositories/backup-restore-guards.test.ts` (queue/binding preservation); `backend/workspace.test.ts` (404, publish/download digest, hydration retry); `backend/sync.test.ts` (checkpoint/outbox behavior); CR3/CR4 harnesses in `e2e/offline-durability.spec.ts` and `e2e/sync-convergence.spec.ts`.

**Add focused regression coverage:**
- Component: fresh 404 bootstrap, returning 200 hydration, installed-cache reuse, explicit-false preservation, stale-true repair, local/coexisting data bypass, 401/network/digest failure, stale owner/attempt, and no children before installed digest.
- Repository: empty predicate (including presets/tombstones/imports), non-empty snapshot never POSTs, bootstrap 409 downloads winner, digest mismatch does not hydrate/select, interrupted transaction retry, and committed-but-unselected retry does not duplicate IDs or queued commands.
- Browser (new focused spec, Chromium + mobile WebKit, synthetic loopback API): fresh owner reaches `/today/` with presets; second profile receives original IDs/balances/checkpoint; cached pending command survives; failed first download retries safely; legacy records remain byte-for-byte preserved.

## 6. Acceptance and remaining decisions

Acceptance requires all rows in §2, no manual step for the first three online cases, no automatic local publication/merge/deletion, exact digest/checkpoint/ID/paise preservation, and a recoverable retry for every failure boundary. Existing targeted tests plus the new focused cases must pass; hosted acceptance remains outside CL3.

**Remaining CL3 product decisions: none.** Offline policy stays CL7, migration CL5, coexistence UX CL6, routing polish CL4. Hosted services and authoritative cutover remain unauthorized.

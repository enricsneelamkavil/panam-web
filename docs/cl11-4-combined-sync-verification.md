# CL11.4 — Combined synchronization correctness verification

**Branch:** `cloud-cl11-sync-correctness` (HEAD `b6b4193`, main `3e0542c1a85f7623887e837606759f072b28b4b6`)
**Working tree:** clean after commit
**Scope:** Combines the accepted CL11.1, CL11.2 and CL11.3 test changes, resolves remaining verification discrepancies,
and verifies the complete local CL11 candidate against real IndexedDB (frontend) and disposable loopback PostgreSQL
(backend). No production-code changes, no novel financial policies, no hosted infrastructure, no real financial data.

## 1. Candidate integration and ancestry

- `cloud-cl11-sync-correctness` HEAD was `b14cd9a` (CL11.2), main `3e0542c` (CL10.3). Both match expected values.
- S1.2, AL1 and CL10 ancestry present: `b14cd9a <- 68a0128 <- 3e0542c (main)`.
- CL11.3 commit `0cf4e6a` contains only `backend/sync-pg.test.ts` (459 insertions) and descends from `68a0128`.
- Cherry-pick of `0cf4e6a` onto `b14cd9a` applied cleanly (no conflicts; touches a different file than CL11.2) as
  `b6b4193 CL11.3: verify backend synchronization correctness`. The original backend verification branch and its
  worktree (kept at `0cf4e6a`, outside this repository) are preserved; `main` untouched.

New test files integrated:
- `src/data/repositories/sync-review.test.ts` — CL11.1 financial conflict and stale-intent safety (13 tests)
- `src/data/repositories/sync-durability.test.ts` — CL11.2 command durability and same-owner replay (14 tests)
- `backend/sync-pg.test.ts` — CL11.3 backend sync correctness on disposable loopback PostgreSQL (10 tests)

## 2. Checkpoint and receipt owner isolation

**Actual isolation mechanism** (inspected, not assumed):

- `withOwner(db, owner, ...)` (`backend/db.ts`) opens a SQL transaction and runs
  `SELECT set_config('panam.owner_id', $1, true)` — a transaction-scoped (`is_local = true`) custom GUC.
- The runtime role is `panam_app` (`backend/migrations/004_access.sql`): `NOLOGIN NOSUPERUSER NOBYPASSRLS`, so it
  **cannot bypass RLS**.
- Migration `004_access.sql` enables **FORCED** ROW LEVEL SECURITY on every `panam` table with an `owner_id` column
  (except identity tables) via the `owner_only` policy:
  `USING / WITH CHECK (owner_id = nullif(current_setting('panam.owner_id', true), '')::uuid)`, applied to
  `panam_app, panam_vault`.
- `panam.owner_sync_state` (checkpoint, keyed by `owner_id`) and `panam.command_receipts` (receipt identity
  `(owner_id, id)`, duplicate check `WHERE owner_id=$1 AND id=$2`) are both RLS-protected owner tables.
- `workspaceCheckpoint` and `receipt` do not add an explicit `WHERE owner_id` in SQL, but they run inside the
  `withOwner` transaction where `panam.owner_id` is set, and RLS is FORCED, so the runtime role sees only the
  current owner's rows. Missing explicit owner filters are **not** a defect.

**Verified with disposable loopback PostgreSQL** (fresh cluster, migrations applied, `PANAM_B1_TEST_DATABASE` set,
`sync-pg.test.ts` run in isolation so other suites cannot pre-seed a cloud workspace):

- Owner A's push/pull/checkpoint/receipts are independent of Owner B's.
- Owner B's committed row does not surface on Owner A's pull (cross-owner isolation test).
- Owner A cannot retrieve Owner B's receipt/checkpoint (RLS + owner-scoped GUC).
- Identical command IDs across owners are owner-scoped (receipt keyed by `owner_id, id`); one owner's replay cannot
  mutate the other's financial state.
- Runtime role `panam_app` is NOBYPASSRLS; RLS protections apply.

`npm run verify:backend` runs all backend suites serially against ONE disposable
`panam_b1_b41` database, so suites share state. `sync-pg.test.ts` now connects its sync client as `panam_b1_app` (a
login member of `panam_app`, subject to FORCED RLS), so `receipt()` / `workspaceCheckpoint` see only that test's
synthetic owner; its initial workspace publication no longer collides with another suite's committed workspace, and
the suite is independent of suite execution order. No other suite's data is deleted or modified. The shared database
itself remains a single disposable cluster that is stopped and its temporary directory removed after the run.

## 3. Financial correctness assertions

CL11.1 (`sync-review.test.ts`, mocked transport, synthetic data) and CL11.2 (`sync-durability.test.ts`) establish:

- Two independently generated linked payments against the same obligation keep **distinct transaction IDs** and exact
  integer-paise amounts (CL11.2, `new Set(ids).size === 2`, amounts `[3000, 4000]`, balance reflects both).
- One operation succeeds; the stale conflicting operation cannot silently create a second payment — concurrent
  material financial change yields `requiresChoice` with `rebased === []` (CL11.1).
- Final obligation state, linked records, transaction count and exact derived balances asserted (CL11.1 duplicate
  obligation payment; CL11.2 payment + reversal with `linkedTransactionId` set/cleared and balance restored).
- Payment-versus-reversal preserves consistent relationships (CL11.2 `recordRecurringPayment` / `reverseRecurringPayment`).
- Independent legitimate financial operations remain recoverable / converge to the same derived balance (CL11.1 parked
  intent; CL11.2 independent operations).
- A submitted command with uncertain acknowledgement is retried as the **original** request (same ID/base/payload),
  not replaced by a new financial operation (CL11.2 lost-acknowledgement); same-base revision requests conflict at
  the PostgreSQL checkpoint (`sync-pg.test.ts`, verified in isolation).
- Transactions are **not** classified as duplicates solely on amount/merchant/date; identity is by record ID.

**Scope of the established guarantees.** Distinct transaction IDs (CL11.2) establish separate record identity and
idempotency; they are not, by themselves, duplicate-obligation-payment prevention. Client conflict review
(CL11.1 / CL11.2, mocked transport) requires the owner to choose before a stale intent is reapplied; it is distinct
from server-side financial atomicity, which is established separately by `sync-pg.test.ts` against PostgreSQL
(atomic commit, FK rollback, conflict on stale base revision or epoch). Sequential payment-and-reversal
(CL11.2 transfer consistency, balance restored) is a sequential flow, distinct from concurrent conflict handling,
where a second command sharing a base revision is rejected as a conflict. Sequential same-base requests (idempotent
replay returns the established receipt) are distinct from simultaneous competing requests, which the PostgreSQL
transaction + ordered checkpoint architecture serializes so only one succeeds. No new financial policies invented.

Two requests sharing a base revision are sequential (second is rejected as a conflict); simultaneous competing requests
are serialized by the PostgreSQL transaction + ordered checkpoint architecture.

## 4. Documentation discrepancy resolution

`npm run docs:check` (canonical): **OK — all active-doc references resolve (35 documents scanned), exit 0.**

The three `drive-backup-panel.tsx` references reported by CL11.3 are in `docs/18-cl10-preferences-backup-inventory.md`
and `docs/10-implementation-roadmap.md`. Each is an intentional historical record of the CL10.3 retirement
(`**removed in CL10.3**`, `deleted`, `✓`), documenting that the panel and its `/backup` mount were deleted. They are
not broken links to a file that should exist, and **no correction is warranted**: restoring `drive-backup-panel.tsx`
would restore retired functionality (forbidden), and editing the records would modify historical evidence
misleadingly. The checker passes because these are accurate retirement records.

No genuinely stale documentation references were found; no checker weakening; no historical evidence altered.

## 5. Combined verification results

### A. Frontend
- Full unit/integration suite (`vitest run --coverage`): **716 passed, 0 failed** across 90 test files.
- Domain coverage verification: thresholds preserved — Statements 94.53% (≥85), Branches 86.46% (≥80), Functions
  97.65% (≥85), Lines 97.44% (≥85).

### B. Backend (`npm run verify:backend`, disposable loopback PostgreSQL)
- Backend suite: **137 passed, 0 failed (test assertions), 7 skipped** across 24 test files (20 passed, 4 skipped).
- `backend/sync-pg.test.ts` (CL11.3): **10 passed, 0 failed** both in isolation and in the shared `verify:backend`
  run; its sync client is RLS-scoped to a synthetic owner, so it no longer depends on suite execution order (see §2).
- Environment-gated (skipped) suites: `browser-sync`, `financial-imports`, `rollback`, `staged-migration`, `sync`,
  `sync.test.ts`, `vault-rotation`, `workspace` — these require isolated Neon / object storage / Gmail liveness and
  stay skipped per `docs/14-known-issues.md`.
- Environment-gated (skipped) suites: `browser-sync`, `financial-imports`, `rollback`, `staged-migration`, `sync`,
  `sync-pg`, `sync.test.ts`, `vault-rotation`, `workspace` — these require isolated Neon / object storage / Gmail
  liveness and stay skipped per `docs/14-known-issues.md`.
- Database teardown verified: disposable cluster stopped and temporary directory removed.

### C. Static exports
- Local-mode static export (`npm run build`): **passed**, Turbopack (no worker-port failure), 64 routes, precache shell
  manifest 144 entries.
- Cloud-auth static export (`PANAM_HOSTED_BUILD=1 npm run build`): **blocked by design** — `next.config.ts` throws
  `AL1 deployment is on hold pending AL1.4c and separate integration approval.` The `vercel.json` build command sets
  `PANAM_HOSTED_BUILD=1`, so any hosted (Vercel) build is refused. Deployment hold is active and enforced.
- `out/sw.js`, `out/sw-precache.json`, `out/manifest.webmanifest`, `out/offline.html` all present; precache JSON valid.
- Secret scans (`secrets:staged`, `secrets:tracked`): **passed**, no credential values exposed.

### D. Browser verification
- Playwright 1.65.1 is installed, but **no Chromium or WebKit browser binaries** are present
  (`~/.cache/ms-playwright` and `node_modules/.cache/ms-playwright` empty). Per constraints, no browser binaries were
  installed and no external CDNs were accessed.
- **Exact blocker:** browser (Playwright) sync convergence / durability / owner-isolation / CL10 backup regression
  scenarios cannot run; no browser binaries available and installation is out of scope. Recorded as a remaining
  limitation (deferred AL1 WebKit investigation not repeated).

### E. Final checks
- `npm run verify:fast`: typecheck, lint, `docs:check`, `secrets:tracked` — all pass.
- `npm run secrets:staged`: passed (working tree clean, nothing staged).
- `npm run secrets:tracked`: passed (602 files).
- `git diff --check main HEAD`: clean.
- Functional checklist `docs/13-functional-feature-checklist.md`: **424 entries unchanged**.

## 6. Confirmed defects

**None.** No confirmed production defects. All failures/skips are environment or harness limitations (shared backend
database state for `sync-pg.test.ts` in the combined run; missing browser binaries; hosted gates blocked by the
deployment hold), not financial or security defects.

## 7. Remaining release limitations

- Hosted (Neon/Gmail/object-storage) backend acceptance remains blocked pending separate authorization
  (`docs/14-known-issues.md §S1.2 / §CR6`, deployment hold in `next.config.ts` / `vercel.json`).
- Browser (Playwright) verification cannot run until Chromium/WebKit binaries are installed (out of scope here).
- Installed PWA, physical devices and hosted cold launch remain unverified (FP-1.2 open).

## 8. Changed files

- Integrated (cherry-pick `b6b4193`): `backend/sync-pg.test.ts`
- This commit: `docs/cl11-4-combined-sync-verification.md`, `docs/14-known-issues.md`, `docs/10-implementation-roadmap.md`

# CL11.2 — Command durability and same-owner replay verification

**Commit:** `CL11.2: verify command durability and same-owner replay` (local only, not pushed)
**Branch:** `cloud-cl11-sync-correctness` (HEAD `68a0128f30ef05d314e8ff279a9eff7a16342543`, main `3e0542c1a85f7623887e837606759f072b28b4b6`)
**Working tree:** clean after commit

## Scope

Verifies pending-command durability, submitted-payload immutability, replay correctness, ordering, retention
and same-owner isolation using existing public repository APIs and synthetic data. No production-code changes.
No hosted infrastructure, no real financial data, no `PANAM_B22_LIVE_TEST`.

## 1. Repository preflight

- Branch HEAD `68a0128` and main `3e0542c` match the expected values.
- Working tree was clean before starting; only the new test file was added.
- S1.2, AL1 and CL10 ancestry present (CL10.2 at `0fd58f5` is in the branch ancestry).
- Active deployment hold confirmed in configuration: D-30 / B0 retains the static export; CL12 hosted
  verification remains blocked pending authorization (`docs/15-login-first-cloud-architecture.md`).

## 2. Browser convergence file discrepancy (resolved)

- `e2e/sync-convergence.spec.ts` EXISTS at HEAD. It was added by CL10.2 (`0fd58f5`).
- `git ls-tree 0fd58f5 e2e/sync-convergence.spec.ts` confirms the blob.
- The CL11.1 claim that this file does not exist is incorrect. No rename or deletion occurred between CL10.2
  and HEAD; the file is unchanged since `0fd58f5`.
- No files were restored or modified solely because of this discrepancy.

## 3. Original command lifecycle (actual behavior)

Inspected `src/data/repositories/sync-outbox.ts`, `workspace-sync.ts`, `sync-review.ts`:

- **Unsubmitted commands:** held in the queue (`queuePrefix`), carry no base. On replay they are projected via
  `projectUnsubmittedCommand` (CL10.2 settings projection) and assigned the current base before push.
- **Submitted commands:** carry a base; sent verbatim on push; on a valid acknowledgement they are **deleted**
  and the checkpoint is advanced. A submitted command is not archived on success.
- **Reapplied commands:** `applyWorkspaceReview` with `"replay"` creates a **new command identity** (`newId()`)
  and deletes the original. Settings/jobRuns items are archived; financial commands are superseded by a new
  command (original identity not retained in the archive). The CL11.1 finding ("superseded but not archived"
  for financial commands) is correct; CL11.0's "archives the original" does not apply to financial commands.
- **Parked commands:** held under `parkedPrefix`, reported by `syncQueueStatus.review`, available for the
  existing review flow; not discarded.
- **Archived commands:** written under `archivePrefix` as `{ at, commands: [...] }` when a review choice is
  made; preserved.
- **Lost acknowledgement:** the command is **not deleted** (the throw precedes the delete/checkpoint-put), so
  it remains queued with its original base; retry resends the original submitted request.

## 4. Existing coverage identified

- `src/data/repositories/sync-review.test.ts` (CL11.1): financial conflict review, stale intent, linked
  payments, exact paise, owner isolation.
- `e2e/sync-convergence.spec.ts` (CL10.2): two-device sync convergence.
- `src/data/repositories/workspace-sync.ts` / `sync-outbox.ts`: push/pull/checkpoint/queue/parked/archive.
- `src/state/use-workspace-sync.ts`: scheduler / retry.

## 5. New scenarios and exact assertions

New file: `src/data/repositories/sync-durability.test.ts` (14 tests, all passing).

**A. Atomic local persistence** — a financial write and its pending command are created together; a simulated
abort leaves neither the financial change nor the command (balance, transaction count and queue count all
unchanged).

**B. Restart and ordering** — exact command IDs, ascending order keys, payloads and `before` preimages survive
a database close/reopen; no silent command disappearance.

**C. Retention without age limits** — substantially-old pending and parked commands are neither discarded nor
re-timestamped (preserves D-CL-11; no age-based expiration threshold introduced).

**D. Submitted-payload immutability** — retries retain exact command ID, base epoch/revision and request
payload; original amounts and record IDs intact. The CL10.2 unsubmitted settings projection does not mutate an
already-submitted request (sent verbatim). After a valid acknowledgement the command is deleted and the
checkpoint advances.

**E. Lost acknowledgement** — retry resends the original submitted request (same ID/base/payload), not a newly
generated command; checkpoint and queue advance after a valid acknowledgement. Client-side mocked replay only;
actual PostgreSQL idempotency belongs to CL11.3.

**F. Session interruption** — pending work survives sign-out/rejection; replay resumes only under valid
same-owner authentication. A different owner's sync returns `"session"` and does not send, mutate or consume
the original owner's commands.

**G. Conflict and parked work** — replay preserves command order (earliest command first); a later command is
not bypassed and remains queued with its original base intact. Parked commands remain available for the review
flow (`syncQueueStatus.review === true`).

**CL11.1 coverage gaps** — independently generated linked payments keep distinct transaction IDs and exact
integer-paise amounts; a recorded payment and its reversal preserve transfer consistency and restore the
balance; independent legitimate operations converge to the same derived balance. Final parent state, linked
records and exact derived balances asserted.

## 6. Confirmed defects

None. All 14 new tests pass; no production defects found.

## 7. Test counts

- New file: 14 tests, 14 passed, 0 failed, 0 skipped.
- Existing affected suites (sync-review, settings-boundary, linked-payments, transaction-integrity): 67 passed.
- `npm run verify:fast`: typecheck, lint, docs:check, secrets:tracked — all pass.
- `git diff --check`: clean.
- Functional checklist `424` count unchanged; no production code modified.

## 8. Changed files

- Added: `src/data/repositories/sync-durability.test.ts`
- Added: `docs/cl11-2-command-durability-verification.md`
- No production-code changes.

## 9. Remaining verification gaps

- Actual PostgreSQL server-side idempotency for lost acknowledgements is deferred to CL11.3 (hosted/backend,
  requires separate authorization).
- Browser (Playwright) convergence for durability/replay is not exercised here; `e2e/sync-convergence.spec.ts`
  covers convergence but not the durability scenarios above.
- Real-browser tab-termination atomicity is not proven (existing atomicity tests use simulated abort).

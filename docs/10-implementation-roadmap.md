# 10 — Functional-First Implementation Roadmap

**Depends on:** `08-decisions.md`, `09-web-architecture.md`, `13-functional-feature-checklist.md`
**Ordering principle:** **functional parity before visual refinement.** Database → financial logic → tests → screens; every checkpoint ends green. No checkpoint starts before dependencies pass. No phase starts before its dependencies pass. No original iOS repository is required. **The repository contains the approved optional Neon/PostgreSQL cloud path from B1–B5; this documentation checkpoint changes no cloud infrastructure or deployment.** Future infrastructure changes still require explicit authorization. No new dependencies without approval. No application code is changed by this documentation checkpoint.

**Active feature source:** `docs/13-functional-feature-checklist.md`. Historical infrastructure roadmap retained at `docs/archive/10-implementation-roadmap.md`; historical feature parity target retained at `docs/archive/11-feature-parity-checklist.md`. These are not active requirements. Known defects/risks: `docs/07-risks-and-issues.md`. Persistence sign-off: `docs/11-web-product-acceptance-checklist.md`. Performance: `docs/12-performance-report.md`.

---

## 0. Revised product phases + development approach (product-owner)

### Phase 1 — Panam

Complete **Panam** as a standalone financial management web application. Existing remaining priorities, in order:

1. **Existing mobile backup discovery and restoration.**
2. **Live Google Drive, Gmail and Upstox integration functionality.** (The optional cloud Gmail path exists; live/production authorization and acceptance remain open.)
3. **Real cloud authentication.** (Guest/Google owner authentication is implemented in the optional cloud path; production acceptance/cutover remain open.)
4. **Cloud database and cross-device synchronization while retaining offline functionality.** (Migration/ordered sync is implemented; verified authoritative production cutover and full recovery objectives remain open.)
5. **Remaining financial feature parity gaps.**
6. **Owner-led UI/UX redesign.**
7. **FP-15 final verification and production hardening.**

**Functionality first; minimal verification during implementation; comprehensive testing and refinement at the end.** Build complete functional modules, preserve all existing financial functionality and data, use logical commits, and do not mark unverified functionality complete. **FP-1.2 stopped/not complete; FP-1.3 app lock currently deferred** pending explicit feature work; known issues in `docs/14-known-issues.md`; existing implemented app-lock functionality is preserved. No push; no original iOS access. The active feature checklist remains `docs/13-functional-feature-checklist.md`, currently **424 items with unchanged actual statuses**; FP-15 does not retroactively mark items verified.

**CL2 ratified:** all nine product decisions D-CL-01 through D-CL-09 are approved. No behaviour change. Documentation-only checkpoint. Roadmap and known-issues updated to reflect approved decisions and revised backup scope.

### Phase 2 — Future expansion (deferred)

The **Yours** application and broader personal management platform are deferred to **product Phase 2**. Do not audit, access, or integrate Yours during Phase 1. No Phase-2 product work in Phase-1 checkpoints. This product phase does not mark existing persistence/infrastructure gates complete; §6 below remains required.

### Deployment

- Continue using the **existing Vercel deployment URL**; **no custom domain**; no product renaming/rebranding.
- Preserve working static-export deployment configuration: current Vercel preset **`Other`** (`framework: null`), install `npm ci`, build `npm run build`, output `out`, `trailingSlash`, no `nodeVersion` in `vercel.json`, Node **24.x** in Vercel project settings.
- The optional cloud authentication/database/synchronization path is implemented under `backend/` and enabled only by the
  documented cloud build/configuration. It has synthetic acceptance evidence, but **no verified authoritative
  production cutover is claimed**. This documentation update introduces no infrastructure, migration, deployment, or
  remote change.

---

## 1. Product direction

Panam Web is an independent, local-first web application with an optional cloud-connected mode.

- Complete working functionality before visual design refinement.
- Immediate objective: reproduce every currently implemented feature of the original Panam mobile application in Panam Web at granular level, wherever technically feasible. Source list: `docs/13-functional-feature-checklist.md`.
- **Visual parity is not required.** Functional parity is required where technically feasible. Owner-led UI/UX redesign comes after remaining Phase-1 functionality; no redesign in this checkpoint.
- No new novel product features in functional checkpoints. No unimplemented mobile concepts. No unreachable original experimental features as requirements. No bug-for-bug known-defect reproduction. Panam D-09 corrections preserved; no `parityMode`.
- Do not modify financial rules. Do not rewrite application logic. The optional cloud path follows the approved B0
  direction and existing implementation; this roadmap does not authorize new infrastructure, production migrations, or a
  live-owner cutover. No insurance/server AI or new dependencies without approved decision. Do not access/modify
  original iOS repository. Do not push. No new features in placeholder-only routes. Phase-2 expansion remains deferred.
- Temporary UI is simple, consistent, responsive, accessible, light/dark capable, modular, replaceable. See §4.

---

## 2. Current baseline (`5bc98dc`)

| Area                 | Status / evidence                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commit               | `5bc98dc` (`FR2.3: remove verified unused props and exports`) on `refactor-fr3-docs`; `main` is at the same local commit and is three commits ahead of `origin/main`.                                                                                                                                                                                                       |
| Test/build evidence  | **FIR10.1:** 506 frontend/domain tests passed with 80.18% branch coverage against 80%. All 12 affected backend tests passed, including B1 Google linking. FIR10's eight browser passes and Webpack static export remain the latest browser and build evidence. See §2.2–2.3.                                                                                                |
| Routes/build         | 59 `page.tsx` route files; no dynamic entity segments; static query-param detail routes. Static output count was not remeasured in FR1/FR3.                                                                                                                                                                                                                                 |
| Phase 0              | Scaffolding subset complete; remote CI and other non-blocking roadmap items remain; not claiming full close.                                                                                                                                                                                                                                                                |
| Phase 1              | **Complete:** pure tested `src/domain/`; D-09 corrections X-1…X-10; no `any`.                                                                                                                                                                                                                                                                                               |
| Phase 2              | **Recovery checkpoint + Checkpoint 2A/2B/2B.1/2C/2D; NOT complete.** Feature-level persistence gates remain carried forward.                                                                                                                                                                                                                                                |
| User-facing screens  | Several modules are partially functional with real persisted data; no module is broadly `Verified`; placeholders do not count as parity. Exact status is tracked per module in `docs/14-known-issues.md`.                                                                                                                                                                   |
| Persistence          | Dexie schema versions + ordered migrations; `UnitOfWork`; transactional repositories/cascades; derived `events`; `scanOrphans`/`scanAmounts`/`scanEventsDrift`; `recalculateBalances`; `rebuildEvents`; AES-GCM `secrets`; backup v1 + v1-compatible + v2; one-`rw` restore with abort and no post-commit rollback; storage helper. `repairOrphans` is **not implemented**. |
| Payment linkage      | `linked-payments.ts` atomic recurring/investment/EMI/loan commands; safe reversal; `unresolvedLegacyLinks`; `createTransaction:false`. Ordinary linked edits, raw writes, card-payment, and lending paths still have mandatory feature-level gates.                                                                                                                         |
| Cloud mode           | B1–B5 code exists under `backend/`: guest/Google owner auth, owner-scoped PostgreSQL/RLS, private object storage, explicit workspace migration, ordered revisions/sync, and Financial Imports. Production authoritative cutover, full recovery objectives, and hosted acceptance remain bounded by the B2–B5 evidence/known issues.                                         |
| Integrations/offline | Local Google/PDF/OCR/voice/Upstox/app-lock adapters exist; optional cloud Gmail/Drive-backed import paths exist. Service-worker registration is enabled in current source, but FP-1.2 is **not complete/verified** and its known E2E/hydration/WebKit failures remain open. No closed-tab/background guarantee.                                                             |
| Original parity      | Domain + persistence readiness does not count. Functional rows remain partial/unverified as recorded in `docs/13-functional-feature-checklist.md`; the 424-item checklist is unchanged.                                                                                                                                                                                     |

**Current conflicts/limits preserved (not silently fixed):** `repairOrphans` remains absent; payment-state ordinary-write
and linked-edit/delete fences are not complete; `cardTransactionId` X-10 is not fully verified; `CardPayment` reversal
is separate from `linked-payments`; people/lending linked reversal is incomplete; remaining FI2.0 findings are tracked
in known issues; and actual key retirement remains open after S1.2 containment. See `docs/13-functional-feature-checklist.md` §3.1/§5
and `docs/14-known-issues.md`.

### 2.1 FR1 / FR2 / FI2.0 / S1.2 checkpoint record

- **FR1 — completed read-only foundation/codebase audit.** Source findings: local/cloud architecture is present rather
  than absent; 424 checklist entries are present; service-worker registration is enabled while FP-1.2 remains
  incomplete; restore has no `rollbackTo`; app lock does not encrypt the ledger; and six active-doc references point to
  ignored `.vercel/` deployment artifacts. FR1 ran typecheck + lint and the restricted reference scan; it did not run
  tests, coverage, build, E2E, backend integration, hosted services, or performance profiling.
- **FR2.1 — completed (`10418cd`).** Removed 141 tracked generated visual-review screenshots from `.opencode/review/`
  and `screenshots/`; added ignore rules so regenerated review output is not tracked. These are generated artifacts, not
  product fixtures or acceptance evidence.
- **FR2.2 — completed (`954dcf1`).** Removed `date-fns`, `date-fns-tz`, and the unused `src/lib/env.ts`; civil-date
  arithmetic remains in `src/domain/dates.ts` and browser configuration is read directly by integrations.
- **FR2.3 — completed (`5bc98dc`).** Removed verified unused props/exports without changing financial behavior.
- **FI2.0 — historical source audit.** The audit made no code changes or runtime checks. Principal source-confirmed
  findings at the time: fresh cloud-statement metadata can fail the frontend schema;
  local candidate approval is not repeat/concurrency-safe; matched local statement lines are queued; staged-statement
  multipart wiring is broken; staged-investment dispatch is unwired; reconciliation is preview-only; many sources
  cannot be linked to one ledger transaction; statement duplicate handling can hard-block legitimate rows; the parser
  can collapse adjacent-day transactions; investment re-read can erase applied provenance; investment duplicate/action
  UI overstates implementation; identical deleted sources cannot be restored; retained evidence is broader than UI copy
  states; and status presentation is inaccurate. A separate retention defect is also source-confirmed: the
  unreferenced staged-attachment cleanup ignores its grace cutoff because the table has no usable age timestamp.
- **S1.2 — completed implementation (`6160bf1`, ancestor of `main`).** `PANAM_BACKEND_CONTAINMENT=true` makes the API
  return a generic 503 before auth, database, OAuth, Gmail, vault, or maintenance work; Gmail remains locked. This is
  source-verified implementation, not proof that a hosted environment is currently contained. Actual key retirement is
  not complete: the separate `security-s2` commit `80c1e80` is not an ancestor of `main` and must not be assumed present.

### 2.2 FIR10 integrated financial integrity acceptance

**Local FIR acceptance passed. Repository-wide and hosted acceptance remain open.** Verification used synthetic data
on Node 24.15.0, disposable loopback PostgreSQL, mocked object storage and mocked browser API responses.

| Milestone     | Verified local outcomes                                                                                                                                                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FIR1          | Identical statement transactions stay separately reviewable and can post as distinct transactions.                                                                                                                                                    |
| FIR2          | Repeated and concurrent local approval yields one financial effect and a durable receipt. Legacy accepted rows remain closed without an invented receipt.                                                                                             |
| FIR3          | Statement extraction, editing and approval serialize. Stale revisions and failed writes preserve decisions and source evidence.                                                                                                                       |
| FIR4          | Investment valuation approval is idempotent, preserves provenance and changes the mapped valuation without posting cash flow.                                                                                                                         |
| FIR5          | Empty and partial statement metadata parse. Signed values and unknown metadata extensions survive review.                                                                                                                                             |
| FIR6          | Local Gmail fingerprint deduplication, authenticated multipart statement upload and staged demat review dispatch pass synthetic checks. Hosted ingestion remains pending.                                                                             |
| FIR7          | A manual entry made in one device and synced to PostgreSQL reconciles to one Gmail alert and two distinct statements. Links are explicit and preserve a single ledger entry, balance effect and sync revision.                                        |
| FIR8 / FIR8.1 | Review labels cover pending, mixed, complete, ignored, applied and linked-existing states. An explicit password re-read preserves the completed status.                                                                                               |
| FIR9          | CR7.1 is locally resolved. Strict cutoff, dry run, concurrent reference creation, shared source protection, failed provider deletion and retries passed. Explicit deletion and byte-identical restoration preserve approved records and source links. |

The integrated bank fixture retained one ₹1,000 expense and a ₹9,000 balance on both devices. It cleared both outboxes
and preserved the original transaction, cloud revision and change count through linking, source deletion and restoration.
Existing isolated suites also verified credit-card debt signs, refunds, flow totals, valuations, stale revisions and
owner isolation. See [statement acceptance fixture](../backend/statement-integration.test.ts).

The fresh database applied all 15 migrations. The upgrade from 013 through 014 and 015 preserved every original field
in 13 populated relations, including 26 accounts, 24 transactions, one investment, 52 statement and email review rows,
19 investment review rows, and 30 sync changes and command receipts each. It retained eight email approvals and
14 statement approvals. Runtime roles retained owner isolation before and after, and the legacy attachment received
migration-time grace.

The full frontend/domain run passed 505 tests across 74 files. Coverage was 87.10% statements, 79.95% branches,
86.35% functions and 90.13% lines. The 80% branch gate remains in place and also failed at 79.72% on pre-FIR
`34bb6f6`. The full backend run passed 106 tests, with one pre-existing B1 session assertion failure reproduced on
`34bb6f6` and six hosted-only skips. The affected B1 assertion omits the existing `expiresAt` response field.
All eight relevant Playwright cases passed in Chromium and mobile WebKit after aligning stale review fixtures.
The standard Turbopack build could not bind its worker port in this environment. The Webpack static export generated
all 64 pages. Typecheck, lint, documentation references and diff checks passed.

The functional checklist retains all 424 entries. Outstanding limits, hosted skips and security work are listed in
[known issues](14-known-issues.md#fir10-local-acceptance-and-open-gates).

### 2.3 FIR10.1 local repository gate

Both outstanding local test failures are resolved on Node 24.15.0. Refund matching tests cover the exact one-paise
tolerance, rejection at two paise, chargeback wording in the note when the merchant is blank, and amount ranking
independent of input order. All 506 frontend/domain tests passed. Coverage reached 87.20% statements, 80.18% branches
(1,416 of 1,766), 86.35% functions and 90.13% lines. The 80% branch threshold is unchanged.

All 12 affected backend tests passed on disposable PostgreSQL. The B1 test verifies that Google sign-in preserves the
linked owner, reports the persisted session expiry in epoch milliseconds, and rejects the session after expiry while
the other owner's session stays valid. The workspace uses this expiry for offline access and revalidation.
S1.2 containment and Gmail verification checks passed. Production code is unchanged.

The six hosted-only backend cases remain unverified. FIR10's migration, static export and browser results were carried
forward from the test-only change. Typecheck, lint, documentation references and diff checks passed.

---

## 3. Functional parity definition

A feature is `Fully functional` only when:

1. Its granular acceptance criteria in `docs/13-functional-feature-checklist.md` are met in a real user-facing flow, not only a route shell.
2. It uses actual persisted data through repositories + `UnitOfWork`; no hardcoded financial values; no screen-local accounting math; domain stays pure; no raw table writes from UI; no `any`.
3. Correct financial result; integer paise; `Asia/Kolkata`; `balanceDelta`; `effectiveAmount`; exclusions; no refund income; no transfer/lending/card double count; no partial writes; no silent loss; no invented original behavior.
4. Required unit + integration + E2E tests pass; `npm run verify` + `npm run test:e2e`; production static export; boundary lint; no `any` in `src/domain`/`src/data`.
5. `Fully functional` + `Verified` distinction: `Fully functional` when implementation + acceptance; `Verified` when tests/evidence pass. No current feature at baseline is `Fully functional`/`Verified`.
6. Unknown original behavior stays `Requires clarification`; known web-platform blocks stay `Blocked by platform limitation`; no new invented feature.
7. `Domain ready`, `Persistence ready`, `UI placeholder`, `Partially functional` are not complete. A placeholder screen does not count. A tested domain function does not count as completed user-facing feature.

**No original-app bug-for-bug parity.** Preserve original observation; use approved Panam corrections. **No mandatory iOS parity.** Original native-only features require web replacement or blocked status. **No silent dropped feature.**

---

## 4. Temporary UI standards (functional development)

During functional development:

- Use existing shadcn/ui components, Tailwind CSS, Lucide icons; owned source; no new dependencies; no elaborate custom visual design; no unnecessary animations.
- Preserve existing responsive application-shell conventions where practical; simple consistent layouts; no horizontal scrolling; touch targets; keyboard + screen reader; focus; ARIA; no serious axe issues; WCAG 2.2 AA target.
- Support existing light/dark modes. No final visual redesign in functional checkpoints.
- Forms, buttons, dialogs, tables, filters, lists, menus, confirmations are **functional**, not placeholders. No hardcoded financial dashboard values; use actual persisted financial data.
- Provide loading, empty, error, success states where applicable. Use `Result`/`AppError`; display-safe messages; no silent failure. Preserve route-reference missing/invalid/unknown states.
- Keep components modular and replaceable for future UI redesign. Business logic outside presentation; no accounting in components; no Dexie/raw DB in UI; repositories only; no Zustand entity collections.
- Keep basic accessibility and responsive behavior. No visual parity requirement. Product owner final visual direction later.
- Do not add charts beyond required functional output; simple temporary charts okay, no visual refinement. No novel feature disguised as UI polish.

---

## 5. Bounded, dependency-aware modules

### Ordering changes vs original mobile structure

- **Master data** (categories, merchants, UPI, people/accounts prerequisites) is folded into Transactions/Accounts where needed but not treated as a novel module; original F-10 remains covered in `docs/13-functional-feature-checklist.md`.
- **Credit cards and EMI** move immediately after Transactions because card payments + EMI need safe transaction linkage before UI; original F-12/F-13/F-17 remain covered.
- **Lending** remains original order before Recurring; split-derived lending depends on safe transaction split + linked safe reversal. Recurring person reference is optional, not a prerequisite for basic recurring.
- **Loans** original order before investments? User order says recurring → loans → investments. Loans don't require investments; keep order. D-09 dues integration happens after dues service exists but no financial rule change.
- **Today/Flow/Analyze** require data producers (accounts, transactions, recurring, loans, investments, lending, card payments) and one aggregation engine; they are after core data modules. Flow can partly run after Transactions, but full parity after producers. Analyze/Replay/Future after dues.
- **Monthly Replay + 12-month outlook** are Analyze submodules, not novel modules; original F-20/F-22 preserved.
- **Settings/backup** after schema known, but backup round-trip can run in parallel once schema stable; restore must complete before PWA offline claims. Original F-34/F-35 covered.
- **Smart features** before **External integrations**; no AI provider invented; no direct AI writes; human review; persisted candidates. External Gmail/Drive need Google approvals but can be built behind local interface with mocks.
- **Final audit** last. Offline/PWA + no background promises in module 1, verified again final. No visual redesign before functional parity.

### Module table

|   # | Module                                                | Required features                                                                                                                                                                                                                                                                                                                                                                                                                                | Existing reusable implementations                                                                                                                                                                                                                                                                 | Required routes                                                                                                                                             | Required repository operations                                                                                                                                                          | Dependencies                                                                                                     | Financial integrity acceptance gates                                                                                                                          | Unit + E2E test requirements                                                                                  | Completion criteria                                                                                     |
| --: | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
|   1 | **Application shell, onboarding and offline support** | Local profile; original Guest/Google choice replaced local-first + optional Google; app launch; restore blocking; 5-tab + Add; profile/settings; privacy masking; loading/empty/error/success; no silent; no fake data; app lock WebAuthn/passphrase + auto-lock + relock + UI gate not encryption; PWA/service worker offline; no background promise; no original deep-link assumption. See `docs/13-functional-feature-checklist.md` Module 1. | `AppShell`, nav, `ReferencePlaceholder`, `openDatabase`, settings defaults, `restoreParsed`, theme, `Result`, CSP D-23.                                                                                                                                                                           | `/login`, `/today`, `/flow`, `/flow/new`, `/analyze`, `/investments`, `/profile`, `/settings`, `/health`, `/backup`, app lock overlay, offline fallback.    | `settings.get/update`, `openDatabase`, `runMigrations`, restore, secrets read/write, no direct table writes.                                                                            | D-04/D-05/D-06/D-12/D-18/D-22/D-24/D-30/D-34.                                                                    | No data loss; restore blocking; no silent; no token leak; no partial; no false success; no hardcoded.                                                         | Unit state; E2E cold start/reload; offline; restore; lock; a11y; no fake; no silent.                          | Shell + onboarding + offline + lock functional; placeholders no longer claimed; known no background.    |
|   2 | **Accounts**                                          | bank/cash/wallet/creditCard; one cash; create/edit/delete safe; signed integer paise; card positive debt; account history; card fields; last4 matching not display; no blind sum. See `docs/13-functional-feature-checklist.md` Module 2.                                                                                                                                                                                                        | `balanceDelta`, `applyTransaction`, `applyTransfer`, `netWorthBreakdown`, `totalNonCardBalance`, `creditCardDue`.                                                                                                                                                                                 | `/accounts`, `/accounts/new`, `/accounts/detail`, `/accounts/detail/edit`, `/cards/detail`, `/accounts/detail/edit`.                                        | `accounts.get/list/listByType/create/update/remove/put`; safe nullify; `transactions.listByAccount`; no raw UI.                                                                         | D-01/D-02/D-08; module 1.                                                                                        | apply→reverse no-op; no orphan; safe delete nullify + keep transactions; card sign; no net-worth inversion.                                                   | Unit; integration cascade; E2E CRUD; signs; no dangling; no silent.                                           | Account + card fields functional; safe delete; correct balances; no placeholder.                        |
|   3 | **Transactions**                                      | 9 types; validation; required fields; signed adjustment; transfers; `balanceDelta`; `effectiveAmount`; exclusions; safe edit/delete; refunds + matching; splits equal/by amount + locked + exact largest remainder + lending; someone else paid; multi-method; payment compatibility; categories/merchants/UPI master data. See `docs/13-functional-feature-checklist.md` Module 3 + master data.                                                | `matchRefund`, `splitEqually`, `splitByAmounts`, `buildSplitPlan`, `allocate`, `lendingTransactionType`, `transactionEventType`, `projectTransaction`.                                                                                                                                            | `/flow`, `/flow/new`, `/flow/detail`, `/flow/search`, `/settings/categories*`, `/settings/merchants*`, `/settings/upi-apps*`.                               | `transactions.create/update/remove`; safe commands; `categories.*`; `people.*`; `lendingEntries.*`; `splitAllocations.*`; events sync; no raw bypass.                                   | D-01/D-02/D-09; accounts; categories; lending; payment gates §6.                                                 | No money creation; no double count; no dangling; no partial; no silent repair; no desync; refund no double claim; split exact; no silent `paymentLinkStatus`. | Unit; property; integration safe linked edit/delete; E2E all types; split; refund; multi-method; master data. | Transaction + master data functional; safe linked payment gates in progress; no placeholder.            |
|   4 | **Credit cards and EMI**                              | Card statement/due/utilization/fee waiver/spend; `CardPayment` bill/cash advance; optional source/fee/extra; settlement + real spend; safe reversal; `cardTransactionId`; `sourceTransactionId`; `feeTransactionId`; `Credit Card Bill`; EMI upfront; paid/unpaid; `isActive`; `tenureMonths`. See `docs/13-functional-feature-checklist.md` Module 4.                                                                                           | `statementPeriod`, `statementDueDate`, `outstandingDueDate`, `cardUtilization`, `feeYearSpendMinor`, `feeWaiverStatus`, `planCardPayment`, `planCardPaymentReversal`, `generateEmiInstallments`, `emiPaidCount`, `emiRemainingAmountMinor`, `markEmiInstallmentPaid`, `markEmiInstallmentUnpaid`. | `/cards/detail`, `/cards/detail/payment`, `/cards/detail/emi/new`, `/emi`, `/emi/detail`, `/emi/detail/edit`.                                               | `cardPayments.*`; `creditCardEmis.*`; `emiInstallments.*`; `transactions.*`; `recordEmiInstallmentPayment`; `reverseEmiInstallmentPayment`; safe card payment command required; no raw. | D-09 X-10; accounts; transactions; payment gates §6.                                                             | Card positive debt; no double count; settlement excluded; fee/extra real spend; no orphan; no shared; no double reversal; X-10 not fully verified; no silent. | Unit; golden card; integration atomic; E2E payment/EMI; no double; `cardTransactionId` scan.                  | Card + EMI functional; original `cardTransaction` defect not reproduced; X-10 clarified; safe reversal. |
|   5 | **Lending and borrowing**                             | Person CRUD; per-person ledger; netBalance; four kinds; linked transaction; no linked transaction for split-derived; safe edit/delete; read-only split-derived except amount/date/note; settle full/partial; `isLendingRepayment`; overpayment unresolved; someone else paid link. See `docs/13-functional-feature-checklist.md` Module 5.                                                                                                       | `netBalance`, `ledgerSign`, `lendingTransactionType`, `settleUp`, `buildSplitPlan`.                                                                                                                                                                                                               | `/lending`, `/lending/detail`, `/lending/detail/entry/new`, `/lending/detail/entry/edit`, `/lending/detail/settle`.                                         | `people.*`; `lendingEntries.*`; `splitAllocations.*`; `transactions.*`; safe linked reversal command required; no raw.                                                                  | D-09; transactions; splits; payment gates §6.                                                                    | Positive=they owe you; no double count; no orphan; no silent reverse; no shared; no silent person delete invalidation; no invented overpayment cap.           | Unit + property; integration linked; E2E four kinds + settle + delete; no silent.                             | Lending functional; safe reversal; no silent; overpayment decision recorded.                            |
|   6 | **Recurring payments**                                | Create/edit; fields; 5 cadences; subscription/necessary; active/paused/cancelled; 12-month; regenerate future unpaid; occurrences; mark paid/unpaid; actual/date; `isIncome` corrected; bounced; pause/cancel/restart/reactivate; daily reminder ineligible; filters; payment sheets; safe deletion. See `docs/13-functional-feature-checklist.md` Module 6.                                                                                     | `generateRecurringOccurrences`, `regenerateFutureUnpaid`, `markOccurrencePaid`, `pauseRecurringPayment`, `cancelRecurringPayment`, `restartRecurringPayment`, `reactivateRecurringPayment`, `isOverdueOrDueSoon`, `isReminderEligible`.                                                           | `/recurring`, `/recurring/new`, `/recurring/detail`, `/recurring/detail/edit`, `/recurring/detail/resume`, `/today/dues`, `/future`.                        | `recurringPayments.*`; `recurringOccurrences.*`; `transactions.*`; `recordRecurringPayment`; `reverseRecurringPayment`; safe regeneration; no raw.                                      | D-09 X-4; accounts/categories; payment gates §6.                                                                 | One linked per paid; no duplicate; no double reverse; no silent; paid history; future unpaid only; `isIncome` income; no silent `no-transaction`.             | Unit; integration atomic; E2E lifecycle + occurrences; no duplicate; no orphan.                               | Recurring functional; no original latent `isIncome` bug; no background.                                 |
|   7 | **Loans**                                             | List/create; fields; `isActive`; upfront monthly `tenureMonths`; interest informational; paid count/remaining; paid/unpaid; linked expense; safe reverse; deletion; payment account; D-09 dues/outlook. See `docs/13-functional-feature-checklist.md` Module 7.                                                                                                                                                                                  | `generateLoanInstallments`, `loanPaidCount`, `loanRemainingAmountMinor`, `markLoanInstallmentPaid`, `markLoanInstallmentUnpaid`, `firstUnpaidInstallment`.                                                                                                                                        | `/loans`, `/loans/new`, `/loans/detail`.                                                                                                                    | `loans.*`; `loanInstallments.*`; `transactions.*`; `recordLoanInstallmentPayment`; `reverseLoanInstallmentPayment`; no raw.                                                             | D-09; transactions; payment gates §6.                                                                            | No invented amortization; no original loan-dues gap; no double; no silent; no orphan; linked tx independent.                                                  | Unit; integration; E2E paid/unpaid + delete; dues.                                                            | Loans functional; corrected dues; safe reverse.                                                         |
|   8 | **Investments**                                       | List grouped; 9 types; create/edit/delete; lumpsum/SIP; fields; active/paused; autopay; occurrences; 12-month; mark contributed/reverse; bounced; actual/date; `Investment` category; invested; currentValue; last valuation; no XIRR; `currentValue` only confirmed match; invested not from statement; remembered name. See `docs/13-functional-feature-checklist.md` Module 8.                                                                | `investedValueMinor`, `totalContributedMinor`, `investmentReturns`, `generateInvestmentOccurrences`, `markOccurrenceContributed`, `setInvestmentPaused`.                                                                                                                                          | `/investments`, `/investments/new`, `/investments/detail`, `/investments/detail/edit`, `/investments/detail/holding`, `/email/demat`, `/email/demat/match`. | `investments.*`; `investmentOccurrences.*`; `transactions.*`; `recordInvestmentContribution`; `reverseInvestmentContribution`; no raw.                                                  | D-09; transactions; categories; payment gates §6; demat later.                                                   | No fake returns; no invested current; no silent; no double; no orphan; no invented XIRR.                                                                      | Unit; golden; integration; E2E; backup fields.                                                                | Investments functional; valuation only confirmed; no silent.                                            |
|   9 | **Today dashboard**                                   | Pinned non-card + card due; corrected 7-day; D-08; salary cycle/monthly/custom; income/expense/net; upcoming dues + mark paid + 12m; spending/top categories + breakdown + drill-down; links; 8 configurable sections; profile/settings; privacy; empty. See `docs/13-functional-feature-checklist.md` Module 9.                                                                                                                                 | `flowTotals`, `categoryTotals`, `uncategorizedTotal`, `sevenDayChange`, `totalNonCardBalance`, `creditCardDue`, `netWorthBreakdown`, `salaryPeriod`, `monthPeriod`, `customPeriod`, `upcomingDueItems`.                                                                                           | `/today`, `/today/categories`, `/today/dues`, `/settings/dashboard`, `/profile`, `/settings`.                                                               | read queries; `settings`; occurrences; `record*` payment commands; no screen-local writes.                                                                                              | D-08/D-09; all producers; periods; payment gates §6.                                                             | No hardcoded; no screen-local math; category sum + uncategorized = net; no double; no silent; no invented; corrected known defects.                           | Unit + golden; E2E; no hardcoded; no fake; no silent.                                                         | Today functional; no original inverted known defect; no silent.                                         |
|  10 | **Flow**                                              | Day-grouped list; search tokens + source filters; result detail; category/day filters; hide daily recurring; add/edit; Categories & More; voice/receipt prefill; empty states; safe edit/delete; indexed pagination before large lists; no full scans. See `docs/13-functional-feature-checklist.md` Module 10.                                                                                                                                  | `project*`, `tokens`, `events`, periods, route refs.                                                                                                                                                                                                                                              | `/flow`, `/flow/search`, `/flow/new`, `/flow/detail`, `/flow?date=YYYY-MM-DD`, `/settings/categories*`, `/settings/merchants*`, `/settings/upi-apps*`.      | `transactions.*`; `events` rebuild/read; `rebuildEvents`; indexed ranges; `scanEventsDrift`; pagination later; no raw.                                                                  | transactions; events; master data; smart prefill; pagination gate §6.                                            | events derived only; no silent drift; no dangling; no double; no hardcoded; no silent.                                                                        | Unit; integration rebuild; E2E filters/search; no drift; pagination perf.                                     | Flow functional; no silent; pagination before scale.                                                    |
|  11 | **Analyze**                                           | Ranges; liquid; burn; savings; safe spend; risk; trailing; projected; commitments; cumulative; daily; heat map + month nav + Flow handoff; net-worth; income/expense; category trend; key metrics; yearly; one engine; **Monthly Replay**; **12-month outlook**; empty. See `docs/13-functional-feature-checklist.md` Module 11 + submodules.                                                                                                    | `burnMetrics`, `dailySpend`, `monthlyIncomeExpense`, `historicalAccountBalance`, `historicalNetWorth`, `balanceHistory`, `buildMonthlyReplay`, `lastCompletedMonthStart`, `outlook12Months`, `unpaidCommitmentsThroughMonthEnd`.                                                                  | `/analyze`, `/replay`, `/future`, `/flow?date`, `/today/dues`.                                                                                              | read queries; source + `events`; `rebuildEvents`; `scanEventsDrift`; no screen-local.                                                                                                   | D-08/D-09; dues; transactions; recurring/investments/loans/cards.                                                | One aggregation engine; corrected known defects; no screen-local; no invented; no silent; original scope differences recorded.                                | Unit + golden; E2E; no hardcoded; no silent; EMI/loan clarification.                                          | Analyze + Replay + Future functional; no silent; original unknowns recorded.                            |
|  12 | **Settings, backup and data management**              | Settings root; salary; dashboard; lock; reminders; autopay hour; auto backup; auto email; sender lists; UPI; `hideAutoRecurring`; privacy; palette; timezone/currency; AI `none`; secrets; PDF/OAuth/AI key; backup now; restore; v1 import + v1 export + v2; no silent; `events` rebuild; `/health`; schema migrations; no `repairOrphans`; original Drive separate; reset. See `docs/13-functional-feature-checklist.md` Module 12.            | `Settings`, `defaultSettings`, `settingsRepository`, `applyV1Lists`, v1/v2 codecs, `restoreParsed`, `runMigrations`, `rebuildEvents`, `scan*`, `secrets`.                                                                                                                                         | `/settings`, `/settings/dashboard`, `/settings/categories*`, `/settings/merchants*`, `/settings/upi-apps*`, `/profile`, `/backup`, `/health`.               | `settings.*`; `secrets.*`; backup restore; `rebuildEvents`; `scanOrphans`; `scanAmounts`; `scanEventsDrift`; `recalculateBalances`; `runMigrations`; no raw app writes.                 | D-05/D-06/D-07/D-21/D-22/D-23/D-24/D-28; payment gates §6.                                                       | All-or-nothing restore; no partial; no silent; no unknown keys; no dangling; no silent recalc; no rollback current; no `repairOrphans`; no secret backup.     | Unit round-trip; golden v1/v2; integration atomic; E2E restore; docs check.                                   | Settings/backup/data functional; no silent; known limits.                                               |
|  13 | **Existing smart features**                           | Deterministic-first; `none` AI; optional provider separate; structured validation; human review; persisted candidates; refund matching; statement reconciliation; demat matching; Finance Chat original unreachable non-mandatory. See `docs/13-functional-feature-checklist.md` Module 13.                                                                                                                                                      | `matchRefund`, `reconcileStatement`, `candidateForLine`, `AiProvider`, `ImportCandidate`, `ImportBatch`.                                                                                                                                                                                          | `/flow/new?mode=...`, `/email/transactions`, `/email/statements`, `/email/demat/match`, `/chat` deferred placeholder.                                       | `importBatches.*`; `importCandidates.*`; `secrets`; `transactions.create`; no AI direct writes.                                                                                         | D-13/D-21/D-26; safe transaction; no provider invented.                                                          | No silent; no AI direct write; no invented; no loss; no secret leak; `none` works.                                                                            | Unit fixtures; no direct write; E2E review; no silent.                                                        | Smart features only where original implemented; no Finance Chat requirement.                            |
|  14 | **Existing external integrations**                    | Google sign-in; `gmail.readonly`; `drive.appdata`; Gmail import; sender defaults; dedupe; `isGenuine`; candidate import/edit/bulk; account last4; statement PDF; passwords; scanned; matching; reconciliation; auto statement; notices; demat; receipt; voice; Drive backup; auto backup; auto email; notifications; Siri blocked; no background. See `docs/13-functional-feature-checklist.md` Module 14.                                       | local Google GIS + optional cloud OAuth/refresh (B1/B3); `StatementLineItem`; `matchRefund`; `reconcileStatement`; `SecretRecord`; `jobRuns`; `import*`.                                                                                                                                          | `/email`, `/email/transactions`, `/email/statements`, `/email/demat`, `/email/demat/match`, `/backup`, `/settings`.                                         | `secrets`; `import*`; `jobRuns`; `transactions.create`; backup; no raw.                                                                                                                 | D-05/D-10/D-11/D-12/D-13/D-14/D-15/D-16/D-17/D-21; Google approval; optional cloud path + local-mode separation. | No silent; no duplicate; no direct write; no secret; no silent loss; no closed-tab; no invented original.                                                     | Unit fixtures; mocks; E2E; no silent; no token; no closed-tab.                                                | Original integrations where technically feasible; no Siri; no silent; no background.                    |
|  15 | **Final functional parity audit**                     | Reconcile original F-01…F-35 + screens + native + data + rules + gaps; no silently missing; verify; a11y; performance; known limitations; no `parityMode`; no silent. See `docs/13-functional-feature-checklist.md` Module 15.                                                                                                                                                                                                                   | `docs/archive/*`, `docs/07-risks-and-issues.md`, `docs/11-web-product-acceptance-checklist.md`, `docs/12-performance-report.md`, tests.                                                                                                                                                           | all routes.                                                                                                                                                 | read-only audit; `rebuildEvents`; `scan*`; backup round-trip.                                                                                                                           | all.                                                                                                             | No regression; no silent; no `any`; invariants.                                                                                                               | `npm run verify`, `npm run test:e2e`, docs check, axe, bench, manual.                                         | No feature silently dropped; unknowns recorded; no visual parity requirement.                           |

---

## 6. Preserved Phase 2 engineering gates

These requirements are **not** lost in reorganization. Carry into corresponding modules. Full detail `docs/13-functional-feature-checklist.md` §5 and `docs/11-web-product-acceptance-checklist.md` §Persistence sign-off. **Phase 2 not marked complete. No new schema in this checkpoint.**

1. **Validated atomic payment-state changes.** `record*`/`reverse*`, `transactions.create/remove`, one `rw`. Not enforced for `transactionsRepository.update`. CardPayments separate. No double; no partial.
2. **Payment-to-transaction relationship enforcement.** Stored row authoritative; parent resolves; no dangling `linkedTransactionId`, `cardTransactionId`, `sourceTransactionId`, `feeTransactionId`, `refundedTransactionId`; no shared; no fabricated; no silent unpaid. Current not fully fenced.
3. **Safe linked transaction editing.** Preserve related financial records. Current `transactionsRepository.update` on linked payment can desync `actualAmountMinor`; not blocked. Do not use raw update.
4. **Safe transaction deletion.** Reverse once; un-pay/unlink; no silent unrelated invalidation; no shared reversal; current not fully fenced. `transactions.remove` clears matching occurrences + nullifies `cardPayments`; shared rejected only `reverse*`. Lending/person reversal not complete.
5. **Distinguish intentional transaction-free payments from unresolved legacy links.** `createTransaction:false` -> `no-transaction`; `reversed-unlinked-legacy`; paid-without-link preserved + `unresolvedLegacyLinks`; no fabrication; **not persisted**; `paymentLinkStatus` + migration requires approval. Original app always creates transactions for original paid features; no-transaction is Panam infrastructure.
6. **Controlled raw repository writes.** No app raw tables; no raw bypass; `put`/`bulkPut`, `transactions.put/update/remove`, occurrence raw, `cardPayments`, `applyParsedBackup`, `applyParsedBackupCore`, migrations `db.transaction` not fully restricted; restore/migration controlled internal; no silent.
7. **Indexed pagination before large transaction-list implementation.** Cursor/keyset on `localDate`+`id`; no full scans in render; virtualize >200; indexed ranges; no scale claim without 50k test. `D-28`. Original no pagination; Panam performance gate.
8. **Storage durability limitations.** No persistent guarantee; no eviction safe; no private-browsing safe; no OS-crash/power-loss; local mode has no independent server copy; optional cloud storage is not an independent backup; no auto local backup; no `navigator.locks`; no version-CAS; no `BroadcastChannel`; no streaming backup; `persisted=false`; explicit `persist` no guarantee; quota not reserved; no auto request. Backups recommended.
9. **Backup recovery limitations.** single-tx no rollback; restore replaces DB; no merge/undo; no silent; no partial; `verifyAfter` inside sync; external async not abortable; no `repairOrphans`; no rollback-to; no concurrent external lock; v1 lossy; no secret restore; no original not-backed-up restore; no real power-loss claim. Current `docs/11-web-product-acceptance-checklist.md` B-06 stale rollback wording conflicts; current source no rollback.
10. **Page-termination-during-active-restore inconclusive.** No pre-commit proof; no OS-crash claim; reopen + integrity checked. Simulated abort != real browser termination. No concurrent-external full safety.
11. **`repairOrphans` not implemented.** `scanOrphans` reads tables once; orphans reported read-only; no auto repair; no silent. Approval required.
12. **Proposed-not-implemented approvals.** `repairOrphans`, `navigator.locks`, version-CAS, `BroadcastChannel`, streaming backup, `paymentLinkStatus`, `scanAmounts` negative `accounts.balanceMinor` reclassification, optional stricter restore, no-transaction persisted distinction, `cardTransactionId` semantics X-10. No silent change.
13. **`scanAmounts` / `balanceDiffs`.** integer paise; non-finite; non-safe-integer; prohibited negatives; signed `adjustment` exempt only; negative `accounts.balanceMinor` currently flagged + `balanceDiffs`; legitimate overdraft/overpaid/signed net-lending not restored blockers; `balanceDiffs` informational; no silent recalc. Proposal not implemented.
14. **Restore acceptance.** V2 strict; V1 permissive + report; no unknown keys V2; no dangling; no invalid money; structural inside; `verifyAfter` inside `rw`; sync/IDB only; no external async; `events` rebuilt; settings; no silent.
15. **`events`.** derived; source authoritative; rebuild idempotent; no silent drift; `scanEventsDrift`; no raw silent.
16. **Mandatory feature-level gates not completed.** No Phase 2 complete. No unresolved core persistence blocker for UI development readiness is not same as feature gates done. See `docs/11-web-product-acceptance-checklist.md` §Persistence sign-off. Do not mark Phase 2 complete without evidence.

---

## 7. Checkpoint structure

Each checkpoint is small enough to review and commit independently. Future commits separate; this checkpoint commits docs only.

Every implementation checkpoint includes:

- feature IDs from `docs/13-functional-feature-checklist.md`;
- original mobile behavior + Panam correction/limitation;
- no application-logic rewrite beyond approved feature; no new novel feature; no visual redesign; no new dependency; no unapproved backend/infrastructure change; no original iOS access; no financial rule change;
- unit/integration tests; E2E for new route; no `any`; boundary lint; no silent; no `parityMode`;
- `npm run verify` + `npm run test:e2e` on pinned Node 24.15.0; `node scripts/check-docs-references.mjs`; docs/acceptance update;
- known limitation note `/health` or docs; no silently dropped;
- commit; stop for review; no push.

**Estimated checkpoint count:** **~64 total checkpoints** (1 documentation checkpoint + ~60 implementation + 3 cross-cutting infrastructure + final audit adjustments). Breakdown by module:

| Module                                                 | Estimated checkpoints |
| ------------------------------------------------------ | --------------------: |
| This documentation checkpoint                          |                     1 |
| 1 App shell/onboarding/offline/app lock                |                     3 |
| 2 Accounts                                             |                     4 |
| 3 Transactions + master data                           |                     6 |
| 4 Credit cards + EMI                                   |                     5 |
| 5 Lending                                              |                     4 |
| 6 Recurring + autopay                                  |                     5 |
| 7 Loans                                                |                     3 |
| 8 Investments + demat handoff                          |                     4 |
| 9 Today                                                |                     4 |
| 10 Flow                                                |                     3 |
| 11 Analyze + Replay + Future                           |                     6 |
| 12 Settings/backup/data integrity + PWA offline verify |                     5 |
| 13 Smart features                                      |                     3 |
| 14 External integrations                               |                     6 |
| 15 Final parity audit                                  |                     2 |
| Cross-cutting safe-linked payment + integrity gates    |                     3 |
| **Total estimated**                                    |               **~64** |

**Recommended next implementation checkpoint after review:** choose one owner-approved functional item from the open
module/FI2.0 findings (for example, fresh-statement response compatibility, staged-statement multipart wiring, or the
local candidate approval race) and complete it with targeted verification. Do not broaden into a cloud migration,
production cutover, key-rotation claim, visual redesign, new dependency, or unrelated feature. FP-1.2 remains stopped and
incomplete; app-lock functionality remains a UI-only gate.

---

## 8. Verification and docs discipline

- Full gate: `npm run verify` + `npm run test:e2e` pinned Node 24.15.0; `npm ci` lockfile; no Node 25. `npm run verify` = typecheck → lint → coverage → static build.
- `npm run test:coverage`; `npm run format` only on changed docs/code after review; no new deps. `npm run format:check`.
- `node scripts/check-docs-references.mjs`; active docs in-repo references; no external iOS/migration-workspace refs; archive retained; no historical deletion.
- `docs/11-web-product-acceptance-checklist.md` current; `docs/13-functional-feature-checklist.md` current; known defects + risks preserved; no silently dropped feature; no claim unfinished done; no Phase 2 complete.
- Current baseline `5bc98dc`: FR1 ran typecheck + lint successfully; tests/coverage/build/E2E were **not** rerun by
  FR1 or this documentation cleanup. The supplied 464-test/71-file and 79.72%-branch-coverage figures are reported
  evidence, not a fresh green gate; the retained branch threshold is 80%. Re-run `npm run verify` +
  `npm run test:e2e` before claiming current verification. No broad feature-parity claim.
- Original unknowns recorded; no invented behavior; no silent repair; no silent loss; no novel feature.

---

## 9. Historical infrastructure phases

## 10. Local security and financial integrity integration (SI1)

The local `integrate-security-local` baseline merges FIR10.1 (`6c484e7`) with security S2/S3/S6 (`6131fa4`) without rewriting either track. SI1.1 verified a fresh disposable migration through 015, the integrated backend regressions and the Webpack static export. Migrations 001–015 and the 424-entry functional checklist remain intact. Local vault credential re-encryption was tested with synthetic keys; no hosted credential rotation has been performed. Detailed counts and remaining hosted-only limits are recorded in `docs/14-known-issues.md`.

Original phase infrastructure is **not** discarded; it is subsumed into modules and current baseline. Historical `docs/archive/10-implementation-roadmap.md` retained. Current status above supersedes active sequencing only.

- **Phase 0** scaffolding: done subset; remote CI etc still outstanding; no claim full.
- **Phase 1** domain core: complete tested; no `any`.
- **Phase 2** persistence/migrations/backup: recovery checkpoint + 2A/2B/2B.1/2C/2D; **not complete**; no standalone restart; carry §6 gates. D-07 v1/v2; D-01; no `repairOrphans`.
- **Original Phases 3+** infrastructure/product screens in old roadmap replaced by functional-parity modules §5; no
  novel Phase 12; no visual redesign; no unapproved backend/infrastructure change; no original parity mode; original
  F-28/F-35 etc preserved. The separately implemented optional B1–B5 cloud path is documented in §2.1 and the backend
  plan, not hidden by the historical phase table.
- **D-09 corrections** not discarded. **Known defects/risks** not silently dropped. **D-32 remote CI deferred**; local
  gate authoritative. **D-30 no-backend** and **D-24 sync-not-implemented** remain the historical client-only/local-v1
  baselines; the current optional cloud implementation is annotated in §2.1 and `docs/08-decisions.md`. **D-26
  insurance/FinanceChat out**. **D-11 Google verification open** for public launch. **D-34 service worker in module 1**
  remains implemented as WIP but incomplete/unverified.

## FR6 — regression coverage

### FR6.1 — meaningful domain regression coverage

FR6.1 started from clean local `main` at `663d123`, with S1.2 (`6160bf1`) in its ancestry, on
`refactor-fr6-1-domain-coverage` using Node 24.15.0. The active roadmap had no earlier FR6.1 scope entry;
this checkpoint implements the requested test-only scope. Current tests and coverage were inspected after the
FIR and CR changes rather than relying on FR1's historical figures. Three modules were selected: statement
document parsing, master-data derivation/editing, and financial aggregation. Production code and coverage
thresholds are unchanged.

Ten regression cases were added in `src/domain/import/statementDocument.test.ts`,
`src/domain/services/master-data.test.ts` and `src/domain/services/aggregation.test.ts`. They cover conflicting
and malformed statement metadata, ambiguous account suffixes, invalid dates and amounts, exact source
provenance, duplicate one-paise postings and balance discrepancies; trimmed duplicate master data, flow
exclusions, split shares, signed totals and non-mutating edits; and refund-heavy negative net expense,
payment-method grouping and cumulative comparison across a shorter previous month.

The before figures come from the current pre-change targeted run. The after run covers only the three selected
production modules and passes the unchanged global thresholds (85% statements/functions/lines and 80%
branches).

| Module            | Statements before → after | Branches before → after | Functions before → after | Lines before → after |
| ----------------- | ------------------------- | ----------------------- | ------------------------ | -------------------- |
| statementDocument | 0% → 98.61%               | 0% → 94.02%             | 0% → 100%                | 0% → 100%            |
| master-data       | 0% → 100%                 | 0% → 93.75%             | 0% → 100%                | 0% → 100%            |
| aggregation       | 80.66% → 97.33%           | 66% → 83%               | 85.71% → 100%            | 83.33% → 100%        |

All 28 selected tests passed, including the ten new cases. No genuine defect was reproduced. Real-institution
statement fixtures, remaining malformed/unsupported parser variants, aggregation guard/risk boundaries, and
transaction/investment/email parser cases outside the three-module limit remain future regression work. This
checkpoint did not run the full application suite, build or browser tests and does not mark any functional
checklist item verified. All 424 functional checklist entries are preserved.

### FR6.2 — parallel browser-stability investigation

FR6.2 used the isolated `panam-web-fr62` worktree on `refactor-fr6-2-browser-stability`, fast-forwarded through
both CL3.0 (`663d123`) and the accepted FR6.1 commit (`918266e`). The unrelated FR4 checkout was not touched.
Node 24.15.0 and Playwright 1.65.1 ran a fresh Webpack export (64 routes, 180 precache entries) through the
existing Python static server on `127.0.0.1:3100`, with CI unset, no retries and the existing 30-second test /
5-second assertion timeouts. Engines were Chromium 159.0.8154.6 and Playwright WebKit 27.2 (iPhone 13
emulation) on arm64 macOS 27.2.1.

Only five representative tests were selected on each engine (ten cases): first launch, workspace navigation,
mobile Add, direct Accounts navigation/refresh, and initial service-worker/offline loading. The entire browser
suite was not run. The exact commands were:

```sh
npx playwright test e2e/smoke.spec.ts e2e/offline-pwa.spec.ts --workers=6 --grep 'first launch|navigation reaches|mobile bottom|direct navigation and refresh|initial online load registers'
npx playwright test e2e/smoke.spec.ts e2e/offline-pwa.spec.ts --workers=1 --grep 'first launch|navigation reaches|mobile bottom|direct navigation and refresh|initial online load registers'
```

| Run                       | Result              | Evidence                                                                                                                                                                                                                               |
| ------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Six workers, both engines | 3 passed / 7 failed | 43.4 seconds. All five Chromium cases and mobile WebKit mobile-Add/direct-navigation cases failed before their subject assertions. Captured pages included `Opening Panam…` and `This page couldn’t load`. Python logged broken pipes. |
| One worker, both engines  | 7 passed / 3 failed | 17.4 minutes. Chromium initial-PWA and direct-navigation cases failed, as did mobile-WebKit direct navigation. The direct-navigation cases took 8.2 and 7.1 minutes despite 30-second test timeouts.                                   |

The six-worker failure reproduced immediately, but the serial control also failed and exhibited extreme
wall-clock stalls. Post-run load averages were 38.74, 30.24 and 17.62. This does not establish a parallel-only
cause or distinguish browser/resource contention from static-serving and navigation failures. Broken pipes are
recorded as observations, not a proven root cause. No hydration defect is claimed from tests that did not reach
their hydration assertions. No timeout increase, test-harness change, production change or speculative fix was
made. A later diagnostic repeat should start on an idle host with one engine and browser/request tracing for
the direct-navigation case. All 424 functional checklist entries remain unchanged.

### FR6.3 — repository verification workflow improvements

FR6.3 started from clean local `main` at `bcf552c` (which had advanced from `663d123` during the checkpoint and
was re-based onto), with S1.2 (`6160bf1`) in its ancestry, on `refactor-fr6-3-verification` in an isolated
worktree, using Node 24.15.0. The goal is a clearly layered developer verification workflow without weakening any
acceptance requirement: no production code, financial behaviour, schema, dependency or coverage-threshold change.

New npm scripts separate the layers while `npm run verify` (typecheck → lint → test:coverage → build) and
`npm run test:e2e` stay unchanged: `verify:fast` (typecheck → lint → `docs:check` → `secrets:tracked`),
`verify:frontend` (coverage thresholds + static export), `verify:backend` (`scripts/verify-backend-pg.mjs`),
`verify:browser` (build + Playwright), `verify:release` (all layers + `secrets:staged`), plus
`test:e2e:playwright` (Playwright reusing an existing export) and `docs:check`. Unnecessary `npx` calls were
replaced with installed local executables in `AGENTS.md`, `README.md` and `e2e-pw/global-setup.ts`.

`scripts/verify-backend-pg.mjs` runs the full backend suite serially (`--no-file-parallelism`, per the SI1.1
finding) on a disposable trust-auth PostgreSQL cluster in a temporary directory bound to `127.0.0.1`: binaries
resolve from `PANAM_VERIFY_PG_BIN` or common Homebrew/Postgres.app locations; migrations run via the checked-in
`backend/migrate.mjs`; the runtime roles `panam_b1_app`/`panam_b1_auth`/`panam_b1_vault` plus the independent-writer
stand-in `panam_b1_test_writer` required by `backend/b1.test.ts` are created; the server is stopped and the
directory deleted afterwards. Hosted gates (`PANAM_B21/B22/B23_LIVE_TEST`, `PANAM_B23_BROWSER_TEST`,
`PANAM_B2_ROLLBACK_TEST`, `PANAM_B3_TEST`, `PANAM_S3_TEST_URL`, `NEON_BRANCH_ID`, `DATABASE_URL_UNPOOLED`) are
stripped from the test environment so no hosted service or private credential can be contacted, and the summary
lists every skipped suite with an explicit notice that a local disposable-PostgreSQL run is **not** full backend
acceptance.

Observed results: `verify:fast` passed (typecheck, lint, 30 active documents resolve, secret scan 561 tracked
files); `verify:frontend` passed with the unchanged 85/85/80/85 thresholds and produced the static export
(63 HTML pages, 141 precache URLs, `out/sw-precache.json` manifest); `verify:backend` passed
**116 passed / 0 failed / 7 skipped** across 23 files, with the seven environment-gated suites (browser-sync,
financial-imports, rollback, staged-migration, sync, vault-rotation, workspace) reported skipped; Playwright
collected 57 tests in 18 files and a single chromium smoke case passed in 2.9 s — the full browser suite was not
run in this checkpoint and the FR6.2 parallel-run finding stands. Wiring `docs:check` into `verify:fast` caught
one pre-existing stale reference (`out/sw-precache.json`, a gitignored build artifact) in
`docs/14-known-issues.md`, corrected without losing the historical record.

All acceptance requirements are preserved: coverage thresholds, every test suite, documentation reference checks,
secret scanning, static-export verification, hosted verification requirements (S1.2/CR6 stay blocked) and the
Node 24.15.0 runtime pin. All 424 functional checklist entries are unchanged.

## 11. CR reliability baseline and execution plan

CR1 is documentation-only and establishes the baseline at `0df27372a0096c2bf7c0b487812da9c1a541eabc` on
`reliability-cr1-baseline`; S1.2 (`6160bf1`) is an ancestor. The 424 functional checklist entries are unchanged.
Targeted checks used Node 24.15.0, a Webpack static export and synthetic browser profiles. The standard Turbopack
build still fails before compilation because its worker cannot bind a port, including an elevated rerun; this matches
the existing environment limitation. The Webpack export completed all 64 routes. Relevant local tests passed: 11
frontend tests across `app-init`, storage and restore concurrency; 10 local backend tests across sync, workspace,
quota and maintenance, with four hosted/database-gated cases skipped. The eight-case offline/theme E2E selection
failed because of stale selectors and service-worker activation/cache issues; details and the hydration probe are in
`docs/14-known-issues.md#fp-12-pwa--offline--not-complete-stopped-per-priority-change`. No product behavior is marked
verified by this baseline alone.

### CR2 — Startup, session and hydration

**Classification: Test maintenance complete; local flow already verified; local delayed/session checks passed; multi-worker browser verification remains open.**
CR2.1 repaired the browser contracts in `e2e/helpers.ts`, `e2e/smoke.spec.ts` and `e2e/offline-pwa.spec.ts`. Fresh
local onboarding, Overview refresh, desktop/mobile navigation and theme reload passed in Chromium and mobile WebKit
in the final 18-case serial selection. The local initializer exists in
`src/state/app-init.tsx`; cloud session/workspace gating exists in `src/state/cloud-workspace.tsx`; route loading and
onboarding gates are in `src/components/layout/app-shell.tsx` and `src/app/login/page.tsx`; theme bootstrapping is in
`src/app/layout.tsx`. CR1's selector failures are corrected. No current React #418 reproduction was confirmed: an
isolated Chromium path persisted dark theme, completed local setup, rendered Overview and refreshed directly with no
React #418 or uncaught page error. One concurrent probe logged a chunk-load/socket error and needs an isolated repeat.
CR2.2 adds deterministic delayed IndexedDB and cloud-session checks; its detailed local results follow this section.

**Risk:** no financial defect confirmed; an initialization-order regression could expose an empty dashboard before
the real workspace is ready, or make an offline cloud workspace accessible after session expiry/sign-out. **Depends
on:** preserve session expiry and offline-owner checks. **Narrow scope:** maintain selectors and add deterministic
delayed-open assertions for loading, onboarding, logout and cloud workspace gating. **Acceptance:** Chromium + mobile
WebKit cold launch, delayed
IndexedDB open, dark-theme reload, direct `/today/` and `/accounts/` refresh, no empty-state flash, no #418/page errors,
signed-out offline workspace denied, valid downloaded workspace retained only within the existing session policy.

#### CR2.2 — startup and session reliability verification

At `a2814203f09536e358af61b633f22dccbb805e90` (S1.2 `6160bf1` ancestor), the existing Node 24.15.0 static export
was reused because application and build configuration were unchanged. No production or backend source changed.
Added deterministic tests in `src/state/app-init.test.tsx`, `src/components/layout/app-shell.test.tsx`, and
`src/state/cloud-workspace.test.tsx` for delayed IndexedDB open, suppression of financial content before readiness,
delayed cloud-session/workspace resolution, and offline access denial after sign-out/remount. These passed 9/9.
Added direct `/accounts/` navigation/refresh and React hydration/#418 checks in `e2e/smoke.spec.ts`; existing theme
reload coverage remains. Corrected the valid-but-absent transaction ID expectation to the implemented “Record not
found” contract and made the worker helper tolerate only the intentional controller-change navigation. Affected
serial browser checks passed in Chromium and mobile WebKit after that correction (10/10 unique cases); service-worker
activation rerun passed 2/2.

The originally selected 28-case six-worker suite passed 17/28. With the two new browser cases (30 total), six workers
passed 21/30. Failures were startup assertions while the actual “Opening Panam…” state remained visible, a detached
Add-panel link, service-worker control timeouts, and canceled Next route fetches during direct navigation; no React
hydration mismatch or #418 appeared. The isolated previously failing subset passed 19/22 before test-contract
corrections; the corrected affected serial set passed. The remaining six-worker browser-load instability is tracked
under FR6.2. Browser-process restart and offline cloud access are covered by CR3 below. The functional checklist
still has 424 entries.

### CR3 — Service-worker and offline durability acceptance

CR3 exercises real onboarding and financial writes in the production static export. The persistent-profile tests in
`e2e/offline-durability.spec.ts` close the browser process and launch a new process with the same profile. The loopback
origin drops network connections before relaunch. The browser opens Accounts directly with its cached shell.

The cloud test uses Panam's real guest auth and sync API against disposable local PostgreSQL. It checks the original
transaction IDs and 92,500-paise balance, a durable queued expense, a byte-identical replay after a lost response, and
one committed revision. The signed-out profile stays locked on cold launch, reload and direct transaction navigation.
A second guest in the same browser profile sees only its own downloaded workspace.

The update test serves a second manifest generated by `scripts/generate-sw-precache.mjs` from a changed static document.
The new worker takes control, the new shell opens offline, the old shell and asset caches are removed, and the financial
records and outbox remain intact. `e2e/offline-pwa.spec.ts` retains the activation, cache, offline CRUD and backup checks.
See [CR3 results and limitations](14-known-issues.md#cr3--offline-durability-acceptance-2026-12-11).

### CR4 — Outbox, conflict recovery and device convergence

**Local acceptance passed on Chromium and mobile WebKit.** Each run used two independent IndexedDB replicas of one
synthetic owner and a disposable loopback PostgreSQL server. After concurrent writes, explicit conflict review and
interrupted push and pull, both complete portable workspaces matched the authoritative snapshot at revision 10.
All four financial commands retained their original IDs and effects. Retrying the original publication preserved
the current ledger and epoch.

CR4 reuses the B2 publication and conflict contracts, FIR10 financial regressions, and CR3 cold-restart and lost-reply
evidence. The test harness controls sync timing so both devices can write from a known checkpoint. Both also opened
the cloud-enabled Accounts screen after convergence. Current hosted acceptance remains open.
[CR4 evidence and limits](14-known-issues.md#cr4--sync-integrity-and-device-convergence-2026-12-11)

### CR5 — Quota, maintenance and backup/restore durability

**Local acceptance passed.** Disposable loopback PostgreSQL and mocked object storage verified exact source quota,
concurrent admission, artwork deduplication, failed upload retry, quota recovery and maintenance safeguards.
CR5 fixed one maintenance defect. If an object changed after inventory and the provider's HEAD request failed, cleanup
could treat its age as known and delete it. Cleanup now leaves the object and its metadata eligible for retry on HEAD
errors other than a confirmed 404.

V1 and V2 validation, stable IDs and financial relationships, and transactional replacement are covered by the backup
suites. A second restore that failed inside its transaction preserved the first restore's committed rows. Chromium and
mobile WebKit each preserved the exact native IndexedDB snapshot after an injected quota error during replacement.
The application provides a transaction abort on failure. It offers no post-commit undo. Current hosted and real
storage-exhaustion verification remain open. [CR5 evidence and limits](14-known-issues.md#cr5--storage-and-restore-durability-2026-12-11)

### CR6 — Hosted acceptance and recovery gates

**Classification: Hosted verification blocked.** Existing B2.3 evidence in `docs/backend-b1-setup.md` is synthetic
and covers specific preview scenarios; current CR1 does not verify a hosted origin, current deployment, Neon branch,
production rollback or provider credentials. Remaining hosted recovery, authoritative cutover, retention and resource
measurement gates remain in `docs/14-known-issues.md` and `docs/backend-implementation-plan.md`.

**Risk:** production behavior and recovery objectives remain unknown; local tests cannot certify service configuration,
credential retirement, provider durability or cross-device operation on the current host. **Depends on:** separate
explicit execution authorization and S1.2's hosted containment/key-retirement gates; synthetic workspaces only.
**Narrow scope:** do not access hosted services or credentials during CR1. Later acceptance should verify containment,
session/ownership, sync/recovery, backup/rollback, storage and quotas on isolated synthetic resources, then record exact
deployment and environment evidence. No deployment, production migration, real Gmail, or real-data upload is in scope.

---

## 12. CL — login-first cloud transition series

The **CL series** plans the transition from local-first onboarding with optional cloud connectivity to a
login-first, automatically synchronized, offline-capable cloud mode. **CL1 is documentation-only** (branch
`cloud-cl1-architecture`, base `9e5865c`): the plan lives at
[docs/15-login-first-cloud-architecture.md](15-login-first-cloud-architecture.md). It records the current
auth/onboarding/workspace/migration/sync implementation with exact source paths, the target new-user / returning-user /
new-device / existing-local-user / guest experience, preserved safety requirements, product decisions D-CL-01…09
requiring owner approval, and the CL1–CL12 sequence reconciled with the implemented B1–B5 cloud path and the verified
CR1–CR6 reliability work (reused, not rebuilt). No production code, schema, hosted service, or deployment changed;
the 424-entry checklist is unchanged; hosted verification remains blocked per CR6 and S1.2. CL2 ratifies the decisions;
CL3–CL11 implement the flows; CL12 owns hosted acceptance and cutover gates under separate execution authorization.

### CL3.1 — automatic workspace hydration

Implemented in `cloud-cl3-auto-hydration` from `bcf552c`, following the
[CL3.0 implementation plan](16-cl3-hydration-implementation.md). Online authentication opens a selected, installed
owner cache directly. With an empty local candidate, the app selects an installed cache or downloads and validates
the authoritative cloud workspace. A confirmed missing workspace permits publication of defaults and the standard
21 presets after a fresh local-data check. A concurrent initializer is resolved by downloading its committed
workspace. Explicit local selection and local financial records retain the existing claim and migration paths.

**Local verification:** 43 focused frontend tests and 566 full frontend/domain tests passed across 80 files.
Existing coverage gates passed at 94.53% statements, 86.46% branches, 97.65% functions and 97.44% lines.
Two workspace/sync backend tests passed and two hosted scenarios were skipped. The cloud Webpack export generated
64 static routes. The focused Chromium and mobile WebKit scenarios both passed using independent browser
processes, a dedicated loopback export server and a fresh PostgreSQL 17 cluster per engine. Both preserved exact
transaction IDs, linked account IDs, paise balances, cached pending work and the original local ledger.
Typecheck, targeted ESLint, documentation references, tracked/staged/export secret scans and diff whitespace
checks passed. All 424 functional checklist entries remain unchanged.
[Verification boundaries](14-known-issues.md#cl31--automatic-workspace-hydration)

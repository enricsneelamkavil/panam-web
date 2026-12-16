## 10 — Functional-First Implementation Roadmap

**Depends on:** `08-decisions.md`, `09-web-architecture.md`, `13-functional-feature-checklist.md`
**Ordering principle:** **functional parity before visual refinement.** Database → financial logic → tests → screens; every checkpoint ends green. No checkpoint starts before dependencies pass. No phase starts before its dependencies pass. No original iOS repository is required. **The repository contains the approved optional Neon/PostgreSQL cloud path from B1–B5; this documentation checkpoint changes no cloud infrastructure or deployment.** Future infrastructure changes still require explicit authorization. No new dependencies without approval. No application code is changed by this documentation checkpoint.

**Active feature source:** `docs/13-functional-feature-checklist.md`. Historical infrastructure roadmap retained at `docs/archive/10-implementation-roadmap.md`; historical feature parity target retained at `docs/archive/11-feature-parity-checklist.md`. These are not active requirements. Known defects/risks: `docs/07-risks-and-issues.md`. Persistence sign-off: `docs/11-web-product-acceptance-checklist.md`. Performance: `docs/12-performance-report.md`.

---

## 0. Revised product phases + development approach (product-owner)

### Phase 1 — Panam

Complete **Panam** as a standalone financial management web application. Existing remaining priorities, in order:

1. **Existing mobile backup discovery and restoration.**
2. **Live Google Drive, Gmail and Upstox integration functionality.** (The optional cloud Gmail path exists; live/production authorization and acceptance remain.)
3. **Real cloud authentication.** (Guest/Google owner authentication is implemented in the optional cloud path; production acceptance/cutover remain open.)
4. **Cloud database and cross-device synchronization while retaining offline functionality.** (Migration/ordered sync is implemented; verified authoritative production cutover and full recovery objectives remain open.)
5. **Remaining financial feature parity gaps.**
6. **Owner-led UI/UX redesign.**
7. **FP-15 final verification and production hardening.**

**Functionality first; minimal verification during implementation; comprehensive testing and refinement at the end.** Build complete functional modules, preserve all existing financial functionality and data, use logical commits, and do not mark unverified functionality complete. FP-1.2 remains open for installed PWA and physical devices. FP-1.3 strict app lock is active in the AL1 candidate and awaits AL1.4c. See `docs/14-known-issues.md`. No push; no original iOS access. The active feature checklist remains `docs/13-functional-feature-checklist.md`, currently **424 items with unchanged actual statuses**; FP-15 does not retroactively mark items verified.

**CL2 ratified:** all nine product decisions D-CL-01 through D-CL-09 are approved. No behaviour change. Documentation-only checkpoint. Roadmap and known-issues updated to reflect approved decisions and revised backup scope.

### Phase 2 — Future expansion (deferred)

The **Yours** application and broader personal management platform are deferred to **product Phase 2**. Do not audit, access, or integrate Yours during Phase 1. No Phase-2 product work in Phase-1 checkpoints. This product phase does not mark existing persistence/infrastructure gates complete; §6 below remains required.

### Deployment

- Continue using the **existing Vercel deployment URL**; **no custom domain**; no product renaming/rebranding.
- Preserve working static-export deployment configuration: current Vercel preset **`Other`** (`framework: null`), install `npm ci`, build `npm run build`, output `out`, `trailingSlash`, no `nodeVersion` in `vercel.json`, Node **24.x** in Vercel project settings.
- The optional cloud authentication/database/synchronization path is implemented under `backend/` and enabled only by the documented cloud build/configuration. It has synthetic acceptance evidence, but **no verified authoritative production cutover is claimed**. This documentation update introduces no infrastructure, migration, deployment, or remote change.

---

## 1. Product direction

Panam Web is an independent, local-first web application with an optional cloud-connected mode.

- Complete working functionality before visual design refinement.
- Immediate objective: reproduce every currently implemented feature of the original Panam mobile application in Panam Web at granular level, wherever technically feasible. Source list: `docs/13-functional-feature-checklist.md`.
- **Visual parity is not required.** Functional parity is required where technically feasible. Owner-led UI/UX redesign comes after remaining Phase-1 functionality; no redesign in this checkpoint.
- No new novel product features in functional checkpoints. No unimplemented mobile concepts. No unreachable original experimental features as requirements. No bug-for-bug known-defect reproduction. Panam D-09 corrections preserved; no `parityMode`.
- Do not modify financial rules. Do not rewrite application logic. The optional cloud path follows the approved B0 direction and existing implementation; this roadmap does not authorize new infrastructure, production migrations, or a live-owner cutover. No insurance/server AI or new dependencies without approved decision. Do not access/modify original iOS repository. Do not push. No new features in placeholder-only routes. Phase-2 expansion remains deferred.
- Temporary UI is simple, consistent, responsive, accessible, light/dark capable, modular, replaceable. See §4.

---

## 2. Current baseline (`5bc98dc`)

| Area                 | Status / evidence ----------------------------------------------------------------                                                                                                                                                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commit               | `5bc98dc` (`FR2.3: remove verified unused props and exports`) on `refactor-fr3-docs`; `main` is at the same local commit and is three commits ahead of `origin/main`.                                                                                                                                                                                                               |
| Test/build evidence  | **FIR10.1:** 506 frontend/domain tests passed with 80.18% branch coverage against 80%. All 12 affected backend tests passed, including B1 Google linking. FIR10's eight browser passes and Webpack static export remain the latest browser and build evidence. See §2.2–2.3.                                                                                                        |
| Routes/build         | 59 `page.tsx` route files; no dynamic entity segments; static query-param detail routes. Static output count was not remeasured in FR1/FR3.                                                                                                                                                                                                                                         |
| Phase 0              | Scaffolding subset complete; remote CI and other non-blocking roadmap items remain; not claiming full close.                                                                                                                                                                                                                                                                        |
| Phase 1              | **Complete:** pure tested `src/domain/`; D-09 corrections X-1…X-10; no `any`.                                                                                                                                                                                                                                                                                                       |
| Phase 2              | **Recovery checkpoint + Checkpoint 2A/2B/2B.1/2C/2D; NOT complete.** Feature-level persistence gates remain carried forward.                                                                                                                                                                                                                                                        |
| User-facing screens  | Several modules are partially functional with real persisted data; no module is broadly `Verified`; placeholders do not count as parity. Exact status is tracked per module in `docs/14-known-issues.md`.                                                                                                                                                                           |
| Persistence          | Dexie schema versions + ordered migrations; `UnitOfWork`; transactional repositories/cascades; derived `events`; `scanOrphans`/`scanAmounts`/`scanEventsDrift`; `recalculateBalances`; `rebuildEvents`; AES-GCM `secrets`; backup v1 + v1-compatible + v2; one-`rw` restore with abort and no post-commit rollback; storage helper. `repairOrphans` is **not implemented**.         |
| Payment linkage      | `linked-payments.ts` atomic recurring/investment/EMI/loan commands; safe reversal; `unresolvedLegacyLinks`; `createTransaction:false`. Ordinary linked edits, raw writes, card-payment, and lending paths still have mandatory feature-level gates.                                                                                                                                 |
| Cloud mode           | B1–B5 code exists under `backend/`: guest/Google owner auth, owner-scoped PostgreSQL/RLS, private object storage, explicit workspace migration, ordered revisions/sync, and Financial Imports. Production authoritative cutover, full recovery objectives, and hosted acceptance remain bounded by the B2–B5 evidence/known issues.                                                 |
| Integrations/offline | Local Google/PDF/OCR/voice/Upstox/app-lock adapters exist; optional cloud Gmail/Drive-backed import paths exist. Service-worker registration is enabled. FR6.2 passed the local smoke/offline matrix in both engines, and CL7.1 and CL8 verified local authorization cases. Installed-PWA, physical-device and hosted verification remain open. No closed-tab/background guarantee. |
| Original parity      | Domain + persistence readiness does not count. Functional rows remain partial/unverified as recorded in `docs/13-functional-feature-checklist.md`; the 424-item checklist is unchanged.                                                                                                                                                                                             |

**Current conflicts/limits preserved (not silently fixed):** `repairOrphans` remains absent; payment-state ordinary-write and linked-edit/delete fences are not complete; `cardTransactionId` X-10 is not fully verified; `CardPayment` reversal is separate from `linked-payments`; people/lending linked reversal is incomplete; remaining FI2.0 findings are tracked in known issues; and actual key retirement remains open after S1.2 containment. See `docs/13-functional-feature-checklist.md` §3.1/§5 and `docs/14-known-issues.md`.

### 2.1 FR1 / FR2 / FI2.0 / S1.2 checkpoint record

- **FR1 — completed read-only foundation/codebase audit.** Source findings: local/cloud architecture is present rather than absent; 424 checklist entries are present; service-worker registration is enabled while FP-1.2 remains incomplete; restore has no `rollbackTo`; app lock does not encrypt the ledger; and six active-doc references point to ignored `.vercel/` deployment artifacts. FR1 ran typecheck + lint and the restricted reference scan; it did not run tests, coverage, build, E2E, backend integration, hosted services, or performance profiling.
- **FR2.1 — completed (`10418cd`).** Removed 141 tracked generated visual-review screenshots from `.opencode/review/` and `screenshots/`; added ignore rules so regenerated review output is not tracked. These are generated artifacts, not product fixtures or acceptance evidence.
- **FR2.2 — completed (`954dcf1`).** Removed `date-fns`, `date-fns-tz`, and the unused `src/lib/env.ts`; civil-date arithmetic remains in `src/domain/dates.ts` and browser configuration is read directly by integrations.
- **FR2.3 — completed (`5bc98dc`).** Removed verified unused props/exports without changing financial behavior.
- **FI2.0 — historical source audit.** The audit made no code changes or runtime checks. Principal source-confirmed

---

## 3. FR1 / FR2 / FI2.0 / S1.2 checkpoint record

### 3.1 FR1 — completed read-only foundation/codebase audit

### 3.2 FR2.1 — visual-review screenshot purge

### 3.3 FR2.2 — date-fns removal and env.ts cleanup

### 3.4 FR2.3 — verified unused props/exports removal

### 3.5 FI2.0 — historical source audit

### 3.6 S1.2 — Google verification and guest recovery key

---

## 4. UI/UX design system

- **Typography:** variable-intercept type scale; 4pt vertical rhythm; `h1`-`h6` headers; `base` type size 16px; `small` type size 12px; `caption` type size 10px; light/ dark mode type scales.
- **Color:** semantic tokens: `color-background`, `color-surface`, `color-on-background`, `color-primary`, `color-primary-hover`, `color-error`, `color-success`, `color-warning`; `gray-50` through `gray-900`; `state-success`, `state-warning`, `state-error`; `link-primary`; `icon-muted`.
- **Spacing:** 4pt scale; `spacing-0` (0px) through `spacing-12` (48px); `radius-0` through `radius-4`; `elevation-0` through `elevation-4`.
- **Icons:** `lucide` set; `icon-24` through `icon-48`; `icon-state` for active/warning/error.
- **Controls:** shadcn-compatible; `ui-input`, `ui-select`, `ui-button`, `ui-dialog`; focus-visible outlines; `size-0` through `size-4`.
- **Responsive:** mobile-first breakpoints: `sm` (640px), `md` (768px), `lg` (1024px), `xl` (1280px), `2xl` (1536px).
- **Dark mode:** `color-scheme: dark`; `media` `(prefers-color-scheme: dark)`; `class` `dark` on `<html>`.
- **Accessibility:** `aria-label` on interactive elements; `role` attributes where appropriate; keyboard focus management; skip links.

---

## 5. FP-1.2 offline and FP-1.3 app lock

FP-1.2 remains open for installed-PWA and physical-device coverage. FP-1.3 uses the strict AL1
gate in the candidate. [AL1 implementation and release status](#al1--local-app-lock-security-prerequisites)

---

## 6. Functional coverage gates

- **424 functional checklist entries** remain the authoritative gate
- **No checkpoint** marks items verified without passing the full test suite
- **Typecheck + lint** must pass before any E2E or browser verification
- **Coverage thresholds** preserved at 85% statements/functions/lines and 80% branches (global)
- **All 566 frontend/domain tests** must pass for any browser/E2E advance
- **S1.2 containment** gates remain active; no hosted credential or production data access

---

## 7. CL2 ratified product decisions

- D-CL-01 through D-CL-09: all approved, documentation-only
- No behaviour change
- Roadmap updated to reflect approved decisions

---

## 7a. M0.1 — Investment accounting policies (ratified)

- Investment accounting policies MD01–MD13 are ratified in `docs/investment-model-integration-plan.md` §5 (M0.1 commit).
- MD01–MD12 are owner-approved application accounting conventions; MD13 is the owner's explicit simplicity constraint with a proposed engineering interpretation (distinguished from the requirement).
- These are application accounting conventions, not a statutory tax-compliance guarantee.
- Milestone numbering M1–M9 in `docs/investment-model-integration-plan.md` §9 is preserved.
- No behaviour change; documentation-only checkpoint; all 424 functional checklist entries unchanged; coverage thresholds, security decisions and the AL1 deployment hold are preserved.

## 7b. INT1 — M1 investment identity + FI2 Gmail intake integration (accepted locally)

Integrated the two locally accepted feature branches onto the approved baseline `26b4e4b` on a
temporary integration branch, then fast-forwarded `main`. Accepted commits preserved in order:
M1 `d6922d7`, `8c8db3a`, `a47ea73` (fast-forward, no divergence) and FI2 `1ae0520`, `3023762`,
`7f742fb` (merge commit; the branches touch disjoint files, so the merge was conflict-free).
Milestone numbering M1–M9 (`docs/investment-model-integration-plan.md` §9) and all 424 functional
checklist entries are unchanged.

**Integrated status (local acceptance only; nothing is hosted-verified):**

- **M1 investment security identity — locally complete.** Optional `isin`/`symbol` with
  deterministic validation (`src/domain/import/securityIdentity.ts`), explicit clearing through the
  `EntityPatch` repository contract (investment repositories only — no unrelated entity update
  semantics broadened), conservative account-scoped demat matching with ambiguous-match review, no
  owner-wide ISIN uniqueness, no automatic merging/reassignment, Dexie schema v2 (additive),
  V1/V2 backup compatibility, Migration `017_investment_security_identity.sql`, and real
  loopback-PostgreSQL identity synchronization tests (`backend/sync-pg.test.ts`,
  `backend/workspace-encode.test.ts`).
- **FI2.1/FI2.2 — existing foundations locally accepted.** Persistent same-account Gmail
  authorization (server-side refresh tokens, same-subject binding) and sender-only rules with
  optional subject/target were verified unchanged; the accepted FI2 commits touched only
  `backend/financial-imports.ts` and its tests.
- **FI2.3.1 retrieval deduplication — locally complete.** `stageMatch` records a sibling rule's
  association without re-retrieving message content; loopback regression test asserts one content
  read with both rule associations retained.
- **FI2.5 shared statement password reuse — locally complete.** Bounded reuse verified
  behaviorally: `LIMIT 4` saved-password candidates + `slice(0, 5)` total attempts, scope ordering,
  Gmail/manual credential compatibility, and credential deletion preserving other credentials and
  financial records (`backend/unlock-proofs.test.ts`).
- **Pending:** FI2.3.2 independent classification, FI2.4 unified workflow, M2–M9. FI2.16 remains
  dependent on investment accounting completion (M2–M9). Hosted security and deployment acceptance
  remain blocked (S1.2/CR6 + AL1 deployment hold).

**B3 hosted-gate assertion finding (inspected, intentionally unchanged):** the hosted-gated
`backend/financial-imports.test.ts` B3 case expects `contentReads = ["matched","matched"]`. Fixture
analysis shows both reads are the same rule's rolled-back failed-attachment attempt followed by a
successful retry — not sibling-rule re-retrieval, which contributes zero reads under both the
baseline and accepted `stageMatch` (the by-`gmail_id` staged lookup predates the FI2 branch). The
assertion therefore remains correct under the accepted deduplication behavior; changing it to a
single-read expectation would be a false expectation, so it was preserved.

**Combined verification (Node 24.15.0, disposable loopback PostgreSQL):** `verify:fast` (typecheck,
lint, docs:check 36 documents 0 unresolved, secrets:tracked), `verify:frontend` (742 tests passed,
93 files; coverage 94.53% statements / 86.82% branches / 97.69% functions / 97.44% lines vs
85/80/85/85 thresholds; Webpack-free static export completed and `sw-precache.json` generated with
144 shell entries), `verify:backend` (143 passed, 0 failed, 7 established environment-gated
skips), `secrets:staged`, and `git diff --check` all pass. Integration-only correction: the
embedded `cl11-m02-integration-worktree/` checkout (like `.vercel/**` before it) was added to
eslint `globalIgnores` because its copied prebuilt vendor bundles (`public/ocr/*`,
`pdf.worker.min.mjs`) are not project source and previously broke `eslint .` from the repository
root. The worktree itself was not modified. The AL1 deployment hold remains active
(`next.config.ts` hosted-build guard + `vercel.json` `PANAM_HOSTED_BUILD=1`).

---

## 8. FR6 — regression coverage

### 8.1 FR6.1 — meaningful domain regression coverage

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
| Six workers, both engines | 3 passed / 7 failed | 43.4 seconds. All five Chromium cases and mobile WebKit mobile-Add/direct-navigation cases failed before their subject assertions. Captured pages included `Opening Panam…` and `This page couldn't load`. Python logged broken pipes. |
| One worker, both engines  | 7 passed / 3 failed | 17.4 minutes. Chromium initial-PWA and direct-navigation cases failed, as did mobile-WebKit direct navigation. The direct-navigation cases took 8.2 and 7.1 minutes despite 30-second test timeouts.                                   |

The six-worker failure reproduced immediately, but the serial control also failed and exhibited extreme
wall-clock stalls. Post-run load averages were 38.74, 30.24 and 17.62. This does not establish a parallel-only
cause or distinguish browser/resource contention from static-serving and navigation failures. Broken pipes are
recorded as observations, not a proven root cause. No hydration defect is claimed from tests that did not reach
their hydration assertions. No timeout increase, test-harness change, production change or speculative fix was
made. A later diagnostic repeat should start on an idle host with one engine and browser/request tracing for
the direct-navigation case. All 424 functional checklist entries remain unchanged.

### FR6.2 diagnostic repeat and harness correction (2026-12-11, later the same day)

The repeat ran in the isolated `panam-web-fr62` worktree on `refactor-fr6-2-browser-stability` from clean
`main` `663d123` (S1.2 `6160bf1` and FR6.1 `918266e` ancestors) with Node 24.15.0, Playwright 1.65.1,
Chromium and mobile WebKit, CI unset, zero retries, and an isolated static-server port, while an unrelated
Codex CL3.1 session used a separate worktree. The unrelated FR4/CL3.1 checkouts were not touched.

With the unchanged contracts, a 12-case subset (first launch, workspace navigation, mobile Add, direct
navigation/refresh, initial service-worker/offline loading, service-worker update; both engines) reproduced
the instability: serial 12/12 (18.1s) versus six workers 8/12 (18.5s). All four failures were Chromium —
three cold-boot gates still showing the real "Opening Panam…" state past the 5-second default expect window,
and one 15-second service-worker control timeout. That identifies the earlier six-worker clusters as
contention-amplified test-contract gaps, not application defects.

Corrected test-harness code only: new deterministic `e2e-pw/static-server.mjs` replaces
`python3 -m http.server` in `playwright.config.ts` (same files, directory redirects, 404s and HEAD; verified
by request matrix including query strings and traversal; explicit `immutable`/`no-cache` headers instead of
mtime-based heuristic caching; no per-connection threads; `PANAM_E2E_PORT` may rename the default 3100 port);
`e2e/helpers.ts` now polls the service-worker controller state and then re-loads once, requiring the activated
controller on the settled document (15-second activation window unchanged), and `completeOnboarding` settles
the app's `controllerchange` reload before returning; `e2e/smoke.spec.ts` requires the open "Add transaction"
dialog before using its link; the first cold-boot assertion in onboarding and the root redirect uses one
20-second gate — strictly inside the 30-second test budget so a genuinely stalled boot still reports the
assertion with a page snapshot. No blanket timeout increase, no retries, no deleted tests, no worker-count
reduction, and no production change.

Final verification, one run per mode: targeted repeat of the previously failing mobile-WebKit service-worker
update case 1/1 (3.0s); subset serial 12/12 (18.3s); subset with six workers 12/12 (8.8s); full
`smoke.spec.ts` + `offline-pwa.spec.ts` matrix (30 cases) serial 30/30 (42.9s) and with six workers 30/30
(18.9s). Detached-Add-link and aborted-route-fetch failures did not reproduce after the corrections.
Residual risk: heavy unrelated host load can still stall any browser run, as observed in this checkpoint's
own intermediate debugging; it is recorded in `docs/14-known-issues.md` §FR6.2. All 424 functional checklist
entries remain unchanged.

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

Observed results: `verify:fast` passed (typecheck, lint, 30 active documents resolve, secret scan 566 file(s)); `verify:frontend` passed with the unchanged 85/85/80/85 thresholds and produced the static export (63 HTML pages, 141 precache URLs, generated service-worker manifest); `verify:backend` passed **116 passed / 0 failed / 7 skipped** across 23 files, with the seven environment-gated suites (browser-sync, financial-imports, rollback, staged-migration, sync, vault-rotation, workspace) reported skipped; Playwright collected 57 tests in 18 files and a single chromium smoke case passed in 2.9 s — the full browser suite was not run in this checkpoint and the FR6.2 parallel-run finding stands. Wiring `docs:check` into `verify:fast` caught one pre-existing stale reference (the gitignored service-worker manifest) in `docs/14-known-issues.md`, corrected without losing the historical record.

All acceptance requirements are preserved: coverage thresholds, every test suite, documentation reference checks, secret scanning, static-export verification, hosted verification requirements (S1.2/CR6 stay blocked) and the Node 24.15.0 runtime pin. All 424 functional checklist entries are unchanged.

## 9. CR — reliability verification series

CR1 is documentation-only and establishes the baseline at `0df27372a0096c2bf7c0b487812da9c1a541eabc` on `reliability-cr1-baseline`; S1.2 (`6160bf1`) is an ancestor. The 424 functional checklist entries are unchanged. Targeted checks used Node 24.15.0, a Webpack static export and synthetic browser profiles. The standard Turbopack build still fails before compilation because its worker cannot bind a port, including an elevated rerun; this matches the existing environment limitation. The Webpack export completed all 64 routes. Relevant local tests passed: 11 frontend tests across `app-init`, storage and restore concurrency; 10 local backend tests across sync, workspace, quota and maintenance, with four hosted/database-gated cases skipped. The eight-case offline/theme E2E selection failed because of stale selectors and service-worker activation/cache issues; details and the hydration probe are in `docs/14-known-issues.md#fp-12-pwa--offline--not-complete-stopped-per-priority-change`. No product behavior is marked verified by this baseline alone.

## 10. CL — login-first cloud transition series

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
CL11.4 local verification (`cloud-cl11-sync-correctness`, `b6b4193`): frontend 716/0 with thresholds 85/80/85/85,
backend 127 passed / 0 failed / 17 skipped on disposable loopback PostgreSQL (`sync-pg.test.ts` 10/10 in isolation;
shared-database beforeAll 409 is a harness artifact, not a defect), static exports valid, deployment hold active;
browser verification blocked (no Chromium/WebKit binaries). Functional checklist 424 unchanged. No confirmed production
defects; hosted acceptance remains pending separate authorization.

## 11. CR reliability baseline and execution plan

CR1 is documentation-only and establishes the baseline at `0df27372a0096c2bf7c0b487812da9c1a541eabc` on `reliability-cr1-baseline`; S1.2 (`6160bf1`) is an ancestor. The 424 functional checklist entries are unchanged. Targeted checks used Node 24.15.0, a Webpack static export and synthetic browser profiles. The standard Turbopack build still fails before compilation because its worker cannot bind a port, including an elevated rerun; this matches the existing environment limitation. The Webpack export completed all 64 routes. Relevant local tests passed: 11 frontend tests across `app-init`, storage and restore concurrency; 10 local backend tests across sync, workspace, quota and maintenance, with four hosted/database-gated cases skipped. The eight-case offline/theme E2E selection failed because of stale selectors and service-worker activation/cache issues; details and the hydration probe are in `docs/14-known-issues.md#fp-12-pwa--offline--not-complete-stopped-per-priority-change`. No product behavior is marked verified by this baseline alone.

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

## 13. CL3.1 — automatic workspace hydration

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

### CL4 — login-first application gating

Implemented on `cloud-cl4-login-first` from accepted CL3.1 at `d58abbc`. Cloud entry uses the same session
authorization check on sign-in and protected routes. Google is primary and guest sign-in is secondary.
A missing or expired online session leads to sign-in. The protected layout waits for authorization, owner
resolution, CL3.1 workspace hydration or reuse, and local database readiness before mounting the financial
shell. A restored browser page rechecks authorization before presenting the workspace. The existing offline
authorization and explicit original-workspace selection rules continue to apply. The default export retains
local onboarding.

**Local verification:** 64 affected tests passed across 7 files. The full frontend/domain run passed 579 tests
across 81 files. Coverage passed at 94.53% statements, 86.46% branches, 97.65% functions and 97.44% lines. Fresh
cloud-enabled and default Webpack exports each generated 64 static routes. Chromium and mobile WebKit passed
all six CL4 scenarios, including service-worker-controlled reload, authorized and expired offline access, and
cross-tab logout. Both engines also passed the CL3.1 hydration and original-ledger preservation scenarios.
Typecheck, targeted ESLint, documentation references, tracked/staged/export secret scans and whitespace checks
passed. All 424 functional checklist entries remain unchanged.
[Verification limits](14-known-issues.md#cl4--login-first-application-gating)

### CL5 — explicit local workspace migration

Implemented on `cloud-cl5-local-migration` from `fe9059b`. A signed-in owner with local financial records
and an eligible cloud workspace sees a review offer. Review validates the portable snapshot and reports
record counts, net worth and card debt. Confirming transfers the reviewed snapshot through the existing
staged publication flow. The source is checked again under an IndexedDB read transaction before the
publication request. The verified server receipt and installed replica are required before the user can
open the cloud copy. The original workspace and its explicit selection are preserved.

**Local verification:** 61 affected tests passed. Full frontend coverage passed with 595 tests across
82 files at 94.53% statements, 86.46% branches, 97.65% functions and 97.44% lines.
`verify:fast` passed. `verify:backend` passed 116 tests with seven hosted-only skips. The
`verify:frontend` coverage step passed, and Turbopack could not bind its worker port on either attempt.
A fresh Webpack cloud export generated 64 static routes and passed the export secret scan. Chromium and
mobile WebKit passed the isolated migration scenario on loopback PostgreSQL, including cancellation,
stale review, an interrupted publication acknowledgement, and exact ledger and relationship preservation.
Staged secret checks and diff whitespace checks passed. All 424 functional checklist entries are
unchanged. [Migration limitations](14-known-issues.md#cl5--explicit-local-workspace-migration)

### CL6 — safe workspace conflict resolution

The signed-in workspace gate verifies cloud availability for meaningful original local data. An
owner-bound cloud receipt and a validated download identify coexistence. Only an authenticated,
owner-matched absence permits the CL5 migration offer. The review uses CL5 record counts, net worth
and card debt and keeps the financial shell closed until the user chooses a workspace. Matching counts
and balances do not decide which history to open.

The user can continue with the cloud workspace, open or export the original, or cancel. Opening a
workspace compares the reviewed local records, cloud ID, digest and revision, and device bindings under
the current session. The original and the owner’s cloud replica stay separate. An installed replica
retains its queued commands, conflicts and checkpoint. Backup continues to offer explicit switching
between workspaces. Canceling a review opened from Backup returns to the authorized original view
without saving a workspace preference.

**Local verification:** On Node 24.15.0, 608 frontend/domain tests passed. Coverage was 94.53% statements,
86.46% branches, 97.65% functions and 97.44% lines. `verify:fast` passed and `verify:backend` passed 116
tests with seven environment-gated skips. The `verify:frontend` build step hit the known Turbopack
worker-port failure inside and outside the sandbox. Default and cloud-enabled Webpack builds both
generated 64 static routes. The FR6.2 harness passed CL6 conflict review, CL3.1 hydration and CL5 migration
in Chromium and mobile WebKit on disposable loopback PostgreSQL, for six passes total. The staged and export
secret scans and whitespace checks passed. All 424 functional checklist entries remain unchanged.
[CL6 limits](14-known-issues.md#cl6--safe-workspace-conflict-resolution)

### CL7.0 — offline authorization policy review

Reviewed on `cloud-cl7-offline-policy` from accepted CL6. No production change. Offline access already
uses the remaining fixed server session lifetime and only an installed, selected owner cache; no
authorization rebuild is required. The current seven-day value is an implicit Better Auth default
because Panam uses `disableRefresh: true`; replay retention currently has no horizon. The policy, replay
decision, narrow revalidation hardening and required regression tests are recorded in
[docs/17-cl7-offline-authorization.md](17-cl7-offline-authorization.md).

### CL7.1 — offline authorization and revalidation

D-CL-10 fixes authorization at seven days from session issuance, with offline access sharing that expiry
and no sliding renewal. D-CL-11 retains pending commands through expiry, sign-out and rejection and resumes
automatic replay under a valid same-owner session. D-CL-12 keeps the marker as an application access gate
and leaves app lock and at-rest encryption deferred. [Decision register](08-decisions.md#6-approval-record)

The new focus and online regressions reproduced a stale owner-A mount on `e8cb1c0`. The gate now coalesces
events during validation, suppresses superseded results and rechecks the session before opening an installed
cloud cache online. The cache can still open under an eligible offline marker if the connection fails during
the pre-mount check. An explicit rejection clears cached authorization even when the next check runs offline.

On Node 24.15.0, `verify:fast` passed. `verify:frontend` passed 620 tests with coverage of 94.53% statements,
86.46% branches, 97.65% functions and 97.44% lines. Its Turbopack build hit the known worker-port failure
inside and outside the sandbox. Webpack exported all 64 static routes in both local and cloud mode.
`verify:backend` passed 117 tests with seven environment-gated skips. All 424 functional checklist entries remain.

Chromium and mobile WebKit passed six serial cases on disposable loopback PostgreSQL using the FR6.2 harness.
The four CR3 persistent-profile cases ran with service workers enabled and covered cold launch, reload, worker
upgrade, expiry, sign-out, and owner isolation. Expiry and a different owner left the original queue intact.
Same-owner recovery replayed the same command through an interrupted acknowledgement and converged at the next
revision with exact amounts. Two separate convergence cases exercised existing sync conflict handling.
Tracked, staged and both export secret scans and `git diff --check` passed.

### CL8 — safe logout and account switching

The cloud session gate locks this browser profile and invalidates in-flight workspace work before attempting
server logout. The existing storage event propagates the lock across tabs. The lock survives offline launch,
reload and direct navigation. An unconfirmed server sign-out is retryable from login. Explicit sign-in
clears the previous cookie and verifies a fresh session before opening an owner-bound workspace. The
seven-day expiry and automatic same-owner replay rules remain in force.

Guest recovery continues to use the existing code and owner binding. A stale session cookie is rejected on
guest signup, including after revocation by recovery on another device. CL6 still preserves caches when the
installed and authoritative workspace identities differ. See [CL8 known issues](14-known-issues.md#cl8--logout-account-switching-and-session-recovery).

Verification started from clean `08bd7bc` with S1.2 (`6160bf1`) in its ancestry. On Node 24.15.0,
`verify:fast` passed and the backend suite passed 119 cases with seven environment-gated skips.
The frontend suite passed 624 cases, including all 620 baseline tests. Coverage was 94.53% statements,
86.46% branches, 97.65% functions and 97.44% lines. Turbopack failed to bind its worker port inside
and outside the sandbox. The Webpack fallback exported all 64 routes in both local and cloud modes.
All 424 functional checklist entries were preserved.

Ten serial Chromium and mobile WebKit cases passed across the CL4 and CR3 fixtures. The service-worker
cases verified cold launch, reload, history, direct navigation and cross-tab logout. The A → B → A test
held B's synchronization requests open at logout, checked that they disconnected, and showed A's exact
pending command replay at revision one after recovery. Both installed ledgers and the original ledger
retained their balances, record IDs and links. The device bindings and B's pending command were also retained.

### CL9 — guest recovery and Google account linking

The cloud profile explains guest access and offers explicit recovery-code issuance and replacement. New codes
appear once and support copy and a separate plain-text download. Login redeems codes through the existing
single-use transaction and shows the replacement. If the redemption response is lost, the login screen checks
the new session's existing owner binding without provisioning a workspace and lets the user open that same
workspace to issue another code. See [CL9 known issues](14-known-issues.md#cl9--guest-recovery-and-google-account-linking).

Google linking starts explicitly from the guest profile. The browser holds workspace access until it verifies
the original guest or the same owner signed in with Google. Returning to the guest cancels pending link
callbacks. The existing verified provider subject, collision checks and atomic guest upgrade preserve the
financial owner and workspace. Successful linking invalidates the guest recovery code and revokes guest
sessions. The provider request uses identity scopes. Gmail verification stays locked.

Verification used Node 24.15.0 from clean `f83218e` with S1.2 (`6160bf1`) in its ancestry.
`verify:fast` passed. All 624 frontend/domain tests passed at 94.53% statement, 86.46% branch,
97.65% function and 97.44% line coverage. Turbopack failed to bind its worker port inside and outside
the sandbox. The Webpack fallback exported all 64 routes in both local and cloud modes.
`verify:backend` passed 122 tests on
loopback PostgreSQL, with seven hosted cases skipped. Six focused serial Chromium and mobile WebKit cases
passed. Recovery and linking preserved exact record IDs, signed paise balances, transaction account links,
workspace identity and the authoritative revision. The linking cases checked owner-bound caches, pending
commands and conflict records. The CL8 cross-tab logout and same-owner replay regression also passed. All
424 functional checklist entries remain. Tracked, staged and both export secret scans and
`git diff --check` passed.

### CL10.1 — preferences classification and backup inventory

Documentation-only checkpoint on `cloud-cl10-preferences-backup` from accepted `d163e93` (CL9, S1.2
`6160bf1` in ancestry). The field-level preference inventory and backup functionality inventory live in
[docs/18-cl10-preferences-backup-inventory.md](18-cl10-preferences-backup-inventory.md). Verified current
state: the entire `settings` row (including lock preferences) synchronizes, publishes, hydrates and rides
in V2 backups; theme and sidebar stay in `localStorage`; secrets, `meta` and the master key never leave
the device; on-open scheduled Drive backup exists (D-12, default off) while backup history does not exist.
Eight gaps (G1–G8) and seven unresolved decisions (UD-1–UD-7, including lock-preference scope, the fate of
`autoBackup*` fields, and the Drive mobile-backup discovery tension with D-CL-09) are recorded for owner
approval before CL10.2. CL10.1 was documentation-only and kept all 424 functional checklist entries.

### AL1 — local app-lock security prerequisites

Main contains AL1 through AL1.4c and the CL10.2 integration. Hosted acceptance and the deployment hold remain open.

- **AL1.1 — Local key initialization, complete.** Select and commit the authoritative key in an
  IndexedDB transaction before encrypting secrets. Preserve existing keys and ciphertext. An
  unavailable original key requires a separate recovery decision.
- **AL1.2a — Feasibility complete.** The existing settings and unbound WebAuthn cannot establish local
  enrollment or owner recovery. Separate local readiness from verified recovery.
- **AL1.2b — Readiness and enrollment.** Gate financial rendering and CL6 review/export on
  workspace-specific readiness and passphrase authentication.
- **AL1.2c — Bounded recovery.** An eligible direct Google
  owner can replace a forgotten or unreadable passphrase on an installed cache or bound original
  with a verified enrollment and usable master key. Guest-linked and provenance-ambiguous
  identities remain ineligible. See [the recovery contract](19-al12c-app-lock-recovery.md).
- **AL1.3 — Verified device authentication.** Local passphrase verification authorizes device
  enrollment, replacement and removal. The app verifies WebAuthn assertions for the exact local
  enrollment, including for an authorized offline cache. [Device authentication](20-al13-device-authentication.md)
- **AL1.4b — Strict migration candidate.** The ordinary local and cloud builds use strict readiness.
  The legacy assertion and readiness switches were removed. AD01–AD06 govern migration and
  unsupported states. On Node 24.15.0, both Webpack exports generated 60 document routes
  (sw-precache manifest; 143 precache assets, none missing). Focused verification passed 198 frontend
  tests, 17 B1 tests on disposable PostgreSQL, and 17 Chromium and mobile WebKit browser cases with
  synthetic data. The cloud virtual-authenticator case requires Chromium CDP.
  [Owner decisions](08-decisions.md#al14b-owner-approved-app-lock-decisions)
- **AL1.4c — Integrated verification complete.** Full matrix verified using OpenCode on branch
  `cloud-cl10-preferences-backup` (HEAD `fc55092`, clean tree). `npm run verify:fast` (typecheck,
  lint, docs references, tracked secrets), `verify:frontend` (678 tests / 86 files; coverage
  statements 94.53%, branches 86.46%, functions 97.65%, lines 97.44% vs thresholds 85/85/80/85),
  `verify:backend` (125 passed / 0 failed / 7 environment-gated on disposable loopback PostgreSQL),
  tracked + staged secret scans, and `git diff --check` all pass. Static exports verified for both
  local-only and cloud-enabled configurations (60 document routes each, 143 precache assets, 0
  missing, export secret scans pass; deployment hold intact, no deploy). Service-worker-controlled
  browser evidence (new regression spec `e2e/app-lock-sw-controlled.spec.ts`, synthetic databases,
  actual `navigator.serviceWorker.controller` assertions): Chromium local 8/8, WebKit local 8/8,
  Chromium cloud 2/2, WebKit cloud 1 passed / 1 failed (cloud offline cold-launch session
  initialization shows a WebKit-specific gap; not a confirmed production defect). Migration and data
  preservation (AD01–AD06): 49 app-lock/migration unit tests pass, cloud readiness E2E 7/7 on
  Chromium including virtual-authenticator enrollment. Physical authenticator, installed PWA and
  hosted verification remain open (manual acceptance checklist in known issues). The Vercel
  configuration and Next.js build guard hold the branch until AL1.4c passes and integration is
  separately approved. CL10.2 uses the integrated strict AL1 baseline.
  [Known issues](14-known-issues.md#al1--local-secret-initialization-and-app-lock-migration)
- **DEP1 — Local browser acceptance.** The loopback HTTP fixture resolves the historical
  WebKit interception failure and verifies controlled cloud startup, offline app lock and
  owner isolation on Chromium and Playwright WebKit. A restricted hosted build remains a
  separate approval. [DEP1 evidence](14-known-issues.md#dep1--webkit-service-worker-app-lock-acceptance)

### CL10.2 — owner preferences and device boundaries

Implemented UD1–UD7 from `fcae8bc` with AL1 and S1.2 in ancestry. The shared projection and the
existing revision and review flow preserve independent preference groups. The destination retains
device preferences and local protection across owner hydration, sync, and portable restore.
Workspace v1 and V2 backup formats keep their compatible shapes. Device job history is excluded
from the owner workspace. The 424 functional checklist entries are unchanged. CL10.3, CL11 and
hosted acceptance remain open under the AL1 deployment hold.
[Classification and compatibility details](18-cl10-preferences-backup-inventory.md)

Node 24.15.0 verified 684 frontend tests and 127 disposable PostgreSQL backend tests.
Seven backend tests remained environment-gated. Coverage measured `src/domain` only
(94.53% statements, 86.46% branches, 97.65% functions, 97.44% lines).
The standard frontend verification hit the known Turbopack worker-port failure. The
Webpack fallback completed both local and cloud exports with 64 build entries and 187
precache URLs each. All precache references resolved and both export secret scans passed.
All 14 targeted Chromium and mobile WebKit cases passed, including two-replica sync and
service-worker-controlled cold offline launches using the real loopback cloud API. Four
additional Chromium AL1 recovery and virtual-authenticator cases passed with synthetic identity.

### CL10.3 — simplify portable backup and retire scheduled backup functionality

Implemented D-CL-09 (manual backup download + restore only; no cloud backup system, no
Google Drive integration, no scheduled backups) on `cloud-cl10-preferences-backup` from
accepted CL10.2 (`0fd58f5`, AL1 + S1.2 in ancestry). Original iOS source was unavailable
for direct verification; the archived mobile audit (`docs/archive/`) was used as
historical evidence, and the existing narrow legacy iOS Google Drive discovery/import
path was conservatively retained. No external-repository access, no push, no new
migration architecture, no new backup format, no schema migration.

**Removed (CL10.3):**

- Automatic scheduled backup execution: `autoBackup` branch removed from
  `processOnOpenIntegrations` (`src/data/repositories/on-open-integrations.ts`).
  `autoBackupEnabled`/`autoBackupHour` remain as dormant compatibility fields and
  never trigger Drive upload; no closed-tab/background/service-worker scheduling
  exists (FP-ST-034 preserved).
- Scheduled backup settings UI: "Enable automatic backup checks" / "Auto backup hour"
  removed from the Settings Automation card (`src/components/settings/settings-screen.tsx`);
  autopay, daily reminder, and auto email fetch controls unchanged.
- Backup-specific on-open jobs: none beyond the retained on-open integrations; `jobRuns`
  storage and the `autoBackup` job-id mechanism unchanged.
- Ordinary web Google Drive backup upload: `uploadDriveBackup` removed from
  `src/integrations/google-api.ts`.
- Ordinary web Drive backup history and associated UI: `DriveBackupPanel`
  (`drive-backup-panel.tsx`, removed in CL10.3) and its `/backup` mount
  removed (`src/app/(app)/backup/page.tsx`).
- Obsolete backup status indicators/claims tied to the Drive panel.

**Retained (CL10.3):**

- Manual V2 portable backup export and manual V1/V2 file restore
  (`src/components/backup/backup-screen.tsx`, `src/data/repositories/backup.ts`).
- V1 and V2 import compatibility (V1 lossy by design, D-07; V2 strict), atomic
  single-transaction restore, structural verification, no rollback, cloud-copy guard.
- Authorized offline backup download; strict AL1 readiness + authentication gate on
  manual export/restore; CL6 original-workspace export safeguards.
- Existing narrow legacy iOS Google Drive discovery/import path:
  `discoverMobileDriveBackups` (read-only `panam_backup.json` finder) and
  `downloadDriveBackup` preserved in `src/integrations/google-api.ts`; no external
  Drive files deleted, no Google credentials revoked.
- Google authentication and account linking; Gmail integration (`gmail.readonly`,
  auto email fetch on-open job untouched).
- AL1 recovery and local authentication; cloud workspace publication and
  synchronization (`CloudWorkspacePanel` on `/backup` in cloud mode).
- Unrelated reminders, autopay and integration scheduling.
- `GOOGLE_DRIVE_SCOPE` constant retained (no scope-set churn); `GoogleConnectionPanel`
  no longer defaults to Drive (Gmail screens pass the Gmail scope explicitly).

**Backup screen:** `/backup` shows manual export + manual restore (`BackupScreen`)
plus, in cloud mode, automatic cloud synchronization (`CloudWorkspacePanel`). Cloud-mode
restore restrictions are preserved; unsupported cloud restore operations are explained
accurately. No cloud workspace replacement or new restore protocol.

**Verification (Node 24.15.0):** `typecheck`, `lint`, `docs:check`, `secrets:tracked`
(`verify:fast`) pass; targeted V1/V2 backup, manual export/restore, atomic-restore,
device-preference/credential-preservation, obsolete-scheduled-value, Google auth/Gmail,
locked-backup, cloud-restore-restriction, offline-export, and legacy-migration suites
pass (684 frontend tests, coverage 94.53/86.46/97.65/97.44 vs 85/80/85/85 thresholds);
Webpack static export passed for both local and cloud configurations; export secret
scan passed; `git diff --check` clean. Backend code unchanged, so backend suite not
rerun. The AL1 deployment hold remains active. All 424 functional checklist entries
are unchanged.

### CL10.3.1 — preserve accessible legacy iOS backup migration

Implemented on `cloud-cl10-preferences-backup` from accepted CL10.3 (`bc5226e`, AL1 +
S1.2 in ancestry). Retained helpers `discoverMobileDriveBackups` (read-only
`panam_backup.json` finder) and `downloadDriveBackup` in
`src/integrations/google-api.ts` were given a minimal, user-accessible entry point
without restoring ordinary Google Drive backup functionality.

**Added:**

- `src/components/backup/legacy-ios-migration-panel.tsx` — "Import from legacy iOS app"
  section on `/backup` (`src/components/backup/backup-screen.tsx`). Reuses the
  Drive-scoped `GoogleConnectionPanel` for authorization, read-only legacy discovery,
  download + `parseBackupJson` validation, and explicit-confirmation restore via
  `backupRepository.restore`.
- `src/components/backup/legacy-ios-migration-panel.test.tsx` — 5 targeted tests.

**Behavior:**

- Requires an authorized Google connection (Drive scope) before any Drive call;
  discovery is gated on a valid token.
- Inherits strict AL1 readiness + authentication (rendered inside `/backup` under
  `AppLockReadinessGate`) and the cloud-copy restore guard
  (`backupRepository.restore` refuses cloud databases).
- Validates the backup before any writes; restore requires an explicit confirmation
  checkbox; restores are atomic with no rollback.
- Preserves destination device preferences, enrollment, credentials, keys, exact
  financial amounts, record IDs, relationships and linked payments.
- Read-only only: never uploads to, modifies or deletes files on Drive. No scheduled
  backups, no Drive backup upload, no Drive backup history UI, no Drive backup
  configuration, no automatic restore.

**Verification (Node 24.15.0):** new panel tests (5/5) plus affected backup,
google-api and gmail suites pass; `typecheck`, `lint`, `docs:check`, `secrets:tracked`
(`verify:fast`) pass; `git diff --check` clean. Playwright browser binaries remain
unavailable in this environment (no network to the Playwright CDN), so E2E browser
cases could not run; that limitation is documented in `docs/14-known-issues.md`.
Coverage thresholds preserved. All 424 functional checklist entries unchanged.
The AL1 deployment hold remains active.

## 14. CR reliability baseline and execution plan

CR1 is documentation-only and establishes the baseline at `0df27372a0096c2bf7c0b487812da9c1a541eabc` on `reliability-cr1-baseline`; S1.2 (`6160bf1`) is an ancestor. The 424 functional checklist entries are unchanged. Targeted checks used Node 24.15.0, a Webpack static export and synthetic browser profiles. The standard Turbopack build still fails before compilation because its worker cannot bind a port, including an elevated rerun; this matches the existing environment limitation. The Webpack export completed all 64 routes. Relevant local tests passed: 11 frontend tests across `app-init`, storage and restore concurrency; 10 local backend tests across sync, workspace, quota and maintenance, with four hosted/database-gated cases skipped. The eight-case offline/theme E2E selection failed because of stale selectors and service-worker activation/cache issues; details and the hydration probe are in `docs/14-known-issues.md#fp-12-pwa--offline--not-complete-stopped-per-priority-change`. No product behavior is marked verified by this baseline alone.

## 15. CL — login-first cloud transition series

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

## 16. CR reliability baseline and execution plan

CR1 is documentation-only and establishes the baseline at `0df27372a0096c2bf7c0b487812da9c1a541eabc` on `reliability-cr1-baseline`; S1.2 (`6160bf1`) is an ancestor. The 424 functional checklist entries are unchanged. Targeted checks used Node 24.15.0, a Webpack static export and synthetic browser profiles. The standard Turbopack build still fails before compilation because its worker cannot bind a port, including an elevated rerun; this matches the existing environment limitation. The Webpack export completed all 64 routes. Relevant local tests passed: 11 frontend tests across `app-init`, storage and restore concurrency; 10 local backend tests across sync, workspace, quota and maintenance, with four hosted/database-gated cases skipped. The eight-case offline/theme E2E selection failed because of stale selectors and service-worker activation/cache issues; details and the hydration probe are in `docs/14-known-issues.md#fp-12-pwa--offline--not-complete-stopped-per-priority-change`. No product behavior is marked verified by this baseline alone.

## 17. INT2 — accepted M2 + FI2.3.2 integration (accepted locally)

Integrated the two locally accepted feature branches onto the approved baseline `251559f` on a temporary
integration branch, then fast-forwarded `main`. Verified ancestry first: M2 `edb1787` and FI2.3.2 `6a04b60`
both descend directly from the baseline; their diffs touch disjoint files (verified with `git diff
--name-only` + `comm`, not assumed), so the integration fast-forwarded M2 (`edb1787`) and merged FI2.3.2
(merge commit `5995847`) with no conflicts and no ours/theirs resolutions. Migration `018_investment_
acquisition.sql` belongs to M2; FI2.3.2 introduced no migration or shared schema change.

**Integrated status (local acceptance only; nothing is hosted-verified):**

- **M2 exact investment quantities + acquisition lot foundations — locally complete.** Canonical decimal
  strings (15 whole + 12 fractional digits), exact BigInt arithmetic, single round-half-up conversion to
  integer paise, safe-integer monetary overflow rejection, embedded acquisition lots with stable acquisition
  date + immutable lot ID ordering, independent quantity/cost completeness, unknown legacy history preserved
  as unknown, no fabricated lots, source gross mismatch rejection, Migration `018` + nullable acquisition
  JSONB, existing IndexedDB schema version, V1/V2 backup compatibility, real loopback-PostgreSQL validation
  and persistence tests, explicit financial conflict review, explicit acquisition clearing, and no ledger
  postings or financial side effects from lot writes. M1 identifier clearing and account-scoped matching
  unchanged; investment imports remain valuation-only.
- **M2.1 independent review — accepted; read-only and produced no additional commit.**
- **FI2.3.2 independent Gmail content and attachment classification — locally complete.** Read-only
  classification service (`backend/financial-classification.ts`) + `GET
/api/financial-imports/classification/:messageId`; independent content and per-attachment classification
  from already-staged evidence only; stable source/attachment identities and existing rule associations;
  protected documents claim no unsupported type; ambiguous (`alsoStatementLike`) and unknown documents stay
  reviewable; review eligibility reported from the existing entry-point contracts; no classification
  persistence; owner isolation; vault, proofs and authorization unchanged; retrieval deduplication and retry
  behavior unchanged.
- **Pending on the integrated baseline:** M8 and FI2.10 onward. M8 branch verification is recorded in §23.
  M9 investment-inclusive net worth is integrated locally (see §25). M7 investment transfers and FI2.9
  multi-PDF processing are integrated locally (see §21–§22). M6 investment distributions and FI2.8
  multi-account document approval are integrated locally on branch `int6-integration` (see §20b). M5
  investment disposals and FI2.7 payment-method mappings are integrated locally on branch `int5-integration`
  (see §20). FI2.16 remains dependent on investment accounting completion (M2–M9).
  Hosted security and deployment acceptance remain blocked (S1.2/CR6 + AL1 deployment hold).
- **Carried forward:** explicit authoritative source-gross reconciliation in M4; partial-disposal cost
  allocation and residual handling in M5; no older-app compatibility claim for new M2 V2 backups; existing
  FI2 review-kind restrictions to address in FI2.4; classification is on demand and bounded per message;
  persistent classification cache deferred until justified; protected and ambiguous documents use the
  existing review flows.

---

## 18. INT3 — integrate historical valuations and unified import workflows (accepted locally)

Integrated the accepted M3 branch (`investment-m3-valuations`) and the accepted FI2.4 branch
(`fi2-unified-workflow`) onto the approved baseline `0e42075` on a temporary integration branch
(`int3-integration`), then fast-forwarded `main`. Accepted commits preserved in order:

- M3: `bca48d9` → `a212dda` → `8621689` → `13d3da5` (fast-forward through `13d3da5`, ancestry preserved).
- FI2.4: `c0f8833` (normal merge; branches touch disjoint files so the merge was conflict-free).

Migration `019_investment_valuations.sql` belongs to M3 and was preserved unchanged; FI2.4 introduces no
migration or shared schema change; migrations `001`–`018` unchanged. A genuine new migration `020` was added
only because the existing V2 valuation aggregate cannot represent MD15's conflict-resolution metadata
(backups/hydration would silently discard it); `001`–`019` remain unchanged.

**Integrated status (local acceptance only; nothing is hosted-verified):**

- **M3 historical valuations — locally complete.** Append-only confirmed valuation evidence (`Investment.valuations`), chronological precedence (`currentValuation`/`valuationSnapshot` returns `null` on same-date conflict, never import-order), MD08 legacy snapshot preservation, `applyConfirmedDematValuation` appends and re-derives without overwriting history, create/edit-time manual valuation routed through the same contract, V1 loose / V2 strict / PG `019` compatibility, `backend/investment-imports.ts` and `investment-imports.test.ts` extended, real loopback-PostgreSQL validation.
- **MD14 undated valuation precedence — locally complete.** Undated legacy holdings supported; undated approval cannot overwrite dated confirmed evidence; amount/date pairs cannot become inconsistent (future-date eligibility, unconfirmed evidence excluded, undated precedence via `valuationSnapshot` fallback); no dates fabricated; provenance and explicit approval preserved. Verified by existing regression tests (`investment-valuation.test.ts`, `investment-commands.test.ts` manual-sequence case).
- **MD15 same-date valuation conflicts — locally complete.** Smallest persistent representation: `Investment.valuationConflict` (conflict date, resolved flag, selected evidence id, resolved manual amount, conflicting amounts) distinguishes unambiguous / legacy / unresolved same-date conflict / explicitly resolved conflict. Conflict metadata survives IndexedDB reload, V2 backup export/restore, PostgreSQL publication + hydration + pull, workspace commands, and sync; invalid references/malformed records/impossible dates rejected at command boundary; resolution metadata not silently discarded on serialization (V2 validation). Resolution is idempotent on replay, never silently resolves unrelated conflicts, never overwrites newer eligible confirmed evidence; new conflicting evidence re-opens rather than inheriting an old resolution. Minimal UI wiring in `investment-detail.tsx`: unresolved-conflict indicator, "previously accepted value" display, explicit evidence/manual resolution buttons; ordinary editing unchanged when no conflict.
- **FI2.4 unified workflow — locally complete (review of 3 qualifications, no confirmed defect to fix):**
  - **Password scope:** rule-kind routing restrictions removed without weakening owner isolation (withOwner/RLS), staged-source integrity, digest checks, explicit save consent or document-specific unlock proofs; four saved candidates / five total attempts preserved; no cross-owner or cross-mode access.
  - **Review eligibility vs availability:** classification is advisory; statement/investment/transactionContent entry points are ownership-based for any owned staged attachment regardless of rule kind; missing/purged content stays accurately recoverable-stated (never presented as extracted); protected documents claim no statement/investment type.
  - **Target-account restrictions:** target-account validation/suggestions unchanged; original rule's configured account never silently defaults; explicit confirmation preserved; no invented account mappings.
  - Sender-once behavior, independent content/attachment review, stable review identity, original rule associations, source hashes, retry behavior and explicit approval preserved; local-only manual import, existing OCR and mode boundaries preserved; no automatic financial posting; FI2.6/FI2.7 not implemented.

**Combined verification (Node 24.15.0, disposable loopback PostgreSQL):** `verify:fast` (typecheck, lint,
docs:check, secrets:tracked), `verify:frontend` (`test:coverage` passed 829 tests incl. new MD15 domain,
command and UI tests; coverage Statements 93.02% / Functions 97% / Branches 85.47% / Lines 96.25% vs
85/85/80/85 thresholds; Webpack-free static export completed and `sw-precache.json` generated),
`verify:backend` (environment-gated suites stayed skipped; no new failures), `secrets:staged`, and
`git diff --check` all pass. Static-export + precache generated successfully.

**Milestone numbering M1–M9 (`docs/investment-model-integration-plan.md` §9) and all 424 functional checklist
entries are unchanged.** M5–M9 and FI2.7 onward are not marked complete. M4 and FI2.6.1 are integrated
locally on branch `int4-integration` (merge commit `a21cca2`, parents M4 `680da6d` and FI2.6 `4555aaa`);
main is not advanced pending separate owner approval. `AL1.4c` and the separate integration approval gate
deployment remain pending; the AL1 deployment hold remains active
(`next.config.ts` hosted-build guard + `vercel.json` `PANAM_HOSTED_BUILD=1`).

No push or remote change occurred.

---

## 19. INT4 — integrate investment purchases and confirmed account mappings (accepted locally)

Integrated the accepted M4 branch (`investment-m4-purchases`) and the conditionally accepted FI2.6.1 branch
(`fi2-account-mapping`) onto the approved baseline `5d75df1` on a temporary integration branch
(`int4-integration`). `main` is NOT advanced; pending separate owner approval for a fast-forward.

Accepted commits preserved in order (no squash or rewrite):

- M4: `680da6d` (fast-forward from `5d75df1`; single commit `M4: implement exact investment purchase accounting`).
- FI2.6: `30e1b70` → `4555aaa` (normal merge; merged into the M4 state).

Merge commit `a21cca2` on `int4-integration`, parents M4 `680da6d` and FI2.6 `4555aaa`. Ancestry preserved.
Actual changed-file overlap: `src/data/backup/v2.ts` (M4 purchase-links import + FI2.6 `accountMappings`
settings schema). Git auto-merged it cleanly — no textual conflict; both features' serialization/validation
are present (M4 `investmentPurchaseLinksError`, FI2.6 `accountMappings: z.array(accountMappingSchema).default([])`).

Migrations:

- `021_investment_purchase.sql` (M4): additive; adds nullable `investment_purchase` JSONB column with a
  `jsonb_typeof = 'object'` CHECK constraint to `panam.transactions`. `001`–`020` unchanged.
- `022_settings_account_mappings.sql` (FI2.6.1): adds `account_mappings jsonb NOT NULL DEFAULT '[]'` to
  `panam.settings`. The original broken `022_account_mappings.sql` was removed; only the corrected
  `022_settings_account_mappings.sql` exists. No separate mapping table or competing writable store.

**Integrated status (local acceptance only; nothing is hosted-verified):**

- **M4 investment purchase accounting — preserved.** Exact decimal arithmetic and one-time gross rounding,
  explicit source gross reconciliation, direct acquisition charges, historical acquisitions without new cash
  movement, atomic funded purchases, existing-payment linkage without duplicate debit, stable purchase
  operation identity, explicit transaction-ID collision rejection, purchase debit exclusion from consumption,
  invested value without duplicate contribution accounting, purchase evidence and linked-transaction
  protection, existing recurring schedules and paid occurrences. M1 identity, M2 lots, M3 valuation history
  and MD15 resolution unchanged. Purchase reversal and disposal are NOT implemented (outside M4/INT4).
- **FI2.6 confirmed account mappings — preserved.** Owner-confirmed mappings live on the single `settings`
  row (`accountMappings`), riding existing settings persistence, V2 backup/restore, and the settings sync
  boundary. No separate mapping table or API. Mapping identity requires normalized institution + valid
  masked last-four digits + compatible account type; institution-only, last-four-only, sender-only and
  display-name-only evidence never silently identifies an account. Masked digits are not globally unique.
  `findCandidates` returns all compatible remembered mappings; two indistinguishable compatible targets
  require explicit selection (a remembered mapping never overrides ambiguity). Confirm/correct/remove are
  explicit actions; temporary selection never replaces persistent mappings. Deleted targets leave the
  mapping row but fail validation (no silent remap).

**Migration verification:** applied `001`–`022` against a disposable loopback PostgreSQL cluster via
`verify:backend`; migrations apply cleanly in order.

**V1 export limitation (verified):** a V1 export of a funded purchase writes the funding debit (transaction)
and the investment with `linkedTransactionID`, so balances and legacy contribution records stay consistent,
but purchase-specific evidence (`investment_purchase` provenance, gross reconciliation, direct charges) is
not representable in the legacy format and is lost on V1 round-trip. V1 is not lossless for purchases; no
silent financial corruption. V2 remains the authoritative full-fidelity backup format.

**Mapping identity/conflict behavior:** `accountMappings` is an atomic owner-settings group
(`ownerSettingsGroups`). `mergeOwnerSettings` treats it as one group: independent owner-settings changes
remain mergeable; concurrent incompatible corrections to the same mapping set `overlaps` (explicit review,
no last-write-wins); unrelated owner settings are preserved; pending/parked operations unchanged. Mapping
changes cause no ledger transactions, financial events, balance changes, investment acquisitions, valuation,
contribution or occurrence changes. Cross-owner target references are rejected at validation (target must
exist in the same workspace and match the mapping's account type).

**Verification (Node 24.15.0, disposable loopback PostgreSQL):** `typecheck`, `lint` (0 errors), `test:coverage`
858 tests passed (incl. new V2 `accountMappings` round-trip test), coverage Statements 93.11% / Functions
97.01% / Branches 85.67% / Lines 96.19% vs 85/85/80/85 thresholds; `verify:frontend` Webpack-free Turbopack
static export completed, `sw-precache.json` generated, precache shell manifest 144 entries;
`verify:backend` 167 passed / 0 failed / 7 environment-gated skipped; `secrets:staged` clean;
`git diff --check` clean; `docs:check` OK (37 documents). `PANAM_HOSTED_BUILD=1 npm run build` is
intentionally rejected by the AL1 deployment-hold guard (deployment guard unmodified).

**Remaining limitations / blockers:** hosted verification remains blocked (AL1 deployment hold + S1.2/CR6);
no PG-specific account-mappings persistence test added (the mapping contract is covered by 22 focused
IndexedDB unit tests plus the backend PG suite); purchase reversal/disposal not implemented; V1 purchase
export is not lossless (documented above). M5–M9 and FI2.7 onward are not marked complete.

No push or remote change occurred.

## 20. INT5 — integrate investment disposals and payment-method mappings (accepted locally)

Integrated the accepted M5 branch (`investment-m5-disposals`, commit `f356eb2`) and the conditionally
accepted FI2.7 branch (`fi2-payment-mapping`, commit `c0aa124`) onto the approved baseline `678c019`
on integration branch `int5-integration`. `main` is NOT advanced; pending separate owner approval for a
fast-forward.

Accepted commits preserved in order (no squash or rewrite):

- M5: `f356eb2` (fast-forward from `678c019`; `M5: implement FIFO investment disposals and realized returns`).
- FI2.7: `c0aa124` (normal merge into the M5 state; branches touch overlapping files, merged with the ort
  strategy, no textual conflict).

Merge commit `e8ce47b` on `int5-integration`, parents M5 `f356eb2` and FI2.7 `c0aa124`. Both feature commits
are ancestors of the integration HEAD.

Actual changed-file overlap:

- `backend/sync.ts` — M5 disposal assertion/relationships and FI2.7 `payment_mappings` settings authorization
  (`assertSettingsMappingsAuthorized`) coexist; auto-merged cleanly, both features' validation present.
- `backend/sync-pg.test.ts` — M5 disposal PG tests and FI2.7 payment-mapping PG authorization tests; both
  describe blocks present, auto-merged cleanly.
- `src/data/backup/v2.ts` — M5 `disposals` + `investmentDisposal` codec fields and FI2.7 `paymentMappings`
  settings field; both present, auto-merged cleanly.

No textual conflict established semantic correctness by itself; the overlap was reviewed feature by feature:

- M5 disposal invariants preserved: FIFO ordering, exact cost conservation, unknown-cost handling, all three
  proceeds modes, atomic rollback and exact replay, protection of confirmed disposal evidence.
- FI2.6 account-mapping protections preserved: `accountMappings` and `paymentMappings` are distinct settings
  groups; statement-source identity and transaction payment identity are never conflated.

Migrations:

- `023_investment_disposals.sql` (M5): adds nullable `disposals` JSONB column (array CHECK) to
  `panam.investments` and nullable `investment_disposal` JSONB (object CHECK) to `panam.transactions`.
- `024_settings_payment_mappings.sql` (FI2.7): adds `payment_mappings jsonb NOT NULL DEFAULT '[]'` to
  `panam.settings`. No separate mapping table, no competing writable store, no destructive migration.
- Migrations `001`–`022` unchanged. Applied `001`–`024` against a disposable loopback PostgreSQL cluster via
  `verify:backend`; migrations apply cleanly in order.

FI2.7 source-identity contract (closes the payment-identity gap):

- Transaction extraction independently establishes source payment identity from incoming evidence:
  `parser` (normalised institution: `hdfc`/`icici`/`sbi`, never `"general"`) plus `identifiers`
  (`{kind: "bank"|"creditCard", lastFour}` masked digits). The review form no longer constructs source
  identity from the selected target account (that was the gap).
- `hasEvidence` requires a reliable institution AND valid masked last-four digits; institution-only,
  last-four-only, sender-only or display-name-only evidence never creates a reusable mapping.
- Reliable source identity → mapping lookup (`findCandidates`) and safe reuse are wired into the existing
  review caller: first reliably identified source is explicitly remembered; subsequent equivalent source
  reuses the remembered mapping; an unambiguous remembered target may be preselected; ambiguous same-type
  accounts require explicit selection; missing source identity cannot create a mapping from target metadata
  alone; deleted/incompatible targets are not silently remapped; temporary selection never persists.
- Confirm/correct/remove are explicit actions through the existing review workflow; remembered mappings
  never authorize financial posting and cause no ledger transactions, balance changes, or financial events.

**Integrated status (local acceptance only; nothing is hosted-verified):**

- **M5 investment disposal accounting — preserved and verified.** Original acquisition evidence, FIFO
  ordering and exact cost conservation, unknown-cost handling, all three proceeds modes, atomic rollback
  and exact replay, protection of confirmed disposal evidence, realized/unrealized return separation,
  MD15 valuation conflict handling, account-based net worth, V1 export safeguards (V1 export is guarded
  against unsupported confirmed disposal evidence), real PG publication/hydration/pull, concurrent
  overselling rejection.
- **FI2.7 payment-method mappings — persistence foundation complete; caller reuse wired for reliably
  identified sources.** Owner-confirmed mappings live on the single `settings` row (`paymentMappings`),
  riding existing settings persistence, V2 backup/restore, and the settings sync boundary. No separate
  mapping table or API. Full eligible-caller reuse is established when extraction provides a reliable
  institution + masked last-four digits on a bank/credit-card identifier; sources with only `"general"`
  parser, `"card"`-kind identifiers, or missing identifiers cannot establish reliable source identity and
  require explicit account selection (no misleading mapping is saved). FI2.7 is complete as a persistence
  foundation with conditional caller reuse, not as universal automatic payment recognition.

**Migration verification:** applied `001`–`024` against a disposable loopback PostgreSQL cluster via
`verify:backend`; migrations apply cleanly in order.

**Combined V2 backup regression:** a single V2 backup preserves confirmed purchase evidence, confirmed
disposal evidence and FIFO allocations, linked financial transactions, historical valuations and
resolution evidence, confirmed account mappings, confirmed payment mappings, and unrelated owner settings;
restored into a fresh synthetic workspace with balances, remaining quantities, cost basis, realized
returns and mapping relationships correct; no duplicate ledger effects. V1 remains guarded against
unsupported investment evidence.

**Verification (Node 24.15.0, disposable loopback PostgreSQL):** `typecheck`, `lint` (0 errors in `src/`),
`test:coverage` 899 tests passed (incl. new V2 disposal round-trip, payment-mapping repository and PG
payment tests), coverage Statements 93.13% / Functions 97.13% / Branches 86.07% / Lines 96.03% vs
85/85/80/85 thresholds; `verify:frontend` coverage passed; Turbopack static-export type check is
obstructed by the pre-existing untracked `cl11-m02-integration-worktree/` directory duplicating
`Settings`/`Workspace` types (that directory is preserved per the untracked-files rule and is not part of
this integration; `src/` itself is type-clean); `verify:backend` 199 passed / 0 failed / 7 environment-gated
skipped (the seven established skips preserved); `secrets:staged` run at commit; `git diff --check` clean;
`docs:check` OK. `PANAM_HOSTED_BUILD=1 npm run build` is intentionally rejected by the AL1 deployment-hold
guard (deployment guard unmodified).

**Remaining limitations / blockers:** hosted verification remains blocked (AL1 deployment hold + S1.2/CR6);
FI2.7 caller reuse is gated on reliable extraction evidence (`"general"` parser, `"card"`-kind identifiers
or missing identifiers → explicit selection, no mapping saved); the regular `npm run build` type-check is
obstructed by the pre-existing untracked `cl11-m02-integration-worktree/` directory (environmental, not
caused by this integration). M6–M9 and FI2.9 onward are not marked complete.

## 20a. FI2.8 — multiple accounts within a single financial document

FI2.8.3 completes the bank and credit-card statement workflow on
`fi2-multi-account-documents`, based on `461cf7b` and checkpoint `fa046a5`.

- The existing statement import retains one owner-scoped source and SHA-256 digest. One successful
  FI2.5 PDF unlock runs section extraction for the entire original. Migration
  `backend/migrations/026_statement_account_sections.sql` adds document section state and
  section membership on the existing review rows. Migrations 001–024 remain intact and 025 is
  reserved for M6.
- The backend persists source identity, balances, period, warnings, attributed rows, review revision,
  selected account and outcome independently per section. Legacy review requires server
  classification of the original as single-account. Unattributed rows remain unresolved.
- The existing Gmail-staged statement card exposes section review, explicit target selection and
  approval. FI2.6 mappings are optional and scoped by source identity. Sections sharing one
  institution, instrument and masked identifier require separate explicit choices.
- The workspace lock serializes approvals. Each section posts atomically through the existing
  ledger and reconciliation path. An exact replay returns the retained outcome. A failed section
  keeps its review and rolls back its ledger writes while previously approved sections stay closed.
- Local preparation queues each selected section independently and persists its confirmed target
  and category. The posting boundary enforces that target and repeated preparation of the same
  section preserves its review and approval records.

See [known issues](14-known-issues.md) for layout limits and release gates. Hosted acceptance
remains pending under S1.2/CR6 and the AL1 deployment hold.

## 20b. M6 — investment distributions (dividends, fees, taxes)

M6 completes investment distribution accounting on `investment-m6-distributions`, based on the
`int6-integration` merge of M6 (`a295b1a`) and FI2.8 (`7341b558`) onto baseline `461cf7b`.

- Distribution evidence is append-only per holding with stable identity, gross/net amounts, dividend
  withholding, and proceeds provenance (historical / funded / linked). Funded distributions post one
  income or expense transaction; linked distributions reference an existing compatible transaction;
  historical distributions carry no ledger effect. Reinvestment adds an acquisition lot
  (`reinvestmentFrom`) from the dividend net without fabricating a bank movement.
- Migration `backend/migrations/025_investment_distributions.sql` adds `distributions` to
  `panam.investments` and `investment_distribution` to `panam.transactions`. Migrations 001–024 remain
  intact; 025 is M6 and 026 is FI2.8.
- Distribution replay rejects a reused distribution ID with different evidence and returns the existing
  evidence for an identical replay, so exact command replay produces no duplicate distribution or
  ledger effect. Evidence + ledger + balance are written atomically through `UnitOfWork`; an invalid
  command rolls back and leaves the checkpoint unchanged. Cross-owner and incompatible-transaction
  links are rejected at the posting boundary.
- Reinvestment basis is distinguished from external contribution: `investedValueMinor` counts a
  dividend-reinvestment lot (reinvestmentFrom set) exactly once toward acquisition basis, while
  `amountMinor` retains the external contribution. A ₹10,000 external contribution plus a ₹500 direct
  dividend reinvestment yields a ₹10,500 basis, ₹12,000 market value, ₹1,500 unrealized gain, ₹500
  distribution return, ₹2,000 economic gain, and external contribution still ₹10,000.
- V1 export protection and V2 distribution relationships remain intact; M4/M5 acquisition, disposal
  and FIFO protections are preserved.
- Verified locally on Node 24.15.0 with disposable loopback PostgreSQL (M6 sync-pg suite) and the
  frontend/domain suite. Hosted verification and release remain gated by S1.2/CR6 and the AL1
  deployment hold; this is **not** a production-readiness claim.

## 21. M7 — same-owner investment transfers

MD07 transfers use the existing holding aggregate and FIFO position. Each confirmed operation links
two holdings with the same validated ISIN and instrument type. It records exact source allocations
and derives destination lots with the original acquisition dates. The holding ID identifies a position.
If both positions have account links, they must differ. Incoming units can be recorded against an
incomplete destination history while its total quantity and basis stay unknown. The transfer form
offers explicit zero-unit confirmation for a new destination with no exposure evidence.

Source lots, disposals and reinvestment records remain intact. Splits use cumulative proportional
paise rounding so the allocated gross and every direct charge conserve their residuals, with the
existing disposal basis rounding preserved. Current valuation requires confirmed evidence dated
after the latest eligible transfer or sale. Historical observations and conflicts are retained.

- Both holding postimages commit in one IndexedDB transaction and one owner-scoped PostgreSQL
  revision. Exact replay is idempotent. Competing changes require review through the existing sync
  workflow. PostgreSQL migration 027 adds the optional transfer journal to investments. The IndexedDB
  schema version stays the same.
- V2 backup preserves and validates paired transfer evidence. V1 export directs owners with confirmed
  transfers to V2. The transfer workflow is available on investment details with destination, units,
  date, FIFO basis preview, confirmation and linked history.
- Local verification exercised 942 frontend tests and 210 backend tests against disposable
  PostgreSQL, with the seven established environment gates skipped. The Webpack diagnostic static
  export generated 64 routes. The canonical Turbopack build is blocked by an `EPERM` binding its
  PostCSS worker port. The negative hosted build reached the intended AL1 rejection. The functional
  checklist retains 424 entries.

## 22. FI2.9 — independent multi-PDF processing

FI2.9 extends the existing manual statement import (`StatementImportScreen`) to support multiple PDFs
in one selection, on branch `fi2-multi-pdf-processing`, based on baseline `505b1a9` (which already
integrates M6 and FI2.8).

- Multiple unprotected, mixed protected/unprotected, and same-password/different-password batches are
  supported. Each document keeps its own original identity and SHA-256 digest and tracks an
  independent lifecycle: queued, extracting, ready, no readable text, password-required, failed.
  One locked, malformed, unsupported or failed document never blocks its siblings; ready documents
  can be prepared and reviewed while others remain unresolved.
- Processing is bounded: documents are extracted sequentially (one at a time) so a large batch cannot
  exhaust memory or CPU. Exact duplicate bytes share a session across filenames. Existing
  fingerprint-based import dedup (`statement-section:<digest>:<sectionId>:`)
  prevents duplicate ledger effects on retry.
- Password reuse follows FI2.5: saved credentials (kind `pdfStatement`, source-scoped by filename) are
  tried per document; a document is prompted only when no saved credential unlocks it; a confirmed
  credential may be reused for compatible documents in the same batch. Plaintext credentials are never
  persisted and no new vault is created.
- Reuses the existing FI2.8 single-document and section review components. Each document has
  independent account selection and FI2.6 advisory mappings; one document's target is never propagated
  to another. Approval stays explicit at the per-document/per-section financial boundary; there is no
  batch posting and no new ledger posting implementation.
- Retry targets only the affected document; successful approvals are not repeated. Reload preserves
  successful financial effects through the existing durable import state.
- No new database table or migration is required: existing import persistence (import candidates with
  fingerprint dedup) already supports independent document records, so migrations 001–026 remain
  unchanged. Migration 027 belongs to M7; 028 is reserved for M9.
- Verified locally on Node 24.15.0 with 8 new component tests (940 frontend tests total), canonical
  Turbopack static export (145 precache entries), disposable loopback PostgreSQL (204 backend tests,
  7 environment-gated skips), secrets scan, and the intentional AL1 hosted-build rejection. Hosted
  verification and release remain gated by S1.2/CR6 and the AL1 deployment hold; this is **not** a
  production-readiness claim. FI2.10 is recorded in §24 and FI2.11 financial acceptance in §25.
  The FI2.13.1 unified Sources/Review foundation is implemented on branch
  `fi2-unified-import-experience` (commit `78c14ca`); the offline/authenticated bridge remains
  FI2.13.2.

## 23. M8-FIN demat approval financial integrity

Scope is the local `investment-m8-demat-approval` branch. The M8 checkpoint descends directly
from the approved INT7 baseline. This work uses the existing investment aggregates, review
lines and workspace receipts. Migrations 001–027 are unchanged. M8 does not require migration
028 or 029. Migration 028 is reserved for M9. Migration 029 belongs to FI2.11.

| Operation                                  | Actual approval support                                                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Historical acquisition                     | Review UI and authenticated approval. Exact dated units and unit price, with individually confirmed charges and explicit completeness.                                                                 |
| Explicitly funded acquisition              | Reviewable and unposted in M8. New funding requires the existing manual purchase workflow.                                                                                                             |
| Acquisition linked to a booked transaction | Authenticated approval API only. Requires an explicit existing debit, an available compatible account and the M4 holding/amount relationship. The booked debit stays intact.                           |
| FIFO disposal                              | Review UI and authenticated historical approval. Requires complete direct charges, known available units and a dated sale price. A cost gap leaves realized gain unknown.                              |
| Cash dividend                              | Review UI and authenticated historical approval. Records gross, net and actual withholding. The authenticated API can attach an explicitly booked matching receipt.                                    |
| Direct dividend reinvestment               | Review UI and authenticated approval when the source explicitly identifies reinvestment, acquisition date, units and price. The linked lot's basis is the dividend net.                                |
| Standalone fee                             | Review UI and authenticated historical approval of a confirmed actual charge. The API can attach a matching booked debit.                                                                              |
| Actual tax and withholding                 | Review UI and authenticated historical approval. Standalone taxes and dividend withholding are distinct. The API can attach a matching booked tax debit. A standalone withholding row stays in review. |
| Same-owner transfer                        | Review UI and authenticated outgoing approval for exact units, matching validated ISIN and compatible source and destination holdings with distinct available accounts.                                |
| Historical valuation                       | Existing review UI and authenticated approval. Confirmed dated evidence follows MD08, MD14 and MD15.                                                                                                   |

The financial approval path shares purchase and reinvestment preparation, FIFO disposal and
transfer calculation, distribution validation, and workspace command validators with manual
commands. Verified source facts are bound to the unlocked PDF, owner and line. The line ID also
identifies the command receipt. Approval writes its decision and financial relationships in the
same owner transaction as all holding changes and the sync checkpoint. Exact replay returns the
established decision. Competing evidence for the same ID fails. Sibling approvals can commit
independently.

Approved investment-side provenance survives strict V2 export and restore. Source files,
credentials and sync history remain outside the backup. V1 export refuses evidence it would
silently discard. See `docs/14-known-issues.md` for the remaining review and deployment limits.

Local verification used Node 24.15.0 and npm 11.18.0. Disposable PostgreSQL 17 applied
migrations 001–027 with synthetic authentication and vault settings. The focused approval,
distribution and transfer set executed 83 tests without skips. The full backend gate passed 220
tests with seven environment-gated skips. The frontend gate passed 960 tests with 92.55%
statement, 86.38% branch, 96.90% function and 95.50% line coverage. The canonical Turbopack
export completed 64 routes with 145 precache entries. The negative hosted build reached the
expected AL1 rejection. The functional checklist remains at 424 entries.

## 24. FI2.10 — parser compatibility and bounded OCR

FI2.10 improves statement-document parsing compatibility and bounds the local OCR path, on branch
`fi2-parser-ocr-compatibility`, based on baseline `5e6e65d` (which already integrates FI2.9). It reuses
existing FI2.1–FI2.9 infrastructure (`pdfjs-dist`, vendored Tesseract.js worker under `public/ocr`,
`statementParser`, `statementDocument`, `statementReconciler`, `StatementImportScreen`) and adds no
dependencies.

- Native-text compatibility: repeated headers/footers are detected (exact repeats suppressed) and
  wrapped transaction description fragments are joined to their following row; exact paise arithmetic,
  date conventions (`YYYY-MM-DD`, `D/M/YYYY`, `D Month YYYY`), Indian rupee grouping (lakhs/crores via
  `parseRupees`), DR/CR direction and opening/closing balance evidence are preserved. Amounts, dates and
  direction are taken only from the source row; nothing is fabricated.
- Bounded OCR: `MAX_DOCUMENT_SIZE_BYTES = 25 MiB`, `MAX_PAGES = 50`, `MAX_OCR_PAGES = 20`,
  `OCR_RENDER_SCALE = 2`, `MAX_EXTRACTION_ATTEMPTS = 5`. Native text is extracted first per page; OCR
  runs only on image-only pages (mixed-content documents are not silently partial) and is capped.
- Per-page OCR failure is isolated (worker termination and document cleanup preserved); cancellation via
  `AbortSignal` stops further pages; OCR confidence is reported only when genuinely returned.
- FI2.9 independent document lifecycle is preserved (queued, extracting, password-required, ready for
  review, no readable text, failed and retryable); one failed or slow document does not invalidate ready
  siblings. FI2.8 authoritative section membership and unattributed-row blocking are preserved.
- No new database, persistent image cache or source-file store. Migrations 001–027 are unchanged.
  Migration 028 is reserved for M9. Migration 029 belongs to FI2.11.
- Verified locally on Node 24.15.0: frontend suite 966 passed, coverage Statements 92.5% / Branches
  86.47% / Functions 96.92% / Lines 95.41%, canonical Turbopack static export (61 prerendered
  `index.html` files, 145 precache entries), secrets scan, and the intentional AL1 hosted-build
  rejection (`PANAM_HOSTED_BUILD=1`). Hosted verification and release remain gated by S1.2/CR6 and the
  AL1 deployment hold; this is **not** a production-readiness claim.
- Actual OCR execution (canvas/Tesseract) is not exercised in jsdom unit tests (no canvas 2D context /
  pdfjs worker); the OCR path is covered by bounded-logic unit tests plus the existing browser
  receipt-OCR E2E. Remaining unsupported layouts: column-based debit/credit, foreign currency,
  scanned pages beyond the OCR page cap.

---

## 25. INT9 — integrate M9 investment-inclusive net worth (pending integration approval)

M9 is complete as a standalone feature on branch `investment-m9-net-worth` (checkpoint
`60758c5`, descends from baseline `f02bdf5`). M9 and FI2.11 are integrated into branch
`int9-integration` from the approved baseline; `main` is not advanced. INT9 integration to the
approved baseline remains pending separate owner approval and the AL1 deployment hold. No
migration is required; Migration 028 remains reserved for M9 if a future overlap-tracking field is
added, and Migration 029 belongs to FI2.11. Migrations 001–027 are unchanged.

**M9 investment-inclusive net worth — MD11:**

- **Account-based net worth preserved.** `netWorthBreakdown` (bank + cash + wallet − card debt) is
  unchanged and remains the canonical D-08 net worth. No existing account balance, transaction, or
  aggregation behavior was modified.
- **Investment-inclusive view added.** `investmentInclusiveNetWorth` (`src/domain/services/investment-net-worth.ts`)
  computes `accountBasedMinor + reliableInvestmentValueMinor − overlapAdjustmentMinor` where:
  - Reliable investment value = confirmed, dated, non-conflicting valuation (MD08 chronological
    precedence) for holdings without a linked account (no overlap risk).
  - Holdings linked to an account (`Investment.accountId`) are reported as **uncertain** — the account
    balance may already include the holding's value, and this cannot be reliably determined from the
    data model. Their value is never silently added or subtracted.
  - Legacy snapshots without a confirmed date are uncertain, not reliable.
  - Holdings with no valuation evidence make the result `incompleteValuation = true`.
  - Unresolved same-date valuation conflicts (MD15) make the result `conflictingValuation = true`.
  - Future-dated confirmed valuations are excluded until eligible.
  - Disposals and transfers are respected: `investmentMarketValue` already excludes valuations
    predating the latest disposal/transfer/acquisition, and fully disposed holdings contribute no value.
- **No double counting.** Reinvestment lots count exactly once (M6). Disposal proceeds go to the linked
  account (already in account-based) and remaining holding value is added only once. Transfers conserve
  value (MD07). Realized/unrealized gains are not added to market value.
- **Integer paise arithmetic** throughout; safe-integer constraints preserved; no floating money.

**UI integration:** Today/Overview screen (`src/components/today/today-screen.tsx`) shows both
"Net worth · accounts" (account-based, unchanged) and "Net worth · including investments"
(investment-inclusive) as clearly distinguished large metrics, plus an accordion breakdown with
reliable investment value, uncertain investment value, and completeness/conflict warnings. No new
dashboard, settings page, or configurable accounting convention.

**Verification (Node 24.15.0):** `verify:fast` passed (typecheck, lint, docs:check 38 documents 0
unresolved, secrets:tracked). `verify:frontend` passed 1003 tests with coverage Statements 92.59% /
Branches 86.48% / Functions 96.94% / Lines 95.45% vs 85/80/85/85 thresholds; canonical Turbopack static
export completed; `PANAM_HOSTED_BUILD=1 npm run build` is intentionally rejected by the AL1 deployment
hold. 28 new domain tests cover: no investments, standalone confirmed value, linked account uncertainty,
multiple holdings in one account, uninvested cash, missing/conflicting valuation, future valuation
exclusion, historical valuation precedence, unknown cost with reliable market value, credit card debt
and negative net worth, legacy and recurring investments, safe-integer boundaries, partial/full disposal
and linked proceeds, cash dividend vs direct reinvestment, transfer conservation, funded acquisition
conservation.

**Milestone numbering M1–M9 (`docs/investment-model-integration-plan.md` §9) and all 424 functional
checklist entries are unchanged.** M9 is complete locally on the standalone `investment-m9-net-worth`
branch; main is not advanced pending separate owner approval. `AL1.4c` and the separate integration
approval gate deployment remain pending; the AL1 deployment hold remains active (`next.config.ts`
hosted-build guard + `vercel.json` `PANAM_HOSTED_BUILD=1`).

No push or remote change occurred.

## 26. FI2.11-FIN — financial identity and approval acceptance

Original bytes identify a PDF. The historical local extracted-text fingerprint can require
explicit review of a possible earlier posting. It provides no proof that two PDFs are the same
source. Authenticated Financial Imports uses one owner ledger for Gmail alerts, staged Gmail
statements and manually uploaded PDFs. The separate offline PDF review queue uses its existing
local posting path.

Migration 029 adds portable transaction-side evidence references and retains hashes of reliable
statement network references. Authenticated approvals write the relationship, row decision and
command receipt under the owner lock in one transaction. Evidence-only sync revisions carry the
transaction postimage with the added relationship. Balances, financial fields and flow totals stay
at the values established by the original posting. Both approval services check network
references against every compatible owner posting within the date window before limiting review
suggestions. A matching reference requires explicit linking, even when ten earlier entries share
the amount and date. Regular sync commands must preserve evidence references. Existing approval
history retains its original evidence. V2 carries new relationships through fresh restore. V1
refuses export when it would lose them.

The authenticated regression uses two sessions on one owner and a second isolated owner. A Gmail
alert posts one expense, then a staged Gmail statement and a manual upload explicitly link to it.
The two PDFs have different bytes and identical text. A renamed copy of the same bytes reuses its
review. Exact retries, stale and forged decisions, incompatible and foreign targets, ambiguous
matches, conflicting references, and source-row position reuse are exercised through approval
endpoints. The tests also exercise independent section approval, rollback after evidence and
receipt writes, partial review reload, ordered sync, fresh hydration and retained rejected sync intent.
The review limit regression checks both approval services with a compatible posting on the edge
of the supported date window and a conflicting reference on another plausible transaction.

Local verification on Node 24.15.0 used disposable loopback PostgreSQL 17 with synthetic
Better Auth and vault settings, scoped runtime roles and forced owner RLS. Migrations 001–027
and 029 applied. The backend suite passed 224 tests with the seven established skips. Frontend
coverage passed with 983 tests, 92.54% statements, 86.40% branches, 96.93% functions and 95.43%
lines. The Webpack fallback generated 64 static pages and 189 precache entries. Canonical
Turbopack remains blocked by `EPERM` on the PostCSS worker port, including with elevated execution. The hosted-build
negative test reached the expected AL1 refusal. The functional checklist remains at 424 entries.

See `docs/14-known-issues.md` for the offline boundary and outstanding verification.

## 27. FI2.12 — statement balance reconciliation and explicit discrepancy resolution

FI2.12 adds deterministic statement balance reconciliation to the existing statement review
architecture without introducing a parallel accounting engine, automatic balancing transactions,
or balance adjustments.

- **Domain layer:** `src/domain/import/statementArithmetic.ts` reconciles one statement account
  section's internal arithmetic (reported opening/closing balances vs extracted credits and debits)
  using exact integer paise. Bank: `opening + credits − debits = expected closing`. Credit card
  (positive = debt): `opening + debits − credits = expected closing`. Missing balance evidence
  yields an `incomplete` result; no zero or fabricated balances.
- **Domain layer:** `src/domain/import/statementLedgerReconciliation.ts` performs statement-to-ledger
  reconciliation by comparing the section's reported closing balance against the historical ledger
  balance reconstructed at the statement period end (`historicalAccountBalance` from
  `src/domain/services/aggregation.ts`). Credit card debt conventions are preserved; bank and card
  closing balances compare directly. A historical statement is never compared against the current
  account balance.
- **Backend:** `POST /api/financial-imports/statements/reconcile` (new `reconcile` operation) computes
  statement-to-ledger reconciliation read-only, validating ownership, confirmed account identity,
  document identity and authoritative section membership. No new migration (030 remains reserved and
  unused); no new persisted state.
- **Frontend:** `AccountSectionReview` in `src/components/email/statement-reviews.tsx` displays
  reported vs ledger closing balance, difference, status badge (balanced/balanceAgreed/unbalanced/incomplete),
  and the reason when reconciliation is unavailable. `balanceAgreed` means the reported closing balance
  agrees with the historical ledger balance at period end — balance agreement only, not full row-level
  reconciliation. Recalculates when the section's account,
  period end, or closing balance changes. Uses existing transaction review, explicit duplicate
  linking and separate-posting actions; no automatic merge on amount/date alone.
- **Tests:** domain tests for exact bank arithmetic, credit card with payments/refunds, positive and
  negative discrepancies, missing opening/closing balance, incomplete extraction, ambiguous account
  identity, multiple accounts in one document, partial approval visibility, statement-balanced but
  ledger-incomplete, historical period vs current balance, genuine repeated transactions, multiple
  evidence links to one transaction, unresolved duplicates, user-edited transactions, safe-integer
  boundaries, reload/reselection determinism, and no automatic balancing transaction or balance
  adjustment. Backend PostgreSQL tests for owner isolation, forged section membership, and rejection
  atomicity.

No new migration: `028` remains reserved and unused; `030` remains reserved for FI2.12 only if
genuinely required but was not needed. FI2.13.1 unified Sources/Review is implemented
(`fi2-unified-import-experience`, commit `78c14ca`); FI2.13.2 offline/authenticated bridge
is implemented on the same branch.

See `docs/14-known-issues.md` for remaining limitations.

## 28. FI2.13-SAFETY — statement posting authority

Local workspaces continue to post approved statement candidates in IndexedDB. In a downloaded
cloud workspace, browser extraction and local drafts remain available, and authenticated review
owns statement posting. Generic transaction entry must not consume cloud statement drafts.

The existing PostgreSQL workspace lock serializes authenticated import posting with legacy
statement approval commands received by sync. Replay an acknowledged command using its existing
receipt. A first-time legacy statement posting may reach the owner ledger before authenticated
financial import activity. After that boundary, keep the legacy approval pending for resolution
instead of applying a second financial effect. Legacy approvals already synchronized remain
available for explicit, evidence-only linking. Original-byte source identity adds possible ledger
matches and never implies automatic linking or that distinct rows represent the same movement.

The approving device must use its downloaded owner workspace and resolve its pending or parked
sync intent first. PostgreSQL cannot see untransmitted intent from another offline device. The
sync boundary prevents that older statement approval from adding a second authoritative posting.

## 29. FI2.15 — unified financial import history and progress

FI2.15 adds a unified import-history surface inside Financial Imports alongside existing Sources,
Review and Passwords navigation, reusing existing persisted records and lifecycle contracts. It adds
no import engine, processing queue, speculative history subsystem, or new migration.

- **Unified History surface** (`src/components/email/import-history-panel.tsx`): chronological import
  activity across local-device manual PDF sessions and authenticated records (Gmail fetch runs,
  statements, investment statements), each with source and document identification, actual
  processing/review status, timestamps, and imported/linked/rejected/pending counts where supported.
  Document-level and section-level summaries appear in expandable details. Loading, empty, error and
  retry states are provided, with simple source and status filters. Entries link to existing
  unresolved reviews (Gmail staged sources expand to add to review). Local-device history is clearly
  distinguished from authenticated history; records are never combined solely on filename or sender.
- **Processing progress**: actual supported lifecycle states — queued/processing (extraction),
  password required, extraction failed, ready for review, partially reviewed/approved, complete —
  adapted from `STATEMENT_STATUS_LABEL`, `importReviewProgress`, Gmail `runStatus`, and local
  `DocumentSession.status`. Extraction success is never equated with financial approval; no invented
  percentages or completion times; determinate counts only where actual totals exist; independent
  document outcomes preserved in multi-PDF batches.
- **Financial outcome accuracy**: distinguishes newly posted transactions, evidence links to existing
  transactions, pending review items, rejected/unresolved items, extraction failures, and partially
  approved account sections. A linked evidence record is not counted as a newly posted transaction;
  multiple evidence links to one transaction do not inflate counts; genuine repeated movements remain
  distinct. History is observational — viewing/filtering never mutates financial records.
- **Recovery and navigation**: reuse existing actions (resume pending review, unlock protected
  document, retry failed extraction where supported, inspect completed review details). No
  unrestricted retries, no automatic financial-approval retry, no destructive history deletion or
  bulk reversal. Completed approvals remain locked per existing rules.
- **Persistence and workspace boundaries**: recovers authenticated history from existing
  server-persisted records after reload; local manual-PDF sessions are transient (File objects and
  extraction sessions do not survive reload) and are clearly labeled as such; local drafts/passwords
  are never silently transferred to authenticated history. FI2.13 restrictions preserved (standalone
  local workspaces retain local approval; downloaded cloud workspaces keep offline drafts but reject
  unsafe local posting; authenticated review owns statement approval). V1/V2 backup contracts
  preserved; no new migration required (migrations 001–027 and 029 unchanged; 028 and 030 unused).
- **Security and lifecycle**: server-side owner authorization and existing RLS preserved; owner changes
  re-fetch history via stable `ownerId` primitive (no unstable session-object identity, addressing the
  FI2.14 render-loop regression); stale async responses aborted on unmount/owner change. No passwords,
  unlock tokens, or raw document contents exposed; synthetic fixtures only in tests.

Local verification used Node 24.15.0 and npm 11.18.0. `verify:fast` (typecheck, lint, docs:check,
secrets:tracked) passed; `verify:frontend` passed coverage thresholds 85/80/85/85 and produced the
canonical static export (143 precache entries); the `PANAM_HOSTED_BUILD=1` build is intentionally
refused by the AL1 deployment hold. New focused regressions in
`src/components/email/import-history-panel.test.tsx` (11 cases) cover history navigation/empty states,
source identification, processing and review status, extraction-without-approval, independent
multi-document outcomes, partial sections, new-posting vs evidence-link distinction, repeated
transactions, recovery/review navigation, reload continuity, local/authenticated separation, owner
switching, stable session dependencies, and no financial mutation from viewing/filtering. All 1082
frontend/domain tests across 113 files pass; functional checklist remains at 424 entries.

## 30. FI2.16 — advanced demat posting through the existing investment engine

The approved M4–M9 plan and §23 define the in-repository import contracts. Imported dated
acquisitions, FIFO sales, dividends, direct reinvestments, fees, actual taxes, outgoing holding
transfers and valuations use the existing investment engine. Existing booked payments are
eligible for purchase and distribution links under their established payment rules. Manual
M4–M6 commands provide new cash postings and linked sale proceeds. The authenticated import
contract needs an explicit source and account design before adding those modes. History reports
the effects of the approval contract.

FI2.16-FIN applies MD01–MD15 to the new picker and verifies the authoritative payment preimage.
Acquisition links use confirmed total cost, a matching booked debit and existing same-holding
provenance. Distribution links use exact net cash and date. A contribution cannot also satisfy
a standalone charge, and direct reinvestment has no booked cash payment.

| Operation | Domain | Manual workflow | Authenticated import API | Authenticated import UI |
| --- | --- | --- | --- | --- |
| Purchase | Historical, linked, funded | Historical, linked, funded | Historical, linked | Historical, linked |
| FIFO sale | Historical, linked, funded | Historical, linked, funded | Historical | Historical |
| Cash dividend | Historical, linked, funded | Historical, linked, funded | Historical, linked | Historical, linked |
| Direct reinvestment | Historical acquisition from dividend net | Explicit direct reinvestment | Explicit source and acquisition confirmation | Explicit source and acquisition confirmation |
| Standalone fee / actual tax | Historical, linked, funded | Historical, linked, funded | Historical, linked | Historical, linked |
| Same-owner holding transfer | Unit and basis movement | Source and destination holdings | Verified outgoing row and mapped holdings | Verified outgoing row and mapped holdings |
| Valuation | Dated history and MD14/MD15 precedence | Valuation editing and explicit conflict resolution | Confirmed market value, subject to MD14/MD15 | Confirmed market value, subject to MD14/MD15 |

The M8 acceptance contract in §23 covers these historical, linked and valuation paths. No
separate original FI2.16 implementation plan is tracked in the baseline. The approved plan
defines funded accounting for manual commands. The import scope in §23 explicitly leaves new
funding to the manual workflow. Import-funded posting and linked sale proceeds need an explicit
import cash account and settlement mapping, plus reconciliation against booked cash evidence.

The approval path distinguishes labeled dividend gross, net and actual withholding. The picker
uses M4 acquisition cost and M6 cash eligibility. It drops selections when confirmation changes
and requires a new choice if a selected payment becomes ineligible. The owner-scoped server
revalidates date, direction, amount and relationship against the current transaction. Approval,
payment provenance, review decision, receipts and the sync checkpoint commit atomically. History
counts linked existing cash alongside applied investment evidence. Statement evidence links are
excluded from the new-posting count.

FI2.11 and FI2.13 still govern bank/card cash evidence. Authenticated demat uploads and staged
attachments converge on the same owner-scoped review path. The financial line fingerprint
preserves exact overlap detection across distinct PDFs after source deletion. See
[known issues](14-known-issues.md#fi216--advanced-demat-posting-financial-acceptance) for the
boundaries of matching and portable restore.

## 31. FI2.17 — issuer statement compatibility and OCR acceptance

Compatibility and acceptance milestone on branch `fi2-issuer-ocr-compatibility` (baseline
`f861928`). Validated real-world statement extraction against the existing FI2 import
infrastructure (`src/data/pdf.ts`, `backend/pdf-text.ts`, `src/domain/import/*`, FI2.12
reconciliation). No new parser, no new migration, no new dependency, no hosted OCR, no real issuer
documents accessed.

- **Actual evidence:** backend native text extraction verified on a real synthetic multi-page
  HDFC Bank statement (`e2e/fixtures/synthetic-multi-page-statement.pdf`): 2 pages, 2 dated INR
  debit rows extracted with exact paise and valid dates; repeated page header treated as structural.
- **Defect corrected:** a transaction-date year was captured as `lastFourDigits`, corrupting account
  attribution; last-four capture now requires account context. Regression added in
  `src/domain/import/statementParser.test.ts`; backend document-level assertion added in
  `backend/pdf-text.test.ts`.
- **OCR acceptance BLOCKED:** no browser/Playwright binaries in the environment, so actual OCR
  (canvas + Tesseract) could not be executed. OCR runtime assets are present and wired, but all OCR
  unit tests mock the engine. Actual OCR must be run against scanned, mixed-content, multi-page and
  password-protected scanned fixtures before OCR acceptance. No limits were raised.
- **No issuer is marked supported:** all formats (HDFC, ICICI, SBI, Axis, IDFC FIRST, HSBC; cards;
  CDSL/NSDL CAS, CAMS/KFintech) are synthetic-layout-only or not tested. Real authorized issuer
  documents are required for acceptance. See [known issues](14-known-issues.md#fi217---issuer-statement-compatibility-and-ocr-acceptance).

Verification used Node 24.15.0 and npm 11.12.1. The frontend suite passed 1,087 tests across 113
files. Disposable PostgreSQL 17 with scoped roles and forced RLS passed 239 tests, with zero
failures and seven established hosted skips.
 The tests exercise source and operation retries,
competing payment links and disposals, rollback, chronological and conflicting valuations,
authenticated pull, fresh V2 restore and the V1 loss safeguard. Coverage was 92.71% statements, 86.86% branches, 96.81% functions and 95.53% lines.
`verify:fast` passed with six pre-existing lint warnings. The canonical Turbopack build failed
to bind its PostCSS worker port, including elevated attempts. The diagnostic Webpack export
processed 64 prerender jobs, listed 63 static routes and emitted 61 index HTML files. Its offline fallback, 185-entry
precache, matching shell version, 19 OCR runtime files and export secret scan were verified.
The hosted-build check reached the intentional AL1 refusal. Migrations 001–027 and 029 and the
424 functional checklist entries are unchanged. Numbers 028 and 030 are unused.

## 32. CC1–CC5 — Shared credit-limit policy and credit-card engine

Documentation-only checkpoint. No application code, schema, migration, dependency, deployment, or configuration changed. No feature is marked Verified based on these records. All 424 functional checklist entries are unchanged; FI2.17 remains partially integrated/incomplete, FI2.18 blocked, FI2.19 pending, and the AL1 deployment hold remains active.

### 32.1 Approved accounting policies (CC-P01 … CC-P14)

- **CC-P01 Explicit membership:** shared credit-limit membership is explicitly assigned by the user; never automatic.
- **CC-P02 No issuer inference:** cards from the same issuer do not automatically share a limit; issuer names are not sufficient evidence.
- **CC-P03 Authoritative limit:** each shared-limit group has exactly one authoritative credit limit; member cards do not contribute duplicate limits to portfolio calculations.
- **CC-P04 Independent liabilities:** every card retains its own account identity, balance, transactions, statements, due dates, EMI records and payment history. Shared limits do not merge financial liabilities.
- **CC-P05 Portfolio aggregation:** each independent card limit and each shared group limit is counted exactly once.
- **CC-P06 Utilization:** independent card utilization = max(cardBalanceMinor, 0) / cardLimitMinor; shared group utilization = sum(max(memberBalanceMinor, 0)) / groupLimitMinor. Portfolio utilization uses unique known credit facilities and their corresponding numerators. Existing 30%/70% bands preserved; utilization is not capped at 100%.
- **CC-P07 Conservative overpayment:** a negative card balance does not increase another card's borrowing capacity; each member's balance contribution is clamped at zero for utilization. Actual signed balances are preserved for debt, accounting and net worth.
- **CC-P08 Available credit and over-limit:** estimated available credit per facility = max(0, limitMinor - utilizedMinor); over-limit = max(0, utilizedMinor - limitMinor). Portfolio available credit is the sum of each facility's independently calculated available credit. Calculated availability is distinguished from issuer-reported availability.
- **CC-P09 Unknown limits:** missing or invalid limits remain unknown; no zero substitution or fabricated limit. Incomplete portfolio coverage labels known-limit subtotals and utilization as partial; debt from unknown-limit facilities is excluded from the known-limit utilization numerator but preserved in all financial totals.
- **CC-P10 Financial neutrality:** creating, editing, grouping, ungrouping or removing a shared-limit configuration never modifies card balances, transaction history, statements, payment history, income/expenses, or account-based or investment-inclusive net worth. Group changes affect credit-capacity calculations only.
- **CC-P11 Statement-reported limits:** imported statement credit limits and available credit are evidence, not automatic configuration changes; explicit confirmation is required before modifying authoritative limits. Conflicting reported limits remain reviewable.
- **CC-P12 Backup compatibility:** V2 preserves shared-limit relationships losslessly; V1 export refuses when active shared-limit relationships cannot be represented without information loss. Legacy backups without shared-limit information restore independent cards without fabricated membership.
- **CC-P13 Integrity:** owner isolation, atomic writes, safe integer paise, referential integrity, synchronization conflict handling and existing financial invariants are preserved.
- **CC-P14 Simplicity:** existing models, repositories, settings, UI components and synchronization infrastructure are reused; no configurable accounting engines or parallel credit-card subsystems.

### 32.2 Milestones CC1–CC5

**CC1 — Shared-limit domain.** Scope: explicit shared-limit representation, pure domain validation, independent and shared utilization, unique portfolio credit limits, available-credit and over-limit calculations, unknown-limit handling, legacy independent-card compatibility. Depends on: none. Acceptance: exact integer paise; no duplicate limit aggregation; no automatic issuer grouping; no financial balance mutations; focused domain tests covering independent, shared, mixed, overpaid, over-limit and unknown-limit cases. No persistence or UI implementation.

**CC2 — Persistence and integrity.** Depends on CC1. Scope: local persistence; owner-scoped PostgreSQL persistence; atomic group and membership operations; account removal and stale-reference handling; authenticated workspace synchronization; conflict handling; V2 lossless backup/restore; V1 evidence-loss guard. Acceptance: local reload preserves configuration; PostgreSQL owner isolation and command validation; atomic failure rollback; safe concurrent membership changes; no dangling or cross-owner membership; fresh V2 restore preserves relationships and calculated summaries; existing financial balances and net worth unchanged.

**CC3 — Credit-card experience.** Depends on CC1 and CC2. Scope: existing account creation/editing; explicit independent/shared limit selection; shared group creation and management; card detail and portfolio summaries; group membership changes; shared utilization and estimated available credit; unknown and over-limit states. Acceptance: existing card screens reused; clear distinction between individual debt and shared borrowing capacity; no duplicated limits; responsive desktop/mobile; privacy mode respected; accessible controls; no automatic financial changes.

**CC4 — Statement reconciliation.** Depends on CC1–CC3. Scope: individual card statement balances; total and minimum amounts due; reported credit limit and available credit; shared-limit discrepancies; explicit confirmation of limit changes; existing FI2 import/reconciliation integration. Acceptance: statement-reported values distinguishable from authoritative configuration; no silent limit updates; conflicting evidence reviewable; card statements and payment obligations remain independent; FI2.11 duplicate prevention and FI2.13 approval authority preserved; no invented statement values or automatic balancing transactions.

**CC5 — Payment integrity and combined acceptance.** Depends on CC1–CC4. Scope: existing card-payment provenance; FP-CC-017 reversal contract gap; FP-CC-018 cardTransactionId gap; EMI and installment regressions; refund and adjustment behavior; combined credit-card financial acceptance. Coordinates with existing linked-payment infrastructure and future TX work; no parallel provenance or reversal mechanisms. Acceptance: exact payment and reversal effects; no duplicate settlements; no fabricated transaction links; atomic failure rollback; correct ordinary income/expense exclusions; correct account-based and investment-inclusive net worth; V2 lossless restore; actual PostgreSQL acceptance where relevant; combined local and authenticated regression coverage.

### 32.3 Checklist mapping (FP-CC-001 … FP-CC-033)

Module 4 (`docs/13-functional-feature-checklist.md` §4, lines 258–296) retains all 33 entries unchanged at "Partially functional". Mapping:
- CC1 domain: FP-CC-002 (card outstanding), FP-CC-003 (utilization), FP-CC-016 (settlement excluded), FP-CC-021 (Credit Card Bill category).
- CC2 persistence: FP-CC-001 (card detail), FP-CC-004 (statement period), FP-CC-005 (upcoming dates), FP-CC-024 (empty state).
- CC3 experience: FP-CC-006–FP-CC-009, FP-CC-010–FP-CC-015 (card payments), FP-CC-022, FP-CC-023.
- CC4 statement reconciliation: FP-CC-004, FP-CC-005, FP-CC-006.
- CC5 payment integrity: FP-CC-010–FP-CC-017, FP-CC-018, FP-CC-019, FP-CC-020, FP-CC-025–FP-CC-033 (EMI).
No existing status is changed; no feature is marked Verified.

### 32.4 Recommended persistence architecture — Option B (dedicated shared-limit entity)

Compared against Option A (shared-limit configuration within an existing owner settings group):

- **Single authoritative membership representation:** Option B stores one group row with an explicit limit and separate membership rows linking cards to the group. Option A risks scattered group IDs inside settings.
- **Referential integrity:** Option B uses owner-scoped FKs from membership to cards and group, matching existing `card_payments`/`credit_card_emis` conventions (`backend/migrations/001_ledger.sql`). Option A has no natural FK target for membership.
- **Atomic updates:** Option B group + membership changes commit in one transaction via existing `UnitOfWork`/repository pattern. Option A settings-blob updates are harder to make atomic and conflict-safe.
- **Account deletion / group dissolution:** Option B cascades or guards membership deletion explicitly; Option A requires parsing and rewriting settings.
- **Concurrent edits:** Option B supports row-level locking and revision convergence on the group entity; Option A settings-blob last-write-wins risks lost membership updates.
- **Owner isolation:** Option B group rows are owner-scoped with RLS, consistent with `panam.accounts`. Option A owner-scoped settings is possible but less granular.
- **V2 backup:** Option B additive group/membership tables map cleanly to v2 codec; v1 export guard (CC-P12) is explicit. Option A extends an existing settings payload with unclear v1 loss boundaries.
- **Synchronization complexity:** Option B reuses existing ordered-revision sync for a new owner-scoped entity. Option A couples credit-limit config to general settings sync.

**Recommendation:** Option B — a dedicated owner-scoped shared-limit entity with explicit card membership, implemented additively (new tables, no changes to existing account schema), backed by `src/data/db/schema.ts` (Dexie) and `backend/migrations/` (PostgreSQL). Supporting paths: `src/domain/services/card.ts` (utilization), `src/domain/models/entities.ts` (Account), `src/data/repositories/`, `src/data/backup/v2.ts`/`v1-codec.ts`, `backend/migrations/001_ledger.sql`. Architecture selection remains subject to approval before CC1 implementation.

### 32.5 Recommended group lifecycle rules (not implemented)

- Creating a group from cards with different existing limits: user selects the authoritative group limit; existing per-card limits are retained as independent evidence but excluded from portfolio aggregation while grouped (CC-P03/CC-P05). No limit is fabricated or redistributed.
- Removing one card from a group: card reverts to its own independent limit (if known) or unknown; group limit and other members unchanged.
- Moving a card between groups: leave previous group, join new; no balance or limit mutation.
- Dissolving a group: all members revert to independent status; group deleted; no capacity redistribution.
- Closing the last member card: group dissolved; no replacement limit fabricated.
- Restoring legacy independent limits: cards restore independent; no shared membership fabricated (CC-P12).
- Concurrent membership changes: revision-converged; last writer wins at group level with membership merge; conflicts surfaced for review.
No behavior is implemented by this checkpoint.

### 32.6 Outstanding product decisions (approval required before CC1)

1. Confirm CC1–CC5 identifiers, titles, scope, dependencies and acceptance criteria as recorded above.
2. Approve Option B persistence architecture and its exact source paths.
3. Approve shared-limit group limit selection when grouped cards carry differing pre-existing limits.
4. Approve V1 export refusal behavior and message for active shared-limit relationships (CC-P12).
5. Approve concurrent membership conflict resolution UI/reporting.
6. Approve any addition of shared-limit fields to the v2 backup codec and v1 export refusal.

Existing FI2 and investment-engine decisions are preserved. No behavior change results from this documentation-only checkpoint.

### 32.7 Proposed CC2 persistence design (reconciles CC1 representation, subject to approval)

The CC1 domain implementation represents shared credit-limit membership as a single optional
`creditLimitGroupId` reference on `Account`, with a dedicated `CreditLimitGroup` entity carrying the
authoritative group limit. There is no separate membership table and no duplicate membership list;
`Account.creditLimitGroupId` is the single source of truth for membership (CC-P01, CC-P14).

This differs from the CC0-P section 32.4 Option B recommendation (separate group and membership tables).
The CC1 representation is simpler (CC-P14) and is reconciled here as the proposed CC2 design:

- **Dedicated CreditLimitGroup entity** — owner-scoped, carries exactly one authoritative `creditLimitMinor` (CC-P03).
- **Single optional `creditLimitGroupId` on Account** — flat ID reference, undefined = independent (CC-P01). No separate membership table or duplicate membership list.
- **Owner-scoped referential integrity** — group rows are owner-scoped with RLS, consistent with `panam.accounts`; membership references resolve through `Account.creditLimitGroupId`.
- **Atomic membership and group lifecycle operations** — group creation, member assignment, removal, and dissolution commit atomically via `UnitOfWork`/repository pattern; cascade semantics per `docs/03-data-models.md` §4.

This design is **proposed for CC2 and subject to explicit product approval**. No persistence, schema, migration, backup codec, or application code is implemented by this checkpoint.

### 32.8 CC2-FIN integrity contract

- Group creation commits with at least one explicit credit-card member. Removing the last member
  deletes the group in the same command. Dissolution clears each member's independent limit.
  Individual removal requires an explicit independent limit or an explicit unknown value.
- Dexie v4 adds group storage and the membership index. Migrations 031 and 032 use owner-scoped
  keys and forced RLS. Migration 032 checks card membership on the account row and validates
  group membership at the end of the transaction. The migration runner retains 031's checksum.
- The CL11 command contains the previous membership and the explicit limit selection when leaving
  a group. Pull publishes the resulting records and deletions. Conflicted requests remain
  recoverable and a reapplied operation receives a new ID.
- V2 includes group and membership data and accepts older V2 files without groups. V1 refuses
  shared-limit data. Initial workspace checksums remain compatible with workspaces published
  before shared limits. Authenticated restore remains outside this checkpoint.

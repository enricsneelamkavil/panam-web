# 10 — Web Product Roadmap

**Depends on:** `08-decisions.md`, `09-web-architecture.md`
**Ordering principle:** database → financial logic → tests → screens. Every phase ends with a green gate; no phase starts before its dependencies pass.
**Scope note:** phases are ordered for Panam Web as an independent product. Phase gates mean _agreement with the approved decisions_ (`08-decisions.md`) _and the web product acceptance checklist_ (`11-web-product-acceptance-checklist.md`); no parity with any other application is required.

---

## 0. Dependency graph

```
Phase 0  Foundations & decisions
   │
   ├──▶ Phase 1  Domain core  ◀──────────────┐
   │        │                               │
   │        ▼                               │
   │    Phase 2  Persistence + backup       │
   │        │                               │
   │        ▼                               │
   │    Phase 3  App shell + PWA + lock     │
   │        │                               │
   │        ├──▶ Phase 4  Accounts & transactions
   │        │        │
   │        │        ├──▶ Phase 5  Lending & settlements
   │        │        │
   │        │        ├──▶ Phase 6  Recurring / autopay / investments / EMI / loans
   │        │        │        │
   │        │        └────────┴──▶ Phase 7  Dashboards & analytics
   │        │                              │
   │        │                              ▼
   │        └──▶ Phase 8  Import pipelines (email / PDF / demat / receipt / voice)
   │                     │
   │                     ▼
   │                 Phase 9  Google integration (OAuth / Gmail / Drive)
   │                     │
   │                     ▼
   │                 Phase 10 Automation & notifications
   │                     │
   └─────────────────────┴──▶ Phase 11 Hardening & launch
                                  │
                                  └──▶ Phase 12 (optional) Sync / chat / insurance
```

**Critical path:** 0 → 1 → 2 → 3 → 4 → 6 → 7 → 11.
Phases 5, 8, 9, 10 can overlap with 6/7 once 4 is stable, but 9 depends on 8, and 10 depends on 6 + 9.

---

## 1. Global definition of done

A phase is complete only when:

1. All acceptance criteria are demonstrably met.
2. Unit/integration tests for new domain logic pass in CI.
3. No `any` added in `domain/` or `data/`.
4. Boundary lint passes (no React/Dexie imports in `domain/`).
5. The feature works offline (except explicitly network-dependent features).
6. Keyboard-only and screen-reader smoke check passes.
7. A short note is added to `/health` or docs if a known limitation remains.
8. No feature from the product inventory (`archive/01-feature-inventory.md`) is silently missing; the feature checklist (`11-web-product-acceptance-checklist.md`) is updated.

---

## Phase 0 — Decisions, foundations, and guardrails

**Goal:** remove ambiguity and set up a repo that enforces the architecture before any feature code.

**Depends on:** the approved decision log in `08-decisions.md` §6 (D-02, D-03, D-07, D-09, D-10, D-13 are settled as of 2026-12-01).

**Deliverables**

- Signed decision log (approved/rejected per D-xx).
- Next.js + TypeScript strict scaffold with Tailwind, shadcn, ESLint, Prettier, Vitest, Playwright.
- `tsconfig` strict flags (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
- Import-boundary lint rules.
- CI pipeline: typecheck, lint, unit, integration, build.
- Design tokens: spacing, typography, colors, dark mode, tabular numerals.
- Error/Result primitives, ID helpers, logger (local only).
- Test fixtures directory with at least one synthetic backup and one email.
- `browserslist` set to Safari ≥ 16.4, Chrome/Edge ≥ 110, Firefox ≥ 115 ESR, and the matching Playwright projects configured.

**Acceptance criteria**

- `npm run verify` (typecheck, lint, unit tests, static build) passes on the app shell.
- A deliberate import of `dexie` inside `domain/` fails lint/CI.
- Every decision in `08-decisions.md` §6 is either approved or explicitly deferred; D-11 (Gmail public launch) must be resolved before a public, verified Gmail import, not before development.

**Verification**

- CI run on a throwaway PR.
- Manual: boundary rule, strict flags, Playwright smoke.

**Status (2026-12-01): scaffolding subset complete, Phase 0 not fully closed.**

Verified in this repository:

- `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build` all pass under Node 24.15.0.
- Static export emits `out/`; Playwright smoke passes on Chromium and mobile Safari emulation.
- Layer boundaries are enforced by ESLint (`domain/` restricted; UI cannot import Dexie).
- Shell, theme tokens, manifest, 54 route placeholders, strict flags, `.env.example`, and README exist.
- `lib/` primitives: `Result`/`AppError`, ID helpers, local-only logger, invariants, tabular-money utility.

Still outstanding before Phase 0 can be marked complete:

- CI provider configuration (no repository/remote exists yet).
- Golden fixture stubs (`backup-v1`, sample email) — required by Phase 2.
- Storybook or a component gallery for tokens.
- Integration-test harness (`fake-indexeddb`) — belongs with Phase 2.

**Implementation numbering note:** the product instruction called this scaffolding pass “Phase 1”, but the roadmap reserves Phase 1 for the domain core. The domain core has since been implemented and verified below. The next roadmap phase is **Phase 2 — Persistence, migrations, and backup codecs**.

**Risks:** decision paralysis on D-10/D-13 (already resolved); scope creep into feature screens during scaffolding.

---

## Phase 1 — Domain core (no UI, no database)

**Goal:** encode every financial rule from `05-business-logic.md` as pure, tested TypeScript.

**Depends on:** Phase 0.

**Deliverables**

| Module                              | Contents                                                            |
| ----------------------------------- | ------------------------------------------------------------------- |
| `domain/money`                      | paise arithmetic, parsing/formatting, largest-remainder allocation  |
| `domain/models`                     | all entity types and enums (from `09-web-architecture.md` §5)       |
| `domain/dates`                      | period resolver, salary cycle, month arithmetic, local-date helpers |
| `domain/services/balance`           | `balanceDelta`, apply/reverse, transfers                            |
| `domain/services/aggregation`       | flow totals, category totals, uncategorized, trends                 |
| `domain/services/split`             | allocations + lending-entry drafts                                  |
| `domain/services/lending`           | ledger signs, net balance, settle-up drafts                         |
| `domain/services/recurring`         | 12-month generation, pause/cancel/restart                           |
| `domain/services/autopay`           | eligibility predicate, due selection (pure)                         |
| `domain/services/emi` + `loan`      | installment generation, remaining amount                            |
| `domain/services/investment`        | invested value, contribution                                        |
| `domain/services/card`              | statement period, utilization, fee waiver                           |
| `domain/import/refundMatcher`       | 30-day algorithm                                                    |
| `domain/import/statementReconciler` | match rules ±1 day / exact paise / direction / last-4               |
| `domain/events/projector`           | source → event mapping table                                        |
| `domain/services/dues`              | upcoming dues, commitments, 12-month outlook                        |
| `domain/services/replay`            | monthly replay + insights                                           |

**Acceptance criteria**

- Every rule in `05-business-logic.md` §2–§11, §15, §16 has at least one test.
- Split allocation sums exactly to the total for 10,000 randomized cases (fast-check).
- Balance invariants hold: applying then reversing any transaction is a no-op.
- Flow invariants: transfers, adjustments, lending repayments, card settlements never enter income/expense.
- Refund never exceeds its original debit.
- Salary cycle handles month-end, first/last/custom, and the "today before salary day" rollover.
- EMI/loan schedules generate `tenureMonths` rows for month-end start dates.
- Domain coverage ≥ 85%; no `any`.

**Verification**

- `npm run test:coverage` with coverage report.
- Golden test: a fixed dataset produces documented totals.
- Property test report.

**Risks**

- Ambiguous rules (split rounding, refund tie-breaks). Mitigation: encode the documented assumption and flag it in `11-web-product-acceptance-checklist.md`.
- The G-13 decision (fix vs preserve) changes expected outputs. Mitigation: encode the approved behaviour from `08-decisions.md` (D-09) and flag any deviation in `11-web-product-acceptance-checklist.md`.

**Status (2026-12-02): Phase 1 complete; local verification green.**

Implemented under `src/domain/`:

- `money` (integer paise, parsing/formatting, largest-remainder allocation) and `dates` (civil dates,
  Asia/Kolkata instants, salary cycle/monthly/custom periods).
- `models/entities` + `models/enums` (all Phase 1 entity shapes and exclusion/sign mappings).
- Services: `balance`, `aggregation`, `split`, `lending`, `schedule`, `recurring`, `autopay`, `emi`,
  `loan`, `investment`, `card`, `dues`, `replay`.
- Import: `refundMatcher`, `statementReconciler`.
- Events: `projector`, using the verified Swift `MoneyEventSync` precedence. Card purchases project
  as plain `expense`; the aspirational `creditCardPurchase`/`creditCardPayment` rows in `09-web-architecture.md` §8.1
  are not used for transactions.
- Test support: `testing/factories`, `testing/golden` (fixed December 2026 dataset with documented
  totals), and the split property test.

Rules resolved during implementation:

- D-09 X-1…X-6 are implemented: corrected 7-day/net-worth history, loans in dues/commitments/outlook,
  income recurring creates income, split effective amounts in burn/category totals, card trend sign,
  and wallet included in liquid cash consistently.
- Split allocation uses largest remainder with an exact integer sum; ties go to the earliest
  participant after the user (X-7).
- D-08 net worth is `bank + cash + wallet − card outstanding`; available balance excludes cards.

Verified commands (Node 24.15.0, repository root):

- `npx tsc --noEmit` — pass.
- `npm run lint` — pass, no warnings.
- `npm run test:coverage` — at Phase-1 close: 25 files, 213 tests. **Current full suite (re-verified after restructuring): 35 files, 281 tests, all pass; statements 96%, branches 87.57%, functions 98.14%, lines 97.96%; no `any`.**
- `npm run build` — pass; static export generated 62 prerendered outputs, including all static
  query-parameter detail routes and `/email/demat/match/`.
- `npm run test:e2e` — 12/12 pass on Chromium and mobile-Safari emulation, including missing,
  invalid, and valid query references against the exported `out/` directory.
- Route conversion: all 24 former dynamic sentinel directories were removed. Detail pages validate
  missing/malformed references in-app before any lookup and expose an optional repository lookup for
  the unknown/deleted state.

Recorded uncertainties (not invented into rules):

- Settle-up overpayment is still unguarded; `05-business-logic.md` does not define a cap or overpayment rule.
- EMI installments remain excluded from upcoming dues and the 12-month outlook, matching the
  verified scope; they are included in month-end commitments.
- Salary-cycle ends use `addMonths(start, 1)`, so a month-end start can clamp in the next month
  (for example Feb 28 → Mar 28), matching the Swift `Calendar` call.

---

## Phase 2 — Persistence, migrations, and backup codecs

**Status (repository restructuring task):** a **recovery checkpoint** commit exists (`wip(data): Phase 2 persistence,
migrations and backup codecs (recovery checkpoint)`); **Phase 2 is NOT marked complete**, and no Phase 2
implementation is part of this task. See shipped status under `09-web-architecture.md` §6/§14 and verification
results in this repository; acceptance criteria below remain authoritative for closing Phase 2.

**Goal:** a durable, versioned store that enforces relationships and can round-trip existing data.

**Persistence sign-off (Checkpoint 2D, NOT Phase-2 complete):** `docs/11-web-product-acceptance-checklist.md`
(persistence classification) + `docs/12-performance-report.md` + `docs/07-risks-and-issues.md`. **`scanOrphans`
optimized; single-tx restore; storage-durability helper; mandatory feature gates deferred; no schema redesign.**

**Depends on:** Phase 1.

**Deliverables**

- Dexie schema v1 (all tables/indexes from `09-web-architecture.md` §6).
- Repositories with transactional commands and cascade semantics.
- `UnitOfWork` abstraction used by every write.
- `events` projection maintained on writes + `rebuildEvents()`.
- Settings row read/write with defaults.
- Secrets table + AES-GCM encryption service (D-05).
- **v1 backup importer** with schema validation and the documented default map.
- **v2 exporter** and **v1-compatible exporter**.
- Import report (counts + lossy fields).
- Integrity checks: orphan scan (**`scanOrphans` reads each table once; Checkpoint 2D**), duplicate IDs, balance recalculation diff. (**`repairOrphans()` documented-not-implemented; no auto repair.**)
- Restore **single-transaction atomic + no rollback (Checkpoint 2B.1/2D); snapshot+rollback superseded**.
- Dexie migration test harness.

**Acceptance criteria**

- Import `backup-v1-full.json` → every entity count matches; every supported field matches.
- Export v1 → re-import → structural diff empty except documented defaults, and the diff report lists them.
- Deleting a parent cascades exactly as `03-data-models.md` §4 specifies.
- Killing the tab mid-import leaves no partial data (transaction rollback). (Checkpoint 2D actual-browser: single `rw`; **page-termination-before-commit test INCONCLUSIVE**; no OS-crash/power-loss claim.)
- A corrupt backup is rejected with a field-level error, without touching existing data.
- Rebuild events is idempotent.
- Repository tests run against `fake-indexeddb`.
- A benchmark with 50,000 synthetic transactions keeps indexed range queries and event projection within the budget in `09-web-architecture.md` §19.

**Verification**

- Integration suite + golden round-trip test.
- Manual: import a real backup in the browser, compare totals against the source export.

**Risks**

- Real backups may contain unexpected field shapes. Mitigation: permissive Zod with `.passthrough()` on v1, strict on v2.
- Quota limits with large histories. Mitigation: batched inserts, progress, quota detection.

---

## Phase 3 — App shell, routing, PWA, and lock

**Goal:** a navigable, installable, offline shell with the correct information architecture.

**Depends on:** Phase 2.

**Deliverables**

- Route groups and every route in `09-web-architecture.md` §4.1 (pages may be stubs initially).
- Responsive shell: bottom tabs, rail, sidebar, top bar.
- Command palette (desktop).
- Theme + density + privacy-mode masking.
- Service worker (Serwist), manifest, icons, offline fallback.
- App lock: passphrase/WebAuthn gate, auto-lock timer, background relock.
- Global error boundary + `not-found` + `error` routes.
- Restore blocking state.
- Empty states and loading skeletons.

**Acceptance criteria**

- Every route is reachable by URL and by navigation.
- At 390/768/1440 px there is no horizontal scroll; navigation is usable with touch and keyboard.
- With the network disabled, all routes load from cache and show correct empty states.
- Lock engages on reload and after the configured idle time; unlock restores the exact route.
- `manifest` passes installability checks; Lighthouse PWA installable.

**Verification**

- Playwright: route crawl, offline reload, install prompt check.
- axe: zero serious issues on shell routes.

**Risks:** service-worker caching of stale shells. Mitigation: versioned precache + update toast.

---

## Phase 4 — Accounts and transactions

**Goal:** the core money-in/money-out loop, including splits and transfers.

**Depends on:** Phase 3.

**Deliverables**

- Accounts list/detail/create/edit; `safelyDelete`.
- Transaction list with day grouping, search, filters, hide-daily-recurring.
- Add/edit transaction for all 9 types.
- Transfers (two distinct accounts).
- Adjustments (signed, note required).
- Splits (equal/by amount, locked rows, redistribution) + allocations + lending entries.
- Multi-payment-method transactions.
- "Someone else paid" → borrowed lending entry, no balance movement.
- Refunds with optional link to original.
- Payment-method/account compatibility rules.
- Category, merchant, UPI-app screens.
- Privacy masking everywhere.

**Acceptance criteria**

- Balance changes match `balanceDelta` for every type and account type.
- Card balance sign is correct (positive = debt).
- Split spend uses `effectiveAmount`; the account moves the full amount.
- Transfers and adjustments never appear in flow totals.
- Deleting a transaction reverses its balance effect and removes split-derived lending entries.
- Editing reverses the old effect before applying the new one.
- Validation blocks: zero/negative amount, same from/to account, adjustment without note, missing category.
- Search finds by note/merchant/category and respects date filters.

**Verification**

- E2E journeys 1–3, 12 from `09-web-architecture.md` §17.3.
- Unit tests already cover math; here verify wiring.

**Risks:** split edit drift (original-app unknown). Mitigation: make the split parent the single source of truth and recompute allocations deterministically.

---

## Phase 5 — Lending and settlements

**Goal:** person ledger, split-derived entries, and settle-up.

**Depends on:** Phase 4.

**Deliverables**

- Lending ledger grouped by person, net balance.
- Person detail with history.
- Add/edit entry for four kinds; linked transaction creation.
- Settle up (full/partial) with `isLendingRepayment` transactions.
- Split-derived entries read-only except amount/date/note.
- Delete entry → reverse linked transaction.

**Acceptance criteria**

- `netBalance` sign correct (positive = they owe you); matches original semantics.
- Settle up creates a repayment entry and an excluded-from-flow transaction.
- Overpayment is either blocked or explicitly allowed with a warning (decision recorded).
- Deleting a person cascades entries and their transactions without orphan balances.

**Verification**

- E2E journey 2.
- Property test: ledger sum equals the sum of signed entries.

**Risks:** the settle-up overpayment guard is undefined (original app did not confirm; `05-business-logic.md` §21). Mitigation: choose "block with override" and document; do not invent silently.

---

## Phase 6 — Recurring, autopay, investments, EMI, loans

**Goal:** scheduled money, valuations, and installment schedules.

**Depends on:** Phase 4.

**Deliverables**

- Recurring list/detail/create/edit; pause/cancel/restart/reactivate.
- Occurrence generation (12 months) and regeneration of future unpaid.
- Mark paid / not paid / bounced.
- Autopay processor + run-on-open scheduler with idempotency.
- Investments list/detail/create/edit; lumpsum and SIP.
- Contribution marking; invested value; valuation fields.
- Credit-card EMIs and loans with upfront schedules; pay/unpay.
- Upcoming dues + 12-month outlook data (UI in Phase 7).

**Acceptance criteria**

- Generation creates exactly one occurrence per cadence step, to 12 months, skipping existing dates.
- Pause/cancel removes only future unpaid occurrences; history remains.
- Autopay pays due, unpaid, non-bounced, active, unpaused, autopay-enabled items at `expectedAmount`, dated to `dueDate`.
- Running autopay twice in a day does not double-pay.
- Marking paid creates exactly one linked transaction and applies balance.
- Unpay reverses and deletes the linked transaction.
- EMI/loan schedules have `tenureMonths` rows with correct month arithmetic.
- Investment `investedValue = prior + Σ contributions` for recurring, `amount` for lumpsum.
- `currentValue` is never derived from contributions.

**Verification**

- E2E journeys 5–7.
- Deterministic clock injection for scheduler tests.

**Risks:** timezone/date drift at midnight. Mitigation: all schedules use `LocalDate` + injected clock.

---

## Phase 7 — Dashboards and analytics

**Goal:** Today, Analyze, Replay, and Outlook with one aggregation engine.

**Depends on:** Phases 4 and 6.

**Deliverables**

- Today: pinned balance, summary (salary cycle/monthly/custom), upcoming dues, top categories, accounts, lending, recurring, loans, replay cards.
- Reorder/hide sections.
- Analyze: ranges, key metrics, cumulative spend, heat map, net-worth trend, income vs expense, category trend, yearly projection.
- Heat map → `/flow?date=…`.
- Monthly Replay with insights.
- 12-month outlook.
- Canonical net worth per D-08, labelled.
- Coverage/empty states for new users.

**Acceptance criteria**

- Every figure comes from `domain/services`, not component math.
- Salary-cycle start/end matches the documented rule for all three modes.
- Category totals + uncategorized == net expense (asserted in tests).
- Split transactions use `effectiveAmount` consistently.
- Historical charts use a single, documented reconstruction (D-09).
- Heat map day filter lands on the correct day and clears after use.
- Replay savings formula matches the documented definition (income − purchases − bills − investments) and is labelled approximate.

**Verification**

- Golden dataset with known totals, compared across Today/Analyze/Replay.
- Visual regression at 3 breakpoints.

**Risks:** performance on large histories. Mitigation: index-backed range queries, memoized aggregation, virtualization.

---

## Phase 8 — Import pipelines

**Goal:** bring external data in without leaving the device.

**Depends on:** Phase 4 (candidates need the transaction form) and Phase 2 (persisted queue).

**Deliverables**

- Deterministic email parser (port of `DeterministicEmailParser`) + `isGenuineTransaction` heuristics.
- Email fetch UI with sender terms, progress, dedupe, per-candidate review.
- PDF pipeline (PDF.js worker), password prompt + Keychain-equivalent encrypted storage.
- Statement extractor + reconciler → candidates.
- Demat extractor + investment matching UI.
- Receipt capture (camera/file) + OCR + editable review.
- Voice entry (Web Speech) + parser + review.
- AI provider interface; `none` default; optional server/BYOK.
- Persisted import batches/candidates with resume + expiry.

**Acceptance criteria**

- A saved Gmail/statement candidate survives a reload and can be resumed.
- Imported message IDs prevent duplicates and are pruned to a bounded set.
- Password-protected PDFs prompt once and remember per card/sender.
- Scanned PDFs fall back to OCR or a clear "no text" state.
- AI output is schema-validated and cross-checked against source text; it never writes directly.
- Every candidate path ends in the normal transaction editor.
- No file is uploaded in the default configuration.

**Verification**

- Fixture suite: 20 emails, 6 statements, 4 demat PDFs, 5 receipts.
- Manual: compare extracted transactions against the source documents for the same inputs.

**Risks:** parser accuracy. Mitigation: deterministic-first + human review; AI is an enhancement, not a dependency.

---

## Phase 9 — Google integration

**Goal:** connect Gmail and Drive with the token model, without a backend.

**Depends on:** Phase 8.

**Deliverables**

- GIS token client, connect/disconnect, expiry handling.
- **Q-2 spike first:** with a Web OAuth client in the owner’s existing Google Cloud project, confirm whether `files.list(spaces=appDataFolder)` sees a legacy v1 `panam_backup.json`. Gate the rest of the phase on the result.
- Gmail search/fetch/attachment with backoff.
- Drive `appDataFolder` backup: upload, list, download, overwrite.
- Auto-backup on open (scheduled in Phase 10).
- Clear UX for scope denial, restricted-scope testing mode, and "reconnect".

**Acceptance criteria**

- Tokens never touch `localStorage`; a reload requires re-consent.
- The Q-2 spike result is recorded. If cross-client access fails, the fallback (manual import + documented limitation in `11-web-product-acceptance-checklist.md`) is implemented before Drive UI work.
- Backup produces a legacy v1-compatible file (v1 mode); no new iOS dependency. Legacy backup compatibility is retained.
- Restore from Drive uses the same validated importer as local import.
- 401/403/429 paths show actionable messages.
- No Google call happens without an explicit user action or an enabled automation.

**Verification**

- Manual against a test Google account.
- Mocked integration tests for error paths.

**Risks:** restricted-scope verification and quota. Mitigation: testing mode + self-host client; document the constraint.

---

## Phase 10 — Automation and notifications

**Goal:** replicate the "runs when opened" jobs and honest reminders.

**Depends on:** Phases 6 and 9.

**Deliverables**

- `runDueJobs` on start/visibility, with `jobRuns` compare-and-set.
- Autopay, auto-backup, auto-email-fetch, statement check.
- Settings for hours/toggles.
- In-app reminders + Notification API while open.
- Status panel: last run, result, next eligible time.

**Acceptance criteria**

- Each job runs at most once per local day after its hour.
- Two tabs open simultaneously do not double-run (single-writer lock).
- Missed days do not cause a burst of catch-up payments beyond one run.
- The UI states clearly that closed-browser notifications are unavailable.

**Verification**

- Fake clock + two-tab Playwright test.
- Manual: set hour to now, confirm one run, reload, confirm no second run.

**Risks:** multi-tab races. Mitigation: Dexie transaction + `jobRuns` CAS; `BroadcastChannel` to notify tabs.

---

## Phase 11 — Hardening and launch

**Goal:** security, accessibility, performance, and release readiness.

**Depends on:** Phases 3–10.

**Deliverables**

- CSP/HSTS/headers verified in production.
- Secrets encryption audit.
- Full a11y pass (keyboard, focus order, announcements, contrast).
- Localization scaffolding (strings extracted, `en-IN` only).
- Performance budget enforcement.
- Full E2E suite + visual regression.
- Backup/restore disaster drill.
- Deployment runbook, rollback plan.
- User-facing data-import guide (legacy v1 backup + v2 restore).
- Feature checklist signed off.

**Acceptance criteria**

- Lighthouse: Performance ≥ 90, Accessibility ≥ 95, PWA installable.
- Zero serious axe violations.
- Bundle budgets met.
- Restore-from-corrupt-file leaves data intact.
- All `11-web-product-acceptance-checklist.md` rows are Done, Partial (with reason), or Deferred (approved).
- D-11 is resolved if public Gmail import is in the launch scope; otherwise it stays a documented Testing-mode limitation.

**Verification**

- Production smoke on Vercel preview.
- Load test with 20k transactions.
- Cross-browser matrix (Chrome, Edge, Safari, Firefox).

---

## Phase 12 (optional, separate approval) — Sync, chat, insurance

**Goal:** capabilities deliberately outside v1.

| Item             | Prerequisite                        | Notes                                            |
| ---------------- | ----------------------------------- | ------------------------------------------------ |
| Cloud sync       | Server + identity + conflict policy | `syncLog`, `deviceId`, `updatedAt` already exist |
| Web Push         | Server + VAPID + subscriptions      | Enables closed-tab reminders                     |
| Server-side AI   | Provider approval + cost model      | Enables scheduled parsing                        |
| Finance chat     | AI provider                         | UI and read-only tools already scoped            |
| Insurance module | New product spec                    | Do not invent during migration                   |

---

## 2. Cross-phase workstreams

These run continuously, not as phases:

| Workstream                | Cadence                                   |
| ------------------------- | ----------------------------------------- |
| Feature checklist updates | Every PR that changes a feature           |
| Golden fixtures           | Added with each parser/aggregation change |
| Accessibility             | Each new screen                           |
| Performance budget        | Each route added                          |
| Decision log              | Any deviation from `08-decisions.md`      |

---

## 3. Milestones

| Milestone             | Phases | Demonstrable outcome                        |
| --------------------- | ------ | ------------------------------------------- |
| M1 — Logic proven     | 0–1    | Domain rules pass tests; no UI              |
| M2 — Data durable     | 2      | Import/export round-trip; cascades          |
| M3 — App navigable    | 3      | Installable shell, offline, lock            |
| M4 — Daily driver     | 4–5    | Accounts, transactions, splits, lending     |
| M5 — Full money model | 6      | Recurring, autopay, investments, EMI, loans |
| M6 — Insight complete | 7      | Today, Analyze, Replay, Outlook             |
| M7 — Data in          | 8      | Email/PDF/demat/receipt/voice import        |
| M8 — Cloud bridge     | 9–10   | Google + scheduled-on-open jobs             |
| M9 — Launch           | 11     | Hardened, accessible, deployed              |

---

## 4. Indicative effort (relative, not a schedule)

| Phase | Size | Notes                                |
| ----- | ---- | ------------------------------------ |
| 0     | S    | Decisions dominate                   |
| 1     | L    | The highest-value, highest-risk work |
| 2     | L    | Schema + codecs + integrity          |
| 3     | M    | Shell and PWA                        |
| 4     | L    | Forms and money semantics            |
| 5     | M    | Builds on 4                          |
| 6     | L    | Generators and scheduler             |
| 7     | L    | Many charts and shared aggregation   |
| 8     | XL   | Parsers, PDF, OCR, AI                |
| 9     | M    | OAuth + Drive                        |
| 10    | S–M  | Scheduler + notifications            |
| 11    | M    | Hardening                            |

`XL` in Phase 8 is the main schedule risk; it should start early in parallel once Phase 4 is stable.

---

## 5. Phase gates (summary)

| Gate | Must be true                              |
| ---- | ----------------------------------------- |
| G0   | Decisions approved; CI green              |
| G1   | Domain coverage ≥ 85%; invariants pass    |
| G2   | Backup round-trip; cascades; rollback     |
| G3   | Offline shell; routes; lock; a11y smoke   |
| G4   | Core CRUD + splits + transfers correct    |
| G5   | Ledger + settlements correct              |
| G6   | Schedules + autopay idempotent            |
| G7   | One aggregation engine drives all reports |
| G8   | Import survives reload; fixtures pass     |
| G9   | Google connect; Drive round-trip          |
| G10  | Jobs once per day per tab-set             |
| G11  | Launch checklist complete                 |

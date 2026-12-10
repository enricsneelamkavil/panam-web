# 07 — Risks & Open Issues

**Status:** active — outstanding risks and unresolved questions for Panam Web.
**Origin:** consolidated from the original iOS audit (`archive/07-migration-gaps.md` preserves the migration-framed original). Gap IDs (`G-01`…`G-30`) are stable and referenced by `08-decisions.md` and the codebase.

> This document does **not** propose application code. It records risks, gaps, and open questions. Where a "gap" compared the web build against the original iOS app, the comparison is historical context: the _risk_ (what could go wrong financially or operationally) is what stays binding.

---

## 1. Executive summary

Panam Web is a **local-first web finance application with an optional cloud-connected mode**: React + Next.js static
export, a pure TypeScript domain layer, and Dexie/IndexedDB persistence. Local mode needs no backend. The optional
cloud mode (`NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`) uses the separately implemented Neon/PostgreSQL API, authenticated
owner workspaces, and ordered sync while retaining IndexedDB for offline use. This document lists **outstanding risks,
known defects (carried from the original app and preserved for compatibility), and unresolved questions** for Panam
Web. It does not require parity with any other application and does not depend on any source outside this repository;
historical original-app evidence is marked as such and preserved in `docs/archive/07-migration-gaps.md`.

Four structurally risky areas:

1. **On-device AI has no exact web equivalent.** The original app used Apple FoundationModels; Panam Web is
   deterministic-first with an optional AI provider (`none` default, D-13) and no server fallback in v1.
2. **Google/Gmail/Drive access** remains optional and scope-sensitive. The local browser-token integration and the
   optional cloud same-subject OAuth/refresh path coexist; Drive cross-client `appDataFolder` access remains
   unverified (G-02/Q-2), and legacy **backup JSON is a first-class local format** (D-07).
3. **Device-native capabilities** (Face ID, camera, speech, secrets, background tasks) are replaced, not matched:
   WebAuthn, Web Speech, encrypted secrets, on-open scheduling, no reliable background execution.
4. **The local data layer uses a derived `events` projection** plus cascade rules over IndexedDB; source entities are
   authoritative (D-01); integrity is maintained transactionally with `/health` scans and rebuild tools. Optional cloud
   storage is owner-scoped and does not replace the need for an independent recovery copy.

**Known defect — balance-history reconstruction (G-13):** the original app reconstructs history with rules that
invert expense signs (`05-business-logic.md` §10.5, §15.3; `docs/archive/07-migration-gaps.md`). Panam Web
**corrects** this with one `balanceDelta`-reversing reconstruction (D-09 X-1/X-2); verify any balance-history
chart against golden tests. Do not reintroduce original signs.

**Top five outstanding risks (Panam Web)**

| Rank | Risk                                             | Why                                                                                                            |
| ---- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 1    | No reliable background execution                 | Autopay/auto-fetch/auto-backup run on open; needs server scheduler for true background (D-12)                  |
| 2    | Gmail restricted scope + OAuth client isolation  | `gmail.readonly` verification; Drive `appDataFolder` cross-client access unverified (G-02, Q-2, D-11)          |
| 3    | Data integrity and recovery                       | IndexedDB can be evicted; deletes are destructive; local mode has no server copy, while optional cloud storage is not an independent backup; recovery discipline remains required (G-07/G-29/G-30) |
| 4    | AI extraction accuracy + on-device model absence | Deterministic-first + human review; optional provider; no FoundationModels equivalent (G-01/D-13)              |
| 5    | Financial-rule subtleties                        | Sign conventions, splits, dues, reconstruction correctness; must stay tested (see §4)                          |

---

## 2. Capability gaps (verified)

### G-01 — On-device AI has no web equivalent

**Verified:** `FoundationModels` is imported in 8 files and used for:

- email transaction parsing (`EmailTransactionParser`)
- statement line extraction (`StatementReconciler`)
- demat holding extraction (`DematHoldingExtractor`)
- receipt parsing (`ReceiptTransactionParser`)
- voice parsing (`VoiceTransactionParser`)
- finance chat and tool calling (`FinanceChatSession`, `FinanceTools`)

**Gap:** every parser checks `SystemLanguageModel.default.availability` and throws a user-facing error when unavailable. There is no server LLM fallback.

**Impact:** a web port must either:

- run a server-side model with equivalent structured output,
- run a client-side WASM/WebGPU model,
- replace parsing with deterministic parsers, or
- drop the feature.

**Assumption:** deterministic parsing alone will not match the current extraction quality for free-form statements and demat holdings. This is a product judgement, not a source-verified fact.

### G-02 — Gmail and Drive are tied to one OAuth client

**Verified:**

- `GmailAuthManager.clientID` is hardcoded.
- The matching reversed client ID is the only URL scheme in `Info.plist`.
- Scopes are `gmail.readonly` and `drive.appdata`.
- Gmail and Drive calls use `URLSession` directly against Google REST APIs.

**Gaps:**

- A web app needs its own OAuth client, redirect URIs, consent screen, and scope justification.
- `gmail.readonly` is a restricted scope; production use typically requires Google verification and possibly a security assessment. **Status unknown.**
- `drive.appdata` is private to the OAuth client. A new client cannot read the old app’s backup folder without sharing the same Google Cloud project.
- There is no server-side token storage or refresh architecture.

**Panam Web current state:** the bullets above remain the original-app evidence. Local mode retains the browser-token
integration; optional cloud mode now implements server-side OAuth storage and refresh for the same Google subject in
the separate backend. That later implementation does not resolve Gmail restricted-scope verification or the Drive
cross-client spike.

### G-03 — Background work is OS-scheduled

**Verified:**

- `BGTaskScheduler` registers `enric.Plush.autoBackup` and `enric.Plush.autoEmailFetch`.
- Autopay and auto-backup also run on foreground activation as a backstop.
- All “once per day” claims are check-then-set in UserDefaults, not locks.

**Gap:** browsers cannot run reliable daily jobs. Background scheduling requires a server scheduler/queue, plus a decision about what happens when the user is offline.

**Verified inconsistency:** bundle ID is `enric.Panam`, but BG task IDs and the background URLSession ID use `enric.Plush`.

### G-04 — Device-bound security and identity

**Verified:**

- Auth mode is stored in Keychain (`authMode`).
- Face ID/passcode lock uses `LAContext.deviceOwnerAuthentication`.
- Statement and demat PDF passwords are stored in Keychain.
- There is no server account, no password, and no multi-device sync.

**Gap:** a web app needs a real identity model (email/password, OAuth, or passkeys), server-side session management, and a replacement for Keychain. Face ID becomes WebAuthn or is dropped.

**Panam Web current state:** local mode remains browser-profile scoped. The optional cloud mode implements guest and
Google owner identity, server-side sessions, guest recovery, and owner/RLS isolation; household sharing is not part
of that scope. The original-app gap above is preserved as history rather than restated as the current architecture.

### G-05 — Native media and document pipelines

**Verified dependencies:**

| Feature             | Native stack                                                                      | Web gap                                  |
| ------------------- | --------------------------------------------------------------------------------- | ---------------------------------------- |
| Receipt scan        | `UIImagePickerController`, `PHPickerViewController`, Vision OCR, FoundationModels | Camera/file upload + OCR service/model   |
| Voice entry         | `AVAudioEngine`, `SFSpeechRecognizer`, FoundationModels                           | Web Speech API or server STT             |
| Statement import    | Gmail attachment download, PDFKit, FoundationModels                               | Gmail API + PDF.js/server parser + model |
| Demat import        | Same PDF pipeline                                                                 | Same                                     |
| Local notifications | `UNUserNotificationCenter`                                                        | Web Push or email                        |
| Siri                | `AppIntents`                                                                      | No equivalent                            |

### G-06 — No tests, no CI, no formal spec (original app); Panam Web status

**Original app (historical):** no test target, no test files, no CI configuration, no schema/versioning documents;
rules lived in view code. This motivated extracting a tested domain. **Full original-app observation preserved in
`docs/archive/07-migration-gaps.md`.**

**Panam Web (repository inspection; test counts are reported, not fresh):** FR1 confirmed **71 tracked test files**
and a supplied checkpoint reported **464 tests across 71 files** with **79.72% branch coverage against the retained
80% threshold**; FR1 did not rerun tests/coverage/build/E2E. Typecheck and lint passed in FR1. The repository has
formal schema versioning (`src/data/db/migrations.ts`, `meta.schemaVersion`), an explicit executable specification
(`05-business-logic.md` + `src/domain/` + `11-web-product-acceptance-checklist.md`), and remote CI deferred (D-32 —
the local `npm run verify` + `npm run test:e2e` gate remains authoritative). **Outstanding:** reproduce the current
suite/coverage, close the coverage threshold gap with meaningful tests, configure remote CI, and resolve original-app
unknowns (§12).

---

## 3. Data and storage gaps

### G-07 — Backup is lossy

**Verified omissions from `DriveBackupManager` mirrors:**

| Field                                                    | Model                 | Impact of loss                                         |
| -------------------------------------------------------- | --------------------- | ------------------------------------------------------ |
| `colorIndex`                                             | `Category`            | Category colors reset/reassign                         |
| `statementFetchDay`                                      | `Account`             | Automatic statement checks stop                        |
| `isPaused`, `pausedDate`                                 | `RecurringPayment`    | Paused subscriptions may resume behavior after restore |
| `currentValue`, `lastValuationDate`, `upstoxHoldingName` | `Investment`          | Investment valuations and demat auto-matching lost     |
| `paymentMethodsRaw`, `additionalPaymentMethodDetailsRaw` | `Transaction`         | Multi-method detail lost                               |
| `isBounced`, `bouncedDate`                               | `RecurringOccurrence` | Bounced history lost                                   |
| `MoneyEvent`                                             | derived               | Rebuilt intentionally                                  |

**Impact:** the V1 (legacy Drive JSON) format is **not** a complete export format — importing it yields the documented defaults for these fields. The V2 native format carries them all; this is why V2 is the default export (`08-decisions.md`, backup decisions).

### G-08 — Most settings are not backed up

Only four UserDefaults lists are in `SettingsBackup`:

- Gmail sender terms
- Statement sender terms
- Demat sender terms
- Known UPI apps

**Verified not backed up:** salary day/mode, lock and auto-lock, autopay hour, auto email fetch toggle, daily reminder, dashboard order/visibility, privacy mode, palette order, imported-email IDs, auto-fetch notices, and all migration flags.

### G-09 — No schema versioning or migration plan (original app); Panam Web status

**Original app (historical):** no `VersionedSchema`, no `SchemaMigrationPlan`, no `.xcdatamodeld`, no SQL migrations;
schema evolved by lightweight migration + one-off repairs; `BackupIDBackfill` exists because a lightweight
migration made all rows of a type share one `backupID`. **Preserved as known original-app defect.**

**Panam Web (verified in this repository):** explicit ordered `SCHEMA_VERSIONS` + `.upgrade()`
(`src/data/db/schema.ts`, `src/data/db/migrations.ts`, `migrations.test.ts`); `meta.schemaVersion`; integrity +
repair tools; backup v1/v2 `schemaVersion`; `id` always assigned at creation. **Outstanding data-integrity risk:** migration correctness on real user data
volumes still requires testing. Local mode has no independent server copy; optional cloud storage is not a substitute
for a verified backup/recovery policy; `/health` must be run.

### G-10 — Dual aggregation paths

**Verified:** some screens query `Transaction` directly (`DashboardView`, `DetailedDashboardView`, `FinanceTools`), while others query `MoneyEvent` (`MonthlyReplayView`, search, parts of `TransactionsView`).

**Impact:**

- The same period can be computed differently depending on the screen.
- `MoneyEvent` is derived and can drift if sync is missed.
- A web port must choose one source of truth or explicitly document both.

### G-11 — In-memory import candidates (original app); Panam Web status

**Original app (historical):** email, statement, and demat candidates live in memory on `EmailFetchCoordinator` /
sheet state; killing the app loses them; progress and results do not survive termination. **Known defect preserved.**

**Panam Web (corrected, D-21, verified):** candidates are persisted to `importBatches`/`importCandidates`
(`src/data/db/schema.ts`); tab kill does not lose them; resume review; bounded retention. **Outstanding:**
retention/expiry policy must be exercised; no silent loss.

### G-12 — Unbounded UserDefaults cache

**Verified:** `gmailImportedMessageIDs` is a plain `[String]` in UserDefaults with no pruning. It grows with every imported email.

---

## 4. Business-logic correctness risks

These are rules that a screen-by-screen implementation can easily miss.

| Risk                                 | Verified behavior                                       | Consequence if missed       |
| ------------------------------------ | ------------------------------------------------------- | --------------------------- |
| Card balance sign                    | Positive card balance = debt                            | Net worth inverted          |
| Split effective amount               | Account moves full amount; spend uses `myPortionAmount` | Spend overstated            |
| Transfers                            | Excluded from flow                                      | Income/expense inflated     |
| Lending repayments                   | Excluded from flow                                      | Income/expense inflated     |
| Card payment settlements             | Excluded from flow                                      | Double-counted spend        |
| Refund netting                       | Refunds reduce expense and category totals; not income  | Income/expense wrong        |
| Salary cycle                         | Start may move to previous month                        | Period totals wrong         |
| Autopay eligibility                  | Active, unpaused, autopay-enabled, non-bounced          | Wrong payments              |
| Occurrence generation                | 12 months ahead; skips paused/cancelled                 | Missing/extra dues          |
| EMI/loan generation                  | All installments upfront                                | Missing schedules           |
| Investment valuation                 | `currentValue` only from confirmed demat match          | Fake returns                |
| Demat invested amount                | Never read from statement                               | Inconsistent invested value |
| Loan installments excluded from dues | Not in dashboard/outlook                                | Missed loan payments        |
| Seven-day change                     | Only `.income` treated as positive                      | Inconsistent percentage     |

### G-13 — Historical balance reconstruction uses inverted sign rules

**Verified:** two charts reconstruct history with simplified rules that do not inverse `Account.balanceDelta`.

`DashboardView.totalBalance7DaysAgo` (used by the pinned “% past 7 days” label):

```swift
value -= transaction.type == .income ? transaction.amount : -transaction.amount
```

Walking the arithmetic for a bank account: each recent income _adds_ its amount to the reconstructed past balance, and each recent expense _adds_ too (because subtracting a negative). To get the past balance, this should be `value -= balanceDelta` (i.e. `+= amount` for expenses). As written, the reconstructed past balance is higher than today's for any expense, so the 7-day change can point the wrong way.

`DetailedDashboardView.netWorthPoints` uses:

```swift
case .bank, .cash, .wallet:
    bankCash -= transaction.type == .income ? transaction.amount : -transaction.amount
case .creditCard:
    creditCard -= transaction.type == .expense ? transaction.amount : -transaction.amount
```

The non-card branch has the same inverted expense sign. The card branch also models expenses as _reducing_ debt in the trend.

For contrast, `MonthlyReplayView.netWorthAtEnd` reconstructs history with a third rule that is closer to `balanceDelta`: it branches on `isIncomeLike` and applies opposite signs for card vs non-card accounts.

**Impact:** the same historical balance is reconstructed three different ways across the app, and at least the Dashboard 7-day change appears to have an inverted expense sign. This must be reproduced or corrected deliberately, not ported blindly. Whether the charts are visually plausible in practice is **unknown** without running the app.

### G-14 — Loan installments are not “upcoming dues”

**Original app (historical):** `FutureView` merges recurring and investment occurrences only; `unpaidCommitmentsThroughMonthEnd` includes recurring, SIPs, and EMIs — not loans; Upcoming Dues excludes loans.

**Impact:** an implementation can unintentionally keep this gap. Resolved: `08-decisions.md` D-09 includes loan installments in dues/commitments/outlook.

### G-15 — `MoneyEvent` type mapping is lossy

**Verified:** `MoneyEventSync` collapses several source distinctions:

- `Transaction.expense` + `isSplit` → `splitExpense`
- `RecurringOccurrence` with an “insurance” category name → `insurancePremium` (string matching, not a model)
- `CardPayment` cash advance → `cashWithdrawal`
- `LendingEntry` maps to `lending` or `borrowing` only, losing repayment direction

**Impact:** event-type-based analytics on the web will not match transaction-type-based analytics unless the mapping is preserved exactly.

### G-16 — Income-recurring templates are latent and inconsistent

**Verified:** `RecurringPayment.isIncome` exists, is mirrored in the backup, and is read by `MoneyEventSync` (to emit an `.income` event) and `MonthlyReplayView` (to label “Salary: …”). However:

- no UI writes `isIncome = true` (repository-wide search found no assignment in views),
- `RecurringOccurrence.markPaid` always creates a `.expense` transaction, regardless of `isIncome`.

**Impact:** if an income-recurring template is ever created (via restored data or a future UI), marking it paid would reduce the account balance and create an expense, while the derived `MoneyEvent` and Monthly Replay would treat it as income. This is a latent divergence that must be resolved before porting.

### G-17 — Analyze metrics use full split amounts and exclude wallets

**Verified:** in `DetailedDashboardView.computeMetrics`:

- `monthlyBurn` and the trailing 3-month average reduce raw `transaction.amount` rather than `effectiveAmount`, so a split expense counts at the full bill.
- `liquidCash` includes only `.bank` and `.cash` accounts; wallets are excluded.

Meanwhile the Dashboard's pinned “total balance” includes all non-card accounts (bank + cash + wallet), and the dashboard category totals use `effectiveAmount`.

**Impact:** “monthly burn”, “liquid cash”, and “total balance” can disagree across screens for the same period. A web port must decide whether to align them or preserve the differences.

### G-18 — No formal definition of “net worth”

**Verified:** different screens compute net worth differently:

- Dashboard pinned card: non-card balances only, card due shown separately.
- Detailed dashboard: non-card balances, card outstanding separately.
- `NetWorthTool`: non-card balances, card outstanding separately.
- App Intent: `(cash + investments) − credit`, which **includes investments** and **subtracts card debt**, unlike the dashboard.

**Impact:** “net worth” is not one formula across the app. A web port needs one definition or clearly labeled variants.

---

## 5. Product and scope gaps

### G-19 — Insurance is mentioned but not implemented

The original app mentions insurance. The model has (original + Panam Web):

- an `insurancePremium` `MoneyEventType`,
- an “Insurance” preset category,
- a shield icon for `insurancePremium`.

There is **no** insurance policy model, no premium schedule, no policy detail screen, and no insurer field. `RecurringPayment` can approximate a premium, but it is not insurance-specific.

**Status:** product gap, not a migration bug.

### G-20 — Original app had no backend/multi-user/sync; Panam cloud status

**Original app (historical):** all data was local; the only remote storage was a single-user Drive JSON. There was no
server, user table, household sharing, conflict resolution, or multi-device merge.

**Panam Web current state:** local mode still has no server identity or cross-device merge. The optional cloud mode
implements authenticated guest/Google owner identity, owner-scoped PostgreSQL tables with RLS, explicit workspace
migration, ordered revisions, and conflict review. It still has no household-sharing model, no claim that every
overlapping financial mutation is automatically recomputed, and no completed authoritative-ledger production cutover.
See `docs/backend-implementation-plan.md` and `docs/14-known-issues.md` for implementation/acceptance boundaries.

**Impact:** the historical architecture gap is no longer accurate for the repository as a whole, but local mode and
production cutover/recovery still carry the original ownership, sharing, and merge risks.

### G-21 — INR-only, India-specific assumptions

**Verified:**

- Currency is hardcoded to INR and `en_IN` locale throughout.
- Preset categories and sender lists are India-specific.
- UPI apps are India-specific.
- Statement parsing targets Indian bank/card formats.
- Demat parsing targets Indian brokers (e.g. Upstox).

**Impact:** internationalization is not a port; it is a new feature.

### G-22 — Unreachable finance chat

**Verified:** `FinanceChatView` is fully built with a chat UI, `FinanceChatSession`, and seven read-only tools, but **no call site presents it**.

**Impact:** decide whether to ship it, drop it, or expose it in the web app. Shipping it requires a model/tool-calling backend.

### G-23 — No deep links or shareable routes

**Verified:** the only URL handler is Google Sign-In’s callback. No universal links, no app-scheme routes, no per-screen URLs.

**Impact:** a web app’s routing model is greenfield. The iOS cross-tab handoff (Analyze heat map → Flow day filter) must become an explicit route/query.

### G-24 — Accessibility and localization were not audited

**Verified:** no localization files were found; strings are inline English. Accessibility labels exist in places but were not systematically audited.

**Status:** unknown scope; needs a separate audit.

---

## 6. Security and privacy gaps

### G-25 — Hardcoded OAuth client ID

The client ID is in source. This is normal for installed apps, but it means the web app cannot reuse it as-is and must register its own client.

### G-26 — Restricted Gmail scope

`gmail.readonly` is a restricted scope. Production use may require Google verification and a security assessment. **Status unknown from source.**

### G-27 — No explicit at-rest encryption configuration

**Verified:** no SQLCipher, no file-protection attributes, no encrypted backup. The SQLite store relies on iOS platform defaults.

**Assumption:** iOS Data Protection protects the file when the device is locked. Not confirmed in source.

### G-28 — Keychain accessibility not specified

`KeychainStore` sets no `kSecAttrAccessible` and no `kSecAttrSynchronizable`. Behavior depends on platform defaults. PDF passwords are sensitive and should be treated as such in any migration.

### G-29 — No audit trail

**Verified:** no `updatedAt`, no change log, no actor field, no soft delete. Financial edits are not auditable.

### G-30 — Local data has no recovery beyond an explicit backup

**Original app (historical):** if the user never enables auto-backup and never taps “Backup Now,” there is no second
copy. Restore is destructive.

**Panam Web current state:** local mode has the same need for an explicit local/Drive export. Optional cloud mode adds
owner-scoped server storage, but provider/database copies, sync journals, and backups are not independent recovery
copies and do not prove a verified authoritative cutover. Restore remains destructive and all-or-nothing.

---

## 7. Navigation and UX gaps

| Gap                          | Verified detail                                                                                                      | Migration impact                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Inconsistent stack ownership | Today/Flow/Investments own `NavigationStack`; Analyze’s is supplied by `ContentView`; pushed screens assume a parent | Need one router model                  |
| Modal-heavy flows            | Profile → Email Management → Transaction Mails → Edit Transaction                                                    | Deep-link/back-stack design            |
| Cross-tab handoff            | Analyze heat map sets a pending day filter and switches to Flow                                                      | Need explicit route + consumption rule |
| Global restore takeover      | Restore unmounts the entire app and shows a spinner                                                                  | Need blocking global state             |
| Add tab is a gesture         | Selecting Add opens a sheet and restores the previous tab                                                            | Need a clear “new transaction” route   |
| No deep links                | No routes for screens or records                                                                                     | Greenfield routing                     |
| Stale comment                | `DetailedDashboardView` says it is embedded in Dashboard, but it is the Analyze root                                 | Do not trust comments blindly          |

---

## 8. Technical-quality gaps

| Gap                                                                | Evidence      | Risk                                                                                                    |
| ------------------------------------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------- |
| Original app: no tests / no CI / no schema versioning (historical) | see G-06/G-09 | **Panam Web:** 71 tracked test files; supplied checkpoint reported 464 tests and 79.72% branch coverage vs 80% threshold, not reproduced by FR1; local verify gate; remote CI deferred (D-32); explicit Dexie migrations |

| Stale comments | | Misleading port |
| ID naming mismatch | `enric.Panam` vs `enric.Plush` | Operational confusion |
| Fragile SwiftData workarounds | Orphan cleanups, object-by-object deletes | Hints at data-integrity edge cases |
| Main-thread startup migrations | All run in `PanamApp.init()` | Launch-time cost |
| Check-then-set daily claims | UserDefaults, not locks | Duplicate runs under races |
| In-memory candidate state | Sheets/coordinator | Lost work on termination |
| Unbounded imported-ID cache | UserDefaults array | Growth over time |
| Hardcoded INR/locale | Everywhere | No i18n |

---

## 9. Risk matrix

**Severity:** Critical = blocks implementation or causes financial incorrectness; High = major feature loss or rework; Medium = UX/behaviour gap; Low = cosmetic/maintenance.

| ID   | Risk                                                       | Severity | Likelihood                                 | Verified?                                 |
| ---- | ---------------------------------------------------------- | -------- | ------------------------------------------ | ----------------------------------------- |
| G-01 | No web equivalent for FoundationModels                     | Critical | Certain                                    | Verified                                  |
| G-07 | Backup is lossy                                            | Critical | Certain if backup used as migration source | Verified                                  |
| G-10 | Dual aggregation paths                                     | Critical | High                                       | Verified                                  |
| G-02 | Gmail/Drive OAuth re-registration and scope review         | Critical | High                                       | Verified + external unknown               |
| G-20 | Local-mode identity limits / cloud cutover and merge gaps | Critical | Local: certain; cloud rollout: open          | Source verified; production acceptance open |
| G-03 | Background jobs need server scheduling                     | High     | Certain                                    | Verified                                  |
| G-04 | Keychain/Face ID cannot port 1:1                           | High     | Certain                                    | Verified                                  |
| G-14 | Loan installments not in dues                              | High     | Low (resolved by D-09)                     | Verified                                  |
| G-18 | “Net worth” has multiple formulas                          | High     | High                                       | Verified                                  |
| G-13 | Historical balance reconstruction inverts expense signs    | High     | High                                       | Verified code; runtime impact unconfirmed |
| G-17 | Analyze metrics use full split amounts and exclude wallets | Medium   | High                                       | Verified                                  |
| G-08 | Most settings not backed up                                | High     | Certain on restore                         | Verified                                  |
| G-09 | No schema versioning                                       | High     | High                                       | Verified                                  |
| G-11 | Import candidates lost on termination                      | Medium   | High                                       | Verified                                  |
| G-12 | Unbounded imported-ID cache                                | Low      | Certain over time                          | Verified                                  |
| G-21 | INR/India-only assumptions                                 | High     | Certain                                    | Verified                                  |
| G-22 | Unreachable finance chat                                   | Medium   | Certain                                    | Verified                                  |
| G-23 | No deep links                                              | Medium   | Certain                                    | Verified                                  |
| G-25 | Hardcoded OAuth client                                     | Medium   | Certain                                    | Verified                                  |
| G-26 | Restricted Gmail scope status                              | High     | Unknown                                    | Unknown                                   |
| G-27 | No explicit at-rest encryption config                      | Medium   | Unknown                                    | Verified absence                          |
| G-29 | No audit trail                                             | Medium   | Certain                                    | Verified                                  |
| G-30 | No independent recovery copy without explicit backup     | High     | Certain                                    | Verified                                  |

---

## 10. Open questions and recorded resolutions

Product/architecture questions. **Resolved** items are binding decisions recorded in `08-decisions.md`
(Panam Web) — not open mandatory parity requirements. **Open** items remain outstanding risks.

### 10.1 Data source of truth

- **Resolved (D-01):** source entities authoritative; `events` derived projection rebuilt transactionally.
- **Resolved (D-07):** v2 full-fidelity native format; legacy **v1 backup JSON import** retained; no original-app
  runtime or SwiftData-store access required; standalone repository. G-07 v1 losses documented; nothing silently discarded.
- Open: retention/pruning policy for `syncLog`/`meta`; imported-ID cache bounds (G-12).

### 10.2 AI strategy

- **Resolved (D-13):** deterministic core + optional provider, `none` default; no FoundationModels equivalent; no server in v1.
- Open (D-11/G-01/G-26): public AI + Gmail verification; provider accuracy/cost; chat scope (D-26 defers chat).

### 10.3 Identity and sync

- **Historical local-v1 resolution (D-04):** single-user local profile; no account system.
- **Historical local-v1 resolution (D-24):** sync-ready schema; sync itself not implemented in that baseline.
- **Current implementation overlay:** optional cloud mode implements guest/Google owner identity, owner-scoped workspace
  migration, and ordered revision sync with explicit conflict handling. Local mode remains account-free.
- Open: verified authoritative cutover, complete production recovery objectives, household sharing, and any flow that
  requires safe automatic recomputation of overlapping financial intent.

### 10.4 Google integration

- **Historical local-v1 resolution (D-10):** GIS browser token model; own web client; `gmail.readonly` +
  `drive.appdata`.
- **Current implementation overlay:** optional cloud mode uses server-side same-subject Google sign-in, Gmail consent,
  and token refresh; the local browser-token integration remains available independently.
- Open: Gmail restricted-scope verification (D-11); Drive `appDataFolder` cross-client access (Q-2 spike); live/production
  Google acceptance; Q-2 owner.

### 10.5 Background behavior

- **Resolved (D-12):** on-open scheduler; no service-worker cron; `jobRuns` CAS; missed days not replayed in bulk.
- **Resolved (D-17):** in-app + Notification-API-while-open; Web Push deferred.
- Open: true background execution needs server scheduler + stored credentials (separate approved phase).

### 10.6 Behaviour scope

- **Resolved (D-09):** loan-installments omission fixed (G-14); canonical net worth D-08; seven-day change corrected
  (G-13); income-recurring corrected (G-16); split effective-amount + wallet (G-17); six defects fixed, no `parityMode`.
- **Resolved (D-26):** finance chat + insurance out of v1.
- Open: settle-up overpayment cap undefined; `taxAndFee` reimbursement unspecified (see `05-business-logic.md` §21).

### 10.7 Security and compliance

- **Resolved (D-05/D-06/D-23):** local secrets AES-GCM encrypted; app lock UI-gate only; strict CSP; no tokens in
  ordinary local storage; Zod.
- **Known limitation:** local IndexedDB is not encrypted at rest beyond the OS profile (G-27). Optional cloud mode adds
  server-side storage/vault controls, but is a separate trust boundary and not end-to-end encrypted storage.
- Open: audit-trail requirements; data-retention/deletion policy; Q-4/Q-7 compliance before public release; S1.2
  containment activation/hosted verification and actual secret/key retirement.

---

## 11. Recommended validation (Panam Web)

Not blocking scaffolding; required to call areas complete. Sign-off sheet: `11-web-product-acceptance-checklist.md`.

1. **Acceptance checklist** from `11-web-product-acceptance-checklist.md` signed off per area.
2. **Canonical data dictionary** — `03-data-models.md` + `src/domain/models/`; sign conventions and exclusion flags tested.
3. **Export contract** — v2 full fidelity + legacy v1 compatibility; round-trip golden tests (`src/data/backup/`).
4. **AI replacement** validated on representative emails/statements/demat PDFs before relying on it; deterministic fallback.
5. **Route coverage** per `09-web-architecture.md` §4 + acceptance checklist; no silently missing feature.
6. **Background jobs** — documented on-open semantics; no background promise.
7. **Google API access** — project ownership, scope verification, quota (D-11/Q-2); self-host client.
8. **Identity model** — local profile works without an account; optional cloud mode uses an authenticated guest/Google
   owner; legacy data enters via backup import or explicit workspace migration.
9. **Testing** — domain invariants, property tests, golden datasets, integration, E2E (`npm run verify`, `npm run test:e2e`).
10. **Accessibility & localization** — WCAG 2.2 AA; i18n scaffolding; audit (G-24).

---

## 12. Explicit unknowns (outstanding)

| Unknown                                            | Why it matters                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Cloud project ownership and quota           | Required for OAuth/Drive/Gmail (D-11/Q-2)                                                                                                                                                                                                                                                                                          |
| Gmail restricted-scope verification status         | May block production import (D-11)                                                                                                                                                                                                                                                                                                 |
| Drive `appDataFolder` cross-client access          | Q-2 spike gates Drive restore of legacy backups                                                                                                                                                                                                                                                                                    |
| Original-app runtime accuracy on real inputs       | Only relevant to legacy backup data quality; no runtime dependency                                                                                                                                                                                                                                                                 |
| Settle-up overpayment policy                       | Not defined; no invented cap (`05-business-logic.md` §21)                                                                                                                                                                                                                                                                          |
| `MoneyEvent` vs source-entity analytics edge cases | G-10 drift; events rebuildable; keep tests                                                                                                                                                                                                                                                                                         |
| Real-world data volume and performance             | Affects indexing; target ~50k transactions (Q-6)                                                                                                                                                                                                                                                                                   |
| Legal/regulatory requirements for financial data   | Affects storage, audit, retention (Q-7)                                                                                                                                                                                                                                                                                            |
| Browser eviction / persistence granted             | IndexedDB `persist()`, backup nudges (L-13); **Checkpoint 2D `src/data/storage.ts` `navigator.storage.estimate/persisted/explicit persist`; no auto-request; no guarantee**; backups recommended; **private-browsing eviction**; **`navigator.storage.persisted=false`**; quota not reserved; **no OS-crash/power-loss guarantee** |

---

## 13. Bottom line

Panam Web has **strong, tested domain logic on a clean standalone persistence layer**. The hardest outstanding parts
are not screens; they are:

- optional AI extraction quality and provider governance (no on-device model equivalent),
- optional Google integrations (scope verification; `appDataFolder` cross-client access),
- data integrity and recovery across local/offline and optional cloud modes (backup discipline, eviction, and the
  absence of a verified independent recovery copy),
- reliable scheduling without reliable background execution,
- and preserving financial correctness while keeping known original-app defects corrected and documented.

Architecture and behaviour decisions are recorded in `08-decisions.md`; verify with
`11-web-product-acceptance-checklist.md`. A web app can look complete while producing different financial numbers
unless invariants are tested.

---

## 14. Checkpoint 2B — verified findings (financial data integrity)

**Verified defects discovered & corrected (small, no rule/architecture change):**

- **Missing `linkedTransactionId` assignment** (original independent-audit finding): domain plans
  (`markOccurrencePaid`, `markOccurrenceContributed`, `markEmiInstallmentPaid`, `markLoanInstallmentPaid`) built a
  transaction draft but **did not set `linkedTransactionId`**, and repositories persisted rows + projections without
  atomically applying payment. → **`src/data/repositories/linked-payments.ts`** atomic `record*`/`reverse*` commands
  (see `09-web-architecture.md` §6.4). No financial-rule change.
- **Unsafe reversal** (`markEmiInstallmentUnpaid`/`markLoanInstallmentUnpaid`, domain, pre-existing uncalled):
  reversed a **caller-supplied** transaction not necessarily `installment.linkedTransactionId`, didn't clear
  `linkedTransactionId`, didn't guard repeated reversal. → safe atomic `reverse*` (uses stored link; no-op if not
  paid; clears link; never reverses twice). Existing domain functions left intact (not called in app); safe path added.
- **Silent dangling references on `transactions.create`/`update`:** `applyBalance` silently skipped a missing account
  and rows were written with dangling `accountId`/`toAccountId`/`categoryId`/`paidByPersonId`/`refundedTransactionId`.
  → **`assertValidTransactionRefs`** rejects; atomic abort; nothing partial; **`put`/`bulkPut` legacy import unaffected**.
- **Legitimate signed adjustments flagged as invalid:** `scanAmounts` flagged negative `adjustment` `amountMinor` (and
  its event) as invalid monetary + `ok=false`. → exempt signed `adjustment` (only `amountMinor`); non-finite still
  invalid; `ok`/`structural` unaffected; **restore acceptance unchanged**. (A separate proposed-change question for
  negative `balanceMinor` and the proposed change to restore acceptance remain open for approval; none implemented.)
- **Same-account transfer creates money (verified):** `applyTransfer`/`reverseTransfer` put `source` then `destination`
  last-write-wins; a transfer-like row with `toAccountId === accountId` applied `-amount`+`+amount` to one row and the
  second `put` won, **increasing balance**; `transactions.create/update` allowed it (destination merely had to exist).
  → `assertValidTransactionRefs` **rejects `toAccountId === accountId`** for transfer-like rows; `applyTransfer`/
  `reverseTransfer` net-zero when `source.id === destination.id`. Native write can't create it; legacy/restored such
  rows are reported (`scanAmounts`/`balanceDiffs`); no silent repair. (Restore `put` not blocked; reported.)
- **Invalid monetary values on `transactions.create/update` (hardened):** previously negative/non-finite amounts could
  slip in when no account leg applied; non-integer paise possible. → explicit `assertValidTransactionAmount`:
  `assertPaise` (finite safe-integer) + **non-negative unless `type:"adjustment"`**; reject `refundedTransactionId ===
id`. `scanAmounts` now flags **non-integer/non-safe-integer** money; `recalculateBalances` **skips** corrupt stored
  rows instead of crashing (read-only preview; not silently repaired).
- **Invalid payment relationships via raw occurrence writes (hardened):** `recurringOccurrences`/
  `investmentOccurrences`/`emiInstallments`/`loanInstallments` `create`/`update` now reject dangling `parentId` +
  dangling `linkedTransactionId`; `put` (restore/legacy) + `remove` unaffected; reported by scans; no silent repair.
- **Mismatched payment references (hardened):** `linked-payments` previously could use caller-supplied parent fallback;
  a paid row could retain a stale `linkedTransactionId`; reversal could clear a transaction **shared** by another row.
  → require `parentId` resolves; caller-supplied `payment`/`investment`/`emi`/`loan` id must equal `parentId` (stored
  row authoritative); `accountId`/`categoryId` must resolve; sanitize paid row (drop stale link; set exactly created
  id; never fabricate); reversal **fails safely if `linkedTransactionId` target is missing or shared**; `already-paid`
  no-op; repeated reversal no-op; `unresolvedLegacyLinks` also reports **shared target**; `reversed-unlinked-legacy`.
- **`repairOrphans()` documented but not implemented (pre-existing known defect, not silently fixed):** `09` §6.5 /
  `11` W-27 list it; no such function exists in `src`. Orphans are **reported** read-only; no silent repair;
  **Checkpoint 2B.1 Task 4 corrects doc references; no automatic orphan repair added.**

**Payment transaction relationship guarantees (Checkpoint 2B):** see `09-web-architecture.md` §6.4 — atomic; correct
`linkedTransactionId`; single transaction + balance + event; **repeated payment no duplicate effects**; **repeated
reversal no double-reversal**; **missing/mismatched references fail safe**; **legacy paid rows w/o link preserved +
reported, never fabricated**; **`createTransaction:false` explicitly distinguished** (`status:"no-transaction"`);
`transactions.remove` unlinks + un-pays once; `Result`, no throw. Recurring/investment/EMI/loan. No new feature/UI.

**Financial integrity classification (Checkpoint 2B, `integrity.ts` + `restore.ts`):** structural corruption (orphans/
duplicate ids; `parentId` dangling; `refundedTransactionId`/`card*` dangling) vs invalid monetary values (non-finite;
non-integer/non-safe-integer paise; illegitimate negatives; self-refund; self-transfer) vs legitimate signed
adjustments (`adjustment`, `amountMinor` exempt) vs legacy balance discrepancies (`balanceDiffs`, not `ok`-blocking,
not auto-repaired; negative `balanceMinor` NOT invalid money, informational `balanceDiffs`) vs
invalid payment relationships (`linkedTransactionId` dangling/shared; paid-without-link `unresolvedLegacyLinks`;
`transactions` refund-self/transfer-self/dangling rejected on write) vs derived event drift. Read-only; no silent
recalc/repair/overwrite. **Restore acceptance (Checkpoint 2B.1 Task 2; tightening APPROVED+IMPLEMENTED for invalid money):** native V2
strict-parse; **strict monetary validation rejects invalid fields BEFORE any write** + structural fails→abort (single
`rw`, no rollback); **balance-reconstruction discrepancies + amount findings remain informational** (not every negative;
signed adjustments + overdraft + overpaid-card + signed net-lending legitimate); **V1 permissive + reported**. Note: `scanAmounts` currently flags
negative `accounts.balanceMinor` as invalid monetary **and** `balanceDiffs` reports from-zero drift; negative account
balances (credit-card-overpaid / overdraft) are arguably legitimate; see proposed change below.

**Proposed changes for approval (NOT implemented):**

- `scanAmounts` currently flags negative `accounts.balanceMinor` (incl. credit-card-overpaid / overdraft) as invalid
  monetary; `balanceDiffs` separately reports from-zero drift. Propose reclassifying **negative `balanceMinor` as a
  legacy/manual balance discrepancy** (not invalid monetary).
- Native V2 restore acceptance: currently amount + balance **informational**. Propose OPTIONAL stricter mode failing
  restore on invalid monetary values (non-finite/non-integer/negative-non-adjustment) EXCEPT legacy-unresolved-links;
  or none. `verifyRestore` unchanged.
- `repairOrphans()` implement (documented; currently absent).

**Restore concurrency review (Checkpoint 2B, `restore.ts`, NOT implemented without approval):** snapshot→apply→
post-commit-verify→`rollbackTo`. IndexedDB serializes `rw` transactions per DB, **but** there is **no cross-tab lock**,
no `BroadcastChannel`, no single-writer fence, no version check on rollback. **Concurrent writes from another tab
(CLEAR + concurrent commit + verify interleave) can be overwritten; verify may falsely fail → `rollbackTo` may clobber
concurrently committed writes.** Severity: **high for concurrent multi-tab use; not triggered by single-tab + tests.**
Evidence: `snapshotDatabase` consistent read-only tx but taken before apply; `applyParsedBackup` commits separate
all-store `rw` (clears `ENTITY_STORES`+`events`, `settings` modified); `verifyRestore` reads outside a tx (counts +
`runIntegrityCheck` + `verifyAfter`); `rollbackTo` separate `write` `clear`+`bulkPut` snapshot stores incl `settings`;
`restoreParsed` snapshot→apply→verify→rollback; no `navigator.locks`. Concurrent other-tab `rw` is serialized per
transaction but can commit in a window → **snapshot stale; verify counts/orphans/drift tripped by foreign writes;
rollback erases concurrently committed writes not in snapshot; rollback itself can be interleaved.** Not atomic across
snapshot+apply+verify+rollback. Recommended mitigation (approval required, not built): cross-tab exclusive lock
(Web Locks `navigator.locks`) around restore; `BroadcastChannel` + reject/queue concurrent writes during restore;
re-read + re-verify or version-CAS before `rollbackTo`; don't rollback over foreign writes; surface `rollback-failed`.
**Simulated transaction-abort tests (fake-indexeddb) ≠ real-browser tab-termination; no real-browser recovery claimed.**
**Task-3 conclusion: YES, concurrent writes from another tab could be overwritten during restoration or rollback;
no major locking architecture introduced; reported for approval.**

**Remaining persistence data-integrity risks:** see above + `docs/09-web-architecture.md` §6.4/§6.5 + §14 + `10` Phase 2 (Phase 2 NOT
complete); no silent recalculation; original-app known defects preserved; `CardPayment.cardTransaction` original-app
(see `CardPayment`); EMI `not in outlook` etc. unchanged.

---

## 15. Checkpoint 2B.1 — restore safety + integrity hardening

**Restore concurrency → single atomic transaction (NO rollback).** Verified `snapshot`+`apply`+`verify` CAN run in one
all-store `rw`. `restoreParsed` now does parse-first → **ONE `write(ctx, ALL_STORES)`**: clear → insert → rebuild
`events` → settings → **structural verification INSIDE** → `verifyAfter` inside → commit; **any failure aborts;
nothing commits; existing data intact; NO `rollbackTo`.** `rollbackTo` removed. `snapshotDatabase` kept.
`applyParsedBackupCore` extracted; `applyParsedBackup` retained. **Concurrency:** all app writes use `write`→`rw`
all-stores; IndexedDB serializes overlapping `rw` across connections/tabs; no concurrent `rw` commits during restore;
verification consistent; concurrent `rw` serialized + applied after; **no rollback to clobber; no silent erasure of
concurrent-during writes.** `verifyAfter` inside `rw`, **must only read IndexedDB / be synchronous** (no external
async; existing `write` rule). **Restore replaces DB** (clears + inserts backup); concurrent write committed before
`rw` acquires is pre-restore state replaced (not silently; restore intent). **Not fully atomic for external
`verifyAfter` async; no `navigator.locks`/`BroadcastChannel`/version-CAS.** **Browser limitation:** requires
IndexedDB `rw` serialization (supported browsers); **simulated fake-indexeddb multi-connection concurrency tests are
NOT actual-browser multi-tab tests; no real-browser tab-kill recovery claimed.** **Unsupported browser capabilities
explicitly:** app requires IndexedDB; restore unavailable otherwise; no compatibility change. `restore` raw
`applyParsedBackupCore` `db.table.clear/bulkPut` controlled internal; clears `ENTITY_STORES`+`events`; `settings`
replaced; `secrets`/etc not restored.

**Monetary validation (Task 2; strict native V2; NOT silently repaired):** `v2.ts` `paise`/`paiseNonNeg` =
`z.number().int()` safe integer; **non-finite/NaN + unsafe-integer + fractional rejected**; `transactions.amountMinor`
non-negative **unless `type:'adjustment'`**; prohibited-negative fields rejected (`expectedAmountMinor`,`actualAmount`,
`myPortion`,`lending`,`split`,`EMI`,`loan`,`cardPayment`,`fee`,`investment`,`prior`,`currentValue`,`creditLimit`,`fee…`);
**signed kept:** `adjustment.amountMinor`, `accounts.balanceMinor` (overdraft/overpaid), signed `personNetBalanceMinor`
(lending net; stored `lendingEntries.amountMinor` non-neg + `kind`); **not every negative invalid**; rejected BEFORE
modifying. `scanAmounts` matches. `balanceDiffs` info; `ok`. **V1 permissive + `V1ParseReport`.**

**Close relationship bypasses (Task 3):** `transactions.create/update` strict (amount+refs+self/transfer-self);
`record*`/`reverse*` atomic + shared-prevention + parent/account/category + parent-mismatch + `already-paid`/`not-paid`
no-op; `transactions.remove` reverses once + clears/un-pays + nullifies + cascade; **`markEmiInstallmentUnpaid`/
`markLoanInstallmentUnpaid` hardened** (stored `linkedTransactionId` wins; caller can't inject; `linkedTransactionId`
cleared) + safe `reverse*`; occurrence/installment `create/update` reject dangling `parentId`+`linkedTransactionId`.
**New payments cannot share transaction links** (native can't; reverseX + `unresolvedLegacyLinks` shared). **Intentional
no-transaction (`createTransaction:false`,`no-transaction`,`reversed-unlinked-legacy`,`noTransaction`...) vs unresolved
legacy (`paid without linkedTransactionId`,`target missing`,`target shared`)** — currently operational + reported; NOT
fabricated. **`transactions.remove` baseline clears ALL matching occurrences (incl shared) + nullifies `cardPayments`
etc.; shared rejection is at `reverse*`.** Raw `put`/`bulkPut`...

**Raw put/bulkPut restriction + ordinary-app bypass + transaction-deletion:** `transactionsRepository.put` (restore)

- `applyParsedBackupCore` `db.table` raw are **not fully restricted from app callers** (UI never imports `db`, writes
  via repositories/`UnitOfWork`, restore controlled; `put` not blocked); occurrence `linkedTransactionId`... `create/
update` validated but `put`/`remove` + `transactions.remove` + `applyParsedBackup` raw + `transactions.remove`
  clearing shared remain. `transactionsRepository.update` on a linked payment `amountMinor`... `reverseX` uses stored;
  occurrence `actualAmountMinor` not resynced; **not fully atomic-payment-only.** **`transactions.remove` can clear
  unrelated-payment-linked rows + `cardPayments` nullify.**

**Proposed design / schema change for APPROVAL (not implemented):**

- fully route payment-state changes through `record*`/`reverse*` + block `isPaid`/`isContributed`/`linkedTransactionId`/
  paid-date/amount on ordinary `create`/`update` (needs adjusting raw-seed restore + tests; restore stays `put`);
  `transactions.remove` reject shared + not nullify `cardPayments`/unrelated (conflicts existing cascades tests);
  raw `put`/`bulkPut` internal-only.
- **persisted payment-link schema** to distinguish intentional no-transaction vs unresolved legacy:
  `paymentLinkStatus: 'linked'|'no-transaction'|'legacy-unresolved'` (+ optional) + `noTransaction` flag; **migration**
  `SCHEMA_VERSIONS` + `.upgrade()`; v1/v2 backup schema + codecs + `unresolvedLegacyLinks`; **report for approval
  before implementing.** Currently not distinguished persistently.
- (`repairOrphans()` not implemented; no auto repair.)

**`repairOrphans()`.** `09` §6.5 + `11` W-27 previously claimed `repairOrphans()`; **function absent.** References
corrected; **no automatic orphan repair**; `scanOrphans` read-only; `rebuildEvents` restores derived events only.

**Verified + not claimed:** no product-rule change; no schema/migration; no restore-acceptance weakening; no
silent recalc/repair; no Phase 2 completion; no Checkpoint 2C; no real-browser concurrency proof.

---

## 16. Checkpoint 2D — persistence hardening + sign-off

**Task 1.** `scanOrphans` reads each table once (no repeated `transactions` ~6×); equivalent findings; read-only; no
auto-repair; **before/after in `docs/12-performance-report.md`**; re-ran 10k/50k/100k same env/methodology; **no
unrelated optimization.** Single-tx restore preserved.

**Task 2.** Actual-browser Playwright + native IndexedDB; **isolated test-only harness `e2e-pw/`** importing real
`restoreBackup`,`applyParsedBackup`,`openDatabase`,`transactionsRepository`,`exportV2Backup`,`parseV2Backup`,
integrity,`rebuildEvents`; **not production route/bundle; no duplicated logic; no new dep; not `npm run verify`.**
Chromium + WebKit. Verified atomic restore + reopen consistency; corrupt rejection; failed restore intact; concurrent
write second page; concurrent-during-failed-restore no rollback-clobber. **Page-termination-during-active-restore:
INCONCLUSIVE** (cannot prove termination occurred before commit; reopening + integrity checked; **no OS-crash/power-
loss safety claimed; no real tab-kill guarantee beyond IndexedDB `rw` atomicity).** No testing APIs in prod.

**Task 3.** `src/data/storage.ts`. `navigator.storage.estimate/persisted`; **explicit `persist()` only; never on
startup; no auto-request; unsupported→`supported=false`; `persisted:null`; no throw; quota classification
(`QuotaExceededError`,`code===22`,`QUOTA_EXCEEDED_ERR`,`/quota/i`).** No claim persistent prevents all loss; **backups
recommended; browser eviction; private-browsing** eviction/no-persist; `persisted=false`; quota; no server; no
backend; no claim power-loss/OS-crash safety. No UI.

**Backup recommendations:** keep **V2 backups** (strict, complete; `exportV2Backup`); restore is all-or-nothing
single `rw`; verify `runIntegrityCheck`; export periodically + before reset/destructive; **don't rely solely on
IndexedDB**; **`navigator.storage.persisted` + request `persist()` explicitly**; offline local; no server recovery.
**Browser eviction risks:** IndexedDB can be evicted under storage pressure / eviction policies; `persisted=false`;
quota `QuotaExceededError`; `estimate` quota not guaranteed; no backend copy. **Private-browsing limitations:**
IndexedDB may be **disabled/emptied on close**, `persist()` ineffective, `estimate`/`persisted` unsupported; restore
from backup; no durability guarantee. (No real power-loss/OS-crash test.)

**Task 4.** Mandatory feature-level acceptance gates recorded (`docs/11-web-product-acceptance-checklist.md`): payment-state atomic; no ordinary bypass;
linked-edit preserve; delete-not-invalidate-unrelated; no-transaction vs unresolved-legacy before payment UI; raw
restore/migration controlled. **Deferred; NOT completed; no new payment-link schema.**

**Task 5.** `docs/11-web-product-acceptance-checklist.md` + `docs/10-implementation-roadmap.md` + `docs/12-performance-report.md` + this doc updated; classification. **Phase 2 NOT complete.**

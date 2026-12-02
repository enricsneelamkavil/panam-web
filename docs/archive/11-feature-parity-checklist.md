# 11 — Feature Parity Checklist

**Sources:** `01-feature-inventory.md` (F-01…F-35, 40 views), `02-screen-navigation.md`, `06-native-dependencies.md`, `07-migration-gaps.md`.
**Use:** this is the sign-off sheet. A row is only "Full" when the acceptance test in `10-implementation-roadmap.md` passes.

---

## 0. Status vocabulary

| Status         | Meaning                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| **Full**       | Same capability and same financial result. Platform mechanism may differ.                             |
| **Partial**    | Capability ships, but a documented constraint reduces fidelity (accuracy, availability, background).  |
| **Replaced**   | The iOS mechanism cannot exist on the web; an equivalent capability is provided. Result parity holds. |
| **Deferred**   | Intentionally not in v1; requires approval and a later phase.                                         |
| **Not ported** | No web equivalent and no replacement planned. Must be explicitly accepted.                            |
| **Blocked**    | Depends on an external approval (e.g. Google scope).                                                  |

---

## 1. Summary

| Category                 | Full | Partial | Replaced | Deferred | Not ported | Blocked |
| ------------------------ | ---- | ------- | -------- | -------- | ---------- | ------- |
| Feature domains (35)     | 21   | 8       | 4        | 1        | 0          | 1       |
| View files (40)          | 34   | 2       | 3        | 1        | 0          | 0       |
| Native integrations (18) | 2    | 1       | 13       | 1        | 1          | 0       |
| Data models (16)         | 16   | 0       | 0        | 0        | 0          | 0       |

Counts are the target after Phase 11. "Blocked" resolves once Gmail verification (D-11) is decided.

### 1.1 Scaffolding and Phase 1 status — 2026-12-02

This sheet records **target** parity. §2 screens and integrations remain unearned until their own
phase acceptance tests pass. The Phase 1 domain rules are now implemented and tested; that earns
rule-level evidence only, not screen-level Full status.

What actually exists in `web-app/`:

| Item                               | State                                                                              | Evidence                                                  |
| ---------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Route coverage vs. `09` §4.1       | 57 page files compiled into static HTML                                            | `npm run build` route list                                |
| Detail routes                      | Static query-parameter pages (D-29), no dynamic path segments                      | `src/components/reference-placeholder.tsx`                |
| Missing/invalid/unknown references | In-app panels; no lookup before validation; optional repository lookup for unknown | `src/lib/route-reference.ts`, `reference-placeholder.tsx` |
| Screen content                     | Placeholder only — title, route, description, scheduled phase                      | `src/components/placeholder-page.tsx`                     |
| Responsive shell                   | Mobile bottom tabs, tablet icon rail, desktop sidebar                              | `src/components/layout/app-shell.tsx`                     |
| Theme tokens + dark mode           | Implemented; persisted in `localStorage`                                           | `src/app/globals.css`, `theme-toggle.tsx`                 |
| PWA                                | Manifest, icons, installable metadata only                                         | `src/app/manifest.ts`                                     |
| Domain core                        | Phase 1 modules implemented, tested, and coverage-gated                            | `src/domain/**`, `npm run test:coverage`                  |
| Persistence, integration           | Absent by design                                                                   | `src/{data,integrations}/README.md`                       |

Phase 1 evidence:

- 25 test files / 213 tests pass; statements 95.98%, branches 86.86%, functions 98.14%, lines 97.96%.
- Split property test covers 10,000 randomized allocations with exact sums.
- Golden December 2026 fixture produces documented flow, category, net-worth, commitment, dues and
  outlook totals.
- D-09 X-1…X-6 corrections are encoded; loans are included in dues/commitments/outlook and income
  recurring creates income.
- `npx tsc --noEmit`, `npm run lint`, and `npm run build` pass under Node 24.15.0.
- `npm run test:e2e` passes 12/12 on Chromium and mobile-Safari emulation against the exported static
  site, including missing/invalid/valid detail references.

Consequences to carry forward:

- §2 and §3 rows are still **design targets** for UI behaviour. Their statuses change only through
  the phase acceptance criteria in `10`; Phase 1 proves the underlying rules, not the screens.
- Google-dependent rows (F-23, F-29) remain Blocked/Partial for the reasons already recorded.
- The settle-up overpayment cap is undefined in `05`; no rule was invented. See §6 and `10` Phase 1.

---

## 2. Feature domains (F-01 … F-35)

| ID   | Feature                                           | iOS evidence                                            | Web approach                                                                               | Status       | Phase | Notes / risk                                                      |
| ---- | ------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------ | ----- | ----------------------------------------------------------------- |
| F-01 | First-run Guest vs Google                         | `LoginGateView`                                         | Onboarding with local profile; Google connect is an optional integration, not app identity | **Replaced** | 3, 9  | No account system (D-04)                                          |
| F-02 | Face ID/passcode lock, auto-lock, privacy masking | `AppLockView`, `PrivacyState`                           | WebAuthn/passphrase gate + idle timer + amount masking                                     | **Replaced** | 3     | UI gate only; encryption is separate (D-05/D-06)                  |
| F-03 | Today dashboard, configurable cards               | `DashboardView`, `DashboardReorderView`                 | Same card set, drag-reorder, hide/show                                                     | **Full**     | 7     | Order stored in settings row                                      |
| F-04 | Salary cycle / monthly / custom summaries         | `DashboardView`                                         | Identical period engine                                                                    | **Full**     | 1, 7  | Period engine tested in Phase 1; month-end cases covered          |
| F-05 | Transaction logging and editing                   | `TransactionsView`, `AddEditTransactionView`            | Full 9-type form                                                                           | **Full**     | 4     | —                                                                 |
| F-06 | Transfers and adjustments                         | `AddEditTransactionView`                                | Same, with distinct-account validation                                                     | **Full**     | 4     | Excluded from flow                                                |
| F-07 | Splits and "someone else paid"                    | `AddEditTransactionView`                                | Largest-remainder split + borrowed entry                                                   | **Full**     | 4     | Rounding now exact                                                |
| F-08 | Multi-payment-method transactions                 | `AddEditTransactionView`                                | Raw list + typed details                                                                   | **Full**     | 4     | Preserved in v2 backup                                            |
| F-09 | Refunds linked to purchases                       | `AddEditTransactionView`, `matchRefund`                 | Manual link + 30-day matcher                                                               | **Full**     | 4, 8  | Matcher rules tested in Phase 1                                   |
| F-10 | Merchants, UPI apps, categories                   | `MerchantsView`, `UPIAppsView`, `CategoriesView`        | Derived views + CRUD                                                                       | **Full**     | 4     | —                                                                 |
| F-11 | Accounts (bank/cash/wallet/card)                  | `AccountsView`, `AccountDetailView`                     | Same, incl. single-cash rule                                                               | **Full**     | 4     | —                                                                 |
| F-12 | Card statements, dues, fee waiver, trend          | `CreditCardDetailView`                                  | Same calculations                                                                          | **Full**     | 4, 7  | Statement/utilization rules tested in Phase 1                     |
| F-13 | Card bill payments and cash advances              | `AddCardPaymentView`, `CardPayment`                     | Same settlement + fee legs                                                                 | **Full**     | 4     | Settlement excluded from flow                                     |
| F-14 | Recurring payments / subscriptions                | `RecurringView`, `RecurringDetailView`                  | Same lifecycle and 12-month generation                                                     | **Full**     | 6     | Generation/lifecycle rules tested in Phase 1                      |
| F-15 | Autopay of due occurrences                        | `AutopayProcessor`                                      | Same eligibility; runs on open                                                             | **Partial**  | 6, 10 | No background execution (D-12)                                    |
| F-16 | Investments (lumpsum/SIP)                         | `InvestmentsView`, `InvestmentDetailView`               | Same valuation and contribution model                                                      | **Full**     | 6     | No XIRR (parity)                                                  |
| F-17 | Credit-card EMIs                                  | `AddEditEMIView`, `EMIDetailView`                       | Upfront schedule, pay/unpay                                                                | **Full**     | 6     | Schedule/pay rules tested in Phase 1                              |
| F-18 | Loans                                             | `LoansView`, `LoanDetailView`                           | Upfront schedule, pay/unpay                                                                | **Full**     | 6     | Schedule/pay rules tested in Phase 1; dues inclusion per D-09     |
| F-19 | Lending ledger and settlements                    | `LendingLedgerView`, `PersonDetailView`, `SettleUpView` | Same signs and settle-up                                                                   | **Full**     | 5     | Ledger rules tested in Phase 1; overpayment cap remains undefined |
| F-20 | Upcoming dues and 12-month outlook                | `DashboardView`, `FutureView`                           | Same, plus loans per D-09                                                                  | **Full**     | 6, 7  | Dues/outlook rules tested in Phase 1                              |
| F-21 | Detailed analytics, charts, heat map              | `DetailedDashboardView`                                 | Recharts + custom heat map                                                                 | **Full**     | 7     | History reconstruction fixed                                      |
| F-22 | Monthly Replay                                    | `MonthlyReplayView`                                     | Same sections and insights                                                                 | **Full**     | 7     | Replay rules tested in Phase 1; savings labelled approximate      |
| F-23 | Gmail transaction import                          | `EmailManagementView`, `GmailFetcher`                   | Gmail REST from browser                                                                    | **Blocked**  | 8, 9  | Restricted scope; token model; on-open only                       |
| F-24 | Statement PDF import + reconciliation             | `StatementMailsSheet`, `StatementReconciler`            | PDF.js + reconciler                                                                        | **Partial**  | 8     | Text PDFs full; AI-assisted extraction optional                   |
| F-25 | Demat holdings import                             | `DematStatementsSheet`, `DematHoldingExtractor`         | PDF.js + matching                                                                          | **Partial**  | 8     | Extraction quality depends on AI provider                         |
| F-26 | Receipt OCR capture                               | `ReceiptScanSheet`                                      | Camera/file + tesseract.js                                                                 | **Partial**  | 8     | Lower OCR accuracy than Vision                                    |
| F-27 | Voice entry                                       | `VoiceEntrySheet`                                       | Web Speech + parser + text fallback                                                        | **Partial**  | 8     | Browser support varies                                            |
| F-28 | On-device finance chat                            | `FinanceChatView` (unreachable)                         | Deferred; tools already scoped                                                             | **Deferred** | 12    | Not parity: unreachable on iOS                                    |
| F-29 | Drive backup and restore                          | `ProfileView`, `DriveBackupManager`                     | Drive `appDataFolder` REST                                                                 | **Full**     | 9     | Unowned/prior backups may be unreadable; Q-2 spike gates Drive UI |
| F-30 | Auto backup                                       | `BackgroundBackupScheduler`                             | Runs on open after hour                                                                    | **Partial**  | 10    | D-12                                                              |
| F-31 | Automatic daily email fetch                       | `AutoEmailFetchScheduler`                               | Runs on open after 22:00                                                                   | **Partial**  | 10    | D-12                                                              |
| F-32 | Siri / App Intents                                | `PanamAppIntents`                                       | Command palette + share target                                                             | **Replaced** | 3     | OS assistant integration has no web equivalent                    |
| F-33 | Local notifications                               | `NotificationManager`                                   | In-app + Notification API while open                                                       | **Partial**  | 10    | No closed-tab delivery (D-17)                                     |
| F-34 | Settings and dashboard reordering                 | `SettingsView`, `DashboardReorderView`                  | Full settings surface                                                                      | **Full**     | 3, 7  | Settings exported                                                 |
| F-35 | One-time migrations and orphan cleanup            | `*Backfill`, `*OrphanCleanup`                           | Versioned Dexie migrations + `/health` tools                                               | **Replaced** | 2     | No SwiftData quirks to port                                       |

---

## 3. Screen checklist (all 40 view files)

| View file                           | iOS role                         | Web route                                                         | Status       | Phase |
| ----------------------------------- | -------------------------------- | ----------------------------------------------------------------- | ------------ | ----- |
| `AccountDetailView.swift`           | Account balance + history        | `/accounts/detail/?id=<accountId>`                                | **Full**     | 4     |
| `AccountsView.swift`                | Grouped account list             | `/accounts`                                                       | **Full**     | 4     |
| `AddCardPaymentView.swift`          | Bill payment / cash advance      | `/cards/detail/payment/?id=<cardId>`                              | **Full**     | 4     |
| `AddEditAccountView.swift`          | Account form                     | `/accounts/new`, `/accounts/detail/edit/?id=<accountId>`          | **Full**     | 4     |
| `AddEditEMIView.swift`              | EMI creation                     | `/cards/detail/emi/new/?id=<cardId>`                              | **Full**     | 6     |
| `AddEditInvestmentView.swift`       | Investment form + holding import | `/investments/new`, `/investments/detail/edit/?id=<investmentId>` | **Full**     | 6, 8  |
| `AddEditRecurringPaymentView.swift` | Recurring form                   | `/recurring/new`, `/recurring/detail/edit/?id=<recurringId>`      | **Full**     | 6     |
| `AddEditTransactionView.swift`      | 9-type transaction form          | `/flow/new`, `/flow/detail/?id=<transactionId>`                   | **Full**     | 4     |
| `AddLendingEntryView.swift`         | Lending entry form               | `/lending/detail/entry/{new,edit}/?personId=<personId>`           | **Full**     | 5     |
| `AppLockView.swift`                 | Face ID/passcode overlay         | Lock overlay                                                      | **Replaced** | 3     |
| `CategoriesView.swift`              | Category CRUD                    | `/settings/categories`                                            | **Full**     | 4     |
| `CreditCardDetailView.swift`        | Card dashboard                   | `/cards/detail/?id=<cardId>`                                      | **Full**     | 4, 7  |
| `DashboardView.swift`               | Today root                       | `/today`                                                          | **Full**     | 7     |
| `DetailedDashboardView.swift`       | Analyze root                     | `/analyze`                                                        | **Full**     | 7     |
| `EMIDetailView.swift`               | EMI installments                 | `/emi/detail/?id=<emiId>`                                         | **Full**     | 6     |
| `EmailManagementView.swift`         | Email hub + 3 flows              | `/email`, `/email/*`                                              | **Full**     | 8     |
| `FinanceChatView.swift`             | Chat UI (unreachable)            | `/chat` (deferred)                                                | **Deferred** | 12    |
| `FutureView.swift`                  | 12-month outlook                 | `/future`                                                         | **Full**     | 6, 7  |
| `IconPickerView.swift`              | SF Symbol picker                 | Lucide picker dialog                                              | **Full**     | 4     |
| `InvestmentDetailView.swift`        | Investment detail                | `/investments/detail/?id=<investmentId>`                          | **Full**     | 6     |
| `InvestmentsView.swift`             | Investments root                 | `/investments`                                                    | **Full**     | 6     |
| `LendingLedgerView.swift`           | Per-person ledger                | `/lending`                                                        | **Full**     | 5     |
| `LoanDetailView.swift`              | Loan installments                | `/loans/detail/?id=<loanId>`                                      | **Full**     | 6     |
| `LoansView.swift`                   | Loans list                       | `/loans`                                                          | **Full**     | 6     |
| `LoginGateView.swift`               | Guest/Google gate                | `/login` onboarding                                               | **Replaced** | 3     |
| `MaskableCurrency.swift`            | Privacy-aware amount             | `<MoneyText masked>`                                              | **Full**     | 3     |
| `MerchantsView.swift`               | Merchant totals                  | `/settings/merchants`                                             | **Full**     | 4     |
| `MonthlyReplayView.swift`           | Monthly report                   | `/replay`                                                         | **Full**     | 7     |
| `PaymentConfirmationSheet.swift`    | Mark paid with amount            | Payment dialog                                                    | **Full**     | 4, 6  |
| `PaymentSummaryView.swift`          | Paid/bounced details             | Payment dialog                                                    | **Full**     | 4, 6  |
| `PersonDetailView.swift`            | Person ledger + settle           | `/lending/detail/?id=<personId>`                                  | **Full**     | 5     |
| `ProfileView.swift`                 | Profile, email, backup, logout   | `/profile`, `/backup`                                             | **Replaced** | 3, 9  | No logout: no app identity |
| `ReceiptScanSheet.swift`            | Camera/OCR/review                | `/flow/new?mode=receipt`                                          | **Partial**  | 8     |
| `RecurringDetailView.swift`         | Occurrences + lifecycle          | `/recurring/detail/?id=<recurringId>`                             | **Full**     | 6     |
| `RecurringView.swift`               | Recurring list                   | `/recurring`                                                      | **Full**     | 6     |
| `SettingsView.swift`                | Settings                         | `/settings`                                                       | **Full**     | 3     |
| `SettleUpView.swift`                | Settlement                       | `/lending/detail/settle/?id=<personId>`                           | **Full**     | 5     |
| `TransactionsView.swift`            | Flow list/search                 | `/flow`, `/flow/search`                                           | **Full**     | 4     |
| `UPIAppsView.swift`                 | UPI app spend                    | `/settings/upi-apps`                                              | **Full**     | 4     |
| `VoiceEntrySheet.swift`             | Speech entry                     | `/flow/new?mode=voice`                                            | **Partial**  | 8     |

### 3.1 Embedded screens (must also exist)

| Embedded screen              | Host                        | Web equivalent                                | Status |
| ---------------------------- | --------------------------- | --------------------------------------------- | ------ |
| `CategoryBreakdownView`      | Dashboard                   | `/today/categories/?id=<categoryId>`          | Full   |
| `UpcomingDuesListView`       | Dashboard                   | `/today/dues`                                 | Full   |
| `TransactionToolsMenuView`   | Transactions                | Settings menu / command palette               | Full   |
| `AddEditCategoryView`        | Categories                  | Category dialog                               | Full   |
| `MerchantTransactionsView`   | Merchants                   | `/settings/merchants/detail/?name=<merchant>` | Full   |
| `UPIAppTransactionsView`     | UPI Apps                    | `/settings/upi-apps/detail/?app=<upiApp>`     | Full   |
| `MoneyEventDetailSheet`      | Transactions search         | Transaction preview panel                     | Full   |
| `ResumeSubscriptionSheet`    | Recurring                   | Resume dialog                                 | Full   |
| `AddLoanView`                | Loans                       | `/loans/new`                                  | Full   |
| `TransactionMailsSheet`      | Email hub                   | `/email/transactions`                         | Full   |
| `StatementMailsSheet`        | Email hub                   | `/email/statements`                           | Full   |
| `PDFPasswordPromptSheet`     | Statement/Demat             | Password dialog                               | Full   |
| `DematStatementsSheet`       | Email hub / investment form | `/email/demat`                                | Full   |
| `DematInvestmentPickerSheet` | Demat                       | Match dialog                                  | Full   |
| `EmailHoldingPickerSheet`    | Investment form             | Holding picker dialog                         | Full   |
| `SpentThisMonthChartView`    | Analyze                     | Chart component                               | Full   |
| `DashboardReorderView`       | Settings                    | `/settings/dashboard`                         | Full   |

---

## 4. Native integration checklist

| Integration         | iOS framework                  | Web replacement                               | Status         | Notes                                |
| ------------------- | ------------------------------ | --------------------------------------------- | -------------- | ------------------------------------ |
| On-device LLM       | FoundationModels               | Deterministic + optional AI provider          | **Replaced**   | G-01; AI off by default              |
| Google sign-in      | GoogleSignIn SDK               | Google Identity Services token client         | **Replaced**   | D-10                                 |
| Gmail API           | REST + URLSession              | REST + fetch                                  | **Full**       | Scope/verification is the constraint |
| Drive backup        | Drive v3 `appDataFolder`       | Same REST                                     | **Full**       | New client isolation caveat          |
| PDF parsing         | PDFKit                         | PDF.js                                        | **Replaced**   | Encrypted + scanned handled          |
| OCR                 | Vision                         | tesseract.js                                  | **Replaced**   | Accuracy may be lower                |
| Speech-to-text      | Speech framework               | Web Speech API                                | **Replaced**   | Browser support varies               |
| Audio capture       | AVFoundation                   | `getUserMedia`                                | **Replaced**   | If live capture needed               |
| Photo library       | PhotosUI                       | `<input type="file">`                         | **Replaced**   | No permission prompt needed          |
| Camera              | UIImagePickerController        | `getUserMedia` / capture input                | **Replaced**   | Requires permission                  |
| Document picker     | UIDocumentPickerViewController | File input                                    | **Replaced**   | —                                    |
| Device biometrics   | LocalAuthentication            | WebAuthn                                      | **Replaced**   | UI gate only                         |
| Keychain            | Security framework             | AES-GCM + IndexedDB CryptoKey                 | **Replaced**   | D-05                                 |
| Background tasks    | BGTaskScheduler                | On-open scheduler                             | **Deferred**   | D-12; no reliable web equivalent     |
| Local notifications | UserNotifications              | Notification API (open) / Web Push (deferred) | **Partial**    | D-17                                 |
| Siri / Shortcuts    | AppIntents                     | Command palette / share target                | **Not ported** | Explicitly accepted                  |
| Swift Charts        | Charts                         | Recharts + custom heat map                    | **Replaced**   | —                                    |
| SwiftData           | SwiftData                      | Dexie/IndexedDB                               | **Replaced**   | —                                    |

---

## 5. Data model parity

| iOS model                 | Web entity             | Status | Notes                                   |
| ------------------------- | ---------------------- | ------ | --------------------------------------- |
| `Account`                 | `Account`              | Full   | `balanceMinor`                          |
| `Transaction`             | `Transaction`          | Full   | + `localDate`, typed additional methods |
| `Category`                | `Category`             | Full   | `colorIndex` preserved                  |
| `Person`                  | `Person`               | Full   | —                                       |
| `LendingEntry`            | `LendingEntry`         | Full   | Signs preserved                         |
| `SplitAllocation`         | `SplitAllocation`      | Full   | Exact allocation                        |
| `RecurringPayment`        | `RecurringPayment`     | Full   | `isPaused` preserved                    |
| `RecurringOccurrence`     | `RecurringOccurrence`  | Full   | `isBounced` preserved                   |
| `Investment`              | `Investment`           | Full   | Valuation fields preserved              |
| `InvestmentOccurrence`    | `InvestmentOccurrence` | Full   | —                                       |
| `CreditCardEMI`           | `CreditCardEMI`        | Full   | —                                       |
| `EMIInstallment`          | `EMIInstallment`       | Full   | —                                       |
| `Loan`                    | `Loan`                 | Full   | Interest informational                  |
| `LoanInstallment`         | `LoanInstallment`      | Full   | —                                       |
| `CardPayment`             | `CardPayment`          | Full   | `cardTransactionId` now assigned        |
| `MoneyEvent`              | `events` (derived)     | Full   | Projection, rebuildable                 |
| `Settings` (UserDefaults) | `Settings` row         | Full   | Exportable                              |
| `KeychainStore`           | `secrets`              | Full   | Encrypted                               |

---

## 6. Intentional deviations (signed off 2026-12-01)

These are **not** parity gaps; they are deliberate corrections. D-09 was approved on 2026-12-01 with "fix all six". X-1…X-6 are therefore **approved** and their rules are implemented in Phase 1; X-7 is also encoded but keeps its Phase 4 UI acceptance. X-8…X-10 still need confirmation during their phase's acceptance.

| #    | Deviation                      | iOS behaviour                                  | Web behaviour                    | Status                                             |
| ---- | ------------------------------ | ---------------------------------------------- | -------------------------------- | -------------------------------------------------- |
| X-1  | 7-day change                   | Inverted expense sign                          | Correct `balanceDelta` inversion | **Approved — rule tested (Phase 1)**               |
| X-2  | Net-worth trend                | Inconsistent per-screen reconstruction         | One documented reconstruction    | **Approved — rule tested (Phase 1)**               |
| X-3  | Loan dues                      | Excluded from dues/outlook                     | Included; no parity mode in v1   | **Approved — rule tested (Phase 1)**               |
| X-4  | Income recurring               | Creates an expense on pay                      | Creates income when `isIncome`   | **Approved — rule tested (Phase 1)**               |
| X-5  | Split in burn                  | Full amount in Analyze, effective elsewhere    | `effectiveAmount` everywhere     | **Approved — rule tested (Phase 1)**               |
| X-6  | Wallet in liquid cash          | Excluded in Analyze, included in total balance | One labelled definition (D-08)   | **Approved — rule tested (Phase 1)**               |
| X-7  | Split rounding                 | iOS algorithm unconfirmed                      | Largest remainder, exact sum     | **Approved — property test (Phase 1)**; UI Phase 4 |
| X-8  | Import candidates              | Lost on termination                            | Persisted and resumable          | Phase 8 acceptance                                 |
| X-9  | Settings backup                | Four lists only                                | All settings exported in v2      | Phase 2 acceptance                                 |
| X-10 | Card payment `cardTransaction` | Never assigned                                 | Assigned                         | Phase 4 acceptance                                 |

---

## 7. Known limitations (must be disclosed in-product)

| #    | Limitation                                                                 | Cause                                                                               | Mitigation                                                                                |
| ---- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| L-1  | No jobs while the browser is closed                                        | No reliable web scheduler                                                           | On-open catch-up + clear status                                                           |
| L-2  | No closed-tab reminders                                                    | Web Push needs a backend                                                            | In-app reminders + explicit copy                                                          |
| L-3  | Gmail import requires Google verification for public use                   | Restricted scope                                                                    | Testing mode; self-host client; status UI                                                 |
| L-4  | Drive backups from another OAuth client may be unreadable                  | `appDataFolder` is app-scoped; same-project cross-client access is unverified (Q-2) | Test in Phase 9; offer local JSON transfer or re-entry; disclose before promising restore |
| L-5  | AI extraction is optional and may be less accurate than Apple Intelligence | No FoundationModels equivalent                                                      | Deterministic-first + review                                                              |
| L-6  | OCR/voice accuracy varies by browser/device                                | tesseract.js / Web Speech                                                           | Editable review + manual fallback                                                         |
| L-7  | IndexedDB is not encrypted at rest beyond the OS profile                   | Browser storage model                                                               | Encrypted secrets; optional vault later                                                   |
| L-8  | No multi-device sync                                                       | No backend in v1                                                                    | Backup/restore; schema is sync-ready                                                      |
| L-9  | INR / India-only                                                           | Parity                                                                              | Centralized formatting; i18n scaffolding                                                  |
| L-10 | Insurance not implemented                                                  | Absent on iOS too                                                                   | Category-only parity; new spec required                                                   |
| L-11 | Finance chat not shipped                                                   | Unreachable on iOS; needs provider                                                  | Deferred                                                                                  |
| L-12 | Siri/Shortcuts not available                                               | No web equivalent                                                                   | Command palette                                                                           |
| L-13 | Storage can be evicted by the browser                                      | IndexedDB quota policy                                                              | `persist()`, backup nudges, quota UI                                                      |
| L-14 | Data lost by the iOS backup cannot be recovered                            | G-07 lossy export                                                                   | Import report lists defaults; user re-enters                                              |

---

## 8. Decision status

**Recorded 2026-12-01.** Eight of nine decisions are approved; one remains open and does not block development.

| Item                 | Decision                                  | Status                        | Blocks            |
| -------------------- | ----------------------------------------- | ----------------------------- | ----------------- |
| Stack + libraries    | §2 of `08`                                | **Approved**                  | Phase 0           |
| Backup format        | D-07 — v2 default + v1 export             | **Approved**                  | Phase 2, 9        |
| Net worth definition | D-08 — show both, labelled                | **Approved**                  | Phase 7           |
| Defect fixes         | D-09 / §6 deviations X-1…X-6              | **Approved — fix all six**    | Phases 1, 4, 6, 7 |
| OAuth model          | D-10 — GIS token model, no backend        | **Approved**                  | Phase 9           |
| Gmail launch posture | D-11 — Testing mode + self-host client    | **OPEN** (public launch only) | F-23 public       |
| Automation model     | D-12 — on-open scheduler                  | **Approved**                  | Phase 10          |
| AI provider          | D-13 — deterministic core, `none` default | **Approved**                  | F-24/F-25/F-28    |
| Web Push             | D-17 — defer                              | **Approved**                  | L-2               |
| Insurance / chat     | D-26 — out of v1                          | **Approved**                  | F-28, insurance   |

**X-7 (split rounding) and X-10 (card payment link) remain in §6 as implementation choices**, not product decisions: they are consequences of the approved D-09 direction and only need confirmation during Phase 4 acceptance.

---

## 9. Sign-off

| Area                            | Owner | Date       | Result                                 |
| ------------------------------- | ----- | ---------- | -------------------------------------- |
| Feature domains F-01…F-35       |       |            | ☐ approved ☐ changes                   |
| Screens (40)                    |       |            | ☐ approved ☐ changes                   |
| Native integrations             |       |            | ☐ approved ☐ changes                   |
| Data models (16)                |       |            | ☐ approved ☐ changes                   |
| Intentional deviations X-1…X-10 | owner | 2026-12-01 | ☑ approved (X-1…X-6) ☐ changes         |
| Known limitations L-1…L-14      | owner | 2026-12-01 | ☑ accepted ☐ changes                   |
| Decisions §8                    | owner | 2026-12-01 | ☑ resolved except D-11 (public launch) |

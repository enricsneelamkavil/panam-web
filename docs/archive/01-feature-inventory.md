# 01 — Feature Inventory

**Audit target:** `/Users/286013/Downloads/Panam` (read-only)
**Requested target:** `/Users/286013/Application-Migration/ios-source/` — **empty (0 files)**, so the audit uses the approved substitute above.
**Audit date:** 2026-12-01
**Method:** static reading of the Swift/SwiftUI source. No app was run. No source file was modified.

**Status legend**

| Status          | Meaning                                                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| **Verified**    | Directly visible in source: screen, model, or rule exists and is wired into the app.                 |
| **Partial**     | Exists but has visible limits, incomplete states, or edge cases explicitly acknowledged in comments. |
| **Unreachable** | View/type exists but no call site presents it (verified by repository-wide search).                  |
| **Unknown**     | Cannot be confirmed from source alone (runtime, backend, or product intent).                         |

---

## 1. Application identity and shape

| Item               | Finding                                                                              | Source                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Product name       | Panam — personal finance tracker, README says “Work In Progress”                     | `README.md`                                                                                        |
| Platform           | Native iOS/iPadOS, SwiftUI + SwiftData                                               | `Panam/PanamApp.swift`, `Panam/Models/SharedModelContainer.swift`                                  |
| Minimum deployment | iOS 26.0 for the app target; project-level reference also shows 27.0                 | `Panam.xcodeproj/project.pbxproj:203,293`                                                          |
| Bundle ID          | `enric.Panam`                                                                        | `Panam.xcodeproj/project.pbxproj:299,339`                                                          |
| UI root            | 5-tab `TabView`: Today, Flow, Analyze, Investments, Add                              | `Panam/ContentView.swift:27-57`                                                                    |
| Persistence        | SwiftData/SQLite, one shared `ModelContainer` (16 models)                            | `Panam/Models/SharedModelContainer.swift:14-33`                                                    |
| Cloud              | Google Drive `appDataFolder` JSON backup; Gmail read-only import                     | `Panam/Models/DriveBackupManager.swift`, `Panam/Models/GmailAuthManager.swift:39-58`               |
| AI                 | Apple FoundationModels for chat, email, statement, demat, receipt, and voice parsing | `Panam/Models/FinanceChatSession.swift`, parser files                                              |
| Authentication     | Guest or Google + Face ID/device passcode app lock                                   | `Panam/Views/LoginGateView.swift`, `Panam/Views/AppLockView.swift`, `Panam/Models/AuthState.swift` |

**Verified source inventory:** 110 Swift files, ~22,515 lines, 40 files under `Panam/Views/`, 67 files under `Panam/Models/`. No test target or test files were found.

---

## 2. Feature domains at a glance

| ID   | Domain                                                 | Status          | Primary screens / services                                                               |
| ---- | ------------------------------------------------------ | --------------- | ---------------------------------------------------------------------------------------- |
| F-01 | First-run choice: Guest vs Google                      | Verified        | `LoginGateView`                                                                          |
| F-02 | Face ID / passcode lock, auto-lock, privacy masking    | Verified        | `AppLockView`, `PrivacyState`, `PanamApp`                                                |
| F-03 | Today dashboard with configurable cards                | Verified        | `DashboardView`, `DashboardReorderView`                                                  |
| F-04 | Salary-cycle / monthly / custom period summaries       | Verified        | `DashboardView`                                                                          |
| F-05 | Transaction logging and editing                        | Verified        | `TransactionsView`, `AddEditTransactionView`                                             |
| F-06 | Transfers and balance adjustments                      | Verified        | `AddEditTransactionView`, `Account+BalanceAdjustment`                                    |
| F-07 | Split expenses and “someone else paid” flows           | Verified        | `AddEditTransactionView`                                                                 |
| F-08 | Multi-payment-method transactions                      | Verified        | `AddEditTransactionView`                                                                 |
| F-09 | Refunds linked to original purchases                   | Verified        | `AddEditTransactionView`, `EmailTransactionParser.matchRefund`                           |
| F-10 | Merchants, UPI apps, categories management             | Verified        | `MerchantsView`, `UPIAppsView`, `CategoriesView`                                         |
| F-11 | Accounts (bank/cash/wallet/credit card)                | Verified        | `AccountsView`, `AccountDetailView`, `AddEditAccountView`                                |
| F-12 | Credit-card statements, dues, fee waivers, spend trend | Verified        | `CreditCardDetailView`                                                                   |
| F-13 | Card bill payments and cash advances                   | Verified        | `AddCardPaymentView`, `CardPayment.record`                                               |
| F-14 | Recurring payments / subscriptions                     | Verified        | `RecurringView`, `RecurringDetailView`, `AddEditRecurringPaymentView`                    |
| F-15 | Autopay of due recurring and investment occurrences    | Verified        | `AutopayProcessor`, `AutopayCoordinator`                                                 |
| F-16 | Investments (lumpsum and recurring/SIP)                | Verified        | `InvestmentsView`, `InvestmentDetailView`, `AddEditInvestmentView`                       |
| F-17 | Credit-card EMIs                                       | Verified        | `AddEditEMIView`, `EMIDetailView`                                                        |
| F-18 | Loans                                                  | Verified        | `LoansView`, `AddLoanView`, `LoanDetailView`                                             |
| F-19 | Lending ledger and settlements                         | Verified        | `LendingLedgerView`, `PersonDetailView`, `AddLendingEntryView`, `SettleUpView`           |
| F-20 | Upcoming dues and 12-month outlook                     | Verified        | `DashboardView`, `FutureView`                                                            |
| F-21 | Detailed analytics / charts / heat map                 | Verified        | `DetailedDashboardView`                                                                  |
| F-22 | Monthly Replay                                         | Verified        | `MonthlyReplayView`                                                                      |
| F-23 | Gmail transaction import                               | Verified        | `EmailManagementView`, `EmailFetchCoordinator`, `GmailFetcher`, `EmailTransactionParser` |
| F-24 | Bank/card statement PDF import and reconciliation      | Verified        | `StatementMailsSheet`, `StatementReconciler`, `StatementAutoFetchProcessor`              |
| F-25 | Demat/broker holdings import                           | Verified        | `DematStatementsSheet`, `DematHoldingExtractor`                                          |
| F-26 | Receipt OCR capture                                    | Verified        | `ReceiptScanSheet`, `ReceiptTransactionParser`                                           |
| F-27 | Voice entry                                            | Verified        | `VoiceEntrySheet`, `VoiceTransactionParser`                                              |
| F-28 | On-device finance chat                                 | **Unreachable** | `FinanceChatView`, `FinanceChatSession`, `FinanceTools`                                  |
| F-29 | Google Drive backup and restore                        | Verified        | `ProfileView`, `DriveBackupManager`                                                      |
| F-30 | Auto backup (background + foreground catch-up)         | Verified        | `BackgroundBackupScheduler`, `AutoBackupCoordinator`                                     |
| F-31 | Automatic daily email fetch                            | Verified        | `AutoEmailFetchScheduler`                                                                |
| F-32 | Siri / App Intents                                     | Verified        | `PanamAppIntents`                                                                        |
| F-33 | Local notifications                                    | Verified        | `NotificationManager`                                                                    |
| F-34 | Settings and dashboard reordering                      | Verified        | `SettingsView`, `DashboardReorderView`                                                   |
| F-35 | One-time data migrations and orphan cleanup            | Verified        | `MoneyEventMigration`, `BackupIDBackfill`, `*OrphanCleanup`                              |

---

## 3. Screen inventory

Every file under `Panam/Views/` is listed. Embedded sub-screens are listed separately so none are lost.

### 3.1 Top-level and shared views

| Screen                        | File                                         | Presented from                                            | Status   |
| ----------------------------- | -------------------------------------------- | --------------------------------------------------------- | -------- |
| Login gate (Guest/Google)     | `Panam/Views/LoginGateView.swift`            | `PanamApp` when `authMode == .none`                       | Verified |
| App lock                      | `Panam/Views/AppLockView.swift`              | `PanamApp` overlay when biometric lock enabled and locked | Verified |
| Tab root                      | `Panam/ContentView.swift`                    | `PanamApp`                                                | Verified |
| Currency text (privacy-aware) | `Panam/Views/MaskableCurrency.swift`         | Shared component                                          | Verified |
| Payment confirmation sheet    | `Panam/Views/PaymentConfirmationSheet.swift` | Upcoming dues, recurring/investment/EMI/loan installments | Verified |
| Payment summary sheet         | `Panam/Views/PaymentSummaryView.swift`       | Paid/bounced/paused states                                | Verified |

### 3.2 Today tab

| Screen / section          | File                                                      | Notes                                                         | Status   |
| ------------------------- | --------------------------------------------------------- | ------------------------------------------------------------- | -------- |
| Dashboard root            | `Panam/Views/DashboardView.swift`                         | Pinned balance card + 8 optional sections                     | Verified |
| Balance card              | same                                                      | Total non-card balance, credit-card due, 7-day change         | Verified |
| Summary section           | same                                                      | Salary Cycle / Monthly / Custom income-expense-net            | Verified |
| Upcoming Dues card        | same                                                      | Unpaid reminder-eligible occurrences overdue or due in 7 days | Verified |
| Spending / Top Categories | same                                                      | Spend bar + ranked list, “See All”                            | Verified |
| Accounts card             | same                                                      | Navigates to accounts list                                    | Verified |
| Lending card              | same                                                      | Navigates to lending ledger                                   | Verified |
| Recurring card            | same                                                      | Navigates to recurring list                                   | Verified |
| Loans card                | same                                                      | Navigates to loans list                                       | Verified |
| Monthly Replay card       | same                                                      | Navigates to monthly replay                                   | Verified |
| Category breakdown        | embedded `CategoryBreakdownView` in `DashboardView.swift` | “See All” spend breakdown                                     | Verified |
| Upcoming dues list        | embedded `UpcomingDuesListView`                           | Mark paid + 12-month link                                     | Verified |
| Profile sheet             | `Panam/Views/ProfileView.swift`                           | Account, email management, backup, logout                     | Verified |
| Settings sheet            | `Panam/Views/SettingsView.swift`                          | Salary day, reorder, lock, reminders, autopay                 | Verified |

### 3.3 Flow tab

| Screen                 | File                                       | Notes                                                   | Status   |
| ---------------------- | ------------------------------------------ | ------------------------------------------------------- | -------- |
| Transactions list      | `Panam/Views/TransactionsView.swift`       | Day-grouped list, search, filters, hide-daily-recurring | Verified |
| Add/Edit transaction   | `Panam/Views/AddEditTransactionView.swift` | Full form; also used for prefills                       | Verified |
| Categories & More menu | embedded `TransactionToolsMenuView`        | Links to three management screens                       | Verified |
| Categories             | `Panam/Views/CategoriesView.swift`         | Grouped list, add/edit/delete with in-use warning       | Verified |
| Add/Edit category      | embedded `AddEditCategoryView`             | Name, icon, group                                       | Verified |
| Icon picker            | `Panam/Views/IconPickerView.swift`         | Searchable SF Symbol grid                               | Verified |
| Merchants              | `Panam/Views/MerchantsView.swift`          | Merchant totals, drill-down                             | Verified |
| Merchant transactions  | embedded `MerchantTransactionsView`        | Edit/delete                                             | Verified |
| UPI Apps               | `Panam/Views/UPIAppsView.swift`            | Known-app list + spend by app                           | Verified |
| UPI app transactions   | embedded `UPIAppTransactionsView`          | Edit/delete                                             | Verified |
| Voice entry sheet      | `Panam/Views/VoiceEntrySheet.swift`        | Speech → parsed transaction prefill                     | Verified |
| Receipt scan sheet     | `Panam/Views/ReceiptScanSheet.swift`       | Camera/library → OCR → review                           | Verified |

### 3.4 Analyze tab

| Screen                    | File                                      | Notes                                                          | Status   |
| ------------------------- | ----------------------------------------- | -------------------------------------------------------------- | -------- |
| Detailed dashboard        | `Panam/Views/DetailedDashboardView.swift` | Range picker, charts, heat map, key metrics, yearly projection | Verified |
| Daily-spend chart subview | embedded `SpentThisMonthChartView`        | Chart selection state isolated                                 | Verified |

### 3.5 Investments tab

| Screen                 | File                                                  | Notes                                    | Status   |
| ---------------------- | ----------------------------------------------------- | ---------------------------------------- | -------- |
| Investments list       | `Panam/Views/InvestmentsView.swift`                   | Total invested, pie chart, type sections | Verified |
| Investment detail      | `Panam/Views/InvestmentDetailView.swift`              | Contributions, occurrences, returns      | Verified |
| Add/Edit investment    | `Panam/Views/AddEditInvestmentView.swift`             | Lumpsum/SIP, autopay, pause, valuation   | Verified |
| Email holding picker   | embedded `EmailHoldingPickerSheet`                    | Pull current value from demat candidates | Verified |
| Demat statements sheet | `DematStatementsSheet` in `EmailManagementView.swift` | Also presented from investment form      | Verified |

### 3.6 Add tab and transaction entry points

| Screen                  | File                            | Notes                                            | Status   |
| ----------------------- | ------------------------------- | ------------------------------------------------ | -------- |
| Add transaction sheet   | `AddEditTransactionView`        | Presented by `ContentView` when Add tab selected | Verified |
| Voice / receipt buttons | within `AddEditTransactionView` | Present the two capture sheets                   | Verified |

### 3.7 Accounts and card screens

| Screen             | File                                     | Notes                                                                     | Status   |
| ------------------ | ---------------------------------------- | ------------------------------------------------------------------------- | -------- |
| Accounts list      | `Panam/Views/AccountsView.swift`         | Grouped by type; swipe delete                                             | Verified |
| Account detail     | `Panam/Views/AccountDetailView.swift`    | Balance + history; edit in toolbar                                        | Verified |
| Credit card detail | `Panam/Views/CreditCardDetailView.swift` | Outstanding, utilization, fee waiver, EMIs, statement period, spend trend | Verified |
| Add/Edit account   | `Panam/Views/AddEditAccountView.swift`   | Type, balance, card fields, last-4, fee fields                            | Verified |
| Add card payment   | `Panam/Views/AddCardPaymentView.swift`   | Bill payment / cash advance                                               | Verified |
| Add/Edit EMI       | `Panam/Views/AddEditEMIView.swift`       | Card-bound EMI creation                                                   | Verified |
| EMI detail         | `Panam/Views/EMIDetailView.swift`        | Installments, mark paid/unpaid                                            | Verified |

### 3.8 Recurring, loans, lending, reports

| Screen                    | File                                            | Notes                                                               | Status   |
| ------------------------- | ----------------------------------------------- | ------------------------------------------------------------------- | -------- |
| Recurring list            | `Panam/Views/RecurringView.swift`               | All/Subscriptions filter, lifecycle swipe actions                   | Verified |
| Recurring detail          | `Panam/Views/RecurringDetailView.swift`         | Occurrences, mark paid/bounced, pause/cancel                        | Verified |
| Add/Edit recurring        | `Panam/Views/AddEditRecurringPaymentView.swift` | Form + resume sheet                                                 | Verified |
| Resume subscription sheet | embedded `ResumeSubscriptionSheet`              | Restart date                                                        | Verified |
| Loans list                | `Panam/Views/LoansView.swift`                   | Rows + AddLoanView                                                  | Verified |
| Add loan                  | embedded `AddLoanView`                          | Creates installments upfront                                        | Verified |
| Loan detail               | `Panam/Views/LoanDetailView.swift`              | Installments, mark paid/unpaid                                      | Verified |
| Lending ledger            | `Panam/Views/LendingLedgerView.swift`           | Per-person net balances                                             | Verified |
| Person detail             | `Panam/Views/PersonDetailView.swift`            | Balance, history, settle up                                         | Verified |
| Add/Edit lending entry    | `Panam/Views/AddLendingEntryView.swift`         | Linked account transaction                                          | Verified |
| Settle up                 | `Panam/Views/SettleUpView.swift`                | Full/partial settlement                                             | Verified |
| Monthly Replay            | `Panam/Views/MonthlyReplayView.swift`           | Income, purchases, investments, bills, savings, net worth, insights | Verified |
| 12-month outlook          | `Panam/Views/FutureView.swift`                  | Recurring + investment occurrences                                  | Verified |

### 3.9 Profile, email, backup, chat

| Screen                  | File                                    | Notes                                                 | Status          |
| ----------------------- | --------------------------------------- | ----------------------------------------------------- | --------------- |
| Profile                 | `Panam/Views/ProfileView.swift`         | Google header, email card, backup/restore, logout     | Verified        |
| Email Management        | `Panam/Views/EmailManagementView.swift` | Hub for three email flows + notices                   | Verified        |
| Transaction Mails       | embedded `TransactionMailsSheet`        | Sender config, fetch, review, quick import            | Verified        |
| Statement Mails         | embedded `StatementMailsSheet`          | PDF pick/password, Gmail fetch, reconciliation review | Verified        |
| PDF password prompt     | embedded `PDFPasswordPromptSheet`       | Password, save, manual account                        | Verified        |
| Demat Statements        | `DematStatementsSheet`                  | Sender config, fetch, holdings review                 | Verified        |
| Demat investment picker | embedded `DematInvestmentPickerSheet`   | Reassign/create investment                            | Verified        |
| Finance chat            | `Panam/Views/FinanceChatView.swift`     | **No presentation call site**                         | **Unreachable** |

### 3.10 Model-layer screens

| Screen            | File                                      | Notes                           | Status   |
| ----------------- | ----------------------------------------- | ------------------------------- | -------- |
| Dashboard reorder | `Panam/Models/DashboardReorderView.swift` | Reorder/hide dashboard sections | Verified |

---

## 4. Feature detail

### F-01 First-run authentication choice

- `LoginGateView` offers **Continue with Google** or **Continue as Guest**; either choice persists `AuthState.authMode` in Keychain and permanently passes the gate. Logout resets it to `none`. (`Panam/Views/LoginGateView.swift`, `Panam/Models/AuthState.swift:34-51`)
- Google sign-in requests `gmail.readonly` and `drive.appdata`. (`Panam/Models/GmailAuthManager.swift:49-55`)
- Guest mode can later upgrade to Google without deleting local data. (`Panam/Views/ProfileView.swift:130-176`)

### F-02 Lock and privacy

- App lock uses `LAContext.deviceOwnerAuthentication` (Face ID/passcode). (`Panam/Views/AppLockView.swift:52-76`)
- Auto-lock after 1/5/15/30 minutes or never; relocks immediately on background so the app-switcher preview is hidden. (`Panam/PanamApp.swift:186-214`, `SettingsView`)
- Privacy toggle masks all currency values via `MaskableCurrencyText`. (`Panam/Models/PrivacyState.swift`, `Panam/Views/MaskableCurrency.swift`)

### F-03/F-04 Dashboard

- Pinned cards: total non-credit-card balance, credit-card outstanding, 7-day percentage change.
- Configurable sections: Summary, Upcoming Dues, Spending & Top Categories, Accounts, Lending, Recurring, Loans, Monthly Replay. Sections can be reordered and hidden; order/hidden state persists in `UserDefaults`. (`DashboardView.swift:209-246`, `DashboardReorderView.swift`)
- Summary period: Salary Cycle (configured day, first/last/custom), Monthly, Custom date range.
- Income excludes refunds and lending repayments; expense = expense + tax/fee minus refunds.

### F-05 – F-09 Transaction entry

- Types: income, expense, Self Transfer, refund, Cash Withdrawal, interest, dividend, Tax and Fee, adjustment. (`Transaction.swift:118-126`)
- Payment methods: Cash, UPI, Card, Net Banking, Wallet, Other; account pickers are filtered for compatibility (e.g. UPI allows bank and RuPay cards; Card only credit cards). (`AddEditTransactionView.swift:128-165`)
- Transfers require distinct from/to accounts; adjustments require a note; normal entries require account + category. (`AddEditTransactionView.swift:242-265`)
- Split equally or by amount, with locked rows and automatic redistribution; creates `SplitAllocation` + `LendingEntry` (`lent`) per participant. (`AddEditTransactionView.swift:141-235, 1000-1030`)
- “Someone else paid for this” creates a `borrowed` lending entry and no account movement. (`AddEditTransactionView.swift:862-925`)
- Refunds can link to the original transaction; refund matching is also automated for imports. (`AddEditTransactionView.swift:995-999`, `EmailTransactionParser.swift:322-346`)
- Two payment methods can be used on one transaction with an amount split. (`AddEditTransactionView.swift:290-340`)

### F-10 Master data

- Categories are seeded once with 21 presets; user can add/edit/delete. Deleting an in-use category leaves transactions uncategorized after confirmation. (`CategorySeeder.swift:5-22`, `CategoriesView.swift:76-125`)
- Categories have name, icon, optional group, preset flag, persistent `colorIndex`. (`Category.swift`)
- Merchants are derived from transactions, not a separate model. UPI app list and spend are derived from transactions plus an `@AppStorage` known-app list. (`MerchantsView.swift`, `UPIAppsView.swift`)

### F-11/F-12 Accounts and cards

- Account types: bank, cash, wallet, credit card; only one cash account allowed. (`AddEditAccountView.swift:31-35`)
- Card fields: credit limit, statement day, due day, network, annual fee, fee-waiver spend target, fee-year start, statement email day, last four digits. (`Account.swift:10-32`)
- Card detail shows utilization, fee-waiver progress, upcoming payment/statement dates, EMIs, statement-period category totals, and monthly spend trend. (`CreditCardDetailView.swift`)
- Last-four digits are used only for email/statement matching, not displayed elsewhere. (`AddEditAccountView.swift:85-90`)

### F-13 Card payments

- Bill Payment or Cash Advance; optional fee; optional “extra amount not already logged” which becomes new categorized spend; source account optional. (`AddCardPaymentView.swift`, `CardPayment.swift:42-140`)
- Settlement transactions are flagged `isCardPaymentSettlement` and excluded from cash-flow aggregates. (`Transaction.swift:32-39,104-107`)

### F-14/F-15 Recurring and autopay

- Cadence: daily, monthly, quarterly, half-yearly, yearly. Daily is not “reminder eligible.” (`RecurringPayment.swift:58-61`)
- Templates support subscription, necessary/not-necessary, active, paused, autopay-enabled, and an optional person reference. The model also carries an `isIncome` flag and the backup restores it, but **no UI was found that sets it**; treat income-recurring as a latent/legacy capability, not a shipped flow. (`RecurringPayment.swift:8-36`; repository-wide search for `isIncome =`)
- Occurrences are generated 12 months ahead and regenerated for future unpaid periods after edits. (`RecurringOccurrenceGenerator.swift:4-47`)
- Marking paid creates an expense transaction and adjusts the account balance. (`AutopayProcessor.swift:5-35`)
- Autopay pays due/overdue unpaid, non-bounced occurrences whose template is active, unpaused, and autopay-enabled, once per day after the configured hour. (`AutopayProcessor.swift:44-91`, `PanamApp.swift:104-110`)
- Pause/cancel only remove future unpaid occurrences; overdue history remains but is filtered out of due/outlook lists when the template is inactive/paused. (`RecurringView.swift`, `DashboardView.swift:25-41`, `FutureView.swift:13-31`)

### F-16 Investments

- Instrument types: mutual fund, stock, EPF, gold, silver, chit fund, recurring deposit, platinum, other.
- Lumpsum or recurring (SIP); recurring can autopay, pause/resume; invested value = prior amount + contributed occurrences for recurring, or recorded amount for lumpsum. (`Investment.swift:71-83`)
- Current holding value and last valuation date are optional; returns are computed from invested vs current value in detail/edit screens.
- Demat email candidates can supply current value or create a new investment. (`AddEditInvestmentView.swift:107-159, 377-510`)

### F-17/F-18 EMI and loans

- Credit-card EMI: name, card, principal, monthly amount, tenure, start date; all installments generated upfront. (`AddEditEMIView.swift`, `EMIInstallmentGenerator.swift`)
- Loan: name, principal, optional interest rate, EMI, tenure, start date, debit account; all installments upfront. (`LoansView.swift:80-175`, `LoanInstallmentGenerator.swift`)
- Marking paid creates an expense transaction; marking unpaid reverses and deletes it. (`EMIDetailView.swift:70-110`, `LoanDetailView.swift:70-110`)

### F-19 Lending

- Four kinds: lent, repayment received, borrowed, repayment made. Positive `netBalance` = they owe you. (`LendingEntry.swift:26-47`, `Person.swift:21-24`)
- Adding a lending entry creates the matching account transaction unless it is split-derived, in which case it is read-only except amount/date/note. (`AddLendingEntryView.swift:132-205`)
- Settle Up creates a repayment entry plus a transaction flagged `isLendingRepayment`, excluded from income/expense. (`SettleUpView.swift:95-130`)

### F-20 Upcoming dues

- Dashboard and list include only unpaid, reminder-eligible, active/unpaused recurring occurrences overdue or due within 7 days. (`DashboardView.swift:25-41, 207-210`)
- 12-month outlook merges recurring and investment occurrences, requiring active/unpaused parents, up to one year ahead. (`FutureView.swift:10-32`)
- Dashboard upcoming dues does **not** include investment occurrences or EMI/loan installments; Detailed Dashboard has a separate unpaid-commitments concept. Mark as an observed scope difference, not a bug claim.

### F-21 Detailed analytics

- Ranges: Day, Week, Month, Quarter, Year.
- Cards: liquid cash, monthly burn, savings rate, safe-to-spend, risk level, cumulative spend this month vs last month, calendar heat map, net-worth trend, income vs expense, category trend, key metrics, yearly projection.
- Heat-map cells can jump to the Flow tab filtered to that day via `TabNavigationState`. (`DetailedDashboardView.swift:401-490`, `TransactionsView.swift:247-270`)
- Net worth includes bank/cash/wallet balances; credit-card outstanding is shown separately and excluded. (`DetailedDashboardView.swift:515-552`)

### F-22 Monthly Replay

- Month-by-month income, major purchases, investments by instrument, bills by type, approximate savings, net-worth change, and up to three insights (spend pace, top-category change, non-essential subscriptions). (`MonthlyReplayView.swift:41-257`)
- Savings = income − purchases − bills − investments. (`MonthlyReplayView.swift:120`)

### F-23 Gmail transaction import

- Sender terms are configurable and persisted in `UserDefaults`; default seeds six Indian bank/card alert senders. (`AppSettings.swift:59-68`)
- Searches Gmail `from:(terms) newer_than:30d`, skips already imported message IDs, parses with FoundationModels, falls back to a deterministic regex/NSDataDetector parser on a safety refusal. (`GmailFetcher.swift:90-113`, `EmailTransactionParser.swift:29-120`, `DeterministicEmailParser.swift`)
- Candidates can be imported one-tap when account + category resolve, or opened for editing, or bulk “Import All.” (`EmailManagementView.swift:361-405`)
- Matching prioritizes last-four digits over name. (`EmailManagementView.swift:339-356`)
- Refund candidates are matched to an earlier expense. (`EmailTransactionParser.swift:322-346`)

### F-24 Statement import

- Sources: Gmail PDF attachments (last 6 months) or a manual Files picker.
- Password-protected PDFs supported; passwords are saved in Keychain per card last-4. (`KeychainStore.swift:39-61`)
- Text extraction chunks long statements (2500 chars, 250 overlap) and reconciles each line by date ±1 day, amount (0.01), debit/credit direction, and account last-4 when present. (`StatementReconciler.swift:205-238, 737-820`)
- Unmatched lines become review candidates that open the normal transaction editor. Credits are run through refund matching first.
- Automatic statement checks run once per card cycle on/after the card’s `statementFetchDay`, producing notices shown in Profile/Email Management. (`StatementAutoFetchProcessor.swift:78-190`)

### F-25 Demat import

- Searches Gmail PDF attachments from broker senders (last 6 months), supports password protection keyed by sender, isolates the valuation section, extracts holdings and current values, and matches to investments by name similarity. (`DematHoldingExtractor.swift:93-504`, `GmailFetcher.swift:117-140`)
- Every holding requires explicit confirmation before updating an investment; current value is editable. (`EmailManagementView.swift:1360-1370, 1488-1575`)

### F-26/F-27 Receipt and voice

- Receipt: camera or photo library → Vision OCR → FoundationModels parse → editable review fields → `ParsedTransaction`. (`ReceiptScanSheet.swift`)
- Voice: Speech framework live transcription → FoundationModels parse → `ParsedTransaction`. (`VoiceEntrySheet.swift`)
- Both require on-device model availability and throw user-facing errors otherwise.

### F-28 Finance chat (unreachable)

- `FinanceChatView` exists with a full chat UI, but **no `NavigationLink`, sheet, or other call site presents it** anywhere in `Panam/`. Verified by repository-wide search.
- Its backend `FinanceChatSession` registers seven read-only tools: spend summary, subscription total, upcoming dues, net worth, account balance, lending balance, investment total. (`FinanceChatSession.swift:31-42`, `FinanceTools.swift`)

### F-29/F-30 Backup

- Backup payload is a JSON snapshot of 15 SwiftData types (all except `MoneyEvent`) plus four `UserDefaults` string lists. File: `panam_backup.json` in Drive `appDataFolder`. (`DriveBackupManager.swift:70-115, 524-528, 591-632`)
- Restore deletes all current data and repopulates in two passes; it does not restore auto-backup/autopay/privacy/category-color settings, only the four list settings. (`DriveBackupManager.swift:644-937`)
- Restore unmounts views via `RestoreState` to avoid invalidated SwiftData models. (`PanamApp.swift:132-142`)

### F-31/F-33 Background and notifications

- Auto email fetch: BG task `enric.Plush.autoEmailFetch`, earliest 22:00, once per day; foreground catch-up also. (`AutoEmailFetchScheduler.swift`)
- Auto backup: BG task `enric.Plush.autoBackup`, once per day at configured hour (default 03:00, disabled by default), foreground catch-up. (`BackgroundBackupScheduler.swift`, `AutoBackupCoordinator.swift`)
- Notifications: fetch-complete banner and optional daily reminder. (`NotificationManager.swift`)

### F-32 App Intents

- `GetFinancialSnapshotIntent` returns net worth, cash, card debt, investment value, upcoming payments.
- `LogTransactionIntent` logs amount/note/type (expense by default when unspecified).
- App shortcuts provider exposes both. (`PanamAppIntents.swift`)

### F-34 Settings

- Salary day/mode; dashboard reorder; biometric lock and auto-lock; daily reminder and time; autopay hour. (`SettingsView.swift`)

### F-35 Migrations

- Startup runs: auth-mode backfill, category seed, MoneyEvent migration + two source backfills, backup-ID backfill, and four orphan cleanups before the UI appears. (`PanamApp.swift:74-97`)

---

## 5. Cross-check: every view file appears in this inventory

| View file                           | Inventory section |
| ----------------------------------- | ----------------- |
| `AccountDetailView.swift`           | 3.7               |
| `AccountsView.swift`                | 3.7               |
| `AddCardPaymentView.swift`          | 3.7               |
| `AddEditAccountView.swift`          | 3.7               |
| `AddEditEMIView.swift`              | 3.7               |
| `AddEditInvestmentView.swift`       | 3.5               |
| `AddEditRecurringPaymentView.swift` | 3.8               |
| `AddEditTransactionView.swift`      | 3.3 / 3.6         |
| `AddLendingEntryView.swift`         | 3.8               |
| `AppLockView.swift`                 | 3.1               |
| `CategoriesView.swift`              | 3.3               |
| `CreditCardDetailView.swift`        | 3.7               |
| `DashboardView.swift`               | 3.2               |
| `DetailedDashboardView.swift`       | 3.4               |
| `EMIDetailView.swift`               | 3.7               |
| `EmailManagementView.swift`         | 3.9               |
| `FinanceChatView.swift`             | 3.9 (unreachable) |
| `FutureView.swift`                  | 3.8               |
| `IconPickerView.swift`              | 3.3               |
| `InvestmentDetailView.swift`        | 3.5               |
| `InvestmentsView.swift`             | 3.5               |
| `LendingLedgerView.swift`           | 3.8               |
| `LoanDetailView.swift`              | 3.8               |
| `LoansView.swift`                   | 3.8               |
| `LoginGateView.swift`               | 3.1               |
| `MaskableCurrency.swift`            | 3.1               |
| `MerchantsView.swift`               | 3.3               |
| `MonthlyReplayView.swift`           | 3.8               |
| `PaymentConfirmationSheet.swift`    | 3.1               |
| `PaymentSummaryView.swift`          | 3.1               |
| `PersonDetailView.swift`            | 3.8               |
| `ProfileView.swift`                 | 3.2 / 3.9         |
| `ReceiptScanSheet.swift`            | 3.3               |
| `RecurringDetailView.swift`         | 3.8               |
| `RecurringView.swift`               | 3.8               |
| `SettingsView.swift`                | 3.2               |
| `SettleUpView.swift`                | 3.8               |
| `TransactionsView.swift`            | 3.3               |
| `UPIAppsView.swift`                 | 3.3               |
| `VoiceEntrySheet.swift`             | 3.3               |

All 40 view files are accounted for. Embedded subviews are listed in their host section.

---

## 6. Explicit unknowns

| Unknown                                                       | Why it matters                                                                                                         |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Whether `FinanceChatView` is intended to ship                 | It is fully built but unreachable; could be a forgotten entry point or intentionally disabled.                         |
| Exact App Store/product scope                                 | README says “Work In Progress”; no feature flags or roadmap files were found.                                          |
| Real-world parsing accuracy                                   | FoundationModels output quality cannot be verified statically.                                                         |
| Gmail/Drive API approval status                               | Hardcoded OAuth client exists, but production consent-screen status is external.                                       |
| Migration intent of `MoneyEvent`                              | It duplicates transaction-like data and is not backed up; whether it is transitional or permanent cannot be confirmed. |
| Whether iOS 26/27 APIs are acceptable for the target audience | Deployment target is very new and narrows device support.                                                              |

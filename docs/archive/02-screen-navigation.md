# 02 — Screen & Navigation Map

**Audit target:** `/Users/286013/Downloads/Panam` (read-only)
**Scope:** UI entry conditions, tab structure, navigation stacks, sheets, full-screen presentations, cross-tab behavior, and dead ends, as implemented in source.

> All relationships below are **verified** from SwiftUI call sites unless marked otherwise.

---

## 1. Top-level launch state machine

`PanamApp.body` chooses what to show before `ContentView` exists.

```
App launch
   │
   ├─ authState.authMode == .none ─────────────► LoginGateView
   │                                             ├─ Continue with Google → authMode = .google
   │                                             └─ Continue as Guest  → authMode = .guest
   │
   └─ authMode != .none
          │
          ├─ restoreState.isRestoring == true ─► "Restoring backup…" spinner
          │                                      (ContentView unmounted)
          │
          └─ else ─────────────────────────────► ContentView
                    │
                    └─ biometricLockEnabled && !isUnlocked
                           └─ AppLockView overlay (Content remains mounted)
```

Sources: `Panam/PanamApp.swift:120-158`, `Panam/Views/LoginGateView.swift`, `Panam/Views/AppLockView.swift`.

**Important behaviors**

- The lock screen is an overlay, not a replacement, so tab/scroll state survives locking. (`PanamApp.swift:135-151`)
- Every cold launch starts locked (`isUnlocked = false` in `AuthState`); a successful device-owner authentication sets it true. (`AuthState.swift:21-23`, `AppLockView.swift:67-75`)
- On background, if biometric lock is enabled, the app relocks immediately; on return it relocks only when the configured auto-lock interval has elapsed. (`PanamApp.swift:186-204`)
- Logout from Profile sets `authMode = .none`, which returns to `LoginGateView`. (`ProfileView.swift:342-355`)
- Restore is a global modal state, deliberately unmounting all views that hold SwiftData models. (`DriveBackupManager.swift:494-503`, `PanamApp.swift:132-142`)

**No other deep-link router exists.** The only URL handler is Google Sign-In’s callback (`PanamApp.swift:176-178`). There is no universal-link or app-scheme navigation.

---

## 2. Tab structure

`ContentView` owns a `TabView` bound to `TabNavigationState.selectedTab`. (`Panam/ContentView.swift:27-57`)

| Tab            | Label                | Root view               | Stack owner                                                                         |
| -------------- | -------------------- | ----------------------- | ----------------------------------------------------------------------------------- |
| `.today`       | Today                | `DashboardView`         | `DashboardView` creates its own `NavigationStack` (`DashboardView.swift:252`)       |
| `.flow`        | Flow                 | `TransactionsView`      | `TransactionsView` creates its own `NavigationStack` (`TransactionsView.swift:203`) |
| `.analyze`     | Analyze              | `DetailedDashboardView` | `ContentView` wraps it in a `NavigationStack` (`ContentView.swift:32-37`)           |
| `.investments` | Investments          | `InvestmentsView`       | `InvestmentsView` creates its own `NavigationStack` (`InvestmentsView.swift:53`)    |
| `.add`         | Add (role `.search`) | `Color.clear`           | Selecting it opens the Add Transaction sheet then restores the previous tab         |

**Add tab behavior (verified):** `.onChange(of: selectedTab)` detects `.add`, sets `showingAddTransaction = true`, and immediately restores `selectedTab = oldValue`. The user never actually lands on a blank tab. (`ContentView.swift:47-56`)

**Cross-tab navigation:** `TabNavigationState` is app-wide. `DetailedDashboardView`’s calendar heat-map sets `pendingTransactionsDayFilter` and switches `selectedTab` to `.flow`; `TransactionsView` consumes the pending day filter on appear/change and clears it. (`DetailedDashboardView.swift:401-490`, `TransactionsView.swift:247-270`, `Panam/Models/TabNavigationState.swift`)

---

## 3. Today tab navigation

```
DashboardView (NavigationStack)
├── toolbar: Hide/Show amounts (PrivacyState)
├── toolbar: Profile icon ──────────────► SHEET ProfileView
├── toolbar: Settings gear ─────────────► SHEET SettingsView
│                                             └── SHEET DashboardReorderView
├── pinned Balance card (no navigation)
├── Summary section (no navigation)
├── Upcoming Dues card ─────────────────► PUSH UpcomingDuesListView
│                                             ├── tap due ──► SHEET PaymentConfirmationSheet
│                                             └── "View Full 12-Month Outlook" ──► PUSH FutureView
├── Spending / Top Categories
│     ├── tap category row ─────────────► PUSH TransactionsView(category:)
│     └── "See All" ────────────────────► PUSH CategoryBreakdownView
├── Accounts card ──────────────────────► PUSH AccountsView
├── Lending card ───────────────────────► PUSH LendingLedgerView
├── Recurring card ─────────────────────► PUSH RecurringView
├── Loans card ─────────────────────────► PUSH LoansView
└── Monthly Replay card ────────────────► PUSH MonthlyReplayView
```

Sources: `DashboardView.swift:252-300, 393-680, 737-830`.

`UpcomingDuesListView` passes the selected occurrence to `PaymentConfirmationSheet`; confirming calls `occurrence.markPaid(...)`. (`DashboardView.swift:758-800`)

`CategoryBreakdownView` is a private embedded screen showing all spend entries and their bars; it is not a separate file. (`DashboardView.swift:737+`)

---

## 4. Flow tab navigation

```
TransactionsView (NavigationStack)
├── search bar (MoneyEvent full-text search)
├── filter icon (category/day filter menu)
├── "Hide Recurring" toggle (daily-only)
├── toolbar: "Categories & More" ───────► PUSH TransactionToolsMenuView
│                                             ├── PUSH CategoriesView
│                                             │      ├── SHEET AddEditCategoryView (new)
│                                             │      │      └── SHEET IconPickerView
│                                             │      ├── SHEET AddEditCategoryView (edit)
│                                             │      └── ALERT delete-in-use confirmation
│                                             ├── PUSH MerchantsView
│                                             │      └── PUSH MerchantTransactionsView
│                                             │             └── SHEET AddEditTransactionView
│                                             └── PUSH UPIAppsView
│                                                    └── PUSH UPIAppTransactionsView
│                                                           └── SHEET AddEditTransactionView
├── tap transaction ─────────────────────► SHEET AddEditTransactionView(transaction:)
│      ├── Voice button ─────────────────► SHEET VoiceEntrySheet
│      │      └── returns ParsedTransaction → form prefill
│      └── Receipt button ───────────────► SHEET ReceiptScanSheet
│             ├── camera picker (UIImagePickerController)
│             ├── photo picker (PHPickerViewController)
│             └── returns ParsedTransaction → form prefill
└── tap search result ──────────────────► SHEET MoneyEventDetailSheet
```

Sources: `TransactionsView.swift:203-330`, `TransactionsView.swift:299-320`, `AddEditTransactionView.swift:715-730`.

**Empty states:** no transactions, filtered-empty category, filtered-empty day, recurring-hidden-empty, and no-search-results each have distinct `ContentUnavailableView` copy. (`TransactionsView.swift:270-298`)

---

## 5. Analyze tab navigation

`DetailedDashboardView` is the Analyze root. It is mostly a single scrolling dashboard; the only navigation action is the calendar heat-map cell.

```
DetailedDashboardView (NavigationStack supplied by ContentView)
├── range picker: Day / Week / Month / Quarter / Year
├── month navigation for heat map (‹ › plus "today")
├── heat-map day cell tap ──────────────► switch tab to .flow
│                                          + TransactionsView day filter
├── cumulative spend chart (internal selection state only)
├── net-worth chart
├── income-vs-expense chart
├── category trend chart
├── key metrics card
└── yearly projection card
```

Sources: `DetailedDashboardView.swift:12-90, 401-490, 528-870`, `ContentView.swift:32-37`, `TransactionsView.swift:247-270`.

**Note:** the doc comment in `DetailedDashboardView.swift:10-11` says it is embedded inside `DashboardView`’s stack, but the actual call site is the Analyze tab in `ContentView`. The comment is stale; the code is authoritative.

---

## 6. Investments tab navigation

```
InvestmentsView (NavigationStack)
├── header: total invested, pie chart, legend
├── section per instrument type
│     ├── tap investment ───────────────► PUSH InvestmentDetailView
│     │      ├── SHEET AddEditInvestmentView (edit)
│     │      └── SHEET PaymentConfirmationSheet / PaymentSummaryView (occurrence)
│     ├── swipe recurring row ──────────► Pause / Resume (no navigation)
│     └── swipe delete ─────────────────► delete investment (+ linked transaction)
└── toolbar "+" ────────────────────────► SHEET AddEditInvestmentView (new)
       ├── "Import from Email Statement" ──► SHEET EmailHoldingPickerSheet
       │        └── "Manage Demat Statements" ──► SHEET DematStatementsSheet
       └── pause toggle (existing recurring investment)
```

Sources: `InvestmentsView.swift:53-200`, `InvestmentDetailView.swift:265-285`, `AddEditInvestmentView.swift:205-230, 377-510`.

---

## 7. Accounts and credit-card navigation

```
AccountsView (NavigationStack)
├── section per AccountType
│     ├── tap bank/cash/wallet ─────────► PUSH AccountDetailView
│     │        ├── toolbar Edit ────────► SHEET AddEditAccountView
│     │        └── tap transaction ─────► SHEET AddEditTransactionView
│     ├── tap credit card ──────────────► PUSH CreditCardDetailView
│     │        ├── toolbar Record Payment menu
│     │        │      ├── Bill Payment ─► SHEET AddCardPaymentView
│     │        │      └── Cash Advance ─► SHEET AddCardPaymentView
│     │        ├── toolbar Edit ────────► SHEET AddEditAccountView
│     │        ├── header "+" (EMIs) ───► SHEET AddEditEMIView
│     │        └── tap EMI ─────────────► PUSH EMIDetailView
│     │                 ├── tap unpaid installment ─► SHEET PaymentConfirmationSheet
│     │                 └── tap paid installment ───► SHEET PaymentSummaryView
│     └── swipe delete ─────────────────► safelyDelete(account:)
└── toolbar "+" ────────────────────────► SHEET AddEditAccountView (new)
```

Sources: `AccountsView.swift:14-100`, `AccountDetailView.swift`, `CreditCardDetailView.swift:176-292`, `EMIDetailView.swift:40-70`.

**Account deletion:** routed through `safelyDelete(account:context:)`, which is part of the orphan-cleanup story (`Panam/Models/Account+SafeDelete.swift`).

---

## 8. Recurring navigation

```
RecurringView (NavigationStack)
├── segmented filter: All / Subscriptions
├── tap payment ────────────────────────► PUSH RecurringDetailView
│      ├── toolbar Edit ────────────────► SHEET AddEditRecurringPaymentView
│      │        └── (if paused) resume ─► SHEET ResumeSubscriptionSheet
│      ├── tap unpaid occurrence ───────► SHEET PaymentConfirmationSheet
│      ├── tap paid occurrence ─────────► SHEET PaymentSummaryView
│      └── swipe occurrence ────────────► Mark Bounced / Not Bounced / Delete
├── swipe subscription row ─────────────► Cancel / Pause / Restart / Reactivate
├── context menu ───────────────────────► lifecycle actions + Delete
└── toolbar "+" ────────────────────────► SHEET AddEditRecurringPaymentView (new)
```

Sources: `RecurringView.swift:80-220`, `RecurringDetailView.swift:60-340`.

**Lifecycle semantics:** cancel/pause delete future unpaid occurrences only; restart/reactivate generates new future occurrences. (`RecurringView.swift:246-290`, `AddEditRecurringPaymentView.swift:219-231`)

---

## 9. Loans and lending navigation

```
LoansView (NavigationStack)
├── tap loan ───────────────────────────► PUSH LoanDetailView
│        ├── tap unpaid installment ────► SHEET PaymentConfirmationSheet
│        └── tap paid installment ──────► SHEET PaymentSummaryView
└── toolbar "+" ────────────────────────► SHEET AddLoanView

LendingLedgerView (pushed from Dashboard; no own NavigationStack)
├── tap person ─────────────────────────► PUSH PersonDetailView
│        ├── toolbar "+" ───────────────► SHEET AddLendingEntryView
│        ├── tap history entry ─────────► SHEET AddLendingEntryView(entry:)
│        ├── "Settle Up" ───────────────► SHEET SettleUpView
│        ├── linked recurring row ──────► PUSH RecurringDetailView
│        └── swipe/context delete ──────► delete entry + linked transaction
├── swipe person (leading) ─────────────► Add entry / Settle Up
├── context menu ───────────────────────► Add entry / Settle Up / Delete
└── toolbar "+" ────────────────────────► SHEET AddLendingEntryView
```

Sources: `LoansView.swift`, `LoanDetailView.swift`, `LendingLedgerView.swift`, `PersonDetailView.swift:60-130`.

---

## 10. Profile, settings, and email navigation

```
ProfileView (sheet from Dashboard)
├── Guest mode: Sign in with Google
├── Google mode:
│     ├── account header
│     ├── Email Management card ────────► SHEET EmailManagementView
│     │        ├── Automatic Statement Checks notices (inline)
│     │        ├── Transaction Mails ──► SHEET TransactionMailsSheet
│     │        │        └── Edit candidate ──► SHEET AddEditTransactionView(prefill:)
│     │        ├── Statement Mails ────► SHEET StatementMailsSheet
│     │        │        ├── manual PDF picker (UIDocumentPickerViewController)
│     │        │        ├── password prompt ──► SHEET PDFPasswordPromptSheet
│     │        │        └── Edit candidate ──► SHEET AddEditTransactionView(prefill:)
│     │        └── Demat Statements ───► SHEET DematStatementsSheet
│     │                 ├── password prompt ──► SHEET PDFPasswordPromptSheet
│     │                 └── Change Match ─────► SHEET DematInvestmentPickerSheet
│     │                          └── create new ──► SHEET AddEditInvestmentView
│     ├── Backup Now / Restore ─────────► ALERT restore confirmation
│     ├── Auto Backup toggle + time
│     └── Logout ───────────────────────► authMode = .none (back to LoginGate)
└── persistent FetchStatusPill (if coordinator is fetching)

SettingsView (sheet from Dashboard)
├── Salary Day: first / last / custom stepper
├── Reorder Home ───────────────────────► SHEET DashboardReorderView
├── Biometric lock toggle + auto-lock picker
├── Daily reminder toggle + time picker
└── Autopay time picker (0–23)
```

Sources: `ProfileView.swift:44-130, 230-370`, `SettingsView.swift`, `EmailManagementView.swift:15-100`.

**Email Management hub structure:** the hub itself only shows a notice list and three cards; all sender configuration, fetching, progress, and review live inside the three pushed sheets. (`EmailManagementView.swift:30-95`)

**Profile navigation contract stated in comments:** Email Management is intentionally one level deep on Profile, with Transaction/Statement/Demat flows one level deeper inside it. (`ProfileView.swift:10-18`)

---

## 11. Cash-flow / add transaction presentation contexts

`AddEditTransactionView` is the most reused screen. Verified presentation modes:

| Mode                     | Presenter                                                         | Parameters                                     |
| ------------------------ | ----------------------------------------------------------------- | ---------------------------------------------- |
| New transaction          | `ContentView` Add tab                                             | `transaction: nil`                             |
| Edit transaction         | `TransactionsView`, `AccountDetailView`, merchant/UPI drill-downs | `transaction: <existing>`                      |
| Email candidate edit     | `TransactionMailsSheet`                                           | `prefill:`, `refundedTransaction:`, `onSaved:` |
| Statement candidate edit | `StatementMailsSheet`                                             | `prefill:`, `refundedTransaction:`, `onSaved:` |
| Voice prefill            | Internal to `AddEditTransactionView`                              | `prefill` applied to form                      |
| Receipt prefill          | Internal to `AddEditTransactionView`                              | `prefill` applied to form                      |

Sources: `ContentView.swift:53-55`, `EmailManagementView.swift:305-310, 712-716`, `AddEditTransactionView.swift:22-40, 715-730`.

---

## 12. Unreachable / orphaned navigation

| Item                   | Finding                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `FinanceChatView`      | **No call site anywhere in `Panam/`.** Complete UI and backend exist, but nothing presents it.                 |
| `FutureView`           | Reachable only through `UpcomingDuesListView`’s “View Full 12-Month Outlook,” not directly from the Dashboard. |
| `DematStatementsSheet` | Reachable from `EmailManagementView` and from `AddEditInvestmentView`’s holding picker.                        |
| `PaymentSummaryView`   | Only used for already-paid/bounced/paused states in recurring, investment, EMI, and loan details.              |

Verified via repository-wide symbol search.

---

## 13. Navigation-related migration concerns

1. **Stack ownership is inconsistent:** Today, Flow, Investments own their `NavigationStack`; Analyze’s is supplied by `ContentView`; lending/loans/recurring/details assume they are pushed. A web port must decide on a single router model.
2. **Cross-tab imperative switch:** Analyze → Flow uses observable state plus a one-shot “pending filter” handoff, not a route. Web routing needs an explicit URL/query equivalent and a defined consumption rule.
3. **Modal-heavy architecture:** Most create/edit flows are sheets, often stacked two or three deep (e.g. Profile → Email Management → Transaction Mails → Edit Transaction). Web dialogs/routes must preserve return context and “fetch keeps running after dismiss” behavior.
4. **Global restore takeover:** backup restore intentionally unmounts the whole app. Web should model this as a blocking global state.
5. **No shareable/deep links:** no route or URL scheme is defined for any screen.

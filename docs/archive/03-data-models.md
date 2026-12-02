# 03 — Data Models

**Audit target:** `/Users/286013/Downloads/Panam` (read-only)
**Persistence:** SwiftData (SQLite) via one shared `ModelContainer`
**Schema registration:** `Panam/Models/SharedModelContainer.swift:10-27` — **16 `@Model` types**

> Everything in this document is **verified** from the model source unless marked **Assumption** or **Unknown**.

---

## 1. Storage model at a glance

| Concern               | Implementation                                                                                       | Source                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Store                 | Single SwiftData `ModelContainer`, on-disk SQLite, not in-memory                                     | `Panam/Models/SharedModelContainer.swift:14-33`                                |
| Container ownership   | `SharedModelContainer.main` is the only container; app, App Intents, and background tasks all use it | same file, doc comment                                                         |
| Cross-record identity | Every backed-up model carries a stable `backupID: UUID` assigned at creation                         | each model, e.g. `Panam/Models/Account.swift:5-9`                              |
| Relationships         | SwiftData object relationships with `deleteRule` cascade/nullify                                     | model files                                                                    |
| Derived read model    | `MoneyEvent` mirrors transaction-like records for search/aggregation; not part of backup             | `Panam/Models/MoneyEvent.swift`, `Panam/Models/DriveBackupManager.swift:36-48` |
| Schema versioning     | No `VersionedSchema` / `SchemaMigrationPlan`; relies on SwiftData lightweight migration              | repository-wide search found none                                              |

**Verified absence:** there is no `VersionedSchema`, no `MigrationPlan`, no Core Data `.xcdatamodeld`, and no explicit SQL migration file. Schema evolution is implicit.

---

## 2. Entity-relationship overview

```
Account ──< Transaction >── Category
   │            │  │
   │            │  └──< SplitAllocation >── Person
   │            │                │
   │            │                └── LendingEntry
   │            └── refundedTransaction (self-relation)
   │
   ├──< RecurringPayment ──< RecurringOccurrence >── Transaction (linked)
   ├──< Investment ──< InvestmentOccurrence >── Transaction (linked)
   ├──< CreditCardEMI ──< EMIInstallment >── Transaction (linked)
   ├──< Loan ──< LoanInstallment >── Transaction (linked)
   ├──< CardPayment >── Transaction (source/fee/card legs)
   └──< MoneyEvent (mirror, optional account/toAccount)

Person ──< LendingEntry
Person ──< SplitAllocation
Person ──< RecurringPayment (reference only)
Person ──< MoneyEvent
```

**Legend:** `──<` = one-to-many; arrows above are conceptual, SwiftData stores many as optional to-one back-references plus arrays with `inverse:`.

---

## 3. Entity reference

### 3.1 `Account`

**File:** `Panam/Models/Account.swift`

| Field                  | Type           | Notes                                      |
| ---------------------- | -------------- | ------------------------------------------ |
| `backupID`             | `UUID`         | Stable identity for backup/restore         |
| `name`                 | `String`       |                                            |
| `type`                 | `AccountType`  | `bank`, `cash`, `wallet`, `creditCard`     |
| `balance`              | `Double`       | Signed semantics differ by type — see §5.1 |
| `creditLimit`          | `Double?`      | Cards only                                 |
| `statementDay`         | `Int?`         | Cards only                                 |
| `dueDay`               | `Int?`         | Cards only                                 |
| `network`              | `CardNetwork?` | Visa/Mastercard/RuPay/Amex/Diners          |
| `annualFeeAmount`      | `Double?`      | Cards only                                 |
| `feeWaiverSpendTarget` | `Double?`      | Cards only                                 |
| `feeYearStartDate`     | `Date?`        | Cards only                                 |
| `createdAt`            | `Date`         |                                            |
| `lastFourDigits`       | `String?`      | Matching only, never displayed             |
| `statementFetchDay`    | `Int?`         | Drives automatic statement checks          |

**Deletion:** deleting an account is routed through `safelyDelete(account:context:)` (`Panam/Models/Account+SafeDelete.swift`), which also cleans dependent records. **Verified** call site in `AccountsView`.

### 3.2 `Transaction`

**File:** `Panam/Models/Transaction.swift`

| Field                               | Type                | Notes                                          |
| ----------------------------------- | ------------------- | ---------------------------------------------- |
| `backupID`                          | `UUID`              |                                                |
| `amount`                            | `Double`            | Full amount; for splits this is the total paid |
| `date`                              | `Date`              |                                                |
| `note`                              | `String`            |                                                |
| `type`                              | `TransactionType`   | 9 cases                                        |
| `merchantName`                      | `String?`           |                                                |
| `account`                           | `Account?`          | Source account; nil for “someone else paid”    |
| `toAccount`                         | `Account?`          | Transfer destination                           |
| `category`                          | `Category?`         |                                                |
| `paymentMethod`                     | `PaymentMethod?`    | Primary method                                 |
| `paymentMethodsRaw`                 | `String`            | Newline-separated additional methods           |
| `additionalPaymentMethodDetailsRaw` | `String`            | JSON `[AdditionalPaymentMethod]`               |
| `upiApp`                            | `String?`           |                                                |
| `paidByPerson`                      | `Person?`           | “Someone else paid”                            |
| `isSplit`                           | `Bool`              |                                                |
| `myPortionAmount`                   | `Double?`           | User’s share when split                        |
| `isLendingRepayment`                | `Bool`              | Excluded from flow                             |
| `isCardPaymentSettlement`           | `Bool`              | Excluded from flow                             |
| `refundedTransaction`               | `Transaction?`      | Self-relation to original expense              |
| `splitAllocations`                  | `[SplitAllocation]` | Cascade delete                                 |

**Computed properties**

- `effectiveAmount`: `isSplit ? (myPortionAmount ?? amount) : amount` (`Transaction.swift:104-107`)
- `isExcludedFromFlow`: `type.isExcludedFromFlow || isLendingRepayment || isCardPaymentSettlement` (`Transaction.swift:109-113`)
- `paymentMethods`: decoded list; falls back to `paymentMethod` (`Transaction.swift:76-97`)

**Enums**

| Enum              | Cases                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| `TransactionType` | `income`, `expense`, `selfTransfer`, `refund`, `cashWithdrawal`, `interest`, `dividend`, `taxAndFee`, `adjustment` |
| `PaymentMethod`   | `cash`, `upi`, `card`, `netBanking`, `wallet`, `other`                                                             |

**Type predicates** (`Transaction.swift:131-170`)

- `isIncomeLike`: `income`, `interest`, `dividend`, `refund`
- `isExpenseLike`: `expense`, `taxAndFee`
- `isTransferLike`: `selfTransfer`, `cashWithdrawal`
- `isExcludedFromFlow`: transfers + `adjustment`

### 3.3 `Category`

**File:** `Panam/Models/Category.swift`

| Field        | Type      | Notes                                                   |
| ------------ | --------- | ------------------------------------------------------- |
| `backupID`   | `UUID`    |                                                         |
| `name`       | `String`  |                                                         |
| `icon`       | `String`  | SF Symbol name                                          |
| `isPreset`   | `Bool`    | Seeded on first launch                                  |
| `groupName`  | `String?` | Display-only grouping                                   |
| `colorIndex` | `Int`     | `-1` sentinel; assigned once by `CategoryColorAssigner` |

**Seeded presets (21):** Meal, Snacks, Cafe Hop, Utility Bill, Insurance, Investment, Fuel, Family, Vehicle, Donation, Gadgets, Dress, Gym, Medical, Self Transfer, Lent Money, Accessories, Movie, Subscription, Travel, Credit Card Bill. (`Panam/Models/CategorySeeder.swift:5-22`)

**No cascade rules:** deleting a category nullifies `Transaction.category` and `RecurringPayment.category`; the UI warns if in use. (`CategoriesView.swift:76-125`)

### 3.4 `Person`

**File:** `Panam/Models/Person.swift`

| Field       | Type             | Notes          |
| ----------- | ---------------- | -------------- |
| `backupID`  | `UUID`           |                |
| `name`      | `String`         |                |
| `createdAt` | `Date`           |                |
| `entries`   | `[LendingEntry]` | Cascade delete |

**Computed:** `netBalance = Σ(kind.ledgerSign × amount)`; positive means **they owe you**. (`Person.swift:21-24`)

### 3.5 `LendingEntry`

**File:** `Panam/Models/LendingEntry.swift`

| Field               | Type           | Notes                                                    |
| ------------------- | -------------- | -------------------------------------------------------- |
| `backupID`          | `UUID`         |                                                          |
| `amount`            | `Double`       |                                                          |
| `date`              | `Date`         |                                                          |
| `note`              | `String`       |                                                          |
| `kind`              | `LendingKind`  | `lent`, `repaymentReceived`, `borrowed`, `repaymentMade` |
| `person`            | `Person?`      |                                                          |
| `linkedTransaction` | `Transaction?` | Money movement in an account                             |
| `sourceTransaction` | `Transaction?` | Set when auto-created from a split                       |

**Ledger signs** (`LendingEntry.swift:50-57`): `lent` +1, `repaymentMade` +1, `repaymentReceived` −1, `borrowed` −1.

**Transaction type mapping** (`LendingEntry.swift:60-65`): `lent`/`repaymentMade` → `.expense`; `repaymentReceived`/`borrowed` → `.income`.

### 3.6 `SplitAllocation`

**File:** `Panam/Models/SplitAllocation.swift`

| Field          | Type            | Notes                                     |
| -------------- | --------------- | ----------------------------------------- |
| `backupID`     | `UUID`          |                                           |
| `amount`       | `Double`        | Person’s share                            |
| `person`       | `Person?`       |                                           |
| `transaction`  | `Transaction?`  | Inverse of `Transaction.splitAllocations` |
| `lendingEntry` | `LendingEntry?` | Cascade-deleted with allocation           |

### 3.7 `RecurringPayment`

**File:** `Panam/Models/RecurringPayment.swift`

| Field            | Type                    | Notes                                                   |
| ---------------- | ----------------------- | ------------------------------------------------------- |
| `backupID`       | `UUID`                  |                                                         |
| `name`           | `String`                |                                                         |
| `expectedAmount` | `Double`                |                                                         |
| `cadence`        | `Cadence`               | `daily`, `monthly`, `quarterly`, `halfYearly`, `yearly` |
| `startDate`      | `Date`                  |                                                         |
| `category`       | `Category?`             |                                                         |
| `account`        | `Account?`              |                                                         |
| `isSubscription` | `Bool`                  |                                                         |
| `isNecessary`    | `Bool?`                 | Only meaningful for subscriptions                       |
| `isActive`       | `Bool`                  | `false` = cancelled/ended                               |
| `autopayEnabled` | `Bool`                  |                                                         |
| `isIncome`       | `Bool`                  | Expected incoming money                                 |
| `cancelledDate`  | `Date?`                 |                                                         |
| `isPaused`       | `Bool`                  | Temporary stop; distinct from cancelled                 |
| `pausedDate`     | `Date?`                 |                                                         |
| `person`         | `Person?`               | Reference only, not a ledger entry                      |
| `occurrences`    | `[RecurringOccurrence]` | Cascade delete                                          |

**Cadence rule:** `reminderEligible` is `false` for `.daily` (`RecurringPayment.swift:58-61`).

### 3.8 `RecurringOccurrence`

**File:** `Panam/Models/RecurringOccurrence.swift`

| Field               | Type                | Notes                    |
| ------------------- | ------------------- | ------------------------ |
| `backupID`          | `UUID`              |                          |
| `dueDate`           | `Date`              |                          |
| `expectedAmount`    | `Double`            | Snapshot at generation   |
| `actualAmount`      | `Double?`           | Set on payment           |
| `isPaid`            | `Bool`              |                          |
| `paidDate`          | `Date?`             |                          |
| `isBounced`         | `Bool`              |                          |
| `bouncedDate`       | `Date?`             |                          |
| `linkedTransaction` | `Transaction?`      | Created when marked paid |
| `parent`            | `RecurringPayment?` |                          |

### 3.9 `Investment`

**File:** `Panam/Models/Investment.swift`

| Field               | Type                     | Notes                          |
| ------------------- | ------------------------ | ------------------------------ |
| `backupID`          | `UUID`                   |                                |
| `instrumentType`    | `InstrumentType`         | 9 types                        |
| `name`              | `String`                 |                                |
| `amount`            | `Double`                 | Lumpsum amount                 |
| `date`              | `Date`                   |                                |
| `note`              | `String`                 |                                |
| `account`           | `Account?`               |                                |
| `linkedTransaction` | `Transaction?`           |                                |
| `isRecurring`       | `Bool`                   | SIP-style                      |
| `isActive`          | `Bool`                   |                                |
| `isPaused`          | `Bool`                   |                                |
| `pausedDate`        | `Date?`                  |                                |
| `cadence`           | `Cadence?`               | Required when recurring        |
| `autopayEnabled`    | `Bool`                   |                                |
| `priorAmount`       | `Double`                 | Invested before tracking began |
| `currentValue`      | `Double?`                | Last confirmed valuation       |
| `lastValuationDate` | `Date?`                  |                                |
| `upstoxHoldingName` | `String?`                | Remembered demat match name    |
| `occurrences`       | `[InvestmentOccurrence]` | Cascade delete                 |

**Computed**

- `totalContributed = Σ(contributed occurrences’ actual ?? expected)`
- `investedValue = isRecurring ? priorAmount + totalContributed : amount` (`Investment.swift:71-83`)

**Instrument types:** `mutualFund`, `stock`, `epf`, `gold`, `silver`, `chitFund`, `recurringDeposit`, `platinum`, `other`.

### 3.10 `InvestmentOccurrence`

**File:** `Panam/Models/InvestmentOccurrence.swift`

| Field               | Type           | Notes |
| ------------------- | -------------- | ----- |
| `backupID`          | `UUID`         |       |
| `dueDate`           | `Date`         |       |
| `expectedAmount`    | `Double`       |       |
| `actualAmount`      | `Double?`      |       |
| `isContributed`     | `Bool`         |       |
| `contributedDate`   | `Date?`        |       |
| `isBounced`         | `Bool`         |       |
| `bouncedDate`       | `Date?`        |       |
| `isPaused`          | `Bool`         |       |
| `pausedDate`        | `Date?`        |       |
| `linkedTransaction` | `Transaction?` |       |
| `parent`            | `Investment?`  |       |

**Behavior:** `markContributed` creates an `.expense` transaction against the parent’s account using the preset `"Investment"` category and applies the balance change. (`InvestmentOccurrence.swift:35-72`)

### 3.11 `CreditCardEMI`

**File:** `Panam/Models/CreditCardEMI.swift`

| Field             | Type               | Notes           |
| ----------------- | ------------------ | --------------- |
| `backupID`        | `UUID`             |                 |
| `name`            | `String`           |                 |
| `account`         | `Account?`         | The credit card |
| `principalAmount` | `Double`           | Informational   |
| `monthlyAmount`   | `Double`           |                 |
| `tenureMonths`    | `Int`              |                 |
| `startDate`       | `Date`             |                 |
| `isActive`        | `Bool`             |                 |
| `installments`    | `[EMIInstallment]` | Cascade delete  |

**Computed:** `paidCount`, `remainingAmount = (tenure − paid) × monthly`.

### 3.12 `EMIInstallment`

**File:** `Panam/Models/EMIInstallment.swift`

`backupID`, `installmentNumber`, `dueDate`, `amount`, `isPaid`, `paidDate`, `linkedTransaction`, `parent: CreditCardEMI?`.

### 3.13 `Loan`

**File:** `Panam/Models/Loan.swift`

`backupID`, `name`, `principalAmount`, `interestRate: Double?`, `emiAmount`, `tenureMonths`, `startDate`, `account: Account?`, `isActive`, `installments: [LoanInstallment]`.

**Computed:** `paidCount`, `remainingAmount`.

### 3.14 `LoanInstallment`

**File:** `Panam/Models/LoanInstallment.swift`

`backupID`, `installmentNumber`, `dueDate`, `amount`, `isPaid`, `paidDate`, `linkedTransaction`, `parent: Loan?`.

### 3.15 `CardPayment`

**File:** `Panam/Models/CardPayment.swift`

| Field                 | Type              | Notes                               |
| --------------------- | ----------------- | ----------------------------------- |
| `backupID`            | `UUID`            |                                     |
| `type`                | `CardPaymentType` | `billPayment`, `cashAdvance`        |
| `amount`              | `Double`          |                                     |
| `feeAmount`           | `Double?`         | Cash-advance fee                    |
| `extraUnloggedAmount` | `Double`          | Bill payment over tracked purchases |
| `extraAmountCategory` | `Category?`       |                                     |
| `date`                | `Date`            |                                     |
| `note`                | `String`          |                                     |
| `card`                | `Account?`        |                                     |
| `sourceAccount`       | `Account?`        |                                     |
| `cardTransaction`     | `Transaction?`    |                                     |
| `sourceTransaction`   | `Transaction?`    | Settlement leg                      |
| `feeTransaction`      | `Transaction?`    | Fee/extra leg                       |

**Business behavior:** `record(context:)` creates the settlement transaction and optional fee/extra transaction, mutates card balance directly, and syncs a `MoneyEvent`. (`CardPayment.swift:70-140`)

### 3.16 `MoneyEvent`

**File:** `Panam/Models/MoneyEvent.swift`

| Field                     | Type             | Notes                                    |
| ------------------------- | ---------------- | ---------------------------------------- |
| `type`                    | `MoneyEventType` | 19 cases, broader than `TransactionType` |
| `amount`                  | `Double`         |                                          |
| `date`                    | `Date`           |                                          |
| `note`                    | `String`         |                                          |
| `account`                 | `Account?`       |                                          |
| `toAccount`               | `Account?`       |                                          |
| `category`                | `Category?`      |                                          |
| `merchant`                | `String?`        |                                          |
| `person`                  | `Person?`        |                                          |
| `paymentMethod`           | `PaymentMethod?` |                                          |
| `upiApp`                  | `String?`        |                                          |
| `isSplit`                 | `Bool`           |                                          |
| `myPortionAmount`         | `Double?`        |                                          |
| `legacyRecordDescription` | `String?`        | Migration traceability                   |
| `sourceTransaction`       | `Transaction?`   | Back-reference                           |

**Important:** `MoneyEvent` is a **derived read-mirror**, not the source of truth. It is regenerated from source records by `MoneyEventSync` and `MoneyEventMigration`. It is deliberately excluded from Drive backup. (`DriveBackupManager.swift:36-48`; `MoneyEventMigration.swift`)

**`MoneyEventType` cases:** `expense`, `income`, `creditCardPurchase`, `creditCardPayment`, `emi`, `subscription`, `insurancePremium`, `investment`, `lending`, `borrowing`, `splitExpense`, `transfer`, `refund`, `cashWithdrawal`, `interest`, `dividend`, `loan`, `adjustment`, `taxAndFee`.

---

## 4. Relationship and delete rules

| Parent             | Child                  | Rule    | Source                         |
| ------------------ | ---------------------- | ------- | ------------------------------ |
| `Transaction`      | `SplitAllocation`      | cascade | `Transaction.swift:53-54`      |
| `SplitAllocation`  | `LendingEntry`         | cascade | `SplitAllocation.swift:14-15`  |
| `Person`           | `LendingEntry`         | cascade | `Person.swift:10-11`           |
| `RecurringPayment` | `RecurringOccurrence`  | cascade | `RecurringPayment.swift:38-39` |
| `Investment`       | `InvestmentOccurrence` | cascade | `Investment.swift:50-51`       |
| `CreditCardEMI`    | `EMIInstallment`       | cascade | `CreditCardEMI.swift:17-18`    |
| `Loan`             | `LoanInstallment`      | cascade | `Loan.swift:16-17`             |

**All other relationships are optional/nullify.** Examples: `Transaction.account`, `Transaction.category`, `LendingEntry.person`, `CardPayment.card`, `MoneyEvent.account`.

**Observed risk:** Several comments describe prior crashes caused by dangling SwiftData references and cross-context invalidation. The app mitigates this with:

- one shared `ModelContainer` (`SharedModelContainer.swift`),
- object-by-object deletes instead of batch deletes (`DriveBackupManager.swift:915-940`),
- orphan-cleanup passes at startup (`*OrphanCleanup.swift`),
- `safelyDelete(account:)`.

These are **verified workarounds**, not evidence that the underlying model is simple to port.

---

## 5. Semantic conventions that are easy to get wrong

### 5.1 Account balance sign

| Account type             | Positive balance means                              | Verified source                                 |
| ------------------------ | --------------------------------------------------- | ----------------------------------------------- |
| `bank`, `cash`, `wallet` | Money you have                                      | `Account.applyTransaction`, dashboard net worth |
| `creditCard`             | Amount **owed** (outstanding), not available credit | `CreditCardDetailView`, `NetWorthTool` comment  |

**Consequence:** aggregations must not sum all balances blindly. The app filters card accounts out of net worth and shows card outstanding separately. (`DetailedDashboardView.swift:515-552`, `FinanceTools.swift` NetWorthTool)

### 5.2 `effectiveAmount` vs `amount`

- Account balances move by full `amount`.
- Personal spend/income aggregations use `effectiveAmount`, so a split only counts the user’s share.
- Verified in `Transaction.effectiveAmount` and `FinanceTools.SpendSummaryTool`.

### 5.3 Excluded-from-flow set

Transactions are excluded from income/expense aggregations when:

- type is `selfTransfer`, `cashWithdrawal`, or `adjustment`, or
- `isLendingRepayment == true`, or
- `isCardPaymentSettlement == true`.

Verified in `Transaction.isExcludedFromFlow`.

### 5.4 `MoneyEvent` is not authoritative

Any web migration must decide whether to keep a derived event table or query source entities directly. The iOS app uses `MoneyEvent` for search and some monthly aggregations, while other screens query `Transaction` directly. **This dual-path aggregation is a migration risk** — see `07-migration-gaps.md`.

---

## 6. Backup representation

`DriveBackupManager` defines `Codable` mirror structs for **15** model types (all except `MoneyEvent`) plus a `SettingsBackup` for four UserDefaults lists.

**Verified payload fields** (`Panam/Models/DriveBackupManager.swift:70-115`):

`version`, `exportedAt`, `accounts`, `categories`, `transactions`, `people`, `recurringPayments`, `recurringOccurrences`, `investments`, `investmentOccurrences`, `lendingEntries`, `creditCardEMIs`, `emiInstallments`, `cardPayments`, `splitAllocations`, `loans`, `loanInstallments`, `settings?`.

**Not in the backup payload (verified):**

- `Category.colorIndex`
- `Account.statementFetchDay`
- `RecurringPayment.isPaused` / `pausedDate`
- `Investment.currentValue` / `lastValuationDate` / `upstoxHoldingName`
- `Transaction.paymentMethodsRaw` / `additionalPaymentMethodDetailsRaw`
- `RecurringOccurrence.isBounced` / `bouncedDate`
- `MoneyEvent` (intentionally rebuilt)

**Note:** the `CreditCardEMI`, `EMIInstallment`, `Loan`, `LoanInstallment`, `CardPayment`, and `SplitAllocation` mirrors are complete relative to their model fields; the omission list above is specific to the types named.

**Assumption:** the omissions above appear unintentional in places. For example, `AccountBackup` includes `lastFourDigits` but not `statementFetchDay`; `RecurringPaymentBackup` includes `cancelledDate` but not `isPaused`. This is stated as an observed asymmetry, not confirmed product intent.

---

## 7. Schema-migration artifacts

| Artifact                               | What it does                                                                                                    | Source                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `backupID`                             | Stable cross-record UUID for backup/restore                                                                     | all models                               |
| `BackupIDBackfill`                     | Reassigns unique `backupID`s after a SwiftData lightweight-migration bug made all rows of a type share one UUID | `Panam/Models/BackupIDBackfill.swift`    |
| `MoneyEventMigration`                  | Builds `MoneyEvent` rows from existing records                                                                  | `Panam/Models/MoneyEventMigration.swift` |
| `runSourceTransactionBackfillIfNeeded` | Links daily-cadence occurrences’ events to their transactions                                                   | same                                     |
| `runInvestmentSourceBackfillIfNeeded`  | Links all investment events to transactions                                                                     | same                                     |
| `AuthModeBackfill`                     | Carries legacy `hasCompletedGoogleLogin` Keychain flag into `authMode`                                          | `Panam/Models/AuthModeBackfill.swift`    |
| `CategorySeeder`                       | Seeds 21 presets only when category count is 0                                                                  | `Panam/Models/CategorySeeder.swift`      |
| Orphan cleanups                        | Repair dangling references for transactions, accounts, people, lending entries                                  | `Panam/Models/*OrphanCleanup.swift`      |

**Verified migration lesson in comments:** SwiftData evaluates a new property’s default expression **once per entity, not per row**, which is why `backupID` had to be backfilled and why `colorIndex` defaults to `-1` instead of a random value. (`BackupIDBackfill.swift:3-12`; `Category.swift:16-25`)

---

## 8. Known model-level gaps / unknowns

| Item                          | Status                 | Notes                                                                                                                                                               |
| ----------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Insurance                     | **Missing as a model** | README mentions insurance, UI has an `insurancePremium` event type and an “Insurance” preset category, but there is no insurance policy/entity or dedicated screen. |
| User / household              | **Missing**            | All data is local to one device. There is no `User` model, no household sharing, and no server-side identity beyond Google OAuth.                                   |
| Currency                      | **Hardcoded INR**      | Formatting uses `.currency(code: "INR")` and `en_IN` locale throughout. No currency field on any model.                                                             |
| Multi-user / sync             | **Missing**            | No CloudKit, no server sync, no conflict resolution. Drive backup is a single JSON snapshot.                                                                        |
| Audit trail                   | **Partial**            | `backupID` and `createdAt` exist on some models; no `updatedAt`, no change log.                                                                                     |
| Soft delete                   | **Missing**            | Deletes are destructive; orphan cleanups repair references afterward.                                                                                               |
| `CardPayment.cardTransaction` | **Never assigned**     | Field exists but `record(context:)` sets `sourceTransaction` and `feeTransaction`, not `cardTransaction`. Verified in `CardPayment.swift`.                          |
| `MoneyEvent` uniqueness       | **Not enforced**       | No unique constraint; duplicate events are possible if sync is called twice.                                                                                        |
| Tests                         | **None found**         | No test target or test files in the repository.                                                                                                                     |

---

## 9. Migration-relevant conclusions

1. **The schema is denormalized by design into many small entities.** A web port should preserve the distinction between source records (`Transaction`, `RecurringOccurrence`, etc.) and the derived search/mirror layer (`MoneyEvent`), or explicitly collapse them with a documented replacement.
2. **Sign conventions and exclusion flags are business-critical.** They are not documented in a schema; they live in Swift computed properties and must be reimplemented exactly.
3. **Backup is lossy for several fields.** Any migration that treats Drive backup JSON as the export format will lose the fields listed in §6.
4. **There is no formal schema-versioning strategy.** A web migration needs an explicit versioned schema and migration plan rather than relying on SwiftData lightweight migration behavior.
5. **`backupID` is the only stable cross-record key.** It should be preserved or deliberately replaced with a new stable ID scheme during migration.

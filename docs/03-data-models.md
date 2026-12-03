# 03 — Data Models

**Status:** active reference for the Panam Web data layer.
**Web persistence:** Dexie / IndexedDB — see `09-web-architecture.md` §6 for the shipped schema.
**Canonical model source:** `src/domain/models/entities.ts` (entity types) and `src/domain/models/enums.ts` (enums).
**Historical origin:** the semantic contracts in this document were first verified against the original
app; the full original audit (including original field names and provenance) is preserved in
`docs/archive/03-data-models.md`. Original-app naming is used below only to describe backup
compatibility; it is not a dependency of this project.

> Everything in this document is **verified** from the shipped source unless marked **Assumption** or **Unknown**.

---

## 1. Storage model at a glance

| Concern               | Implementation                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Store                 | Dexie `PanamDatabase` over IndexedDB; one database per browser profile (`src/data/db/schema.ts`)                                                              |
| Cross-record identity | Every entity carries a stable `id` (UUID v4 string) assigned at creation; `id` equals the original `backupID` on import                                       |
| Money                 | Integer paise (`Paise`); no floating-point money anywhere in the domain (D-02 in `08-decisions.md`)                                                           |
| Dates                 | `occurredAt` epoch-ms instant plus `localDate` `YYYY-MM-DD` in `Asia/Kolkata` (D-03)                                                                          |
| Relationships         | Flat `*Id` references (no object graph); no database foreign keys — cascades are implemented by repositories                                                  |
| Derived read model    | `events` table mirrors transaction-like records for search/aggregation; rebuildable; never authoritative; not part of backup                                  |
| Schema versioning     | Explicit `SCHEMA_VERSIONS` + `.upgrade()` steps in `src/data/db/migrations.ts`; `meta.schemaVersion` mirrors `db.verno`; `meta` row tracks applied migrations |

**Naming mapping (original app → Panam Web):** `backupID` → `id`; money `Double` rupees → integer `*Minor` paise;
relationships → `*Id`; `UserDefaults` keys → `settings` row; `Keychain` → encrypted `secrets` table.
Legacy backup import/export mapping is in `09-web-architecture.md` §14.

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

**Legend:** `──<` = one-to-many; arrows above are conceptual. In Panam Web, "many" sides are flat `*Id` lists or derived queries; there are no object-graph inverses.

---

## 3. Entity reference

### 3.1 `Account`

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

**Deletion:** deleting an account is routed through `safelyDelete(account:context:)`, which also cleans dependent records. **Verified** call site in `AccountsView`.

### 3.2 `Transaction`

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

- `effectiveAmount`: `isSplit ? (myPortionAmount ?? amount) : amount`
- `isExcludedFromFlow`: `type.isExcludedFromFlow || isLendingRepayment || isCardPaymentSettlement`
- `paymentMethods`: decoded list; falls back to `paymentMethod`

**Enums**

| Enum              | Cases                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| `TransactionType` | `income`, `expense`, `selfTransfer`, `refund`, `cashWithdrawal`, `interest`, `dividend`, `taxAndFee`, `adjustment` |
| `PaymentMethod`   | `cash`, `upi`, `card`, `netBanking`, `wallet`, `other`                                                             |

**Type predicates**

- `isIncomeLike`: `income`, `interest`, `dividend`, `refund`
- `isExpenseLike`: `expense`, `taxAndFee`
- `isTransferLike`: `selfTransfer`, `cashWithdrawal`
- `isExcludedFromFlow`: transfers + `adjustment`

### 3.3 `Category`

| Field        | Type      | Notes                                                   |
| ------------ | --------- | ------------------------------------------------------- |
| `backupID`   | `UUID`    |                                                         |
| `name`       | `String`  |                                                         |
| `icon`       | `String`  | SF Symbol name                                          |
| `isPreset`   | `Bool`    | Seeded on first launch                                  |
| `groupName`  | `String?` | Display-only grouping                                   |
| `colorIndex` | `Int`     | `-1` sentinel; assigned once by `CategoryColorAssigner` |

**Original app seeded presets (21):** Meal, Snacks, Cafe Hop, Utility Bill, Insurance, Investment, Fuel, Family, Vehicle, Donation, Gadgets, Dress, Gym, Medical, Self Transfer, Lent Money, Accessories, Movie, Subscription, Travel, Credit Card Bill. **Panam Web currently preserves `isPreset`/`colorIndex` but does not seed these categories in `openDatabase`; `CategorySeeder` parity is not implemented.** See `13-functional-feature-checklist.md`.

**No cascade rules:** deleting a category nullifies `Transaction.category` and `RecurringPayment.category`; the UI warns if in use.

### 3.4 `Person`

| Field       | Type             | Notes          |
| ----------- | ---------------- | -------------- |
| `backupID`  | `UUID`           |                |
| `name`      | `String`         |                |
| `createdAt` | `Date`           |                |
| `entries`   | `[LendingEntry]` | Cascade delete |

**Computed:** `netBalance = Σ(kind.ledgerSign × amount)`; positive means **they owe you**.

### 3.5 `LendingEntry`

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

**Ledger signs**: `lent` +1, `repaymentMade` +1, `repaymentReceived` −1, `borrowed` −1.

**Transaction type mapping**: `lent`/`repaymentMade` → `.expense`; `repaymentReceived`/`borrowed` → `.income`.

### 3.6 `SplitAllocation`

| Field          | Type            | Notes                                     |
| -------------- | --------------- | ----------------------------------------- |
| `backupID`     | `UUID`          |                                           |
| `amount`       | `Double`        | Person’s share                            |
| `person`       | `Person?`       |                                           |
| `transaction`  | `Transaction?`  | Inverse of `Transaction.splitAllocations` |
| `lendingEntry` | `LendingEntry?` | Cascade-deleted with allocation           |

### 3.7 `RecurringPayment`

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

**Cadence rule:** `reminderEligible` is `false` for `.daily`.

### 3.8 `RecurringOccurrence`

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
- `investedValue = isRecurring ? priorAmount + totalContributed : amount`

**Instrument types:** `mutualFund`, `stock`, `epf`, `gold`, `silver`, `chitFund`, `recurringDeposit`, `platinum`, `other`.

### 3.10 `InvestmentOccurrence`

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

**Behavior:** `markContributed` creates an `.expense` transaction against the parent’s account using the preset `"Investment"` category and applies the balance change.

### 3.11 `CreditCardEMI`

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

`backupID`, `installmentNumber`, `dueDate`, `amount`, `isPaid`, `paidDate`, `linkedTransaction`, `parent: CreditCardEMI?`.

### 3.13 `Loan`

`backupID`, `name`, `principalAmount`, `interestRate: Double?`, `emiAmount`, `tenureMonths`, `startDate`, `account: Account?`, `isActive`, `installments: [LoanInstallment]`.

**Computed:** `paidCount`, `remainingAmount`.

### 3.14 `LoanInstallment`

`backupID`, `installmentNumber`, `dueDate`, `amount`, `isPaid`, `paidDate`, `linkedTransaction`, `parent: Loan?`.

### 3.15 `CardPayment`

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

**Business behavior:** `record(context:)` creates the settlement transaction and optional fee/extra transaction, mutates card balance directly, and syncs a `MoneyEvent`.

### 3.16 `MoneyEvent`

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

**Important:** `MoneyEvent` is a **derived read-mirror**, not the source of truth. It is regenerated from source records by `MoneyEventSync` and `MoneyEventMigration`. It is deliberately excluded from Drive backup.

**`MoneyEventType` cases:** `expense`, `income`, `creditCardPurchase`, `creditCardPayment`, `emi`, `subscription`, `insurancePremium`, `investment`, `lending`, `borrowing`, `splitExpense`, `transfer`, `refund`, `cashWithdrawal`, `interest`, `dividend`, `loan`, `adjustment`, `taxAndFee`.

---

## 4. Relationship and delete rules

| Parent             | Child                  | Rule    | Implementation                    |
| ------------------ | ---------------------- | ------- | --------------------------------- |
| `Transaction`      | `SplitAllocation`      | cascade | repository, one Dexie transaction |
| `SplitAllocation`  | `LendingEntry`         | cascade | repository, one Dexie transaction |
| `Person`           | `LendingEntry`         | cascade | repository, one Dexie transaction |
| `RecurringPayment` | `RecurringOccurrence`  | cascade | repository, one Dexie transaction |
| `Investment`       | `InvestmentOccurrence` | cascade | repository, one Dexie transaction |
| `CreditCardEMI`    | `EMIInstallment`       | cascade | repository, one Dexie transaction |
| `Loan`             | `LoanInstallment`      | cascade | repository, one Dexie transaction |

**All other relationships are optional/nullify.** Examples: `Transaction.accountId`, `Transaction.categoryId`, `LendingEntry.personId`, `CardPayment.cardId`, `MoneyEvent.accountId`.

**Known defect (preserved from the original app; carried into `07-risks-and-issues.md` G-10/G-29):** historical data shows dangling references after deletes. The original app mitigated with orphan-cleanup passes, object-by-object deletes and safe-delete sequences; Panam Web implements equivalent cascade semantics transactionally in `src/data/repositories/`, plus integrity scans on `/health` (`src/data/repositories/integrity.ts`). No dangling references may be assumed away; the rebuild-events and orphan-scan recovery tools exist because drift is possible; no silent repair.

---

## 5. Semantic conventions that are easy to get wrong

### 5.1 Account balance sign

| Account type             | Positive balance means                              | Verified source                                                                        |
| ------------------------ | --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `bank`, `cash`, `wallet` | Money you have                                      | `src/domain/services/balance.ts`, net-worth aggregation                                |
| `creditCard`             | Amount **owed** (outstanding), not available credit | `src/domain/services/balance.ts`, `src/domain/services/card.ts`, net-worth aggregation |

**Consequence:** aggregations must not sum all balances blindly. The app filters card accounts out of net worth and shows card outstanding separately.

### 5.2 `effectiveAmount` vs `amount`

- Account balances move by full `amount`.
- Personal spend/income aggregations use `effectiveAmount`, so a split only counts the user’s share.
- Implemented as `effectiveAmount()` in `src/domain/services/aggregation.ts`; used by `src/domain/services/`.

### 5.3 Excluded-from-flow set

Transactions are excluded from income/expense aggregations when:

- type is `selfTransfer`, `cashWithdrawal`, or `adjustment`, or
- `isLendingRepayment == true`, or
- `isCardPaymentSettlement == true`.

Implemented as `isExcludedFromFlow()` in `src/domain/models/enums.ts`.

### 5.4 `MoneyEvent` is not authoritative

Panam Web keeps a derived `events` table (`src/domain/events/projector.ts`); source entities are authoritative
(D-01 in `08-decisions.md`). The original app had **dual aggregation paths** (some screens read `Transaction`,
others `MoneyEvent`) — a known defect carried forward as a risk in `07-risks-and-issues.md` G-10. In Panam Web,
no screen may compute totals from `events` when the authoritative entity can answer, and `events` can always be
rebuilt (`rebuildEvents()`; `/health`).

---

## 6. Backup representation

Backup codecs live in `src/data/backup/`; field-level detail is in `09-web-architecture.md` §14. Two formats:

**v2 (default export, `src/data/backup/v2.ts`):** strict, full-fidelity, deterministic JSON.
All **15** entity types (all except the derived `events`) + complete `settings`, `schemaVersion`, `deviceId`,
integer paise, `id` (not `backupID`), `localDate`. Nothing is silently dropped; unknown keys are rejected;
dangling references reject the file before anything is written. `events` is never exported; it is rebuilt on import.

**v1 (legacy import + v1-compatible export, `src/data/backup/v1-codec.ts`, `v1-export.ts`):**
the **legacy backup compatibility** format shared with existing exports. `version`, `exportedAt`, `accounts`,
`categories`, `transactions`, `people`, `recurringPayments`, `recurringOccurrences`, `investments`,
`investmentOccurrences`, `lendingEntries`, `creditCardEMIs`, `emiInstallments`, `cardPayments`,
`splitAllocations`, `loans`, `loanInstallments`, `settings?`; money as rupees; ISO-8601 instants; `backupID`.
Import is permissive on shape, strict on values; missing fields receive **documented defaults**
(`09-web-architecture.md` §14.1); a full report lists every defaulted field; `events` is rebuilt.
No new dependency on any original-app runtime or source tree is introduced: v1 compatibility is purely a
JSON format contract. Legacy fixtures: `src/data/backup/fixtures/backup-v1-full.json`,
`src/data/backup/fixtures/backup-v1-minimal.json`.

**Known lossy fields in v1 (preserved defect, `07-risks-and-issues.md` G-07):** `Category.colorIndex`,
`Account.statementFetchDay`, `RecurringPayment.isPaused`/`pausedDate`, `Investment.currentValue`/
`lastValuationDate`/`upstoxHoldingName`, `Transaction.paymentMethodsRaw`/`additionalPaymentMethodDetailsRaw`,
`RecurringOccurrence.isBounced`/`bouncedDate`, `MoneyEvent`, and most settings are **not** carried by v1;
import applies the documented defaults listed above. **v2 carries them all.** The asymmetry appears
unintentional in the original app; it is preserved for legacy compatibility, and v2 is the recommended
full-fidelity format.

---

## 7. Schema-migration artifacts

| Artifact                         | What it does                                                                                       | Source                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `id`                             | Stable cross-record UUID for backup/restore                                                        | all entities                                                                     |
| `SCHEMA_VERSIONS` + `.upgrade()` | Ordered, pure, tested Dexie migration steps                                                        | `src/data/db/migrations.ts`, `src/data/db/schema.ts`                             |
| `meta.schemaVersion`             | Mirrors `db.verno` for the backup codec                                                            | `meta` table                                                                     |
| `rebuildEvents()`                | Rebuilds the `events` projection from source entities; idempotent                                  | `src/data/repositories/events.ts`, `src/domain/events/projector.ts`              |
| Orphan scan                      | Report dangling references read-only; no silent repair; **`repairOrphans` NOT implemented**        | `src/data/repositories/integrity.ts`, `/health`                                  |
| Category preset seeding          | Original app seeds 21 presets when count=0; **Panam Web currently does not seed**; known conflict  | `src/data/repositories/categories.ts`, `docs/13-functional-feature-checklist.md` |
| Restore                          | Parse-first → one all-store `rw` clear/import/rebuild/verify + abort; no rollback currently (D-07) | `src/data/backup/restore.ts`                                                     |

**Historical migration lesson (preserved):** schema defaults are evaluated **once per entity, not per row**
(observed on the original store); Panam Web always assigns `id`/`colorIndex` explicitly at creation and backfills
inside tested `.upgrade()` steps rather than relying on engine defaults. The original app needed a
`BackupIDBackfill` repair because of a lightweight-migration bug; Panam Web starts with explicit versioned
migrations and integrity tests (`src/data/db/migrations.test.ts`, `src/data/repositories/integrity.test.ts`).

---

## 8. Known model-level gaps / unknowns

| Item                            | Status                                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Insurance                       | **Missing as a model**                   | An `insurancePremium` event type and an “Insurance” preset category exist, but there is no insurance policy/entity or dedicated screen. D-26: insurance out of v1 scope.                                                                                                                                                                                                                                                             |
| User / household                | **Missing**                              | All data is local to one device/browser profile. No `User` model, no household sharing, no server-side identity; Google sign-in is integration-only, not app identity (D-04).                                                                                                                                                                                                                                                        |
| Currency                        | **Hardcoded INR**                        | Formatting uses `Intl` `currency: "INR"`, `en-IN` locale. No currency field on any model.                                                                                                                                                                                                                                                                                                                                            |
| Multi-user / sync               | **Missing**                              | No server sync, no conflict resolution. Schema is sync-ready (`updatedAt`, `deviceId`, `deletedAt`, `syncLog`) but sync is not implemented (D-24).                                                                                                                                                                                                                                                                                   |
| Audit trail                     | **Partial**                              | `id` and `createdAt` exist; `updatedAt` is maintained; no full change log or actor field.                                                                                                                                                                                                                                                                                                                                            |
| Soft delete                     | **Schema-ready, not enforced**           | `deletedAt` exists on entities; current deletes are destructive; no automatic orphan repair; `scanOrphans` reports. Unknown-deleted references render not-found.                                                                                                                                                                                                                                                                     |
| `CardPayment.cardTransactionId` | **Original-app defect; web gap remains** | Original app never assigned `cardTransaction`. Panam Web sets `sourceTransactionId` and `feeTransactionId`; current `cardPaymentsRepository` does not assign `cardTransactionId`; X-10 is not fully verified. `cardTransactionId` handling must stay verified by tests (`src/data/repositories/cardPayments.ts`, `src/data/repositories/cascades.test.ts`, `src/data/repositories/integrity.test.ts`). See `07-risks-and-issues.md`. |
| `events` uniqueness             | **Not DB-enforced**                      | No unique constraint; duplicates are prevented by transactional rebuild; `/health` reports drift.                                                                                                                                                                                                                                                                                                                                    |
| Legacy-backup data loss         | **Known**                                | v1 cannot carry the §6 fields; import reports defaults; v2 is full fidelity.                                                                                                                                                                                                                                                                                                                                                         |

---

## 9. Conclusions for Panam Web

1. **The schema is denormalized by design into many small entities.** Preserve the distinction between source records
   (`Transaction`, `RecurringOccurrence`, etc.) and the derived `events` projection; `events` is always rebuildable (D-01).
2. **Sign conventions and exclusion flags are business-critical.** They are not inferable from a schema; the rules in
   `05-business-logic.md` and `src/domain/` must hold exactly. Integer paise (D-02) removes floating-point error.
3. **Backup v1 is lossy; v2 is not.** Anything importing legacy v1 backups must apply §14.1 defaults and surface the
   report; v2 is full fidelity (`07-risks-and-issues.md` G-07).
4. **Schema evolution is explicit.** Ordered `.upgrade()` migrations + integrity tests; no reliance on engine lightweight migration.
5. **`id` is the only stable cross-record key.** Preserved on import; `backupID` maps to `id` for legacy v1 backups.

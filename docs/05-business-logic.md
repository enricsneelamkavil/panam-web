# 05 — Business Logic

**Status:** active reference — the financial rules Panam Web implements.
**Scope:** money semantics, validation rules, generation and aggregation algorithms, matching logic, and scheduling.
**Canonical implementation:** `src/domain/` (pure, tested TypeScript). The rules below preserve the financial
semantics of the original app; where Panam Web intentionally differs, the difference is marked **Correction (D-09)**.

> **Verified** = visible in shipped source. **Assumption** = inferred from comments/naming but not proven.
> **Unknown** = cannot be determined statically. **Known defect (original app)** = observed incorrect behaviour in the
> original app that Panam Web must not reproduce; approved corrections (D-09) are recorded in `08-decisions.md`.
> The original-app audit (with original-file provenance) is preserved in `docs/archive/05-business-logic.md`;
> nothing here requires access to any source outside this repository.
>
> **Known defects and outstanding risks** carried forward are tracked in `07-risks-and-issues.md`.

---

## 1. Domain vocabulary and invariants

| Term                 | Meaning in this app                                                                                           | Source                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Flow                 | Income and expense totals, excluding transfers, adjustments, lending repayments, and card-payment settlements | `src/domain/models/enums.ts` `isExcludedFromFlow`      |
| Effective amount     | A split transaction’s user share; otherwise full amount                                                       | `src/domain/services/aggregation.ts` `effectiveAmount` |
| Net balance (person) | Positive = person owes you; negative = you owe them                                                           | `src/domain/services/lending.ts`                       |
| Invested value       | Lumpsum `amount`, or `priorAmount + contributed occurrences` for recurring                                    | `src/domain/services/investment.ts`                    |
| Current value        | Last confirmed demat valuation, not derived from contributions                                                | `src/domain/services/investment.ts`                    |
| Unpaid commitments   | Unpaid recurring + SIP + EMI + loans due before month end (D-09)                                              | `src/domain/services/dues.ts`                          |
| Safe to spend        | Liquid cash − unpaid commitments through month end                                                            | `src/domain/services/` analytics                       |
| Salary cycle         | Period starting on the configured salary day and ending one month later                                       | `src/domain/dates.ts`                                  |

### 1.1 Non-negotiable invariants

1. **Card balances are inverted.** Positive card balance = debt, not assets.
2. **Splits move the full amount on the account but count only the user’s share in spend.**
3. **Transfers never count as income or expense.**
4. **Lending repayments never count as income or expense.**
5. **Card-payment settlements never count as spend a second time.**
6. **Paid occurrences create exactly one linked `Transaction`.**
7. **Recurring/investment occurrences are generated only for active, non-paused templates.**
8. **Cancelling/pausing removes only future unpaid occurrences; history remains.**

These invariants are enforced in `src/domain/` with tests.

---

## 2. Account balance mechanics

### 2.1 Delta calculation

```
if type == adjustment: delta = signed amount
else:
    direction = isIncomeLike(type) ? +1 : -1
    bank/cash/wallet: delta = amount * direction
    creditCard:       delta = -amount * direction
```

Consequences:

| Transaction type                           | Bank/cash/wallet                  | Credit card                       |
| ------------------------------------------ | --------------------------------- | --------------------------------- |
| `income`, `interest`, `dividend`, `refund` | balance **increases**             | balance **decreases** (less debt) |
| `expense`, `taxAndFee`                     | balance **decreases**             | balance **increases** (more debt) |
| `adjustment`                               | signed amount applied as-is       | signed amount applied as-is       |
| `selfTransfer`, `cashWithdrawal`           | handled by transfer apply/reverse | n/a                               |

### 2.2 Transfers

- `applyTransfer(amount:to:)` applies an expense-like delta to the source and an income-like delta to the destination atomically.
- `reverseTransfer` reverses the source leg and, if the destination still exists, the destination leg.
- If the destination was deleted, only the source leg is reversed.

### 2.3 Editing and deleting transactions

- Editing reverses the old effect, deletes or updates the linked transaction, then applies the new effect.
- Deleting a transaction reverses its balance effect. The exact delete path differs by owner (transaction, occurrence, card payment) but the pattern is consistent: reverse before delete.
- Split-derived lending entries are read-only except amount/date/note.

---

## 3. Transaction entry rules

### 3.1 Types and required fields

| Type             | Account required          | Category required | Notes                       |
| ---------------- | ------------------------- | ----------------- | --------------------------- |
| `income`         | Yes                       | Yes               |                             |
| `expense`        | Yes                       | Yes               | Split/multi-method variants |
| `selfTransfer`   | Yes (from + to, distinct) | No                |                             |
| `refund`         | Yes                       | Yes               | Can link original           |
| `cashWithdrawal` | Yes (from + to)           | No                |                             |
| `interest`       | Yes                       | Yes               |                             |
| `dividend`       | Yes                       | Yes               |                             |
| `taxAndFee`      | Yes                       | Yes               | Counted as expense-like     |
| `adjustment`     | Yes                       | No                | Signed; note required       |

**Validation (verified):**

- Amount must be present and > 0.
- Transfers require two distinct accounts.
- Adjustments require a note.
- Normal entries require account + category.
- Split mode requires at least one participant and valid allocations.
- Multi-method mode requires the method amounts to reconcile with the total.

Validation is implemented in `src/domain/` and at the form boundary; no category or account reference may dangle.

### 3.2 Payment-method compatibility

Account choices are filtered by payment method (a UX guardrail; the model does not enforce it):

- **UPI:** bank accounts and RuPay credit cards.
- **Card:** credit cards only.
- **Cash:** cash accounts.
- **Net Banking:** bank accounts.
- **Wallet:** wallet accounts.
- **Other:** broad.

**Assumption:** this is a UX guardrail, not a persisted rule; the model does not enforce method/account compatibility.

### 3.3 Multi-method transactions

- `paymentMethod` stores the primary method for compatibility.
- `paymentMethodsRaw` stores a newline-separated list.
- `additionalPaymentMethodDetailsRaw` stores JSON `[AdditionalPaymentMethod]` with per-method amount, detail, UPI app, and account backup ID.
- `paymentMethods` computed property returns the raw list if present, else the primary method.

**Gap:** the backup mirror stores only `paymentMethod`, not `paymentMethodsRaw` or the JSON details. Multi-method data is lost on restore. (`03-data-models.md` §6)

### 3.4 “Someone else paid for this”

- Sets `paidByPersonId` and leaves `accountId` unset.
- Creates a `LendingEntry` (`kind: borrowed`) for the amount.
- The transaction still counts as the user’s spend because it is their consumption.
- No account balance moves.

### 3.5 Refunds

- A refund can optionally link to the original expense via `refundedTransactionId`.
- Refund totals reduce expense totals; they do **not** add to income.
- Per-category refunds net against that category’s spend.
- Automated refund matching is described in §11.

---

## 4. Split expense logic

### 4.1 Model

- Parent `Transaction.amountMinor` = full bill.
- `Transaction.isSplit = true`.
- `Transaction.myPortionMinor` = user’s share.
- One `SplitAllocation` per participant, each with `amountMinor` and `personId`.
- Each allocation creates a `LendingEntry` (`kind: lent`) for that person, linked via `SplitAllocation.lendingEntryId`.
- The parent transaction’s `accountId` is charged the **full** amount.
- Aggregations use `effectiveAmount` = `myPortionMinor`.

### 4.2 Splitting modes

- Split equally.
- Split by explicit amounts.
- Locked rows; changing one row redistributes the remainder.
- Validation requires allocations to sum to the transaction total.

**Rounding (D-09 X-7):** largest-remainder allocation with exact integer sums; ties break to the earliest
participant after the user. Implemented and property-tested in `src/domain/services/split.ts`.
(Original app: rounding was view-local with no separate service — a known defect, now corrected.)

### 4.3 Edge cases acknowledged in code

- Split-derived lending entries are not independently editable except amount/date/note; changing the parent split should remain the source of truth.
- Deleting the parent transaction cascades split allocations and their lending entries.

---

## 5. Lending ledger

### 5.1 Balance formula

```
netBalance = Σ(kind.ledgerSign × amount)
ledgerSign: lent +1, repaymentMade +1, repaymentReceived −1, borrowed −1
```

Positive = they owe you.

### 5.2 Entry creation

- `lent` / `repaymentReceived` / `borrowed` / `repaymentMade` create a linked account transaction unless the entry is split-derived.
- Transaction type mapping: `lent`/`repaymentMade` → expense; `repaymentReceived`/`borrowed` → income.
- Transaction note includes the lending kind and person.

### 5.3 Settle up

- Settle Up creates a repayment entry (`repaymentReceived` or `repaymentMade` depending on direction) and a linked transaction flagged `isLendingRepayment`.
- That flag excludes the transaction from income/expense aggregates.
- Full or partial settlement is supported.
- The settlement amount cannot exceed the outstanding balance? **Unknown** — the view validates amount > 0 and computes direction, but the exact overpayment guard was not confirmed.

### 5.4 Deletion

- Deleting a lending entry reverses and deletes its linked transaction.
- Deleting a person cascades their entries.
- `LendingEntryOrphanCleanup` repairs entries whose person or linked transaction disappeared.

---

## 6. Credit card accounting

### 6.1 Outstanding and utilization

- Outstanding = card `balance` (positive = debt).
- Utilization = `max(balance / creditLimit, 0)`, only shown when `creditLimit > 0`.
- Color thresholds: verified in `utilizationColor` (green/amber/red bands). Exact cutoffs are implementation details in that function.

### 6.2 Statement period

- `statementDay` and `dueDay` define the card cycle.
- `statementPeriod` computes the current statement window from those days.
- `statementFetchDay` drives automatic statement email checks, usually a day or two after `statementDay`.
- Category totals and spend trend are computed for the statement period.

### 6.3 Fee waiver

- Annual fee and fee-waiver spend target are optional.
- `feeYearStartDate` anchors the fee year.
- Fee-year spend is computed from transactions on that card within the fee year.
- Progress = `min(feeYearSpend / target, 1)`.
- Remaining = `max(target − feeYearSpend, 0)`.

**Assumption:** fee-year spend includes all expense-like card transactions, not a curated subset. The exact filter is in `CreditCardDetailView.feeYearSpend`; it was read as expense-like spend within the fee year.

### 6.4 Card payments

`CardPayment.record(context:)`:

1. Fetches or uses the `"Credit Card Bill"` category.
2. If a source account exists:
   - Bill Payment: settlement amount = `amount − extraUnloggedAmount`.
   - Cash Advance: settlement amount = `amount`.
   - Creates a source-account `expense` transaction marked `isCardPaymentSettlement = true`.
   - Applies the source-account balance change.
   - Creates a separate fee transaction for a cash-advance fee or the bill-payment extra amount. That fee transaction is **not** marked as a settlement, so it counts as real spend.
3. Directly reduces card balance by `amount`.
4. Syncs a `MoneyEvent`.

`reverse(context:)` reverses both source and fee legs and restores card balance.

**Known defect (original app):** `cardTransaction` is declared but never assigned. **Panam Web:** settlement `sourceTransactionId` and `feeTransactionId` are set; current `cardPaymentsRepository` does not assign `cardTransactionId`, and X-10 is not fully verified; no silent orphan repair. See `07-risks-and-issues.md` and `13-functional-feature-checklist.md`.

### 6.5 EMIs on cards

- EMIs are created against a card.
- All installments are generated upfront.
- Marking an installment paid creates an `expense` transaction against the card account, which increases card debt.
- The EMI principal is informational; the app does not auto-adjust the card balance at EMI creation.

---

## 7. Recurring payments and autopay

### 7.1 Generation

- `generateOccurrences` runs for active, non-paused templates.
- Horizon: 12 months from today.
- Starts at `startDate`; steps by cadence.
- Skips dates already present (compared by start-of-day).
- Never touches existing occurrences, paid or unpaid.
- `regenerateFutureUnpaid` deletes unpaid occurrences with `dueDate > now`, then regenerates.

### 7.2 Mark paid

`RecurringOccurrence.markPaid`:

1. Sets `isPaid`, `paidDate`, `actualAmount`.
2. Creates an `expense` transaction with the template’s account/category.
3. Links it via `linkedTransaction`.
4. Applies the account balance change.
5. Syncs a `MoneyEvent`.

Date rule:

- If an explicit date is supplied, use it.
- Else, if cadence is daily, use `dueDate`.
- Else use the current instant.

### 7.3 Autopay

`AutopayProcessor.processAutopays`:

- Fetches unpaid, non-bounced recurring occurrences with `dueDate <= now`.
- Filters to templates with `autopayEnabled == true`, `isActive == true`, `isPaused != true`.
- Pays at `expectedAmount`, dated to `dueDate`.
- Repeats for investment occurrences with `isContributed == false`, `isBounced == false`, `isPaused == false`.
- Saves once at the end.

**Important:** the function has no internal idempotency guard. It relies on `AutopayCoordinator.claimIfDue()` running once per day.

### 7.4 Bounced occurrences

- `isBounced` excludes an occurrence from autopay.
- Bounced is distinct from unpaid.
- Marking “not bounced” makes it eligible again.
- Bounced occurrences are hidden from upcoming dues and outlook.

### 7.5 Lifecycle

| Action     | Effect                                                                       |
| ---------- | ---------------------------------------------------------------------------- |
| Pause      | `isPaused = true`, `pausedDate = now`, future unpaid occurrences removed     |
| Cancel     | `isActive = false`, `cancelledDate = now`, future unpaid occurrences removed |
| Restart    | Clears paused state, regenerates future occurrences                          |
| Reactivate | Clears cancelled state, regenerates future occurrences                       |

Implemented in `src/domain/services/recurring.ts`.

---

## 8. Investments

### 8.1 Types and modes

- Lumpsum: one recorded `amount`, `isRecurring = false`.
- Recurring/SIP: `isRecurring = true`, cadence required, `priorAmount` optional.
- Both can be paused (recurring only) and autopaid (recurring only).
- Current value is optional and only set by a confirmed demat match.

### 8.2 Invested value

```
investedValue = isRecurring ? priorAmount + totalContributed : amount
totalContributed = Σ(contributed occurrences’ actualAmount ?? expectedAmount)
```

### 8.3 Contribution

`InvestmentOccurrence.markContributed`:

1. Sets `isContributed`, `contributedDate`, `actualAmount`.
2. Finds the `"Investment"` category.
3. Creates an `expense` transaction from the parent’s account.
4. Links it.
5. Applies the balance change.
6. Syncs a `MoneyEvent`.

Date rule mirrors recurring: explicit date, else daily cadence uses `dueDate`, else `.now`.

### 8.4 Returns

- Returns are computed in the UI from `investedValue` vs `currentValue`.
- If `currentValue` is unset, no return is shown.
- The app does not compute XIRR or time-weighted returns.

### 8.5 Demat valuation

- Confirmed demat matches set `currentValue` and `lastValuationDate`.
- `upstoxHoldingName` remembers the exact matched name so later identical statements auto-update.
- Invested amount is never taken from the statement. (`DematHoldingExtractor` doc comment)

---

## 9. EMI and loan logic

- Both generate all `tenureMonths` installments upfront, monthly from `startDate`.
- No rolling generation.
- `remainingAmount = (tenure − paidCount) × monthly/EMI amount`.
- Marking paid creates an `expense` transaction and applies balance (an `income` when `isIncome`, D-09 X-4).
- Marking unpaid reverses and deletes the transaction.
- Loan `interestRate` is informational only; the app does not amortize or split principal/interest.
- Loan installments are paid from `Loan.account`; EMI installments from the card account.

**Known defect (original app):** loan installments are **not** included in the original app’s Upcoming Dues, 12-month outlook, or `unpaidCommitmentsThroughMonthEnd`; only EMIs are. **Correction (D-09 / G-14):** Panam Web includes unpaid loan installments in upcoming dues, month-end commitments, and the 12-month outlook (`src/domain/services/dues.ts`). EMI installments are included in month-end commitments but not in the 12-month outlook.

---

## 10. Dashboard periods and aggregation

### 10.1 Salary cycle

- `salaryDayMode`:
  - `first` → day 1.
  - `last` → last day of current month.
  - `custom` → clamped `salaryDay` 1…31.
- Start = configured day in the current month; if today is before that day, start moves to the previous month.
- End = one month after start.
- Start is normalized to start-of-day.

### 10.2 Monthly

start-of-month .. start-of-next-month (`src/domain/dates.ts`; integer civil-date `startOfMonth` + `addMonths`).

### 10.3 Custom

- Start = start-of-day(customStart).
- End = start-of-day(customEnd) + 1 day.
- If end < start, end is clamped to start.

### 10.4 Totals

- **Income:** income-like, excluding refund and lending repayments.
- **Expense:** expense-like minus refunds.
- **Per-category:** expense-like plus refund netting, using `effectiveAmount`.
- **Uncategorized:** same netting for `categoryId` unset.
- Invariant: `sum(categoryTotals) + uncategorizedTotal == expenseTotal`.

Implemented in `src/domain/services/aggregation.ts`; invariant tested.

### 10.5 Seven-day change

**Known defect (original app, G-13):** the original app reconstructs the balance 7 days ago by walking
transactions after the cutoff with `value -= (type == income ? amount : -amount)`, which **adds** each recent
expense back into the past balance instead of removing it; only `income` counts as an add, all other types are
treated as subtractive; the net-worth trend repeats the inverted pattern for non-card accounts. The original
app reconstructs historical balances with three different rules (`07-risks-and-issues.md` G-13). Confirm intended
direction before trusting any balance-history chart.

**Panam Web behaviour (corrected, D-09 X-1/X-2):** `sevenDayChange()` reconstructs the past balance by reversing
`balanceDelta` exactly; one documented reconstruction is used for both the seven-day change and net-worth trend
(`src/domain/services/aggregation.ts`, `src/domain/services/replay.ts`). Percentage change =
`(current − past) / abs(past) × 100`, null if past == 0. Original-app evidence preserved in
`docs/archive/05-business-logic.md`. See `07-risks-and-issues.md` G-13.

### 10.6 Total balance

- `totalBalance` = sum of all non-credit-card balances.
- `creditCardDue` = sum of card balances.
- These are displayed separately in the pinned card.

---

## 11. Refund matching

`matchRefund(for:against:)` runs only when a parsed candidate is `income`.

Eligibility:

1. Candidate debit must be expense-like and not excluded from flow.
2. Debit must be within `refundWindowDays = 30`.
3. Merchant similarity, or the credit wording explicitly looks like a reversal/refund.
4. Credit amount must not exceed the original debit.
5. Debit must not already be claimed by another refund.
6. Best match wins; ties/ordering are in the function.

If matched:

- Candidate is reclassified as `refund`.
- `matchedRefundTransaction` is carried for display.
- The category defaults to the original expense’s category.
- The resulting transaction links via `refundedTransaction`.

**Used by both** email candidates and statement credit lines (`StatementReconciler.candidate`).

---

## 12. Email transaction import

### 12.1 Fetch

- Gmail query: sender terms + `newer_than:30d`.
- Skips message IDs already imported (`gmailImportedMessageIDs`).
- Fetches and decodes bodies.

### 12.2 Parse

- Primary: FoundationModels with a `@Generable` schema.
- Fallback: deterministic regex/`NSDataDetector` parser when the model refuses or is unavailable.
- Per-entry `isGenuineTransaction` gate filters promotional/digest noise.
- A single email can yield multiple candidates.

### 12.3 Candidate resolution

- Account matching prioritizes last-4 digits over account name.
- Category is matched from the model’s suggestion or left unset.
- UPI app is inferred from the email text or kept freeform.
- Candidates can be:
  - imported one-tap if account + category resolve,
  - opened for editing,
  - bulk imported.

### 12.4 Import

- Import creates a `Transaction` and marks the Gmail message ID imported.
- Refund candidates go through `matchRefund` first.

**Verified risk:** candidates are held in memory; killing the app loses them. Only imported results persist.

---

## 13. Statement reconciliation

### 13.1 Sources

- Gmail PDF attachments from statement senders, last 6 months.
- Manual Files picker.

### 13.2 PDF handling

- `loadDocument(from:)` writes bytes to a temp file first, because `PDFDocument(data:)` fails for some encrypted PDFs.
- `requiresPassword` checks both `document.isLocked` and a raw `/Encrypt` token scan.
- Saved passwords are looked up from Keychain by last-4.
- Scanned/image-only PDFs yield no text and surface `noExtractableText`.

### 13.3 Extraction

- Text is chunked (≈2,500 chars, 250 overlap).
- FoundationModels extracts `StatementLineItem`s with strict ISO dates, positive amounts, debit/credit flag, description, optional last-4.
- `isGenuineTransaction` filters fee schedules, summaries, terms, promos.
- Duplicate overlap rows are collapsed by `isLikelyDuplicate`.
- `amountAppearsInSource` guards against invented amounts.

### 13.4 Matching

A statement line matches an existing transaction when:

- date within ±1 day,
- amount within 0.01,
- debit/credit direction matches,
- account last-4 matches when present.

Unmatched lines become `StatementReconciliationCandidate`s that open the normal transaction editor. Credit lines run through refund matching first.

### 13.5 Automatic statement checks

`StatementAutoFetchProcessor`:

- Runs once per launch after Gmail session restore.
- For each credit card with `statementFetchDay` set:
  - Checks whether the current cycle’s fetch day has arrived.
  - Checks `statementAutoFetchLastChecked.<backupID>` to avoid re-running in the same cycle.
  - Searches Gmail, downloads, unlocks, extracts, reconciles.
  - Stores a `StatementAutoFetchNotice` in UserDefaults.
- Notices are shown in Email Management and cleared after display.

**Verified limitation:** auto-fetch is per launch, not a background task. It depends on the user opening the app.

---

## 14. Demat holdings import

### 14.1 Fetch and extract

- Gmail search from demat sender terms, last 6 months.
- PDF download, optional Keychain password by sender.
- The valuation section is isolated.
- FoundationModels extracts `DematHolding` name + raw current-value string + genuine flag.
- `parseAmount` deterministically parses the printed value.
- `nameAppearsInSource` verifies the holding name appears in the source chunk.

### 14.2 Matching

- `matchInvestment(for:in:)` finds the closest existing `Investment` by name.
- Every holding requires explicit confirmation.
- User can reassign to a different investment or create a new one.
- Confirmed match sets `currentValue`, `lastValuationDate`, and remembers `upstoxHoldingName`.
- Later statements with the identical name auto-update without asking.

**Verified:** invested amount is never read from the statement; it always comes from the app’s own records. (`DematHoldingExtractor` doc comment)

---

## 15. Detailed analytics

### 15.1 Metrics

| Metric            | Formula                                                                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Liquid cash       | Sum of **bank + cash** balances only — wallets are excluded (`computeMetrics`)                                                                                                                            |
| Monthly burn      | Current-month expense-like (`!isExcludedFromFlow`) minus refunds, using **full `amount`**, not `effectiveAmount`                                                                                          |
| Savings rate      | `(monthlyIncome − monthlyBurn) / monthlyIncome`, null if income ≤ 0                                                                                                                                       |
| Safe to spend     | `liquidCash − unpaidCommitmentsThroughMonthEnd`                                                                                                                                                           |
| Risk level        | Projected month spend (`monthlyBurn / daysElapsed × daysInMonth`) vs trailing 3-month average of the same full-amount spend: `<1.0` On Track, `1.0..<1.25` Watch, `≥1.25` High, no baseline → No Baseline |
| Yearly projection | Based on current burn pace; exact formula in view                                                                                                                                                         |

**Observed inconsistency:** the Analyze metrics use raw `transaction.amount`, so split expenses count at the full bill even though `Transaction.effectiveAmount` is the user’s share. This differs from the dashboard’s category totals. Flag for product confirmation.

**Observed inconsistency:** the Dashboard pinned card’s “total balance” includes bank + cash + wallet (all non-card accounts), while Analyze’s “liquid cash” excludes wallets. The two labels are not the same metric.

### 15.2 Unpaid commitments

Includes:

- unpaid recurring occurrences (active, non-paused) due before month end,
- unpaid, non-bounced, non-paused SIP contributions due before month end,
- unpaid EMI installments due before month end,
- unpaid loan installments due before month end (D-09).

(Original app excluded loans; corrected in Panam Web. `src/domain/services/dues.ts`.)

### 15.3 Net worth

- Current net worth (D-08): `sum(bank + cash + wallet) − sum(card outstanding)`, displayed as "Net worth";
  a secondary labelled figure excludes card debt. Card outstanding is reported separately.
- **Known defect (original app, G-13):** original net-worth trend reconstructs historical balances with
  non-mirrored rules (`balance -= (type == income ? amount : -amount)` for non-card; `balance -= (type == expense ? amount : -amount)`
  for cards), treating only `income` as positive and only `expense` as positive for cards — not a mirror of
  `balanceDelta`, and historical balance is reconstructed three different ways across original screens.
  **Panam Web (corrected, D-09 X-1/X-2):** one documented reconstruction reversing `balanceDelta`, shared by
  seven-day change and net-worth trend (`src/domain/services/aggregation.ts`, `src/domain/services/replay.ts`).
  See `07-risks-and-issues.md` G-13.

### 15.4 Heat map

- Calendar month grid, spend per day.
- Cell tap sets a pending day filter and switches to the Flow tab.

---

## 16. Monthly Replay

- Month selector, defaults to last completed month.
- Income by type (salary/interest/dividend/etc.).
- Major purchases.
- Investments by instrument.
- Bills by type.
- Approximate savings = income − purchases − bills − investments.
- Net worth at start/end and change.
- Up to three insights:
  - spend pace vs trailing 3 months,
  - top-category change,
  - non-essential subscriptions.

**Verified:** the savings formula is an approximation and is labeled as such in code comments.

---

## 17. Backup and restore logic

### 17.1 Backup

- Builds `BackupPayload` from 15 model types.
- Uses `safeBackupID` to avoid reading attributes off invalidated transaction references.
- Serializes ISO-8601 JSON.
- Uploads to `panam_backup.json` in `appDataFolder`.
- Updates existing file if present; creates only if absent.
- Records `driveBackupLastDate` for display.

### 17.2 Restore

- Downloads and decodes.
- Sets `RestoreState.isRestoring = true`, unmounts UI, waits 400 ms.
- Deletes every record of every model, including `MoneyEvent`.
- Inserts in pass 1; resolves relationships by `backupID` in pass 2.
- Saves.
- Resets MoneyEvent migration flags and rebuilds `MoneyEvent`.
- Restores four UserDefaults lists.

**Verified limitations:** destructive, no merge, no undo, lossy fields, Keychain not restored.

---

## 18. Scheduling logic

| Job                  | Trigger                            | Claim key                                   | Behavior                                                             |
| -------------------- | ---------------------------------- | ------------------------------------------- | -------------------------------------------------------------------- |
| Autopay              | Cold launch `.task` + scene active | `lastAutopayRunDate`                        | Once per day after `autopayHour` (default 6)                         |
| Auto email fetch     | BG task + foreground catch-up      | `lastAutoEmailFetchDate`                    | Once per day after 22:00                                             |
| Auto backup          | BG task + foreground catch-up      | `lastAutoBackupDate`                        | Once per day after `autoBackupHour` (default 3), disabled by default |
| Daily reminder       | Local notification                 | `dailyReminderEnabled`                      | Opt-in, default off, 22:00                                           |
| Statement auto-check | App launch                         | per-account `statementAutoFetchLastChecked` | Once per card cycle                                                  |

All claims are **check-then-set**, not locks. The comments explicitly say this is acceptable for one user on one device but not for concurrency.

---

## 19. App Intents logic (original app only — NOT a Panam Web requirement)

> **Panam Web has no App Intents / Siri equivalent** (see `07-risks-and-issues.md` G-05, docs/archive). This section
> preserves the original-app rules for historical reference only; no web parity is required.

- `GetFinancialSnapshotIntent`: fetches accounts + investments, computes total cash (bank/cash/wallet), total credit (cards), total investments (`currentValue ?? amount`), and upcoming payments.
- `LogTransactionIntent`: logs amount/note/type, defaults to expense when type is unspecified.
- Both open the app only when needed; snapshot intent runs without opening.

**Unknown:** how “upcoming payments” is computed in the intent beyond the visible snippet; the full function should be treated as implementation-defined.

---

## 20. Migration and startup logic (original app; Panam Web equivalent in `03-data-models.md` §7 + `docs/09-web-architecture.md` §6.3)

> Original-app startup migration order preserved below as known behaviour. **Panam Web** uses ordered Dexie
> `.upgrade()` migrations + `meta.schemaVersion` + `rebuildEvents` + read-only `scanOrphans`; **no `repairOrphans`**; no SwiftData quirks are ported.

On every launch, in order:

1. `AuthModeBackfill.runIfNeeded()`
2. `AuthState()` initialization
3. `CategorySeeder.seedIfNeeded`
4. `MoneyEventMigration.runOneTimeMigration`
5. `MoneyEventMigration.runSourceTransactionBackfillIfNeeded`
6. `MoneyEventMigration.runInvestmentSourceBackfillIfNeeded`
7. `BackupIDBackfill.runIfNeeded`
8. `TransactionOrphanCleanup.runIfNeeded`
9. `AccountOrphanCleanup.runIfNeeded`
10. `PersonOrphanCleanup.runIfNeeded`
11. `LendingEntryOrphanCleanup.runIfNeeded`
12. Register and schedule BG tasks

These are synchronous on the main thread during app init. **Verified** from source; potential launch-time cost depends on data size.

---

## 21. Business rules that were **not** clearly encoded in the original app (and Panam Web status)

| Question                                              | Current behavior                                                                                                                                                                                                   | Risk                                                                                 |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Can a user overpay a lending balance?                 | Amount > 0 is required; exact overpayment guard unconfirmed                                                                                                                                                        | Could produce a negative/positive flip                                               |
| Does editing a split parent update allocations?       | Split-derived entries are constrained, but the full edit path is complex                                                                                                                                           | Data drift                                                                           |
| Are loan installments “upcoming dues”?                | Original app: no. Panam Web: **yes** (D-09)                                                                                                                                                                        | Original app risked missed loan payments; corrected in `src/domain/services/dues.ts` |
| Does the 7-day change reconstruct balances correctly? | **Original app:** inverted expense sign; three reconstructions (G-13). **Panam Web:** corrected, single reconstruction (D-09 X-1/X-2); see §10.5/§15.3                                                             | Keep reconstruction shared + tested; do not reintroduce original signs               |
| Is `taxAndFee` reimbursable/refundable?               | Treated as expense-like; refund matching includes it                                                                                                                                                               | Probably fine, but unspecified                                                       |
| Are credit-card refunds handled differently?          | Same refund type; card balance decreases via income-like delta                                                                                                                                                     | Consistent                                                                           |
| Does backup preserve paused/cancelled state?          | **Original v1:** cancelled yes, paused no (G-07). **Panam Web v2:** paused preserved; v1 import applies documented default                                                                                         | Check restored schedules                                                             |
| Does restore preserve card statement fetch settings?  | **Original v1:** no. **Panam Web v2:** yes; v1 import applies default unset                                                                                                                                        | Reconfigure on legacy restore                                                        |
| Is `MoneyEvent` ever authoritative?                   | **Original app:** some screens query it, others query `Transaction` (G-10). **Panam Web:** `events` derived-only, never authoritative (D-01)                                                                       | Keep source entities authoritative; rebuild events                                   |
| Does an income recurring template create income?      | **Original app:** `markPaid` always creates an expense; `isIncome` only affects event/labeling and no UI sets it (G-16). **Panam Web:** `isIncome` creates `income` (D-09 X-4, `src/domain/services/recurring.ts`) | Original latent inconsistency; corrected in web; keep `isIncome` semantics tested    |

---

## 22. Explicit unknowns

| Unknown                                          | Why it matters                                        |
| ------------------------------------------------ | ----------------------------------------------------- |
| Exact rounding/penny allocation in splits        | Code-level detail; not centralized in a service       |
| Exact category-trend chart algorithm             | Large view file; chart bucket logic not fully audited |
| Exact net-worth historical reconstruction        | View-level algorithm, not a reusable service          |
| Real FoundationModels accuracy and failure rates | Runtime behavior                                      |
| Gmail/Drive API quota and consent approval       | External                                              |
| Whether `FinanceChatView` is meant to ship       | It is unreachable                                     |
| Whether iOS 26/27-only APIs are acceptable       | Deployment target is very new                         |

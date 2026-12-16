# YR0 — Year Review implementation and financial correctness audit

**Status:** Documentation only. No application code, schema changes, dependencies, or financial logic changes.
**Branch:** `yr0-year-review-audit` from `main` `9658126` (verified actual HEAD = expected baseline).
**Worktree:** `/private/tmp/panam-web-yr0-year-review-audit` (external, outside repo).
**Concurrent work:** CC2-B and PX0 branches/worktrees not touched. No push, no main advancement, no deployment.

## 0. Purpose

Prepare the existing YR1–YR8 Year Review roadmap for implementation. This plan identifies, for every YR milestone, the exact documented requirement, current implementation status, missing functionality, relevant source paths, required financial calculation inputs, dependencies on CC/TX/PX/investment milestones, edge cases, and acceptance tests. It explicitly identifies financial-correctness risks. It does not invent features, policies, or a parallel aggregation engine; it reuses the existing aggregation services (`src/domain/services/aggregation.ts`, `replay.ts`, `dues.ts`, `investment.ts`).

## 1. Audit method and confirmed facts

- Verified `HEAD == 9658126 == main` before branching. iOS source at `~/Downloads/Panam` does not exist (consistent with AGENTS.md hard rule against accessing original iOS). Functional reference used archived mobile audit docs (`docs/archive/`) plus shipped web source.
- No Year Review (YR1–YR8) milestone, route, screen, or feature exists in active docs or source. `docs/13-functional-feature-checklist.md` has exactly **424 entries**, unchanged; none mention Year Review. No route under `src/app/` relates to yearly review. `/analyze` (Insights) is the closest existing screen and is partially functional.
- Existing year-relevant aggregation already lives in `src/domain/services/aggregation.ts`: `flowTotals`, `categoryTotals`, `dailySpend`, `monthlyIncomeExpense`, `historicalNetWorth`, `balanceHistory`, `sevenDayChange`, `burnMetrics` (with `yearlyProjectionMinor = projectedMonthSpendMinor * 12`), `netWorthBreakdown`, `creditCardDue`, `totalNonCardBalance`.
- `src/components/profile/profile-stats.ts` already implements calendar-year and Indian financial-year (April 1 – March 31) periods: `profilePeriod(mode, today)`, `profilePeriodStats`, `monthlySpending`. This is the most direct reusable Year Review period foundation.
- Money is integer paise (`Paise`); dates are `occurredAt` epoch-ms + `localDate` `YYYY-MM-DD` `Asia/Kolkata`; `LocalDate` inclusive-start/exclusive-end (D-02/D-03). Source entities authoritative; `events` derived/rebuildable (D-01).
- Exclusion predicates: `isIncomeLike` (`income`/`interest`/`dividend`/`refund`), `isExpenseLike` (`expense`/`taxAndFee`), `isTransferLike` (`selfTransfer`/`cashWithdrawal`), `isExcludedFromFlow` (type-level + `isLendingRepayment` + `isCardPaymentSettlement` + investment purchase/disposal flags). Transfers/lending repayments/card settlements excluded from flow; refunds reduce expense not income; `effectiveAmount` for split share.
- D-08 canonical net worth = bank+cash+wallet − card outstanding, labelled; card debt shown separately. D-09 corrections applied (balance-history reconstruction, loans in dues, income-recurring, effectiveAmount split).
- D-29 static query-param detail routes; no dynamic entity segments; validate before lookup; not-found states. Every new page under `src/app/` needs Playwright E2E coverage.
- Static export retained (`output: "export"`, `trailingSlash`). No dynamic entity segments.

## 2. Year Review milestones — audit matrix

### YR1 — Calendar-year and financial-year period engine

**Exact documented requirement:** Provide calendar-year (Jan 1 – Dec 31) and Indian financial-year (Apr 1 – Mar 31) period selection for a Year Review, with inclusive-start/exclusive-end boundaries in `Asia/Kolkata`, per D-03/D-29 routing conventions.

**Current implementation status:** Partial. `profile-stats.ts` `profilePeriod(mode, today)` already builds calendar and FY periods (FY = Apr 1 startYear, where startYear = year if month >= 4 else year-1). `dates.ts` has `periodContains`, `monthPeriod`, `resolvePeriod`, `addMonths`, `sampleDates`. No Year Review screen/route consumes these for a full-year review. No year-boundary navigation (prev/next year) exists.

**Missing functionality:**
- Year Review route/page (static query-param per D-29, e.g. `/year-review/` or under `/analyze`).
- Year navigation controls (previous/next year, today reset).
- FY vs calendar toggle persisted in settings (D-22: settings in DB, exported in v2).
- Multi-year span selection for trend comparison.

**Relevant source paths:** `src/components/profile/profile-stats.ts` (period engine), `src/domain/dates.ts` (period primitives), `src/data/repositories/` (transactions live query), `src/app/(app)/analyze/page.tsx` (existing Analyze shell to reuse patterns), `src/data/db/schema.ts` (settings row).

**Required financial calculation inputs:** All transactions in the period (income/expense/refund/transfer/settlement flags), accounts for balances, card payments for card-leg reversal, card accounts for outstanding.

**Dependencies:** TX (transactions), CC (cards/outstanding), PX (periods/dates). No investment dependency.

**Edge cases / acceptance tests:**
- FY boundary: a transaction dated Mar 31 belongs to FY ending Mar 31 (exclusive end `Apr 1`); Apr 1 starts next FY.
- Calendar-year boundary: Dec 31 in current year; Jan 1 next year.
- Period empty state; future-dated transactions excluded by `periodContains` (must not count future).
- Unit tests on `profilePeriod`/`profilePeriodStats` for calendar + FY boundaries; E2E for year navigation.

### YR2 — Year income vs expense vs net flow

**Exact documented requirement:** Year Review shows yearly income, gross expense, refunds, net expense, and net cash flow (income − net expense), excluding transfers/lending repayments/card settlements, using `effectiveAmount` for splits; refunds net against expense, not income.

**Current implementation status:** Partial. `aggregation.ts` `flowTotals(transactions, period)` already computes income/grossExpense/refund/netExpense per period with correct exclusions and refund netting. `/analyze` Spending view shows income/spent/net cash flow for arbitrary periods including year range. Not scoped to a dedicated Year Review.

**Missing functionality:** Dedicated Year Review screen surfacing yearly income/expense/net flow with category drill-down; year-over-year comparison (current year vs previous year).

**Relevant source paths:** `src/domain/services/aggregation.ts` (`flowTotals`, `categoryTotals`, `uncategorizedTotal`), `src/domain/models/enums.ts` (predicates), `src/components/analyze/analyze-screen.tsx` (existing period + metric wiring pattern).

**Required financial calculation inputs:** Transactions in year period; exclusion flags; `effectiveAmount`; refund netting.

**Dependencies:** TX (transactions). Aggregation engine is shared — do not build a parallel engine.

**Edge cases / acceptance tests:**
- Transfers and card settlements excluded (no double-count).
- Refund-heavy year → net expense can be negative; must not be clamped.
- Category totals + uncategorized == net expense invariant holds per year.
- Golden test: known dataset year totals match `flowTotals`.

### YR3 — Category and merchant yearly breakdown

**Exact documented requirement:** Year Review breaks down yearly spending by category and merchant/UPI app/payment method, with uncategorized shown, using `effectiveAmount` and refund netting; invariant `sum(categoryTotals) + uncategorized == net expense`.

**Current implementation status:** Partial. `categoryTotals`, `uncategorizedTotal`, `paymentMethodBreakdown`, `dailySpend` exist in `aggregation.ts`. `/analyze` Breakdowns view shows category/merchant/UPI/payment-method/account lists for arbitrary periods. Not scoped to Year Review; no yearly category trend across years.

**Missing functionality:** Yearly category trend (current year vs prior year by category); top merchants by year; uncategorized line always shown.

**Relevant source paths:** `src/domain/services/aggregation.ts` (`categoryTotals`, `uncategorizedTotal`, `paymentMethodBreakdown`, `dailySpend`), `src/domain/services/master-data.ts` (`derivedMerchants`, `derivedUpiApps`).

**Required financial calculation inputs:** Transactions in year; category IDs; refund netting per category.

**Dependencies:** TX (transactions); categories/master data.

**Edge cases / acceptance tests:**
- Category deleted → nullified, shown as uncategorized or "Uncategorized" (no crash).
- Refund in same category nets against that category's spend.
- Uncategorized total included in invariant check.

### YR4 — Year net worth and historical balance reconstruction

**Exact documented requirement:** Year Review shows net worth at year start and year end (and change), using D-08 canonical net worth (bank+cash+wallet − card outstanding, labelled; card debt separate), reconstructed from today's balances by reversing `balanceDelta` for transactions after the cutoff (corrected D-09 X-1/X-2, single reconstruction shared with 7-day change/net-worth trend).

**Current implementation status:** Partial. `historicalNetWorth`, `historicalAccountBalance`, `balanceHistory`, `netWorthBreakdown`, `creditCardDue`, `totalNonCardBalance` exist in `aggregation.ts`. `/analyze` Balance view shows net worth over a period. Not scoped to year-start/year-end; no "net worth change during the year" figure.

**Missing functionality:** Year-start vs year-end net worth and change; card outstanding at year start/end shown separately; historical balance reconstruction for the year boundary dates.

**Relevant source paths:** `src/domain/services/aggregation.ts` (`historicalNetWorth`, `historicalAccountBalance`, `netWorthBreakdown`), `src/domain/services/balance.ts` (`balanceDelta`), `src/domain/services/replay.ts` (replay).

**Required financial calculation inputs:** Accounts (current balances), transactions dated after year-start (to reverse back to year-start), card payments dated after year-start (card-leg reversal). As-of dates inclusive per `historicalAccountBalance` (transactions on `asOf` not reversed).

**Dependencies:** TX (transactions), CC (cards/card payments), PX (dates). Investment currentValue is NOT part of D-08 net worth (investment excluded per D-08/G-18; original App Intent included investments but Panam Web canonical excludes).

**Edge cases / acceptance tests:**
- Year-start balance: reverse all transactions dated > Jan 1; transactions on Jan 1 NOT reversed (inclusive-start semantics).
- Card outstanding at year start/end via card payment reversal (`payment.date > asOf` → add back amount).
- Negative card balance (overpaid card) legitimate; not clamped.
- Golden test: year-end net worth equals current `netWorthBreakdown`.

### YR5 — Investment year performance and valuation

**Exact documented requirement:** Year Review shows investment contributions during the year vs current value/returns, with `currentValue` only from confirmed demat match (never fabricated), invested value = lumpsum amount or priorAmount + totalContributed; returns computed in UI from investedValue vs currentValue; no XIRR/time-weighted invention. Missing historical valuations must be disclosed, not synthesized.

**Current implementation status:** Partial. `investment.ts` (`investedValue`, `totalContributed`, `currentValue` only from confirmed match, no XIRR), `investment-valuation.ts` (confirmed valuation evidence append-only, MD08/MD14/MD15), `investment-net-worth.ts`, `investment-disposals.ts`, `investment-distributions.ts`, `investment-lots.ts`. `/investments` detail shows currentValue vs investedValue. Not aggregated per-year; no yearly contribution vs return summary.

**Missing functionality:** Yearly investment contributions (SIP/lumpsum posted in year), year-end currentValue, unrealized gain/loss for the year, disclosure of holdings without confirmed valuation.

**Relevant source paths:** `src/domain/services/investment.ts`, `src/domain/services/investment-valuation.ts`, `src/domain/services/investment-net-worth.ts`, `src/domain/services/investment-disposals.ts`, `src/domain/services/investment-distributions.ts`.

**Required financial calculation inputs:** Investment occurrences contributed in year (actualAmount/expectedAmount), `currentValueMinor` + `lastValuationDate` per holding, disposals/proceeds in year, distributions in year.

**Dependencies:** PX (occurrences due dates), TX (linked contribution/disposal transactions), investment milestones M1–M9 (identity, lots, valuations, purchases, disposals, distributions, transfers, net worth). Year Review reuses M-aggregates; does not recompute FIFO.

**Edge cases / acceptance tests:**
- Holding without confirmed `currentValue` → no return shown; disclosed as "valuation not confirmed".
- Reinvestment lot counts once toward basis; external contribution separate (M6 behavior).
- Contributions in year exclude redeemed/sale proceeds (investment purchase debit excluded from consumption per M4).

### YR6 — Future-dated transactions and year completeness

**Exact documented requirement:** Year Review must not count future-dated transactions in year totals; must flag incomplete financial periods (year not yet complete / future-dated data present); occurrence generation horizon is 12 months; active non-paused only; cancel/pause removes only future unpaid.

**Current implementation status:** Partial. `periodContains` inclusive-start/exclusive-end naturally excludes future dates. Recurring generation 12-month horizon, active non-paused only, in `recurring.ts`/`schedule.ts`. Autopay eligibility (active, unpaused, autopay-enabled, non-bounced). No "period completeness" flag in any screen.

**Missing functionality:** Explicit "year complete / incomplete" indicator; future-dated transaction count excluded from totals with disclosure; 12-month occurrence generation boundary relative to year end.

**Relevant source paths:** `src/domain/dates.ts` (`periodContains`), `src/domain/services/recurring.ts` (`generateOccurrences`, `regenerateFutureUnpaid`), `src/domain/services/dues.ts` (`unpaidCommitmentsThroughMonthEnd`), `src/domain/services/autopay.ts` (`AutopayProcessor`).

**Required financial calculation inputs:** Transactions with `localDate` beyond today (future-dated); occurrence `dueDate` vs year end; paused/cancelled state.

**Dependencies:** TX, recurring (PX6/autopay), dues.

**Edge cases / acceptance tests:**
- Future-dated transaction dated next January excluded from current-year totals (and disclosed).
- Year not complete (today before Dec 31) → totals are year-to-date, labelled "incomplete".
- Pause/cancel removes only future unpaid occurrences; history remains.

### YR7 — Transfers, card settlements, lending repayments exclusion (double-count guard)

**Exact documented requirement:** Transfers (selfTransfer/cashWithdrawal), card-payment settlements, and lending repayments are excluded from flow in Year Review; never counted as income or expense; card settlement not double-counted as spend; apply→reverse no-op; transfer atomic.

**Current implementation status:** Partial (domain-level). `isExcludedFromFlow` excludes these; `flowTotals`/`categoryTotals`/`dailySpend` skip excluded; `balanceDelta` apply→reverse no-op tested; `linked-payments.ts` atomic record/reverse for recurring/investment/EMI/loan/card. No Year Review screen surfaces this exclusion explicitly or audits it.

**Missing functionality:** Year Review "excluded from flow" summary (transfers, card settlements, lending repayments moved during the year) as an audit/disclosure line; assurance that none appear in income/expense.

**Relevant source paths:** `src/domain/models/enums.ts` (`isExcludedFromFlow`, `effectiveAmount`), `src/domain/services/aggregation.ts` (`flowTotals`), `src/data/repositories/linked-payments.ts` (atomic linked-payment commands), `src/domain/services/balance.ts` (`balanceDelta`).

**Required financial calculation inputs:** Transactions flagged `isLendingRepayment`/`isCardPaymentSettlement`/transfer-like in year; card payment settlement legs.

**Dependencies:** TX, CC (card payments/settlements), lending (PX repayments).

**Edge cases / acceptance tests:**
- Same-account transfer rejected at write (creates money); reported by scans, not repaired.
- Card settlement excluded from spend; the underlying card purchases already counted when posted.
- Refund linked to original expense nets expense; refund not income.
- Golden test: excluded-flow total for a year equals sum of excluded transactions; income+expense unaffected.

### YR8 — Refunds, reversals, lending repayments edge handling

**Exact documented requirement:** Refunds reduce expense (not income), net per-category; refund matcher 30-day window, best match, no double-claim; lending repayments excluded from flow; reversals (mark unpaid/uncontributed) remove only the linked transaction effect; paid occurrences create exactly one linked transaction.

**Current implementation status:** Partial. `matchRefund` (30-day window, eligibility rules) in `import/`; refunds reduce expense/category in `flowTotals`/`categoryTotals`/`dailySpend`; lending `isLendingRepayment` excluded; `markPaid`/`markContributed`/`markEmiInstallmentPaid`/`markLoanInstallmentPaid` create exactly one linked transaction via `linked-payments.ts`; reversal safe (no double-reversal). No Year Review screen.

**Missing functionality:** Year Review refunds-received-in-year line; reversals-in-year disclosure; lending repayment summary excluded from flow.

**Relevant source paths:** `src/domain/import/` (`refundMatcher`), `src/domain/services/aggregation.ts` (refund netting), `src/domain/services/lending.ts`, `src/data/repositories/linked-payments.ts`.

**Required financial calculation inputs:** Refund transactions in year (linked via `refundedTransactionId`), lending repayments flagged, reversal transactions.

**Dependencies:** TX, refund matcher (FI2), lending.

**Edge cases / acceptance tests:**
- Refund > original debit not matched (matcher caps at debit).
- Refund not double-claimed (debit claimed by one refund only).
- Reversal of a paid occurrence removes exactly one transaction; repeated reversal no-op.

## 3. Cross-cutting financial-correctness risks (explicit)

| Risk | Why it matters for Year Review | Mitigation (existing, reused) |
|------|-------------------------------|------------------------------|
| Double-counted transfers | Transfer source (expense-like) + destination (income-like) both summing would inflate income/expense | `isTransferLike` + `isExcludedFromFlow` skip both legs; `flowTotals` excludes |
| Credit-card settlements counted as expenses | `CardPayment.record` creates source-account `expense` transaction marked `isCardPaymentSettlement`; if not excluded, spend double-counted (purchase already counted when posted) | `isCardPaymentSettlement` excluded from flow; fee/extra leg is real spend |
| Refunds and reversals | Refund must reduce expense not income; reversal must remove exactly one effect, no double-reversal | Refund type nets expense in `categoryTotals`/`dailySpend`; `linked-payments.ts` reversal uses stored `linkedTransactionId`, no-op if already reversed |
| Lending repayments | `repaymentMade`/`repaymentReceived` map to expense/income but `isLendingRepayment` excludes from flow | `isExcludedFromFlow` checks `isLendingRepayment` |
| Investment contributions vs returns | Contributions are expense-like outflows; `currentValue` only from confirmed demat match; never XIRR; don't treat unrealized gain as income | `investment.ts` investedValue/currentValue; no XIRR; valuation only confirmed |
| Missing historical valuations | Year-end investment performance can't be computed without confirmed `currentValue`; must disclose not synthesize | `investment-valuation.ts` append-only confirmed evidence; UI shows none when unset |
| Incomplete financial periods | Year not complete (future dates, ungenerated occurrences) must be labelled year-to-date not full year | `periodContains` excludes future; YR6 completeness flag |
| Future-dated transactions | Must not leak into year totals | `periodContains` inclusive-start/exclusive-end |

## 4. Reuse rule (binding)

Year Review must reuse the single aggregation engine (`src/domain/services/aggregation.ts`): `flowTotals`, `categoryTotals`, `uncategorizedTotal`, `dailySpend`, `paymentMethodBreakdown`, `monthlyIncomeExpense`, `historicalNetWorth`/`historicalAccountBalance`, `balanceHistory`, `netWorthBreakdown`, `burnMetrics`, plus `replay.ts` and `dues.ts`. No screen-local math; no parallel aggregation engine. Period logic reuses `profile-stats.ts` `profilePeriod`/`profilePeriodStats`/`monthlySpending` and `dates.ts`. All money integer paise; display `Intl` INR `en-IN`; amounts masked per privacy setting (`amountsHidden`).

## 5. Dependencies on CC / TX / PX / investment milestones

- **TX (Transactions):** foundation for every YR milestone. Year Review reads transactions for the year period.
- **CC (Credit cards):** card outstanding at year start/end; card settlements excluded; card balance inverted (positive = debt).
- **PX (Periods/dates):** calendar-year and FY boundaries; inclusive-start/exclusive-end; `Asia/Kolkata`; future-date exclusion; 12-month occurrence horizon.
- **Investment (M1–M9):** yearly contributions, currentValue (confirmed only), disposals, distributions, transfers. Year Review consumes M-aggregates; does not reimplement FIFO/valuation.

Order: PX → TX → CC → YR1/YR2 → YR3/YR4 → YR5 (investment) → YR6/YR7/YR8 (cross-cutting guards).

## 6. Recommended execution batches

**Batch A — Foundation (PX + TX read):** wire `profile-stats.ts` period engine into a Year Review route; year navigation; calendar/FY toggle. Depends: PX, TX.
**Batch B — Core totals (YR1+YR2):** yearly income/expense/net flow; year-over-year comparison; exclusion summary (YR7 guard). Depends: Batch A, aggregation engine.
**Batch C — Breakdowns + net worth (YR3+YR4):** category/merchant/yearly trend; year-start/year-end net worth and change; card outstanding separate. Depends: Batch B, CC.
**Batch D — Investments + completeness (YR5+YR6):** yearly contributions vs currentValue; valuation-not-confirmed disclosure; incomplete-period flag; future-dated disclosure. Depends: investment M-aggregates, Batch B.
**Batch E — Edge guards + acceptance (YR7+YR8):** refunds/reversals/lending summary; golden tests; E2E for new route. Depends: all batches.

## 7. Acceptance criteria (per YR milestone)

Each milestone: TypeScript compiles; build succeeds; unit tests for new domain/period logic; E2E coverage for the new page (D-29 route rule + every new `src/app/` page needs Playwright); financial correctness per §7 invariants; amounts masked when `amountsHidden`; empty/loading/error states; no screen-local math; invariant `category totals + uncategorized == net expense` holds per year; apply→reverse no-op; transfers/lending/card-settlements excluded.

## 8. Checklist and docs discipline

- Preserve all 424 `docs/13-functional-feature-checklist.md` entries and statuses; this plan adds no entries.
- No new routes until implemented; this plan only identifies candidate routes (static query-param per D-29).
- No novel features or accounting policies; reproduce documented behavior only.
- Documentation-only artifact; commit on `yr0-year-review-audit` only; no push; no main advancement.

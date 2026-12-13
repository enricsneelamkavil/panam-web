# Investment model integration plan (B4.3c — planning only)

**Status:** planning document. **No application code, no schema migration, no DB change.** No live Gmail, real statements, production, push. Continue from `a9ff2de`. Focused inspection only; not a repository-wide audit.

This proposes the _minimum necessary_ model changes to safely support fractional holdings, security identity, cost basis, purchase/sale, realized/unrealized returns, dividends/distributions, charges/taxes, valuation history, multiple acquisitions, and incomplete histories — reusing existing models where possible, **not** a parallel investment subsystem. Nothing here is applied. Investment accounting policies MD01–MD13 (§5) are **ratified by the product owner** and bind any later implementation. Nothing in this document is a statutory tax-compliance guarantee.

---

## 1. Clarification of B4.3b.1 verification counts

Re-run on isolated disposable PostgreSQL 17 (migrations 001–013) + synthetic encrypted PDFs, Node 24.15.0, no live Gmail. **No unexplained failures.** The B4.3b.1 report's wording ("42 … but also 35/38") was imprecise; exact counts:

**Individual suites (real isolated PG + synthetic + component):**

| Suite                                                      | passed | failed | skipped |
| ---------------------------------------------------------- | ------ | ------ | ------- |
| `backend/unlock-proofs.test.ts` (B4.3b.1)                  | 4      | 0      | 0       |
| `backend/statement-integration.test.ts` (B4.2c)            | 18     | 0      | 0       |
| `backend/investment-imports.test.ts` (B4.3a)               | 6      | 0      | 0       |
| `backend/statement-imports.test.ts` (B4.2)                 | 7      | 0      | 0       |
| `src/components/email/investment-reviews.test.tsx` (B4.3b) | 7      | 0      | 0       |
| **Sum individual**                                         | **42** | **0**  | **0**   |

**Combined re-run** `unlock-proofs + statement-integration + investment-imports + statement-imports` with `PANAM_B431_TEST_URL`+`PANAM_B43_TEST_URL`+`PANAM_B42_TEST_URL`: **35 passed, 0 failed, 0 skipped** (=4+18+6+7).

The transient "38" was an intermediate run where `PANAM_B42_TEST_URL` wasn't passed (18 `statement-integration` **skipped** + 1 suite setup failure) _before_ `it.skipIf(!env)` gating was added; `statement-parsing` (3, non-PG) excluded from the combined backend count. With correct env, **no test is skipped/failed**. **B4.3b.1 full acceptance stands on these counts; no unexplained failure.** (Separately, repo base has 2 pre-existing unrelated `placeholder-page`/`reference-placeholder` failures, unchanged.)

---

## 2. Current model + integration — actual state (source-cited)

### 2.1 `Investment` domain model — `src/domain/models/entities.ts`

`Investment` (`entities.ts:198`): `instrumentType`, `name`, `amountMinor` (`Paise`, contribution amount; **integer paise**), `date`, `note`, `accountId?`, `linkedTransactionId?`, `isRecurring`, `isActive`, `isPaused`, `pausedDate?`, `cadence?`, `autopayEnabled`, `priorAmountMinor`, `currentValueMinor?`, `lastValuationDate?`, `upstoxHoldingName?`.

`InstrumentType` (`entities.ts:34`): `mutualFund|stock|epf|gold|silver|chitFund|recurringDeposit|platinum|other`. **No `isin`, no `symbol`, no `quantity`/`units`, no `costBasis`, no `acquisition*`, no `currency`, no `valuation` history field.**

`InvestmentOccurrence` (`entities.ts:219`): `parentId?`, `dueDate`, `expectedAmountMinor`, `actualAmountMinor?`, `isContributed`, `contributedDate?`, `isBounced`, `bouncedDate?`, `isPaused`, `pausedDate?`, `linkedTransactionId?`. **Contributions only — money, no units, no price, no purchase/sale kind.**

### 2.2 Repository + DB schema

- `src/data/repositories/investments.ts`: `create/put/update` (shallow patch merge + `touched`), `list`, `get`, occurrence `create/listByParent/remove`, `rebuildEvents`. No quantity/cost fields; `update` merges arbitrary patch but schema constrains.
- Local Dexie `investments` + `investmentOccurrences`.
- PostgreSQL `panam.investments` (`backend/migrations/001_ledger.sql:193`): same fields + `panam.nonnegative_paise` `amount_minor`, `prior_amount_minor`, `current_value_minor`, `last_valuation_date`, `upstox_holding_name`. `panam.investment_occurrences` (`001_ledger.sql:221`): `expected_amount_minor`, `actual_amount_minor`, contribution flags, `linked_transaction_id`. `panam.instrument_type`. **No quantity/ISIN/cost columns.**
- `panam.events` is **not** a cloud table; events are **derived locally** and rebuilt transactionally (`rebuildEvents`); cloud syncs source entities only.

### 2.3 Valuation + returns — `src/domain/services/investment.ts`

- `totalContributedMinor` (contributed `actual ?? expected`). `investedValueMinor`: recurring `priorAmount + contributed`, else `amountMinor`. **invested = contribution history only.**
- `investmentReturns` (`investment.ts:51`): `investedMinor`, `currentValueMinor`, `absoluteReturnMinor = currentValue − invested`, `percent`. **Returns shown only once a valuation exists; no XIRR/TWR; no realized vs unrealized split; no per-unit cost.**
- `currentValueMinor` **"comes solely from a confirmed demat valuation"** (`investment.ts` header); fallback `currentValue ?? invested`.
- `applyConfirmedDematValuation` (`src/data/repositories/demat-apply.ts`): explicit `confirmed`, safe-integer `currentValueMinor≥0`, sets `currentValueMinor`+`lastValuationDate`(+`upstoxHoldingName`), **invested + history untouched**, `rebuildEvents`.
- **Net worth** `netWorthBreakdown(accounts)` (`src/domain/services/aggregation.ts:148`): `available − cardOutstanding`. **Investments are NOT inside `netWorthBreakdown`.** Investment totals are separate (`totalInvested`/`totalCurrent = currentValue ?? invested`, `investment-screen.tsx`). `flowTotals` excludes `investment`/transfer/adjustment (`isExcludedFromFlow`).
- `projectInvestmentOccurrence` (`src/domain/events/projector.ts:99`): contributed occurrences → `MoneyEvent type:'investment'` (not income/expense). **Valuation changes emit no event.**

### 2.4 Purchase / contribution / redemption workflows

- `createInvestmentWithSchedule` (`investment-commands.ts`): create `Investment` + generate `InvestmentOccurrence`s; no unit/price.
- `markOccurrenceContributed` (`investment.ts`): mark occurrence contributed → `InvestmentOccurrence` + **`Transaction type:'expense'`** + `investment` event; `actualAmountMinor>0`. **A contribution = cash outflow once; not double counted.** No sale/redemption cash-in workflow on `Investment`.
- `setPaused`. No redemption/sale/unit-decrease model.

### 2.5 B4.3 investment extraction + approval

- `src/domain/import/investmentDocument.ts` (B4.3a): conservative deterministic extraction; `InvestmentCandidate`; kinds `holding-snapshot|investment-transaction|valuation-update|cash-flow-event`; **extracted in provenance: ISIN, securityName, assetType, exact source-decimal `quantity`, NAV/`unitPriceDecimal`, `unitPriceMinor`, `marketValueMinor`, `amountMinor`, `cashFlowMinor`, date/valuationDate, `transactionKind` (purchase/sale/dividend/charge/tax/other)**; `extracted|inferred|unavailable`; `matchDematInvestment`; flags `ambiguousMatch`, `quantityDiscrepancy`, `possibleDuplicate`. **Nothing fabricated.**
- `backend/investment-imports.ts` (B4.3a) + `panam.investment_imports`/`investment_review_lines` (`012`): owner-scoped; `commitWorkspaceCommand`; `lockWorkspace`; idempotent; **approval applies ONLY valuation update** (`currentValueMinor`+`lastValuationDate`); **purchase/sale/dividend/charge/tax review-only, not auto-applied.**
- `src/lib/investment-review.ts` + `src/components/email/investment-reviews.tsx` (B4.3b): UI.
- **B4.3b.1** `unlockToken`, `panam.unlock_proofs` (`013`), `documentType` `statement|investment`, `panam.statement_passwords` reuse, single-use/retry-safe.

### 2.6 V1/V2 backup serialization + restoration

- **V1** `src/data/backup/v1-codec.ts` `investmentSchema` `z.looseObject` (`:179`): `amount`, `priorAmount`, `currentValue`, `lastValuationDate`, `upstoxHoldingName`, etc.; **`looseObject` preserves unknown fields**; V1 legacy import + V1-compatible export (D-07). **No isin/quantity/cost in V1.**
- **V2** `src/data/backup/v2.ts` `investmentSchema` `z.strictObject` (`:200`): **strict** — unknown keys rejected; optional `currentValueMinor`, `lastValuationDate`, `upstoxHoldingName`. `paiseNonNeg`.
- `captureWorkspace`/`restore` transactional all-or-nothing; `syncTables.investments`. **Adding optional fields must keep V1 loose + V2-strict compatibility; old backups restore with new fields absent.**

### 2.7 Cloud sync + workspace commands

- `workspaceTables.investments`/`investmentOccurrences`. `applyChange` (`backend/sync.ts`): `encode`→snake_case; `decode` filters nulls; `managed` excludes server keys; **null-out removed fields**; `sync_tombstones`; `revision`. `commitWorkspaceCommand` (`lockWorkspace`, ordered `sync_changes`, `command_receipts`, atomic `rw`, rebuilt events). **Adding fields flows through `applyChange` automatically once in V2 schema; cloud columns need ordered migration.**

### 2.8 Upstox + demat matching

- `src/integrations/upstox.ts` `UpstoxHoldingDraft` `{name,symbol?,isin?,quantity,currentValueMinor,...}`; `currentValueMinor=round(qty*price*100)`. `matchDematInvestment`. **`isin` available from Upstox but not persisted on `Investment`.**
- `matchDematInvestment` (`src/domain/import/dematMatcher.ts`): name `similar` + `upstoxHoldingName`, `explicitInvestmentId`, `explicitConfirmationRequired`, **no persisted ISIN match**; `similarity` 1/0.5. `extractDematHoldings` (`dematParser.ts`). `applyConfirmedDematValuation`.
- B4.3a `reliableMatch`: unique exact name/`upstoxHoldingName` + ISIN-in-name + confirmed id; ambiguous→null; **no persisted ISIN.**

---

## 3. Actual limitations (from source)

1. **No per-unit holding model.** `Investment` tracks money (`amountMinor` contribution + `currentValueMinor`), not `quantity`/`units`. B4.3a preserves fractional units + NAV in candidate provenance but **cannot persist** them. Fractional investment units currently lost on approval.
2. **No security identity.** No `isin`, no `symbol`, no `exchange`, no `assetClass`. Only `name` + `upstoxHoldingName`. Matching is name-based; ambiguous flagged; ISIN extracted but not stored/matched on `Investment`.
3. **No acquisition cost / cost basis.** invested = contribution history (`amountMinor`+`priorAmount`+contributions). No per-acquisition `unitPrice`/`cost`, no lot tracking. Missing cost basis stays "unknown", **not fabricated**; `investedValueMinor` can't represent real per-unit cost for multiple acquisitions.
4. **No purchase/sale investment-transaction entity.** Contributions are `InvestmentOccurrence` + expense `Transaction`. No sale/redemption, no unit-count change, no realized gain. Purchase/sale are B4.3a review-only.
5. **Realized + unrealized returns limited.** `investmentReturns` = `currentValue − invested`, `percent`. No realized/unrealized split, no per-unit, no FIFO/average, no XIRR. **No realized-return calculation exists.**
6. **Dividends/distributions/charges/taxes not in investment model.** `cash-flow-event` extracted review-only; existing `Transaction` types (`income`/`taxAndFee`…) could record cash flow but **not linked** to investment; not auto-applied.
7. **No valuation history.** `lastValuationDate`+`currentValueMinor` = latest only. `applyConfirmedDematValuation` overwrites latest (confirmed). No `investment_valuations` series. (Prior values not retained; would need new entity.)
8. **Multiple acquisitions same security.** Two `Investment`s same name/ISIN possible (ambiguous) or one `Investment` with multiple contributions. No lot-level cost. `matchDematInvestment` picks unique-else-ambiguous.
9. **Incomplete history.** `currentValueMinor`/`lastValuationDate` optional; `investedValueMinor` falls back; returns null until valuation; **no fabrication.** `applyConfirmedDematValuation` preserves invested.
10. **Net worth.** investments not inside `netWorthBreakdown`; valuation not income; no inflation; but also **not currently summed into `netWorthMinor`.**
11. **Money precision.** `Paise` integer; **fractional UNITS need separate exact decimal** (not paise); NAV>2-decimal not paise-representable; B4.3a preserves source string; `unitPriceMinor` only when exactly 2-decimal. No floating money.

---

## 4. Proposed MINIMUM model changes (reuse first; nothing applied)

**Principle:** reuse `Investment` + `InvestmentOccurrence` + `Transaction` + derived `MoneyEvent`; add **optional** fields + one new child entity for lots/transactions + one for valuation history; keep integer paise + separate exact-unit decimal; never fabricate. **Do not rewrite `Investment`.**

### 4a. `Investment` additions (all optional; backward compatible)

| Field             | Type                                                              | Purpose                                                                          | Reuse                                                                 |
| ----------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `isin?`           | string                                                            | reliable security id                                                             | `matchDematInvestment`, `applyConfirmedDematValuation`, Upstox, B4.3a |
| `symbol?`         | string                                                            | ticker/exchange symbol                                                           | matching                                                              |
| `assetClass?`     | string                                                            | finer type (debt/equity/etf…)                                                    | optional; `instrumentType` retained                                   |
| `currency?`       | "INR"                                                             | future-proof; **INR-only today**                                                 | —                                                                     |
| `quantity?`       | `UnitDecimal` (exact decimal string/number-scaled, **not Paise**) | current fractional holding (snapshot cache; source-of-truth = lots/transactions) | B4.3a                                                                 |
| `costBasisMinor?` | Paise                                                             | total acquisition cost when known; **null=unknown, never fabricated**            | invested calc                                                         |

Keep `amountMinor`, `priorAmountMinor`, `currentValueMinor`, `lastValuationDate`, `upstoxHoldingName`, `instrumentType`, `linkedTransactionId`. **No required new field.**

**Unit precision:** `Paise` integer for money; **`UnitDecimal`** for fractional units (exact, no float; e.g. scaled `numerator/denominator` or decimal string). NAV/unit-price as exact decimal + optional `Paise`; `marketValueMinor` `Paise`.

### 4b. New `InvestmentLot` / `InvestmentTransaction` entity (smallest; don't overload occurrences)

Rather than force contributions into `InvestmentOccurrence`, add **`InvestmentTransaction`** (name TBD; owner-approval) child of `Investment`, synced `investmentTransactions`, ordered, `linkedTransactionId`, `commandId` idempotency, `sourceLinkage`.

`kind`: `purchase|sale|dividend|distribution|charge|tax|transfer_in|transfer_out` (cash-flow split). Fields: `investmentId`, `isin?`, `date`, `settlementDate?`, `quantity` (`UnitDecimal`, signed by kind; sale negative/or explicit kind), `unitPriceDecimal?`, `unitPriceMinor?`, `grossMinor?`, `chargesMinor?`, `taxesMinor?`, `netCashFlowMinor` (`Paise`, signed), `cashAccountId?`, `realizedGainMinor?` (computed, owner-policy), `source*`, `confirmed`.

**`InvestmentOccurrence` retained** for recurring contribution scheduling (don't conflate). A purchase occurrence → `InvestmentTransaction purchase` + existing expense `Transaction` **once** + `investment` event; **no double count.** ### 4c. New `InvestmentValuation` entity (valuation history)

`investmentValuations` child: `investmentId`, `valuationDate`, `unitPriceDecimal?`, `unitPriceMinor?`, `marketValueMinor`, `quantitySnapshot?`, `source`, `confirmed`, `lastValuation...`. **Derived `currentValueMinor` = latest confirmed valuation; history append-only; valuation NOT income/expense; no silent overwrite (explicit confirmation).** Reuse `applyConfirmedDematValuation`.

### 4d. What reuses existing vs genuinely new

- **Reuse:** `Investment`, `InvestmentOccurrence`, `Transaction`, `MoneyEvent`, `Paise`, `applyConfirmedDematValuation`, `commitWorkspaceCommand`, `matchDematInvestment`, `statement_passwords`, `unlock_proofs`, B4.3a candidate provenance, `panam.investment_imports`.
- **New (minimum):** optional `Investment.isin/symbol/quantity/costBasisMinor`, `UnitDecimal`, `InvestmentTransaction`, `InvestmentValuation`, synced tables. **No new investment subsystem; no parallel matching.**
- **Dividends/charges/taxes** can reuse `Transaction` + `investment`-link; **no new model** beyond `InvestmentTransaction.kind`.

---

## 5. Ratified investment accounting policies (MD01–MD15)

The product owner has explicitly approved investment accounting policies MD01–MD12. MD13–MD15 are additional owner-approved policies (MD13 is the simplicity constraint; MD14 undated valuation precedence; MD15 same-date valuation conflicts). These are **application accounting conventions, not a statutory tax-compliance guarantee**. They bind any later implementation of the investment model; nothing in this section is applied to code or schema by this document.

| ID | Policy |
|----|--------|
| **MD01** | **Cost basis:** FIFO within each holding account. Do not combine acquisition lots across unrelated accounts. |
| **MD02** | **Holding structure:** One security holding per investment account, with multiple acquisition lots. Preserve existing investment IDs. Do not enforce owner-wide ISIN uniqueness. |
| **MD03** | **Decimal precision:** Exact decimal strings and deterministic arithmetic for units and NAV. Monetary totals remain integer paise. |
| **MD04** | **Charges:** Direct acquisition charges increase acquisition cost. Direct disposal charges reduce net sale proceeds. Preserve gross amounts and individual charges. |
| **MD05** | **Taxes:** Track actual tax amounts separately with explicit classifications. No automatic tax-liability calculation. |
| **MD06** | **Dividends:** Cash dividends are linked income. Reinvestment requires an explicit acquisition operation without duplicate cash flow. |
| **MD07** | **Transfers:** Same-owner investment transfers preserve units, acquisition dates and cost basis. No artificial sale, income or profit. |
| **MD08** | **Valuation history:** Retain confirmed historical valuations. Current value derives from the latest eligible valuation date, not simply the latest import. |
| **MD09** | **Returns:** Separate realized gains, unrealized gains and distributions. Defer XIRR and TWR. |
| **MD10** | **Legacy investments:** Preserve existing contributions, IDs, relationships and valuations. Missing units, ISIN and acquisition cost remain unknown until explicitly confirmed. |
| **MD11** | **Net worth:** Retain existing account-based net worth. Separately display investment-inclusive net worth where valuations are reliable and not double-counted. |
| **MD12** | **Scope:** INR only. Defer corporate actions, foreign currency, live market prices and automated tax reporting. |

### MD13 — Simplicity constraint (owner requirement vs proposed engineering interpretation)

**Owner requirement (explicit):**

> "Keep policies as simple as possible as to avoid unnecessary complexity."

**Engineering interpretation (proposed, MD13):** Distinct from the owner's quoted requirement above, the following engineering reading is proposed for implementation discipline. It is **not** owner-approved wording and must not be attributed to the owner:

- Fixed accounting conventions rather than configurable accounting engines.
- Extend existing models and workflows; no unnecessary abstraction or parallel investment subsystem.
- Minimal user-facing configuration.
- Progressive disclosure of advanced details.
- No speculative features.
- No weakening of financial integrity, security, precision, migration, backup or synchronization safeguards.

MD13 is a cross-cutting constraint applied to MD01–MD12 and to the §6 integrity rules; it is not itself an accounting policy and does not relax any safeguard.

### MD14 — Undated valuation precedence (owner-approved)

- Preserve existing undated legacy valuations.
- New undated evidence cannot supersede an established dated confirmed valuation.
- Where no dated confirmed valuation exists, an explicitly approved undated value may be retained as an undated snapshot.
- Never fabricate valuation dates.

### MD15 — Same-date valuation conflicts (owner-approved)

- Preserve conflicting evidence records.
- Retain the previously accepted value while the conflict is unresolved.
- Explicitly distinguish a conflicted valuation from an unambiguous valuation.
- Do not select a winner using import order or arbitrary source priority.
- Allow deliberate manual confirmation to resolve the conflict without deleting historical evidence.
- Do not introduce a separate history-management interface.

---

## 6. Financial integrity rules (implements MD01–MD15)

These rules operationalize the ratified policies MD01–MD15. None relaxes a financial-integrity, security, precision, migration, backup or synchronization safeguard.

- **Integer money** `Paise`; **fractional units separate** exact `UnitDecimal`; no floats; `Math.round(x*100)` only at import boundary.
- **Source entities authoritative; `events` derived**, rebuilt transactionally; **one aggregation engine**; valuation not event.
- **No fabrication:** missing ISIN/quantity/cost → null/unknown; incomplete history stays incomplete; no inferred purchase; no synthesized transaction; no fabricated realized return.
- **Holding snapshot ≠ purchase. Valuation update ≠ income/expense.** No `currentValueMinor` change creates a `Transaction`/cash-flow.
- **No duplicate holdings/transactions:** unique security match (ISIN/account+symbol/name) + explicit confirmation; no silent merge; `UNIQUE` + `sync_tombstones`; **idempotency keys + `command_receipts` + `lockWorkspace` + ordered `sync_changes`; repeated + concurrent approval no-op; single-use unlock proof.**
- **No double-counted contributions:** `InvestmentOccurrence` contribution → one `Transaction` + one `investment` event; contribution not also `InvestmentTransaction purchase` unless explicitly mapped; `isExcludedFromFlow`.
- **No inflated net worth:** valuation not income; no extra transaction; decide explicitly whether investments enter `netWorthBreakdown` (currently separate); no double counting contribution + valuation; `currentValue ?? invested` fallback not summed twice.
- **No incorrect realized returns:** realized only on confirmed sale with matched acquisition under owner-approved cost-basis policy; charges/taxes applied per policy; missing cost → not shown.
- **Not silently overwrite holdings:** `applyConfirmedDematValuation`-style explicit confirmation; `revision` + conflicts.

### Remaining technical specifications (unresolved — do not silently decide)

MD01–MD12 resolve the owner-level accounting policies above. The following detailed technical specifications remain **unresolved**; they must not be silently decided during implementation and each requires a separate documented decision before the affected milestone:

1. **Decimal precision bounds:** maximum significant digits / scale for `UnitDecimal` units and NAV; paise bounds for monetary totals.
2. **Rounding boundaries and residual allocation:** how acquisition/disposal remainders are allocated across lots under FIFO; rounding mode at each arithmetic step.
3. **Deterministic FIFO ordering:** tie-break rule for lots acquired on the same date (e.g., lot creation order, transaction ID, timestamp).
4. **Partial disposal cost allocation:** which lots are consumed and how residual lot cost is carried when only part of a lot is sold.
5. **Same-date valuation precedence:** which confirmed valuation wins when multiple valuations share the latest eligible valuation date.
6. **Incomplete legacy acquisition history:** treatment of legacy `Investment`s with unknown units/ISIN/cost; explicit backfill only, no fabrication.
7. **Backup and synchronization schema compatibility:** V1 loose / V2 strict / Dexie / PostgreSQL column ordering and nullable handling for new investment fields; restore behavior when fields are absent.
8. **Prevention of contribution/purchase double counting:** guarantee that an `InvestmentOccurrence` contribution → one `Transaction` + one `investment` event is not also recorded as an `InvestmentTransaction purchase` unless explicitly mapped.

---

## 7. Backward-compatible migration strategy (proposed; no migration written)

**Ordered, additive, reversible.**

1. **Domain/V2:** add `Investment` optional fields + `UnitDecimal`; `investmentTransactions` + `investmentValuations` optional arrays default `[]`.
2. **V2 strict:** add optional keys (not required); old V2 restores. **V1 loose:** `looseObject` already preserves unknown; no break; V1-compatible export + legacy import (D-07).
3. **Local Dexie:** ordered `.upgrade()`, `meta.schemaVersion`, `SCHEMA_VERSIONS`, new tables `investmentTransactions`/`investmentValuations` default empty; existing `investments` rows unchanged + usable without new fields; `rebuildEvents`.
4. **PostgreSQL:** new ordered migration `0NN_investment_*.sql`: `ALTER TABLE panam.investments ADD COLUMN isin text NULL`, `symbol`, `quantity <unit-decimal> NULL`, `cost_basis_minor panam.safe_integer NULL`; new `panam.investment_transactions`, `panam.investment_valuations` with owner RLS `owner_only`, `panam_app` grants, `sync_tombstones`, ordered. **Existing rows null → no fabrication; nothing required.**
5. **Cloud sync:** `workspaceTables` + `syncTables` + `applyChange` + `decode`/`encode` flow; `captureWorkspace`/`restore`; `commitWorkspaceCommand`.
6. **Cloud hydration:** `hydrateWorkspace`/`publishWorkspace`; new tables; existing owners hydrate unchanged.
7. **Offline outbox:** `hasQueuedWorkspaceChanges`/`workspace-sync` + durable `commitWorkspaceCommand` ids + `sync_tombstones` + conflict review; new commands additive.
8. **Cross-device:** ordered `sync_changes` + `revision`; convergence.
9. **Rollback/recovery:** additive migration reversible; `migrate.mjs` checksums + `rollback.test.ts`; backup before; existing data never lost; `repairOrphans` NOT implemented; no silent repair.
10. **No data fabrication** during migration; existing investments without ISIN/quantity/cost remain valid.

---

## 8. Risks + alternatives

- **Scope creep** vs minimum: prefer optional fields + 2 small child tables over rewrite.
- **Cost-basis correctness** hardest + **owner policy**; defer until decisions approved.
- **Double counting** contribution + purchase + valuation; strict event/aggregation rules.
- **Matching ambiguity** (name vs ISIN); no silent merge.
- **Migration complexity** V1 loose vs V2 strict + sync + offline; additive + reversible + tests.
- **Unit precision** fractional + NAV>2dec; `UnitDecimal`, not `Paise`.
- **Alternative considered:** keep valuation-only (B4.3a) and NOT add purchase/sale — but requirement asks plan for them; proposed minimal `InvestmentTransaction`.
- **Alternative:** single `Investment` per security + lots (4b) vs multiple `Investment`s; defer to owner.
- **Alternative:** don't add valuation history (use `lastValuation`); but requirement asks; proposed additive.

---

## 9. Implementation sequence (small, independently verifiable milestones; preserve B3/B4.2/B5)

**Investment accounting policies MD01–MD13 are owner-ratified (§5).** Milestones M1–M9 below preserve their numbering and may proceed in order; no app code is applied by this document.

- **M1 Security identity (no financial change).** Add optional `Investment.isin/symbol`, `matchDematInvestment` ISIN match, V1/V2 + Dexie + PG additive + sync + round-trip. Tests: old data valid; ambiguous; no behavior change.
- **M2 Unit precision + cost-basis fields (optional; no auto use).** `UnitDecimal`, `quantity?`, `costBasisMinor?`. Tests fractional; missing; migration; no fabrication.
- **M3 Valuation history.** `InvestmentValuation`, append-only, latest-confirmed derive, keep `applyConfirmedDematValuation`. Tests no income/expense; no silent overwrite; concurrency.
- **M4 Purchase accounting.** Extend the holding's acquisition lots. Keep reported gross and exact units and price, and require an explicit choice between calculated and reported gross when they disagree. Add itemized direct charges after rounding gross once. Historical evidence leaves cash and contribution totals alone. A new funded purchase adds one linked debit classified as investment. An existing payment can be linked only through confirmed provenance on the same holding, with no additional debit or contribution. Use lot identity and existing workspace receipts for retries. Preserve the V1 format and store purchase evidence and links in V2. See [M2 acquisition arithmetic](investment-m2-acquisition.md) for the established bounds and completeness rules.
- **M5 Sale + realized returns.** Confirmed partial or full sales use holding-specific FIFO, direct disposal charges, and separately reported realized returns. See [M5 disposal evidence and constraints](investment-m5-disposals.md).
- **M6 Dividends/distributions/charges/taxes** (MD04–MD06).
- **M7 Transfers between investment accounts** (MD07).
- **M8 B4.3 approval expansion** to purchase/sale using M4–M7 + reuse unlock/single-use.
- **M9 Net-worth decision** (investments inclusion).

### M4 purchase persistence

The holding keeps the lot, the reported gross, the selected authoritative gross for a discrepancy, and each recorded direct charge. The exact decimal inputs reproduce the calculated gross. A historical purchase can retain unknown total cost when charges are incomplete. A payment-backed purchase requires a confirmed positive total and a complete charge list. Recording a purchase does not attest that the holding’s entire acquisition history is known.

A funded purchase uses the lot ID as the debit ID. The debit projects one investment event and contributes once to invested value. Historical purchases leave the original invested amount alone. An existing purchase link requires an exact amount match and a single established payment relationship on the holding. Its original payment, event and contribution history retain their existing meaning.

Migration `021_investment_purchase.sql` adds transaction provenance. The lot evidence uses the existing acquisition JSON and IndexedDB record. V2 retains the evidence and the link. V1 remains a legacy-format export. Ordinary edits that would invalidate confirmed purchase evidence or a linked debit are blocked. Purchase reversal and editing recorded purchase evidence are outside M4.

### Required tests per milestone

- **Unit:** schema round-trip; `UnitDecimal` precision; `investedValueMinor`/`investmentReturns`; cost-basis; realized; no-fabrication; `applyChange` encode/decode; V1/V2.
- **Integration:** `commitWorkspaceCommand` atomic; events rebuild; sync pull ordering.
- **Migration:** ordered + reversible; V1 legacy; V2; cloud; Dexie; hydration; rollback; checksums; old investments valid.
- **Concurrency:** repeated + concurrent approval; `lockWorkspace`; `sync_tombstones`; conflict; single-use proof; no duplicate.
- **Financial reconciliation:** contribution-once; valuation-not-cashflow; net-worth; no double count; exact paise + units; source
- Preserve all outstanding **B3**, **B4.2/B4.2c**, **B4.3**, **B5** requirements.

---

## 10. Acceptance criteria (for any later implementation; not claimed)

- Optional new fields; **existing investments remain valid without ISIN/quantity/cost/history**; nothing fabricated.
- Fractional units exact + integer paise; no floats.
- Security matching reliable + ambiguous; no silent merge/overwrite.
- Valuation explicit + not cash flow; contribution once; no duplicate; no inflated net worth.
- Realized/unrealized + dividend + charge + tax per **owner-approved** policy.
- Backward-compatible V1 + V2 + Dexie + PG + hydration + outbox + cross-device + rollback.
- Atomic `commitWorkspaceCommand` + ordered sync + idempotency + owner isolation + `unlock_proofs`.
- Focused unit + real-PG + migration + concurrency + reconciliation tests; no regression.
- **This B4.3c document changes nothing.**

---

## 11. Explicitly NOT done here

No application code change, no schema migration, no model change, no live Gmail, no real statements, no production/deploy/push, no new parser/OCR, no new investment subsystem, no financial-policy decision. Outstanding **B3 hosted/live**, **B4.2/B4.2c**, **B4.3**, **B5** verification preserved.

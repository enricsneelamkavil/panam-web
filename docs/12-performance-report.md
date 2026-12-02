# Checkpoint 2C — Persistence Performance Benchmarks

**Objective.** Measure performance/scalability of the existing domain + persistence architecture on realistic synthetic
data. **No app UI, no financial-rule change, no schema change, no architecture redesign, no new production
dependencies, no speculative optimization.** No original iOS. No Checkpoint 2D. **No Phase-2 completion.**

**Benchmark tooling (reproducible):**

- `npm run bench` — `vitest run --config vitest.bench.config.ts` → `bench/persistence.test.ts`. **Node + fake-indexeddb
  (SIMULATED IndexedDB; NOT actual browser).** Writes `docs/_perf-node-fake-indexeddb.md`, `docs/_perf-node-fake-indexeddb.json`.
- `npm run bench:browser` — `npm run build && node scripts/bench-browser.mjs`. **ACTUAL BROWSER** native IndexedDB in
  page via Playwright; serves `out/` static export; **Chromium + WebKit**. Writes `docs/_perf-browser.md`, `docs/_perf-browser.json`.
- Deterministic generator `bench/generate.ts`. **Bounded timeouts** (`240s`/`600s`, `Promise.race` + `clearTimeout`);
  incomplete recorded (`incomplete` count); **not** part of `npm run verify`.
- `npm run verify` (`typecheck`+`lint`+`test:coverage`+`build`) + `npm run test:e2e` separate.

---

## 1. Benchmark environment

|                      |                                                                                                                                                                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hardware**         | Apple M3 Pro; 12 cores; 36 GiB RAM (macOS `sysctl`); arm64                                                                                                                                                                                                             |
| **Operating system** | macOS 26.6.2 (Darwin 25.6.0, build 25G83)                                                                                                                                                                                                                              |
| **Node (pinned)**    | v24.15.0 (`.nvmrc`; ran with `nvm v24.15.0`) for `npm run verify`, `npm run bench`, `npm run build`, `npm run test:e2e`; ambient `node` v25.9.0 not used                                                                                                               |
| **npm**              | 11.18.0; Node range `^22.22.2                                                                                                                                                                                                                                          |     | ^24.15.0 |     | >=26.0.0`; Node 25 rejected |
| **Vitest**           | 5.1.2; **fake-indexeddb** (Node simulation; NOT actual browser); `fake-indexeddb/auto`                                                                                                                                                                                 |
| **Actual browser**   | Playwright; **Chromium 159.0.8154.6**; **WebKit 27.2** (Safari 605.1.15 UA; `webkit`); `out/` static export served `python3 -m http.server 3100/3101`; headless. `navigator.storage.persisted=false`; quota Chromium ~10.7 GB / WebKit 1 GB (reported, not guaranteed) |
| **App**              | Panam Web; Dexie/IndexedDB; React 19/Next 16 static export; commit `7863621` baseline + benchmark tooling                                                                                                                                                              |
| **Not claimed**      | no real-browser tab-kill; no multi-tab concurrency here; no statistically-rigorous percentiles; no real data                                                                                                                                                           |

**Warm-up + repetition.** Per-op **warmup = 1**; **reps = 5** (light), **3** heavy (`apply`, `scanOrphans`, `scanAmounts`,
`rebuildEvents`, `restore`, `init`, …); single-shot (`reps=1`) for mutating populate/export/restore + `scanOrphans`/
`runIntegrityCheck`. **Median + min/max reported**; **not** statistically-meaningful percentiles from small samples.
**Bounded timeout** `240s` per op, `600s` suite. `incomplete=0` in runs. Browser `page.evaluate` separate DB
`panam-bench`.

---

## 2. Dataset characteristics (deterministic, synthetic, no real data)

`bench/generate.ts`; `mulberry32` PRNG; same `seed(0xC0FFEE ^ size)` + size ⇒ identical. **Integer paise** (`Paise`);
no `parseFloat`. **Valid relationships**: `parentId`→parents; `linkedTransactionId` absent (no fabricated payments);
`refundedTransactionId`→earlier tx; `transactionId`→transactions; `personId`→people; `accountId`→accounts; `categoryId`
→categories; `toAccountId`≠source; `splitAllocations` reconcile `myPortionMinor`; **`type` distribution** ~58% expense,
14% income, 8% selfTransfer, 3% cashWithdrawal, 5% refund, 3% interest, 3% dividend, 2% taxAndFee, 2% adjustment;
**adjustment ~2% signed ±**; expense→creditCard ~25%; paidByPerson ~5%; paymentMethod ~3%; merchant ~2%; split ~8%;
isLendingRepayment ~3%. **Asia/Kolkata `localDate`, epoch-ms `occurredAt`.**

| size (tx)   | accounts | credit cards | events  | recurringPayments | recurringOccurrences | investments | investmentOccurrences | emiInstallments | loanInstallments | splitAllocations | backup bytes | bytes/tx |
| ----------- | -------- | ------------ | ------- | ----------------- | -------------------- | ----------- | --------------------- | --------------- | ---------------- | ---------------- | ------------ | -------- |
| **1,000**   | 7 (4+3)  | 3            | 1,237   | 10                | 240                  | 5           | 60                    | 24              | 60               | 57               | 447,958      | 448      |
| **10,000**  | 7        | 3            | 11,075  | 50                | 1,200                | 20          | 240                   | 60              | 120              | 485              | 3,919,078    | 392      |
| **50,000**  | 7        | 3            | 55,355  | 250               | 6,000                | 100         | 1,200                 | 300             | 600              | 2,353            | 19,613,073   | 392      |
| **100,000** | 7        | 3            | 110,800 | 500               | 12,000               | 200         | 2,400                 | 600             | 1,200            | 4,656            | 39,241,814   | 392      |

**Realistic also:** ~20 preset categories; 2 people; recurring `cadence` daily/monthly/quarterly/halfYearly/yearly;
recurring ~70% paid + `isIncome`; investments `instrumentType`, `priorAmountMinor`, `currentValueMinor`, `cadence`,
`autopay`; EMI `tenure`, `monthly`, `principal`, paid; loans `principal`, `emi`, `tenure`, `account`, paid;
`cardPayments`/`lendingEntries` structurally supported (empty in generator; scan covers tables); **derived `events`
rebuilt**. **Account types** bank/cash/wallet/creditCard; **card inverted** (positive=debt).

---

## 3. Results

**Units ms (median; min–max in `_perf-node-fake-indexeddb.md`).** Full tables: `docs/_perf-node-fake-indexeddb.md`, `docs/_perf-node-fake-indexeddb.json`,
`docs/_perf-browser.md`, `docs/_perf-browser.json`.

### 3A. ACTUAL BROWSER native IndexedDB (Playwright; Chromium 159 + WebKit 27.2; NOT simulated)

_App-domain ops are measured in Node/fake-indexeddb (§3B), separately; here **native IDB** scaling in real browser._

**Chromium — `bulk-insert` → `date-range-full`/`account-filter` (ms):**

| size    | init | bulk-insert | page-50 cursor | getAll+slice | date-range-1mo | date-range-full | account-filter | category-filter | storage    |
| ------- | ---- | ----------- | -------------- | ------------ | -------------- | --------------- | -------------- | --------------- | ---------- |
| 1,000   | 0.6  | 14.9        | 1.6            | 15.4         | 0.2            | 17.3            | 2.6            | 0.3             | 888,832    |
| 10,000  | 0.7  | 209.5       | 1.7            | 148.0        | 0.7            | 158.5           | 22.6           | 2.8             | 6,578,176  |
| 50,000  | 0.6  | 808.1       | 1.7            | 732.5        | …              | …               | …              | …               | 31,117,312 |
| 100,000 | …    | …           | 1.7            | …            | …              | …               | …              | …               | …          |

**WebKit 100k (ms; `webkit` 27.2):** init ~1; bulk-insert 3,107; **page-50 cursor 2**; getAll+slice 208; date-range-1mo
1; date-range-full 522. storageUsage 75,337,185; quota 1,048,576,000. **persisted=false.** No incomplete. (Chromium
100k full rows in `_perf-browser.md`.)

**Native paginated page-50 (`openCursor` + stop at 50, `localDate` index) is FLAT ~1.6–2 ms across 1k→100k.**
`getAll`-then-slice + `date-range-full` scale ~O(N). Full `_perf-browser.md`.

### 3B. Node + fake-indexeddb SIMULATED (NOT actual browser)

| op (ms)                                                                     | 1,000 | 10,000 | 50,000     | 100,000     |
| --------------------------------------------------------------------------- | ----- | ------ | ---------- | ----------- |
| **database-init**                                                           | 3.17  | 2.35   | 2.36       | 2.33        |
| **bulk-insert `applyParsedBackup`** (clear+insert+rebuild+verify, one `rw`) | 110.6 | 967.8  | 6,457.6    | 16,946.5    |
| **paginated** first-page-50 `listByDateRange`+slice                         | 2.98  | 29.6   | 194.7      | 429.0       |
| paginated list+slice-50                                                     | 1.65  | 16.9   | 99.9       | 194.5       |
| list-orderBy-then-slice-50                                                  | 2.44  | 29.9   | 186.3      | 414.9       |
| **date-range 1-month**                                                      | 0.13  | 1.08   | 6.61       | 18.1        |
| **date-range full**                                                         | 2.41  | 29.9   | 193.5      | 434.6       |
| **account-filter `listByAccount`**                                          | 0.49  | 5.72   | 37.1       | 77.7        |
| **category-filter `categoryId`**                                            | 0.20  | 1.98   | 11.9       | 27.5        |
| **balance reconstruction `recalculateBalances`**                            | 1.80  | 19.8   | 105.8      | 214.7       |
| apply+reverse 1k loop                                                       | 0.13  | 0.12   | 0.12       | 0.13        |
| **monthly income/expense `flowTotals`**                                     | 0.13  | 1.27   | 4.10       | 7.71        |
| **`monthlyIncomeExpense` 24-mo**                                            | 0.94  | 8.44   | 32.4       | 73.5        |
| **category spending `categoryTotals`**                                      | 0.16  | 1.01   | 4.72       | 9.59        |
| **net worth `netWorthBreakdown`**                                           | 0.03  | 0.02   | 0.02       | 0.02        |
| **events `rebuildEvents`**                                                  | 46.4  | 444.1  | 3,816      | 10,189      |
| events `collectEventDrafts`                                                 | 3.50  | 30.3   | 155        | 306.8       |
| events `scanEventsDrift`                                                    | 6.51  | 63.1   | 343.6      | 739.0       |
| **V2 export**                                                               | 4.82  | 37.3   | 199.5      | 379.4       |
| **V2 parse+validate**                                                       | 4.16  | 38.3   | 181.0      | 368.5       |
| **V2 atomic restore** (single `rw`, no rollback, verify inside)             | 183.8 | 2,069  | 26,221     | **105,294** |
| **integrity `scanAmounts`**                                                 | 5.23  | 55.2   | 290        | 600         |
| **integrity `scanOrphans`**                                                 | 53.2  | 852.6  | **18,930** | **82,045**  |
| **integrity `runIntegrityCheck`**                                           | 71.2  | 1,088  | **20,426** | **87,317**  |

**Memory (Node; not browser storage).** `rss` ~322→715→2,773→3,028 MB; `heapUsed` ~171→284→1,270→1,191 MB; grows with
N + full materialization. Browser `navigator.storage.estimate` separate (§3A).

**Backup file sizes.** V2 deterministic sorted-keys JSON; ~**392–448 bytes/tx**; 100k→**~38 MB**; 50k→~19 MB; restore
**rejects invalid money pre-write** (2B.1) but file ~full DB; memory holds full JSON + parsed + rows. Storage estimate
browser `storageUsageBytes` (Chromium ~31 MB @50k, ~6.6 MB @10k; WebKit ~75 MB @100k).

---

## 4. Actual browser vs simulated measurements

- **§3A actual browser** (Chromium 159 + WebKit 27.2; headless Playwright; `navigator.storage.estimate`; `performance.now`)
  **native IndexedDB**; **not** app-domain ops; no app UI added.
- **§3B Node + fake-indexeddb SIMULATED** full app `transactionsRepository`, `applyParsedBackup`, `restoreBackup`,
  `exportV2Backup`, `parseV2Backup`, `recalculateBalances`, `rebuildEvents`, `runIntegrityCheck`, `scanOrphans`,
  `scanAmounts`, `scanEventsDrift`, `flowTotals`, `monthlyIncomeExpense`, `categoryTotals`, `netWorthBreakdown`, balance.
- **Not representing simulated IndexedDB as actual browser.** Browser vs Node magnitudes differ; both recorded.
- **`npm run test:e2e`** (Chromium + mobile-safari WebKit) separate correctness, not perf.

---

## 5. Performance budget compliance (`docs/09-web-architecture.md` §19 + Q-6)

**Existing budgets.** §19: Initial JS ≤200 KB gzip/route; TTI ≤3s mid-4G; transaction list **virtualize >200**; charts
lazy; PDF/OCR worker; **Dexie writes batch per user action, no per-keystroke**; **live queries narrow ranges, avoid
full-table scans**; images. Q-6: **~50k transactions, 100k headroom**.

**No explicit numeric ms budget for any persistence operation.** (No target for `scanOrphans`, `rebuildEvents`,
`restore`, `export`, `recalculateBalances`, aggregation.) **Missing targets reported separately (§6).**

**Assessment:**

| Budget                                                                 | Measured                                                                                                                                                                                                                                                                                                                             | Verdict                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| **Q-6 ~50k + 100k headroom**                                           | 50k + 100k work; no correctness failure; 100k integrity/restore ~seconds; **scaling O(N) + full scans**                                                                                                                                                                                                                              | **Functionally meets; performance headroom concern** at 100k for integrity/restore, not a hard budget    |
| **Live queries narrow ranges; avoid full-table scans**                 | `listByDateRange`(indexed)/`listByAccount`/`categoryId` indexed narrow **fast**; **but `scanOrphans`/`recalculateBalances`/`scanAmounts`/`rebuildEvents`/`scanEventsDrift`/`export`/`restore` full-table** (measured); `monthlyIncomeExpense` rescans per month (O(M·N) though cheap); `scanOrphans` **re-reads `transactions` ~6×** | **Informational ops inherently full; live app paths narrow; no automatic repair.** No new budget imposed |
| **Dexie writes batch; no per-keystroke**                               | `applyParsedBackup` batched `BATCH_SIZE=5000`; one `rw`; bulk restore; not measured per-keystroke (not app UI)                                                                                                                                                                                                                       | **Consistent**                                                                                           |
| **Transaction list virtualize >200**                                   | not measured (no UI; app `listByDateRange` full-range + UI virtualize); native page-50 ~2ms                                                                                                                                                                                                                                          | **Not assessed**                                                                                         |
| **Initial JS ≤200KB gzip; TTI≤3s 4G; charts lazy; PDF worker; images** | `npm run build` ok; **not measured here** (no UI perf; `docs/09-web-architecture.md` §19)                                                                                                                                                                                                                                            | **Not assessed (no app-perf benchmark; restriction)**                                                    |

---

## 6. Confirmed bottlenecks (measured) + missing targets

**Confirmed (measured, NOT theoretical):**

1. **`scanOrphans` ~82s @100k / ~19s @50k** (Node fake-idb). **Re-reads `db.transactions.toArray()` ~6×** (5 txn FKs +
   events) + all tables + targets. Biggest single. `runIntegrityCheck` ~87s @100k. **Read-only**, on-demand `/health`/
   restore-verify; **not silently repaired.**
2. **`v2-atomic-restore` ~105s @100k** (Node fake-idb; ~26s @50k). `applyParsedBackup` ~17s + **`verifyRestore`
   `scanOrphans` + `scanAmounts` + `scanEventsDrift` + `recalculateBalances`** + rebuild. single `rw`. (WebKit bulk-insert
   3.1s native; app-level restore Node...).
3. **`applyParsedBackup`/`rebuildEvents`** ~10–17s @100k; `rebuildEvents` full `collectEventDrafts` + clear + bulk.
4. **V2 backup ~38 MB @100k** + `JSON.parse` + `sortedStringify` + **full in-memory** + `scanAmounts`/`scanOrphans`;
   `exportV2Backup` ~379ms but **memory bottleneck** + file size; `restoreBackup` holds backup JSON + parsed + DB rows.
   Memory `rss` ~3 GB @100k (Node; + full JSON ~38MB string + object).
5. **`listByDateRange` full-range read + slice** for "first page 50" ~429ms @100k (app has no page cursor);
   `getAll`+slice ~200ms; **native `openCursor`+stop-at-50 ~2ms (actual browser)**. `account-filter`/`category`-filter
   indexed ~27ms @100k Node.
6. **`monthlyIncomeExpense`** O(months × N) rescan; `categoryTotals`/`flowTotals` full in-memory scan; `recalculateBalances`
   full; `scanAmounts` full.
7. **`applyTransfer`/balance** O(1) ~microseconds; `netWorthBreakdown` trivial.
8. **Restore/verify inside one `rw`** (2B.1) holds lock long (~105s @100k Node) → **blocks other `rw` (multi-tab
   serialization)**, not a data-loss issue; responsive UI concern. (No concurrency measured here.)

**Missing targets (separate; no arbitrary targets added):** no ms budget for `scanOrphans`, `scanAmounts`,
`rebuildEvents`, `scanEventsDrift`, `recalculateBalances`, `applyParsedBackup`, `restore`, `exportV2Backup`,
`parseV2Backup`, `monthlyIncomeExpense`, `categoryTotals`, `listByDateRange`, backup size, memory; **`repairOrphans()`
not implemented**; transaction-list paging app-level not measured.

---

## 7. Scaling characteristics + practical limitations @50k/100k

- **O(N)** for full scans; **scanOrphans O(N·FK)** re-read; restore ~O(N) + full verify; backup ~O(N); events ~O(N + extra).
- **`monthlyIncomeExpense` O(months·N).**
- **Indexed narrow queries** (`localDate`, `accountId`, `categoryId`, `parentId`, `dueDate`, `isPaid`, `refundedTransactionId`, …) **scale well** (browser page-50 flat).
- **50,000:** works; integrity ~20s, restore ~26s (Node sim); ~19 MB backup; **not blocking lightweight repo ops**; integrity/restore heavy.
- **100,000 (Q-6 headroom):** works; **no correctness break; memory + full-scan + single-`rw` restore-lock + ~38MB backup + no pagination** are practical concerns; integrity ~87s, restore ~105s (Node sim; browser differs). **Not claiming responsive-UI for full integrity on main thread** (restore/integrity should be on-demand; no worker introduced).
- **No claim** real-browser tab-kill, multi-tab concurrency, percentiles, 4G/TTI, JS bundle here.

---

## 8. Recommended optimizations (RANKED by impact; **NOT implemented**; no schema/design change; report only)

1. **`scanOrphans` read `transactions`/tables once** (cache row lists; one pass; reuse `idSet`). Biggest measured win;
   no schema change. (No automatic repair.)
2. **Restore `verifyRestore`...** `scanOrphans` read-once (same); share reads with `recalculateBalances`; consider
   verify-inside vs informational `scanAmounts` (restore `structural` excludes amounts; `scanAmounts` still runs).
3. **`monthlyIncomeExpense`** single-pass bucketing instead of `flowTotals` per month (O(N)); `categoryTotals`/`flowTotals`
   already O(N).
4. **App-level paginated retrieval** cursor/`offset`+`limit` (app currently full-range; **native IDB page-50 ~2ms**;
   no schema change) + keep UI virtualization.
5. **`rebuildEvents`** batched + compare-not-rewrite when unchanged; `scanEventsDrift` reuse `collectEventDrafts`.
6. **V2 backup streaming** / avoid full-string + parsed + DB duplicate memory; chunked; keep strict validation; **no
   silent repair.** (file size inherent.)
7. **Restore lock duration** shorter / verify-informational split; **cross-tab lock** (approval; 2B.1).
8. **`recalculateBalances`** single pass (already); share. **`scanAmounts`** per-table.
9. **`repairOrphans()`** not auto; (no impl.)
10. **Worker/main-thread** for integrity/restore (not introduced; responsive UI; no architecture).

---

## Verification results + changed files

**`npm run verify` (pinned Node v24.15.0):** `npm run typecheck` + `npm run lint` + `npm run test:coverage` + `npm run
build`. **329 unit tests passing** (unchanged; no weakened tests; benchmark **not** part of verify; `bench/` typechecked,
linted). **`npm run test:e2e`: 12 passed.** Baseline 329 + 12. **No financial-rule change; no schema change; no new
production dependency; no UI; no `src/` app-code change.**

**Changed/added:**

- `bench/generate.ts` (deterministic synthetic generator; 1k/10k/50k/100k; valid; integer paise)
- `bench/persistence.test.ts` (Node + fake-indexeddb benchmark; Task-1/2 ops; bounded; median+range; reports)
- `vitest.bench.config.ts` (standalone; `npm run bench`)
- `scripts/bench-browser.mjs` (actual-browser Playwright native IDB; Chromium + WebKit; `npm run bench:browser`)
- `package.json` scripts `bench`, `bench:browser`
- `docs/12-performance-report.md` (this report)
- generated `docs/_perf-node-fake-indexeddb.md`, `docs/_perf-node-fake-indexeddb.json`, `docs/_perf-browser.md`, `docs/_perf-browser.json` (raw results; reproducible)

---

## Checkpoint 2D — targeted `scanOrphans` optimization + sign-off

**Only `scanOrphans` optimized** (no other op; no schema/design; no financial-rule change; no auto-repair; no weakened
verification). Read-only; **equivalent findings** (regression test). **Single-transaction restoration preserved.**

**Implementation.** `src/data/repositories/integrity.ts` `scanOrphans`: **each table read once** (cached `rowsOf`);
`transactions` not re-read ~6×; `events` reused; `idSet` removed; same FK plan/targets/order; no silent repair. Restore
uses `scanOrphans` in `verifyRestore`.

**Before → after (Node v24.15.0 + fake-indexeddb SIMULATED; same env/methodology; warmup=1/reps=1; median=ms; NOT
actual-browser; NOT re-running full suite for 1k):**

| op                  | size    | before     | after         |
| ------------------- | ------- | ---------- | ------------- |
| `scanOrphans`       | 10,000  | 852.57     | **91.99**     |
| `scanOrphans`       | 50,000  | 18,930.34  | **1,190.63**  |
| `scanOrphans`       | 100,000 | 82,044.92  | **4,370.13**  |
| `runIntegrityCheck` | 10,000  | 1,088.14   | **309.92**    |
| `runIntegrityCheck` | 50,000  | 20,425.86  | **2,412.10**  |
| `runIntegrityCheck` | 100,000 | 87,317.35  | **6,808.87**  |
| `v2-atomic-restore` | 10,000  | 2,069.24   | **1,296.28**  |
| `v2-atomic-restore` | 50,000  | 26,220.83  | **8,996.68**  |
| `v2-atomic-restore` | 100,000 | 105,294.08 | **23,523.10** |

`scanAmounts`, `scanEventsDrift`, `recalculateBalances`, `rebuildEvents`, `applyParsedBackup`, `v2-export`,
`v2-parse`, paginated/date/account/category **unchanged**. Restore improvement secondary (uses `scanOrphans`).

**Actual-browser production persistence (2D Task 2).** Playwright Chromium 159 + WebKit 27.2; isolated test-only
harness `e2e-pw/`; real `restoreBackup`/`applyParsedBackup`/`openDatabase`/`transactionsRepository`/`exportV2Backup`/
`parseV2Backup`/integrity; native IDB; `e2e/persistence.spec.ts`; not production bundle; **not `npm run verify`.**
Atomic restore + reopen; corrupt reject; failed restore intact; concurrent second-page; concurrent-during-failed;
**page-termination INCONCLUSIVE.**

**Storage durability (2D Task 3).** `src/data/storage.ts`.

**Verification.** `npm run verify` 333 + `npm run test:e2e` 22 + `check-docs-references`. **`scanOrphans` not re-benched
in `npm run verify`.**

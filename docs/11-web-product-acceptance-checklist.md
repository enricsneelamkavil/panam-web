# 11 — Web Product Acceptance Checklist

**Replaces the original active feature-parity checklist with web acceptance.** Panam Web is an independent,
web-first, local-first product with an optional cloud-connected mode. Local mode requires no account or backend;
cloud mode adds authenticated owner workspaces and ordered sync while retaining IndexedDB/offline use. **Master
granular feature checklist:** `docs/13-functional-feature-checklist.md`.
**Product direction:** functional parity for currently implemented mobile features before visual refinement; no visual
parity requirement; no novel product features; no bug-for-bug known-defect reproduction; original iOS not required.
Acceptance means: **works offline; correct financial results; accessible; no data loss; no silent loss; no invented
original behavior.** The original feature-parity checklist is retained as historical evidence at
`docs/archive/11-feature-parity-checklist.md` and is **not** an active requirement; `docs/13-functional-feature-checklist.md` is active.

**Sources (this repository):** `05-business-logic.md`, `03-data-models.md`, `08-decisions.md` (D-01…D-35),
`09-web-architecture.md`, `10-implementation-roadmap.md`, `docs/13-functional-feature-checklist.md`,
`07-risks-and-issues.md`, and
`docs/archive/01-feature-inventory.md` (feature IDs F-01…F-35; original app naming retained there).

**Use:** sign-off sheet. A row is only **Done** when the acceptance test in `10-implementation-roadmap.md`
(the web product roadmap) and the listed verification pass. **Nothing here may be marked Done without
evidence; known limitations must be disclosed.** Reference verification in this repo: `npm run verify`
(typecheck → lint → unit tests → production build) + `npm run test:e2e`; `npm run test:coverage`.

---

## 0. Status vocabulary

| Status              | Meaning                                                                                             |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| **Done**            | Acceptance verified with automated tests and/or documented manual checks. Correct financial result. |
| **Partial**         | Ships with a documented constraint (accuracy, availability, background, scope).                     |
| **Deferred**        | Intentionally out of v1; requires separate approval + later phase. Not silently dropped.            |
| **Blocked**         | Depends on an external approval (e.g. Google restricted-scope verification, D-11).                  |
| **Not implemented** | Not built in this repository; no requirement is created by listing it.                              |

---

## 1. Global acceptance (every area)

A feature is not acceptable until all are true (see `10-implementation-roadmap.md` §1):

1. Acceptance criteria demonstrably met; no `any` in `src/domain/` or `src/data/`; boundary lint passes.
2. Unit + integration tests for new domain logic pass; E2E for critical journeys passes; production build succeeds.
3. **Financial correctness:** integer paise; `balanceDelta`; exclusion flags; no `effectiveAmount` vs `amount`
   regressions; category totals + uncategorized == net expense; apply→reverse is a no-op; D-09 corrections preserved.
4. **Offline:** works with network disabled except explicitly network-dependent features.
5. **Accessibility:** keyboard + screen-reader smoke; no serious axe violations (WCAG 2.2 AA target, D-25).
6. **Data integrity:** transactional writes; cascades; no partial import; `events` rebuilt; `/health` scans clean.
7. **No silent loss:** known limitations disclosed; nothing silently dropped on import/export.
8. Known limitation note added to `/health` or docs.

---

## 2. Core product areas (web acceptance)

| ID   | Area                              | Acceptance                                                                                                                                                                                         | Status |
| ---- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| W-01 | Local-first identity              | Local mode boots into a browser profile with no app account/backend required; optional cloud mode uses an authenticated guest/Google owner (historical D-04 baseline preserved)                                                             |        |
| W-02 | App lock                          | Device-local passphrase and verified WebAuthn UI gate, idle timer, and privacy masking. Strict readiness passes DEP1 in Chromium and Playwright WebKit. Physical-device and hosted acceptance remain open. The ledger remains readable via direct IndexedDB access (D-06).                 |        |
| W-03 | Today dashboard                   | Pinned balance; salary-cycle/monthly/custom; upcoming dues; top categories; accounts; lending; recurring; reorder/hide                                                                             |        |
| W-04 | Period engine                     | Salary-cycle/monthly/custom; month-end; Asia/Kolkata; inclusive-start/exclusive-end; tested                                                                                                        |        |
| W-05 | Transactions                      | 9 types; validation; account+category rules; signed adjustments; note-required; tested `balanceDelta`                                                                                              |        |
| W-06 | Transfers                         | Two distinct accounts; atomic; excluded from flow; reverse on edit/delete                                                                                                                          |        |
| W-07 | Splits                            | Equal/by-amount; locked rows; allocations sum to total; largest-remainder exact paise; full amount on account; `effectiveAmount` in spend                                                          |        |
| W-08 | Someone else paid                 | `paidByPersonId`; borrowed lending entry; no balance move; still user spend                                                                                                                        |        |
| W-09 | Multi-method                      | Primary + raw list + typed details preserved; v2 keeps; legacy v1 export omits extras                                                                                                              |        |
| W-10 | Refunds                           | Optional link to original; reduce expense + category; not income; 30-day matcher; no double-claim                                                                                                  |        |
| W-11 | Lending ledger                    | Four kinds; signs; linked transaction; settle-up full/partial; `isLendingRepayment` excluded; orphan-safe; overpayment policy documented                                                           |        |
| W-12 | Categories / merchants / UPI apps | CRUD; original 21 presets; **current Panam seeding not implemented / conflict**; nullify on delete; derived views                                                                                  |        |
| W-13 | Accounts                          | bank/cash/wallet/card; signed `balanceMinor`; cards positive=owed; `safelyDelete`; no blind net-worth sum                                                                                          |        |
| W-14 | Credit cards                      | Statement period; utilization; fee waiver; card payment settlement + fee/extra legs; EMI; no double-count                                                                                          |        |
| W-15 | Recurring / subscriptions         | Cadence; 12-month generation; pause/cancel/restart; mark paid/unpaid/bounced; one linked transaction; `isIncome` corrected (D-09)                                                                  |        |
| W-16 | Autopay                           | Eligibility; once per local day; idempotent; on-open scheduler; no double-pay (D-12)                                                                                                               |        |
| W-17 | Investments                       | Lumpsum + SIP; invested value; contribution; `currentValue` only from confirmed match; no XIRR invention                                                                                           |        |
| W-18 | EMI + loans                       | Upfront `tenureMonths`; pay/unpay; remaining; loans in dues/commitments/outlook (D-09); interest informational                                                                                     |        |
| W-19 | Dues + outlook                    | Upcoming dues; month-end commitments; 12-month outlook; loans incl; EMI-in-commitments-not-outlook; documented                                                                                     |        |
| W-20 | Analyze                           | One aggregation engine; metrics; heat map; net-worth trend; single reconstruction (D-09); no screen-local math                                                                                     |        |
| W-21 | Net worth                         | Canonical labelled D-08; known original variants not reintroduced                                                                                                                                  |        |
| W-22 | Monthly replay                    | Month selector; sections; insights; approximate savings labelled                                                                                                                                   |        |
| W-23 | Search                            | `events` token search + source filters; `events` derived not authoritative (D-01)                                                                                                                  |        |
| W-24 | Backup/restore                    | See §3; restore all-or-nothing; **single `rw` snapshot+replace+verify+abort; NO rollback**; no partial; single-tx restore                                                                          |        |
| W-25 | Settings                          | One `settings` row; not `localStorage`; exported in v2; legacy v1 lists on import (D-22)                                                                                                           |        |
| W-26 | Secrets                           | `secrets` table AES-GCM non-extractable key; not `localStorage`; no logging (D-05/D-23)                                                                                                            |        |
| W-27 | Data integrity / health           | Orphan scan; duplicate id; invalid money; `events` drift; `rebuildEvents`; recalc diff (`/health`); **`repairOrphans` NOT implemented** (orphans reported read-only, no auto repair; known defect) |        |
| W-28 | Schema migrations                 | Ordered `.upgrade()`; pure + tested; `meta.schemaVersion`; no engine lightweight-migration reliance                                                                                                |        |
| W-29 | Routing                           | Static export; no dynamic entity segments; query-param IDs; missing/invalid/unknown panels; no host 404 (D-29)                                                                                     |        |
| W-30 | PWA / offline                     | Manifest; icons; installable; service worker (Phase 3, D-34); offline CRUD + reports + backup; no background promise (D-18)                                                                        |        |
| W-31 | Security                          | Strict CSP; no third-party scripts; sanitized; Zod on untrusted input; tokens memory-only; secrets encrypted; no telemetry (D-23)                                                                  |        |
| W-32 | Sync / local schema readiness     | Local schema retains `id`/`createdAt`/`updatedAt`/`deviceId`/`deletedAt`, `syncLog`, and `UnitOfWork`; optional cloud mode implements explicit workspace migration + ordered revision sync, while authoritative production cutover remains open (historical D-24 baseline preserved) |        |

---

M7 verification for W-17 covers paired same-owner transfers, acquisition basis and date conservation,
valuation eligibility, atomic rollback, V2 round-trip and owner-scoped sync. See
[the M7 roadmap entry](10-implementation-roadmap.md#21-m7--same-owner-investment-transfers).

## Persistence sign-off (Checkpoint 2D) — classification

Each persistence acceptance criterion classified **Verified** / **Verified with limitations** / **Deferred to a named
feature checkpoint** / **Unresolved blocker**. Full detail `docs/12-performance-report.md`. **Not marking Phase 2 complete.**

**Classification matrix:**

| Criterion                                                                                                                                                | Class                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Dexie schema + `ALL_STORES`/`ENTITY_STORES` + ordered `.upgrade()` + `meta.schemaVersion` (W-28)                                                         | Verified                                                                                                                     |
| Transactional `UnitOfWork` + nested `write(rw ALL_STORES)` + atomic abort (all-or-nothing)                                                               | Verified                                                                                                                     |
| Balance integrity (integer paise; `balanceDelta`; card inverted; apply→reverse no-op; transfer atomic; adjustment signed; `applyTransfer` self-net-zero) | Verified                                                                                                                     |
| `events` derived + `rebuildEvents` + `scanEventsDrift`; no silent recalc (D-01)                                                                          | Verified                                                                                                                     |
| Orphan scan + duplicate id + invalid money; read-only; `scanOrphans` reads tables once (2D)                                                              | Verified                                                                                                                     |
| `scanAmounts` legitimate signed adjustment + overdraft/overpaid + signed net-lending vs invalid money                                                    | Verified                                                                                                                     |
| `balanceDiffs` / `recalculateBalances` informational; not auto-repaired                                                                                  | Verified with limitations                                                                                                    |
| V2 strict monetary + structural + atomic restore; V1 permissive + report; no silent repair                                                               | Verified                                                                                                                     |
| Single-transaction atomic restore; no rollback; structural-inside verify; `verifyAfter` inside (`rw`, IDB-only/sync)                                     | Verified with limitations                                                                                                    |
| Cross-tab concurrency (single `rw` + IndexedDB serialization; no silent erasure of concurrent-during; no rollback-clobber)                               | Verified with limitations                                                                                                    |
| **Restore replaces DB; concurrent-before-lock replaced; external-async `verifyAfter` not abortable**                                                     | Verified with limitations                                                                                                    |
| **Page-termination-during-active-restore**                                                                                                               | **Inconclusive / Verified-with-limitations** (not proven pre-commit; no OS-crash/power-loss claim; reopen+integrity checked) |
| Storage durability `navigator.storage.estimate/persisted/explicit persist`; unsupported; quota classify                                                  | Verified with limitations                                                                                                    |
| **Persistent storage prevents all loss / eviction / private-browsing safe / OS-crash / power-loss safe**                                                 | **Not claimed; backups required**                                                                                            |
| **`repairOrphans()`**                                                                                                                                    | **Not implemented (documented-not-implemented; no auto repair); known defect W-27**                                          |
| Performance budgets (ms targets for persistence ops; `scanOrphans` optimized; restore)                                                                   | Verified-with-limitations / **missing targets** (not blocker)                                                                |
| Payment relationship guarantees (2B/2B.1; linkedTransactionId; no shared; atomic)                                                                        | Verified                                                                                                                     |
| Restore actual-browser production harness (Playwright Chromium+WebKit; isolated test-only)                                                               | Verified with limitations                                                                                                    |
| **`transactionsRepository.update` on linked payment; raw `put`/`bulkPut`; `transactions.remove` shared/`cardPayments`; payment-state ordinary write**    | **Deferred to feature checkpoint (mandatory gates below)**                                                                   |
| **No-transaction vs unresolved legacy persisted distinction**                                                                                            | **Deferred; no schema; proposed migration needs approval**                                                                   |
| **`repairOrphans` / `navigator.locks` / version-CAS / `BroadcastChannel` / streaming backup / payment-link schema**                                      | **Deferred / approval**                                                                                                      |

**No unresolved core persistence blocker remains for product/UI development readiness** (deferred feature-level gates
below are not core persistence blockers); **Phase 2 not marked complete; no Phase 3.**

**Mandatory feature-level acceptance gates (Checkpoint 2D Task 4; NOT completed; no new payment-link schema):**

- **Payment-state changes must use validated atomic APIs.** (`record*`/`reverse*`, `transactions.create/remove`, one
  `rw`.) **Deferred to feature checkpoint; currently NOT enforced for `transactionsRepository.update`.**
- **Ordinary application writes must not bypass payment relationship guarantees.** **Deferred; raw `put`/`bulkPut` +
  `transactionsRepository.update` + `transactions.remove` + occurrence `create/update` not fully fenced.**
- **Linked transaction edits must preserve related financial records.** **Deferred; `transactionsRepository.update` on
  a linked payment can desync `actualAmountMinor`; `transactions.remove` un-pays + unlinks.**
- **Transaction deletion must not silently invalidate unrelated payments.** **Deferred; `transactions.remove` clears
  all matching occurrences + nullifies `cardPayments` + shared; shared rejected only on `reverse*`.**
- **Intentional no-transaction payments must be distinguishable from unresolved legacy relationships before
  payment-management UI is released.** **Deferred; operational `no-transaction` + `unresolvedLegacyLinks`, NOT
  persisted; proposed `paymentLinkStatus` schema + migration requires approval.**
- **Raw restore and migration writes must remain controlled internal operations.** **Deferred; `transactionsRepository
.put` + `applyParsedBackup`/`applyParsedBackupCore` + `db.table` raw `put`/`bulkPut` not fully restricted from app
  callers; `put` restore not validated; migration `db.transaction`.** (restore uses controlled `applyParsedBackupCore`.)

---

## 3. Backup acceptance (retained legacy compatibility; no new iOS dependency)

| ID   | Check                                                                                                                                                                                                                                                                                                                                             | Status |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| B-01 | **v1 legacy import:** `panam_backup.json` `version:1`; rupees→paise `Math.round(x*100)`; `backupID`→`id`; ISO→instant; `Asia/Kolkata` local dates; FK resolve; duplicates rejected; unknown keys reported                                                                                                                                         |        |
| B-02 | **v1 documented defaults** applied + reported: `Category.colorIndex`→-1+assign; `Account.statementFetchDay`→unset; `RecurringPayment.isPaused`→false; `Investment.currentValue`/`lastValuationDate`/`upstoxHoldingName`→unset; `Transaction.paymentMethodsRaw`→derive; `RecurringOccurrence.isBounced`→false; settings→defaults; `events`→rebuild |        |
| B-03 | **v1 lossy fields known** (G-07): not carried on v1; not silently discarded — reported; v2 full fidelity                                                                                                                                                                                                                                          |        |
| B-04 | **v2 strict full-fidelity:** `z.strictObject`; all entities + all fields + complete settings + `schemaVersion` + `deviceId`; integer paise; `id`; `localDate`; dangling FK rejected before write; deterministic sorted output; `events` rebuilt; round-trip golden test empty except documented defaults                                          |        |
| B-05 | **v1-compatible export (legacy, D-07):** exactly legacy v1 mirror shape; rupees; seconds-precision UTC ISO; `backupID`; sorted keys; web-only extras omitted; **no new iOS source/runtime dependency**                                                                                                                                            |        |
| B-06 | **Atomic restore:** parse-first → ONE all-store `rw` snapshot/replace + structural verify inside + `verifyAfter` inside; corrupt file leaves data intact; rebuild `events`; no partial; **no rollback currently**; no silent; see W-24 + §Persistence sign-off. _(Supersedes stale rollback wording.)_                                            |        |
| B-07 | **No new iOS dependencies:** original iOS repo / migration workspace not required at runtime or build; legacy backup compatibility is JSON-format-only                                                                                                                                                                                            |        |
| B-08 | Legacy fixtures retained: `src/data/backup/fixtures/backup-v1-full.json`, `backup-v1-minimal.json`                                                                                                                                                                                                                                                |        |

M5 disposal checks cover the holding's FIFO evidence, linked proceeds and separate realized and unrealized returns.
V2 preserves the confirmed evidence and its references. Workspaces with disposals require V2 export.
See [FIFO disposal invariants](investment-m5-disposals.md).

---

## 4. Known defects carried forward (must not regress)

Corrected in Panam Web per D-09; original-app evidence in `07-risks-and-issues.md` + `docs/archive/`. Known
defects are **preserved in documentation**, not silently re-introduced:

- G-13 inverted seven-day / net-worth reconstruction → corrected single reconstruction.
- G-14 loan installments excluded from dues → included.
- G-16 income-recurring inconsistency → `isIncome` creates income.
- G-17 split full-amount vs effective; wallet inclusion → `effectiveAmount`; one labelled definition.
- Card trend sign → match `balanceDelta`.
- `CardPayment.cardTransaction`/`cardTransactionId` original never-assigned → verified handling.
- G-07 lossy legacy backup → documented + v2 full fidelity.
- G-10 dual aggregation → `events` derived-only.
- G-16/G-13/G-14/G-17 + X-1…X-10 recorded in `08-decisions.md` D-09 + this checklist §5.

---

## 5. Intentional corrections (not regressions)

D-09 approved; no `parityMode`; no strict-original parity mode in v1.

| #    | Original-app defect                   | Panam Web behaviour                  | Status               |
| ---- | ------------------------------------- | ------------------------------------ | -------------------- |
| X-1  | Inverted seven-day change             | Correct `balanceDelta` reversal      | Done (rule tested)   |
| X-2  | Inconsistent net-worth reconstruction | One documented reconstruction        | Done (rule tested)   |
| X-3  | Loan dues excluded                    | Included in dues/commitments/outlook | Done (rule tested)   |
| X-4  | Income recurring creates expense      | `isIncome` creates income            | Done (rule tested)   |
| X-5  | Full split amount in burn             | `effectiveAmount` everywhere         | Done (rule tested)   |
| X-6  | Wallet exclusion inconsistency        | One labelled definition (D-08)       | Done (rule tested)   |
| X-7  | Split rounding                        | Largest remainder, exact sum         | Done (property test) |
| X-8  | Import candidates lost on termination | Persisted + resumable                | Verify per phase     |
| X-9  | Settings backup (4 lists)             | All settings in v2                   | Verify per phase     |
| X-10 | `cardTransaction` never assigned      | Correct handling + tests             | Verify per phase     |

---

## 6. Known limitations (must be disclosed)

| #    | Limitation                                        | Mitigation                                                                      |
| ---- | ------------------------------------------------- | ------------------------------------------------------------------------------- |
| L-1  | No jobs while browser closed                      | On-open catch-up + clear status (D-12)                                          |
| L-2  | No closed-tab reminders                           | In-app + Notification API while open; Web Push deferred (D-17)                  |
| L-3  | Gmail restricted scope                            | Testing mode; self-host client; D-11 open for public launch                     |
| L-4  | Drive `appDataFolder` cross-client access         | Q-2 spike; fallback local JSON; disclose (G-02)                                 |
| L-5  | No on-device AI model equivalent                  | Deterministic-first + optional provider; review (D-13)                          |
| L-6  | OCR/voice accuracy varies                         | Editable review + manual fallback                                               |
| L-7  | IndexedDB not encrypted at rest beyond OS profile | Encrypted secrets; optional vault later                                         |
| L-8  | Local mode has no multi-device sync               | Optional cloud mode provides explicit migration/enrollment and ordered sync; local backup/restore remains available |
| L-9  | INR / India-only                                  | Centralized formatting; i18n scaffolding; no new feature                        |
| L-10 | Insurance not implemented                         | `insurancePremium` + category only; D-26                                        |
| L-11 | Finance chat not shipped                          | Deferred; D-26                                                                  |
| L-12 | No Siri/Shortcuts equivalent                      | Command palette; not ported                                                     |
| L-13 | Browser storage eviction                          | `persist()`; backup nudges; quota UI                                            |
| L-14 | Legacy v1 backup data loss                        | Documented defaults + report; v2 full fidelity; original iOS runtime not needed |
| L-15 | No independent recovery copy by default           | Local mode has no server copy; optional cloud storage is not an independent backup; keep exports/backups and treat restore as destructive |
| L-16 | Settle-up overpayment undefined                   | Documented; no invented silent cap                                              |
| L-17 | No reliable background execution                  | On-open; no promise                                                             |
| L-18 | Static export plus optional backend              | Local mode needs no backend; optional cloud mode uses the approved Neon/Vercel path while preserving the static export (historical D-30 baseline preserved) |

---

## 7. Phase sign-off (summary)

| Gate         | Must be true                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acceptance   | All listed rows Done / Partial (reason) / Deferred (approved) / Blocked (documented)                                                                                                   |
| Financial    | `npm run test:coverage` green; invariants; D-01/D-02/D-08/D-09 hold                                                                                                                    |
| Verification | `npm run verify` + `npm run test:e2e` green on pinned Node 24.15.0 (`npm ci` from lockfile)                                                                                            |
| Integrity    | `/health` scans clean on golden data; round-trip backup tests pass                                                                                                                     |
| Docs         | Active docs reference only in-repo targets; archive retained; known defects + risks documented                                                                                         |
| Scope        | No novel features; no Phase 2 standalone restart; no original-app dependency; functionality-first parity; preserve `docs/13-functional-feature-checklist.md`; carry §Persistence gates |

---

### Restricted Preview

DEP3 requires separate approval and verified Vercel access protection for an isolated synthetic-only
origin. Full persistence and hosted security sign-off remain open.
[DEP3 requirements](DEPLOY_VERCEL.md) and [DEP2-FIN evidence](14-known-issues.md#dep2-fin--restricted-preview-acceptance).

### Financial Imports B4.1

Staged transaction extraction, review and ledger posting have synthetic verification coverage. Hosted and live B4 acceptance remains open, including the deferred B3 Gmail and attachment checks. [Verification runbook](backend-b1-setup.md#b41-transaction-email-review-verification)

FIR7 adds explicit linking and separate posting for cloud import review. Disposable PostgreSQL verification covers
one ledger entry linked to three sources, concurrent retries, stale decisions, owner isolation, and retained evidence
after source deletion. [Reconciliation scope and limitations](14-known-issues.md#b44a-transaction--statement-reconciliation)

## 8. Sign-off

| Area                              | Owner | Date | Result                         |
| --------------------------------- | ----- | ---- | ------------------------------ |
| Core product areas (W-01…W-32)    |       |      | ☐ Done ☐ Partial ☐ Deferred    |
| Backup (B-01…B-08)                |       |      | ☐ Done ☐ Partial ☐ Deferred    |
| Known defects §4 / corrections §5 |       |      | ☐ verified ☐ regressions found |
| Known limitations §6              |       |      | ☐ disclosed ☐ accepted         |
| Verification gates §7             |       |      | ☐ green ☐ blocked              |

**Historical:** original feature-parity sign-off preserved at `docs/archive/11-feature-parity-checklist.md`.

## B5.3b — Hosted Synthetic Functional Acceptance (protected preview; not full acceptance)

Protected preview `https://panam-b2-preview-fundesigns-projects.vercel.app`, commit `c092a02787c2a2269f7347cb8d2a0b5b8295bc17`, Vercel `dpl_Dv2j1AzPEHtKhWgpXor4e4S76vtT`, Neon `panamb2`=5, isolated `panam_b1_dev`, migrations `001`–`013`. Synthetic-only. **Not a full hosted acceptance claim.** Detail + defects + manual actions: `docs/14-known-issues.md` §B5.3b.

| Area | Result |
| --- | --- |
| 1 Auth + isolation (guest/session/logout/protected; 2 profiles same owner; separate owner; unauthorized denied; Gmail locked) | **passed hosted** (some **untested/blocked**: Google-linked `POST /api/google/link`, `POST /api/google/gmail`, `/api/google/gmail/check`, social sign-in → manual owner) |
| 2 Transaction email (synthetic staged, no Gmail) | **blocked hosted** (Google-linked + seeded `panam.email_import_*`; `locked`); local PG two-device not re-run |
| 3 Statements | **partial**: upload/duplicate/non-PDF/password-consent/no-secret-leak/delete passed; **`unlock`→`malformed` (defect D-B53B-1)** → remember/replace/reuse/approve/extraction/exact-balance **failed/blocked** |
| 4 Reconciliation | **partial**: `/api/financial-imports/reconcile` reachable; full cases **blocked hosted** |
| 5 Retention | **passed hosted** (individual+bulk source delete; logical/object accounting; dry-run; no provider delete); shared-attachment/approved-preserve **untested**; provider-level → B5.3c |
| 6 Browser | **partial**: Chromium (hosted B2 sync + smoke) + **WebKit mobile iPhone 13** smoke; no FP-1.2 |
| 7 Security | protection preserved; temp credentials **revoked**; no secrets; synthetic; nothing unexecuted marked passed |


## B5.3b.1 — D-B53B-1 hosted PDF runtime defect: RESOLVED
Root cause: pdfjs `import(GlobalWorkerOptions.workerSrc)` pdf.worker.mjs not packaged in bundled Neon Function. Fix: register `WorkerMessageHandler` on `globalThis.pdfjsWorker`. `backend/pdf-text.ts` + `backend/pdf-text.test.ts` + `backend/pdf-worker.d.ts`. Local TS/lint/build + parser/statement/unlock-proof pass; **hosted `panamb2`=8 re-verified** unencrypted→unlocked, encrypted no-pw→password-required, incorrect→incorrect-password, correct→unlocked+unlockToken, malformed→malformed. No frontend change; migrations unchanged; `PANAM_GMAIL_VERIFICATION=locked`; protection preserved; temp creds revoked; synthetic; no production/push. Downstream hosted `approve` not re-run. Detail `docs/14-known-issues.md` §B5.3b.1.

## B5.3b.3 — Remaining Hosted Functional Acceptance (synthetic; protected preview; `panamb2`=8; `dpl_Dv2j1AzPEHtKhWgpXor4e4S76vtT`; commit `7561f8d`→this)

**Base:** D-B53B-1 (hosted pdfjs `malformed`) **resolved B5.3b.1** (`cf27471`, `panamb2`=8); B5.3b.2a `11c09a5`; B5.3b.2b `124e266`; B5.3b.2c `7561f8d`. **No re-run of completed local suites.**
**Confirmed synthetic owner** `f288c378-a6cb-4045-8280-f69cd1b39aa4`; **committed cloud workspace**; `PANAM_GMAIL_VERIFICATION=locked`; protection `all_except_custom_domains`; `protectionBypassCount=0`.
**Starting baseline (actual, integer paise; verified read-only + unchanged by seeding):** bank `32ecf7c3…` **1202300**; card `4c07c989…` **23300**; accounts **2**; categories **21**; existing txns **3** (`0f371534…` expense **11200** bank `2026-12-06`; `a3bd1b33…` expense **23300** card; `f40813cc…` adjustment **1213500** bank); staged `b53b2-b53b2a` **12 msgs / 12 matches / 2 attachments**; `statement_imports=0`; `statement_passwords=0`; **`cross_owner_leak=0`.**

### Outstanding cases identified from B5.3b + D-B53B-1
B5.3b section 3 "extraction + `approve` + exact balances" (was blocked, then D-B53B-1 `malformed`, **now unblocked**); section 2 transaction-email; section 4 reconciliation; section 4 saved-password; section 5 shared-attachment + preserved-approved; section 3 statement.

### Executed independently accessible (operator read-only + source + prior hosted evidence) — NOT fabricating session
- baseline + ownership + relationships + sha256 + `cross_owner_leak=0` re-verified; `statement_imports=0`,`statement_passwords=0`.
- `approveLine` safeguards confirmed source-level (`statement-imports.ts`): `statementDraft`; **`isCredit`/`type` match**; **duplicate `amountMinor`+`localDate±1`+`account`**; `receipt`; `panam.accounts bank/creditCard`; `panam.categories`; `isPaymentMethodCompatible`; **specialized `card payment|payment received|payment thank|autopay|auto debit|emi|instal(l)ment|transfer to|transfer from|cash withdrawal|loan repayment`→422 use matching workflow**; **`decision==='imported'&&transaction_id`→idempotent**; `isCardPaymentSettlement=false`.
- `transaction-email-review` `reviewInput` `save|approve|ignore`; `emailDraft`; `commitWorkspaceCommand` ordered sync; `fromSources` `panam.email_import_*`; seeded synthetic inspected; `extractEmailTransaction`.
- `POST /api/financial-imports/reconcile` source-verified (`amountMinor`,`direction`,`localDate`,`fingerprint`,`sourceId`,`sourceKind`,`reference`,`x-panam-workspace-owner`; `lockWorkspace`); no silent adjustment; `approveLine` dup.
- **Hosted saved-password/D-B53B-1 evidence reused:** B5.3b.1 `panamb2`=8 `unencrypted→unlocked`,`password-required`,`incorrect-password`,`unlocked+canRemember+unlockToken`,`malformed`; `unlock-proofs.test.ts` **4/4** (unified PDF credential + unlock-proof single-use + `confirmedUnlocked` + verify scope + seal/open AES-GCM + remember/replacement + delete + replay-after-delete + owner isolation + no plaintext/ciphertext/key/unlock-token); `panam.statement_passwords`; `unlockToken` single-use; `containsCredentialField`.
- **Reconciliation/sync evidence reused:** historical ignored `.vercel/b2-hosted-sync.mjs` helper hosted `commitWorkspaceCommand`, ordered sync, conflict reapply, two profiles, **exact baseline `100000` preserved**, cross-owner `404/409`.

### Passed / blocked / untested (not marking unexecuted passed)
- **PASSED (independently accessible + prior hosted/local evidence):** baseline/ownership/isolation; **D-B53B-1 resolved**; staged `email_import_*` seeded `12/12/2` + sha256 + `target_id`; **source-level safeguards/dup/idempotency/specialized**; **statement unlock hosted B5.3b.1**; **saved-password unlock-proof local 4/4 + hosted `unlockToken`**; **`panam.statement_passwords` encryption design**; `/api/financial-imports/reconcile` reachable+auth (B5.3b); `approveLine` dup rule; `commitWorkspaceCommand`.
- **BLOCKED pending owner authenticated browser (consolidated checklist in known-issues; one-shot; not repeated per action; no session tokens; no fabrication):** `GET /api/financial-imports/reviews` + `linkedSubject`; `financialImport` non-guest; `operation save|approve|ignore`; **exact-paise ledger + balances**; **statement source/extract/decide + approve**; **saved-password remember/reuse/replace/delete + replay end-to-end hosted**; **`/api/financial-imports/reconcile` execution + explicit link + ambiguous + stale**; **two-profile convergence**; **retention after approved**.
- **UNTESTED (not reached):** exact per-case paise outcomes for seeded scenarios (calculated below; not asserted executed); shared-attachment end-to-end; preserved-approved hosted; individual+bulk retention **on b53b2a applied sources** (synthetic `email_import_*`, no `statement_imports`, no approved); card-payment/transfer/EMI specialized hosted approval routing.

### Exact expected outcomes (integer paise; computed from actual baseline; NOT marked executed)
Seeding adds no ledger. Baseline bank **1202300**, card **23300**, `panam.transactions`=3. Per staged case (if owner approves explicitly; `approveLine` dup may block; `kind` routing; `isCardPaymentSettlement`; no balance adjustment; refund reduces expense/debt):
- `duplicate` (11200 bank `32ecf7c3`,`2026-12-06`) vs actual `0f371534`→ **no new txn; dup/explicit-link; bank unchanged 1202300.**
- `bank-debit` 25000 bank→expense→**bank→1177300**; `overlap` 25000→dup/overlap-reconcile **not double**; `ambiguous`→**review, not auto**. `bank-credit` 10000 income/refund→**bank→1212300**. `card-purchase` 25000 card→expense→**card→48300**; `card-refund` 10000→**card→38300**. `card-payment` 10000→**card payment workflow; NOT ordinary expense; `isCardPaymentSettlement`; no double**. `transfer` 10000→**transfer; no income/expense double**. `emi` 10000→**EMI workflow; not plain expense**. (not executed.)

### Source retention (last; synthetic only; not executed hosted as owner; no provider cleanup)
`decide delete-source`, `retention/bulk-delete`, `retention/cleanup`, `objects/maintenance` dry-run; approved `panam.transactions` + dedup/fingerprint/`transaction_id` retained; `email_import_attachments` shared; cross-owner denied. No provider objects. **Retain `b53b2a`.**

### Final reconciliation (independently verified now; not full acceptance)
bank **1202300**; card **23300**; `panam.transactions`=3; `email_import_*` `12/12/2`; no `statement_imports`; no `statement_passwords`; `cross_owner_leak=0`; unchanged by seeding.

## B5.3c — Actual Hosted Object Storage Verification (isolated Neon private bucket `panam-private`; `panamb2`=8; `dpl_Dv2j1AzPEHtKhWgpXor4e4S76vtT`; commit `9ae1fa8`→this)

**B5.3b.3 blocked/untested preserved; `b53b2a` retained.** Reuse `backend/object-storage-lifecycle.ts`, `backend/import-retention.ts`, `Storage`/`S3Client`, `backend/neon.ts`, retention endpoints; `OBJECT_GRACE_HOURS=24`, `OBJECT_PAGE_LIMIT=200`. **No production; no existing object deletion; no bucket-wide; no clock change; no schema; no provider cleanup; no scheduler/quota; no infra; no deploy; no push; no real data; `locked`; protection.** No secrets/signed URLs/unsanitized. **Operator-level provider access ≠ app-level authorization.**

### Actual provider verified (real Neon S3-compatible provider; NOT mocked) — own unique `b53c-*` synthetic namespace; small synthetic bytes
- **bucket `panam-private` private** (`neon buckets list access=private`; anonymous `GetObject`/`ListObjectsV2` **denied** `InvalidAccessKeyId`; authenticated ok).
- **upload + retrieval + exact byte length + SHA256 match + `HeadObject` `ContentLength`.**
- **actual provider inventory + pagination** (`ListObjectsV2`,`Prefix`,`MaxKeys=1`,`NextContinuationToken`,`ContinuationToken`, own-namespace only).
- **missing-object** `NotFound` sanitized. **repeated `DeleteObject` safe; head→missing; retry.** **cleanup own namespace `remaining=0`; not bucket-wide.**
- **operator creds** `AWS_*`/endpoint/region + `forcePathStyle`; not printed.

### App-level authorization (source-verified; NOT hosted-executed as owner)
`GET /api/objects/...`, `lockWorkspace`, `withOwner`, **RLS + `owner_id` + `object_key` owner prefix**; `physicalDelete key.startsWith(owner+'/')` `denied-cross-owner`; `references` owner; `x-panam-workspace-owner`; **not printed signed URLs.** Cross-owner app denied. `GetObjectCommand` presigned owner.

### Object lifecycle `objectStorageLifecycle.inventoryAndOrphans` / `physicalDelete` / `runMaintenance` (source + reused local mocked+PG; app-level hosted NOT executed)
24h grace `OBJECT_GRACE_HOURS=24`, `recent`; `pending` active; `PROTECTED_PREFIXES migration/recovery/checkpoint/backup/temp`; **shared + cross-kind preserved**; `referenced`; provider-only orphan vs db-managed; `status ready|pending|expired`; `byteLength`.
- `runMaintenance dryRun default true`; `inventoryAndOrphans mutated:false`.
- **`physicalDelete` `dryRun` default; rechecks under `lockWorkspace`; `references`; `recent`; `activeUpload`; `protectedKey`; `stillRef`; commit DB metadata first then `DeleteObjectCommand`; `object-storage-error-retry`; missing safe.**
- **Created scenarios `b53c-*` + provider-only `b53c-*`:** actual provider-only + missing tested; **active-referenced/pending/shared/age-24h NOT fabricated.** **Age-dependent (recent-within-grace vs expired-past-24h; active vs expired) DEFERRED** (no clock change; can't force; no weakening).
- **`panam.objects` DB vs provider:** `panam.objects ready` byte sum + `ListObjectsV2`; `referencedLogicalBytes`,`physicalObjectBytes`,`providerBackupsNotMeasured`. DB + provider **separate failure domains**.

### Cleanup safety
**Dry-run no mutation**; active/shared/pending/recent/migration protected; **recheck prevents unsafe delete.** **`runMaintenance(dryRun:false)` NOT invoked** (can't guarantee restriction to exclusively-created; also can't app-auth). **`physicalDelete` restricted-deletion path verified at provider level separately.** **No provider-level deletion of existing; no provider backup erase.** **Retained `b53b2a`.**

### Storage accounting
actual **`panam.objects` ready count=1 bytes=68** for `f288c378…`; my `b53c-*` before/after + cleanup `remaining=0`; referenced vs orphaned source; not provider backups. **No provider total-storage-quota claim.**

### Remaining production requirements
scheduler; production quota (per-owner bytes/count; not invented); provider backup retention/purge; **`repairOrphans` NOT implemented**; 24h grace prod confirmation; production deploy + auth; actual provider-level test on production-equivalent target.

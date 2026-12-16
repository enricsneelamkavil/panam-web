# 14 — Known Issues & Deferred Work

Concise tracker for current known failures, blocked items, and deferred work per updated
development priorities. Does **not** replace `docs/07-risks-and-issues.md` (preserved known
defects + outstanding risks); this file records currently observed incomplete work. No silent drops.

## M8 demat approval restrictions

The operation matrix is in `docs/10-implementation-roadmap.md` §23. Historical acquisitions,
FIFO disposals, cash dividends, direct reinvestments, actual fees and taxes, outgoing same-owner
transfers and dated valuations can be approved in the review UI with sufficient evidence.
The authenticated approval API can link a purchase or distribution to an eligible booked
transaction. New funded purchases, disposal proceeds and new distribution cash movements use
manual workflows.

Missing or conflicting source dates, amounts, gross evidence and transfer direction stay in
review. Confirming a disputed reported gross is available through the authenticated API.
Sources with no verified INR context cannot post monetary evidence. Older pending reviews need
to reopen the PDF to obtain financial source verification. After a sibling has been approved,
the applied review remains locked to its extracted evidence. Exact repeated source lines for the
same holding are blocked. Cautious review is still needed for overlapping documents that describe
the same economic operation in different words or amounts.

Legacy reinvestment records without a confirmed acquisition lot still require review and do not
provide transferable units. The original lot stays on its source holding when M7 moves any of its
remaining position. The local M8 verification does not advance main or the hosted AL1 gate.

## INT7 — integrate M7 investment transfers and FI2.9 multi-PDF processing (local acceptance only)

Integrated accepted M7 (`investment-m7-transfers`, `af025af`) and accepted FI2.9
(`fi2-multi-pdf-processing`, `7eb0660f`) onto baseline `505b1a9` on branch `int7-integration`
(merge commit `1ace44f`; both feature histories preserved; no squash/rebase). Migration `027`
(investment transfers) preserved; `028` is reserved for M9. Verified on Node 24.15.0 with disposable
loopback PostgreSQL: migrations `001`–`027` apply cleanly; backend suite 210 passed / 7 skipped;
frontend suite 956 passed; coverage Statements 92.51% / Branches 86.44% / Functions 96.89% /
Lines 95.47%; canonical Turbopack static export with 145 precache entries; `PANAM_HOSTED_BUILD=1`
build intentionally rejected by the AL1 deployment hold. Checklist remains 424 entries.

- **M7 transfer behavior:** same-owner transfers link two holdings with the same validated ISIN and
  instrument type; exact source allocations and destination lots with original acquisition dates;
  cumulative proportional paise rounding conserves gross and every direct charge; source lots,
  disposals and reinvestment records remain intact; both holding postimages commit atomically
  (one IndexedDB transaction, one owner-scoped PostgreSQL revision); concurrent transfer/transfer
  and transfer/disposal are rejected; rejected sync intent is retained for explicit review. The
  M6 command-created reinvestment lot is used for transfer interoperability (basis moves without
  another distribution or cash event).
- **Corrected inherited M6 reinvestment defect:** `recordInvestmentDistribution` creates the
  distribution evidence and acquisition lot atomically; exact acquired units and original acquisition
  date preserved; reliable price/cost evidence retained where supplied; confirmed acquisition basis
  equals the net reinvested dividend; `reinvestmentFrom` identifies the originating evidence;
  unknown units/cost are not fabricated; no artificial bank movement or external contribution;
  exact replay produces no duplicate evidence; conflicting operation IDs reject; intermediate
  failure rolls back both records. Command-level regression retained: ₹10,000 external contribution,
  ₹500 direct dividend reinvestment, ₹10,500 acquisition basis, ₹12,000 market value, ₹1,500
  unrealized gain, ₹500 distribution return, ₹2,000 economic gain; external contribution remains
  ₹10,000.
- **Historical incomplete evidence:** existing incomplete distribution/acquisition records remain
  distinguishable and do not block unrelated legitimate workspace operations; historical records are
  preserved without silently fabricating missing evidence. Explicit review is retained where evidence
  cannot distinguish equivalent financial content from distinct legitimate records.
- **FI2.9 content identity and lifecycle:** documents are identified by SHA-256 of original bytes,
  not extracted text; same name + size with different bytes are independently processed; identical
  bytes with different names are safely deduplicated; digest failure is visibly reported; one
  unreadable file does not discard valid siblings; ready documents remain reviewable while others are
  queued or locked; independent account selections and per-document/per-section explicit approval;
  fingerprint-based import dedup (`statement-section:<contentDigest>:<sectionId>:`) uses the
  original-byte SHA-256 (`contentDigest`, not the extracted-text digest) so distinct PDFs with
  identical extracted text retain distinct source identity and distinct review fingerprints; identical
  bytes with different names are safely deduplicated. Distinct PDFs with identical extracted text
  cannot silently suppress legitimate financial records. No import subsystem redesign.

## FI2.11-FIN financial identity and acceptance

- **Local historical compatibility.** An earlier accepted extracted-text fingerprint prompts
  explicit review even when an owner edit moved its transaction outside the date window. This
  evidence leaves the old posting and provenance intact. Different original bytes remain
  independently reviewable, and different printed positions can record genuine repeated rows.
- **Authenticated three-source workflow.** In Financial Imports, a Gmail alert can post once.
  Its transaction can then receive Gmail statement evidence and a manual PDF upload relationship.
  The approval services recheck the account, integer paise, direction, date window, and reliable
  reference evidence. A reliable reference remains authoritative when more than ten ordinary matches
  exist. Linking a statement requires an eligible original row with the same amount, direction and
  date. Incomplete documents stay in review.
- **Persistence boundary.** V2 carries the approved evidence references on the transaction. Source
  files, credentials, import history and synchronization history are outside V2. Historical
  decisions retain their original provenance, which was stored in operational review records.
  The new portable references are written on new approvals. Restoring a backup preserves the
  financial relationships but cannot resume the original review or recover an original-byte
  digest from a historical extracted-text fingerprint.
- **Offline boundary.** The local PDF preparation queue supports explicit separate posting. It
  cannot link its source record to the authenticated review service. Use the manual uploader
  inside authenticated Financial Imports for cross-source linking. A byte-identical upload and
  attachment reuse one source review, including when their filenames differ. Hosted Gmail access,
  unsupported PDF layouts and FI2.16 demat expansion remain outside this checkpoint.
- **Release verification.** The canonical Turbopack static export still fails with `EPERM`
  while binding its PostCSS worker port, including an elevated attempt. The Webpack static
  export and intentional AL1 hosted-build rejection were verified locally.

## FR1 / FR2 cleanup status

- **FR1 — completed read-only audit:** confirmed the local + optional-cloud architecture, the 424 checklist entries,
  the enabled service-worker registration with FP-1.2 still incomplete, one-transaction/no-rollback restore, UI-only
  app lock, and six unresolved references to ignored `.vercel/` deployment artifacts. Typecheck and lint passed in
  FR1; tests, coverage, build, E2E, backend integration, hosted services, and performance profiling were not run.
- **FR2.1 — completed (`10418cd`):** removed 141 tracked generated visual-review screenshots under `.opencode/review/`
  and `screenshots/`; added ignore rules. Regenerated review output is not product fixture or acceptance evidence.
- **FR2.2 — completed (`954dcf1`):** removed `date-fns`, `date-fns-tz`, and the unused `src/lib/env.ts`; civil-date
  arithmetic remains in `src/domain/dates.ts`.
- **FR2.3 — completed (`5bc98dc`):** removed verified unused props/exports. No financial behavior change.

## FI2.0 — Financial Imports source audit and resolutions

FI2.0 was a read-only source audit. The entries below track subsequent FIR changes and outstanding findings.
The [FIR10 roadmap checkpoint](10-implementation-roadmap.md#22-fir10-integrated-financial-integrity-acceptance)
records the local regression evidence by milestone.

1. **FIR5 / FIR7.** The frontend accepts partial statement metadata, including signed balances. The frontend parser
   and subsequent backend review writes retain unknown metadata extensions.
2. **FIR2.** Local approval rechecks persisted candidates inside the write transaction and records the resulting
   transaction ID in the existing JSON payload. Older accepted drafts remain closed without a backfilled receipt.
3. **FIR2.** Local statement preparation retains possible matches and source evidence. Approval checks the selected
   account's current ledger and requires an explicit individual decision to post a possible match separately.
4. **FIR6.** Staged statement uploads send multipart form data through the owner-scoped client.
5. **FIR6.** Import history dispatches staged demat attachments to the existing investment review and refreshes its list.
6. **FIR7.** The B4.4a preview was read-only. Statement and Gmail review now use ledger matches as prompts for explicit
   linking, separate posting, or ignoring, with duplicate decisions checked under the workspace lock.
7. **FIR7.** Existing statement and Gmail review rows are the source links. Migration 014 permits many-to-one links
   while preserving existing rows and reliable source-identity constraints. A flag records whether approval linked
   to an existing transaction so conflicting retries can be rejected. The older `import_provenance` table serves
   generic document/candidate records and is outside these two review flows.
8. **FIR7.** Statements can record a legitimate separate transaction after explicit confirmation of the current matches.
9. **FIR1 parser fix.** Local and cloud parsing retain each extracted transaction row for review, including identical
   rows on the same or adjacent days. Plain extracted text carries no reliable identity for suppressing extraction
   artifacts. Cloud review retains each row's own source position.

**FIR3 statement review concurrency.** Extraction, review decisions, and approval share the owner workspace lock.
Review requests carry a revision stored in existing statement metadata. Re-extraction and corrections are blocked
after any approval to preserve the ledger link and provenance. Investment re-extraction is tracked separately. 10. **FIR4.** Investment extraction, review saves, and valuation approval share the owner workspace lock. Review
revisions reject stale edits. Applied reviews retain valuation evidence and links, and the source remains readable. 11. Investment duplicate/overlap UI overstates implemented checks; the backend can silently skip flagged candidates. 12. The investment UI exposes fewer real actions than the API appears to support; purchase/sale/dividend/cash-flow
approval remains review-only. 13. **FIR9.** A normal re-upload deduplicates against the deleted source. A review with an approved or linked
statement row or an applied investment can explicitly restore the byte-identical PDF. Restoration uses a local
file and the existing review. Reviews without an approval cannot restore bytes because their extraction is still
editable and retained decisions must stay attached to the original rows. 14. **FIR9.** Explicit removal clears staged email bodies, released PDF bytes and verbatim review excerpts.
Parsed financial fields, decisions, source identities, fingerprints and links remain. Historical removals can
be retried through bulk source deletion to scrub excerpts retained by older code. 15. **FIR8.1.** Statement and investment status reflects saved review decisions. An explicit source read can ask for
a password without changing a completed review. Linked sources and applied valuations have distinct row labels. 16. **FIR6.** Local Gmail repeat detection recognizes both attachment and indexed review-row fingerprints.

**CR7.1 — locally resolved by FIR9:** a just-staged attachment from an old message was eligible before the fix. Migration 015
records staging time. Legacy attachments receive a full grace period from migration since their original staging
times are unknown. Cleanup requires an attachment to be strictly older than the cutoff and unreferenced at deletion
time. Explicit deletion can release a source immediately while protecting any shared attachment.

## FI2.8 — multiple accounts within a single financial document

- FI2.8.3 is implemented for bank and credit-card statements with reliably separated account
  sections. The original PDF and digest are shared by its reviews. Browser reload restores section
  targets and pending, failed, approved or unresolved state from the backend.
- Ambiguous and unsupported layouts, including consolidated PDFs whose account boundaries
  cannot be established, stay unresolved. Cloud statement approval requires readable PDF text.
  The existing local PDF/OCR path remains available for manual intake. OCR and advanced demat
  support are outside this checkpoint.
- Section review accepts categories, transaction types and payment methods. Amounts, dates and
  descriptions in sectioned cloud review remain tied to the extracted rows. Specialized rows
  require their existing workflow and can be explicitly ignored in statement review.
- Earlier document-wide posted decisions are retained when a re-read reveals multiple sections.
  Further posting for that document is blocked because those historical decisions lack trusted
  section attribution. Earlier unposted corrections stay visible as unresolved rows. Local
  checkpoint candidates without a persisted confirmed target require preparation again. A prepared local section retains its chosen target on exact re-import.
- The database review limit is 2,000 parsed rows and 100 account sections for a sectioned document.
  Hosted verification and release remain gated by S1.2/CR6 and the AL1 deployment hold.

## M6 — investment distributions: implemented behavior and limits

- Implemented and verified (disposable loopback PostgreSQL): funded/historical/linked dividend, fee
  and tax distribution evidence; one posted income/expense transaction per funded distribution; no
  ledger effect for historical distributions; dividend-reinvestment lot (`reinvestmentFrom`) adds to
  acquisition basis without a fabricated bank movement; duplicate-ID replay rejected; atomic evidence +
  ledger + balance writes with unchanged checkpoint on invalid commands; cross-owner and incompatible
  transaction links rejected at the posting boundary.
- Reinvestment basis versus external contribution: `investedValueMinor` counts a reinvestment lot
  exactly once toward basis while `amountMinor` retains the external contribution (₹10,000 external
  - ₹500 reinvested dividend = ₹10,500 basis, ₹12,000 market value, ₹1,500 unrealized gain, ₹500
    distribution return, ₹2,000 economic gain, external contribution still ₹10,000).
- V1 export protection and V2 distribution relationships are preserved; M4/M5 acquisition, disposal
  and FIFO protections remain intact.
- Not covered here: unrealized gain is never treated as income/expense (no CAGR/XIRR); `currentValue`
  is manual/confirmed-match only; no live prices or fabricated sync. Hosted verification and release
  remain gated by S1.2/CR6 and the AL1 deployment hold. This is **not** a production-readiness claim.

## FI2.9 — independent multi-PDF processing: implemented behavior and limits

- Implemented and verified: manual statement import accepts multiple PDFs in one selection. Each
  document independently tracks source identity, SHA-256 digest, extraction state, password-required
  state, extraction warnings, ready-for-review state, failed state and retry eligibility, and partial
  or completed approval. One locked, malformed, unsupported or failed document never blocks its
  siblings; ready documents can be prepared and reviewed while others remain unresolved. Mixed
  protected and unprotected PDFs are supported.
- Password reuse follows FI2.5: saved credentials are source-scoped by filename and tried per
  document; a document is prompted only when no saved credential unlocks it; a confirmed credential
  may be reused for compatible documents in the same batch. Plaintext credentials are never persisted
  and no new vault is created. Different passwords within one batch are supported.
- Processing is bounded: documents are extracted sequentially (one at a time) to bound memory, CPU
  and extraction attempts. Files with identical original bytes share one session, and fingerprint
  matching prevents duplicate ledger effects on retry.
  Retry targets only the affected document; successful approvals are not repeated.
- Reuses existing single-document and FI2.8 section review components. Each document has independent
  account selection and FI2.6 advisory mappings; one document's selected target is never propagated
  to another. Approval remains explicit at the per-document/per-section financial boundary; there is
  no batch posting and no new ledger posting implementation. FI2.8 authoritative section membership
  and unresolved-row blocking are preserved.
- No new database table or migration: existing import persistence (import candidates with fingerprint
  dedup) already supports independent document records, so migrations 001–026 remain unchanged.
  Migration 027 belongs to M7; 028 is reserved for M9. Owner isolation, atomic approval and existing
  backup boundaries are preserved.
- FI2.10 and FI2.11-FIN are tracked separately below. Cross-source matching requires explicit
  resolution. Review redesign (FI2.13) remains deferred. Hosted verification and release remain
  gated by S1.2/CR6 and the AL1 deployment hold.

## FI2.10 — parser compatibility and bounded OCR: implemented behavior and limits

FI2.10 improves statement-document parsing compatibility and bounds the local OCR path on branch
`fi2-parser-ocr-compatibility` (baseline `5e6e65d`). It reuses existing FI2.1–FI2.9 infrastructure
(`pdfjs-dist`, vendored Tesseract.js worker under `public/ocr`, `statementParser`,
`statementDocument`, `statementReconciler`, `StatementImportScreen`) and adds no dependencies.

### Compatibility matrix (synthetic, representative; not actual issuer compatibility)

| Layout                                     | Supported | Notes                                                                                                                                              |
| ------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standard bank statement (native text)      | Yes       | Dated INR rupee rows with DR/CR, exact paise                                                                                                       |
| Credit-card statement (native text)        | Yes       | Dues, limits and dated INR rows; amounts due are evidence only                                                                                     |
| Multi-page statement with repeated headers | Yes       | Exact-repeat headers/footers suppressed; identical genuine rows preserved                                                                          |
| Wrapped transaction descriptions           | Yes       | Text fragments preceding a row are joined to its description                                                                                       |
| Multi-account document                     | Yes       | FI2.8 section attribution preserved; ambiguous sections blocked                                                                                    |
| Password-protected PDF                     | Yes       | FI2.5 saved/source-scoped passwords, bounded attempts, explicit unlock                                                                             |
| Indian currency (lakhs/crores grouping)    | Yes       | Via `parseRupees` Indian grouping validation                                                                                                       |
| Supported date formats                     | Yes       | `YYYY-MM-DD`, `D/M/YYYY`, `D Month YYYY`                                                                                                           |
| Image-only scanned statement               | Partial   | OCR fallback only when no native text; bounded; no hosted API                                                                                      |
| Mixed native-text/image document           | Partial   | Native pages lacking financial content are flagged `incomplete` and OCR'd alongside image-only pages; unextracted pages stay visible as incomplete |
| Column-based debit/credit                  | No        | Amount must be at line end with DR/CR; no fabrication                                                                                              |
| Foreign currency / non-INR                 | No        | INR only                                                                                                                                           |
| Scanned pages beyond OCR page cap          | No        | Capped; unprocessed pages remain unreviewed                                                                                                        |

### Exact processing bounds (`src/data/pdf.ts`)

- `MAX_DOCUMENT_SIZE_BYTES = 25 MiB` — documents larger than this are rejected before parsing.
- `MAX_PAGES = 50` — documents with more pages are rejected.
- `MAX_OCR_PAGES = 20` — at most 20 pages per document are sent to the OCR worker.
- `OCR_RENDER_SCALE = 2` — render resolution ceiling for OCR page renders.
- `MAX_OCR_RENDER_PIXELS = 4,000,000` — absolute render pixel ceiling so an oversized page cannot allocate a memory-exhausting OCR canvas; oversized pages are marked failed, not processed.
- `MAX_EXTRACTION_ATTEMPTS = 5` — credential unlock attempts (applied by the caller across saved passwords).
- Extraction is sequential (one document at a time); one OCR failure or slow document does not invalidate ready siblings.
- Per-page OCR failure is isolated (that page marked failed, others continue); worker termination and document cleanup are preserved in `finally`.
- Cancellation via `AbortSignal` stops further OCR pages and returns what was extracted.
- OCR confidence is reported only when genuinely returned by the engine; no confidence is invented.

### Native text first, OCR only where needed

`extractPdfText` extracts native text per page and records which pages are image-only. `extractPdfWithOcr`
returns the native result when every page has extractable text. For mixed-content or image-only documents,
OCR runs only on the image-only pages (capped at `MAX_OCR_PAGES`); image-only transaction pages are not
silently ignored. Native pages that carry text but no financial content are flagged `incomplete` and OCR'd
in case they hold unextracted image-based content; pages that remain unextracted stay visible as
incomplete and are never treated as a fully extracted statement.

Repeated-line suppression now requires reliable structural context (a page/header-footer marker, an
institution running header, an account section line, or balance evidence). Repetition alone never
discards a line: repeated legitimate wrapped-description fragments, account identifiers and genuine
transaction rows are preserved for review; only structural headers/footers are suppressed. Original line
provenance is retained, and wrapped description fragments cannot be attached across transaction,
account-section, balance-evidence or page header/footer boundaries.

### Financial uncertainty safeguards

- Amounts, dates and debit/credit direction are taken only from the source row; nothing is fabricated.
- Parser-derived fields remain reviewable; low-confidence or ambiguous evidence is unposted until resolved.
- FI2.8 authoritative account-section membership is preserved; unattributed rows remain blocked from posting.
- Original-byte SHA-256 document identity and exact duplicate-posting protection are unchanged.
- Cross-source duplicate prevention (FI2.11) reuses the existing deterministic candidate detection and
  explicit resolution controls; no automatic merging.

### Migration

No migration is required for FI2.10 (existing extraction results and import records are reused).
Migration 029 belongs to the FI2.11 acceptance branch. Migration 028 remains reserved for M9.
Migrations 001–027 are unchanged. FI2.10 reuses the existing storage for its extraction results.

### Local vs hosted support

OCR and parsing run locally in the browser; no financial documents are uploaded to third parties and no
hosted OCR/LLM API is used. The hosted build (`PANAM_HOSTED_BUILD=1`) is intentionally rejected by the
AL1 deployment hold. If hosted OCR cannot safely fit existing runtime restrictions, scanned documents
retain an explicit unsupported/scanned status rather than pretending hosted OCR is implemented.

### Verification

Frontend suite 966 passed; coverage Statements 92.5% / Branches 86.47% / Functions 96.92% / Lines 95.41%;
canonical Turbopack static export passes with 61 prerendered `index.html` files and 145 precache entries;
`PANAM_HOSTED_BUILD=1` build is intentionally rejected. Actual OCR execution (canvas/Tesseract) is not
exercised in jsdom unit tests (no canvas 2D context / pdfjs worker), so the OCR path is covered by
bounded-logic unit tests plus the existing browser receipt-OCR E2E; this limitation is tracked here.

## FI2.17 — issuer statement compatibility and OCR acceptance (fi2-issuer-ocr-compatibility)

Compatibility and acceptance milestone, not a new accounting engine. Real issuer statement
compatibility was validated against the existing FI2 import infrastructure (`src/data/pdf.ts`,
`src/data/backend/pdf-text.ts`, `src/domain/import/*`, FI2.12 reconciliation). No new parser,
no new migration, no new dependency, no hosted OCR, no real issuer documents accessed.

### Fixture inventory (all synthetic; no real issuer documents in the repository)

| Fixture                                           | Provenance                         | Content                                                                  | Password              | Evidence level                                |
| ------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------ | --------------------- | --------------------------------------------- |
| `e2e/fixtures/panam-b31-q7k4m2.pdf`               | Synthetic placeholder              | Single-page title only ("Panam B3.1 Synthetic Statement")                | none                  | Backend regression only; no statement content |
| `e2e/fixtures/synthetic-multi-page-statement.pdf` | Labeled synthetic HDFC Bank layout | 2 pages; 2 dated INR debit rows (₹100.00, ₹200.00); repeated page header | none                  | Actual backend text extraction verified       |
| Encrypted PDFs                                    | Generated at runtime in tests only | Not committed; synthetic non-secret passwords                            | synthetic (test only) | Not committed; no plaintext in repo           |

No actual HDFC / ICICI / SBI / Axis / IDFC FIRST / HSBC / Amex / CDSL / NSDL / CAMS / KFintech issuer
document is present in the repository, and none was accessed or downloaded. Every issuer below is
therefore **verified with synthetic layout PDF only** or **not tested** — none is "verified with actual
authorized issuer document".

### Issuer compatibility matrix (actual evidence)

| Issuer / format                                   | Extraction mode                     | Password | Parsed fields verified                                       | Expected vs actual txn | Balance reconciliation                               | Status                                            |
| ------------------------------------------------- | ----------------------------------- | -------- | ------------------------------------------------------------ | ---------------------- | ---------------------------------------------------- | ------------------------------------------------- |
| HDFC Bank (synthetic layout)                      | Backend native text (`pdf-text.ts`) | none     | Institution, date, INR amount, DR direction, repeated header | 2 vs 2                 | Not attested (no opening/closing balance in fixture) | Verified with synthetic layout only               |
| ICICI Bank                                        | —                                   | —        | —                                                            | —                      | —                                                    | Not tested                                        |
| State Bank of India                               | —                                   | —        | —                                                            | —                      | —                                                    | Not tested                                        |
| Axis Bank                                         | —                                   | —        | —                                                            | —                      | —                                                    | Not tested                                        |
| IDFC FIRST Bank                                   | —                                   | —        | —                                                            | —                      | —                                                    | Not tested                                        |
| HSBC India                                        | —                                   | —        | —                                                            | —                      | —                                                    | Not tested                                        |
| Credit cards (HDFC/ICICI/SBI Card/Axis/HSBC/Amex) | —                                   | —        | —                                                            | —                      | —                                                    | Not tested (dues/limit/minimum-due not exercised) |
| CDSL / NSDL CAS, CAMS/KFintech, broker demat      | —                                   | —        | —                                                            | —                      | —                                                    | Not tested (FI2.16 restrictions apply)            |

### Account identification regression (FI2.17-FIN)

**Defect:** `statementParser.ts` captured the first bare 4-digit number on any transaction line as
`lastFourDigits`. A year inside a transaction date (e.g. `2026` in `2026-01-15`) was stored as the
account last-four, corrupting account attribution and reconciliation matching.

**Correction:** last-four capture now requires account context
(`account|a/c|acct|card|ending|savings|current` preceding the 4 digits); bare years are no longer
captured. Legitimate masked bank/card identifiers in account context (e.g. `Account **** 1234`,
`Card ending in 2025`) are still captured. Statement-period years and reference numbers are not.
Per-line `lastFourDigits` is taken from the transaction line itself; account section attribution at
review/gating is handled by `statementDocument.ts` (unchanged, already account-context based).

**Regressions added (8 tests, all pass):** ISO date year; D/M/YYYY and D Month YYYY years; account
context ending in 2025/2026; masked bank and card identifiers; statement-period years and reference
numbers; missing account identifier; per-section last-four attribution; shared last-four across rows.
`statementDocument.ts`, `statementReconciler.ts` and callers are unchanged; incorrect or missing
account evidence cannot establish a remembered mapping or authorize posting (approval stays explicit
at the FI2.11/FI2.13 financial boundary).

### Actual OCR execution — LANGUAGE MODEL RESOLVED, RECOGNITION UNVERIFIED

Chromium 159.0.8154.6 (playwright chromium v1255) is installed via `npx playwright install chromium`.
OCR runtime assets are present and wired:

- `public/pdf.worker.min.mjs`, `public/ocr/worker.min.js`, WASM cores in `public/ocr/`

**Root cause of prior blocker:** `createWorker("eng", 1, ...)` in `src/data/pdf.ts` was called without `langPath`.
Tesseract.js 7.0.0 worker then attempts external CDN retrieval of `eng.traineddata.gz` from
`https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0/` — which fails in this restricted environment,
causing `extractPdfWithOcr` to throw and the UI to report "Password required".

**Resolution applied:**

1. Downloaded official English traineddata from the Tesseract.js language-data distribution referenced by
   the installed worker:
   - URL: `https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0/eng.traineddata.gz`
   - Variant: English (eng), Tesseract.js-data 4.0.0 distribution, gzip-compressed
   - License: Apache 2.0 (Tesseract) / BSD (Tesseract.js-data) — verify at source
   - Size: 10,923,060 bytes gzipped (~23,466,654 bytes uncompressed)
   - SHA256: `ed350f3752f81ee8f38769edc14d92d997dababe23b565c59879372cc46a2468`
   - Placed at `public/ocr/eng.traineddata.gz` (served in canonical export at `out/ocr/eng.traineddata.gz`)
2. Configured `createWorker("eng", 1, { workerPath: "/ocr/worker.min.js", corePath: "/ocr", langPath: "/ocr", gzip: true })`
   in `src/data/pdf.ts` — local langPath, no external retrieval.

**Remaining recognition issue:** After the above changes, `extractPdfWithOcr` still throws in the browser
context (UI reports "Password required" for scanned PDFs). The exact cause — likely the Tesseract worker's
fetch mechanism for loading traineddata from `langPath` — requires further investigation beyond this
timebox. All OCR resource limits are preserved (`MAX_OCR_PAGES=20`, `MAX_OCR_RENDER_PIXELS=4,000,000`,
`OCR_RENDER_SCALE=2`, `MAX_PAGES=50`, `MAX_EXTRACTION_ATTEMPTS=5`).

All OCR unit tests in `src/data/pdf.test.ts` mock `tesseract.js` and `pdfjs-dist`; they verify bounded
logic only — **mocked OCR**, not real OCR compatibility evidence. The browser receipt-OCR E2E
(`e2e/fp13.spec.ts`) runs against an image receipt, not a PDF, and was not exercised against the new
language model.

**Synthetic scanned fixtures** generated via Playwright+Chromium HTML→PNG→image-only PDF:

- `e2e/fixtures/scanned-single-page-statement.pdf` (HDFC Bank layout, dated INR rows, genuine repeat)
- `e2e/fixtures/scanned-multi-page-statement.pdf` (ICICI Bank, 2 pages)
- `e2e/fixtures/low-quality-scanned-statement.pdf` (HSBC India)
- `scripts/generate-scanned-ocr-fixtures.mjs` (fixture generator)

**OCR acceptance test:** `e2e/ocr-acceptance.spec.ts` — verifies Chromium loads, OCR runtime assets
are reachable (HTTP 200), `eng.traineddata.gz` is present, and fixtures exist. Actual text recognition
through the UI could not be confirmed due to the recognition issue below. All fixtures are synthetic /
fictional; no real issuer documents used.

**OCR fidelity — controlled stage comparison (same fictional content, same Tesseract 7 engine, local
`eng.traineddata.gz`):**

- Clean screenshot (Stage A): conf **94**, all fields exact ("CAFE MOCHA", "SALARY CREDIT", ₹150 DR ×2,
  ₹25,000 CR, ₹849 DR, ₹2,000 DR).
- pdf.js rendered canvas of embedded PDF image (Stage C): conf **~31**, garbled text.
- Scale-1 / smoothing-off / aspect-preserving variants: conf **0–36**, all garbled or blank.
- **Degradation occurs at pdf.js rendering → canvas → Tesseract, not at the source image, Tesseract,
  or the language model.** Nine render configurations did not recover usable OCR. Root cause remains
  unresolved; this is reported as a limitation, not established as an inherent PDF.js defect.

**Fixture ground-truth discrepancy (pre-existing, not introduced here):**
`scanned-single-page-statement.pdf` lists: opening ₹10,000; CAFE MOCHA ₹150 DR ×2; SALARY CREDIT
₹25,000 CR; AMAZON.IN ₹849 DR; ATM ₹2,000 DR. Listed rows sum to **₹31,851**, but the stated closing
balance is **₹31,001** (difference **₹850**). Arithmetic does not reconcile. Documented here as-is;
no transaction value or expected assertion was changed to force reconciliation.

### Password / multi-document / financial safety

No changes. FI2.5/FI2.9 password lifecycle (saved/source-scoped, bounded attempts, explicit unlock,
AES-GCM vault, no plaintext), FI2.8 section boundaries, FI2.11 duplicate prevention, FI2.12 ledger
reconciliation and FI2.16 investment restrictions (funded import, linked sale proceeds and new cash
postings unsupported through import) are preserved. Extraction remains distinct from approval; nothing
posts automatically.

### Real issuer documents required for acceptance (prioritized)

| Priority | Document type                                 | Layouts / fields that must remain visible                                                                                                               | Safe sanitization                                                                                | Expected financial assertion                                                                  |
| -------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 1        | HDFC Bank statement                           | Opening/closing balance, debit & credit columns, UPI/NEFT/IMPS/card descriptions, wrapped descriptions, repeated headers/footers, genuine repeated rows | Redact account numbers beyond last-four, customer name/address; keep amounts/dates/dates legible | Exact paise per row; DR/CR direction; opening + credits − debits = closing                    |
| 2        | ICICI / SBI / Axis bank statement             | Same as above; running balance                                                                                                                          | Same as above                                                                                    | Balance reconciliation vs historical ledger (FI2.12)                                          |
| 3        | HDFC / ICICI / SBI Card credit card statement | Purchases, refunds, fees, interest, actual taxes (GST), previous/closing outstanding, minimum due, credit limit, available credit                       | Redact card number beyond last-four                                                              | Positive-debt convention preserved; limit/available/minimum-due not confused with outstanding |
| 4        | IDFC FIRST / HSBC bank statement              | Same as priority 1                                                                                                                                      | Same as priority 1                                                                               | Exact paise and valid civil dates                                                             |
| 5        | CDSL / NSDL CAS; CAMS/KFintech consolidated   | Security names/ISIN, demat account id, acquisition dates, decimal quantities, prices/amounts, purchases/sales, dividends, charges, dated valuations     | Redact PAN, client id beyond last-four                                                           | Holdings snapshot vs movements distinguished; FI2.16 restrictions preserved                   |

Synthetic layouts do not establish real issuer compatibility. Do not mark untested issuers as supported.

### Verification (this session)

- `verify:fast`: typecheck, lint (0 errors), docs:check, secrets:tracked — passed.
- `test:coverage`: 1,095 frontend tests / 113 files, 0 failed; coverage Statements 92.72 / Branches 86.89 / Functions 96.81 / Lines 95.53 (floors 85/80/85/85 met).
- Backend (disposable loopback PostgreSQL, scoped roles, forced RLS): 240 passed, 0 failed, 7 skipped (7 are environment-gated hosted suites; local logic fully verified).
- `secrets:staged`: passed; `git diff --check`: clean.
- Canonical Turbopack static export (unchanged source, already verified): 64 routes, 61 prerendered `index.html`, 144 precache entries, `offline.html`, `sw.js`, `sw-precache.json`, `manifest.webmanifest`, `public/ocr/*` and `public/pdf.worker.min.mjs` present; export secret scan against `out/` clean.
- `PANAM_HOSTED_BUILD=1 npm run build`: intentional AL1 refusal ("AL1 deployment is on hold...").
- Migrations unchanged: 001–027 + 029 present; 028 and 030 unused; no new migration.
- 424 functional checklist entries preserved.

### Recommendation

Accept the **parser correction + regressions** separately (verified: exact paise, valid dates, DR direction, no year-as-account-id, account context preserved). **Block full FI2.17 acceptance** until actual OCR execution (browsers installed) and real authorized issuer documents are provided. Do not declare full issuer or OCR compatibility.

- Cross-source linking requires the cloud review. Byte-identical PDFs share one owner-scoped document identity within
  each review type. The preview offers up to ten ledger candidates per row. Legacy accepted candidates without FIR2
  receipts remain closed and carry no inferred transaction association.
- Investment imports apply valuations only. Purchases, sales, dividends, fees and taxes remain review-only in this
  workflow. PDF restoration requires an explicit upload of the original byte-identical file to an existing approved
  or applied review. Sync journals and provider backups have separate retention.
- Hosted migration and real Gmail acceptance remain pending. Six hosted-only backend cases were skipped under the local
  constraint. They cover B2.1 workspace publication, B2.2 sync, B2.3 staged migration and browser sync, B2 rollback, and
  B3 Financial Imports on isolated Neon with synthetic Gmail. Gmail fetch restrictions and S1.2 containment remain in
  place.
- **FIR10.1 closed both outstanding local test failures.** Branch coverage rose from 79.95% to 80.18% against the
  unchanged 80% threshold. The B1 Google-link test verifies the existing expiry contract against PostgreSQL and
  confirms that an expired session is rejected. All 506 frontend/domain tests and 12 affected backend tests passed.
  The six hosted cases remain unverified. The earlier Turbopack worker-port permission error remains an environment
  limitation. FIR10's Webpack static export and eight relevant browser passes remain the latest build and browser evidence.
- Hosted containment, production recovery and actual credential/key retirement remain outstanding. The dedicated
  remediation branch has not been merged into the FIR baseline. See [S1.2](#s12--reversible-backend-containment--unresolved-key-retirement).

## S1.2 — reversible backend containment / unresolved key retirement

- **Completed implementation:** commit `6160bf1` is an ancestor of `main`. With
  `PANAM_BACKEND_CONTAINMENT=true`, the API returns a generic 503 before auth, database, OAuth, Gmail, vault, or
  maintenance work; Gmail remains locked. This is source-verified behavior, not proof that a hosted environment is
  currently configured or contained.
- **Still open:** actual compromised-key/credential retirement has not been demonstrated on `main`. The separate
  `security-s2` commit `80c1e80` is **not** an ancestor of `main`; its existence on another branch/worktree does not
  mean the rotation/remediation work is merged or complete.
- **Blocked in this documentation-only checkpoint:** hosted containment verification, production recovery, and
  secret/key inspection/rotation require explicit authorized execution. No security remediation is marked complete.

## CL11.4 — combined synchronization correctness verification (2026-12-12)

- Local verification of the complete CL11 candidate (`cloud-cl11-sync-correctness`, HEAD `b6b4193`, main
  `3e0542c`) on Node 24.15.0. Cherry-picked CL11.3 `backend/sync-pg.test.ts` onto CL11.2 cleanly
  (`b6b4193`); original backend branch/worktree preserved; `main` untouched.
- Frontend: 716 passed / 0 failed (90 files); coverage thresholds preserved 85/80/85/85
  (94.53/86.46/97.65/97.44).
- Backend (`verify:backend`, disposable loopback PostgreSQL): **137 passed / 0 failed test assertions / 7 skipped**;
  environment-gated suites stay skipped (isolated Neon / object storage / Gmail). `sync-pg.test.ts` (CL11.3) passes
  **10/10** both in isolation and in the shared combined run; its sync client is RLS-scoped to a synthetic owner, so it
  no longer depends on suite execution order. Disposable cluster teardown verified.
- Static exports: local-mode build passed (Turbopack, 64 routes, 144 precache entries); the local cloud-auth build
  (`NEXT_PUBLIC_PANAM_CLOUD_AUTH=true next build --webpack`) also runs without hosted deployment flags and produces
  routes, `sw.js`, `sw-precache.json`, `manifest.webmanifest`, `offline.html`; the deployment hold blocks only
  hosted/Vercel builds (`PANAM_HOSTED_BUILD`). Secret scans pass.
- Browser verification blocked: no Chromium/WebKit binaries installed; none installed or downloaded per constraints.
- Documentation: `docs:check` passes (35 active documents, 0 unresolved). The `drive-backup-panel.tsx` references are
  intentional historical records of the CL10.3 retirement; no correction, no retired functionality restored.
- Functional checklist `docs/13-functional-feature-checklist.md`: 424 entries unchanged.
- No confirmed production defects. Remaining limitations: hosted backend acceptance (blocked by deployment hold,
  pending authorization) and browser verification (no browser binaries).

## CR1 — targeted reliability baseline (2026-12-11)

- Clean starting tree at expected main `0df27372a0096c2bf7c0b487812da9c1a541eabc`; S1.2 `6160bf1` is an ancestor.
  Documentation-only branch `reliability-cr1-baseline`; no production code, hosted service, credential, or real
  financial data was used. Functional checklist count remains 424.
- Node 24.15.0 Webpack static export passed (64 routes, 180 precache entries). Standard Turbopack build failed before
  compile because its worker could not bind a port, including elevated retry; this is an environment limitation.
- Targeted local tests: app initialization, storage, and restore concurrency passed 11/11; sync/workspace/quota/
  maintenance selection passed 10, skipped 4 database/host-gated cases. The selected offline/theme browser suite failed
  8/8 due to stale UI/cache selectors plus service-worker controller/cache behavior; see FP-1.2 above and the ordered
  plan in `docs/10-implementation-roadmap.md#11-cr-reliability-baseline-and-execution-plan`.
- React #418 and Chromium dark-theme reload defect were not reproduced in the isolated temporary probe. The single
  chunk-load/socket warning needs repeat evidence. CR7.1 remains resolved by FIR9; CR1 found no regression evidence.
- Sync, resumable publication, cross-device convergence, quota, maintenance and backup behavior retain their existing
  local/hosted acceptance boundaries; CR1 did not rerun hosted tests, real-Gmail flows, destructive maintenance, or
  broad financial/backend suites.

## CR2.1 — reliability browser test contracts (2026-12-11)

- `e2e/helpers.ts` now centralizes real local onboarding for `e2e/smoke.spec.ts` and `e2e/offline-pwa.spec.ts`.
  Tests use current accessible names: “Welcome to Panam”, “Continue without an account”, “Overview”, “Transactions”,
  “Insights”, plus responsive `Workspace` / `Primary` navigation. The mobile Add test follows the existing quick-entry
  panel link; onboarding and workspace setup are not bypassed.
- Cache assertions derive `${manifest.version}-shell` and `${manifest.version}-assets` from `sw-precache.json`. The
  update case waits for the app's expected `controllerchange` reload before checking control, current caches and
  obsolete-cache removal.
- A fresh Node 24.15.0 Webpack export (64 routes; 180 precache entries) passed the focused startup/navigation/theme/
  offline selection **18/18** with one worker across Chromium and mobile WebKit. This included offline route navigation,
  representative IndexedDB CRUD/backup, theme reload and cache update/removal. No production/backend files changed;
  the checklist remains 424.
- A wider 28-case, six-worker run before the final responsive-navigation and controller-reload corrections was
  **14 passed / 14 failed**. The final serial run did not reproduce those failures. Multi-worker stability,
  browser-process restart and offline workspace restriction after logout remain unverified.
- No application failure remains in the focused serial subset. Delayed IndexedDB/cloud-session startup and React #418
  under those conditions remain verification gaps. CR7.1 remains resolved by FIR9.

## CR2.2 — startup and session verification (2026-12-11)

- Clean base `a2814203f09536e358af61b633f22dccbb805e90`, Node 24.15.0, existing production export; S1.2 (`6160bf1`)
  is an ancestor. No product/backend changes or credentials/hosted services. Checklist remains 424.
- Added deferred IndexedDB initialization, AppShell loading/no-zero/no-empty gating, delayed synthetic cloud session,
  and sign-out offline cached-workspace denial across remount: 9/9 focused unit tests pass. Direct `/accounts/` navigation
  and refresh, theme reload and React hydration/#418 checks passed in serial Chromium + mobile WebKit. No React #418 or
  hydration mismatch was reproduced.
- Six-worker Chromium + mobile-WebKit result: original selected 28 cases **17 passed / 11 failed**; expanded suite after
  two new browser cases **21 passed / 9 failed**. Failures clustered in the real “Opening Panam…” state exceeding the
  existing assertion window, detached mobile Add-panel UI, service-worker control timeouts, and aborted static Next
  route requests during concurrent navigation. Affected serial checks passed after correcting the valid missing-record
  expectation and controller-change reload synchronization. The remaining six-worker result is a test/browser-load
  verification gap; no production defect was confirmed. Do not increase timeouts to suppress it.
- `e2e/offline-pwa.spec.ts` still verifies activation, control, cache state, offline routes and local CRUD/backup. A
  focused service-worker activation rerun passed 2/2. This checkpoint covered local synthetic offline sign-out in
  component tests. CR3 below records the persistent-profile browser results.

## CR3 — offline durability acceptance (2026-12-11)

- Clean base `52885446c3ca7bede1b60ea93faa0fe8773d4705` with S1.2 (`6160bf1`) in its ancestry. Node 24.15.0.
  Reused the verified local-mode export and built a cloud-enabled Webpack export with 64 routes and 180 precache
  entries. The cloud fixture used a disposable loopback PostgreSQL 17.12 cluster, migrations 001–015, and synthetic
  guest sessions through the real Panam API. The functional checklist remains at 424 entries.
- **Serial results.** Chromium 159 and Playwright WebKit 27.2 passed 5/5 browser cases each. That includes two new
  CR3 cases and three existing PWA cases per browser. The focused frontend and domain tests passed 34/34. The backend
  sync suite passed two local cases and skipped its hosted/database-gated case.
- **Process restart.** Playwright reused each engine's profile directory after the original process exited with code
  zero. The replacement process started on a blank page with offline mode enabled. The server already rejected
  connections and served static assets with HTTP `no-store` when online. Direct Accounts navigation used the active
  worker. Two transactions and the 92,500-paise balance survived with their original IDs. The cloud copy also retained
  the same pending command and checkpoint across restart.
  Chromium PIDs were `87141 → 87162` for local mode and `87209 → 87218 → 87222` for cloud, including signed-out cold
  launch. WebKit PIDs were `87244 → 87259` for local mode and `87305 → 87327 → 87418` for cloud.
- **Update and reconnect.** A second manifest hash activated at the same worker URL and loaded the changed static
  Overview document offline. Old Panam caches were removed, current caches held no API responses, and IndexedDB
  still held both transactions and the pending command. The fixture dropped the reply after committing the command.
  An identical retry drained the outbox at revision one. Local and server balances and transaction IDs matched.
  The shell version moved from `panam-shell-0d1c5d89569e413c` to `panam-shell-1a50a8ed2a44f0aa`.
- **Offline access.** Authorized guests reopened their own downloaded workspace. After successful sign-out, the
  session endpoint returned 401 and cold launch, offline reload and direct transaction navigation all showed the
  session gate. The original IndexedDB rows remained intact. A second guest in that profile had its own offline cache.
  The first guest's transaction ID returned “Record not found” for the second guest, and the loopback API returned
  404 for the second guest's unpublished copy and 409 when it requested the first owner's sync cursor.
- **Observed limitations.** Both engines logged a missing lazy Lucide `utensils` chunk when Overview first opened
  offline after cache replacement. `src/components/master-data/category-icon.tsx` supplies the circle fallback.
  The current precache generator indexes documents and their immediately referenced assets. Offline transaction
  submission also used Next's full-document navigation fallback when its route payload was unavailable. These paths
  preserved the screen and ledger checks. CR3 changed test code and documentation only.
- Playwright WebKit used iPhone 13 emulation on macOS. Physical iOS Safari, installed PWA, abrupt termination and the
  current hosted deployment remain unverified. Hosted cold launch, logout, ownership and replay need a separate
  authorized repeat. [Historical hosted B2.3 evidence](backend-b1-setup.md#hosted-b23-acceptance-evidence)

For a serial repeat, use local-mode `out/`, point `PANAM_CR3_CLOUD_EXPORT` at a separate Webpack export built with
`NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`, and set `PANAM_CR3_PG_BIN` to the local PostgreSQL binary directory. Run
`DEBUG=pw:browser node_modules/.bin/playwright test e2e/offline-durability.spec.ts e2e/offline-pwa.spec.ts --workers=1`.
The process log records launches and exits with distinct PIDs.

### FR6.1 — domain regression coverage (2026-12-11)

Ten test-only regression cases now cover statement-document ambiguity/malformed input and exact-paise balance
checks, master-data flow/editing rules, and financial aggregation boundaries. All 28 selected tests and the
three-module coverage run passed on Node 24.15.0; no production code or threshold changed and no defect was
reproduced. Before/after module figures are in the
[FR6.1 roadmap record](10-implementation-roadmap.md#fr61--meaningful-domain-regression-coverage).

Remaining gaps are representative real-institution statement fixtures, additional malformed/unsupported parser
variants, aggregation guard/risk boundaries, and transaction/investment/email cases deferred by the three-module
limit. The full application suite, build and browser tests were not rerun. All 424 checklist entries remain.

### FR6.2 — parallel browser-run instability

The CR2.2 six-worker runs passed 17/28 and 21/30. Startup assertions, Add-panel detachment, worker control and
aborted route fetches were the failure clusters. CR3 uses serial acceptance and leaves the parallel matrix open.

**Diagnostic repeat (2026-12-11, same day).** Repeated in the isolated `panam-web-fr62` worktree on
`refactor-fr6-2-browser-stability` from `main` `663d123` (S1.2 `6160bf1` and FR6.1 `918266e` ancestors), Node
24.15.0, Playwright 1.65.1, Chromium and mobile WebKit, CI unset, zero retries, on a host at load 4–5 of 12
cores with an isolated static-server port. A 12-case representative subset (first launch, workspace navigation,
mobile Add, direct navigation/refresh, initial service-worker/offline loading, service-worker update; both
engines) reproduced the earlier instability with the unchanged contracts: serial **12/12** (18.1s) versus six
workers **8/12** (18.5s). All four failures were Chromium: three cold-boot gates still showing the real
"Opening Panam…" state past the 5-second default expect window, plus one 15-second service-worker control
timeout. No React #418, hydration mismatch, wrong financial content, or isolation failure appeared.

Root causes identified and corrected in test-harness code only (`e2e/helpers.ts`, `e2e/smoke.spec.ts`,
`playwright.config.ts`, new `e2e-pw/static-server.mjs`): (1) cold-boot readiness used the fixed 5-second expect
window and a shared `python3 -m http.server` that was the contention point of parallel cold boots; (2)
`waitForServiceWorker` pinned one execution context and raced the app's own `controllerchange` reload; (3) the
mobile Add test clicked the quick-entry panel link without requiring the open dialog. Fixes: a deterministic
Node static server with the same directory-redirect/404 semantics (verified by request matrix), explicit cache
headers, and no per-connection threads; a service-worker helper that polls the controller state cheaply, then
re-loads once and requires the activated controller on the settled document (15-second activation window
unchanged); `completeOnboarding` settles that reload before returning; one 20-second cold-boot gate for the
first onboarding/root-redirect assertions only — strictly inside the 30-second test budget so a boot that never
completes still reports the assertion with a page snapshot, not an opaque test timeout; and an Add-dialog
visibility gate. Timeouts were not raised blanket; no retries, no deleted tests, and no worker-count reduction.

Final verification with the corrected contracts, one run per mode: targeted repeat of the previously failing
mobile-WebKit service-worker update case 1/1 (3.0s); 12-case subset serial **12/12** (18.3s) and six workers
**12/12** (8.8s); full `smoke` + `offline-pwa` matrix (30 cases) serial **30/30** (42.9s) and six workers
**30/30** (18.9s). The detached-Add-link and aborted-route-fetch clusters did not reproduce after the contract
corrections; superseded Next.js RSC requests remain expected browser behaviour and their server-side
broken-pipe noise is gone. Residual environmental risk: heavy unrelated host load can stall any browser run
(the earlier same-day attempt saw load 38 and 17-minute serial stalls; an intermediate debugging run was also
distorted this way). No production behaviour changed and no application defect was confirmed. The functional
checklist retains all 424 entries.

**2026-12-11 focused repeat:** on the accepted FR6.1 + CL3.0 baseline, a fresh 64-route Webpack export and ten
representative cases produced **3 passed / 7 failed with six workers** and **7 passed / 3 failed with one
worker**. The serial run lasted 17.4 minutes; direct-navigation cases stalled for 8.2 and 7.1 minutes despite
30-second test timeouts. Startup/error-boundary pages and static-server broken pipes were captured. Post-run
load averages were 38.74/30.24/17.62. The failure is reproduced, but a parallel-only cause is not established.
No timeout or harness/product change was made. Exact configuration, selection and limits are in the
[FR6.2 roadmap record](10-implementation-roadmap.md#fr62--parallel-browser-stability-investigation). A future
repeat needs an idle host and focused browser/request tracing, not a speculative fix. All 424 entries remain.

### FR6.3 — repository verification workflow (2026-12-11)

Verification is now layered: `npm run verify:fast` (typecheck, lint, documentation references, tracked secrets),
`verify:frontend` (coverage thresholds + static export), `verify:backend` (full backend suite serially on a
disposable loopback PostgreSQL via `scripts/verify-backend-pg.mjs`), `verify:browser` (build + Playwright) and
`verify:release` (all layers + `secrets:staged`); `npm run verify` and `npm run test:e2e` are unchanged. The
backend harness deletes its temporary cluster afterwards, strips hosted-gate variables from the test environment,
and prints every skipped suite with the notice that a local run is **not** full backend acceptance — hosted
verification stays blocked per §S1.2/§CR6. Observed: `verify:fast`, `verify:frontend` and `verify:backend`
(116 passed / 0 failed / 7 skipped; skipped = browser-sync, financial-imports, rollback, staged-migration, sync,
vault-rotation, workspace) all passed on Node 24.15.0; Playwright collection plus one chromium smoke case
passed, while the full browser matrix remains governed by the FR6.2 finding above. No production code, schema,
dependency or coverage threshold changed, and no hosted service or private credential was used. All 424 entries
remain. Details: [FR6.3 roadmap record](10-implementation-roadmap.md#fr63--repository-verification-workflow-improvements).

## CR4 — sync integrity and device convergence (2026-12-11)

Base `d840ce3bea9af93343f779ed20ad91beee57105e` was clean and included S1.2. The serial browser test used the
existing CR3 Webpack cloud export, independent native IndexedDB contexts, production repository and sync functions,
real guest sessions, and a fresh loopback PostgreSQL 17 cluster per engine. The harness drove individual sync passes
and transport interruptions. Service workers were disabled for this test. CR3 covers worker and restart behavior.

| Scenario           | Observed result on both engines                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Publication        | An incomplete two-chunk upload stayed invisible and resumed at chunk one. Identical duplicate chunks succeeded. Changed bytes at an occupied ordinal and cross-owner submissions returned 409. Concurrent publish requests returned the same receipt. A different manifest was rejected, and replaying the original publication after ledger edits preserved revision 10.                            |
| Concurrent changes | Two independent commands raced from revision zero. The losing device kept its command, rebased it without an explicit choice, and both records converged. An offline edit from revision two conflicted with a second remote rename made from revision three. Review showed the latest remote name and compatible reapply preserved the chosen local name.                                            |
| Deletion           | Reapply of a stale edit failed and preserved its pending ID. Choosing the cloud deletion archived that exact command. A fresh command at the current checkpoint could not recreate the tombstoned ID.                                                                                                                                                                                                |
| Interrupted sync   | Of four queued financial commands, one expense committed before the next push was interrupted. The sender retained the other three IDs in order. An interrupted pull left the second device at revision six. Retry completed revisions seven through ten. Each original command received its original acknowledgement on replay. Reusing the transfer command ID with changed contents returned 422. |
| Financial effects  | The 1,234-paise expense, 2,500-paise transfer, 4,000-paise card settlement and 999-paise recurring payment produced exactly four transactions. Each journal revision contained its transaction and affected account IDs together with any linked payment or occurrence. The final bank balance was 91,267 paise, the wallet held 2,500 paise and card debt was 11,000 paise.                         |
| Final state        | Both canonical workspace serializations matched the authenticated PostgreSQL download. Both devices had checkpoint revision 10 in the same epoch, empty active and parked queues, and no conflict marker. Both opened Accounts through the production UI.                                                                                                                                            |

Node 24.15.0 results were **2/2 serial browser cases**, one per engine, **34/34 frontend and domain tests**, and
**10 passing backend cases**. Two isolated-Neon cases remained gated. The focused FIR10 statement run selected three
cases and filtered out 24 others. FIR10's existing duplicate-approval, interrupted-response and source-reconciliation
checks were reused. CR3 already covers a lost reply after commit, actual browser restart, shell replacement and
signed-out cached-workspace denial.

No production defect was reproduced. Current hosted routing, provider storage and independent physical-device
convergence remain unverified. The functional checklist retains all 424 entries.
To repeat, use the two CR3 local fixture paths described above and run
`node_modules/.bin/playwright test e2e/sync-convergence.spec.ts --workers=1`.

## CR5 — storage and restore durability (2026-12-11)

The clean starting HEAD was `9e60f97b4e8326295a072add0b0fff473db2d262` and included S1.2. The local `main` ref
still pointed to CR3, so CR5 branched directly from the requested CR4 commit. Verification used Node 24.15.0,
fresh loopback PostgreSQL 17 with migrations 001–015, and mocked provider calls. CR5 reused B5 quota and lifecycle
tests, the V1 and V2 backup suites, and the FIR9, FIR10, CR3 and CR4 acceptance evidence. CR7.1 remains resolved.

| Scenario                | Local result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source quota            | One of two competing uploads used the final eight bytes at a 16-byte test limit. A duplicate consumed zero additional bytes. After the permitted source deletion freed eight bytes, a request one byte above the limit failed and the original rejected upload succeeded. A second owner had independent usage and could not delete the first owner's source. The financial workspace stayed identical.                                                                                                                                             |
| Artwork quota and retry | A shared account logo and UPI image occupied one object at the exact test cap. The mock stored the image and lost the reply. PostgreSQL kept the original workspace and revision until retry. Retry reused the object key and committed one revision. Further growth was rejected. The expense and 68,767-paise bank balance survived.                                                                                                                                                                                                              |
| Maintenance             | Dry-run and unauthorized execution preserved records and objects. The runner honored owner, page and proof-row limits, forwarded the cursor and stopped before starting an owner when the time budget was exhausted. An authorized mock deletion failure was reported for retry. A reference committed under the workspace lock between inventory and deletion protected its object. Active statement bytes, saved credentials, recovery records, the financial ledger, unfinished migration chunks, sync journals and referenced artwork survived. |
| Restore and guards      | V1/V2 and malformed-file checks passed. A second restore aborted to the first restore's committed state. Local restore preserved device credentials and owner bindings. Restore and reset rejected the downloaded cloud copy and preserved its checkpoint, queued command and ledger.                                                                                                                                                                                                                                                               |
| Browser quota error     | Chromium and Playwright WebKit both reported the restore quota error and retained the exact database snapshot on reopen, including the transaction ID, account link and 68,767-paise balance. The test injected `QuotaExceededError` at the IndexedDB write boundary during replacement. Chromium's quota override did not induce a write failure in this run.                                                                                                                                                                                      |

**Confirmed fix.** The pre-fix regression in `backend/object-storage-lifecycle.test.ts` reproduced deletion of a
newly replaced object when HEAD failed after an old inventory result. `backend/object-storage-lifecycle.ts`
treated every HEAD error as a missing object. It now preserves metadata and returns the existing retry status
for errors other than HTTP 404. A later successful HEAD protects the fresh object under the existing grace rule.

Per-owner quotas protect the measured and enforced paths. Project-wide capacity and provider egress remain separate,
and staged mail ingestion is counted without an individual quota check on every insert. PostgreSQL accounting and
provider operations are separate failure domains. After a failed provider delete, quota metadata can be gone while
the provider object remains discoverable for retry. Maintenance remains unscheduled. The time budget is checked
between owners, and an in-flight provider call can extend a run. Object pagination uses an owner's provider cursor.

A failed restore aborts its IndexedDB transaction. A successful restore replaces the workspace and has no built-in
undo. Actual browser storage exhaustion, eviction, abrupt termination, power loss, current hosted quota behavior
and provider maintenance remain outside this acceptance.

Final focused results were **50 frontend/domain**, **24 backend** and **2 browser** tests passed with no skips in the
selected cases. The 64-route Webpack export and secret scan passed. All 424 checklist entries were preserved.

## FP-1.2 PWA / offline — NOT complete (stopped per priority change)

PWA implementation is preserved as recoverable WIP (`public/sw.js`, `public/offline.html`,
`scripts/generate-sw-precache.mjs`, `src/state/service-worker.tsx`, offline/update UI,
the sw-precache build output, `e2e/offline-pwa.spec.ts`, `e2e-pw` `updateTx`/`removeTx`).
FP-1.2 was **not** marked complete; service-worker race/WebKit debugging intentionally stopped.
CR3 records local serial acceptance. FR6.2 passed all 30 smoke and offline cases on the corrected
harness in serial and six-worker runs across Chromium and mobile WebKit. CL7.1 and CL8 add local
authorization, expiry, logout and switching evidence. Installed-PWA, physical-device and hosted
coverage remain open.

**CL2 impact:** FP-1.2 remains incomplete per priority change. No service-worker races will be debugged during CL2.

### Historical E2E reports and CR1 / CR2.1 rechecks

- CR1's earlier eight-case run failed on stale onboarding/theme selectors, the obsolete `panam-shell-v1` assertion,
  worker-control waits and a WebKit cleanup assertion. CR2.1 corrected those contracts; its focused serial Chromium +
  mobile-WebKit selection passed. The earlier failures are historical, not current failures in that run.
- The `/today` page renders “Overview”. A temporary Chromium probe completed local setup, dark toggle + reload,
  Overview navigation and direct refresh without React #418 or an uncaught page error. One transition logged
  `ERR_SOCKET_NOT_CONNECTED` / `ChunkLoadError`; it remains unconfirmed pending an isolated repeat.

### Theme and hydration status

- The previous smoke failure did not reach its theme assertion. CR1's Chromium probe and CR2.1's Playwright theme test
  confirmed dark theme restores on reload (`src/app/layout.tsx`); CR2.1 also passed the theme test on mobile WebKit.
- React error #418 remains a historical report from an ad-hoc `/today` probe. CR1 did not reproduce it on Chromium
  across local setup, theme reload, Overview navigation, and direct refresh. Hydration under delayed IndexedDB open,
  restored sessions, and repeated isolated WebKit runs remains unverified.

### Service worker

- If the incomplete service worker interferes with normal app development, its registration can be disabled
  temporarily **without deleting** `public/sw.js` / the implementation. Current source has
  `SERVICE_WORKER_REGISTRATION_ENABLED=true` in `src/state/service-worker.tsx`; production registers `/sw.js` at `/`
  with `updateViaCache: "none"`. Registration, activation, page control, hashed shell/asset caches, obsolete-cache
  removal and offline navigation passed in the CR2.1 focused serial run. The worker caches static shell and assets.
  CR3 covers local browser-process restart and offline access after logout. FR6.2 tracks multi-worker stability.

## FP-10 Flow — remaining dependencies

- **FP-10 implemented** `/flow`, `/flow/new`, `/flow/detail`, `/flow/search` + Categories/Merchants/UPI + add; `Partially functional`; not `Verified`; `424` unchanged. All 14 `FP-FL-*`.
- Existing transaction CRUD preserved; day grouping Asia/Kolkata; MoneyEvent projection `rebuildEvents` `eventsRepository`; `MoneyEvent` not ordinary transaction; `no double count` source; `sourceType/sourceId` safe; search/filter/sort/category/day; `/flow?date=YYYY-MM-DD`; `hideAutoRecurringTransactions` daily-only where applicable; `no hide non-daily`; filtered empty; `Partially functional`. `no FP-11`.
- **FP-FL-010 voice** `/flow/new?mode=voice` + browser `Web Speech` + fallback + review no direct write `no invented parser` + `no new dependency`; `Partially functional`. **FP-FL-011 receipt** `/flow/new?mode=receipt` camera/file + no OCR currently + review no direct write `no fake OCR` + no new external; **not complete** `no backend`.
- **FP-FL-013** pagination/virtualization `>200` `no full scans` `Partially functional` `existing indexed ranges`; no performance hardening FP-11. no `repairOrphans`.
- Flow summaries `flowTotals`, `effectiveAmount`, transfers, refunds/reimbursements, split, lending exclusions, `isCardPaymentSettlement`, investment contributions, `isExcludedFromFlow`, `isLendingRepayment`, `isCardPaymentSettlement`, `refundedTransactionId`, `myPortionMinor`; no double; no synthetic events; approved corrections. no FP-11. `source`. no `no.

## FP-9 Today dashboard — remaining dependencies

- **FP-9 implemented** `/today`, `/today/dues`, `/today/categories`, `/settings/dashboard`; `Partially functional`; not `Verified`; `424` unchanged. All 29 `FP-TD-*`.
- Real IndexedDB; no hardcoded; no screen-local financial math; existing domain `totalNonCardBalance` + `creditCardDue` + `netWorthBreakdown` D-08 + `sevenDayChange` + `salaryCycle/monthly/custom resolvePeriod` + `flowTotals` + `categoryTotals` + `uncategorizedTotal` + `burnMetrics`; `monthPeriod`. `totalNonCard` `bank+cash+wallet` `cardDue` separate; netWorth `bank+cash+wallet-card`. no blind sum. `salaryDay` `first/last/custom` settings. no FP-11.
- `upcomingDueItems` `unpaidCommitmentsThroughMonthEnd` `outlook12Months`; original scope + `DueSource` Panam corrected recurring/EMI/loan/investment; `FP-TD-013`; `isReminderEligible`; daily no; `isBounced`/`isPaused`/`isActive`/`cancelledDate`/`isPaid` where existing; no silent scope expansion; credit-card bills `outstandingDueDate` `isOutstandingOverdue` shown separate; `no double`; `no accidental`. `mark paid` existing atomic not auto; no FP-11. `/today/dues`.
- Recent activity; accounts; spending; category totals + uncategorized; spend bar simple; `/today/categories`; `/flow?categoryId`; lending; recurring; loans; `/replay`; investments; quick actions add/accounts/cards/EMI/lending/recurring/loans/investments; no invented. `month-end`; `safeToSpend`; `burnMetrics`; no screen math.
- **8 sections** `/settings/dashboard`; `dashboardSectionOrder`/`dashboardHiddenSections`; reorder/hide; built-in; persisted; `profile`/`settings`; **`amountsHidden` privacy**; `Partially functional`. no FP-11.
- loading/empty/error; no fake; no data zero states. `app-init` refresh + `appInit.reload`. `no double`. `no hardcoded`. `424`. `no. `/today`. no `FP-11`.

## FP-8 Investments — remaining dependencies

- **FP-8 implemented** (`/investments`, `/investments/new`, `/investments/detail`, `/investments/detail/edit`); `Partially functional`; not `Verified`; `424` unchanged. All 27 `FP-IV-*`.
- **Investment:** grouped instruments `mutualFund/stock/epf/gold/silver/chitFund/recurringDeposit/platinum/other` no new; lumpsum vs recurring/SIP; fields; account; `linkedTransactionId`; note; `priorAmountMinor`; `currentValueMinor`; `lastValuationDate`; `upstoxHoldingName`; `isActive`+`isPaused`+`pausedDate`; no invented completed/maturity; pause/resume accessible; delete confirm + `investments.remove` cascade occurrences + events + linked independent + no orphan + safe linked; search/filter/sort. no new `categoryId` invented on `Investment`.
- **Schedule:** `generateInvestmentOccurrences` 12-month active non-paused cadence; no duplicate; `setInvestmentPaused` remove future uncontributed; contributed history kept; `updateInvestmentPreservingPaid`; `regenerate` no silent reversal; `Partially functional` schedule regen not fully proven. occurrence fields `dueDate/expectedAmountMinor/actualAmountMinor/isContributed/contributedDate/isBounced/bouncedDate/isPaused/pausedDate/linkedTransactionId/parentId`. `isBounced` no autopay/dues + no silent; `isPaused`. `occurrence` no orphan. `rebuildEvents`.
- **Contributions:** `markOccurrenceContributed` + `recordInvestmentContribution` atomic `linked-payments`; `expense`; `Investment` category resolved `FP-IV-020`; no new; `linkedTransactionId`; `actualAmountMinor`+`contributedOn`; explicit/daily/now `occurredAt`/`localDate`; no duplicate; `reverseInvestmentContribution` safe stored id reverse once clear `isContributed`/`contributedDate`/`actualAmountMinor`/`linkedTransactionId`; `not-paid`; **`createTransaction:false` no-transaction**; `unresolvedLegacyLinks`; `reversed-unlinked-legacy`; no invented link; no `transactionsRepository.update`; `linked-transaction-shared`. no lending.
- **Autopay:** `selectInvestmentAutopays` + `recordInvestmentContribution` in FP-6 `processOnOpenAutopay`; active non-paused non-bounced uncontributed due; no double; no closed-tab/service-worker/background/push; no FP-9. `Investment` category; `contributedOn`.
- **Valuation:** `investedValueMinor` lumpsum amount / recurring `priorAmountMinor`+`totalContributedMinor` actual/expected; no currentValue in invested; `investmentReturns` absolute + percent null invested=0/no current; no return no current; **no unrealized gain/loss as income/expense; no CAGR/XIRR/time-weighted; no invented**; `currentValueMinor` manual only; `lastValuationDate`; **`currentValue only confirmed match`; no live prices; no fabricated sync**. `FP-IV-026` invested not statement.
- **Demat/Upstox:** `upstoxHoldingName` preserved; `currentValueMinor`/`lastValuationDate`; **no external integrations module FP-...; no fake holdings/prices/success; no `upstox` sync invented; `lastValuationDate`.** v1/v2 backup preserved per existing. `no FP-9`.
- **Financial:** integer paise; existing `markOccurrenceContributed`; account balance `applyTransaction`; `UnitOfWork`; `rebuildEvents`; `scan...` no `repairOrphans`; `isCardPaymentSettlement=false`; `isLendingRepayment=false`; cash-flow classification; `no double count netWorth`; existing `netWorthBreakdown(accounts)` no investment duplication; `no automatic`. `no FP-9`.
- **`FP-IV-020`** `Investment` preset `docs`; `Investment` seeded once + `categoryId`. `FP-IV-018/019`. `no silent`. `424`.

## FP-7 Loans — remaining dependencies

- **FP-7 implemented** (`/loans`, `/loans/new`, `/loans/detail`, `/loans/detail/edit`); `Partially functional`; not `Verified`; `424` unchanged. All 14 `FP-LN2-*`.
- **Loan:** list/create/edit/delete; name/principal/EMI/tenure/start; `isActive`; `accountId`; `interestRate` **informational only; no amortization; no principal/interest split**; no invented category field in `Loan`, but `recordLoanInstallmentPayment.categoryId` supports payment category; no loan-disbursement transaction invented. `isActive`. `Loan` no `isPaused`. no invented. `loanRemainingAmountMinor` `(tenure-paid)*EMI`. `loanPaidCount`. `firstUnpaid`. `isActive` filter. `completed`.
- **Schedule:** `generateLoanInstallments` upfront monthly; month-end; no rolling; paid/unpaid/overdue; `loanPaidCount`; `loanRemaining`; `markLoanInstallmentPaid` `isPaid`+`paidDate`; no `isPaused`. `recordLoanInstallmentPayment` `actualAmountMinor` + `today` + `occurredAt` + `categoryId` + `createTransaction`; atomic `linkedTransactionId`; no duplicate; `reverseLoanInstallmentPayment` safe stored id; reverse once; `paidDate`/`linkedTransactionId` clear; `not-paid`; no `transactionsRepository.update`; `unresolvedLegacyLinks`; no invented link; `linked-transaction-shared`. paid history preserve on edit; `Partially functional` schedule regen not fully proven; no silent.
- **Dues D-09:** `upcomingDueItems` + `outlook12Months` + `unpaidCommitments` include unpaid loan installments (correction; original excluded not silently preserved); `isActive`; no `isPaused`. `FP-LN2-013`. no FP-8. `isReminder`.
- **Delete:** `loans.remove` cascades installments+events; linked transactions independent; no orphan; no silent; no `repairOrphans`. `loan-commands`. `rebuildEvents`. `no disbursement`.
- Ordinary `transactionsRepository.remove` `loanInstallments` un-pay + clear + `removeEventsFor` + nullify `loan.accountId`; no silent; `linked-transaction-shared`. no `transactions.update`.
- `interestRate`. `category`. `source`. no `endDate`. no `amortize`. no `overpayment`. `account` `Loan.account`.

## FP-6 Recurring Payments — remaining dependencies

- **FP-6 implemented** (`/recurring`, `/recurring/new`, `/recurring/detail`, `/recurring/detail/edit`, `/recurring/detail/resume`); `Partially functional`; not `Verified`; `424` unchanged. All 37 `FP-RP-*`.
- **Recurring:** income+expense; fields; `Cadence` daily/monthly/quarterly/halfYearly/yearly; daily not reminder eligible; `isSubscription`+`isNecessary`; `isActive`; `isPaused`+`pausedDate`; `cancelledDate`; `isIncome` D-09; `personId` reference no auto lending. No invented fields (no endDate in model; no merchant field invented). `isActive/isPaused/cancelledDate` lifecycle preserved.
- **Schedule:** `generateRecurringOccurrences` 12-month active non-paused; no duplicate; `regenerateFutureUnpaid` removes only unpaid future; paid history + linked tx kept; schedule edits preserve; no silent loss; `occurrenceDates`. `isReminderEligible`. bounced hidden not unpaid (`isBounced`+`bouncedDate`, can unmark); `isOverdueOrDueSoon` existing + UI filter; **`FP-RP-020` `docs` note `isOverdueOrDueSoon` vs bounced-hidden recorded; no rewrite.**
- **Paid/unpaid:** `markOccurrencePaid` + `recordRecurringPayment` atomic; actual+paidOn; explicit/daily/now `occurredAt`/`localDate`; `isIncome`→income else expense; `categoryId`/`accountId`; `linkedTransactionId`; event; no duplicate `already-paid`; `reverseRecurringPayment` safe stored id no caller injection; reverse once; `isPaid`/`paidDate`/`actualAmountMinor`/`linkedTransactionId` clear; `no-transaction` `createTransaction:false`; `unresolvedLegacyLinks`; `reversed-unlinked-legacy`; no invented link; `isBounced` not unpaid. `not bounced`. `payment summary`. `actualAmount`. `account`.
- **Autopay:** `buildAutopayPlan` `selectRecurringAutopays` + `selectInvestmentAutopays`; `processOnOpenAutopay` on-open; `settings.autopayHour` 0–23 default6; `jobRuns` CAS once/day; `recordRecurringPayment`/`recordInvestmentContribution` atomic; paid `dueDate`; `isIncome`; no duplicate; no closed-tab/service-worker cron/background/push; **no auto lending from person**. `FP-RP-035` `recordInvestmentContribution` used; **no FP-8 investments UI**; `FP-RP-037` `Result` status; no silent. `FP-RP-033`. `settings`.
- **Delete:** `recurringPayments.remove` cascades occurrences+events; linked transactions independent; no orphan; no silent; `repairOrphans` no. `recurring-commands`. `rebuildEvents`.
- **no repeated reversal**; ordinary `transactionsRepository` `recurringOccurrences` un-pay + clear + `removeEventsFor` + nullify `personId` + no silent; `linked-transaction-shared`; no `transactionsRepository.update` substitute.
- `recurringOccurrences` `isBounced`/`isPaid`; `projectRecurringOccurrence`. `jobRuns`. no `endDate` invented. no `notes` invented. `cancelledDate`. `pausedDate`. `resumeDate`. no `overpayment`. `no-transaction` vs `unresolvedLegacyLinks`. `recurring note`.

## FP-5 Lending + Borrowing — remaining dependencies

- **FP-5 implemented** (`/lending`, `/lending/detail`, `/lending/detail/entry/new`, `/lending/detail/entry/edit`, `/lending/detail/settle`; people CRUD + `personNetBalanceMinor` + `outstandingMinor`; four kinds; `recordLendingEntry`; `settleUpAtomic`; `removeLendingEntry`); `Partially functional`; not `Verified`; `424` unchanged. All 17 `FP-LN-*`.
- **Sign:** `ledgerSign` positive=they owe you; `repaymentReceived`/`borrowed` −; `lent`/`repaymentMade` +. `lendingTransactionType` linked expense/income; **`isLendingRepayment`** settlements excluded; no double count. Existing `createLendingEntry` semantics preserved.
- **FP-LN-010/011:** `recordLendingEntry` atomic one `linkedTransactionId`; no duplicate; `removeLendingEntry` reverse + delete linked; no double reverse; no shared; no silent orphan. `lendingEntriesRepository.remove` + `transactionsRepository.remove` existing safe cascade preserved. No `repairOrphans`.
- **FP-LN-003 people delete:** `peopleRepository.remove` cascades entries + split allocations; nullifies `paidByPersonId`/`personId`; **linked transactions not silently reversed**; no silent invalidation. `scan...` read-only.
- **FP-LN-012 split-derived read-only:** `sourceTransactionId`; read-only except amount/date/note; no independent kind/person; parent source truth; **no duplicate lending**; `transactionsRepository` split cascade preserves; split `lent` safe. FP-3 links + source navigation.
- **Someone-else-paid + split:** FP-3 `paidByPersonId` no account + `borrowed` + split `lent` surfaced; derived read-only.
- **Settlement:** `settleUpAtomic` `settleUp`; full/partial; `repaymentReceived`/`repaymentMade`; `isLendingRepayment`; **FP-LN-015 no invented overpayment cap** original unknown; amount>0 only; no silent. `settlement history`. `settlement edit/reversal` via edit/delete; no separate invented.
- **Category/note discrepancy:** `LendingEntry` no category field; linked `transaction.categoryId` separate; `transactionsRepository` no silent; `transaction note includes kind+person` original vs current note recorded; `lending note` not invented; no `repairOrphans`. `isLendingRepayment` source.
- **FP-LN-016** `RecurringPayment.personId` reference only; no auto ledger; no FP-6. `isLendingRepayment` no ordinary income/expense; no `isCardPaymentSettlement` invented. No `overpayment cap`. No FP-6.
- `people` name-only; no invented fields.

## FP-4 Credit Cards + EMI — remaining dependencies

- **FP-4 implemented** (`/cards`, `/cards/detail`, `/cards/detail/payment`, `/cards/detail/emi/new`, `/emi`, `/emi/detail`, `/emi/detail/edit`; reuses `/accounts` card management + `/flow/detail`); `Partially functional`; not `Verified`; `424` unchanged. All 33 `FP-CC-*` wired/partially.
- **Card payment:** `planCardPayment` + `recordCardPayment` atomic; `CardPayment` restored via `reverseCardPayment`; settlement excluded; fee/extra separate; `Credit Card Bill`; source optional; no double count; reversal no double. `cardPaymentsRepository.update` exists but safe reversal uses `reverseCardPayment`.
- **FP-CC-018 `cardTransactionId`:** no separate card transaction created; `cardTransactionId` not assigned; no unassigned claim; `sourceTransactionId`/`feeTransactionId` preserve + reverse; `scanOrphans` ignores absent; no silent orphan. No invented rule.
- **`CardPayments` vs `linked-payments`:** not same `linked-payments` contract; `cardPayment` direct card ledger + `transactions` legs; ordinary transaction editing/deletion relies on existing `transactionsRepository` `emiInstallments`/`cardPayments` safe nullify/un-pay + `reverseCardPayment` + `reverseEmiInstallmentPayment`; no `repairOrphans`. `scan...` read-only.
- **EMI:** `generateEmiInstallments` upfront; principal informational; `recordEmiInstallmentPayment`/`reverseEmiInstallmentPayment` atomic `linked-payments`; no duplicate; `transactionsRepository.update` not substitute; delete cascades installments; linked transactions independent; no FP-5. `isActive` preserved; no invented generation changes.
- **EMI editing:** `creditCardEMI.update` updates fields; schedule regeneration/read-only child safety not fully proven; no silent reversal; `Partially functional`.
- **Fee:** annual no auto-charge; `feeWaiverStatus`; `feeYearStartDate`.
- **Statement:** `statementPeriod`/`statementDueDate`/`outstandingDueDate`/`categoryTotals`/`historicalAccountBalance`; no invented billed/unbilled beyond period; no screen-local financial rewrite. `cardUtilization`; no negative; `utilizationBand`.
- No `bounced`/`paused` invented. `Payment summary` shows persisted only. `cardTransaction`/`fee`/`extra` links open `/flow/detail`. No `taxAndFee` invented. `history reconstruction` existing.

## FP-3 Transactions + Master Data — remaining dependencies

- **FP-3 implemented** (`/flow`, `/flow/new`, `/flow/detail`, `/flow/search`, categories/merchants/UPI screens); not all original exhaustive acceptance/tests complete; `Partially functional`; `424` count unchanged.
- **FP-MD-004 resolved per product instruction + archived `CategorySeeder`:** seed original 21 once count=0; no duplicate/overwrite; no novel categories. `FP-ST-038`/docs stale conflicts preserved.
- **No double-claim refund** enforced at repository + UI. **Someone else paid** no account move + `borrowed` lending. **Split** `buildSplitPlan` + atomic `SplitAllocation`/`lent`; **split-derived lending read-only rule** not surfaced in Lending UI (FP-5 not started); no Lending module.
- **Multi-method**: `paymentMethod` + `paymentMethodsRaw` + `additionalPaymentMethods` preserved; not silently discarded; v1 legacy may lose raw multi-method; v2 preserves. Not claiming full per-method account reconciliation beyond existing repository `applyBalance`.
- **Account balance editing** no longer silently patches `balanceMinor`: FP-3 wraps account edit balance changes in signed `adjustment` + `rebuildEvents`. Opening balance on create sets `balanceMinor`. `recalculateBalances` is read-only diagnostic.
- **Linked payments**: repository safe deletion preserved; no silent invalidation; no `repairOrphans`; FP-4+ modules not built.
- **Merchants**: derived; no separate merchant table; `merchantName` empty clears; no silent unknown. **UPI**: known list `settings.knownUPIApps`; freeform `upiApp`; CRUD known + transactions; no silent reset. **Categories**: CRUD + nullify + usage; Lucide; `colorIndex`/`categoryColorPaletteOrder` preserved; `groupName`.

## FP-2 Accounts — remaining dependencies

- Account history links to `/flow/detail/?id=…`; FP-3 Transactions + Master Data implemented. Account history listing + safe reference preservation work.
- Fee-waiver progress uses existing domain `feeWaiverStatus`; card payment linkage/EMI are separate modules.
- Editing `balanceMinor` updates the stored balance; event rebuild/`recalculateBalances` are separate integrity tools (not auto-applied); not a silent rewrite.
- Only-one-cash enforced on account create/edit + restore; transaction balance updates do not change `type`.

## FP-11 Analyze + Monthly Replay + Outlook — remaining dependencies

- **FP-11 `Partially functional`, not `Verified`; `424` unchanged.** `/analyze`, `/replay`, `/future` use real IndexedDB data + existing domain; no new metrics, synthetic events, `no.`, fake insights/forecasts, backend, or novel scope.
- **Analyze:** ranges (day/week/month/quarter/year + salaryCycle/custom), comparison, income/expense/net/refunds/savings/rate, `burnMetrics`, `unpaidCommitmentsThroughMonthEnd`, daily/cumulative, category/uncategorized, merchant, account, UPI, payment-method, D-08 + `historicalNetWorth`/`balanceHistory`, `historicalNetWorth`, `monthlyIncomeExpense`, `categoryTotals`, `dailySpend`, `derivedUpiApps`, `paymentMethodBreakdown`, `formatPaise`, `effectiveAmount`, exclusions, split; no screen-local totals. FP-AN-011/013 `cumulativeSpendThisMonthVsLastMonth`, heat map, drill-down. FP-AN-021 yearly projection = domain `yearlyProjectionMinor` (=projected month×12 current pace; original exact view formula not re-verified; not invented insight). FP-AN-022 `flowTotals` shared; equivalent totals targeted smoke, not exhaustive.
- **Monthly Replay:** `buildMonthlyReplay` + `MoneyEvent` eventsRepository; `lastCompletedMonthStart`, `previousReplayMonth`, `nextReplayMonth`, `lastDayOfReplayMonth`, `replayMonthKey`; income types, major purchases, investments, bills, approximate savings, net worth start/end/change, ≤3 insights; empty no fabricated. No double-count transaction+event. `majorPurchases` added as documented output.
- **Outlook:** `outlook12Months`, `DueItem`, `DueSource`, `totalDueMinor`, filters, month totals/navigation/drill-down; original active/non-paused + not paid/bounced + reminder-eligible + 1y; no invented income/returns. `FP-FO-004` preserved EMI-not-outlook + original/doc conflict not silently resolved; EMI in month-end commitments. `FP-FO-005` D-09 loans. `FP-FO-002/003`.
- **Credit-card obligations:** no synthetic monthly card bills; current/unpaid card dues + `unpaidCommitmentsThroughMonthEnd` + existing EMI rules; no new card forecasting scope. No `no.` garbage. No `repairOrphans`, silent links, scheduled FP-FL changes, FP-12, or original-iOS dependency. Exhaustive E2E/perf not run.

## FP-12 Settings + Backup + Data Management — remaining dependencies

- **FP-ST-001…FP-ST-043 `Partially functional`, not `Verified`; `424` unchanged.** `/settings`, `/profile`, `/settings/dashboard`, categories/merchants/UPI, `/backup`, `/health`, `/settings...` use existing persisted `Settings`, `settingsRepository`, `UnitOfWork`, backup + integrity. No novel preferences/fields; no duplicate settings storage; no original-iOS runtime.
- **Settings:** single `app` row; salary cycle/first/last/custom + salaryDay; Asia/Kolkata/INR; `amountsHidden`; `hideAutoRecurringTransactions`; autopayHour; reminders; autoBackup fields; `dashboardSectionOrder`/hidden; `categoryColorPaletteOrder`; `aiProvider=none`; `onboardingCompleted`; app info; master data; app reload. Existing light/dark theme (`panam-theme`) retained; no invented profile name. **FP-1.3 app lock:** `biometricLockEnabled` + `autoLockMinutes`; UI gate only; no data-encryption claim. **FP-ST-015 known FP-10/FP-ST-018 limitation:** recurring setting persisted; Flow auto-recurring hiding not proven because no auto-recurring marker. `autoBackupEnabled/Hour`, reminders, `autoEmailFetch*`, `gmail*`, UPI preserved; no background/closed-tab/no silent; no invented last-run. No PDF/OAuth/AI secret UI; no token/secret export; no external services.
- **Backup:** existing `exportV2Backup` default strict full-fidelity; `exportV1Backup` legacy iOS-compatible lossy; deterministic sorted JSON; no `events`, secrets, `Keychain`, OAuth, PDF passwords; no credentials; `backupRepository` no raw Dexie UI; local download; progress/error. V1 permissive + `V1ParseReport` (`defaulted`, `unsupportedKeys`, `dangling`); no silent discarded/no fabricated relationships; documented V1 lossy/settings-only. V2 strict unknown/dangling; no silent. `restoreBackup` parse-first, single all-store `UnitOfWork`, verify, no merge, no rollback, no OS-crash claim; `settingsApplied`; `ImportReport`; unresolved orphan/duplicate/amount/drift/balance report; pre-restore current V2; explicit confirmation; app reload; `restoring`; `completeRestoration`; one post-restore autopay skip; no accidental duplicate autopay. Restoration all modules/derived events; no `repairOrphans`; no silent. Scheduled Drive backup execution and the ordinary web Drive backup upload/download-history UI were retired in CL10.3 (`DriveBackupPanel` removed, `uploadDriveBackup` removed, `processOnOpenIntegrations` no longer runs `autoBackup`); `autoBackupEnabled`/`autoBackupHour` are dormant compatibility fields and never execute. No Drive/Gmail/Upstox/original auto-backup; **FP-14**. `FP-ST-034` no background. `FP-ST-033` no Drive. No cloud simulation. The narrow legacy iOS Google Drive discovery/import path (`discoverMobileDriveBackups`, read-only `panam_backup.json` finder) is retained as a capability and is now exposed through an accessible "Import from legacy iOS app" entry on `/backup` (CL10.3.1); no external Drive files deleted, no Google credentials revoked.
- **Data management:** counts; V2/V1 export; read-only `runIntegrityCheck`, `scanOrphans`, `scanAmounts`, `scanEventsDrift`, `recalculateBalances`, `scan...`, `scanEventsDrift`; no auto repair; `rebuildEvents` explicit transactional source reconstruction; `recalculateBalances` read-only diff (manual balances informational); `FP-ST-030`. **`repairOrphans` NOT implemented / no-approval (`FP-ST-032`).** Reset `deleteDatabase` via repository, explicit confirmation, app reopen; no silent partial, no rollback, export-first recommended. No `rollbackTo`, no `applyParsedBackup` raw UI, no novel undo. `FP-ST-043`. No `repairOrphans`; no silent.
- **Persistence:** existing ordered migrations/`SCHEMA_VERSIONS`, `id`, `backupID` mapping, category seed 21 no overwrite, startup order, no SwiftData quirks, `MoneyEvent` derived; Phase-2 gates not complete; no rollback; read-only scans. `FP-ST-038..042`. No new migration. `no.`/`no` not silently accepted; `unknown` rejected V2. No `repairOrphans`.
- **FP-12 `Partially`:** no exhaustive E2E/perf; no app-lock/PWA; no FP-13; no FP-14. Existing FP-FL/`FP-ST-015`, scheduled FP-FL, FP-1.2/1.3, `FP-FO-004`, `FP-ST-032/033`, Phase-2 not silently fixed. This document remains the concise known-issues tracker. no original-iOS.

## FP-13 Existing Smart Features — remaining dependencies

- **`FP-SM-001…011` `Partially functional`, not `Verified`; no `Verified`; `424` unchanged.** `FP-SM-003` server AI + `FP-SM-004` BYOK **Not started/no approval**; `FP-SM-011` Finance Chat **not shipped/no provider/no novel**; default `aiProvider=none`. Deterministic-first, no FoundationModels claim, no external AI, no silent provider, no structured direct write. **FP-FL-010/011 not counted twice.**
- **Smart drafts:** `parseSmartTransaction`, `parseReceiptText`, `parseSmartSuggestion` (Zod strict unknown), `matchRefund`, `reconcileStatement`/`candidateForLine`, `matchDematInvestment`; integer paise `parseRupees`; supported type/date/merchant/category/account/payment/UPI/refund suggestions only; no invented missing fields; all editable + existing `TransactionForm` validation + `UnitOfWork`; no automatic financial writes. Novel `mode=statement` uses existing reconciliation; no novel recommendation system. `FP-SM-010` `matchDematInvestment` + explicit confirmation, **no demat OCR/parser currently**, no invested/currentValue update. `FP-SM-009` no new statement import persistence engine; no silent matching. No FP-14.
- **Voice `FP-FL-010` + `FP-SM-001/005/006/008`:** `/flow/new?mode=voice`; browser `SpeechRecognition`/`webkitSpeechRecognition`; `navigator.mediaDevices.getUserMedia` microphone; start/stop; permission/unsupported/no-speech/service/start errors; status; editable transcript; `en-IN`; deterministic extraction; review-before-save; manual fallback; no transaction on failure. No cloud transcription; no guarantee universal support/accuracy/local-only speech; browser permission remains.
- **Receipt `FP-FL-011` + `FP-SM`:** `/flow/new?mode=receipt`; camera `capture=environment` + image file; local preview; **approved Tesseract.js v5 browser worker**; `createWorker('eng')`; local worker `/ocr` + core; no receipt image/extracted financial data upload; no custom backend; actual OCR; processing/ready/error; progress; editable extracted text; supported fields; totals priority (`GRAND TOTAL`/`TOTAL`/`AMOUNT DUE` etc, not `SUBTOTAL`/tax); no arbitrary numeric total; no fabricated merchant/date/total/category; review/edit + apply + retry + manual correction + no auto-save; failed/empty extraction creates no transaction. `public/ocr` vendored Tesseract worker/core; **language/worker assets may be cached/downloaded; no external AI; no fully offline guarantee**; no accuracy benchmark. Synthetic `e2e/fixtures/synthetic-receipt.png` actual OCR + save + failed extraction smoke.
- **Persisted candidates `FP-SM-007`:** `importCandidatesRepository` + `runUnitOfWork`; `importBatches` + `importCandidates`; `unknown payload` validated; `fingerprint`, `pending/accepted/rejected/edited`, resume; no silent loss; no automatic financial write; no novel candidate fields. `FP-SM-005`.
- **Unchanged financial/persistence rules:** existing transaction types, Asia/Kolkata, account/category/payment validation, `matchRefund`, no double-claim, transactional writes + `rebuildEvents`, integer paise, no `repairOrphans`, no silent orphan/link repair, no `parityMode`, no `repair...`, no PWA/app-lock, no FP-14, no Phase-2 restart, no rollback. no original iOS. FP-SM-001 no Apple model. no Finance Chat.

## FP-14 Existing External Integrations — exact blockers / remaining dependencies

- **`FP-EX-001…FP-EX-038` no `Verified`; `424` unchanged.** Local `Partially functional`; external services remain
  unverified without the required real authorization/configuration, and no successful production connection/cutover is
  claimed. **FP-ST-033/034/037** and **FP-SM-003/004** updated without double counting. No new feature, no novel
  matching, no `repairOrphans`, no Phase-2 restart, no FP-15 final parity. The local adapters do not provide
  service-worker cron, push, trading, or automatic merge/conflict resolution. The optional B1–B5 cloud path has its own
  owner-scoped auth/sync/Financial Imports implementation and acceptance limits; it does not make these external
  features broadly `Verified`. No original iOS, unapproved dependency, or remote push.
- **Local PDF `FP-EX-014/015/016/017/018/019/020`, `FP-EX-026/027`:** approved `pdfjs-dist` + local `/pdf.worker.min.mjs`; file selection; browser-only bytes; no upload; no external parsing/AI; password input not logged/URL/backup; saved `pdfStatement` via existing AES-GCM `secretsService` (`refId`, no plaintext/list; **not in backups**); local text + `chunkText(2500,250)`; conservative supported formats; no universal bank/card compatibility; scanned PDF `noExtractableText` + Tesseract OCR fallback + clear error; no silent ambiguous amounts; `amountAppearsInSource`, `isGenuineTransaction`, `isLikelyDuplicate`, `matchRefund`, `reconcileStatement`, `candidateForLine`, `matchDematInvestment`, last4, ±1 day exact paise direction, no double claim; `ImportBatch`+`ImportCandidate`; persisted review/edit/accept/reject; `applyConfirmedCandidate`, `applyConfirmedCandidates` atomic **per candidate**, no partial silent; no synthetic transactions. **No novel unmatched edit link fully wired; no novel one-tap without existing account/category resolution; no `novel` statement matching.** `/email/transactions`, `/email/statements`, `/flow/new?mode=statement`; `FP-EX-026/027` not counted twice. **No image persistence `FP-EX-028`.** `FP-EX-016` no silent. no accuracy benchmark.
- **Demat `FP-EX-023/024/025`, `FP-SM-010`:** conservative `extractDematHoldings`; `nameAppearsInSource`; holding + printed valuation only; no invented principal/holdings/prices; invested `amountMinor` + `priorAmountMinor` + contributions untouched; `applyConfirmedDematValuation` requires `confirmed`; `currentValueMinor`, `lastValuationDate`, `upstoxHoldingName`; no `MoneyEvent` contribution; no auto-update; `matchDematInvestment`; no `repair...`. **No `/email/demat` document parser UI; no Gmail demat; no `reassign/create` novel UI; no Upstox holding association updater; no novel current-value route.** `FP-EX-025` preserved field; no silent automatic later update. no `FP-EX-024` `/email/demat/match` novel route currently. no novel. no invested update. no contributions.
- **Google implemented, live `FP-EX-001..004`, `FP-EX-029`, `FP-EX-030` awaiting owner authorization/config:** actual GIS browser token client + `google-api`; optional; public `NEXT_PUBLIC_GOOGLE_CLIENT_ID`; no client secret; no refresh token; no localStorage; `secrets kind=oauth`; token not logged/ordinary backup; no fake connection. **Exact setup `docs/GOOGLE_INTEGRATION_SETUP.md`:** Google Cloud project; enable Drive API + Gmail API; web OAuth; authorized JS origins incl `http://localhost:3000` + production; redirect only if used; consent/test users; scopes `openid email profile`, `gmail.readonly`, `drive.appdata`; public-release Google verification + restricted Gmail assessment as applicable. **No real owner Google account test**; `FP-EX-003` cross-client `appDataFolder` unverified; no original mobile modification. Local V1/V2 unaffected.
- **Gmail implemented read-only; live `FP-EX-002/004`, `FP-EX-005..013`, `FP-EX-021/022`, `FP-EX-031/032`, `FP-EX-037` awaiting owner OAuth:** actual listing/retrieval; sender/date `newer_than`; `gmailSenderTerms` + `gmailStatementSenderTerms` + `gmailDematSenderTerms`; transaction/statement discovery; attachments; local PDF/OCR + encrypted `pdfStatement`; `matchRefund`, `reconcileStatement`, `isGenuineTransaction`, `fingerprint`; persisted review; no send/modify/delete; no retrieved content to external AI; no auto-save. `FP-EX-005` six defaults. `FP-EX-006` no `gmailImportedMessageIDs`; `fingerprint`; **no bounded retention**. `FP-EX-014`, `FP-EX-023`, `FP-EX-026/027` not double counted. `FP-EX-031` on-open `autoEmailFetch*` + `jobRuns`; no last-fetch invented. `FP-EX-022` in-app reminders + `jobRuns`; no notices/push. `FP-EX-032` `Notification API` while open + no push. **Not `Verified`; no live Gmail synthetic response only; no novel silent processing.**
- **Upstox supported read-only holdings; live `FP-EX-023`, `FP-EX-024`, `FP-EX-025` awaiting owner API compatibility:** `getUpstoxHoldings`; actual `https://api.upstox.com/v2/portfolio/long-term-holdings`; `Bearer`; `saveUpstoxAccessToken` + `clearUpstoxAccessToken` encrypted `oauth`; no `api_secret` in browser/env/backup; no confidential token exchange; no novel backend; no insecure CORS proxy; no novel endpoint; no novel feature ID. `matchDematInvestment`; no novel; no invented holdings/valuation; `Math.round` at import boundary integer paise; **explicit `applyConfirmedDematValuation`; no silent `upstoxHoldingName`; no auto update**; invested/principal + contributions untouched; no trading/order/auto execution. `FP-EX-026/027` not double counted; `FP-EX-025` `upstoxHoldingName`. Confidential token exchange requires separate backend approval. Manual demat always works. **Live Upstox untested.**
- **Automatic `FP-EX-030/031`, `FP-ST-034`, `FP-ST-009`, `FP-EX-021`, `FP-EX-038` + `FP-EX-032/033`, `FP-ST-007`, `FP-ST-009`, `FP-EX-022`:** on-open only; persisted prefs + `jobRuns` CAS; hour; disabled/no-auth skipped; no silent success; failed retry not recorded ok; last successful only `succeed`; no closed-tab/background/service-worker/push; no novel notification; no `repair...`; no duplicate post-restore. `FP-EX-030` Drive `autoBackup` **retired in CL10.3 — no scheduled Drive backup execution; `autoBackupEnabled`/`autoBackupHour` dormant, never executed**; `FP-EX-031` Gmail read-only listing **no auto candidate processing novel**; `FP-EX-033` + `FP-ST-007` in-app + `Notification API` + `jobRuns` no push; `FP-EX-032` no push; `FP-EX-021/022`. **Live jobs require owner OAuth; no claim actual execution in real browser without test.**
- **Platform `FP-EX-034/035` blocked no Siri/App Intents; `FP-EX-036` partial no original no-deep-link parity; `FP-EX-037` no unbounded cache; `FP-EX-038` blocked no background reliability.** `FP-EX-026/027` overlaps FP-FL/FP-SM not counted twice. `FP-EX-028` no image persistence. no novel OS integration. no FP-15. no final parity. no `Verified`. no external secret. no novel.
- **Unchanged:** integer paise; transaction types; Asia/Kolkata; validation; `UnitOfWork`; atomic writes; `rebuildEvents`; `matchRefund`; no double claim; `events` derived; backup no secrets; no rollback; no `repairOrphans`; no silent links; D-08/D-09; invested not inferred; `currentValueMinor` only confirmed; no `no` garbage. no logs/URLs/tokens; no unapproved external service. no mandatory AI. no novel `no`.

## Deferred

- **FP-1.3 app lock** implemented as UI-only gate; **not data-encryption**; no live WebAuthn smoke claim. `docs/08 D-05/D-06`, `FP-AS-012`, `FP-AS-022..FP-AS-027`, `docs/13-functional-feature-checklist.md`, `docs/11-web-product-acceptance-checklist.md`, see the current AL1 section below.
- **Comprehensive testing, security, performance, production hardening, cross-browser, a11y audit** — moved to final verification stage per updated priorities; not per-module now.
- Phase 2 persistence gates (`docs/13-functional-feature-checklist.md` §5, `docs/11-web-product-acceptance-checklist.md` §Persistence sign-off): **not complete**; no `repairOrphans`; no rollback; no silent repair. No automatic orphan repair.

## Notes

- FP-1.1 onboarding regression fix preserved (`38cacf9`); `onboardingCompleted` persistence intact; `424` checklist count unchanged.

## Application lock — local passphrase setup

In the Milestone 3 Chromium smoke check on an isolated profile, saving a new passphrase returned “Transaction committed too early” from the existing encrypted-secret write. Unlocking with a previously configured passphrase succeeded. No persistence change was made in the redesign. The stored passphrase is encrypted as a secret; the app lock remains a UI gate and does not encrypt the IndexedDB ledger.

### AL1 — local secret initialization and app-lock migration

- **AL1.1.** Concurrent first-time saves could replace `meta.masterKey` after another secret had been
  written. Key selection now commits once per IndexedDB database before encryption. A missing key
  with existing secret rows, an unusable key, or failed decryption is reported as unreadable. Existing
  ciphertext is preserved. Records encrypted with an overwritten key remain unreadable without
  the original key. The initialization guarantee applies to tabs running the corrected code.
- **AL1.2a — Feasibility complete.** The previous lock flag can arrive by sync or restore and defaults
  to true. Legacy WebAuthn stores no workspace- or owner-bound registration evidence. Neither
  signal proves local enrollment, explicit disablement, or entitlement to recover.
- **AL1.2b — Readiness and local enrollment.** The new gate starts in checking and mounts financial
  children only for known unconfigured or explicitly disabled protection, or after verifying the
  usable local passphrase for the current database and owner. CL6 requires both scopes before
  showing summaries and rechecks the original's proof before creating the export. The device-local
  enrollment marker is in that IndexedDB database's `meta` table. It is independent of the
  encrypted passphrase, includes its record ID once enrolled, and stays out of publication, sync,
  and V1/V2 backups. Explicit disablement keeps the existing passphrase and key. A missing or
  unreadable enrolled passphrase blocks access as damaged. Storage and cryptographic failures
  also block access.
- **AL1.4b migration.** A newly created database is explicitly unenrolled. A verified disabled
  enrollment stays disabled. One readable unmarked passphrase can be verified and adopted on
  a local-only database or an owner-bound workspace. Duplicate credentials, contradictory
  markers, missing enrolled credentials, missing or invalid keys, and unmarked databases
  without a passphrase all block access. A legacy device credential alone supplies no local
  proof. The legacy preference, including its default, supplies no evidence of enrollment or
  disablement. [Migration precautions and limits](19-al12c-app-lock-recovery.md#al14b-migration-and-release)
- **Candidate activation and release hold.** The ordinary builds always enforce strict readiness.
  The original AL1 guard rejected every hosted build. DEP2-FIN adds the restricted Preview
  path described below. Deployment still requires separate owner approval.
- **Verification scope.** The browser offline cold-launch case serves the static shell locally
  while session and sync requests fail. It exercises cached-owner authorization and IndexedDB
  unlocking independently of the open FP-1.2 service-worker issues.
- **AL1.2c — Bounded recovery implemented.** An eligible direct Google owner can recover a forgotten
  or unreadable passphrase in an installed cache or an already bound original when the enabled
  enrollment identifies exactly one credential and the existing master key is usable. The lock
  requires the new passphrase before showing financial content. Guest, guest-linked Google, legacy
  identities without independent provider provenance, unbound originals, ambiguous enrollment
  and missing or invalid key recovery remain unresolved. Provider account loss and hosted
  verification remain outside this checkpoint. See [the recovery contract](19-al12c-app-lock-recovery.md).
- **AL1.3/AL1.4b device authentication.** A readable passphrase lets the user enroll a verified
  device on a local-only or owner-bound workspace. CL9 guests and guest-linked Google users retain
  the same financial owner ID and can use verified local authentication. No physical Touch ID,
  Face ID, or security-key verification is recorded. [Device authentication](20-al13-device-authentication.md)
- **AL1.4c — Combined app-lock release verification (complete, local integration gate).** Verified on
  branch `cloud-cl10-preferences-backup` at HEAD `fc55092` (clean tree) with Node 24.15.0, no
  production code changes (only the regression spec `e2e/app-lock-sw-controlled.spec.ts` added).
  - `npm run verify:fast`: typecheck, lint, docs references (34 docs), tracked secrets — pass.
  - `verify:frontend`: 678 tests / 86 files passed; coverage statements 94.53%, branches 86.46%,
    functions 97.65%, lines 97.44% vs thresholds 85/85/80/85 — pass. Coverage instruments
    `src/domain/**` only; app-lock repositories (`src/data/repositories/app-lock.ts`), readiness
    logic (`src/components/layout/app-lock-readiness.tsx`) and device authentication
    (`src/integrations/device-authentication.ts`) run under test but are outside coverage
    instrumentation. `verify:backend`: 125 passed / 0 failed / 7 environment-gated on disposable
    loopback PostgreSQL — pass. Tracked + staged secret scans and `git diff --check` — pass.
  - Static exports: local-only and cloud-enabled both build, 60 document routes each, 143 precache
    assets (0 missing), export secret scans pass; deployment hold intact, no deploy.
  - Service-worker-controlled browser evidence (synthetic databases, real
    `navigator.serviceWorker.controller.state === "activated"` assertions, Chromium CDP virtual
    authenticator): Chromium local 8/8, WebKit local 8/8 (a legacy readable-passphrase migration
    harness race — the unlock raced app-init before the service worker settled — corrected by
    awaiting service-worker control before unlock; reproduced 3/3 before fix, 3/3 after), Chromium
    cloud 2/2, WebKit cloud 1 passed / 1 failed (cloud offline cold launch reports
    "Could not verify your session" although the `/api/session` mock is intercepted and valid — a
    WebKit cloud session-initialization gap, not reproduced on Chromium, not a confirmed production
    defect). Existing `offline-pwa` WebKit cold-boot recheck: 3/3 pass (prior failure intermittent).
  - Migration / data preservation (AD01–AD06): 49 app-lock/migration unit tests pass; cloud
    readiness E2E 7/7 on Chromium including virtual-authenticator enrollment. Enrollment and
    credential metadata excluded from publication, sync and V1/V2 backups. No real browser profile
    or financial data accessed.
- **Open / manual acceptance (not claimed):** physical Touch ID / Face ID / security-key
  verification, installed-PWA verification, hosted cold launch / logout / ownership / replay on the
  Vercel deployment, production credential/key retirement, cross-device sync on hosted Neon, and
  hosted financial imports. See the manual acceptance checklist in this section.
- CL10.2 uses the integrated strict AL1 baseline. The deployment hold and manual acceptance remain active.

### DEP1 — WebKit service-worker app-lock acceptance

DEP1 started from main `fd7ce351`, which already contains `fc55092`, the AL1.4c checkpoint
`fcae8bc`, and the CL10 backup branch tip `3e0542c`. On that baseline the old test reproduced
the WebKit failure during online initialization. Before the page was controlled, Playwright
fulfilled `GET /api/session` with valid JSON and HTTP 200. Once controlled, the app's fetch
went to the loopback static server, bypassing Playwright route fulfillment in WebKit. The
static server had no API endpoint and sent `404 text/plain`. The session gate displayed its
verification error as expected. Chromium continued to see the intercepted response.

The [loopback AL1 fixture](../e2e-pw/al1-server.ts) serves the canonical static export and
synthetic session and workspace HTTP responses. The [browser gate](../e2e/app-lock-sw-controlled.spec.ts)
verifies an activated controller at document startup and a real JSON session response with
fetch destination `empty`. It checks fail-closed authorization, locked cold starts with the
server unreachable, owner switching, reconnect and retry, and API exclusion from Cache
Storage. Both engines retained the complete synthetic account, transaction, event, sync
checkpoint and pending-command snapshots. The one pending 2,345-paise expense left a
121,111-paise balance and retried with an identical payload after reconnect. The fixture
deliberately withheld acknowledgement.

The deployment hold and separate approval still apply. Physical iOS Safari, installed PWA
launch and physical authenticator checks remain open. DEP2 needs an approved, access-protected
Vercel preview configuration scoped to synthetic data on an isolated environment. Confirm
same-origin API routing and failure behavior while keeping production and unrestricted builds
blocked. Hosted containment and credential/key retirement remain [separate security blockers](#s12--reversible-backend-containment--unresolved-key-retirement).
Gmail stays locked.

### DEP2-FIN — restricted preview acceptance

The checkpoint rejected the checked-in build because its hosted marker was evaluated before
its Vercel Preview context. The guard now accepts explicit Preview authorization with that
marker and rejects production, generic hosting, malformed or conflicting deployment context,
cloud authentication and Google OAuth configuration. The build marks the resulting HTML and
compiles in runtime guards for same-origin hosted APIs, Google and Upstox. Stored OAuth entries,
Google image profiles and restored Gmail schedules cannot activate those paths. Local vault,
manual PDF processing, local app lock, and file backup and restore remain available.

The [preview browser gate](../e2e/restricted-preview.spec.ts) passed Chromium and WebKit on
the Vercel-command export. Both started with a 100,000-paise balance, persisted one 2,345-paise
expense, and restored the same account and transaction rows with a 97,655-paise balance in a
fresh browser profile. The restored data health check passed. The gate verified locked offline
cold launch and replacement of a previous worker cache. Captured requests were loopback
GET and HEAD requests for static assets and pages. Separate probes of the API routes returned 404. No application request contacted a provider or backend.

**Existing persistence harness defect.** Built an isolated static export from main
`9658126f16d787b3ebf149379e1bc9ff357295fe` with Node 24.15.0 and ran
`npm run test:e2e:playwright -- e2e/persistence.spec.ts --workers=2 --retries=0`.
It returned 4 passes and 8 failures. On WebKit the concurrency and page-termination
cases reproduced `TypeError: undefined is not an object (evaluating 'B.open')`.
Chromium timed out waiting for the harness on secondary pages. The harness injects
once into a document that can reload when a service worker takes control. The restricted
export reproduced the failure class, with the same 4 passes and 8 failures. A diagnostic
rerun on main with service workers blocked passed all 12 cases. The page-termination case
still did not establish pre-commit termination. The separate preview acceptance
exercises the application and its V2 restore on fresh native IndexedDB.

[DEP3 prerequisites and rollback](DEPLOY_VERCEL.md) require independently verified
Vercel access protection, an isolated origin and static routing. Hosted containment,
credential/key retirement, production acceptance, and Gmail authorization remain open.

### DEP4 — Production frontend deployment

DEP4 extended the AL1 deployment hold to permit an explicitly authorized Vercel production
frontend while keeping production blocked by default. Production authorization is separate from
`PANAM_RESTRICTED_PREVIEW`; preview authorization never authorizes production.

**Deployed source checkpoint:** `d8606f6` (branch `dep4-production-frontend`, worktree
`/private/tmp/panam-web-dep2-restricted-vercel-preview`), built from accepted DEP2-FIN
`5ffacee` plus DEP4 production authorization and Gate 1 hosted-integration restrictions.

**Deployment ID:** `dpl_81ybfz8ueSDzpiHHEojjCUt4CciY`

**Production URL:** `https://panam-fundesigns-projects.vercel.app` (aliased from
`panam-ibev1u6z8-fundesigns-projects.vercel.app`; also `yourpanam.vercel.app`)

**Rollback target:** `dpl_CPfeFQdMM1Gk8HHC4uzWbfPUjXyo` (previous READY production deployment,
commit `328bdba`, 6 days old) — Vercel instant rollback restores it.

**Production environment configuration (names only, no values):**

- `PANAM_PRODUCTION_FRONTEND` — temporarily added for deployment, then removed so future
  production builds remain blocked by default. Absent at closeout.
- `NEXT_PUBLIC_GOOGLE_CLIENT_ID` — removed from Production; remains set in Preview.
- `NEXT_PUBLIC_PANAM_CLOUD_AUTH` — not set in Production.
- Node 24.x, Framework Other, `npm ci`, checked-in build command (`PANAM_HOSTED_BUILD=1 npm run
build`), output `out`.

**Verified:**

- `panam-build=production` metadata present in served HTML.
- Unauthenticated access denied (302 redirect) on both production alias and deployment URL — SSO
  authentication (`all_except_custom_domains`) remains enabled.
- `/api/session` returns redirect (hosted API inactive in static export).
- Build combinations tested locally: canonical local export, authorized restricted-preview export,
  authorized production export all build; unauthorized production, generic hosted, malformed
  `PANAM_PRODUCTION_FRONTEND`, cloud-auth-on, and Google-client-ID-on all refused.
- verify:fast passed; full vitest suite 1141 passed / 114 files; canonical/preview/production
  exports each pass secret scan (2549 files); git diff --check clean.
- E2E Chromium and WebKit app-lock + offline-durability passed against the production export
  (3 passed each, 4 skipped).

**Not performed / outstanding:**

- Automation bypass secret (`scope: automation-bypass`) added during DEP4-FIN verification via
  `vercel curl` has NOT been revoked. SSO authentication remains enabled so unauthenticated
  access is denied, but the bypass secret must be revoked through the Vercel project settings
  dashboard.
- Gate 2 (existing authenticated workspace compatibility across the frontend upgrade) was not
  exercised; only local-workspace E2E acceptance ran. Authenticated workspace accessibility after
  the production frontend upgrade is unverified.
- Hosted interactive acceptance against the deployed production URL was not performed.
- No production database access, real financial-data access, hosted backend activation, Gmail
  activation, key rotation, or unrelated changes.

[DEP4 production procedure and rollback](DEPLOY_VERCEL.md#dep4-production-frontend).

## CL10.2 preferences and backup boundaries

- Legacy cloud-cache job rows cannot establish which device ran the job. They stay on disk until
  the corresponding local execution replaces them. Existing mixed settings may already contain
  values applied by older clients. Device values overwritten in earlier releases cannot be recovered.
- Separate authorized devices can repeat the on-open Gmail search. Server financial imports retain
  their per-owner concurrency and deduplication protections. Device claims do not schedule the
  server import pipeline. On-open autopay can also be attempted independently before cloud pull.
  The existing revision and linked-payment checks still govern reconciliation.
- Conflicts covering the same preference group still require review. A legacy command with no
  confirmed settings preimage remains available in conflict review. General sync edge cases remain
  CL11 work. An unfinished pre-CL10.2 staged upload may need a new migration preview and explicit
  publication from the original local workspace. Drive and backup UI changes remain CL10.3 work.
- Hosted verification, physical authenticator and installed-PWA acceptance remain open.
  [Settings and backup contract](18-cl10-preferences-backup-inventory.md)

## CL10.3 preferences and backup simplification

- Original iOS source was unavailable for direct verification; the archived mobile audit
  (`docs/archive/`, e.g. `01-feature-inventory.md`, `04-local-storage-audit.md`,
  `07-migration-gaps.md`) was used as historical evidence. The existing narrow legacy iOS
  Google Drive discovery/import path was conservatively retained; legacy migration access was
  not removed based on an assumption, and no new migration architecture was introduced.
- Standalone iOS backup export has not been independently verified.
- Scheduled backups and ordinary web Drive backup functionality were retired in CL10.3:
  `processOnOpenIntegrations` no longer runs `autoBackup`; the Settings Automation card no
  longer exposes `autoBackupEnabled`/`autoBackupHour` controls (both remain as dormant
  compatibility fields and never trigger execution); `DriveBackupPanel` and its `/backup`
  mount were removed; `uploadDriveBackup` (and `listDriveBackups` web-history listing) were
  removed from `src/integrations/google-api.ts`. No external Drive files were deleted and no
  Google credentials were revoked.
- Retained: manual V2 portable export + manual V1/V2 file restore (`BackupScreen`),
  V1/V2 import compatibility, atomic single-transaction restore with structural verification
  and no rollback, cloud-copy restore guard, strict AL1 readiness + authentication on manual
  export/restore, Google authentication/account linking, Gmail integration, AL1 recovery and
  local authentication, cloud workspace publication/synchronization, unrelated reminders,
  autopay and integration scheduling. `GOOGLE_DRIVE_SCOPE` retained (no scope-set churn);
  `GoogleConnectionPanel` no longer defaults to Drive.
- Existing cloud-mode restore restrictions remain; unsupported cloud restore operations are
  explained accurately. No cloud workspace replacement or new restore protocol. No new backup
  format or database schema migration.
- The AL1 deployment hold remains active. All 424 functional checklist entries unchanged.

### CL10.3.1 — accessible legacy iOS backup migration

- The retained `discoverMobileDriveBackups` / `downloadDriveBackup` helpers were given a
  minimal, user-accessible entry point: the "Import from legacy iOS app" section on
  `/backup` (`src/components/backup/legacy-ios-migration-panel.tsx`).
- Requires an authorized Google connection (Drive scope) before any Drive call; discovery is
  gated on a valid token. No ordinary web Drive backup upload, scheduled backup, Drive backup
  history, Drive configuration, or automatic restore was restored.
- Inherits strict AL1 readiness + authentication (rendered inside `/backup` under
  `AppLockReadinessGate`) and the cloud-copy restore guard. Validates before any writes;
  explicit confirmation required; preserves device preferences, enrollment, credentials,
  keys, exact amounts, record IDs, relationships and linked payments. Read-only only: never
  modifies or deletes Drive files.
- 5 targeted tests added (`legacy-ios-migration-panel.test.tsx`) covering entry accessibility,
  the Google connection requirement, read-only discovery, validation + explicit confirmation,
  and no upload/schedule reactivation.
- Playwright browser binaries remain unavailable in this environment (no network to the
  Playwright CDN), so E2E browser cases could not run; that limitation is documented here and
  in `docs/10-implementation-roadmap.md`. Unit behavior is covered by the targeted tests.

## B2.3 cloud sync

- **Hosted synthetic checks passed.** The protected preview passed staged migration and hydration beyond 4 MiB, cross-user workspace and sync HTTP checks, and same-account sync. The owner verified Google sign-in, guest linking, Gmail access and refresh, and independent Profile B hydration. Chromium passed a disconnected cold launch with a pending edit, recovery on reconnect, and denial after sign-out.
- **Conflict limits.** Revision checks remain workspace-wide. Review can reapply compatible edits and park unsafe operations while independent changes sync. It does not recompute overlapping monetary or dependent changes. Old pending commands that lack preimages can be archived explicitly. Already-open screens that read only on mount may need navigation or reload to see incoming records.
- **Migration and cleanup limits.** Initial migration uses resumable 512 KiB chunks with a 24 MiB snapshot cap. The legacy one-request API remains available for small snapshots. Artwork cleanup needs an explicit owner-scoped sweep and retains every journal reference.
- **Before cutover.** Server-side financial intent execution, bounded device retention and cursor recovery, operational rollback, and Neon compute, storage and egress measurement remain open. The isolated post-publication rollback passed and closed the B2 synthetic acceptance gate. The rehearsal recovered into a fresh synthetic owner. Live owner rollback, epoch promotion and production recovery objectives remain separate cutover work. Cold offline launch was verified in Chromium within a previously authenticated session’s expiry. Broader FP-1.2 and WebKit verification remain deferred.

## B3 Financial Imports

- **Implemented; owner-accepted with deferred verification (not fully verified).** Isolated Neon tests with mocked Gmail passed authenticated rule sharing, interrupted fetches, overlap deduplication, reauthorization, private attachments and ledger preservation. The owner-approved live synthetic initial fetch completed: same-account Gmail authorization/access and server-side refresh worked; all four enabled rules were evaluated; Transaction and Investment staged once; the Statement Control was excluded; and the ledger remained unchanged. The Statement fixture was excluded by exact subject matching and was not staged. Live PDF integrity/private retrieval, incremental checkpoint behavior, repeated/overlapping-rule live deduplication, cross-profile rules/staged-import/history visibility and cross-profile/cross-user attachment isolation remain unverified and are carried into B4 acceptance. The isolated preview fetch guard is relocked. See [hosted rehearsal results](backend-b1-setup.md#b31-protected-preview-and-live-rehearsal).
- Cloud rules are online and explicitly configured. Existing local sender lists are retained in local settings and can be recreated as cloud rules. Fetches resume from saved progress when a signed-in device returns. Incremental scans use received timestamps with a one-day overlap. To pick up backdated arrivals older than that window, recreate the rule and choose a fresh range.
- Staging keeps one supported text body up to 64 KiB and up to eight supported PDFs totaling 4 MiB per message. Messages with a Gmail size estimate above 16 MiB retain matching metadata. Attachment omissions appear in fetch results. Source retention and purge policy require approval before using real email. Statement and demat processing and password management remain later B4 work.

## B4.1 transaction email review

- Review is online. A transaction email becomes a review when its page is opened. Each source can yield one ledger transaction. Unsupported or multi-transaction formats may need manual entry. An unconfirmed or malformed amount, date, mapping or currency requires review.
- The ledger is INR-only. Foreign source values retain their original decimal and currency. Approval requires the actual INR posting amount. Date-only ledger entries use India midnight while the source time stays unavailable.
- Card bill payments, cash withdrawals, internal transfers, identifiable repayments and unsuccessful alerts cannot be posted as ordinary income or expense from this screen. The applicable ledger workflows handle compound operations. Refunds post as refunds and can be linked to the original transaction through the existing editor.
- Duplicate checks use the shared ledger. A manual entry still queued on another device becomes visible after it syncs. When an imported ledger transaction is deleted, its original source stays recorded as imported. Possible duplicates require a separate acknowledgement based on current matches. Review metadata is held in the owner’s cloud workspace, outside the portable ledger backup.
- Release and live acceptance remain pending. Keep Gmail fetching locked until the owner approves a B4 verification window and source retention and purge policy. The B3 live PDF, incremental fetch, overlap, browser-profile and attachment isolation gates remain open. [Verification runbook](backend-b1-setup.md#b41-transaction-email-review-verification)

## B4.2 statement review

- B4.2a backend supports bounded text extraction from unencrypted and password-protected PDFs. Current parsing is conservative: HDFC Bank, ICICI Bank and SBI/SBI Card labels plus a general fallback for labeled INR facts and dated transaction rows with rupee amounts and DR/CR markers. It does not provide universal layout support, scanned-PDF OCR, broad foreign-currency amounts, separate posting dates/times or complete EMI/reward/fee/interest extraction. Unsupported or ambiguous fields remain unavailable for correction.
- Uploaded PDF bytes and staged Gmail attachment bytes are owner-scoped in PostgreSQL. Deleting a source removes its bytes; shared staged attachments stay until their last active statement reference is removed. SHA-256, filename, extracted facts/line evidence, decisions and imported ledger links remain for deduplication and audit. The staged email/message itself may remain. Cloud sync journals and provider backups have separate retention; source deletion does not immediately erase backup copies.
- Remembered passwords are AES-256-GCM encrypted with random nonces and owner/account/rule/institution-bound authenticated data. Server key-ring values are outside the database. The backend decrypts passwords locally to test/unlock PDFs but does not return plaintext; responses contain statement text and a short-lived signed save-consent proof. This is server-side encryption, not end-to-end encryption. Key loss prevents recovery; rotation requires re-encrypting rows before retiring old keys. Passwords are excluded from workspace and portable backups.
- PDF unlock tries no more than five password candidates. Wrong passwords are not saved. Remembering requires a successful unlock proof plus explicit consent. Scanned PDFs and unsupported statement layouts need manual review. Statement totals are reconciliation evidence, not ledger adjustments; possible ledger matches are held for review; card payments, transfers, cash withdrawals, EMI and repayments use specialized workflows.
- B4.2b Financial Imports statement review UI is implemented (`src/components/email/statement-reviews.tsx`); further statement reconciliation acceptance and hosted/live verification remain. B3 hosted/live verification remains deferred; Gmail fetching stays locked until its separate approval and gates.
- B4.2b.1 saved-password management resolved: authenticated owner-scoped `GET /api/financial-imports/statements/passwords` lists safe metadata; `passwords` `save` returns `{saved:true,credential}` with id + safe scope; `delete` needs only id; no plaintext/ciphertext/key/unlock-token returned; UI uses authoritative server list with loading/empty/error; replacement still requires `unlockToken` proof. No schema change.
- B4.2c verification (`backend/statement-integration.test.ts`, isolated disposable PostgreSQL + synthetic encrypted bank/card PDFs, no live Gmail/real statements): concurrent same-line approval from two authenticated devices commits exactly one transaction under the workspace advisory lock; repeated/interrupted retries are idempotent; duplicate detection covers previously imported transaction-email ledger entries and overlapping periods (no silent merge); exact integer-paise balances (card inverted) + ordered sync revision convergence across devices; source deletion preserves approved transactions + sha/line evidence; specialized workflows cannot be bypassed (direction/type match, `statementDraft` re-validation, no `isLendingRepayment`/`isCardPaymentSettlement`, no credential smuggling). Saved passwords are AES-256-GCM owner/scope-bound, owner-scoped list/replace/delete, cross-user denied (RLS + explicit filter), remembered across independent sessions, replacement needs valid unexpired signed successful-unlock proof, proof is short-lived (5 min) + `timingSafeEqual` + owner/statement/password-bound + idempotent replay + no duplicate creation, no plaintext/ciphertext/key material in logs/responses/backups/sync. Staged Gmail attachment source + download verify sha256, cross-owner denial, shared-reference protection, transactional retry-safe source deletion, unrelated documents/ledger untouched. PDF source-line breaks are preserved. **Three narrowly-scoped real-PostgreSQL defects found and fixed:** (1) `encode(sha256,'hex')` applied to `panam.email_import_attachments.sha256` which is `text`; (2) `JOIN ... USING(owner_id,...)` combined with `x.owner_id` reference; (3) `010` `CHECK (message_id IS NULL OR attachment_id IS NULL)` contradicting both-column staged linkage. Fix added migration `011_statement_source_links.sql`. Replayed proof **single-use** (B4.3b.1, `unlock_proofs`): consumed once; identical retry after interrupted response retry-safe/no-op; replay after credential deletion cannot recreate; cannot cross owner/document type/password/scope; expired/tampered rejected. Line-break preservation (`hasEOL`) added in `backend/pdf-text.ts`.
- B4.2c remaining limitations: verification is synthetic + isolated local PostgreSQL, not production; **deferred B3 hosted/live verification stays open**; live Gmail stays locked; no OCR/parser expansion; staged PDF source line-number/EOL details remain parser-bounded. Desktop + mobile statement UI verified by existing Playwright `e2e/statement-reviews.spec.ts` (cloud static export) + component tests; B4.2c itself runs backend/integration. See `docs/backend-implementation-plan.md`.

## B4.3a investment/demat import backend

- B4.3a conservative deterministic extraction + reviewable approval backend (`backend/investment-imports.ts`, migration `012_investment_imports.sql`; no UI yet — B4.3b). **Supported formats (not universal):** synthetic representative CDSL CAS, NSDL CAS, mutual-fund CAS (CAMS/KFintech-style scheme/NAV/folio), Indian broker holding/transaction lines + general ISIN fallback. No scanned-PDF OCR; no foreign-currency conversion; no demat universal layout; ambiguous/unsupported fields unavailable for correction; no expansion of bank/card parsers. No fabricated cost basis, market price, quantity, or transaction.
- Existing `Investment` model has no per-unit quantity/ISIN column. Fractional units + NAV + ISIN + integer-paise money are preserved in reviewable candidate provenance; **approval applies only an explicit, confirmed valuation update** (`currentValueMinor` + `lastValuationDate`; invested/history untouched; no income/expense; no silent holding overwrite; no inferred purchase history). Quantity/cost-basis persistence + ISIN-keyed matching on `Investment` are deferred. Purchase/sale/dividend/charge/tax candidates are reviewable + flagged + not auto-applied (existing contribution/cash-flow workflows; B4.3b). Matching uses reliable unique name/`upstoxHoldingName` + confirmed mapping + ISIN surfaced; ambiguous flagged; no silent merge. Unlock proof/credential storage reused from B4.2; investment remember-save via `documentType:"investment"` (B4.3b.1); no separate vault.
- Repeated + concurrent approvals idempotent (`lockWorkspace` + `FOR UPDATE` + ordered `sync_changes`); cross-device convergence; owner isolation + RLS; source deletion retry-safe; shared staged-attachment protection (incl. `statement_imports` refs); dedup/evidence retained.
- Outstanding B3 hosted/live verification + B4.2 verification requirements remain; live Gmail stays locked; no production. B4.3b (investment review UI + purchase/sale/cash-flow approval + quantity/ISIN persistence) deferred.

## B4.3b investment review UI

- Investment review UI (`src/components/email/investment-reviews.tsx`, `src/lib/investment-review.ts`) on existing Financial Imports; no model/migration/backend change; no UI redesign; no live Gmail. Reuses B4.1/B4.2 components + design system. Cards, entry points, encrypted unlock, remembered saved passwords, provenance, holding review, explicit matching, ambiguous/quantity/duplicate/overlap flags, individual + bulk **valuation** approval, review-only purchases/sales/dividends/charges/taxes, source deletion w/ preservation, loading/empty/incomplete/password/error. Focused component tests + Playwright desktop+mobile; TS + targeted lint + static export.
- **Reported blocker:** remember-password _save_ after investment unlock — investment `unlock` returns no `unlockToken`; B4.2 `passwords save` needs `statement_imports`+`unlockToken`. Reuses existing saved-password read + management. (No unplanned backend rewrite.) Deferred B4.3c.
- Only valuation approval supported; no quantity/cost-basis/ISIN persistence; no purchase/sale/cash-flow approval; no OCR; no live. Outstanding B3 + B4.2 verification preserved.

## B5.2a existing technical-debt cleanup

**Investment development paused; no B4.3c M1–M9; no investment model change.**

### Placeholder test failures (investigated; not weakened; not suppressed)

- `src/components/placeholder-page.test.tsx` expects `scheduled for Phase 7`, but `PlaceholderPage` (`src/components/placeholder-page.tsx`) renders `context="Not available yet"`, `data-phase={phase}`, `{description}`, `{route}` — never `scheduled for ${phase}`. Real pages pass `phase="Not available yet"`. **Pre-existing test/component mismatch (test added before Calm Precision simplification).**
- `src/components/reference-placeholder.test.tsx` expects `Reference: id=…`, but `ReferencePlaceholder` returns `<PlaceholderPage … description={description}/>`. Commit `ba63435` removed `Reference: ${…}` + simplified. **Pre-existing stale test.**
- **No component change / no test weakening / no suppression / no removal.** Both preserved; no genuine runtime defect. Resolution would be a separate owner-approved decision (render `scheduled for` + `Reference:` vs update assertions). Not in B5.2a scope.

### FP-1.2 (investigated; NOT resolved; per priority stop FP-1.2 debugging)

B5.2a carried historical FP-1.2 reports of onboarding and service-worker test races, WebKit load
failures, dark-theme reload and React #418. FR6.2 later passed the local smoke/offline matrix,
and CL7.1 and CL8 added local offline authorization coverage. React #418 remains a historical
report. See [current FP-1.2 status](#fp-12-pwa--offline--not-complete-stopped-per-priority-change).

### ESLint (repository-wide clean; no rules disabled; no tests removed/weakened)

- **Root cause 93k+:** `npm run lint` (`eslint .`) scanned **`.vercel/`** (331 MB generated cache, `.gitignore`'d but not in `eslint.config.mjs` `globalIgnores`), producing ~93k warnings + hundreds errors in non-source artifacts. Added `.vercel/**` to `globalIgnores` (mirrors `.next`/`out`, not a lint-rule disable).
- Fixed safe **2 errors + 4 warnings** in `src`, **no suppression**:
  - `flow-screen.tsx`: impure `Date.now` during render → `useMemo(()=>toLocalDate((ctx?.now ?? Date.now)(),[ctx]))`.
  - `filter-chip.tsx` `react-hooks/refs`: `close` read ref; no render-time ref read; `useCallback` + focus-restoration in `useEffect` (`wasOpen`).
  - `transaction-form.tsx`: remove unnecessary `refundedTransactionId` `useMemo` dep.
  - `app-lock.tsx`: add stable `setAppLockReady` to `useEffect` deps.
  - `gmail-panel.tsx`: `messages` set-not-read → `const [, setMessages]`.
  - `transaction-new.tsx` `StatementReconciliation`: remove unused `ctx` prop.
  - `payment-identity.tsx` `@next/next/no-img-element`: `<img>`→`next/image` `NextImage unoptimized fill` + `relative` parent; **not** eslint-disabled; `new Image()` shadow avoided.
- `npm run lint` → **0 problems**; TypeScript clean.

### Verification counts (exact; environment-gated ≠ failures)

- Frontend `vitest run src`: **406 passed / 2 failed / 408** (2 = pre-existing placeholder stale tests above; unchanged).
- Backend `vitest --config backend/vitest.config.ts` no env: **13 passed / 40 skipped / 53**; with isolated PG (`PANAM_B41/B42/B43/B431_TEST_URL`→`panam_b1_b41`, migrations 001–013): **42 passed / 11 skipped / 53**; **0 failed**. Skipped = env-gated (`PANAM_B1_TEST_DATABASE`, `PANAM_B41/B42/B43/B431_TEST_URL`, B2 browser, etc.) not failures.
- Cloud-enabled static export `NEXT_PUBLIC_PANAM_CLOUD_AUTH=true npm run build` passed; docs references OK.

## B5.1a financial import retention + deletion

**Investment model + FP-1.2 paused.**

**Retention policy (implemented + documented):** Imported PDFs + Panam-staged email content remain until owner explicitly deletes source; **no automatic expiration of active documents.** Approved financial records (`transactions`, `investments`, account balances, required links `linked_transaction_id`/`reference_key`, `transaction_id`, `investment_id`, `linkedTransactionId`) survive source deletion. After source deletion retain only necessary **dedup fingerprints** (`sha256`, line `fingerprint`, `reference_key`), **financial linkage**, **minimal review evidence**; remove document bytes + unnecessary raw email content + extracted source text. **Original Gmail messages are never modified or deleted** (only Panam's staged copy; `content_omitted` set). **Saved PDF credentials (`statement_passwords`) until explicitly deleted**; **unrelated + shared attachments untouched.**

**Source deletion (shared lifecycle, reuse existing; no investment change):** `statement-imports.delete-source`, `investment-imports.delete-source`, **staged transaction-email purge** (`backend/import-retention.ts` `deleteStagedEmail`); transactional; retry-safe; source bytes nulled; shared staged attachment removed only after **last active reference** incl **cross-kind** (`statement_imports` + `investment_imports`); `email_import_messages` row kept (FK) + raw `body` cleared; minimal evidence kept; nothing ledger touched. B4.2 `delete-source` + B4.3a preserved.

**User controls (Financial Imports `retention-controls.tsx`):** individual source deletion; **bulk safe deletion** (`POST /api/financial-imports/retention/bulk-delete`, per-item retry-safe, no cross-user); confirmation text (what removed/retained); **storage usage** (`GET .../retention/storage`, Panam-stored bytes, "not provider backups"); actionable errors + retry; **no claim deleting source erases provider backups.** Existing individual statement/investment deletion retained.

**Cleanup + recovery (`POST /api/financial-imports/retention/cleanup`, authenticated `x-panam-workspace-owner`, owner RLS, `lockWorkspace`, no scheduler required):** bounded (`limit`, default `DEFAULT_GRACE_HOURS=24h`); **dry-run verification** (`dryRun` default true); retry-safe; concurrency-safe (owner lock + re-check refs under lock + conditional delete); **not delete solely temp-unreferenced during active upload** (grace + reference re-check); removes **abandoned unreferenced uploads past grace**, **unreferenced staged attachments past grace**, **expired unlock proofs** (`panam.unlock_proofs` `expires_at` + safe retry-retention grace); re-checks ownership + key reuse; **not delete ledger/dedup/credential**; provider backups not purged; no new infra/paid scheduler; **scheduling = deployment requirement** (invoke periodically).

- **expired unlock proofs** single-use `unlock_proofs` cleanup doesn't break legitimate retries (consumed + recorded result retained until expiry + grace; `result_credential_id` kept; retry-safe `operation_hash`).

**Verification (`backend/import-retention.test.ts`, real isolated PG + synthetic; `PANAM_B51_TEST_URL`):** owner-scoped individual + bulk; cross-user denial; approved ledger/investment/balance preservation; dedup after delete; shared attachment incl cross-kind; staged email raw removal + Gmail untouched; no credential touched; saved creds intact; **concurrent cleanup safety; interrupted deletion rollback + retry; abandoned cleanup; expired proof cleanup without breaking retries; dry-run; grace; no leakage; storage usage.** + B4.2c/B4.3a regression.

**Production requirements remaining:** object-store scanning for `panam.objects` unreferenced-objects + actual S3 cleanup (staged-migration `cleanup` exists for artwork; financial-import staged attachments here DB-based); provider backup retention/purge; scheduling; key rotation; grace policy owner confirmation; storage quotas. No live Gmail.

Also **B5.1a.0** separate commit updated 2 stale placeholder tests (current UI).

## B4.4a transaction + statement reconciliation

The original B4.4a implementation provided a read-only preview. FIR7 closes the statement approval dead end and
writes explicit source links in the existing review flows. Statement uploads still identify byte-identical PDFs by
owner and SHA-256. The review shows up to ten ledger candidates per source row.

**Investment + FP-1.2 + vault key rotation paused.** No parallel reconciliation engine.

**Cross-source duplicate detection** (`backend/reconciliation.ts` `reconcile` + B4.1 `duplicates` + B4.2 `approveLine` + `reconcileStatement`): across manual, bank transaction emails, credit-card transaction emails, bank statements, credit-card statements, previously-approved imports, **previously-deleted sources w/ retained dedup** (B5.1a `reference_key`/`fingerprint`/`sha256` + `transaction_id`). Reliable evidence: confirmed account, amount, direction, date ±1, reference identifiers (`reference`/`referenceKind`/`referenceKey`/`fingerprint`), normalized merchant. **Distinguish `exact-source-duplicate`, `probable-financial-duplicate`, `ambiguous-match`, `new-transaction`.** **No automatic merge on amount+date alone.** Two legitimate identical amount+date remain distinct.

**Matching + reconciliation:** explicit confirmation to LINK (`duplicateToken`, acknowledged checkbox, `investmentMapping`-style confirmed mapping; `accountSuggestion` incl `ambiguous`); **preserve existing ledger transaction unless explicit supported correction; link source evidence without creating another transaction; no silent overwrite** of description/category/amount/date; multiple independent sources same event; **reconciliation effective after source deletion** (retained `reference_key`+`fingerprint`+`sha256`+`transaction_id`).

**Statement reconciliation (B4.2 + `statementDocument` + `reconcileStatement` + `matchRefund`):** opening+closing `openingBalance+credits−debits==closingBalance` (statement arithmetic), statement-to-ledger balance agreement at period end (`statementLedgerReconciliation` → `balanceAgreed` when difference is zero; balance agreement only, not full row-level reconciliation; `unbalanced` when ledger differs; `incomplete` for missing evidence / account created after period end / unsafe integer arithmetic), period coverage, missing transactions, overlapping periods, duplicate statement txns, balance discrepancies surfaced, account mapping corrections, pending-vs-posted (`unsuccessful` incl pending/pre-auth/scheduled not posted; B4.1 `restriction`), refunds + reversals (`matchRefund`, `refund` income-like reduces expense not income), fees/interest (`taxAndFee`/`interest`, parser-supported). **No automatic balance adjustments to hide discrepancies; no parser expansion. Zero difference does not authorize fully reconciled.**

**Specialized workflows retained** (not ordinary income/expense): credit-card payments (`cardPayments`/`isCardPaymentSettlement`), internal transfers (`selfTransfer`/`applyTransfer`), ATM/cash withdrawals (`cashWithdrawal`), refunds, lending repayments (`isLendingRepayment`), EMI (`creditCardEMIs`); `SPECIALIZED_PATTERN` + `settlements` + `requiresSpecializedWorkflow` + backend 422 routing; if a specialized workflow can't be safely connected, manual review. Investment outside.

**Review experience** (`transaction-email-reviews.tsx` + `statement-reviews.tsx` + shared `RECONCILIATION_LABEL`): New transaction / Already recorded / Possible duplicate / Ambiguous match / Balance discrepancy / Requires specialized workflow / Successfully reconciled; explicit linking + approval + ignore + correction; individual + bulk; no redesign.

**Financial integrity:** integer paise; account balances; card inverted; derived events rebuilt; provenance + links; `commitWorkspaceCommand`; `lockWorkspace`; `FOR UPDATE` (B4.2); `version` + `decision` + idempotent repeated `imported` return; `duplicateToken` revalidation; ordered `sync_changes` + `command_receipts`; owner isolation + RLS; `hasQueuedWorkspaceChanges` pending-local-changes guard. **Verify repeated + concurrent approvals + interrupted retry** (existing B4.1/B4.2c + B4.4a).

**Verification** `backend/reconciliation.test.ts` real isolated PG + synthetic (`PANAM_B44_TEST_URL`): same-across-sources; two-legit-identical; manual; overlapping; deleted-source dedup; refund/reversal; card-payment + internal-transfer classification; no silent overwrite; no balance adjustment; repeated + concurrent; cross-user; source-deletion-preserve. + B4.1/B4.2 regression.

**Limitations:** matching advisory; explicit confirmation; no auto-merge; `duplicateToken` short-term; pending-vs-posted only where parser supported; no new parser; no specialized auto-connection where unsafe; no live.

## B5.1a.1 object-storage lifecycle + maintenance

**Investment + FP-1.2 + key rotation paused. No new infrastructure provider; no production cleanup execution.** `panam.objects` (`object_key`,`sha256`,`byte_length`,`purpose artwork|source_document`,`status pending|ready|expired`,`created_at`, owner RLS) + `Storage` S3-compatible private bucket (existing API + auth).

**Inventory + reference tracking** (`backend/object-storage-lifecycle.ts`): bounded paginated `ListObjectsV2`, owner-scoped `${owner}/`; consumers `account_artwork`, `upi_logos`, `source_documents`, `sync_changes` artwork, migration artifacts, recovery checkpoints, temp; **distinguish db-managed vs provider-only-orphan vs active-upload vs referenced**; shared + cross-kind preserved; **not delete solely one reference missing**; recently-created within grace + `status='pending'` + migration/recovery protected. Consumers inventory: financial import attachments (`email_import_attachments` DB bytea, separate from object storage), statement/investment source bytes (`statement_imports`/`investment_imports`, DB), artwork (`account_artwork`/`upi_logos`→`panam.objects`), migration (`migration_uploads`/`migration_chunks` DB + `owner/initial` artwork `panam.objects`), recovery checkpoints, temp/abandoned.

**Physical deletion** retry-safe; existing provider `DeleteObjectCommand`; **24h grace** (documented; `OBJECT_GRACE_HOURS=24`; owner confirmation pending production); never auto-expire active docs; **DB + object storage separate failure domains NOT one atomic transaction**; commit `panam.objects` metadata first then physical second; retry-safe; **missing object safe; provider error recoverable** (`object-storage-error-retry`); re-validate eligibility + references under `lockWorkspace`; re-check before physical; concurrent-upload safe; no unrestricted bucket-wide; no provider-backup erasure claim. Ordered migration **not added** (durable deletion uses existing `panam.objects`; separate DB/object retry safe; no extra durable state needed).

**Orphan detection** dry-run default; candidate counts + `eligibleBytes` + `orphanReason`; paginated `nextCursor`.

**Maintenance scheduling** authenticated owner `GET/POST /api/financial-imports/retention/objects/{storage,maintenance,orphans}` + `x-panam-workspace-owner` + RLS + `lockWorkspace`; bounded; reuses B5.1a authenticated maintenance; **no paid scheduler/new provider; if scheduling can't be configured safely in existing environment, it's a deployment requirement + left disabled**; ordinary users cannot access/delete another owner's objects; no cross-owner.

**Storage usage + quotas:** verify existing; **`GET retention/storage`** (B5.1a logical Panam bytes) + **`retention/objects/storage`** (referenced logical vs physical measurable; `providerBackupsNotMeasured`); upload limits **PDF 4 MiB, artwork bounded 400k, `WORKSPACE_LIMIT`, `readBoundedBody`, staged-migration 24 MiB/512KiB**; **no owner total storage quota currently enforced; no invented provider plan limits; quota owner decisions required** (see production reqs). Safe configurable quota NOT added (architecture doesn't currently support total-owner quota; documented).

**Verification** `backend/object-storage-lifecycle.test.ts` real isolated PG + **in-memory mock S3 (mocked provider verification, NOT actual provider verification)**: referenced can't delete; shared/cross-kind; grace; active upload; migration/recovery; provider-only orphan; dry-run no mutation; retry-safe; missing safe; provider error recoverable; concurrent; cross-user; ledger/credentials unaffected; pagination; usage. + B5.1a regression.

**Remaining deployment requirements:** scheduler wiring (cron external/`staged-migration` `cleanup` auth); actual provider-level test; object-store scan + S3 `DeleteObject` live (not run); provider backup retention/purge; **production quota settings owner decision** (per-owner bytes/count, free-tier NOT assumed); `panam.objects` garbage-collection for artwork replacement; `repairOrphans` NOT implemented. No production cleanup.

## B5.3a protected hosted acceptance — deployment & provider verification status

**No production deployment; no git push; production unchanged; live Gmail locked; no real documents; no investment; no key rotation; no FP-1.2.** Owner authorized protected preview + isolated test infra only.

**This agent environment could not perform hosted/provider acceptance; exact blockers below. Not marking anything passed that wasn't run; local isolated-PG + mocked results remain distinct.**

- **No `vercel` CLI** (not in `node_modules/.bin`, not installed; `vercel.json` present; project `panam-b2-preview` stable alias `https://panam-b2-preview-fundesigns-projects.vercel.app`; `.vercel/` git-ignored cache; no Vercel token exposed/used; **no git push**, and hosted acceptance uses a protected-preview deploy which is a **deployment action not performed here**).
- **Deployment prep verified locally:** working tree clean; ordered migrations `001`–`013`; `migrate.mjs` **checksums OK**; env names documented (`backend/.env.example`, ignored `backend/.env.b1*`, no secrets printed); cloud-enabled **static export build** succeeds; `vercel.json` output `out`. **Deployment protection + Google OAuth preserved** (not modified); **production unchanged; Gmail `PANAM_GMAIL_VERIFICATION=locked`.**

**Required deployment action (owner/manual or CI with Vercel token, NOT performed):** `npx vercel deploy --target=preview` (protected) on `panam-b2-preview`, `NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`, `APP_ORIGIN/BETTER_AUTH_URL=https://panam-b2-preview-fundesigns-projects.vercel.app`, isolated Neon synthetic roles `PANAM/AUTH/VAULT_DATABASE_URL`, Google synthetic OAuth callbacks, `PANAM_GMAIL_VERIFICATION=locked`, no production. Apply migrations `001`–`013`. Verify API routing + `POST /api/auth/sign-in/anonymous`, `/api/session`, Google sign-in, protected-preview gate; **revoke temporary verification credentials after.**

**Hosted transaction + statement acceptance (NOT executed here; synthetic only when run):** Google + guest; cloud workspace; B4.1 synthetic staged txn email; manual PDF upload; encrypted unlock; explicit remember; saved reuse across sessions; replacement + deletion; extraction + review; account mapping; duplicate; link-to-existing; new txn; balance discrepancy; specialized safeguards; repeated approval no dup; exact balance + ledger convergence across **two independent browser profiles.** **Backed by existing synthetic + real-isolated-PG suites** (`statement-imports`,`statement-integration`,`transaction-email-review`,`reconciliation`,`unlock-proofs`,`investment-imports`...) **but NOT a hosted re-run.**

**Hosted retention verification (NOT executed hosted; backed by local real-PG):** individual + bulk deletion; approved preserved; dedup; shared attachments; storage usage; Gmail untouched; credentials unaffected (`import-retention`,`object-storage-lifecycle`,B5.1a.1).

**Actual object-storage provider verification — BLOCKED (not performed).** B5.1a.1 used **in-memory mock S3** + real PG; **no actual cloud-provider test.** Cannot safely reach isolated provider in this environment. Exact blocker: no isolated provider namespace/credentials + no production-safe target; **not weakening safeguards; not changing grace; no unrestricted bucket-wide; no deleting existing objects; no production cleanup.** Verification list (upload/retrieval, inventory+pagination, dry-run, owner isolation, referenced/active/grace, eligible synthetic orphan delete, missing, retry after metadata removal + interrupted physical, retry discovery after restart, concurrent, logical vs physical) is implemented against mock + PG; **actual provider-level test is a remaining deployment requirement.**

**Browser verification:** existing Playwright `statement-reviews` (desktop+mobile-Safari) + `financial-imports` + `investment-reviews` + B4.3 + B4.2; **not a hosted two-profile re-run; no FP-1.2/SW changes; historical FP-1.2 reports are tracked in the FP-1.2 section above.**

**Security (local verified; hosted re-run required):** unauthenticated denied (`401`); cross-user source/attachment/credential/maintenance denied (RLS + explicit + `x-panam-workspace-owner`); secrets absent responses/logs/backups/sync (`statement_passwords`/`unlock_proofs`, no plaintext/key); deployment protection preserved; temp creds revocation (deployment requirement).

**Deployed commit:** none (not deployed here). **Preview URL/deployment id:** none created. **Isolated backend env:** existing `backend/.env.b1*` ignored synthetic Neon (not provisioned here; names only).

**Remaining blockers:** no Vercel CLI/token; protected-preview deploy + hosted runs not executed; **actual provider-level object-storage test not performed (mocked distinguished); scheduler wiring; provider backup; production quota; `repairOrphans`; 24h grace prod confirmation.** Not marking passed.

### B5.3a resumed — authenticated Vercel CLI available; hosted deployment executed

- **Vercel CLI `68.6.0` authenticated** (`npx vercel whoami`=`fundesignindia-3047`); existing project `panam`, team `fundesigns-projects`, org `team_aSorG1T7BdZYuRzRo2yvetDT`, `prj_3lEpiZFo7lk9mlQeoU6Vc7rHbGle`. `npx vercel link --project panam`. **Stable protected alias `https://panam-b2-preview-fundesigns-projects.vercel.app`.**
- **A narrowly-scoped defect found + fixed** (`b6710ab`): `backend/financial-gmail.ts` `get parts()` recursive zod `partSchema` lacked return type → **TS7023 + TS2615 on clean (non-incremental) build**; local passed only via cached `tsconfig.tsbuildinfo`. Annotated `z.ZodDefault<z.ZodArray<typeof partSchema>>`. Verified fresh `rm tsbuildinfo tsc` + cloud export + Vercel. No behavior change.
- **My protected-preview deployment `panam-20qqrgogw-fundesigns-projects.vercel.app` (id `5LpHWK31QUyjyQbhViNbGH9Lnor3`) READY** but `/api` not wired + backend env absent; **not the configured isolated-backend deployment.**
- **NOT hosted-ready / NOT claiming hosted acceptance:** proper B5.3a requires the **documented prebuilt protected-preview path** (`docs/backend-b1-setup.md` §4): build `out`, `node backend/vercel-config.mjs https://<assigned-neon-function-host>` → historical ignored `.vercel/output/config.json`, `vercel deploy --prebuilt --environment preview`, **assigned Neon Function invocation origin** (`https://*.aws.neon.tech…compute…`), and backend env on Vercel/Preview + isolated Neon (`PANAM/AUTH/VAULT_DATABASE_URL`,`BETTER_AUTH_SECRET`,Google synthetic,`VAULT_KEYS_JSON`,`PANAM_GMAIL_VERIFICATION=locked`,`AWS_*`,`PANAM_PRIVATE_BUCKET`). **No assigned Neon Function host + no backend env present**; this agent has no provider-level storage credentials.
- **Restored stable alias** to known-good `panam-ifh5xp6du-fundesigns-projects.vercel.app`; `/api/health`→`{"service":"panam-b1"}` **200** via `vercel curl`. **Deployment protection remains enabled** (302→`vercel.com/sso-api`; `npx vercel curl` automation-bypass added — **revoke after**, not weakening protection).
- **Unauthenticated `/api/session`** → denied (Vercel SSO 302; app `401` once Vercel auth passed; no app reach unauthenticated).
- **Live Gmail locked; production unchanged; no push; no real data; no destructive maintenance.**
- **Vercel clean-build check now green; local typecheck/ESLint/static-export + full test counts unchanged.**

**Owner actions to complete hosted acceptance:** assign Neon Function host; set isolated backend env (no production); `vercel deploy --prebuilt --environment preview` per runbook; **revoke Vercel automation protection-bypass secret** after; then run hosted synthetic + provider-level checks.

## B5.3b hosted synthetic functional acceptance (protected preview; isolated; synthetic-only)

**Basis:** commit `c092a02787c2a2269f7347cb8d2a0b5b8295bc17`; protected preview `https://panam-b2-preview-fundesigns-projects.vercel.app` (Vercel `dpl_Dv2j1AzPEHtKhWgpXor4e4S76vtT`); Neon `panamb2` deployment `5`; isolated `panam_b1_dev`; migrations `001`–`013` applied + checksum-verified. **No production; no real Gmail; no real documents; no investment; no provider orphan deletion; no vault key rotation; no FP-1.2; no git push.** Reused repo synthetic fixtures + `.vercel/b2-run-protected.py` + historical ignored `.vercel/b2-hosted-sync.mjs` helper; synthetic encrypted/unencrypted PDFs (pattern from `backend/unlock-proofs.test.ts`); temporary Vercel protection-bypass created + **revoked** (`protectionBypassCount=0`; `ssoProtection=all_except_custom_domains` preserved; unauth→302); app-level temp session signed-out. No runtime credentials modified. No secrets printed.

### Section 1 — authentication & isolation: PASSED (hosted)

Guest auth (204); session persistence; logout (204) + blocked after; protected workspace (401); unauthenticated **financial imports / credentials / retention / documents** denied (401); **cross-user** owner-header rejected (409); **cross-owner** workspace + sync + saved-password isolation; **Gmail locked** (`PANAM_GMAIL_VERIFICATION=locked`, 403); **two independent browser profiles, same synthetic owner** + separate synthetic owner. historical ignored `.vercel/b2-hosted-sync.mjs` helper hosted re-run PASSED (cloud workspace, 18 import candidates, exact baseline `balanceMinor=100000` preserved, cross-owner `404/409`, convergence). (One transient Vercel-SSO `200` on a cold `/api/session` once; stable `401`.)

- **Google OAuth manual owner steps (not run; not blocked Gmail, blocked synthetic-Google-linked):** `POST /api/auth/sign-in/social`, `POST /api/google/link`, `POST /api/google/gmail`, `POST /api/google/gmail/check`, `GET /api/integrations/google/callback` require live Google + owner consent + Google-linked synthetic owner; `PANAM_GMAIL_VERIFICATION=locked` blocks live Gmail. Not executed. Section-1 `financialImport` requires **non-guest Google-linked** (`linkedSubject`, `if(financialImport && guest) 403`).

### Section 2 — transaction email acceptance: BLOCKED (hosted); local real-PG + two-device covered (not re-run)

Synthetic staged transaction emails require synthetic **Google-linked** owner + seeded `panam.email_import_*`; **no hosted seeding endpoint**; live Gmail `locked` blocks `/api/financial-imports/start|step`. `reviews`/`connect|rule|start|step|stop` require `financialImport`. **Not marked passed.** Backed locally by `backend/transaction-email-review.test.ts`, `backend/financial-imports.test.ts`, `backend/browser-sync.test.ts` (not re-run per scope). Guest `financialImport`→403 verified.

### Section 3 — bank + credit-card statement acceptance: PARTIAL (hosted)

PASSED hosted: manual PDF upload; **staged attachment entry path exists** (not hosted-seeded); non-PDF rejected; **duplicate source detection** (sha256); `source` `Prior` idempotent; password-required flow reachable; `x-panam-workspace-owner` + RLS; saved-password metadata-only list; **credential field rejection**; **explicit-consent requirement** (`confirmedUnlocked`); no secret leakage; **retention of dedup evidence after source deletion**; individual + bulk source deletion; dry-run. NOTE saved-password remember/delete **not reached hosted** because successful unlock didn't occur (see defect D-B53B-1).
BLOCKED hosted: staged-attachment seeding; `saveExtraction` + `fieldProvenance`; `decide save`; individual + bulk `approve`; repeated-approval idempotency; exact bank balance / credit-card debt; specialized safeguards; cross-device convergence **of statement imports**; **saved-password remember + replacement + reuse + deletion hosted**. Backed locally by `statement-imports`, `statement-integration`, `unlock-proofs`, `reconciliation` (not re-run). `approveLine` requires cloud workspace + synthetic bank/creditCard account + category + confirmed `statementDraft`.

### Section 4 — reconciliation acceptance: PARTIAL (FI2.12-FIN)

`POST /api/financial-imports/reconcile` reachable + auth-checked (not 404/401).
FI2.12-FIN: statement-to-ledger balance reconciliation returns `balanceAgreed` (zero difference) when the reported
closing balance equals the historical ledger balance at period end — this is balance agreement ONLY, not full
row-level reconciliation. A `balanceAgreed` status with missing statement movements (e.g. opening 2,000,000,
statement credit 1,000,000 + debit 1,000,000, both missing from ledger, closing 2,000,000) does NOT authorize a
fully reconciled claim. `unbalanced` when ledger differs from closing. `incomplete` for missing account/period/
closing evidence, account created after period end, or unsafe integer arithmetic. Read-only: no financial state
mutation (transaction count, account balances, income, expenses, investment values, net worth unchanged).
BLOCKED hosted: manual + staged-email + overlapping-statement reconciliation, explicit linking, ambiguous matches,
stale decisions, balance discrepancies, no-silent-overwrite/no-balance-adjustment — needs synthetic Google-linked
owner + seeded staged emails + approved overlapping statements; local `backend/statement-reconciliation.test.ts`

- `backend/reconciliation.test.ts` + `transaction-email-review` not hosted. `approveLine` duplicate check +
  `transaction_id` idempotency; `statement_passwords` separate. Regression: zero-difference missing-transactions
  (tested locally + real isolated PG). Not marked passed. Baseline exact-balance convergence proven hosted (B2 sync).

### Section 5 — retention acceptance: PASSED (hosted, synthetic) + partial

PASSED: individual `delete-source`; bulk `retention/bulk-delete` (kind statement); logical storage `retention/storage` + `retention/objects/storage`; `objects/maintenance` **dry-run**; `objects/orphans` read-only; `retention/cleanup` **dry-run**; **saved-password deletion** API + schema (not reached due to D-B53B-1); preserved dedup evidence; owner isolation; **no actual provider orphan cleanup / bucket-wide deletion**; no provider creds. `delete-source` clears bytes + `source_deleted_at`, retains hash/fingerprints/decisions/ledger links; `sourceDeletedAt`. UNTESTED hosted: shared attachment protection; preserved-approved-records (approval blocked); saved-password deletion end-to-end (D-B53B-1); transaction-email bulk. B5.3c owns actual provider-level object-storage test + orphan cleanup. Backed locally `import-retention`, `object-storage-lifecycle`, `unlock-proofs`.

### Section 6 — browser acceptance: PARTIAL

historical ignored `.vercel/b2-hosted-sync.mjs` helper hosted **Chromium desktop** PASSED (cloud workspace, hydration, two profiles, sync conflict, convergence; offline API-abort not FP-1.2/SW). Added **desktop Chromium + mobile WebKit (iPhone 13)** smoke: app loads, title, navigation `/accounts/`→`/today/`, **0 page errors**. Online workflows/loading/error/review/nav backed by hosted checks + local Playwright (not full hosted rerun). **FP-1.2/offline-SW not investigated.** Mobile WebKit available; no real device.

### Section 7 — security & reporting: compliant

Unique synthetic `B53B-*` fixtures; existing synthetic workspaces not modified (new synthetic owners; synthetic statements only); no secrets/unsanitized connection errors; `PANAM_GMAIL_VERIFICATION=locked`; deployment protection preserved; **temp verification credentials revoked**; exact expected-vs-actual recorded; **passed/failed/blocked/untested distinguished; unexecuted NOT marked passed.**

### DEFECT D-B53B-1 (failed; severity: MEDIUM; no broad rework started)

**Repro:** protected preview `POST /api/financial-imports/statements/source` (multipart valid PDF) then `POST /api/financial-imports/statements/unlock` `{id,accountId:null,ruleId:null,institution:null}` (no/with/wrong `password`).
**Expected:** `status=unlocked` (unencrypted); `password-required`; `incorrect-password`; `unlocked` + `unlockToken` for encrypted w/ correct synthetic password (as `backend/unlock-proofs.test.ts` + local `extractStatementPdf`).
**Actual:** `status=malformed` hosted for valid synthetic PDFs incl. repo `e2e/fixtures/panam-b31-q7k4m2.pdf` + `unlock-proofs` `encryptedPdf`, while **stored `source_bytes` are byte-identical** and **local `extractStatementPdf` on same bytes → `ok`**. **Root cause hypothesis (not confirmed):** Neon Function runtime `pdfjs-dist` extraction failure vs local Node; not `source` integrity (sha256 verified) / not origin / not auth.
**Impact:** section-3 hosted `unlock` + downstream remember/replace/reuse + statement `approve` not verifiable hosted; `unlockToken` absent → `POST .../passwords` → 400; `operation=delete` unreached in this run. **Does not affect auth/isolation/retention/duplicate/source** (passed). Local real-PG suites still green (not re-run). Not claiming hosted statement acceptance. Owner should confirm pdfjs behavior on Neon `nodejs24`.

### Manual owner actions remaining (not executed)

1. **Synthetic Google-linked synthetic owner** for section-2/3/4 (no live Gmail; `locked`); register synthetic Google test account + callbacks on stable preview (documented B1 §4); not used here.
2. **Confirm D-B53B-1** (Neon pdfjs `malformed`) then re-run hosted section-3.
3. **Synthetic cloud workspace + synthetic bank/creditCard account + category + confirmed draft** for hosted `approve` + reconciliation; synthetic staged `email_import_*` seeding (no hosted endpoint) for staged-email + shared-attachment + transaction-email checks.
4. **B5.3c** actual provider-level object-storage test + provider orphan cleanup; provider backup; scheduler; production quota; `repairOrphans`; 24h grace prod confirmation.
5. Revoke any owner-created temporary bypass secrets; confirm protection.

## B5.3b.1 — D-B53B-1 hosted PDF extraction runtime defect: RESOLVED (local + hosted)

**Confirmed root cause (sanitized Neon logs, no doc/password/secret):** `pdfjs-dist` `PDFWorker._setupFakeWorkerGlobal` `await import(GlobalWorkerOptions.workerSrc)`. `workerSrc` default `"./pdf.worker.mjs"`; bundled Neon Function runs the bundled function entry, and pdf.worker.mjs is **not packaged** → `Setting up fake worker failed: "Cannot find module '/opt/function/pdf.worker.mjs' imported from /opt/function/index.mjs"` → `getDocument` rejects → `extractStatementPdf` `catch` → `malformed`. **Not pdfjs-dist incompatibility; not source corruption (stored `source_bytes` byte-identical + sha256 verified); not auth/origin.** Temporarily instrumented sanitized `console.error` used to capture, then removed; keep a minimal **sanitized** `[pdf-extract]` log on `malformed`. `name==="PasswordException"` never logs contents/passwords.
**Smallest fix (no parser replacement, no new infra/paid/external service, no substantial change):** `backend/pdf-text.ts` `import { WorkerMessageHandler } from "pdfjs-dist legacy worker module"` + `(globalThis as PdfjsWorkerGlobal).pdfjsWorker ??= { WorkerMessageHandler }`. pdfjs `mainThreadWorkerMessageHandler` returns `globalThis.pdfjsWorker?.WorkerMessageHandler` **before** the dynamic `import(workerSrc)`, so no runtime worker file is needed; static import is bundled. No worker spawned; parsing stays in-process. `no any`. Shipped `backend/pdf-worker.d.ts` (`declare module …/pdf.worker.mjs`, pdfjs ships no types). Preserved: extraction/field provenance, password attempt limits, `PasswordException`→`password-required`/`incorrect-password`, `malformed`, unlock-proof, saved-password AES-GCM, owner isolation/RLS, source sha256 integrity, statement review/approval safeguards; no weakening; failed extraction NOT marked success.
**Files changed:** `backend/pdf-text.ts` (fix + sanitized diagnostic), `backend/pdf-text.test.ts` (regression), `backend/pdf-worker.d.ts` (types). **Migrations unchanged.** No frontend change (frontend deployment preserved). `PANAM_GMAIL_VERIFICATION=locked`.
**Regression test (root cause):** `backend/pdf-text.test.ts` asserts `globalThis.pdfjsWorker.WorkerMessageHandler` is a function (no runtime worker import) + synthetic unencrypted extraction + genuinely-malformed→`malformed`.
**Local targeted results:** TypeScript `tsc --noEmit` ✔; ESLint ✔; `npm run build` (cloud-unaffected static export) ✔; `backend/pdf-text.test.ts` ✔; `backend/statement-parsing.test.ts` ✔; `backend/statement-imports.test.ts` ✔; `backend/unlock-proofs.test.ts` (real disposable local PG `panam_b1_b41`, incl. encrypted synthetic + unlock-proof single-use/remember/replacement/deletion) **4/4** ✔. (`backend/statement-integration.test.ts` needs separate `PANAM_B42_TEST_URL` local PG; not required for this fix; not run hosted.) No full suite re-run.
**Narrowly-scoped hosted deployment (recovered B5.3a.2):** `neon deploy --config backend/neon-preview.ts --env .vercel/b3-locked.env --no-env-pull --project-id snowy-water-81475825`; **`panamb2` active_deployment_id `5` → instrumented `6/7` → final `8`, status completed**. No migration; no runtime credentials/vault keys changed; no production; no frontend redeploy.
**Hosted expected-vs-actual (actual hosted API on protected preview, same synthetic fixtures incl. `e2e/fixtures/panam-b31-q7k4m2.pdf` + synthetic `encryptedPdf`; no passwords/`unlockToken`/secrets printed):** valid unencrypted → `unlocked` (was `malformed`); encrypted no password → `password-required`; incorrect synthetic password → `incorrect-password`; correct synthetic password → `unlocked` + `canRemember=true` + `unlockToken` present (not printed); genuinely malformed (`%PDF-`+broken) → `malformed`. **D-B53B-1 resolved local + hosted.** Previously-blocked section-3 items (remember/replace/reuse/`approve`, `fieldProvenance`, exact balances, cross-device) are no longer blocked by `malformed`; downstream hosted `approve` still needs synthetic cloud workspace + account + category (not re-run; not claiming full B5.3b re-pass).
**Security preserved:** synthetic only; no doc/password/secret in logs; `unlockToken` not printed; protection `sso=all_except_custom_domains`, `protectionBypassCount=0`, unauth→302; temp verification credentials revoked; `PANAM_GMAIL_VERIFICATION=locked`; no production; no git push.
**Remaining limitations:** downstream hosted `approve` not re-run; actual provider-level storage (B5.3c); synthetic Google-linked owner; etc. unchanged.

## B5.3b.2b follow-up / deferred UX (documentation only; NOT implemented)

- **Cloud workspace initialization should be automatic for new users**; **local-only status should be explicit** in UI.
- **Existing local-data migration should retain explicit confirmation** (`/backup` Preview migration → "Confirm synthetic" → Upload; no silent re-create/publish/clear).
- **Context:** B5.3b.2b proved local-only + unpublished `panam.*` + `migration_runs=0` + not-enrolled `panam-cloud-<owner>` + `initialDigestKey` unset → silent absence of cloud sync; `CloudSyncStatus` returns null when `!isDownloadedWorkspace`. **No fix implemented.**

## B5.3b.2a (resumed) — workspace verification FAILED; seeding NOT executed

Confirmed owner `f288c378-a6cb-4045-8280-f69cd1b39aa4`; **committed cloud workspace now exists** (`panam.migration_runs` `initial_committed`, digest; `receipt` non-null; cloud copy opened; `migration_runs≥1`).
**BUT actual records do NOT match confirmed B5.3b.2a synthetic setup.** `panam.accounts`: `Bank` bank **1202300** + `Card` creditCard **23300** (not `B53B2 Bank` **75000** / `B53B2 Card` **25000**); **21 preset categories**, no `B53B2 Food`/`B53B2 Salary`; no `B53B2 Manual Expense` **25000**; `panam.transactions` = expense 23300 (card) + expense 11200 (bank) + adjustment 1213500 (bank). **Not `b53b2-*`.**
**Per "Stop if the workspace verification fails": no `scripts/seed-b53b2-synthetic.mjs` dry-run/seed; no `email_import_*`; no ledger/account/category mutation; no balance change; `b53b2a` not seeded; nothing retained for B5.3b.3; no schema change; no production; `PANAM_GMAIL_VERIFICATION=locked`; protection preserved.**
**Actual verified mappings (not renamed/replaced/duplicated; informational only):** bank `32ecf7c3-223b-4102-b7d5-8b1c87afae49`, card `4c07c989-4bb5-425e-81d8-f57019129247`, preset category `00a8a32e-f990-4df9-98ac-92e935183fb3`; migration receipt `4a1d872e-5ee9-42c4-b0e2-edcf55a324f0`.
**Remaining blocker:** confirmed B53B2 synthetic records not present for `f288c378…`.

## B5.3b.3 — Remaining Hosted Functional Acceptance (synthetic; `panamb2`=8; `dpl_Dv2j1AzPEHtKhWgpXor4e4S76vtT`)

**No code change; no new defect proven; no schema/prod/Gmail/vault/provider/push; no FP-1.2/investment.** `PANAM_GMAIL_VERIFICATION=locked`; protection `all_except_custom_domains`, `protectionBypassCount=0`.
**Prior defects resolved:** **D-B53B-1** (hosted pdfjs `malformed`→WorkerMessageHandler fix, `panamb2`=8, B5.3b.1 `cf27471`); **cloud-workspace not published/enrolled** (B5.3b.2b; now `migration_runs initial_committed`+`panam-cloud-<owner>`); **B53B2 names/openings superseded** (B5.3b.2c actual synthetic baseline).

### Previously deferred → now executable (not marked passed until evidence)

B5.3b §3 `saveExtraction`/`fieldProvenance`/`approve`, `approveLine`, §4 reconciliation, §3/§4 saved-password, §5 shared/approved retention — **no longer blocked by D-B53B-1**; **still require owner authenticated browser** (not fabricated).

### Passed (independently accessible + reused evidence)

baseline/ownership/isolation; staged `b53b2a` `12/12/2`+sha256+`target_id`; **source-level `approveLine` safeguards + dup + idempotency + specialized**; `reviewInput`; `emailDraft`; `commitWorkspaceCommand`; `reconcile` endpoint; `panam.statement_passwords` AES-GCM; `unlockToken` single-use; `confirmedUnlocked`; `unlock-proofs` **4/4**; hosted B5.3b.1 statement unlock; B2 hosted sync convergence + baseline preserved.

### Blocked / untested (owner browser; NOT passed)

`linkedSubject`+non-guest hosted `financialImport`; `reviews` `save|approve|ignore`; exact-paise + balances; statement `source/extract/decide`+`approve`; saved-password remember/reuse/replace/delete+replay hosted; `reconcile` execution + explicit link + ambiguous + stale; two-profile convergence; retention after approved; specialized hosted routing; shared-attachment. **One consolidated manual checklist** below (not per-action stops).

### Consolidated manual checklist (owner authenticated as `f288c378-a6cb-4045-8280-f69cd1b39aa4`, protected preview, synthetic only; no session tokens shared; `locked`; protection on)

**Send back:** page, action, fixture, UI result, `panam.transactions` +1/0, bank/card before→after (paise), `unlockToken` NOT shared, password NOT shared, `GET /api/financial-imports/reviews`, `/api/workspace`, `/api/sync/pull`, screenshots (no secrets).

1. `/financial-imports`, `/login`→synthetic Google. `GET /api/financial-imports/reviews`.
2. **Transaction emails** `b53b2-b53b2a-gmail-bank-debit|bank-credit|card-purchase|card-refund` (+`duplicate`,`ambiguous`,`overlap`,`card-payment`,`transfer`,`emi`): `fieldProvenance`, suggestions, correct account/category/amount, `approve` individual+bulk, repeat→no dup; balances. `duplicate`→11200 bank `0f371534`. specialized→matching workflow.
3. **Statements** `b53b2-b53b2a-gmail-stmt-bank|stmt-card` + attached PDF (+generated synthetic encrypted): `POST statements/source`,`unlock`,`save`,`decide`,`approve`; `fieldProvenance`; summary; discrepancy; corrected mapping; individual+bulk; dup/overlap; exact bank/card.
4. **Saved password** synthetic: `unlock`→`confirmedUnlocked` remember; list no secret; reload; auto reuse; replacement after unlock; `operation=delete`; deleted no longer auto; **consumed proof can't recreate**; cross-owner.
5. **Reconcile** `POST /api/financial-imports/reconcile`: `duplicate` vs `0f371534`; explicit link no dup; ambiguous; stale; discrepancy; refund; no silent adjustment; atomic; two-profile sync; independent balance calc; retry no dup.
6. **Retention** last synthetic `b53b2a`: individual `delete-source`; bounded bulk; approved+dedup retained; shared attachment until final ref; cross-owner denied; no provider.

### Remaining production blockers (not B5.3b.3 acceptance)

B5.3c provider-level object storage + provider orphan cleanup + provider backup; scheduler; production quota; `repairOrphans`; 24h grace prod; production deployment + auth; `repairOrphans` NOT implemented; no production.

### Expected vs actual + reconciliation

Expected calculated paise (not asserted executed) in acceptance checklist §B5.3b.3. **Actual now:** bank **1202300**, card **23300**, `panam.transactions`=3, `b53b2a` `12/12/2`, `statement_imports=0`, `statement_passwords=0`, `cross_owner_leak=0`.

### Local commit

`7561f8d` + this docs commit. No push.

## B5.3c — Actual Hosted Object Storage Verification (isolated `panam-private`; `panamb2`=8; no provider cleanup executed)

**No code change; no new defect proven; no schema/prod/push; no existing object deletion; no bucket-wide; no provider backup erase; no scheduler/quota; no FP-1.2/investment; `locked`; protection.** B5.3b.3 blocked/untested preserved; `b53b2a` retained. Reuse `backend/object-storage-lifecycle.ts`, `backend/import-retention.ts`, `Storage`, `neon.ts`, retention.

### Actual provider PASSED (not mocked; operator-level; own `b53c-*` namespace; cleaned `remaining=0`)

`panam-private` **private**; anonymous denied; `PutObject`/`GetObject`/`HeadObject`; byte length; **SHA256**; `ListObjectsV2`+pagination; `NextContinuationToken`; missing `NotFound`; `DeleteObject`; repeated delete safe; missing-after; not bucket-wide.

### Source-verified app-level (NOT hosted-executed as owner)

owner `${owner}/`; `withOwner`+RLS; `lockWorkspace`; `key.startsWith(owner+'/')` `denied-cross-owner`; `references` shared/cross-kind; `panam.objects`; `panam_b1_app`; `GetObjectCommand` presigned owner; `x-panam-workspace-owner`; `PANAM_PRIVATE_BUCKET=panam-private`.

### Lifecycle / cleanup safety source + reused local evidence; app-level hosted NOT executed

24h `OBJECT_GRACE_HOURS=24`; `OBJECT_PAGE_LIMIT=200`; `recent`; `pending`; `PROTECTED_PREFIXES`; `orphanReason`; `protectedReason`; `dryRun` default; `inventoryAndOrphans` `mutated=false`; `physicalDelete` recheck + commit-metadata-first + `DeleteObjectCommand` + `object-storage-error-retry` + missing safe + `protected`/`protected-recheck`; `runMaintenance`.
**`runMaintenance(dryRun:false)` NOT invoked (can't guarantee exclusively-created restriction; no app session).**

### Passed / blocked / deferred (not marking unexecuted passed)

PASSED: actual provider upload/retrieve/sha256/length/private/pagination/missing/repeated-delete + cleanup-own + operator-vs-app distinction + source safeguards + `panam.objects` counts.
BLOCKED: app-level `GET/POST retention/objects/*` hosted as owner; `runMaintenance` app; `physicalDelete(dryRun:false)` app; cross-owner app; shared/approved retention hosted.
DEFERRED: age-24h `recent`-vs-expired; active vs expired; eligible expired-unreferenced (no clock change; not fabricated); pending; provider-failure injection; interrupted retry actual; `provider-only` app; **`repairOrphans` NOT implemented.**

### Storage accounting

actual provider + `panam.objects`; `referencedLogicalBytes`/`physicalObjectBytes`; `providerBackupsNotMeasured`; no provider backup deletion claim; no production total-quota.

### Remaining synthetic objects / cleanup

my `b53c-*` cleaned `remaining=0`; no existing touched; `b53b2a` retained; no provider objects; no bucket-wide.

### Remaining production blockers

scheduler; quota; provider backup; `repairOrphans`; 24h grace prod; production deploy + auth; **`repairOrphans` NOT implemented**; no production.

### Local commit

`9ae1fa8` + this docs commit. No push.

## B5.4a — Storage Quotas & Resource Limits Planning (planning only; no implementation)

**No code/schema/infra change; no deploy; no scheduler; no provider deletion; no production; no push.** `docs/storage-quota-maintenance-plan.md`.
**Neon Free (verified current authoritative `neon.com/pricing` + Neon plans docs, 2026):** **1 GB Postgres/project + 20 GB total**, **5 GB object-storage/project**, **5 GB egress shared**, **100 CU-h**, `$0`, `panam-private` private; **writes past limits fail**; (0.5→1 GB Free change 2 Oct 2026; object separate).
**Current sanitized isolated usage:** ~13.7 MB Postgres; `panam.objects` 36/~2.4 KB; DB-bytea `email_import_attachments` ~1.3 KB; `statement_imports.source_bytes` ~3.5 KB; migrations `001`–`013`. **logical ≠ physical.**
**Existing limits preserved + inventoried:** PDF `maxPdfBytes=4MiB`; `numPages≤250`; artwork `400_000`; `email_import_attachments 1..4194304`; `WORKSPACE_LIMIT=4MiB`; `MIGRATION_MAX_BYTES=24MiB`+`MIGRATION_CHUNK_BYTES=512KiB`+sha256; `readBoundedBody/readBoundedJson 413`; `approve 100`/`ignore 2000`; `rateLimit` (`guest 100`,`google 100`,`consent 12`,`guest-issue 5`,`gmail-check 12`); `OBJECT_GRACE_HOURS=24`,`OBJECT_PAGE_LIMIT=200`; `statement_passwords AES-GCM`+`unlock_proofs`; `one_active_email_run`; `lockWorkspace`.
**`email_import_attachments` + `statement_imports.source_bytes` + `investment_imports` + `migration_chunks` are Postgres bytea; `panam.objects`+`panam-private` separate object storage.**
**Proposed** `PDF 4MiB`, `artwork 400KB`, per-owner source `soft256MiB/hard1GiB`, artwork `32/128MiB`, `pending 64MiB/50`, `1 active run`, bounded Fetch Everything, `migration 24MiB/512KiB`, global `warn/critical/fail`, **ledger NOT auto-deleted; no adjustment; no silent.**
**Maintenance** existing `runMaintenance` dry-run + `physicalDelete`,24h grace, abandoned `pending`,`unlock_proofs.expires`, unreferenced, `object-storage-error-retry`, provider-only `inventoryAndOrphans`, bounded `200`, owner isolation + `x-panam-workspace-owner` + `lockWorkspace`, **authenticated owner; no bucket-wide; no provider backup claim; `repairOrphans` NOT implemented; no scheduler; no provider delete.** Smallest viable daily authenticated external trigger proposal.
**Remaining production blockers:** per-owner totals not enforced; production quota; scheduler; provider backup; `repairOrphans`; 24h grace prod; production; owner decisions; `repairOrphans`.
**Local commit** below. No push.

## B5.4b — Per-Owner Storage Quota Enforcement (implemented; no schema change)

**1 GiB per-owner source hard REJECTED** (source bytes consume PostgreSQL; ~1 GB project DB). **Revised provisional:** PDF `maxPdfBytes=4MiB`, artwork `400_000`, **source 50MiB soft/100MiB hard**, **artwork 16/32MiB**, **temp 32MiB**, 1 concurrent run, `migration 24MiB`, `512KiB`, grace `24h`. centralized configurable `backend/storage-quota.ts`. **Per-owner ≠ project-wide.**
**Implemented `evaluateQuota`/`ownerStorageUsage`/`assertStorageQuota`** + hooks `statement-imports source` + `backend/sync.ts` artwork. actual persisted bytes; no double-count shared physical; separate copies; `panam.objects`,`panam.source_documents`,`statement_imports`,`investment_imports`,`email_import_attachments`,`migration_chunks`,`pending`; `lockWorkspace`; net-delta replacement; pending/interrupted/failed no leak; `source_deleted_at`/`delete-source`/`retention` recover; **ledger not counted/trimmed; ordinary ledger not blocked; reads/export/sync/delete allowed; no auto-delete; sanitized `413`.** No schema; no parallel accounting; no `repairOrphans`.
**No reliable full atomic reservation requiring new schema; not claiming it.** `email_import_attachments`/migration/recovery/`panam.objects`-source other not all separately hooked; per-owner not project-wide.
**Tests `backend/storage-quota.test.ts` 7** + `statement-imports`+`object-storage-lifecycle`+`sync` targeted; `tsc`+`eslint`+`npm run build`. **No deploy/schema/prod/push.** `docs/storage-quota-maintenance-plan.md` §B5.4b.

## B5.4b.1 — Complete Storage Quota Enforcement Coverage

Added `workspace` artwork, investment source, migration chunk hooks + `email_import_messages.body`. `GET retention/objects/quota`. quota UI. **No schema.**
**NOT separately hooked / exempt / risks:** provider `PutObject` before `panam.objects` INSERT (no cross-provider atomic; `object-storage-error-retry`+orphan+`pending`; no `repairOrphans`); `migration_uploads.start`,`email_import_*` ingestion not separately `assertStorageQuota`-hooked; `PROTECTED_PREFIXES` recovery/migration NOT deleted + counted; `panam.objects pending`; per-owner not project-wide. **Persistent reservation / cross-provider atomic would need schema + approval → not added.** Gmail `locked`. no investment feature.
**Real PG `storage-quota-integration` 4** + targeted; `retention-quota`; `tsc`+`eslint`+`npm run build`. coverage matrix `docs/storage-quota-maintenance-plan.md` §B5.4b.1.

## B5.4c — Bounded Scheduled Maintenance Infrastructure (`backend/maintenance.ts`; not scheduled; no schema)

**`runBoundedMaintenance`.** reuse `objectStorageLifecycle`,`retention`,`staged-migration`,`unlock_proofs`,`lockWorkspace`,`withOwner`,`physicalDelete`,`inventoryAndOrphans`,`OBJECT_GRACE_HOURS=24`,`OBJECT_PAGE_LIMIT`,`PROTECTED_PREFIXES`,`object-storage-error-retry`. no parallel; no schema.
**Scope** expired unlock proofs; abandoned `migration_uploads`(7d)+`migration_chunks`; unreferenced temp; eligible orphans; previously-failed provider deletions. **Never** delete ledger/accounts/categories/active docs/email/`statement_passwords`/referenced artwork/recovery/sync/tombstones/active+resumable/`PROTECTED`. **24h grace.**
**dry-run DEFAULT; explicit `allowDestructive` + `maintenanceAuthorized(PANAM_MAINTENANCE_SECRET)`; no public unauth; no new endpoint; `pg_try_advisory_lock`; `lockWorkspace`; recheck; bounded; paginated; owner; repeatable; sanitized; no frontend creds.**
**Provider-after-metadata `object-storage-error-retry`+provider-only+retry; NOT cross-provider atomic; no persistent deletion journal/schema; `repairOrphans` NOT.**
**`backend/maintenance.test.ts` 3** PG+mock; `tsc`+`eslint`+`npm run build`.
**Remaining before activation:** scheduler; `PANAM_MAINTENANCE_SECRET`; monitoring; persistent deletion journal; `repairOrphans`; provider backup; prod; grace; no scheduler activated. docs §B5.4c.

## SI1 — Local security and financial integrity integration

**Local merge:** financial baseline `6c484e7` + security baseline `6131fa4`; two conflicts were resolved by preserving FIR10.1 session-expiry assertions and security recovery-code checks, and combining FIR document-review/reconciliation imports with S3 credential-envelope imports. Both input histories remain ancestors; S1.2 `6160bf1` remains ancestor. Migrations `001`–`015` are present and ordered; the functional checklist total remains **424**. FR3 documentation-reference corrections are present; active-doc reference check passes (28 documents).

**SI1.1 verification:** Fresh trust-auth PostgreSQL cluster bound to `127.0.0.1:55447`; fresh `panam_b1_b41` migration applied **001–015** successfully. The backend suite ran serially against that disposable DB: **111 passed, 6 hosted-only skipped** across 17 passed / 5 skipped files, excluding the isolated inventory-sensitive vault test; vault rotation separately passed **1/1** after clearing only synthetic credential rows. Recovery/session tests passed **8/8**; statement, unlock, FIR7 reconciliation, FIR9 retention, containment and Gmail restriction focused tests passed **72/72**. The first parallel backend run exposed three test issues: stale DB cross-test data, the session test comparing request-specific `expiresAt` values, and vault inventory sharing. The B1 assertions now compare owner/guest identity and require a live expiry; isolation resolves vault inventory. Frontend/domain coverage remains **506/506**, branch coverage **80.18%** (80% threshold unchanged). Typecheck and lint pass.

Webpack production export succeeded on Node 24.15.0 and generated the expected **64 prerendered pages**. `out/` contains 61 `index.html` files because three generated routes are static assets (icons/manifest). The explicit scanner passed on the freshly built export: **2,623 files** scanned. A legitimate bundled chunk exceeded the scanner’s former 5 MiB limit, so the fail-closed per-file ceiling was raised to 25 MiB; larger files still fail the scan. Tracked/staged scans and scanner regressions pass. Active documentation reference check passes (28 documents). Hosted-dependent tests remain skipped and unverified.

**Security scope:** S2 containment and Gmail fetch restrictions remain unchanged. S3 rotation is a local operator tool for synthetic credentials only. No actual or hosted credential rotation, Google OAuth revocation, hosted database access, Gmail access, or deployment was performed. The seven S6 documentation reference failures were resolved by the merged FR3 corrections; current reference check is clean.

**Remaining:** local backend modules with non-PostgreSQL external providers remain covered by mocks or skips; hosted integration acceptance is unverified. Scanner heuristics may miss unknown credential formats; scanner output is not a guarantee of no secrets. Hosted migration, hosted credential rotation, actual Google token revocation when required, and hosted-dependent acceptance remain unverified.

## CL1 — login-first cloud architecture plan (2026-12-11, documentation-only)

- **Plan committed on `cloud-cl1-architecture` (base `9e5865c`, S1.2 `6160bf1` ancestor):**
  [docs/15-login-first-cloud-architecture.md](15-login-first-cloud-architecture.md). No production code, schema,
  hosted service, credential, deployment, or push; the 424-entry functional checklist is unchanged.
- **Recorded:** current first-launch/onboarding (`src/app/login/page.tsx`, `src/state/app-init.tsx`,
  `src/components/layout/app-shell.tsx`), cloud Google/guest entry and recovery (`src/components/google/cloud-login.tsx`,
  `backend/auth.ts`, `backend/index.ts`), session/offline restrictions (`src/lib/cloud-session.ts`,
  `src/state/cloud-workspace.tsx`), workspace provisioning/publication/hydration (`backend/workspace.ts`,
  `backend/staged-migration.ts`, `src/data/repositories/cloud-workspace.ts`, `src/components/backup/cloud-workspace-panel.tsx`),
  outbox/sync (`src/data/repositories/sync-outbox.ts`, `src/data/repositories/workspace-sync.ts`,
  `src/state/use-workspace-sync.ts`, `backend/sync.ts`), logout/switching, preference sync scope, and backup disposition.
- **Open product decisions requiring owner approval (D-CL-01…09, none implemented):** first-launch offline behaviour;
  guest vs Google entry; existing local workspace migration (explicit confirm, never auto-publish); cloud+local
  coexistence (reviewable conflict, never silent merge); sign-out retention; account switching; guest recovery
  presentation; preference sync scope; manual backup responsibilities. See plan §4.
- **CL1–CL12 sequence** (plan §5): CL1 plan → CL2 ratify decisions → CL3 new-device auto-hydration → CL4 login-first
  gating → CL5 existing-local-user migration offer → CL6 coexistence conflict UX → CL7 session/offline window policy →
  CL8 sign-out/account-switch → CL9 guest recovery + Google linking UI → CL10 preference sync scope → CL11 sync edges
  - verification → CL12 hosted acceptance/cutover gates. Existing verified CR/FIR/B functionality is reused, not rebuilt.
- **Blockers carried forward unchanged:** hosted verification blocked (CR6); S1.2 hosted containment unproven and key
  retirement open (`80c1e80` not an ancestor of `main`); Gmail locked; D-11 Google verification open; FP-1.2 incomplete;
  no authoritative Neon cutover claimed.

## CL3.1 — automatic workspace hydration

- **Verified locally:** returning-device download, installed-cache reuse, confirmed-empty bootstrap, retry after
  interruption and legacy-workspace preservation passed the focused Chromium and mobile WebKit verification on
  disposable loopback PostgreSQL. The focused frontend suite also covers 409 recovery, owner/schema/digest
  validation, local writes during bootstrap, cancellation/expiry and offline authorization. The full frontend
  suite passed 566 tests across 80 files. [CL3.1 verification record](10-implementation-roadmap.md#cl31--automatic-workspace-hydration)
- **Remaining verification:** the focused run blocked service workers. FR6.2 parallel browser instability and the
  broader cloud/offline browser matrix remain open. Older opt-in cloud browser fixtures that expect a fresh
  owner to enter manual claim still need local-workspace fixtures or updated startup expectations.
- **Remaining product scope at CL3.1:** CL4 routing, CL5 migration offer, CL6 coexistence selection and CL7
  offline policy. The CL4 result is recorded below. Hosted acceptance and authoritative cutover remain CL12 work.

## CL4 — login-first application gating

- **Verified locally:** protected direct navigation, refresh during session checks and hydration, mocked Google
  sign-in, disposable PostgreSQL guest sign-in, clean returning-session routing, expiry, cross-tab sign-out
  and the default local path passed on Chromium and mobile WebKit.
  [CL4 verification record](10-implementation-roadmap.md#cl4--login-first-application-gating)
- **Browser limits:** service-worker verification covered authorized and expired offline reloads within a
  running browser process. The broader cold-restart, worker-upgrade and parallel matrix remains open under
  FR6.2 and FP-1.2. An initial mobile WebKit trial reported interrupted static navigation requests. The
  final run passed the same error and content-gating assertions after removing sign-in fallback prefetching
  and checking expired authorization in a separate tab.
- **Remaining acceptance:** Google was mocked and guest data was synthetic. Hosted acceptance and
  authoritative cutover remain open for CL12. Migration offers, coexistence selection and offline policy
  changes remain in their scheduled milestones.

## CL5 — explicit local workspace migration

- **Verified locally:** the migration offer distinguishes portable records from an empty or preset-only
  workspace. Tests cover stale reviews, concurrent publication, interrupted uploads, invalid receipts,
  cancellation, session loss and pending sync state. Chromium and mobile WebKit verified both copies after
  a lost publication acknowledgement on disposable PostgreSQL. No second publication or duplicate financial
  effects occurred. [CL5 verification record](10-implementation-roadmap.md#cl5--explicit-local-workspace-migration)
- **Portable scope:** the existing staged contract accepts up to 24 MiB. Device credentials, bindings and
  sync metadata stay local, and derived events are rebuilt. Unresolved local commands or conflicts block
  migration. Files held only by an integration are outside the portable snapshot. Canceled uploads can leave
  chunks eligible for an authorized retry or existing staged-upload cleanup.
- **Remaining verification:** Turbopack's local worker port failed even outside the sandbox. The migration
  scenario ran on a fresh Webpack export with service workers blocked. The seven hosted-only backend cases
  remain gated. Hosted acceptance and expanded coexistence review remain scheduled separately.

## CL6 — safe workspace conflict resolution

- A failed or inconsistent cloud lookup leaves workspace choice gated. Retry when the session and
  connection are available. The CL5 publication path remains a separate, explicit operation.
- Cloud summaries describe the verified server revision. Pending device edits can make an installed
  cloud replica differ from that summary. Choosing it preserves those commands and conflicts for the
  existing sync review. Normal sync handles revisions accepted after the final server read.
- An interrupted selection may leave a verified, unopened cache. The original ledger and the server
  history are preserved. An existing cache with a mismatched workspace identity requires resolution
  outside this flow and is retained.
- The focused browser run used a synthetic guest session and blocked service workers. Hosted acceptance,
  offline policy changes and account-switching UX remain in their existing milestones.

## CL7.1 — offline authorization and revalidation

- Deterministic gate tests reproduced CL7.0's delayed owner-A mount on both focus and online. The gate now
  coalesces revalidation and discards superseded authorization before mounting. It checks again when opening
  an installed cloud cache online. A mismatch without a queued event leaves the workspace locked until retry.
- The local marker gates app access and is mutable within the browser profile. Hidden tabs can throttle the
  expiry timer. Returning to the app revalidates, and the server checks every protected request. The AL1 candidate
  adds app lock as a local UI boundary. Financial encryption at rest remains deferred under G-27.
- CR3 forced server-row expiry while the browser's session cookie was still present. A direct guest sign-in
  returned 204 and the following session check failed in both engines. The passing fixture explicitly signs out
  the expired session before creating a fresh guest and recovering the same owner. Natural seven-day browser
  cookie expiry and that early-expiry sign-in edge remain outside this checkpoint's verification and recovery scope.
- CL11 still owns broader stale-intent and synchronization verification. Physical iOS Safari, installed PWA,
  abrupt termination, the broader parallel matrix and hosted acceptance remain open under FP-1.2, FR6.2 and
  CL12. [CL7.1 verification record](10-implementation-roadmap.md#cl71--offline-authorization-and-revalidation)

## CL8 — logout, account switching and session recovery

- CL8 reproduced the stale-cookie signup response on local PostgreSQL after forced server expiry and after
  guest recovery revoked the old session on a second device. Guest signup now rejects a stale cookie.
  The login screen clears the previous session after the user chooses an authentication method. An existing
  guest workspace still requires its recovery code. Natural browser-cookie expiry was not separately timed.
- Offline logout locks access locally. The login screen reports unconfirmed server sign-out and offers a retry
  once connected. The browser must retain its site data to preserve the local lock across restarts. Cross-tab
  notification uses browser storage events. If storage writes are blocked, other tabs recheck on focus or
  navigation. Work already accepted by the server before logout can still commit and is reconciled through
  same-owner replay.
- When a CL6 review detects an installed cache for a different workspace identity, refresh can resolve stale
  review data but cannot reconcile a persistent identity mismatch. The bound original may still be used or
  exported through CL6, and an independent device profile can access the verified cloud workspace. Neither
  action reconciles the preserved cache or its pending work. In-place recovery needs a product decision and
  is deferred. CL11 broader synchronization verification remains separate.
- Physical iOS Safari, installed PWA and hosted acceptance remain open. Synthetic callback fixtures do not
  exercise live Google OAuth.

## CL9 — guest recovery and Google account linking

- Issuance can commit even if its response is lost. The server keeps only a keyed digest, so the browser cannot
  retrieve that plaintext. An active guest can issue another code. After redemption, keep the same browser tab.
  It can reload, verify the newly bound session and reopen the original workspace to issue a new code. If
  redemption committed and the response and usable session were both lost, the used code cannot recover
  the workspace. A previously saved portable financial backup is the remaining recovery path for the data.
  The same limitation applies when a guest loses access and their active recovery code.
- Google linking requires reauthentication with the chosen Google account after the guest upgrade commits.
  The previous guest sessions and recovery code are invalidated at commit. A user who loses access to that
  Google identity must use Google's account recovery or a previously saved financial backup.
- Local Google verification uses synthetic OpenID Connect responses. Live Google, hosted containment, hosted
  recovery-key and vault-key remediation, and physical iOS verification remain open. See [S1.2](#s12--reversible-backend-containment--unresolved-key-retirement).

## FI2.3.2 — independent Gmail content and attachment classification

- Staged message content and each staged attachment are classified deterministically from already-staged
  evidence only (existing transaction extraction, statement parser and investment extractor; no AI, no
  external service, no Gmail call). A password-protected attachment stays `protected` and never claims a
  statement/investment type; unlock still flows through the existing vault + proof flow after the attachment
  is staged into a review source. A readable document that shows both investment candidates and statement
  facts reports `alsoStatementLike` so ambiguity stays visible and reviewable in both flows.
- Classification is computed on request and intentionally not persisted: `email_import_messages` /
  `email_import_attachments` have no classification column and migration 018 is M2-owned. Re-parsing readable
  attachments (bounded: ≤8 attachments × ≤4 MiB per message) on each classification request is accepted for
  this milestone; a persisted classification cache is a future optimization requiring an M2-coordinated
  schema slot, not a correctness gap.
- Statement review from Gmail staging still requires a statement-kind rule association for the message
  (existing accepted gate); investment review accepts any owned staged attachment (existing behavior).
  Classification reports eligibility per item and creates no review records, ledger transactions, balance
  changes, statement approvals, investment quantity changes or acquisition lots.

## INT2 — accepted M2 + FI2.3.2 integration (local)

- Integration combined the locally accepted M2 (`edb1787`) and FI2.3.2 (`6a04b60`) branches onto baseline
  `251559f` with disjoint file sets; no conflicts, no contract redesign. Migration `018` remains M2-owned.
- Existing FI2 review-kind restrictions still apply and must be addressed in FI2.4: statement review from
  Gmail staging requires a statement-kind rule association, while investment review accepts any owned staged
  attachment; classification reports this eligibility rather than changing it.
- Classification remains computed on demand and bounded per message (≤8 attachments × ≤4 MiB); a persistent
  classification cache is deferred until justified. Protected and ambiguous documents keep using the
  existing review flows.
- `scripts/check-docs-references.mjs` no longer lets stale untracked embedded checkouts (hidden
  directories, e.g. `.vercel/*`, and the known embedded integration worktree) satisfy active-doc
  references; git-ignored `out/` build outputs remain valid historical evidence references. Stale
  `drive-backup-panel.tsx` path citations in `docs/10-implementation-roadmap.md` and
  `docs/18-cl10-preferences-backup-inventory.md` now use explicit historical-removal notation.

## FI2.7 — persistent confirmed payment-method mappings

- Owner-confirmed payment-method → Panam account mappings are stored under the distinct
  `paymentMappings` settings key, reusing the FI2.6 `makeMappingsRepository` infrastructure
  (validation, confirmation, correction, removal, `targetIsUnambiguous`). Statement-source
  identity (`accountMappings`, FI2.6) and transaction payment identity (`paymentMappings`,
  FI2.7) are never conflated.
- Supported reliable payment identity evidence: normalised institution + instrument type
  (`bank` | `creditCard`) + masked last-four digits. Full account/card numbers are never stored.
- Unsupported or ambiguous evidence: sender, merchant, amount, transaction date, generic payment
  labels (UPI/debit-card/wallet terminology alone), and institution-only or last-four-only
  evidence. These may support a suggestion but never create a reusable mapping.
- Limitation: Gmail-staged transaction extraction provides a reliable institution only when the
  sender matches a known statement parser (`parser` is `hdfc`/`icici`/`sbi`, not `"general"`) together
  with instrument type (`bank` | `creditCard`) + masked last-four digits. When that evidence is present,
  a mapping key can be derived from extraction alone and automatic preselection of an unambiguous
  remembered target is available in FI2.7. When extraction reports `"general"`, a `"card"`-kind
  identifier, or no usable identifier, source identity is insufficient and explicit account selection is
  required (no misleading mapping is saved). A mapping can always be explicitly confirmed during
  Gmail-staged transaction review when a compatible bank/credit-card account with masked digits is
  selected. Local-only workflows do not require Google login.
- Migration `024_settings_payment_mappings.sql` adds `payment_mappings jsonb` to `panam.settings`.
  Migrations `001`–`022` are unchanged; `023` remains reserved for M5. No separate mapping table or
  API is created.
- Backend validation at workspace publication and commit-command boundaries validates structure,
  duplicate IDs, conflicting source keys, supported identity type, compatible target account type,
  target existence and target ownership for both `accountMappings` and `paymentMappings`.
- Mapping operations produce no ledger transactions, balance changes, investment changes or
  financial events. Remembered mappings never authorize financial posting.
- Legacy V1 backup format is unaltered; `paymentMappings` is a v2-only owner settings group and is
  not carried by V1 (documented legacy backup limitation).

## M7 — investment transfer scope

- Manual transfers require a shared, valid ISIN and distinct holdings in one workspace. Positions
  with incomplete acquisition quantities can receive units. Outgoing FIFO and remaining-position
  totals require complete acquisition quantities. An eligible confirmed valuation strictly after the
  change in units is required for a current valuation on a confirmed remaining position.
- Confirmed unit movements are append-only and must follow the latest recorded sale or transfer date
  on both holdings. Backdated corrections that would reorder confirmed movements require a future
  correction workflow.
- The M6 distribution command now materializes the dividend-reinvestment acquisition lot
  (`reinvestmentFrom`) from the dividend net in the same atomic unit of work as the distribution
  evidence, so M7 transfers can carry the acquisition chronology and basis across holdings. M7
  preserves the provenance and basis of reinvestment lots. Pre-existing historical distributions
  that carry reinvestment metadata but no materialized lot remain insufficient evidence of available
  units and are not silently retrofitted; they require explicit review before being treated as
  confirmed acquisition.
- Hosted acceptance remains subject to the existing deployment gates. M8 and M9 remain pending.
- The canonical Turbopack static export remains unverified for M7. Its PostCSS worker port
  received `EPERM` during both standard and elevated runs. The Webpack diagnostic static export passed.

## M9 — investment-inclusive net worth (integrated locally, main not advanced)

- **Account-based net worth is unchanged.** `netWorthBreakdown` (bank + cash + wallet − card debt)
  remains the canonical D-08 net worth. No existing account balance, transaction, or aggregation
  behavior was modified.
- **Investment-inclusive net worth is separate.** `investmentInclusiveNetWorth` adds reliable
  confirmed market value for holdings without a linked account. Holdings linked to an account are
  reported as uncertain — the account balance may already include the holding's value, and this
  cannot be reliably determined from the data model. Their value is never silently added or subtracted.
- **Uncertainty, not fabrication.** Unknown cost basis does not invalidate a confirmed market value.
  Legacy snapshots without a confirmed date are uncertain, not reliable. Missing valuation evidence
  is not represented as zero asset value. Future-dated confirmed valuations are excluded until eligible.
  Unresolved same-date valuation conflicts (MD15) are reported as conflicting.
- **No double counting.** Reinvestment lots count exactly once (M6). Disposal proceeds go to the linked
  account (already in account-based) and remaining holding value is added only once. Transfers conserve
  value (MD07). Realized/unrealized gains are not added to market value. Disposals predating a
  valuation make that valuation ineligible for current value.
- **No migration required.** Migration 028 remains reserved for M9 if a future overlap-tracking field
  is added; Migration 029 remains reserved for FI2.11. Migrations 001–027 unchanged.
- **V2/V1 compatibility:** V2 strict schema accepts new optional fields; V1 loose preserves unknown
  fields. Fresh V2 restore produces equivalent account-based and investment-inclusive values.
- **Remaining restrictions:** No live prices, no XIRR/TWR, no corporate actions, no configurable
  accounting conventions, no new dashboard or settings page. Hosted verification and release remain
  gated by S1.2/CR6 and the AL1 deployment hold. This is **not** a production-readiness claim.

## FI2.12 — statement balance reconciliation (known limitations)

- **Statement arithmetic vs ledger reconciliation:** Statement arithmetic (opening + credits − debits
  = closing) is reconciled independently per account section. Statement-to-ledger reconciliation
  compares the section's reported closing balance against the historical ledger balance reconstructed
  at the statement period end. A statement can arithmetically balance while still containing unposted
  or incorrectly matched ledger movements; the ledger reconciliation status reflects this.
- **Missing evidence:** Missing opening balance, closing balance, confirmed account, or statement
  period end produces an `incomplete` result — never zero or a successful reconciliation. If the
  historical ledger balance cannot be reconstructed (no confirmed account, no period end), the
  limitation is explicitly reported rather than compared against the current balance.
- **No automatic resolution:** Discrepancies are never auto-resolved. No balancing transactions are
  created, no account balances are adjusted, no unmatched transactions are deleted, no amounts or
  directions are changed, and unexplained differences are never marked reconciled. Corrections flow
  through existing authorized workflows (transaction review, explicit duplicate linking, separate
  posting).
- **No new migration:** Migration 030 remains reserved and unused. Migration 028 remains reserved and
  unused. Reconciliation results are derived; no new persisted review state.
- **V2/V1 compatibility:** Reconciliation is entirely derived from statement extraction evidence and
  ledger transactions. If raw statement or operational review evidence is absent from a restored
  backup, reconciliation is incomplete/unavailable rather than fabricated. No raw PDFs, credentials,
  or operational sync history are added to portable backups.
- **Historical period vs current balance:** A historical statement's closing balance is compared
  against the ledger as it stood at the statement period end, never against the current account
  balance. These can legitimately differ.
- **FI2.13.1 implemented:** Unified Sources/Review foundation for Financial Imports is complete on
  branch `fi2-unified-import-experience` (commit `78c14ca`). `/email/` is the single Sources +
  Review hub: sender-only Gmail rules + Fetch Everything (cloud, when session exists) and manual
  multi-PDF upload (local, always), feeding transaction/statement/demat review. Local candidates are
  never silently transferred to an authenticated workspace; that bridge is FI2.13.2.
- **FI2.13.2 implemented — offline/authenticated bridge:** Complete on branch
  `fi2-unified-import-experience` (foundation `78c14ca`, documentation `8b6ec5a`, bridge `1b2a0be`). An explicit
  "Submit to authenticated review" action on each ready local PDF document uploads
  the original PDF bytes to the existing authenticated source endpoint
  (`POST /api/financial-imports/statements/source`), which establishes original-byte
  identity (SHA-256 of uploaded bytes), dedups identical documents, creates or reuses
  an authenticated statement review, and never posts a financial transaction. Requires
  an authenticated workspace (owner validated server-side from the session, never from
  a client-supplied identifier); never runs on sign-in alone; transfers no passwords,
  vault credentials, or unrelated local financial data. Local-only import behavior is
  preserved when not signed in.
  - **Actual bridge behavior (verified by audit):** the bridge re-uploads the original
    `File` bytes for independent server extraction. It does NOT transfer local extracted
    candidates, does NOT preserve local candidate corrections, and does NOT link the
    authenticated review back to local IndexedDB candidates. The original `File` must
    remain available; after reload the `File` object is gone and explicit reselection is
    required. Server-computed SHA-256 and explicit user consent (button click) are preserved.
  - Bridge transport: `StatementImportScreen` submits `multipart/form-data` with the
    original `File` to `POST /api/financial-imports/statements/source`, including the
    `X-Panam-Workspace-Owner` header. The endpoint validates the owner via
    `currentOwner(authDb, session)` and `withOwner`, so a client-supplied owner is
    never trusted.
  - Owner/source identity: original-byte SHA-256 is computed server-side from the
    uploaded bytes; identical bytes under different filenames reuse the existing
    review (`duplicate: true`); distinct documents remain independently reviewable;
    source section membership (`sectionId` + `AccountSection`) is preserved by the
    existing statement review flow; unattributed rows remain unresolved; forged
    source/section/row/account references are rejected by `requireLegacyStatement`,
    `requireStatementAccount`, and RLS; cross-owner references cannot access or mutate
    another workspace (`withOwner` + `X-Panam-Workspace-Owner` header check).
  - Persistence and retry safety (source creation only): submission reuses the existing
    idempotent `statement_imports` source endpoint (SHA-256 dedup means exact-byte retries
    return the existing review id, no duplicate review). Lost acknowledgement is safe
    because re-submission of identical bytes returns the existing review. Concurrent
    identical submissions are safe (dedup by content digest). Partial failure leaves no
    misleading approval state because the bridge never posts transactions—approval happens
    only through the existing explicit authenticated review flow. Reload restores the
    correct authenticated review via `GET /api/financial-imports/statements`. Account
    switching or sign-out cannot resume submission under a different owner (session
    validated per request). Local submission state is stored separately from authenticated
    review state; local candidates are not marked financially approved merely because
    review creation succeeds; local source evidence is never deleted automatically.
  - **FI2.13-SAFETY posting authority:** Downloaded owner workspaces keep browser statement
    drafts for offline review. New statement approvals use PostgreSQL. The IndexedDB approval
    repository rejects cloud statement candidates, and generic transaction entry does not prefill
    those drafts. Standalone local workspaces keep the existing local approval path. A signed-in
    user who opens a preserved local workspace must switch to the downloaded cloud workspace
    before submitting or approving there. The bridge UI remains available to linked Google owners.
  - **Legacy approvals and synchronization:** The owner-scoped PostgreSQL workspace lock covers
    both approval and sync. An earlier statement approval can synchronize before the owner's first
    authenticated financial import. After an authenticated import, unacknowledged legacy statement
    approvals require explicit sync review, even at the current revision. The full pending command
    stays visible, can be parked, and is archived when the owner keeps the cloud version.
    Identical acknowledged commands still replay their original receipts. A synchronized local
    posting is eligible for explicit linking. The original-byte digest and the legacy extracted-text
    fingerprint can suggest earlier transactions even after a review correction. Linking still
    requires an eligible ledger match and an explicit decision.
  - **Remaining cross-device limit:** An authenticated approval can proceed while another offline
    device holds an older, untransmitted approval. PostgreSQL cannot observe that pending intent
    until the device reconnects. The sync boundary prevents its second authoritative posting and
    leaves the intent for the owner's review. A transaction created as an ordinary manual entry
    in an older client has no statement provenance to enforce this rule. Separately maintained
    local-only ledgers are independent. No cross-device cutover acceptance is claimed for these cases.
  - Authenticated candidate editing: reuse of the existing authenticated statement
    review surface supports amount, date, description, type, account, category, and payment-method
    corrections for single-account reviews. Multi-account sections retain verified amount, date
    and description and support target account, type, category and payment method. Source references
    and extracted evidence stay unchanged. Matching decisions are versioned and booked rows remain locked.
  - Existing financial review integration: transferred documents route into the
    existing authenticated `StatementReviews` surface. Reuses account/payment-method
    mappings, multi-account section membership, explicit duplicate linking, explicit
    separate posting, atomic approval, partial approval, independent section completion,
    FI2.12 balance agreement, and missing-evidence states. `balanceAgreed` does not
    imply full row-level reconciliation. No balancing transactions.
  - UI: from the downloaded cloud workspace, the bridge shows per-document submission status and
    refreshes that owner's statement reviews after success. The original file stays available in
    the browser session for retry. Reload requires explicit file reselection.
  - Synchronization and backup: existing sync.pull/sync.push and V2 restore preserve
    approved financial effects and portable evidence relationships. V2 restores the relationships
    and ledger effects. Operational review restoration is unsupported. Portable backups exclude raw
    PDFs, passwords, credentials, and operational synchronization history. V1 export retains its
    evidence-loss safeguard.
  - Remaining limitations: hosted deployment remains blocked (AL1 guard). Full
    row-level ledger reconciliation remains unsupported. Offline-to-authenticated
    submission requires the original file and explicit consent. The server uses its own text
    extraction, which can differ from browser OCR. Protected files may require a separate unlock
    in authenticated review. Advanced demat expansion remains deferred.

## FI2.15 — unified financial import history and progress (implemented)

- **Implemented:** Unified import-history surface inside Financial Imports
  (`src/components/email/import-history-panel.tsx`), wired into `src/components/email/financial-imports.tsx`
  alongside Sources, Review and Passwords navigation. Local manual-PDF sessions are exposed via a new
  `onSessionsChange` callback on `StatementImportScreen` (`DocumentSession` type exported).
- **Scope:** Observational history only. No new import engine, processing queue, speculative history
  subsystem, alternative posting path, or new migration (migrations 001–027 and 029 unchanged; 028
  and 030 unused). All 1082 frontend/domain tests pass across 113 files; coverage thresholds
  unchanged; canonical static export produces 143 precache entries; AL1 hosted-build refusal intact.
- **States reused:** Gmail `runStatus` (pending/retry/rate_limited/reauthorize/stopped/complete),
  `STATEMENT_STATUS_LABEL` (source-added/password-required/unlocked/malformed/needs-review/
  incomplete-extraction/partially-reviewed/review-complete/ignored/approved/source-removed),
  `importReviewProgress`, and local `DocumentSession.status` (idle/processing/ready/noExtractableText/
  passwordRequired/failed). Extraction success is never equated with financial approval.
- **Counting semantics:** newly posted transactions vs evidence links to existing transactions vs
  pending vs rejected vs extraction failures are counted separately; a linked evidence record is not
  counted as a newly posted transaction; multiple evidence links to one transaction do not inflate
  counts; genuine repeated movements remain distinct. Investment approvals report applied evidence
  (not transactions) since none are newly posted ledger transactions.
- **Limitations:** Local manual-PDF extraction sessions are transient — `File` objects and in-flight
  extraction do not survive reload, and local-device history entries are labeled as such; persisted
  review candidates are recovered separately via the existing local review queue. Local drafts,
  passwords, and OCR-derived candidates are never silently transferred to authenticated history.
  Gmail staged sources expand to add to review (existing `STAGED_STATEMENT_EVENT`/`STAGED_INVESTMENT_EVENT`
  flow); no history deletion, bulk reversal, or automatic financial-approval retry is offered. Owner
  changes re-fetch history via the stable `ownerId` primitive (no unstable session-object identity);
  stale in-flight responses abort on unmount. No real credentials, hosted services, or production
  data; synthetic fixtures only in tests (`import-history-panel.test.tsx`, 11 cases).

## FI2.16 — advanced demat posting (financial acceptance)

- Authenticated import records historical acquisitions, FIFO disposals, distributions (including
  direct reinvestment), outgoing holding transfers and valuations. It can link qualifying booked
  acquisition and distribution payments. Funded purchases, sales and distributions and linked
  sale proceeds remain available through the manual M4–M6 workflows. See the roadmap §30.
- **Exact overlap boundary.** Same-owner, same-holding matches use the exact normalized extracted
  row and masked account. A different wording, different or missing masked account, or a different
  holding mapping can still create a second lot, disposal or distribution. Distinct labeled trade
  references preserve genuine repeated movements. Indistinguishable repeated rows remain ambiguous.
  Previously redacted reviews that predate the new fingerprint lack the exact line identity.
- **Cash and unit evidence.** FI2.11 reconciles bank/card cash evidence. A matching cash entry
  alone cannot identify a unique trade lot, sale or distribution across differently formatted
  demat records. A manual holding command can also record evidence from the same movement
  without a shared import review identity. Portable V2 backups restore the financial
  relationship and linked payment.
  They omit operational approvals and cross-source line fingerprints, so re-importing historical
  PDFs in a freshly restored workspace can apply the same evidence again.
- **Local boundary.** Standalone local PDF approval is for bank/card statements. Local demat
  pages are placeholders. Downloaded cloud workspaces use authenticated import approvals, and
  older conflicting local statement commands remain available through the existing sync review.
- **Export gate.** Turbopack's PostCSS worker failed to bind its port in standard and elevated
  runs. The Webpack diagnostic export and intentional AL1 refusal passed. Canonical Turbopack
  export acceptance remains open.

## INT10 — PX profile/gamification audit: WebKit browser acceptance (unresolved personal-beta limitation)

PX-A (`px0-profile-gamification-audit`, `4a3a766`) completed FP-AS-012 privacy masking across financial
display surfaces. E2E corrections on branch `int10-dep4-cc2-px-yr` (`3ce5c40`) corrected the PX browser
acceptance test harness (`e2e/px-profile-settings.spec.ts`).

- **Chromium:** 3/3 pass.
- **WebKit (mobile-safari):** 0/3 pass — click interactions time out in the current sandbox run.
  This is an **unresolved personal-beta limitation**. No full browser acceptance is claimed, and no
  environmental causation is asserted. The WebKit timeout remains open for owner review outside this
  sandbox (personal device / physical iOS Safari) before PX browser acceptance can be considered complete.

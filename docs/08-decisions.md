# 08 — Decisions

**Enhancement 08 (owner-requested):** Payment controls use explicit account network metadata, never issuer-name inference. A bank account may record its debit-card network in the existing `network` field to support Card selection. Unspecified legacy payment information remains unspecified. Eligibility is a presentation guardrail, not a financial posting restriction.

**Inputs:** the archived audit set (`archive/01-feature-inventory.md` … `archive/07-migration-gaps.md`).
**Status:** approved architecture and product decisions for Panam Web. Decision IDs (`D-01`…`D-29`) are stable and referenced by the codebase and `10-implementation-roadmap.md`.
**Approval record (2026-12-01):** stack + additions approved; no-backend v1 approved; fix all six defects approved; backup v2 approved; net worth "show both, labelled" approved; finance chat, insurance, and Web Push deferred. D-11 (Gmail launch posture) remains open for public launch.

**Current implementation overlay (2026-12-11; does not rewrite the 2026-12-01 approvals):**
D-04, D-10, and D-30 record the original client-only v1 baseline. The later B0 direction in
`docs/backend-implementation-plan.md` approved a Neon/PostgreSQL cloud path while retaining the static export and
IndexedDB offline replica; B1–B5 implementation now exists under `backend/`, and cloud authentication is enabled
only in builds with `NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`. Neon becomes authoritative only after a verified cutover;
this repository does not claim that production cutover has occurred. The original approval rows below remain
visible as decision history. D-05/D-06 also remain explicit: stored secrets are encrypted, but app lock is a UI
gate and does **not** encrypt the IndexedDB ledger.

---

## 0. Decision vocabulary

| Status             | Meaning                                                                          |
| ------------------ | -------------------------------------------------------------------------------- |
| **Locked**         | Low-controversy technical choice. Recommended; proceed unless objected.          |
| **Approved**       | Product owner signed off on a specific date; the named option is binding for v1. |
| **NEEDS APPROVAL** | Product, cost, privacy, or scope impact. Do not implement before sign-off.       |
| **Deferred**       | Intentionally out of v1; recorded so it is not silently dropped.                 |
| **Rejected**       | Considered and not chosen, with a reason.                                        |

---

## 1. What the app actually requires

Derived from the audit, not from the proposed stack:

| Requirement                                       | Evidence                                                                       | Architectural consequence                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------- |
| 16 related entities with cascade rules            | `03-data-models.md` §2–4                                                       | A real relational-ish store, not `localStorage`     |
| Exact money semantics (signs, exclusions, splits) | `05-business-logic.md` §1–9                                                    | Pure, tested domain layer independent of UI         |
| Multi-screen aggregation over the same data       | `05-business-logic.md` §10, §15, §16                                           | One aggregation engine, not per-screen math         |
| Offline core usage                                | local-first web app                                                            | IndexedDB + service worker                          |
| Import pipelines (Gmail, PDF, demat, OCR, voice)  | `archive/01-feature-inventory.md` F-23…F-27                                    | Modular integration adapters, heavy work in workers |
| Backup/restore compatibility                      | `archive/04-local-storage-audit.md` §5, `03-data-models.md` §6                 | Versioned JSON codec + lossy-field policy           |
| Future sync                                       | `07-risks-and-issues.md` G-20                                                  | Stable IDs, `updatedAt`, op-log-ready schema        |
| Sensitive data (PDF passwords, tokens)            | `archive/04-local-storage-audit.md` §4, `archive/06-native-dependencies.md` §6 | Field-level encryption + strict CSP                 |
| Scheduled jobs                                    | `05-business-logic.md` §18, `archive/06-native-dependencies.md` §7             | On-open scheduler now; server cron only if approved |
| Responsive UI, 40+ screens/modals                 | `archive/02-screen-navigation.md`                                              | Route model + responsive shell, not a single page   |

**Key conclusion:** the hard part is the domain + persistence contract. The stack must not force business logic into components.

---

## 2. Stack evaluation

### 2.1 Verdict table

| Layer       | Proposal                 | Verdict                                | Justification against the audit                                                                                                                                                    | Alternative (only if justified)                                                                                                      |
| ----------- | ------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Framework   | **Next.js + App Router** | **Keep, with client-first discipline** | Routing for 40 screens, route groups, code-splitting, metadata, and a place for the two unavoidable server endpoints (OAuth/AI if approved). RSC is _not_ used for financial data. | Vite + React Router if the answer to D-10/D-12 is "zero backend". Next still works for that via `output: 'export'` minus API routes. |
| UI runtime  | **React 19**             | Keep                                   | Ecosystem fit for shadcn/Recharts/Dexie hooks.                                                                                                                                     | —                                                                                                                                    |
| Language    | **TypeScript strict**    | Keep                                   | The domain has 16 entities and many enums; strictness prevents sign/undefined bugs. Add `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`.                                  | —                                                                                                                                    |
| Styling     | **Tailwind CSS**         | Keep                                   | Responsive utilities map cleanly to mobile/tablet/desktop shells.                                                                                                                  | —                                                                                                                                    |
| Components  | **shadcn/ui (Radix)**    | Keep                                   | Accessible dialogs/sheets/menus; owned source, no runtime lock-in.                                                                                                                 | —                                                                                                                                    |
| Icons       | **Lucide**               | Keep                                   | closest consistent web set; category icon names stay stable; legacy category icons map forward (see `11-web-product-acceptance-checklist.md`).                                     | —                                                                                                                                    |
| Charts      | **Recharts**             | Keep                                   | Line/bar/pie/area cover dashboard, trends, replay.                                                                                                                                 | Heat map is **custom CSS grid**, not Recharts. If chart count grows past ~8 complex views, consider visx.                            |
| State       | **Zustand**              | Keep, **scoped to UI/session only**    | Financial data is DB-derived; duplicating it in Zustand causes drift. Use `useLiveQuery`.                                                                                          | —                                                                                                                                    |
| Persistence | **IndexedDB + Dexie**    | Keep, **behind repository interfaces** | Compound indexes and `liveQuery` cover the queries. Dexie has no SQL joins, so denormalize read models.                                                                            | SQLite-WASM (OPFS) if sync/query complexity outgrows Dexie; abstraction keeps this open.                                             |
| Validation  | **Zod**                  | Keep                                   | Backup import is untrusted input; every boundary needs a schema.                                                                                                                   | —                                                                                                                                    |
| Unit tests  | **Vitest**               | Keep                                   | Fast pure-domain tests.                                                                                                                                                            | —                                                                                                                                    |
| E2E         | **Playwright**           | Keep                                   | Offline, PWA, responsive, and IndexedDB seeding are first-class.                                                                                                                   | —                                                                                                                                    |

### 2.2 Justified additions

| Addition                                  | Why                                                                         | Notes                                             |
| ----------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------- |
| Domain civil-date helpers                 | Salary-cycle, month boundaries, EMI month arithmetic, Asia/Kolkata grouping | Pure integer arithmetic in `src/domain/dates.ts`. |
| `@serwist/next` (Serwist)                 | Maintained service-worker/offline toolkit for Next                          | `next-pwa` is effectively unmaintained.           |
| `pdfjs-dist`                              | Client-side PDF text + password unlock                                      | Must run in a worker.                             |
| `tesseract.js`                            | OCR for scanned statements/receipts                                         | Lazy-load only; large WASM payload.               |
| `fake-indexeddb`                          | Dexie integration tests in Node                                             | Standard approach.                                |
| `fast-check`                              | Property tests for money, splits, rounding                                  | Financial invariants are ideal for PBT.           |
| `@testing-library/react`                  | Component tests                                                             | Pairs with Vitest.                                |
| `@axe-core/playwright`                    | Accessibility gate                                                          | WCAG 2.2 AA target.                               |
| `dompurify`                               | Sanitize any rendered email/PDF-derived HTML                                | Never render raw HTML otherwise.                  |
| `react-hook-form` + `@hookform/resolvers` | 9 transaction types, splits, multi-method forms                             | Zod-integrated; avoids bespoke form state.        |
| `sonner`                                  | Toasts                                                                      | shadcn-recommended.                               |
| `cmdk`                                    | Command palette (desktop power-user nav)                                    | shadcn `Command`.                                 |

**Implementation update (FR2.2, 2026-12-10):** `date-fns` and `date-fns-tz` are no longer dependencies. Civil-date
arithmetic is implemented by the pure integer helpers in `src/domain/dates.ts`; the original package approval remains
visible in §6.

### 2.3 Explicitly not added (and why)

| Package               | Reason to skip                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| TanStack Query        | The primary data source is IndexedDB via `liveQuery`, not HTTP. Adding it duplicates cache ownership. Revisit only when sync lands. |
| Redux / Jotai         | Zustand + DB-derived state covers the needs.                                                                                        |
| Prisma / Drizzle      | No server database in v1.                                                                                                           |
| Supabase / Firebase   | Adds backend and vendor lock-in against "no unnecessary backend". Revisit for sync (D-24).                                          |
| `next-auth` / Auth.js | Only if D-10 chooses server-side Google refresh tokens. GIS token model needs no auth server.                                       |
| Chart.js / ECharts    | Recharts + custom heat map is sufficient.                                                                                           |
| `xlsx`, `papaparse`   | No spreadsheet import in v1 scope.                                                                                                  |

### 2.4 Where the proposed stack is a poor fit (and the mitigation)

1. **Next.js is server-first by default; this app is client-first.** Mitigation: every data route is a client component; no server components read financial data; `dynamic = 'force-static'` where possible; the server surface is limited to `/api/*` endpoints that are explicitly approved.
2. **Dexie is not SQL.** Cascades, joins, and aggregates are manual. Mitigation: repository layer implements cascade/transaction semantics; read models (`events`) are denormalized; a documented `rebuildEvents()` recovery path.
3. **IndexedDB can be evicted.** Mitigation: `navigator.storage.persist()`, prominent backup status, export reminders, and a "last safe backup" indicator.
4. **Recharts is not a heat-map.** Mitigation: custom calendar grid component.
5. **Zustand is easy to misuse as a data cache.** Mitigation: lint/review rule — stores may not hold entity collections; they hold IDs, UI flags, and session state.

---

## 3. Decision register

### D-01 — Source of truth is the source entities, not a mirrored event table

**Status:** Locked (technical)
**Context:** the original app has dual aggregation paths (`07-risks-and-issues.md` G-10): some screens read `Transaction`, others read `MoneyEvent`.
**Decision:** `Account`, `Transaction`, `RecurringOccurrence`, etc. are authoritative. `events` is a **derived projection** rebuilt inside the same Dexie transaction as any write that affects it. No screen may compute totals from `events` when the authoritative entity can answer.
**Consequences:** one write path per mutation; a `rebuildEvents()` maintenance action; drift is testable.
**Alternative rejected:** keeping two independent stores (original-app behaviour) — guarantees drift.

### D-02 — Money is stored as integer paise (`number`)

**Status:** Locked (technical)
**Decision:** every monetary field is `amountMinor: number`, an integer number of paise. Arithmetic is integer-only. Conversion to rupees happens at display and at import/export boundaries.
**Why:** the original app uses `Double` rupees; floating error is already possible. Integers make split allocation, reconciliation (±0.01), and totals exact and testable.
**Limits:** `Number.MAX_SAFE_INTEGER` ≈ 9.0e15 paise ≈ ₹90 trillion, far beyond personal finance.
**Consequences:** import must round (`Math.round(rupees * 100)`); legacy v1 export writes rupees as decimal; a 1-paise discrepancy vs the source is possible on values with >2 decimals. v2 export is integer paise.

### D-03 — Dates are stored as an instant plus a local date key

**Status:** Locked (technical)
**Decision:** entities store `occurredAt: number` (epoch ms) and `localDate: string` (`YYYY-MM-DD` in `Asia/Kolkata`). Day/month/period queries use `localDate`; chronological sorting uses `occurredAt`.
**Why:** the original app groups by the device calendar. Mixing UTC storage with local grouping is the most common correctness bug.
**Consequences:** a settings-driven timezone is possible later; `Asia/Kolkata` is the default and is exported for clarity.

### D-04 — v1 identity is local-only; no account system

**Status:** Locked (scope)
**Decision:** the web app boots into a local profile. A "profile" record holds display name and preferences. No email/password, no server session. Google sign-in is only for Gmail/Drive, not for app identity.
**Why:** the original app has no user model (`03-data-models.md` §8). Adding accounts is a new product, not a port.
**Consequences:** multi-device sync is impossible in v1; the schema is prepared for it (D-24).

**Current implementation note:** this remains the local-mode contract. The optional cloud-auth mode now has separate
server-side guest/Google owner identity; it does not add household sharing to the local domain model. See the current
implementation overlay above and `docs/backend-implementation-plan.md`.

### D-05 — Secrets are encrypted at rest with a non-extractable AES-GCM key

**Status:** Locked (technical)
**Decision:** PDF passwords, any stored OAuth material, and AI API keys (if BYOK) live in a `secrets` table, encrypted with AES-GCM using a non-extractable `CryptoKey` stored in IndexedDB. Optionally unlock with a passphrase (PBKDF2-derived wrapping key) and/or WebAuthn gating.
**Why:** the original app used the OS Keychain; IndexedDB is plaintext by default.
**Consequences:** XSS can still call app APIs while the app is open; CSP and code discipline are the real boundary. Documented in the threat model (`09-web-architecture.md` §12).

### D-06 — App lock is a UI gate, not a data-encryption boundary

**Status:** Locked (technical)
**Decision:** biometric/WebAuthn or passphrase unlock gates the UI. Data encryption is independent (D-05). Auto-lock timers (never/1/5/15/30 min; original app offers the same set).
**Why:** WebAuthn cannot encrypt data without the PRF extension, which is not universally supported.
**Consequences:** a determined attacker with the unlocked device profile can read IndexedDB; this matches a local-only threat model.

**Current implementation note:** a configured local passphrase is itself stored through the encrypted `secrets`
service. That protects the credential only; it does not encrypt IndexedDB, account balances, transactions, or other
ledger rows.

### D-07 — Backup: import v1 losslessly-as-possible, export v1-compatible + v2-extended

**Status:** **Approved (2026-12-01) — option B.** Default export is v2; a secondary action emits the legacy v1-compatible shape. No new dependency on any original-app runtime or source.
**Context:** `07-risks-and-issues.md` G-07/G-08; legacy v1 backup omits several fields and most settings.
**Options:**

| Option | Behaviour                                                                                                                                   | Cost   | Risk                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------ |
| A      | Import existing `panam_backup.json`; apply documented defaults for missing fields; export **v1-shaped** JSON compatible with legacy readers | Low    | Web-only fields (settings, valuations, multi-method) are lost if the user round-trips through v1 |
| B      | Import v1; export **v2** with every field + settings + `schemaVersion`; keep a separate legacy **v1-compatible** export action              | Medium | legacy readers must tolerate the exact v1 shape; unknown keys are not emitted on v1 export       |
| C      | v2 only; drop legacy v1 compatibility                                                                                                       | Low    | Breaks retained legacy backup compatibility (requirement)                                        |

**Recommendation:** **B**. Default export is v2 (full fidelity); a secondary legacy v1-compatible export emits the v1 shape. Import supports both. No new iOS dependency.
**Feasibility:** High. Both are JSON codecs with Zod schemas.
**Dependencies:** D-02 (paise conversion), `03-data-models.md` §6 field map.
**Blocks:** Phase 2 (persistence) and Phase 9 (Drive).

### D-08 — Canonical "net worth" is defined explicitly and labelled

**Status:** **Approved (2026-12-01) — option C.** Show both, each explicitly labelled.
**Context:** `07-risks-and-issues.md` G-18 — four formulas exist.
**Options:**

| Option | Formula                                               | Matches                          |
| ------ | ----------------------------------------------------- | -------------------------------- |
| A      | `sum(bank+cash+wallet) − sum(card outstanding)`       | App Intent only                  |
| B      | `sum(bank+cash+wallet)`, card debt shown separately   | Dashboard, Analyze, NetWorthTool |
| C      | Show both: "Net worth" = A, "Liquid net of cards" = B | New                              |

**Recommendation:** **C** — display one labelled "Net worth" using **A**, and a secondary "Available balance (cards separate)" using **B**. This removes ambiguity.
**Feasibility:** High.
**Dependencies:** none.
**Blocks:** Phase 7 (dashboards).
**Presentation note:** the secondary labelled figure can be toggled "including cards" later; canonical D-08 output is not changed.

### D-09 — Defect-correction policy: fix these, preserve these

**Status:** **Approved (2026-12-01) — fix all six.** Golden tests required; no `parityMode` flag ships in v1.
**Context:** `07-risks-and-issues.md` G-13, G-14, G-16, G-17.
**Proposed split:**

| Finding                                           | Recommendation                                                               | Reason                                                  |
| ------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| G-13 inverted 7-day / net-worth history           | **Fix** with correct `balanceDelta` inversion; add a golden test             | Displaying a wrong direction is a defect, not a feature |
| G-14 loans excluded from dues                     | **Fix** (include loan installments in upcoming dues/outlook)                 | Users missing loan payments is a real harm              |
| G-16 income recurring                             | **Fix**: if `isIncome`, `markPaid` creates `.income` and credits the account | Current behaviour is internally contradictory           |
| G-17 full split amount in burn / wallet exclusion | **Align**: use `effectiveAmount` everywhere; decide wallet inclusion once    | Two screens disagreeing is indefensible                 |
| G-13 card trend sign                              | **Fix** to match `balanceDelta`                                              | Same class of defect                                    |

**Blocks:** Phase 1 (domain), Phase 4 (transactions), Phase 6 (schedules), Phase 7 (charts).

### D-10 — Google OAuth uses the browser token model, no server in v1

**Status:** **Approved (2026-12-01) — option A.** No backend in v1; GIS token client; re-consent after reload.
**Context:** `07-risks-and-issues.md` G-02, G-25, G-26.
**Options:**

| Option | Flow                                                             | Refresh                                                   | Backend  | Scheduled jobs       | Privacy                    |
| ------ | ---------------------------------------------------------------- | --------------------------------------------------------- | -------- | -------------------- | -------------------------- |
| A      | GIS token client (implicit), access token ~1h, silent re-request | No refresh token                                          | None     | Only while open      | Tokens never leave browser |
| B      | Auth.js code flow + offline access, server stores refresh token  | Yes                                                       | Required | Possible server-side | Token held server-side     |
| C      | Code + PKCE with a public client                                 | Google web clients still need a secret for token exchange | Required | Possible             | Server                     |

**Recommendation:** **A** for v1. Tokens stay in memory; nothing persisted except a "connected" flag. Users re-consent when the token expires. This is the only option consistent with "no unnecessary backend" and local-first.
**Consequences:** no true background Gmail fetch; no unattended Drive backup. Automation is "on open" (D-12).
**Revisit:** if the product wants scheduled fetch/backup, B becomes necessary and should be a separate approved phase.
**Blocks:** Phase 9.

**Current implementation note:** the browser GIS flow remains available for local integrations. The optional cloud
mode instead uses the separately implemented server-side Google sign-in, same-subject Gmail grant, and token refresh;
see B1/B3 in `docs/backend-implementation-plan.md`. This later implementation does not retroactively change the
original D-10 approval.

### D-11 — Gmail scope and verification

**Status:** **NEEDS APPROVAL — open; does not block development.** Only blocks a public, verified Gmail import.
**Context:** `gmail.readonly` is a restricted scope.
**Decision (recommended):** request only `gmail.readonly` + `drive.appdata`. Ship with the OAuth app in **Testing** mode for the owner's accounts and a documented self-host path (user supplies their own client ID). Do **not** promise public Gmail import until Google verification is obtained.
**Feasibility:** technical work is straightforward; the constraint is Google's review.
**Dependencies:** D-10, a Google Cloud project owned by the product.
**Blocks:** public launch of F-23/F-24/F-25.

### D-12 — Automation runs on app open, not in the background

**Status:** **Approved (2026-12-01) — on-open scheduler.** No service-worker cron in v1.
**Context:** `07-risks-and-issues.md` G-03; `05-business-logic.md` §18.
**Decision (recommended):** on-open foreground catch-up model:

- on app start / tab focus, run due jobs once per local day after the configured hour;
- a persistent `jobRuns` table records last success and prevents duplicates;
- no service-worker cron, no Periodic Background Sync promises.
  **Why:** service workers cannot run reliably on a schedule; `periodicSync` is Chromium-only and engagement-gated.
  **Consequences:** autopay, auto-backup, and auto-fetch happen when the user opens the app; no background execution; no server scheduler in v1.
  **If true background is required:** needs a server cron + stored credentials (D-10 option B). Explicitly separate phase.
  **Blocks:** Phase 10.

### D-13 — AI parsing is deterministic-first with a pluggable provider

**Status:** **Approved (2026-12-01) — deterministic core + pluggable provider, `none` by default.**
**Context:** `07-risks-and-issues.md` G-01 — FoundationModels has no web equivalent.
**Layers:**

1. **Deterministic parsers** (port `DeterministicEmailParser`; regex/amount/date extraction) — always available, no cost, good for bank alerts.
2. **PDF text extraction** (PDF.js) + deterministic line heuristics — statements.
3. **AI provider interface** `AiParser` with implementations:
   - `server` route (recommended if any backend is allowed),
   - `byok` (user's key, browser→provider with CORS-safe SDK),
   - `none` (feature disabled, clear UI message).
4. **Chat** (`FinanceChatView`) uses the same provider with read-only tool calls.

**Recommendation:** implement 1 + 2 in the core; ship 3 behind a feature flag with `none` as the safe default until the owner picks a provider.
**Feasibility:** deterministic email parsing: high. Statement/demat AI accuracy: medium — depends on provider quality.
**Cost/privacy:** a server provider sees financial text; BYOK keeps it on-device but exposes the key to XSS. Both need explicit consent.
**Blocks:** Phase 8.

### D-14 — PDF parsing is client-side

**Status:** Locked (technical)
**Decision:** `pdfjs-dist` in a dedicated worker; password prompt via `onPassword`; no upload. If a PDF fails (unsupported encryption, scanned), fall back to OCR or a clear error — never silently drop.
**Why:** keeps financial documents on-device, consistent with the local-first requirement.
**Consequences:** large PDFs may be slow on low-end devices; run in a worker with progress.

### D-15 — OCR is client-side and lazy

**Status:** Locked (technical)
**Decision:** `tesseract.js` loaded only when the user scans/selects an image. English + numeric whitelist. If unavailable, offer manual entry.
**Why:** avoids a backend and keeps images local.
**Consequences:** first-run download of language data; slower than Vision; documented.

### D-16 — Voice entry uses the Web Speech API with a manual fallback

**Status:** Locked (technical)
**Decision:** `SpeechRecognition` where available (Chromium/Safari); otherwise a text box that feeds the same parser. No server STT in v1.
**Why:** `SFSpeechRecognizer` has no exact web equivalent; Web Speech is the closest zero-backend option.
**Consequences:** browser support matrix is partial; transcript quality varies; the feature degrades gracefully.

### D-17 — Notifications are in-app + optional Web Push (deferred)

**Status:** **Approved (2026-12-01) — in-app only; Web Push deferred.**
**Decision:** v1 ships in-app reminders and the Notification API while the tab is open. Web Push (VAPID + subscription storage) is **Deferred** because it needs a backend.
**Recommendation:** approve in-app only for v1; treat push as a later phase.

### D-18 — PWA with offline shell, no background-sync guarantees

**Status:** Locked (technical)
**Decision:** Serwist service worker; precache shell/assets; runtime cache for fonts/icons; all financial data in IndexedDB. Use Background Sync only to flush a queue when online (Chromium), never as the scheduler.
**Consequences:** "installable, works offline after first load"; no promise of background execution.

### D-19 — State split: Zustand for UI, Dexie live queries for data

**Status:** Locked (technical)
**Decision:**

| Concern                                     | Owner                             |
| ------------------------------------------- | --------------------------------- |
| Entity collections and aggregates           | `useLiveQuery` over repositories  |
| Session/auth mode, lock state               | Zustand                           |
| UI prefs (theme, sidebar, privacy, density) | Zustand, persisted to settings    |
| Import review queue                         | IndexedDB, exposed via live query |
| Toasts, command palette, modals             | Zustand                           |
| Restore/blocking operation                  | Zustand + route guard             |

**Rule:** no Zustand store may hold `Transaction[]` or similar collections.

### D-20 — Routing model

**Status:** Locked (technical) — **amended by D-29 (2026-12-01)** for entity detail routes.
**Decision:** file-based routes for every screen (see `09-web-architecture.md` §4). "Add transaction" is a real route (`/flow/new`) and a modal on top of the current list; the heat-map handoff is `/flow?date=YYYY-MM-DD`; detail views are shareable/back-button-safe. Under D-29 the detail routes address entities through query parameters, not path segments.
**Why:** fixes G-23 and the "Add tab is a gesture" and cross-tab handoff gaps.
**Consequences:** deep links work; offline navigation must be precached.

### D-21 — Import review candidates are persisted

**Status:** Locked (technical; fixes G-11)
**Decision:** fetched email/statement/demat candidates are written to `importBatches` / `importCandidates` before review. Killing the tab does not lose them. Batches expire after a configurable retention (default 30 days) or on explicit dismiss.
**Consequences:** storage growth is bounded by retention; UI shows "resume review".

### D-22 — Settings live in the database and are exported

**Status:** Locked (technical; fixes G-08)
**Decision:** one `settings` row (`id: "app"`) holding every key from `archive/04-local-storage-audit.md` §3, plus new ones (timezone, AI provider). Export/import includes it. `localStorage` is not used for settings.
**Consequences:** settings survive backup/restore and future sync; no dual source of truth.

### D-23 — Security baseline

**Status:** Locked (technical)
**Decision:**

- Strict CSP, no inline scripts, no third-party scripts, `frame-ancestors 'none'`.
- OAuth tokens in memory only; never in `localStorage`.
- Secrets encrypted (D-05).
- All untrusted input validated with Zod (backup, AI output, imported text).
- `dompurify` for any HTML rendering.
- `Permissions-Policy` denies camera/mic until a feature asks.
- No analytics by default; any telemetry is opt-in and never includes amounts, notes, or merchant names.

### D-24 — Sync readiness without implementing sync

**Status:** Locked (technical; addresses G-20)
**Decision:** every entity carries `id` (stable), `createdAt`, `updatedAt`, `deviceId`, and `deletedAt?`. A no-op `syncLog` table exists with the intended shape. Repositories only mutate through `UnitOfWork` so a future outbox can be added without touching UI.
**Consequences:** small storage overhead; no behavioural change in v1.

### D-25 — Accessibility and i18n baseline

**Status:** Locked (technical)
**Decision:** WCAG 2.2 AA for keyboard, focus, contrast, and announcements; all amounts have accessible labels; tables/charts have text alternatives. Strings are centralized (typed dictionary) even though only `en-IN` ships. INR formatting via `Intl`.
**Why:** accessibility was not covered by the original audit (`07-risks-and-issues.md` G-24); doing it now is cheaper than retrofitting.

### D-26 — Insurance and Finance Chat are out of v1 scope

**Status:** **Approved (2026-12-01) — chat, insurance, and Web Push all out of v1.**
**Context:** G-19 (no insurance model), G-22 (chat unreachable).
**Recommendation:** do not invent an insurance module; keep the `insurancePremium` event type and “Insurance” category. Do not ship chat in v1; keep the domain tools and revisit once an AI provider is approved.
**Impact of including:** insurance needs a new product spec; chat needs a provider + cost model.

### D-27 — Deployment shape

**Status:** Locked (technical)
**Decision:** Vercel (or equivalent Node host) with the Next app; static assets cached at the edge. The server surface is limited to approved `/api/*` routes. A fully static export is supported as a documented variant **only if** D-10/D-13 resolve to "no server".
**Consequences:** HTTPS is required for service worker/WebAuthn; env vars hold client IDs and any provider keys.

### D-28 — Performance budget

**Status:** Locked (technical)
**Decision:** initial JS ≤ 200 KB gzip per route; PDF/OCR/AI/chart-heavy code split; virtualize transaction lists over 200 rows; IndexedDB writes batched per user action; no synchronous full-table scans in render.

### D-29 — Entity detail routes use static query parameters

**Status:** **Approved (2026-12-01).** Amends D-20.
**Context:** D-27's static export cannot pre-render entity IDs that only exist in the user's browser. Path-segment routes such as `/flow/[transactionId]` would either 404 on a static host or force a server.
**Decision:** detail routes are static pages that select their entity by query parameter:

- `/flow/detail/?id=<transactionId>`
- `/today/categories/?id=<categoryId>`, `/settings/categories/detail/?id=<categoryId>`
- `/settings/merchants/detail/?name=<merchant>`, `/settings/upi-apps/detail/?app=<upiApp>`
- `/accounts/detail/?id=<accountId>`, `/accounts/detail/edit/?id=<accountId>`
- `/cards/detail/?id=<cardId>`, `/cards/detail/payment/?id=<cardId>`, `/cards/detail/emi/new/?id=<cardId>`
- `/investments/detail/?id=<investmentId>`, `/investments/detail/edit/?id=…`, `/investments/detail/holding/?id=…`
- `/recurring/detail/?id=<recurringId>`, `/recurring/detail/edit/?id=…`, `/recurring/detail/resume/?id=…`
- `/emi/detail/?id=<emiId>`, `/emi/detail/edit/?id=<emiId>`
- `/loans/detail/?id=<loanId>`
- `/lending/detail/?id=<personId>`, `/lending/detail/entry/new/?personId=…`, `/lending/detail/entry/edit/?personId=…&entryId=…`, `/lending/detail/settle/?id=…`
- `/email/demat/match/?id=<candidateId>`

**Why:** keeps `output: "export"`, removes sentinel pages, keeps URLs shareable and back-button-safe, and needs no server or host rewrite.
**Consequences:**

- Every detail route is one static page that resolves its ID client-side.
- Missing, malformed, or unknown IDs must render an in-app recovery state, never a host error. Behaviour is specified in `09-web-architecture.md` §4.2.
- Nested IDs (e.g. person + entry) travel as separate parameters, validated together.
- `09-web-architecture.md` §4.1 is amended to match; no route may reintroduce a dynamic path segment for entity data.

### D-30 — Static export and the client-only architecture are retained

**Status:** **Approved (2026-12-01).**
**Decision:** keep `output: "export"`, `trailingSlash: true`, no backend, no server rewrites, and no API routes in v1. Google OAuth stays on the GIS browser token model (D-10); AI stays provider-optional (D-13); automation stays on-open (D-12).
**Consequence:** any future feature that appears to need a server must come back for approval rather than adding one silently.

**Current implementation note:** D-30 remains the historical client-only approval. The approved B0 direction and the
implemented optional cloud mode preserve `output: "export"` and IndexedDB while adding a separate Neon Function/API
path through the existing Vercel origin. A local build still needs no backend; a cloud build is explicitly enabled by
`NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`. Neon is not claimed authoritative until a verified cutover.

### D-31 — Verified dependency and runtime pins are retained

**Status:** **Approved (2026-12-01).**
**Decision:** keep the versions verified during scaffolding: Node 24.15 LTS (`^22.22.2 || ^24.15.0 || >=26.0.0`), Next 16.4.6, React 19.3.1, TypeScript 5.9.3, Tailwind 4.3.5, ESLint 9.39.5, Vitest 5.1.2, Playwright 1.65.1.
**Why:** TypeScript 7 is outside `typescript-eslint`'s peer range and ESLint 10 is unverified against `eslint-config-next`; Node 25 is rejected by Vitest 5 and jsdom 31.
**Consequence:** upgrades are a separate, tested change, not part of a feature phase.

### D-32 — Remote CI is deferred; the local gate is authoritative

**Status:** **Approved (2026-12-01).**
**Decision:** no CI provider is configured until a remote Git repository exists. `npm run verify` (typecheck → lint → unit tests → static build) plus `npm run test:e2e` is the gate for every phase.
**Consequence:** the roadmap's Phase 0 "CI run on a throwaway PR" item stays open and is tracked in `10`; a phase is not "done" on an unverified local run.

### D-33 — shadcn-compatible components remain owned source

**Status:** **Approved (2026-12-01).**
**Decision:** keep `components.json`, the `cn` helper, and the hand-ported `Button`/`Card` primitives. Components are source in the repository; the shadcn CLI may add more later but is not required, and there is no component-library runtime dependency beyond Radix primitives.
**Consequence:** upgrades are explicit edits, not package bumps.

### D-34 — Service worker and offline caching belong to Phase 3

**Status:** **Approved (2026-12-01).**
**Decision:** scaffolding ships the manifest, icons, install metadata, and theme colours only. The service worker, precache manifest, offline fallback, and update flow are implemented in roadmap Phase 3 (app shell, routing, PWA, lock).
**Consequence:** the app is installable but not offline-capable until Phase 3; no partial service worker is registered earlier.

### D-35 — Fixtures and test infrastructure land before their dependent phase

**Status:** **Approved (2026-12-01).**
**Decision:**

| Infrastructure                                           | Lands in             |
| -------------------------------------------------------- | -------------------- |
| Golden domain dataset + expected totals                  | Phase 1 (this phase) |
| Property-test harness (`fast-check`)                     | Phase 1              |
| Coverage reporting (`@vitest/coverage-v8`)               | Phase 1              |
| `fake-indexeddb` integration harness, backup v1 fixtures | Phase 2              |
| Email/statement/demat text and PDF fixtures              | Phase 8              |

**Consequence:** a phase may not start work that depends on a fixture that does not exist yet.

---

## 4. Decisions that change the data contract

These must be settled before Phase 1, because they alter every entity:

| Decision                 | Effect if changed later                             |
| ------------------------ | --------------------------------------------------- |
| D-02 paise               | A migration over every money field and every backup |
| D-03 instant + localDate | Reindexing every date query                         |
| D-07 backup version      | A second codec and re-export of user data           |
| D-08 net worth           | UI-only change; low cost                            |
| D-24 sync fields         | Additive; low cost                                  |
| D-01 events projection   | Rebuild + query changes; medium cost                |

---

## 5. Assumptions made (explicit)

| #   | Assumption                                                                   | If wrong                                            |
| --- | ---------------------------------------------------------------------------- | --------------------------------------------------- |
| A-1 | Single user per browser profile                                              | Identity model changes (D-04)                       |
| A-2 | INR-only, `Asia/Kolkata`                                                     | Currency/timezone abstraction must be added earlier |
| A-3 | No server database in v1                                                     | Sync phase timing changes                           |
| A-4 | Legacy v1 backup JSON (`version: 1`) is the only pre-existing export         | Import codec scope changes                          |
| A-5 | The owner can create/own a Google Cloud project                              | Gmail/Drive features blocked                        |
| A-6 | Browser targets: current Chrome, Edge, Safari, Firefox; mobile Safari ≥ 16.4 | Web Speech / PWA / crypto support degrades          |
| A-7 | No existing user base requires bulk data migration tooling                   | Legacy v1 import may be lower priority              |

---

## 6. Approval record

**Recorded 2026-12-11.** CL2 decisions D-CL-01 through D-CL-09 ratified by product owner. Eight of nine open decisions were approved as recommended. One remains open (D-11).

| ID   | Question                        | Decision                                                                                               | Outcome                                    | Blocks                    |
| ---- | ------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------- |
| —    | Stack + supporting libraries    | Keep the ten proposed packages; add date-fns, Serwist, pdfjs-dist, tesseract.js, fast-check, RHF, DOMPurify, axe | **Approved**                               | Phase 0                   |
| D-07 | Backup export strategy          | v2 full-fidelity default + legacy v1-compatible export                                                 | **Approved**                               | Phase 2, 9                |
| D-08 | Canonical net worth             | Show both, each labelled                                                                               | **Approved**                               | Phase 7                   |
| D-09 | Fix or preserve the six defects | Fix all six; no `parityMode` flag in v1                                                                | **Approved**                               | Phase 1, 4, 6, 7          |
| D-10 | Google OAuth with no backend    | GIS token model, no refresh token                                                                      | **Approved**                               | Phase 9                   |
| D-11 | Gmail scope launch posture      | Testing mode + self-host client                                                                        | **OPEN — required only for public launch** | F-23 public               |
| D-12 | Automation model                | On-open scheduler, no service-worker cron                                                              | **Approved**                               | Phase 10                  |
| D-13 | AI strategy                     | Deterministic core + pluggable provider, `none` default                                                | **Approved**                               | Phase 8                   |
| D-17 | Web Push                        | Defer to a post-v1 phase                                                                               | **Approved**                               | L-2                       |
| D-26 | Insurance / chat in v1          | Out of scope                                                                                           | **Approved**                               | F-28, insurance           |
| D-29 | Entity detail routing           | Static pages + query parameters                                                                        | **Approved 2026-12-01**                    | Phases 4–9                |
| D-30 | Deployment / architecture       | Static export retained, client-only, no backend                                                        | **Approved 2026-12-01**                    | All phases                |
| D-31 | Dependency/runtime pins         | Keep the verified scaffolding versions                                                                 | **Approved 2026-12-01**                    | All phases                |
| D-32 | CI                              | Remote CI deferred; local `verify` gate                                                                | **Approved 2026-12-01**                    | Phase 0 item remains open |
| D-33 | UI components                   | shadcn-compatible, owned source                                                                        | **Approved 2026-12-01**                    | Phases 3–11               |
| D-34 | Service worker timing           | Phase 3                                                                                                | **Approved 2026-12-01**                    | Phase 3                   |
| D-35 | Fixtures/test infrastructure    | Land before their dependent phase                                                                      | **Approved 2026-12-01**                    | Phases 1, 2, 8            |
| D-CL-01 | Online authentication required for initial setup. | Online auth required for initial setup in cloud build.                                                | **Approved CL2**                           | —                         |
| D-CL-02 | Google primary authentication, guest secondary. | Google primary, guest secondary offered; Google listed first.                                         | **Approved CL2**                           | —                         |
| D-CL-03 | Automatically detect existing local data and offer migration with explicit confirmation. | Auto-detect local data + guided offer; explicit confirm required; never auto-publish.               | **Approved CL2**                           | —                         |
| D-CL-04 | Explicit workspace selection when cloud and local financial data coexist. No automatic merge, overwrite or deletion. | Conflict review; both copies preserved; never silent merge/overwrite/delete.                       | **Approved CL2**                           | —                         |
| D-CL-05 | Retain locked cached workspace and pending operations after sign-out. | Keep cache, locked, queues intact on sign-out.                                                       | **Approved CL2**                           | —                         |
| D-CL-06 | Isolated per-owner databases for account switching. | Per-owner separate DBs + device binding, pending-queue warning on switch.                             | **Approved CL2**                           | —                         |
| D-CL-07 | Preserve guest recovery codes, Google linking and manual backup capabilities. | One-time code shown once + replacement; lost code → portable export; Google linking preserved.       | **Approved CL2**                           | —                         |
| D-CL-08 | Synchronize financial preferences. Keep device-specific settings local. Exact field classification will be verified during CL10. | Sync the 20 owner preferences, including the lock preference and idle duration. Theme, device settings, effective lock enrollment and secrets stay local.             | **Approved CL2**                           | CL10                      |
| D-CL-09 | Revised and approved — manual backup download and upload only. | Manual backup download + restore only; no cloud backup system, no Google Drive integration, no scheduled backups. | **Approved CL2**                           | CL10                      |
| D-CL-10 | Fixed authorization lifetime. | Seven days from server session issuance. Offline access uses the same expiry. API calls, focus, reconnect, sync and offline activity do not renew it. Fresh authentication follows the existing issuance rules. | **Approved CL7.1** | CL7 |
| D-CL-11 | Pending command replay. | Keep pending commands on expiry, sign-out and rejection without age limits or a new timestamp. Resume automatic replay only under valid same-owner authentication with revision, conflict and idempotency checks. Broader stale-intent and sync verification belongs to CL11. | **Approved CL7.1** | CL7 / CL11 |
| D-CL-12 | Local authorization boundary. | The client marker gates app access. App lock and at-rest encryption stay deferred. Preserve owner-bound caches, credentials and pending financial records. | **Approved CL7.1** | CL7 |

**Historical-record note:** the approval table preserves the 2026-12-01 record, with CL2 additions recorded on 2026-12-11 and the CL7.1 decisions above. In particular, it retains
the original `date-fns` approval even though FR2.2 later removed both date packages in favor of the pure helpers in
`src/domain/dates.ts`; see §2.2.

**Consequence for Phase 0:** every decision that changes the data contract (D-02, D-03, D-07, D-01, D-24) is now settled. Phase 0 can start as soon as the build agent is enabled.

**Consequence for CL2:** all nine product decisions D-CL-01 through D-CL-09 are ratified. No behaviour change. Documentation-only checkpoint. Updated records in `docs/08-decisions.md`, `docs/15-login-first-cloud-architecture.md`, `docs/10-implementation-roadmap.md`, and `docs/14-known-issues.md`. 424 functional checklist entries unchanged.

**Consequence for launch:** D-11 does not block development. Gmail and Drive work in Testing mode for the owner's Google account and for self-hosters who supply their own client ID. It blocks only a public, verified Gmail import.

---

### AL1.4b owner-approved app-lock decisions

- **AD01 — Retire legacy WebAuthn authentication.** Preserve authenticator credentials and existing
  local data. Unlock requires a verified passphrase or a verified assertion bound to a saved device enrollment.
- **AD02 — Preserve damaged keys and ciphertext.** Missing or invalid keys and unreadable credentials
  must remain intact. No automatic replacement of a lost master key or destructive credential cleanup.
- **AD03 — Block ambiguous enrollment.** Require trusted device-local enrollment evidence or a single
  readable legacy passphrase verified by the user. A backup, legacy setting, duplicate credential, or
  missing enrolled credential cannot establish that protection was disabled.
- **AD04 — Defer independent guest app-lock recovery.** Guests and guest-linked Google owners retain
  passphrase and verified device authentication under their stable CL9 owner binding. AL1.2c recovery
  remains limited to independently eligible direct Google owners.
- **AD05 — Keep local authentication available without Google.** Local-only owners can enroll, unlock,
  and register a verified device using their passphrase. An unbound local installation cannot use AL1.2c
  recovery for a forgotten passphrase.
- **AD06 — Activate strict readiness in the combined candidate after focused verification.** Hold
  deployment until AL1.4c passes and integration receives separate owner approval.

The owner confirmed that the current personal installation contains their real financial data and has
no other real users. Verification uses synthetic databases. The owner accepts the documented unsupported
recovery states and has not authorized inspection, change, deletion, or reset of the personal installation.

## 7. Rejected alternatives (recorded)

| Alternative                                          | Why rejected                                                                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Full server + Postgres from day one                  | Violates local-first/no-unnecessary-backend; adds auth, hosting, and privacy surface before the domain is proven   |
| `localStorage` for entities                          | No indexes, no transactions, 5 MB limit, synchronous                                                               |
| SQLite-WASM as the primary store                     | Strong option, but heavier bootstrap and OPFS/Safari caveats; Dexie ships faster. Repositories keep the door open. |
| Keeping `MoneyEvent` as an independent source        | Guarantees the G-10 drift the audit already flags                                                                  |
| Shipping chat first because the UI exists            | It is unreachable and needs a paid provider; it is a feature, not a port                                           |
| Reproducing all original-app bugs                    | Produces a product that shows wrong balances; correctness wins; D-09 fixes six defects                             |
| Client-only OAuth with a client secret in the bundle | Secret cannot be protected in a browser                                                                            |

---

## 8. Phase 0 prerequisite resolutions (2026-12-01)

These were the open architecture questions in `09-web-architecture.md` §20. All five were resolved before scaffolding began.

| ID  | Question                              | Resolution                                                                                                                                                                                                                                  | Effect                                                                                                     |
| --- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Q-2 | Ownership of the Google Cloud project | **Owner controls the Google Cloud project**. Add a Web OAuth client to the **same project** (any pre-existing legacy client is historical, not a dependency) and verify `appDataFolder` access in a Phase 9 spike before building Drive UI. | Existing Drive backups may remain readable; access is still **unverified** until the spike passes.         |
| Q-4 | At-rest protection                    | **OS-profile protection + encrypted secrets.** No whole-database vault in v1. Revisit only if the threat model changes.                                                                                                                     | Schema stays index-friendly; see D-05/D-06.                                                                |
| Q-5 | Browser floor                         | **Safari ≥ 16.4, Chrome/Edge ≥ 110, Firefox ≥ 115 ESR.**                                                                                                                                                                                    | Sets `browserslist`, CI matrix, and fallback behaviour. Voice entry falls back to text on Firefox.         |
| Q-6 | Data volume                           | Design for **~50,000 transactions** with headroom to 100,000.                                                                                                                                                                               | Validates the indexes in `09-web-architecture.md` §6; requires virtualization and worker-side aggregation. |
| Q-7 | Distribution / compliance             | **Personal/local use first.** Privacy policy and Google Limited Use compliance are required before any public release, not before development.                                                                                              | Ties to D-11; does not block Phases 0–9.                                                                   |

**Q-2 caveat (must not be treated as resolved fact):** Google’s documentation states that `appDataFolder` is accessible only to the application that created it, and community reports disagree on whether a second OAuth client in the same project inherits access. The owner’s project ownership is certain; cross-client visibility is **not**. The Phase 9 spike is a hard gate. If it fails, the fallback is manual import and a documented limitation in `11-web-product-acceptance-checklist.md`.

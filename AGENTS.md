# AGENTS.md — Panam Web

Standalone, local-first personal-finance web app. React 19 + Next.js 16 (App Router, static export),
TypeScript strict, Dexie/IndexedDB. The current deployment is local-first. Neon PostgreSQL is approved
for the cloud-connected architecture with IndexedDB retained for offline use. **Independent product:**
nothing at runtime or build
time requires the original iOS repository or any migration workspace; **no pushing**; no remote
changes; no novel product features.

Read `README.md`, `docs/08-decisions.md` (D-01…D-35), `docs/09-web-architecture.md`,
`docs/07-risks-and-issues.md`, and `docs/11-web-product-acceptance-checklist.md`. Product roadmap:
`docs/10-implementation-roadmap.md`. **Functional feature checklist:**
`docs/13-functional-feature-checklist.md`. Financial rules: `docs/05-business-logic.md`. Model:
`docs/03-data-models.md`. Persistence report: `docs/12-performance-report.md`. Historical (not active
Panam Web requirements, but archived mobile source for functional reference): `docs/archive/`; original
mobile audit in `docs/archive/01-feature-inventory.md`, `docs/archive/02-screen-navigation.md`,
`docs/archive/03-data-models.md`, `docs/archive/04-local-storage-audit.md`,
`docs/archive/05-business-logic.md`, `docs/archive/06-native-dependencies.md`,
`docs/archive/07-migration-gaps.md`.

## Development priorities (product-owner update)

Effective immediately, prioritize **building the entire working product** over infrastructure,
exhaustive testing, documentation, production hardening, and small checkpoints.

**Revised product direction:** **Phase 1 — Panam:** complete Panam as a standalone financial management
web application. Remaining ordered priorities: 1) existing mobile backup discovery + restoration; 2) live
Google Drive, Gmail and Upstox integration functionality; 3) real cloud authentication; 4) cloud database +
cross-device synchronization while retaining offline functionality; 5) remaining financial feature parity gaps; 6) owner-led UI/UX redesign; 7) FP-15 final verification + production hardening. **Phase 2 — Future expansion:**
the Yours application + broader personal management platform are deferred; do not audit, access or integrate
Yours during Phase 1. **Functionality first; minimal verification during implementation; comprehensive testing +
refinement at the end.** Preserve existing financial functionality + data; keep original iOS untouched; do not
provision or migrate cloud infrastructure without explicit execution authorization. The approved B0 direction
is documented in `docs/backend-implementation-plan.md`. No custom domain; continue using
the existing Vercel deployment URL; no product renaming/rebranding; preserve working static-export deployment.

- **Stop FP-1.2 debugging.** Preserve onboarding regression fix (`38cacf9`); preserve current PWA
  implementation as recoverable WIP; **FP-1.2 not complete**; known issues tracked in `docs/14-known-issues.md`.
  Do not debug service-worker races / WebKit compatibility now. If incomplete service worker interferes
  with normal development, **disable its registration temporarily without deleting** implementation.
  **FP-1.3 app lock uses strict readiness in the AL1 candidate.** AL1.4c and separate integration approval gate deployment.
- **Start FP-2 — Accounts** (`docs/13-functional-feature-checklist.md` Module 2 + archived mobile audit).
  Implement the entire Accounts module in one session where feasible; use existing domain logic +
  persistence repositories + `UnitOfWork`; real IndexedDB; no hardcoded balances; no invented features.
  Where an Accounts feature depends on a later module, implement available functionality + record dependency.
- Build complete functional modules; not numerous tiny checkpoints. Make logical Git commits as
  functionality completes. Connect actual UI screens to actual persisted financial data. Implement all
  documented primary + secondary actions. Simple consistent responsive usable UI (existing shadcn/Tailwind/Lucide).
  Presentation separate from business logic. No visual polish; no novel features; no repeating completed infra.
- **Minimal verification per module:** TypeScript compiles; application builds; smoke-test primary flows;
  run targeted existing tests when changing financial logic or persistence; record known failures/limitations.
  No full E2E suite / no performance benchmarks / no exhaustive audit per change. Defer non-blocking edge
  cases + production hardening to final verification. **Resolve defects immediately only when they prevent
  normal functionality, incorrect financial results, data loss, or immediate security issue.**
  **Do not weaken tests or falsely mark failing tests passing.** Maintain `docs/13-functional-feature-checklist.md` `424` count.
- **Track known issues + deferred work in one concise document:** `docs/14-known-issues.md`.
- No access/modify original iOS; no push; no remote changes.

## Approved backend direction (B0)

- Follow `docs/backend-implementation-plan.md` for B1–B5. B0 is documentation-only. Provisioning, application implementation, production migrations and real financial data uploads require separate authorization.
- Neon PostgreSQL becomes authoritative after verified cutover. Preserve IndexedDB offline support, existing domain logic, repositories, UnitOfWork, route structure and financial invariants. Plan migration, reconciliation, independent backups and tested rollback before cutover.
- Require Google or an authenticated guest. Verify guest linking/recovery and same-subject Google Gmail consent. Enforce server-side session validation, ownership, RLS, private object storage and server-only encrypted integration secrets.
- Sync durable commands and ordered revisions with atomic financial effects, explicit conflicts and propagated deletions. Never replace the ledger with whole-database last-write-wins. Keep spending within verified free-tier limits.

## Hard rules

### Credential handling

- Never print private environment file contents or include credential values in reports, prompts, or logs.
- Inspect environment variable names without exposing their values; report credential presence and validation outcomes only.
- Use synthetic credentials in tests. Never use real provider credentials or rotate actual credentials as part of implementation or testing.
- Avoid broad `grep`, `cat`, or environment-dump commands that could expose secrets. Do not inspect ignored private environment files.
- Treat accidentally exposed credentials as compromised and notify the owner without repeating the value.
- Before committing, run `npm run secrets:staged`. Run `npm run secrets:tracked` for tracked-source checks and `npm run secrets:export -- <directory>` to scan a production export explicitly. The scanner does not inspect ignored private environment files automatically.

- **Do not rewrite application logic.** No behavior changes without an approved decision; document first.
  No novel product features; no new features in documentation-only checkpoints. **Functionality-first parity:**
  reproduce currently implemented mobile features from `docs/13-functional-feature-checklist.md` before visual
  refinement; no visual parity requirement; no known-defect reproduction; no invented original behavior.
  **Do not resume Phase 2** as a standalone restart. No Phase 2/3+ implementation in restructuring tasks;
  carry forward unresolved persistence gates into feature checkpoints.
- **Do not modify anything outside this repository.** Never touch the original iOS repository or migration
  workspace. No external-repository documentation paths. No `git push`; no remote changes; do not access original iOS.
- **Retain legacy backup compatibility without new iOS dependencies.** v1 legacy JSON import + v1-compatible
  export + v2 strict (D-07); format-only contract.
- **Preserve financial rules, architecture decisions, known defects, and outstanding data-integrity risks.**
  D-09 corrections are intentional; no `parityMode`; no bug-for-bug known-defect parity; no novel feature.
  Original-app runtime/source not required; archived mobile audit is functional reference only. Don't claim unfinished work done.
- **References in active docs must resolve inside this repository** (`docs/`, `src/`, `public/`, `e2e/`, root
  files; `docs/archive/…` for history). No external-repo paths.

## Architecture boundaries (ESLint-enforced)

- `src/domain/**`: pure TypeScript. No React, Next, Dexie, Zustand, Recharts, network, `@/data`, `@/components`.
- **Money is integer paise** (`Paise`); no `parseFloat`/`toFixed` in domain; `Math.round(x*100)` at import boundary;
  display `Intl` INR `en-IN`. No floating money.
- **Dates:** `occurredAt` epoch-ms + `localDate` `YYYY-MM-DD` `Asia/Kolkata`; `LocalDate` inclusive-start/exclusive-end.
- **Source entities authoritative; `events` derived**, rebuilt transactionally; rebuildable (D-01).
- Presentation → application → domain; persistence/integrations depend on domain; domain depends on nothing.
- UI never imports Dexie or `@/data/db/*`; all writes through **repositories** + **`UnitOfWork`**; transactional;
  **cascade semantics** per `docs/03-data-models.md` §4; no `any`.
- **Errors:** `Result<T, AppError>`; `AppError.message` display-safe; transactional writes; all-or-nothing restore.
- Zustand stores **UI/session only**; never entity collections (D-19).
- **Zod** validates env, untrusted input, backup; **secrets** AES-GCM encrypted in `secrets`, never `localStorage`;
  no tokens in storage; no telemetry (D-05/D-23).

## Financial invariants (must hold + tested)

- Card balance inverted (positive = debt). `balanceDelta`; apply→reverse no-op; transfer atomic.
- `isIncomeLike`/`isExpenseLike`/`isTransferLike`/`isExcludedFromFlow`; transfers, adjustments, lending
  repayments, card settlements excluded from flow; `effectiveAmount` for spend; refunds reduce expense not income;
  category totals + uncategorized == net expense; one aggregation engine (no screen-local math).
- Paid occurrences create exactly one linked transaction; active non-paused only; cancel/pause removes only future
  unpaid; 12-month generation; EMI/loan upfront `tenureMonths`; `currentValue` only from confirmed match.
- **D-09 six corrections** + X-1…X-10; canonical net worth D-08; single history reconstruction; no `parityMode`.
- **D-29** static query-param detail routes; no dynamic entity segments; validate before lookup; not-found states.
- **D-30 / B0:** preserve the current static export and Vercel origin. The approved Neon direction adds an authenticated server API while retaining static export where practical. Use the B0 deployment proof before changing the build profile.
- **Routing/screens:** every new page under `src/app/` needs **Playwright E2E** coverage.
- Known original-app defects + outstanding risks documented (`docs/07-risks-and-issues.md`); never silently dropped.

## Migrations / persistence

Ordered `.upgrade()`; `meta.schemaVersion`; `SCHEMA_VERSIONS`; pure + tested (`migrations.test.ts`); no engine
lightweight-migration reliance; `/health` orphan scan + `scanOrphans` + `scanAmounts` + `scanEventsDrift` +
`recalculateBalances` + `rebuildEvents`; **`repairOrphans` NOT implemented**; no silent repair. Restore
single-transaction atomic `rw` + verify + abort; **no rollback** currently; no partial; no silent. No data-loss;
no silent defaults without a report. Preserve `docs/11-web-product-acceptance-checklist.md` §Persistence sign-off
and `docs/13-functional-feature-checklist.md` §5 gates; Phase 2 not complete.

## Docs discipline

Active docs web-first + standalone; preserve known defects + risks + decisions; no bug-for-bug mandatory iOS parity;
no migration-workspace refs; **don't delete historical docs**; keep `docs/archive/` intact; keep acceptance checklist
`docs/11-web-product-acceptance-checklist.md` current; keep `docs/13-functional-feature-checklist.md` current;
verify in-repo reference resolution (`node scripts/check-docs-references.mjs`; also in `npm run verify:fast`).
**Temporary UI during functional development:** existing shadcn-compatible + Tailwind + Lucide; simple modular
responsive accessible light/dark; no elaborate redesign; no unnecessary animations; no hardcoded financial values;
loading/empty/error/success; business logic outside UI; final visual direction later.

## Owner-led UI/UX refinement

The Calm Precision redesign is complete; the current design system is the source of truth. We are now in
owner-led design refinement. Follow these guidelines for subsequent UI/UX enhancement requests:

- **Implement only the explicitly requested changes.**
- **Inspect the relevant existing components before implementation.**
- **Prioritize component reuse over creating new components.**
- **Treat the current design system as the source of truth.**
- **Reuse existing typography, spacing, colors, icons, controls and interaction patterns.**
- **Avoid hardcoded visual values where design tokens already exist.**
- **If modifying a shared component, consider its existing usage across other screens.**
- **Do not change unrelated screens or functionality.**
- **Do not initiate broad UX audits or product-wide redesigns.**
- **Preserve financial logic, persistence and existing records.**
- **Keep implementation simple and maintainable.**
- **Ask for clarification only when a meaningful design decision is ambiguous.**
- **Keep token consumption and execution time reasonable.**
- **Perform minimal verification relevant to the requested changes.**
- **Do not run comprehensive test suites or capture unnecessary screenshots.**
- **Commit changes locally with a descriptive commit message.**
- **Do not push remotely.**
- The owner will provide specific enhancement requests, screenshots and design references.

## Tooling / verify (pinned)

- **Node `24.15.0`** (`.nvmrc`; `nvm use`); range `^22.22.2 || ^24.15.0 || >=26.0.0`; **Node 25 rejected**;
  **npm 11** (`packageManager` `npm@11.18.0`; corepack ok).
- **Install from lockfile:** `npm ci`. No new deps without approval; no remote changes.
- **Gate:** `npm run verify` (typecheck → lint → test:coverage → build) + `npm run test:e2e`. Layered
  verification (FR6.3, unchanged requirements): `npm run verify:fast` (typecheck → lint → docs references →
  tracked secrets), `npm run verify:frontend` (coverage thresholds + static export), `npm run verify:backend`
  (full backend suite on a disposable loopback PostgreSQL; environment-gated suites stay skipped and a passing
  run is not full backend acceptance), `npm run verify:browser` (build + Playwright), `npm run verify:release`
  (all layers + `secrets:staged`). Playwright once:
  `node_modules/.bin/playwright install chromium webkit`. No `any` in `src/domain`/`src/data`. Prettier `npm run format`.
- Work **only inside this repository**.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

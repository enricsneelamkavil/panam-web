# AGENTS.md — Panam Web

Standalone, local-first personal-finance web app. React 19 + Next.js 16 (App Router, static export),
TypeScript strict, Dexie/IndexedDB, no backend in v1. **Independent product:** nothing at runtime or build
time requires the original iOS repository or any migration workspace; **no Git remote**; no new features.

Read `README.md`, `docs/08-decisions.md` (D-01…D-35), `docs/09-web-architecture.md`,
`docs/07-risks-and-issues.md`, and `docs/11-web-product-acceptance-checklist.md`. Product roadmap:
`docs/10-implementation-roadmap.md`. Financial rules: `docs/05-business-logic.md`. Model:
`docs/03-data-models.md`. Historical (not active requirements): `docs/archive/`.

## Hard rules

- **Do not rewrite application logic.** No behavior changes without an approved decision; document first.
  No new features. **Do not resume Phase 2.** No Phase 2/3+ implementation in restructuring tasks.
- **Do not modify anything outside this repository.** Never touch the original iOS repository or migration
  workspace. No external-repository documentation paths. No `git push`, no remote.
- **Retain legacy backup compatibility without new iOS dependencies.** v1 legacy JSON import + v1-compatible
  export + v2 strict (D-07); format-only contract.
- **Preserve financial rules, architecture decisions, known defects, and outstanding data-integrity risks.**
  D-09 corrections are intentional; no `parityMode`; no mandatory iOS parity. Don't claim unfinished work done.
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
- **D-30** static export, client-only, no backend in v1; any future server requires approval.
- **Routing/screens:** every new page under `src/app/` needs **Playwright E2E** coverage.
- Known original-app defects + outstanding risks documented (`docs/07-risks-and-issues.md`); never silently dropped.

## Migrations / persistence

Ordered `.upgrade()`; `meta.schemaVersion`; `SCHEMA_VERSIONS`; pure + tested (`migrations.test.ts`); no engine
lightweight-migration reliance; `/health` orphan scan + `rebuildEvents` + `repairOrphans`; restore snapshot+rollback.
No data-loss; no silent defaults without a report.

## Docs discipline

Active docs web-first + standalone; preserve known defects + risks + decisions; no mandatory iOS parity; no
migration-workspace refs; **don't delete historical docs**; keep `docs/archive/` intact; keep acceptance checklist
`docs/11-web-product-acceptance-checklist.md` current; verify in-repo reference resolution. (Verification reproducible via `npm run verify`.)

## Tooling / verify (pinned)

- **Node `24.15.0`** (`.nvmrc`; `nvm use`); range `^22.22.2 || ^24.15.0 || >=26.0.0`; **Node 25 rejected**;
  **npm 11** (`packageManager` `npm@11.18.0`; corepack ok).
- **Install from lockfile:** `npm ci`. No new deps without approval; no remote.
- **Gate:** `npm run verify` (typecheck → lint → test:coverage → build) + `npm run test:e2e`. Playwright once:
  `npx playwright install chromium webkit`. No `any` in `src/domain`/`src/data`. Prettier `npm run format`.
- Work **only inside this repository**.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

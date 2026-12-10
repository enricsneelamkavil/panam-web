# Panam Web

**Standalone, local-first personal finance tracker for the web.** React 19 + Next.js 16 (App Router,
static export), TypeScript strict, Dexie/IndexedDB persistence, no backend in v1. Panam Web is an
independent product: it does not require, read, or modify any original iOS application or any migration
workspace, and it has no Git remote. Existing **legacy backup compatibility is retained as a JSON format
contract** (see [Backup](#backup)); no new iOS dependency is introduced.

This repository is the complete web app plus its product documentation. Active docs are web-first and
self-contained in `docs/`; historical migration/audit material is preserved untouched in `docs/archive/`.

**Product direction:** functional feature parity before visual refinement. Reproduce every currently implemented
mobile feature at granular level where technically feasible; visual parity is not required; no novel product features.
Master checklist: `docs/13-functional-feature-checklist.md`. Archived mobile audit is functional reference only;
original iOS repository is not required.

## Current status

- **Phase 0 — scaffolding:** done. Strict TS, lint, tests, static build, responsive shell, theme, PWA
  manifest, boundary lint, `.env.example`, `AGENTS.md`.
- **Phase 1 — domain core:** done. Pure, tested `src/domain/` (entities/enums, integer-paise money,
  `Asia/Kolkata` dates/periods, balance, aggregation, split, lending, recurring, autopay, EMI/loan,
  investment, card, dues, replay, refund matcher, statement reconciler, event projector) with the D-09
  corrections applied (see `docs/08-decisions.md`).
- **Phase 2 — persistence, migrations, backup codecs:** **recovery checkpoint, not complete.** A committed
  checkpoint exists (`wip(data): Phase 2 persistence, migrations and backup codecs (recovery checkpoint)`)
  providing Dexie schema v1, ordered migrations, transactional repositories with cascades, `UnitOfWork`,
  derived `events` projection + `rebuildEvents`, integrity scans, encrypted `secrets`, and legacy **v1** +
  native **v2** backup codecs. **No Phase 2 implementation is part of the repository-restructuring task.**
- **Screens:** route shell with 57 static routes / 62 prerendered outputs; most screens are intentional
  placeholders pending functional-parity checkpoints. **Placeholders are not completed features.** No novel feature
  is added by documentation-only checkpoints.

Authoritative status and acceptance: `docs/10-implementation-roadmap.md` (web product roadmap) and
`docs/11-web-product-acceptance-checklist.md`. Known defects + outstanding data-integrity risks:
`docs/07-risks-and-issues.md`. **Verification (current tree, pinned Node 24.15.0, `npm ci` from lockfile):** `npm run verify`
**typecheck ✓ / lint ✓ / 281 tests passing (35 files, coverage ✓) / production build ✓ (62 static outputs)**;
`npm run test:e2e` **12/12 (Chromium + mobile Safari)**; `node scripts/check-docs-references.mjs` **all active-doc
references resolve**. Re-run locally to reproduce.

## Stack

| Concern          | Choice                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| Framework        | Next.js 16 (App Router, `output: "export"`, `trailingSlash`, unoptimized images)                        |
| UI               | React 19, Tailwind CSS 4, shadcn/ui-compatible owned primitives (Radix), Lucide icons                   |
| Language         | TypeScript 5.9, strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`                      |
| State            | Zustand for UI/session only; DB-derived data via live queries; no entity collections in stores (D-19)   |
| Persistence      | Dexie 4 / IndexedDB; repositories + `UnitOfWork`; ordered `.upgrade()` migrations; derived `events`     |
| Money            | integer paise (`Paise`); `Math.round(x*100)` at import boundary; display via `Intl` INR `en-IN` (D-02)  |
| Validation       | Zod (env, untrusted input, backup codecs)                                                               |
| Unit/integration | Vitest + Testing Library + jsdom + fake-indexeddb + fast-check                                          |
| E2E              | Playwright (Chromium + mobile Safari emulation) on a production static build                            |
| Backup           | Legacy **v1** import + v1-compatible export; native **v2** strict full-fidelity (D-07)                  |
| Security         | Encrypted `secrets` (AES-GCM, non-extractable key); strict CSP; tokens memory-only; no telemetry (D-23) |

## Requirements

- **Node `24.15.0`** pinned in `.nvmrc` (`nvm use`); allowed range `^22.22.2 || ^24.15.0 || >=26.0.0`
  (**Node 25 is rejected** by Vitest 5 + jsdom 31). Use the pinned version for any verification.
- **npm 11** (`packageManager: npm@11.18.0`; `corepack` supported).
- Install **from the existing lockfile**: `npm ci` (never `npm install` for CI verification).

```bash
nvm use            # Node 24.15.0
npm ci             # install from package-lock.json
cp .env.example .env.local   # optional; no secrets required for local-first use
npm run dev        # http://localhost:3000 → /today/
```

## Scripts

| Command                                   | Purpose                                                                 |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| `npm run dev`                             | Development server                                                      |
| `npm run build`                           | Production build → static export in `out/`                              |
| `npm run start`                           | Serve production build                                                  |
| `npm run typecheck`                       | `tsc --noEmit`                                                          |
| `npm run lint`                            | ESLint (Next core-web-vitals + TS + layer boundaries)                   |
| `npm run format` / `npm run format:check` | Prettier                                                                |
| `npm run test`                            | Vitest unit/component/integration                                       |
| `npm run test:coverage`                   | Vitest + v8 coverage                                                    |
| `npm run test:e2e`                        | Build static site, then Playwright (`npm run build && playwright test`) |
| `npm run verify`                          | typecheck → lint → test:coverage → build                                |

**Full gate:** `npm run verify` + `npm run test:e2e` on pinned Node 24.15.0.
Playwright browsers once: `npx playwright install chromium webkit`. E2E serves `out/` locally; no backend.
**E2E requirement:** every new page/screen added to `src/app/` must have Playwright coverage
(`e2e/`, `playwright.config.ts`); placeholders are covered by route-crawl E2E.

## Layout

```
src/
├── app/            # routes; (app) group owns responsive shell; static query-param detail routes (D-29); login
├── components/     # layout shell + owned shadcn UI primitives + placeholder + reference components
├── domain/         # pure financial logic (no React/Next/Dexie/Zustand/network) — see src/domain/README.md
│   ├── models/     # entities + enums (canonical)
│   ├── money.ts    # integer-paise arithmetic, parsing, largest-remainder
│   ├── dates.ts    # LocalDate + Instant, Asia/Kolkata, periods
│   ├── services/   # balance, aggregation, split, lending, recurring, autopay, emi, loan, investment, card, dues, replay, schedule
│   ├── import/     # refundMatcher, statementReconciler
│   ├── events/     # event projector
│   └── testing/    # factories + golden dataset
├── data/           # Dexie schema + migrations + repositories + UnitOfWork + integrity + backup codecs + encrypted secrets
│   ├── db/         # schema, migrations
│   ├── repositories/
│   ├── backup/     # v1 legacy + v2 codecs, restore, fixtures
│   ├── secrets/    # AES-GCM
│   └── testing/    # fake-indexeddb harness
├── state/          # Zustand stores (UI/session only) — see src/state/README.md
├── integrations/   # external adapters (empty scaffold) — see src/integrations/README.md
├── workers/        # web workers (empty scaffold) — see src/workers/README.md
└── lib/            # env, result, ids, logger, assert, utils
```

**Layer boundaries (ESLint `no-restricted-imports`):** `domain/` cannot import React/Next/Dexie/Zustand/UI;
presentation cannot import `@/data/db/*` or Dexie; UI cannot write Dexie directly (repositories only);
no cross-layer `any`. See `docs/09-web-architecture.md` §2.

### Conventions

- `src/lib/result.ts` — `Result<T, AppError>`; commands return results, do not throw across layers;
  `AppError.message` display-safe.
- `src/lib/ids.ts` — UUID v4 with non-secure-context fallback.
- `src/lib/logger.ts` — local-only, primitives-only, no network; silent in production except errors.
- `src/lib/assert.ts` — invariants + exhaustive-switch guards.
- `.money` utility class — tabular figures for aligned amounts.
- **Error handling:** `ValidationError`/`DomainError`/`NotFoundError`/`StorageError`/`IntegrationError`/
  `ImportError`; per-route `error.tsx` + `not-found`; transactional writes; all-or-nothing restore.

## Routing and static export

`next.config.ts`: `output: "export"`, `trailingSlash: true`, unoptimized images; fully static `out/`.
Root redirects to `/today/`.

**Entity references (D-29):** detail screens are static pages with query-parameter selectors, e.g.
`/flow/detail/?id=<transactionId>`, `/lending/detail/entry/edit/?personId=<id>&entryId=<id>`. No route uses a
dynamic path segment; IDs are validated in the browser before any storage lookup; missing/malformed → in-app
panel; unknown/deleted → shared not-found; extra params ignored, never echoed. See
`docs/09-web-architecture.md` §4.

## Backup

Retained **legacy backup compatibility, no new iOS dependency** (D-07):

- **v1 legacy import:** `panam_backup.json` `version:1`; permissive shape, strict values; rupees→paise;
  `backupID`→`id`; ISO→instant; `Asia/Kolkata`; FK resolve; duplicate `backupID` rejected; unknown keys
  reported; documented defaults for lossy fields (§ `docs/09-web-architecture.md` §14.1); full report;
  nothing silently discarded. Fixtures: `src/data/backup/fixtures/backup-v1-full.json`,
  `backup-v1-minimal.json`.
- **v1-compatible export (legacy):** exactly the legacy v1 mirror shape; rupees; UTC ISO; sorted keys;
  web-only extras omitted; `events` never exported. No original-app runtime required.
- **v2 (default):** strict `z.strictObject`, full fidelity, `schemaVersion`, deterministic; `events` rebuilt;
  round-trip golden test. Known v1 losses (`docs/07-risks-and-issues.md` G-07) are carried in v2.
- **Restore:** all-or-nothing; snapshot + rollback; `/health` integrity + `rebuildEvents` + `repairOrphans`.

## Environment

Only `NEXT_PUBLIC_*` reaches the browser; public Google configuration is read directly by the Google
integration. `NEXT_PUBLIC_GOOGLE_CLIENT_ID` empty until the Google phase (D-10). Never put secrets in env
committed files; secrets at rest use encrypted `secrets`, not `localStorage` (D-05/D-23).

## Browser support

Safari ≥ 16.4, Chrome/Edge ≥ 110, Firefox ≥ 115 ESR (Q-5). CI covers Chromium + mobile-Safari emulation;
Firefox + real iOS Safari need manual testing; voice degrades to text. No new iOS **product** dependency is
introduced; "Safari" means the web browser.

## Security & data integrity

Local-only; IndexedDB not encrypted at rest beyond OS profile (documented, G-27); secrets AES-GCM encrypted;
app lock is a UI gate; strict CSP; Zod on untrusted input; no analytics; no server in v1 (D-30). **Known
defects + outstanding data-integrity risks:** `docs/07-risks-and-issues.md`. Original-app known defects
preserved; D-09 corrections applied and tested; no `parityMode`. See
`docs/11-web-product-acceptance-checklist.md`.

## Documentation

Active (this repo, web-first, references resolve in-repo):

- `docs/03-data-models.md` — data model, signs, cascades, backup, known gaps
- `docs/05-business-logic.md` — financial rules, known defects + corrections (D-09)
- `docs/07-risks-and-issues.md` — known defects, outstanding data-integrity risks, open questions
- `docs/08-decisions.md` — architecture + product decisions D-01…D-35
- `docs/09-web-architecture.md` — web architecture, routing, persistence, backup, security, testing, deployment
- `docs/10-implementation-roadmap.md` — **functional-first web product roadmap**, 15 bounded modules, gates, checkpoints
- `docs/11-web-product-acceptance-checklist.md` — **web product acceptance checklist**
- `docs/12-performance-report.md` — persistence performance + known limitations
- `docs/13-functional-feature-checklist.md` — **master granular functional feature checklist**, original mobile behavior, current web status, acceptance, tests, platform limits

Historical (retained, not required, not active requirements): `docs/archive/` — original migration audit set
`01-feature-inventory`, `02-screen-navigation`, `03-data-models`, `04-local-storage-audit`, `05-business-logic`,
`06-native-dependencies`, `07-migration-gaps`, `08-migration-decisions`, `09-web-architecture`,
`10-implementation-roadmap`, `11-feature-parity-checklist`, `migration-project-agents`.
Active docs reference historical files under `docs/archive/…` where relevant. No active document requires any
path outside this repository.

**Instruction file:** `AGENTS.md` (project rules for coding agents; Next.js-version block maintained by `next dev`).

## Non-goals for this task

No pushing; no remote changes. No modification of any original iOS repository or migration workspace. No
application-logic rewrite in documentation-only checkpoints. **No Phase 2 standalone restart.** No novel product
features; functionality-first parity for currently implemented mobile features per `docs/13-functional-feature-checklist.md`.
No visual parity requirement. No restoration of known defects. No deletion of historical documentation.

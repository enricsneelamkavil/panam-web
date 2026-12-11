# Panam Web

**Standalone, local-first personal finance tracker for the web.** React 19 + Next.js 16 (App Router,
static export), TypeScript strict, and Dexie/IndexedDB persistence. The default/local mode needs no backend;
an optional cloud-connected mode adds the separately implemented Neon/PostgreSQL API, authenticated owner
workspaces, and cross-device synchronization while retaining IndexedDB for offline use. Panam Web is an
independent product: it does not require, read, or modify any original iOS application or any migration
workspace. Existing **legacy backup compatibility is retained as a JSON format contract** (see
[Backup](#backup)); no new iOS dependency is introduced.

This repository is the complete web app plus its product documentation. Active docs are web-first and
self-contained in `docs/`; historical migration/audit material is preserved untouched in `docs/archive/`.

**Product direction:** functional feature parity before visual refinement. Reproduce every currently implemented
mobile feature at granular level where technically feasible; visual parity is not required; no novel product features.
Master checklist: `docs/13-functional-feature-checklist.md`. Archived mobile audit is functional reference only;
original iOS repository is not required.

## Current status

- **Phase 0 — scaffolding:** done subset. Strict TS, lint boundary, responsive shell, theme, PWA manifest,
  `.env.example`, and `AGENTS.md` are present; remote CI remains deferred (D-32).
- **Phase 1 — domain core:** done. Pure, tested `src/domain/` (entities/enums, integer-paise money,
  `Asia/Kolkata` dates/periods, balance, aggregation, split, lending, recurring, autopay, EMI/loan,
  investment, card, dues, replay, refund matcher, statement reconciler, event projector) with the D-09
  corrections applied (see `docs/08-decisions.md`).
- **Phase 2 — persistence, migrations, backup codecs:** **recovery checkpoint, not complete.** The repository has
  Dexie schema versions, ordered migrations, transactional repositories/cascades, `UnitOfWork`, derived `events` +
  `rebuildEvents`, integrity scans, encrypted `secrets`, and legacy v1 + native v2 codecs. Restore uses one
  all-store `rw` transaction with failure abort and no post-commit rollback. `repairOrphans` is not implemented.
- **Screens:** 59 `page.tsx` route files. Several modules are partially functional, but no module is broadly
  “verified”; placeholders are not completed features. Current module/limitation status is in
  `docs/14-known-issues.md`.
- **Cloud-connected mode:** the approved Neon direction and B1–B5 implementation exist under `backend/`. It is
  optional (`NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`), retains the static export and IndexedDB offline replica, and is not
  claimed to have completed a production authoritative-ledger cutover. S1.2 provides reversible backend containment;
  key-retirement/remediation status remains open in `docs/14-known-issues.md`.
- **FR2 cleanup:** FR2.1 removed tracked generated review screenshots and now ignores regenerated output; FR2.2
  removed `date-fns`/`date-fns-tz` and the unused `src/lib/env.ts`; FR2.3 removed verified unused props/exports.

Authoritative status and acceptance: `docs/10-implementation-roadmap.md` (web product roadmap) and
`docs/11-web-product-acceptance-checklist.md`. Known defects + outstanding data-integrity risks:
`docs/07-risks-and-issues.md` and `docs/14-known-issues.md`.

**Verification evidence is qualified rather than restated as current:** FR1 ran typecheck and lint successfully and
confirmed the 424-item checklist count, but did not run the test suite, coverage, build, or E2E. A supplied checkpoint
reported 464 tests across 71 files and 79.72% branch coverage against the retained 80% threshold; that result was not
reproduced in FR1 or this documentation cleanup. Re-run the pinned local gate to obtain current results.

## Stack

| Concern          | Choice                                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework        | Next.js 16 (App Router, `output: "export"`, `trailingSlash`, unoptimized images)                                                                                           |
| UI               | React 19, Tailwind CSS 4, shadcn/ui-compatible owned primitives (Radix), Lucide icons                                                                                      |
| Language         | TypeScript 5.9, strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`                                                                                         |
| State            | Zustand for UI/session only; DB-derived data via live queries; no entity collections in stores (D-19)                                                                      |
| Persistence      | Dexie 4 / IndexedDB offline replica; repositories + `UnitOfWork`; ordered `.upgrade()` migrations; derived `events`; optional owner-scoped Neon PostgreSQL cloud workspace |
| Money            | integer paise (`Paise`); `Math.round(x*100)` at import boundary; display via `Intl` INR `en-IN` (D-02)                                                                     |
| Validation       | Zod (env, untrusted input, backup codecs)                                                                                                                                  |
| Unit/integration | Vitest + Testing Library + jsdom + fake-indexeddb + fast-check                                                                                                             |
| E2E              | Playwright (Chromium + mobile Safari emulation) on a production static build                                                                                               |
| Backup           | Legacy **v1** import + v1-compatible export; native **v2** strict full-fidelity (D-07)                                                                                     |
| Security         | Local encrypted `secrets` (AES-GCM, non-extractable key); optional server-side vault/owner isolation; strict CSP; no telemetry (D-23)                                      |

## Requirements

- **Node `24.15.0`** pinned in `.nvmrc` (`nvm use`); allowed range `^22.22.2 || ^24.15.0 || >=26.0.0`
  (**Node 25 is rejected** by Vitest 5 + jsdom 31). Use the pinned version for any verification.
- **npm 11** (`packageManager: npm@11.18.0`; `corepack` supported).
- Install **from the existing lockfile**: `npm ci` (never `npm install` for CI verification).

```bash
nvm use            # Node 24.15.0
npm ci             # install from package-lock.json
cp .env.example .env.local   # optional; no secrets required for local-mode use
npm run dev        # http://localhost:3000 → /today/
```

Cloud mode additionally requires the server-only configuration documented in `docs/backend-b1-setup.md` and the
`NEXT_PUBLIC_PANAM_CLOUD_AUTH=true` build flag. Do not put server secrets in `NEXT_PUBLIC_*` variables.

## Scripts

| Command                                   | Purpose                                                                      |
| ----------------------------------------- | ---------------------------------------------------------------------------- |
| `npm run dev`                             | Development server                                                           |
| `npm run build`                           | Production build → static export in `out/`                                   |
| `npm run start`                           | Serve production build                                                       |
| `npm run typecheck`                       | `tsc --noEmit`                                                               |
| `npm run lint`                            | ESLint (Next core-web-vitals + TS + layer boundaries)                        |
| `npm run format` / `npm run format:check` | Prettier                                                                     |
| `npm run test`                            | Vitest unit/component/integration                                            |
| `npm run test:coverage`                   | Vitest + v8 coverage                                                         |
| `npm run test:e2e`                        | Build static site, then Playwright (`npm run build && playwright test`)      |
| `npm run test:e2e:playwright`             | Playwright only, reusing an existing `out/` export                           |
| `npm run docs:check`                      | In-repo documentation reference resolution                                   |
| `npm run verify`                          | typecheck → lint → test:coverage → build (unchanged)                         |
| `npm run verify:fast`                     | typecheck → lint → docs:check → secrets:tracked                              |
| `npm run verify:frontend`                 | Domain/component coverage → static export build                              |
| `npm run verify:backend`                  | Full backend suite on a disposable loopback PostgreSQL                       |
| `npm run verify:browser`                  | Alias of `test:e2e` (build + Playwright)                                     |
| `npm run verify:release`                  | verify:fast → secrets:staged → verify:frontend → verify:backend → Playwright |

### Verification workflow (FR6.3)

Run on pinned Node 24.15.0 (`.nvmrc`; `nvm use`). Each layer is separate so a change only pays for
what it can break. Existing `npm run verify` / `npm run test:e2e` are unchanged.

| Command                   | Purpose                                                                                                                                                                                         | Prerequisites                                                                               | Limitations                                                                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run verify:fast`     | Static checks: TypeScript, ESLint boundaries, doc references, tracked secrets                                                                                                                   | `npm ci`; seconds-scale                                                                     | No tests, no build; `secrets:staged` is still run separately before committing                                                                                                               |
| `npm run verify:frontend` | Domain/component suite with the unchanged coverage thresholds (85/85/80/85 on `src/domain/**`) + static export in `out/`                                                                        | `npm ci`; Playwright not needed                                                             | No backend, no browser; Turbopack bind failure on this machine requires the documented Webpack fallback when used                                                                            |
| `npm run verify:backend`  | Full backend suite (all suites matched by `backend/vitest.config.ts`) serially on a fresh trust-auth PostgreSQL cluster (temp dir, `127.0.0.1`, migrations + runtime roles, deleted afterwards) | Local PostgreSQL server binaries (`PANAM_VERIFY_PG_BIN` or Homebrew/Postgres.app), `npm ci` | Environment-gated suites (isolated Neon / object storage / Gmail) stay **skipped** and are reported; a passing run is **not** full backend acceptance (`docs/14-known-issues.md` §S1.2/§CR6) |
| `npm run verify:browser`  | Build, then Playwright against the exported `out/` without a backend                                                                                                                            | `npm ci`; Playwright browsers once: `node_modules/.bin/playwright install chromium webkit`  | Cloud-export specs and PostgreSQL-backed durability specs skip unless the documented CR3/CR4 environment is provided; skips are reported, not failures                                       |
| `npm run verify:release`  | All layers in order + `secrets:staged` (the pre-commit secret scan)                                                                                                                             | Everything above                                                                            | Still excludes hosted verification (S1.2 containment, CR6), live Gmail and real-data cutover                                                                                                 |

The standard local E2E gate serves `out/` without a
backend; cloud acceptance is separate and uses the documented isolated services.
**E2E requirement:** every new page/screen added to `src/app/` must have Playwright coverage
(`e2e/`, `playwright.config.ts`); placeholders are covered by route-crawl E2E.

## Layout

```
backend/           # optional Neon Function API: auth, sync, imports, private object storage
src/
├── app/            # routes; (app) group owns responsive shell; static query-param detail routes (D-29); login
├── components/     # layout shell + owned shadcn UI primitives + feature screens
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
├── integrations/   # local Google, PDF/OCR, voice, Upstox, and app-lock adapters
├── workers/        # web-worker scaffold — see src/workers/README.md
└── lib/            # result, ids, logger, assert, route/cloud contracts, utils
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
- **Restore:** all-or-nothing; parse-first, then one all-store `rw` transaction performs clear/import/`rebuildEvents`/
  structural verification; any failure aborts. There is **no post-commit rollback** (`rollbackTo` is absent), and
  `repairOrphans` is not implemented; `/health` exposes read-only integrity scans plus `rebuildEvents`.

## Environment

Only `NEXT_PUBLIC_*` reaches the browser; public Google configuration is read directly by the Google
integration. `NEXT_PUBLIC_GOOGLE_CLIENT_ID` is optional for local Google integrations. Cloud mode is explicitly
enabled with `NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`; its server-only database, OAuth, vault, storage, and containment
variables are documented in `docs/backend-b1-setup.md` and `backend/.env.example`. The removed
`src/lib/env.ts` module is not part of the current build. Never put secrets in committed env files; local secrets at
rest use encrypted `secrets`, not `localStorage` (D-05/D-23).

## Browser support

Safari ≥ 16.4, Chrome/Edge ≥ 110, Firefox ≥ 115 ESR (Q-5). CI covers Chromium + mobile-Safari emulation;
Firefox + real iOS Safari need manual testing; voice degrades to text. No new iOS **product** dependency is
introduced; "Safari" means the web browser.

## Security & data integrity

Local mode keeps the ledger in IndexedDB, which is not encrypted at rest beyond the OS profile (documented,
G-27); local `secrets` are AES-GCM encrypted. Optional cloud mode adds server-side session/owner validation, RLS,
private object storage, and a server vault; it does not make the cloud database an independent backup. App lock is a
**UI gate only**: an encrypted stored passphrase does not encrypt IndexedDB. Strict CSP, Zod on untrusted input, and
no telemetry remain in force. The S1.2 containment switch provides a reversible generic-503 backend response when
enabled, but does not prove key rotation or complete incident remediation. **Known defects + outstanding
data-integrity risks:** `docs/07-risks-and-issues.md` and `docs/14-known-issues.md`. Original-app known defects are
preserved; D-09 corrections remain authoritative; no `parityMode`. See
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
- `docs/14-known-issues.md` — current incomplete work, blockers, audit findings, and deferred verification
- `docs/15-login-first-cloud-architecture.md` — **CL1 login-first cloud architecture plan** (decisions D-CL-01…09 + CL1–CL12 sequence)
- `docs/backend-implementation-plan.md` — approved B0 cloud direction and implemented B1–B5 status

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

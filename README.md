# Panam — web application

Local-first personal finance tracker, rebuilt from the SwiftUI iOS app at
`/Users/286013/Downloads/Panam`.

> **Status: Phase 0/1 scaffolding only.** Routes and the responsive shell exist; there is no
> financial logic, persistence, authentication, or Google/AI integration yet. The iOS source is
> read-only and is never imported or modified by this project.

## Stack

| Concern             | Choice                                                                             |
| ------------------- | ---------------------------------------------------------------------------------- |
| Framework           | Next.js 16 (App Router, static export)                                             |
| UI                  | React 19, Tailwind CSS 4, shadcn/ui primitives, Lucide icons                       |
| Language            | TypeScript 5.9, strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` |
| State (later)       | Zustand for UI/session only                                                        |
| Persistence (later) | Dexie / IndexedDB                                                                  |
| Charts (later)      | Recharts                                                                           |
| Validation          | Zod                                                                                |
| Unit tests          | Vitest + Testing Library + jsdom                                                   |
| E2E                 | Playwright (Chromium + mobile Safari emulation)                                    |

Approved decisions live in `../migration-docs/08-migration-decisions.md`.

## Requirements

- Node `^22.22.2 || ^24.15.0 || >=26.0.0`. The pinned version is in `.nvmrc` (24.15.0).
- npm 11.

Vitest 5 and jsdom 31 do not support odd-numbered Node releases, so Node 25 fails. Use Node 24 LTS:

```bash
nvm use
```

## Setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open <http://localhost:3000>. The root redirects to `/today/`.

## Scripts

| Command              | Purpose                                                       |
| -------------------- | ------------------------------------------------------------- |
| `npm run dev`        | Development server                                            |
| `npm run build`      | Production build → static export in `out/`                    |
| `npm run typecheck`  | `tsc --noEmit`                                                |
| `npm run lint`       | ESLint (Next core-web-vitals + TypeScript + layer boundaries) |
| `npm run format`     | Prettier write                                                |
| `npm run test`       | Vitest unit/component tests                                   |
| `npm run test:watch` | Vitest watch mode                                             |
| `npm run test:e2e`   | Build the static site, then run Playwright                    |
| `npm run verify`     | typecheck → lint → unit tests → build                         |

Playwright browsers must be installed once:

```bash
npx playwright install chromium webkit
```

The E2E suite serves `out/` with `python3 -m http.server 3100` and does not require a backend.

## Layout

```
src/
├── app/                 # routes; (app) group owns the responsive shell
├── components/
│   ├── layout/          # shell, navigation, theme toggle
│   ├── ui/              # shadcn primitives (owned source)
│   └── placeholder-page.tsx
├── domain/              # pure financial logic (Phase 1 of the roadmap; empty)
├── data/                # Dexie schema + repositories (Phase 2; empty)
├── state/               # Zustand stores (Phase 3; empty)
├── integrations/        # Google / AI / PDF / OCR adapters (Phases 8–9; empty)
├── workers/             # PDF and OCR workers (Phase 8; empty)
└── lib/                 # env, result, ids, logger, assert, utils
```

Layer boundaries are enforced with ESLint `no-restricted-imports`: `domain/` cannot import React,
Next, Dexie, Zustand, or UI code, and presentation cannot import `@/data/db/*` or Dexie.

### Conventions in place

- `src/lib/result.ts` — `Result<T, AppError>`. Commands return results, they do not throw across
  layers. `AppError.message` is display-safe by contract.
- `src/lib/ids.ts` — UUID v4 identifiers with a non-secure-context fallback.
- `src/lib/logger.ts` — local-only, primitives-only context, no network, silent in production
  except errors.
- `src/lib/assert.ts` — programmer invariants and exhaustive-switch guards.
- `.money` utility class — tabular figures for aligned amounts.

## Routing and static export

`next.config.ts` sets `output: "export"`, `trailingSlash: true`, and unoptimized images. The build
emits a fully static `out/`.

**Known limitation (needs a decision before Phase 4):** entity detail routes use dynamic path
segments (`/flow/[transactionId]`, `/accounts/[accountId]`, …). A static export must pre-render
every path, but entity IDs exist only in the user's browser. The scaffolding therefore generates a
single sentinel page per dynamic route (`/flow/sample/`). Direct visits to other IDs will 404.
Before Phase 4 we must choose one of:

1. move entity selectors into query parameters (`/flow/detail?id=…`), which are static-export safe;
2. host the export behind a static-server rewrite/SPA fallback for detail paths;
3. reconsider the static-export requirement.

See `../migration-docs/09-web-architecture.md` §4.1 and §18.

## Browser support

Safari ≥ 16.4, Chrome/Edge ≥ 110, Firefox ≥ 115 ESR (decision Q-5). CI covers Chromium and
mobile-Safari emulation only. Firefox and real iOS Safari still need manual testing each phase;
voice capture (Phase 8) has no Firefox support and must degrade to text.

## Environment

Only `NEXT_PUBLIC_*` values reach the browser. Zod validates them at import time
(`src/lib/env.ts`). `NEXT_PUBLIC_GOOGLE_CLIENT_ID` is intentionally empty until the Google phase.

## Phase status

| Area                                            | State                                      |
| ----------------------------------------------- | ------------------------------------------ |
| Tooling, strict TS, lint, tests, static build   | Done                                       |
| `lib/` primitives (result, ids, logger, assert) | Done                                       |
| Responsive shell and route placeholders         | Done                                       |
| Theme tokens, light/dark                        | Done                                       |
| PWA manifest and icons                          | Foundation only; service worker in Phase 3 |
| Domain, persistence, screens, integrations      | Not started                                |

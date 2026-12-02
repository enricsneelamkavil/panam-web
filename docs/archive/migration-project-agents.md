# AGENTS.md — Panam Web Migration

Permanent project instructions. Read this file before any work in this repository.

## 1. Project

- **Project name:** Panam.
- **Original iOS application:** `/Users/286013/Downloads/Panam`.
- **Web application directory:** `web-app/` (does not exist yet; created in Phase 0/1).
- **Migration documentation directory:** `migration-docs/`.

The goal is a fully functional, responsive, local-first web application with feature parity to the iOS app. The iOS app remains the behavioural reference.

## 2. Source of truth

All 11 documents in `migration-docs/` are the source of truth:

| Doc                              | Subject                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------- |
| `01-feature-inventory.md`        | Feature domains F-01…F-35 and all 40 view files                                 |
| `02-screen-navigation.md`        | Launch states, tabs, every navigation path                                      |
| `03-data-models.md`              | 16 SwiftData models, relationships, delete rules                                |
| `04-local-storage-audit.md`      | SwiftData store, UserDefaults, Keychain, Drive backup                           |
| `05-business-logic.md`           | Balances, splits, lending, cards, recurring, EMI/loans, aggregation, scheduling |
| `06-native-dependencies.md`      | Frameworks, packages, permissions, entitlements                                 |
| `07-migration-gaps.md`           | Gaps G-01…G-30 and risks                                                        |
| `08-migration-decisions.md`      | Decisions D-01…D-28 and approval record                                         |
| `09-web-architecture.md`         | Layers, routes, TypeScript models, Dexie schema, security, testing              |
| `10-implementation-roadmap.md`   | Phases 0–12, gates, acceptance criteria                                         |
| `11-feature-parity-checklist.md` | Per-feature, per-screen, per-integration parity status                          |

If code and documentation disagree, stop and raise it. Do not silently "fix" behaviour by guessing.

## 3. Hard constraints

1. **The original iOS source at `/Users/286013/Downloads/Panam` is strictly read-only.**
   Never modify, rename, move, or delete anything there. Reading and searching are allowed.
2. **Follow the approved architectural decisions** in `08-migration-decisions.md`.
   Do not re-litigate settled decisions. If a decision must change, ask first.
3. **Do not invent features.** Do not add behaviour that is not in the audit unless it is an explicitly approved decision.
4. **Do not silently remove functionality.** Anything dropped must be recorded in `11-feature-parity-checklist.md` and approved.
5. **Follow the implementation roadmap in sequence** (`10-implementation-roadmap.md`).
   Do not start a phase before its dependencies pass their gate.
6. **Preserve financial accuracy and data integrity.**
   Money is integer paise. Source entities are authoritative; `events` is a derived projection. All writes go through the repository/`UnitOfWork` layer.
7. **Implement responsive mobile, tablet, and desktop layouts** for every screen.
8. **Never expose credentials or sensitive financial information.**
   No tokens in `localStorage`, no secrets in logs, no amounts or notes in telemetry, no financial data sent to a network endpoint the user did not explicitly invoke.
9. **Test every implemented feature.** Unit tests for domain logic, integration tests for persistence, E2E for user journeys (see `09` §17 and `10` phase gates).
10. **Update the feature parity checklist after verification.** A row only becomes Full when its phase acceptance criteria pass.
11. **Do not mark incomplete or untested functionality as complete.**
    Use Partial / Deferred / Blocked honestly and state the reason.
12. **Ask for approval before introducing architectural changes.**
    New dependencies, new layers, new server endpoints, schema-breaking changes, or deviations from `09` require sign-off.

## 4. Approved decisions in force

These were approved on 2026-12-01 and are binding for v1:

- Stack: Next.js App Router, React, TypeScript strict, Tailwind, shadcn/ui, Lucide, Recharts, Zustand, Dexie/IndexedDB, Zod, Vitest, Playwright, plus date-fns, Serwist, pdfjs-dist, tesseract.js, fast-check, React Hook Form, DOMPurify, axe.
- No backend in v1. Google OAuth uses the GIS browser token model (no refresh token, re-consent after reload).
- AI parsing is deterministic-first with a pluggable provider, `none` by default.
- Backup: v2 full-fidelity export by default, plus an iOS-compatible v1 export.
- Net worth: show both figures, explicitly labelled.
- Fix all six identified iOS defects (D-09); do not ship a `parityMode` flag in v1.
- Out of v1 scope: finance chat, insurance module, Web Push.
- Open: D-11 (Gmail public-launch posture). It blocks only verified public Gmail import, not development.

Phase 0 prerequisites were resolved on 2026-12-01 (`08` §8, `09` §20): the owner controls the existing Google Cloud project (same-project cross-client Drive access still needs a Phase 9 spike); financial records rely on OS-profile protection with encrypted secrets only; browser floor is Safari 16.4, Chrome/Edge 110, Firefox 115 ESR; design target is ~50k transactions; distribution is personal/local until compliance work is done.

## 5. Working rules for agents

- Read the relevant migration document before touching a feature.
- Prefer the dedicated tools; keep changes consistent with existing structure and naming.
- Every new screen must map to a route in `09` §4.1 and a row in `11`.
- Every new domain rule needs a test and a reference to the doc section it implements.
- Never commit generated secrets, `.env` files, or real financial data.
- When blocked by an unanswered decision, stop and ask rather than choosing silently.

## 6. Repository layout (target)

```
Application-Migration/
├── AGENTS.md              # this file
├── migration-docs/        # 01–11, source of truth
├── web-app/               # Next.js application (not yet created)
└── ios-source/            # empty placeholder; iOS source lives in Downloads/Panam
```

Do not initialize Next.js or install dependencies until the roadmap's Phase 0 gate is explicitly started.

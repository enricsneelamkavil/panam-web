# `src/data` — persistence

Dexie schema, repositories, live queries, and backup codecs. Added in roadmap Phase 2.

**Rules**

- Repositories own transactions and cascade semantics.
- UI never imports `@/data/db/*` directly (enforced by ESLint).
- Source entities are authoritative; `events` is a derived projection rebuilt in the same write
  transaction (D-01).
- See `migration-docs/09-web-architecture.md` §6 and §14.

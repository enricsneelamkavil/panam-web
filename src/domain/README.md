# `src/domain` — pure business logic

This layer owns entities, enums, money arithmetic, period resolution, aggregation, generators,
matchers, and projections. It is added in roadmap Phase 1 (domain core).

**Rules**

- No React, Next.js, Dexie, Zustand, Recharts, or network access (enforced by ESLint).
- Money is integer paise; dates are an instant plus a `localDate`.
- Every rule must be testable without a browser.
- See `migration-docs/09-web-architecture.md` §2, §5, §7 and `05-business-logic.md`.

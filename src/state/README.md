# `src/state` — UI and session state

Zustand stores for session, lock, UI preferences, privacy masking, restore progress, and toasts.

**Rule:** a store must never hold entity collections; those come from `useLiveQuery` (D-19).
Store definitions begin in Phase 3. See `migration-docs/09-web-architecture.md` §9.

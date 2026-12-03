# `src/state` — UI and session state

Zustand stores for session, lock, UI preferences, privacy masking, restore progress, and toasts when used.

**Rule:** a store must never hold entity collections; those come from repositories/live queries (D-19).
FP-1.1 adds `AppInitProvider` (`app-init.tsx`): application initialization + restore coordination; no raw DB in
presentation; onboarding writes use `runUnitOfWork` + `settingsRepository`; no entity collections. `AppShell`
consumes `useAppInit`. No app-lock mechanism is implemented in FP-1.1. See `docs/09-web-architecture.md` §9.

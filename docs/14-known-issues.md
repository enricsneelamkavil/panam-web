# 14 — Known Issues & Deferred Work

Concise tracker for current known failures, blocked items, and deferred work per updated
development priorities. Does **not** replace `docs/07-risks-and-issues.md` (preserved known
defects + outstanding risks); this file records currently observed incomplete work. No silent drops.

## FP-1.2 PWA / offline — NOT complete (stopped per priority change)

PWA implementation is preserved as recoverable WIP (`public/sw.js`, `public/offline.html`,
`scripts/generate-sw-precache.mjs`, `src/state/service-worker.tsx`, offline/update UI,
`out/sw-precache.json` build step, `e2e/offline-pwa.spec.ts`, `e2e-pw` `updateTx`/`removeTx`).
FP-1.2 was **not** marked complete; service-worker race/WebKit debugging intentionally stopped.
Not committed-green; offline-production E2E not green.

### Four failing E2E tests (`npm run test:e2e -- e2e/offline-pwa.spec.ts`, Chromium + mobile Safari)
1. `[chromium] initial online load registers service worker, caches shell, offline reload/navigation preserves onboarding` — onboarding click `<html> intercepts pointer events`.
2. `[chromium] service-worker update removes obsolete caches and preserves IndexedDB data` — obsolete `panam-old-test-cache` cleanup / `caches.keys()` race.
3. `[mobile-safari] initial online load registers service worker, caches shell, offline reload/navigation preserves onboarding` — WebKit `TypeError: Load failed` / navigation races.
4. `[mobile-safari] service-worker update removes obsolete caches and preserves IndexedDB data` — WebKit SW re-registration / cache-cleanup race.
   (Offline representative repository CRUD test passes on both browsers.)

### Observed hydration error
- `Minified React error #418` (hydration mismatch) observed in an ad-hoc Chromium probe on `/today`;
  also surfaces as `<html> intercepts pointer events`. Not fully diagnosed; deferred. See FP-1.2 above.

### Service worker
- If the incomplete service worker interferes with normal app development, its registration can be
  disabled temporarily **without deleting** `public/sw.js` / implementation. Currently left registered.

## Deferred
- **FP-1.3 app lock / privacy** — deferred; not started. `docs/08 D-05/D-06`, `FP-AS-012`, `FP-AS-022..FP-AS-027`, `docs/13-functional-feature-checklist.md`, `docs/11-web-product-acceptance-checklist.md`, `useLockStore`; no invented recovery; app lock is not encryption.
- **Comprehensive testing, security, performance, production hardening, cross-browser, a11y audit** — moved to final verification stage per updated priorities; not per-module now.
- Phase 2 persistence gates (`docs/13-functional-feature-checklist.md` §5, `docs/11-web-product-acceptance-checklist.md` §Persistence sign-off): **not complete**; no `repairOrphans`; no rollback; no silent repair. No automatic orphan repair.

## Notes
- FP-1.1 onboarding regression fix preserved (`38cacf9`); `onboardingCompleted` persistence intact; `424` checklist count unchanged.

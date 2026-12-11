# 17 — CL7.0 offline authorization policy and gaps

**Status:** review only. No production code, database, synchronization protocol, authentication design,
dependency, credential, hosted service, deployment, or push change. This checkpoint records the existing
implementation and the decisions required before CL7 implementation. The 424 entries in
[docs/13-functional-feature-checklist.md](13-functional-feature-checklist.md) are unchanged.

**Review base:** `93d7bfd` (`CL6: implement safe workspace conflict resolution`) on
`cloud-cl7-offline-policy`. CL5 (`d073199`) and S1.2 (`6160bf1`) are ancestors. The tree was clean before
this document. Focused review tests passed **62/62** on Node 24.15.0:

- `src/state/cloud-workspace.test.tsx`
- `src/components/google/cloud-login.test.tsx`
- `src/data/repositories/cloud-workspace.test.ts`
- `src/data/repositories/workspace-conflict.test.ts`

No offline authorization rebuild is required. The findings below distinguish source-verified behaviour,
existing/recorded tests, and unverified scenarios.

---

## 1. Current authorization lifecycle

Cloud mode is enabled only by `NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`
(`src/lib/cloud-session.ts` `cloudAuthEnabled`). Local mode retains its own onboarding path.

1. **Entry.** `/login/` uses `CloudLogin`
   (`src/components/google/cloud-login.tsx` `CloudLogin`). It calls
   `readCloudAuthorization()` (`src/lib/cloud-session.ts` `readCloudAuthorization`). Online `401`
   means signed out and shows Google first, guest second. A valid online session routes to the protected
   app without a sign-in flash.
2. **Online server validation.** `readCloudSession()` requests `GET /api/session`
   (`src/lib/cloud-session.ts` `readCloudSession`). `backend/index.ts` validates every non-auth route
   through `auth.api.getSession`, then `GET /api/session` returns `currentOwner`
   (`backend/auth.ts` `currentOwner`). The latter locks and checks the live identity and session row and
   returns `{ ownerId, guest, expiresAt }`.
3. **Workspace resolution.** The protected route layout wraps the shell in `WorkspaceGate`
   (`src/app/(app)/layout.tsx`; `src/state/cloud-workspace.tsx` `CloudWorkspace`). It resolves the
   device legacy binding and per-owner selection (`src/data/repositories/local-workspace.ts`
   `legacyWorkspaceOwner`, `downloadedWorkspaceSelection`), an installed owner cache
   (`src/data/repositories/cloud-workspace.ts` `hasDownloadedWorkspace`), hydration/bootstrap, or the
   explicit conflict review. The financial shell mounts only after authorization and the selected
   database is ready (`AppInitProvider` + `WorkspaceReady`).
4. **Offline authorization.** Offline access uses `offlineCloudSession()`
   (`src/lib/cloud-session.ts`): a `localStorage` marker, a matching `panam_offline_owner` cookie, and
   an unexpired `expiresAt`. It authorizes no server request. It is accepted only when the owner’s cloud
   cache is installed and selected (`CloudWorkspace`); enrollment, hydration, migration, review and sync
   remain online operations.
5. **Revalidation.** `CloudWorkspace` revalidates on mount, focus, online, sign-out/storage events,
   same-tab invalidation, page restore, and a local expiry timer. The sync scheduler runs separately in
   `src/state/use-workspace-sync.ts` but every push/pull is authenticated and owner-matched by the
   server.

## 2. Exact expiry and renewal behaviour

The current offline window is **the remaining lifetime of the server-issued session**, not a separate
offline duration and not a rolling window from the last app use.

- `setupAuth` (`backend/auth.ts`) sets `session.cookieCache.enabled=false` but does **not** set
  `expiresIn`, `updateAge`, or `disableSessionRefresh`.
- The pinned Better Auth dependency is `1.7.29` (`package-lock.json`). Its installed session
  configuration defaults are `expiresIn=604800` seconds and `updateAge=86400` seconds — seven days and
  one day. The review inspected the installed dependency’s `sessionConfig` and session-refresh route.
- Panam calls `auth.api.getSession({ headers, query: { disableRefresh: true } })`
  (`backend/index.ts`) before protected routes, including `GET /api/session`
  (`backend/index.ts` `GET /api/session`). Better Auth treats `disableRefresh` as “do not update the
  session” (`src/components/...` not involved; installed Better Auth `api/routes/session`). Therefore
  ordinary Panam focus/online/session checks do **not** extend the session.
- A new seven-day session is created by sign-in, Google callback, or guest recovery. `sign-out`
  invalidates it. The one-day Better Auth `updateAge` is ineffective through Panam because of the
  explicit `disableRefresh: true`.
- `rememberCloudSession()` (`src/lib/cloud-session.ts`) stores the marker and cookie only when
  `expiresAt` is in the future. `offlineCloudSession()` requires `expiresAt > Date.now()` and the cookie
  value to equal `ownerId`. When the protected gate opens a selected cloud workspace online, it calls
  `rememberCloudSession(session)` (`src/state/cloud-workspace.tsx`); selecting the original local
  workspace stores no offline marker.
- Consequently, an owner who enrolls at session day 6 has roughly one day of offline access, not a fresh
  seven days. An owner can also be required to sign in again while actively using the app after seven
  days from issuance.

The exact seven-day value is currently an implicit Better Auth default. It is source-verified for this
locked dependency, but it is not an explicit, owner-ratified product policy.

## 3. Offline cold launch, reload and reconnect

**Cold launch and reload.** The service worker caches the static shell/assets only; it does not cache
`/api/*` or IndexedDB (`public/sw.js`, `src/state/service-worker.tsx`). On an authorized offline cold
launch or reload, `CloudWorkspace` uses the valid marker and opens only the already installed, selected
owner cache. It does not download, hydrate, enroll, migrate, or review. `AppInitProvider` opens that
database before mounting financial content. Existing focused and browser tests cover the authorized
offline cache path and denial after marker expiry/sign-out; full cold-restart service-worker coverage
remains subject to the FP-1.2/FR6.2 limits recorded in
[docs/14-known-issues.md](14-known-issues.md#fp-12-pwa--offline--not-complete-stopped-per-priority-change).

**Reconnect.** The `online` event revalidates authorization. A valid same-owner session restores/keeps
access and rewrites the marker only when a cloud workspace remains selected. `401` clears the marker and
requires sign-in. The sync scheduler resumes and sends queued commands only from the selected cloud
database; the server again checks the live session and `x-panam-workspace-owner`. A transient
authorization-service failure does not fall back to offline access.

## 4. Expiry, sign-out and account changes

- **Expiry timer.** `CloudWorkspace` schedules invalidation from `expiresAt`
  (`src/state/cloud-workspace.tsx` `validate`/`invalidate`). It clears the marker, aborts in-flight
  authorization work, hides the workspace and revalidates. Offline expiry results in
  “Connect to the internet to verify your session.” Online expiry routes to sign-in.
- **Sign-out.** A successful `POST /api/auth/sign-out` through `cloudAction()`
  (`src/lib/cloud-session.ts`) clears the marker and cookie, dispatches the same-tab invalid event and
  writes the `panam.cloud.signed-out` localStorage event. Other tabs invalidate on the storage event. The
  cloud cache, original workspace, device bindings and queues remain. This matches D-CL-05.
- **Account change.** Owner identity is part of every server check and header comparison
  (`backend/index.ts`; `backend/auth.ts` `currentOwner`). Client caches are named
  `panam-cloud-<ownerId>`, and device selection keys are per owner
  (`src/data/repositories/local-workspace.ts`). A changed owner aborts workspace operations through
  `WorkspaceSessionChanged` and opens the other owner’s selected cache only after its own
  authorization. A second owner does not receive the first owner’s queue or data through normal UI
  paths.
- **Restored pages.** `pagehide` with `persisted=true` synchronously hides the protected view;
  `pageshow` revalidates before it can reappear
  (`src/state/cloud-workspace.tsx` `onPageHide`/`onPageShow`). This is covered by
  `src/state/cloud-workspace.test.tsx`.

## 5. Network failure versus authentication rejection

`readCloudAuthorization()` distinguishes the two cases:

- Online `401` is an explicit rejection and takes precedence over any offline marker: the gate clears
  the marker and requires sign-in.
- A fetch-level `TypeError` is treated as a connection failure and falls back to a valid offline marker.
  Without one, the gate remains locked with a connect message.
- Other HTTP failures (`403`, `503`, malformed responses, etc.) become retryable errors. They do **not**
  silently authorize offline access. `CloudLogin` similarly distinguishes service unavailability from a
  failed sign-in attempt.
- Sync transport `401` and owner mismatch `409` map to `session`
  (`src/data/repositories/workspace-sync.ts` `resultFor`), dispatch
  `cloudSessionInvalidEvent`, and preserve the queue for retry after same-owner authentication.

This fail-closed split is source-verified and covered by focused tests for expired offline markers,
service errors, stale same-tab sign-out and sync owner mismatch.

## 6. Stale authorization and asynchronous workspace selection

The normal protections are strong: abort signals and `WorkspaceAccess.check()` guard hydration,
bootstrap, review and selection; device-binding comparisons are repeated before commits
(`src/data/repositories/cloud-workspace.ts`, `src/data/repositories/workspace-conflict.ts`,
`src/data/repositories/local-workspace.ts`); the mounted database is keyed by the authorized workspace;
and the server rechecks owner/session on every request.

### 6.1 Narrow revalidation race — hypothetical, source-verified path

`CloudWorkspace.validate()` begins with:

```ts
if (cancelled || active) return;
```

and `focus`/`online` listeners call `validate` directly (`src/state/cloud-workspace.tsx`). By contrast,
`invalidate()` and `pageshow` use `restartValidation()`, which queues a run when `active` is true.

**Reproduction conditions (not reproduced at runtime):**

1. A validation is already active and awaiting a stale online session/workspace result for owner A.
2. Authorization changes without a local `cloudSignOutEvent` or `cloudSessionInvalidEvent` — for
   example, the stored session cookie is replaced elsewhere or another authorization path changes the
   live session.
3. The window receives `focus` or `online`. The direct `validate` call returns because `active` is true,
   dropping the event rather than queueing it.
4. The stale owner-A result completes. The already-installed selected-cache fast path does not perform a
   second owner/session check immediately before mounting. The gate can briefly authorize owner A.
5. No queued revalidation occurs until another invalidation, expiry, page restore or a later focus while
   inactive.

This is **hypothetical**. Existing tests cover owner mismatch during download, explicit account-switch
invalidation, stale same-tab sign-out and BFCache restore, but not focus/online arriving while a
validation is active. Normal in-app account switching emits sign-out/invalidation events, so the race
requires an unusual out-of-band authorization change or a failed cross-tab storage event.

## 7. Pending commands while access is locked

`recordCloudWrite()` (`src/data/repositories/sync-outbox.ts`) writes a `QueuedCommand` and its
preimages in the same IndexedDB transaction as the financial change. Commands live under
`cloud.sync.command.<order>` in the owner cloud database. There is no timestamp or age field.

Sign-out, expiry and account changes clear only the authorization marker/cookie and unmount the gate.
They do not clear the owner cache, checkpoint, queued commands, parked conflicts or archive. A locked
offline workspace therefore retains unsynchronized financial work. On reconnect, `syncWorkspace()`
(`src/data/repositories/workspace-sync.ts`) sends the first command with its persisted base; the server
 authenticates the same owner, compares the owner header and uses ordered revisions, tombstones,
idempotent command receipts and explicit conflicts. Lost acknowledgements remain replayable.

**Unresolved replay policy.** There is currently **no replay horizon**: a command can remain queued
indefinitely and replay automatically after the same owner next authenticates. D-CL-05 requires
retention; it does not decide whether very old commands should replay automatically, be reviewed first,
or be quarantined. B0 also lists replay horizon as an open pre-cutover gate
(`docs/backend-implementation-plan.md` §Open decisions). The security/reliability trade-off is:

- **Current retention with automatic replay** avoids data loss and matches existing CR/browser-sync
  recovery evidence, but can commit stale offline intent after a long absence; conflicts prevent silent
  replacement but do not make the delayed effect invisible.
- **A review-before-replay or age-based quarantine** would preserve D-CL-05 and reduce surprise, but
  needs an owner-approved horizon/UX and likely CL11 outbox/sync changes.
- **Deleting expired queues is not an acceptable option** because it would violate D-CL-05 and risk
  financial data loss.

No replay-horizon value is proposed here.

## 8. Remaining gaps

1. **Unratified exact duration.** Seven days is an installed dependency default plus
   `disableRefresh: true`, not an explicitly approved CL7 policy. Dependency behavior is pinned, but the
   product value is implicit.
2. **Unresolved replay horizon.** See §7.
3. **Narrow revalidation race.** See §6.1. It is a hardening candidate, not a confirmed defect.
4. **Client-side marker is not cryptographic authorization.** The marker/cookie are readable and
   mutable by same-origin JavaScript and local device users. They are a UX gate only; they authorize no
   server request. IndexedDB remains unencrypted at rest beyond the OS profile (G-27,
   [docs/07-risks-and-issues.md](07-risks-and-issues.md#g-27--no-explicit-at-rest-encryption-configuration)).
   This does not relax server authorization, but it cannot protect a compromised profile.
5. **Background expiry timing.** `setTimeout` can be throttled in hidden/background contexts; an already
   mounted workspace can remain visible until the timer or next focus. The next server action is still
   rejected. This is a minor presentation/reliability gap, not a server authorization gap.
6. **FP-1.2 limitations remain.** Installed-PWA, physical iOS Safari, abrupt termination and hosted
   cold-launch behavior remain outside current acceptance; no new offline guarantee is claimed.
7. **Cross-tab event dependency.** Sign-out propagation depends on a successful `localStorage` write.
   A failed write still fails closed on the next marker read/focus validation, but other already-open
   offline tabs may not invalidate immediately.

## 9. Smallest CL7 implementation changes

Do **not** invent a new offline duration in code before the owner approves one. The smallest safe
implementation scope is:

1. **Ratify the current policy explicitly.** If approved, set `session.expiresIn: 604800` in
   `setupAuth` so the existing seven-day value is explicit rather than dependent on Better Auth’s
   default. Keep `disableRefresh: true` for Panam API checks. This is a documentation-to-code
   confirmation of existing behavior, not a new duration.
2. **Close the revalidation race minimally.** Route `focus`/`online` through `restartValidation()` so
   an active validation queues another run instead of dropping the event. To prevent any brief stale
   online mount, add one final `verifyWorkspaceSession(ownerId, access)` before the installed-cache fast
   path calls `setGate({ status: "authorized" })`. Do not abort unrelated review work or change offline
   logic.
3. **Defer replay policy to its approved decision.** If current indefinite same-owner replay is
   ratified, no protocol change is needed for CL7. If review-before-replay or an age horizon is chosen,
   record the decision and implement it in CL11 with the outbox; do not silently delete commands.
4. **Do not rebuild session validation, sync, per-owner caches or service-worker behavior.**

## 10. Required targeted regression tests

The following tests should accompany the CL7 implementation:

1. **Fixed session expiry/no renewal.** On the backend synthetic suite, create a session, advance past
   the one-day update age and call `GET /api/session`; assert `expiresAt` is unchanged and the session
   still works, then assert `401` after actual expiry. This pins the explicit `disableRefresh`
   contract.
2. **Marker boundary.** Unit-test `offlineCloudSession()`/`rememberCloudSession()` at exactly
   `expiresAt`, with mismatched cookie/owner, missing marker and sign-out clearing. Assert fail-closed
   behavior.
3. **Revalidation race.** In `src/state/cloud-workspace.test.tsx`, hold the first online
   authorization response, dispatch `focus` and/or `online`, then return a stale owner-A response.
   Assert it is not mounted; a second verification returns owner B or `401`, the gate stays hidden, the
   marker is cleared where applicable, and the eventual authorized owner is correct.
4. **Pre-mount owner verification.** Cover the already-installed selected-cache fast path with a changed
   live owner/session immediately before authorization, asserting no financial data or sync starts for
   the stale owner.
5. **Queue retention and replay.** Preserve the existing browser-sync coverage for a pending edit across
   session expiry, same-owner recovery/reauthentication and account switching. Add a focused assertion
   that an expired/invalid session returns `session`, does not delete the queue, and does not replay
   under another owner. If a replay policy changes, add tests for the approved quarantine/review path.
6. **Offline cold-launch regression.** Retain a serial CR3-style case for cold launch/reload with a
   selected cache, pending command and service-worker upgrade, plus a signed-out/expired denial case.
   Existing evidence is historical for earlier baselines; CL7 should rerun the focused subset on the
   final CL7 tree.

## 11. Decision record needed from the owner

1. **Offline duration:** ratify the current fixed seven-day Better Auth session lifetime as the offline
   window, or approve a different explicit duration. No number is proposed here.
2. **Replay horizon:** ratify indefinite same-owner replay, or choose review-before-replay / age-based
   quarantine. No horizon is proposed here; deletion is prohibited by D-CL-05.
3. Confirm that the client-side marker remains a UX gate and that app-lock/at-rest encryption remain
   separate deferred products (FP-1.3/G-27), not part of CL7.

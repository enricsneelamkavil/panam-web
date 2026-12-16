# DEP3 restricted Vercel preview

DEP3 requires separate owner authorization. The AL1 deployment hold still blocks production
and generic hosted builds. The preview is a static export for synthetic records. It keeps
IndexedDB, local onboarding, local app lock, manual V2/V1 backup and restore, and local PDF
processing. Cloud authentication, workspace sync, hosted financial imports, provider credentials
and recovery, Google OAuth, Drive, Gmail, and Upstox are disabled in the preview artifact.

## Prerequisites

1. Use an isolated Preview origin on Vercel with no production domain or production alias. Enable
   [Vercel Deployment Protection](https://vercel.com/docs/deployment-protection) on every preview
   URL and alias before exposing the preview. Check for public exceptions, shareable links, and
   automation bypasses. Once deployed under protection, verify from a signed-out browser that
   the page and a static asset are denied on each URL, then verify access from an approved account.
2. Inspect the Preview environment and routing. Exclude production credentials, provider
   credentials, OAuth configuration, database connections, and API rewrites. Use the static
   [repository configuration](../vercel.json), with no functions or external rewrites. Do not
   use the historical [cloud preview workflow](backend-b1-setup.md) or run the
   [backend routing generator](../backend/vercel-config.mjs) for DEP3.
3. Select Node **24.x** in Vercel and use the repository root, **Other** framework preset,
   `npm ci` install command, `out` output directory, and the existing `vercel.json` build command.
   A dashboard build-command override is unnecessary.
4. Enable Vercel system variables so the build sees `VERCEL=1` and `VERCEL_ENV=preview`.
   `VERCEL_TARGET_ENV`, when provided, must also be `preview`. Set
   `PANAM_RESTRICTED_PREVIEW=1` only in Preview for the approved branch. Leave
   `NEXT_PUBLIC_PANAM_CLOUD_AUTH` unset or exactly `false`, and leave
   `NEXT_PUBLIC_GOOGLE_CLIENT_ID` unset. The checked-in command sets `PANAM_HOSTED_BUILD=1`.
   [Vercel system variables](https://vercel.com/docs/environment-variables/system-environment-variables)

## Exact local reproduction

With Node 24.15.0 and integrations unset, run the checked-in build command with Vercel's preview
variables and DEP3's authorization supplied.

## Deployment workflow (manual only)

- **Automatic Git deployments are disabled:** `vercel.json` sets `"git": { "deploymentEnabled": false }`. Pushing to the connected GitHub repository **does not** trigger a production or preview deployment. GitHub remains connected; no remote Vercel settings are changed; no environment variables are modified. See the [Vercel git configuration reference](https://vercel.com/docs/project-configuration/git-configuration).
- **Deployments are manual only:** trigger a deployment explicitly from the Vercel dashboard (Deployments → Deploy) or with the Vercel CLI (`vercel --prod` for production, `vercel` for preview). A successful local `npm run build` is required but **does not by itself authorize** a hosted deployment; explicit production/preview authorization is still required (e.g. `PANAM_PRODUCTION_FRONTEND=1` in Production per DEP4, restricted-preview authorization per DEP3).
- **Build command retained:** `PANAM_HOSTED_BUILD=1 npm run build` via `vercel.json` `buildCommand`; explicit build authorization is preserved.
- **Security restrictions preserved:** `headers` (no-cache for `sw.js`/`sw-precache.json`, `Service-Worker-Allowed: /`, manifest content type), `trailingSlash`, `outputDirectory: "out"`, `framework: null` (`Other`), no `nodeVersion` in `vercel.json`, no secrets in Vercel env, no custom domain, no product renaming/rebranding.
- **Pre-deploy verification:** run `npm run docs:check`, `npm run secrets:tracked`, and `git diff --check` on the integration branch before triggering a manual deployment.

```sh
VERCEL=1 VERCEL_ENV=preview PANAM_RESTRICTED_PREVIEW=1 PANAM_HOSTED_BUILD=1 npm run build
npm run secrets:export -- out
PANAM_RESTRICTED_PREVIEW=1 npm run test:e2e:playwright -- e2e/restricted-preview.spec.ts
```

Confirm the served HTML contains the `panam-build=restricted-preview` metadata and
`/api/session`, `/api/workspace`, `/api/financial-imports` and recovery paths have no
handler or rewrite. Keep the app at the origin root so `/_next`, `/sw.js`,
the generated precache manifest, `/ocr`, and the PDF worker resolve. The worker precaches the
static shell and excludes API traffic. Credential and payment artifacts must never be
used as preview fixtures.

## Rollback and access revocation

Remove `PANAM_RESTRICTED_PREVIEW` from the Preview configuration to block future builds.
Revoke access to the existing preview and its aliases, including any shared links and bypasses,
or remove the deployment explicitly. Check every previously reachable URL from a signed-out
browser. The build flag controls future builds. Vercel Deployment Protection controls access to
existing deployments. An authorized browser may retain a copy of the shell or synthetic data
after revocation. Clear that browser's preview site data if the test copy must be removed.

See [known issues](14-known-issues.md) for the hosted security and persistence gates.
Gmail remains locked.

---

# DEP4 production frontend

DEP4 extends the AL1 deployment hold to permit an explicitly authorized Vercel production
frontend while keeping production blocked by default. Production authorization is separate from
`PANAM_RESTRICTED_PREVIEW`; preview authorization never authorizes production. Production builds
remain blocked unless `PANAM_PRODUCTION_FRONTEND=1` is explicitly set in the Production
environment only.

## Production authorization requirements

- `PANAM_PRODUCTION_FRONTEND=1`, Production scope only — explicitly authorizes the production
  frontend. Absent, empty, malformed, or non-`"1"` values refuse the build.
- `NEXT_PUBLIC_PANAM_CLOUD_AUTH` unset or exactly `false` in Production.
- `NEXT_PUBLIC_GOOGLE_CLIENT_ID` unset in Production (remains set in Preview if needed there).
- No hosted backend containment removed; cloud authentication, Gmail, Drive, Upstox, and hosted
  financial APIs remain disabled in the production artifact.
- The production artifact applies the same hosted-integration restrictions as the restricted
  preview (`hostedFetch`, workspace sync, Google identity, Gmail on-open, Upstox, token
  revocation all blocked in production).

## Production build command

The checked-in `vercel.json` build command (`PANAM_HOSTED_BUILD=1 npm run build`) is used with
no dashboard override. `PANAM_HOSTED_BUILD` does not affect production authorization — production
classification is evaluated independently and requires `PANAM_PRODUCTION_FRONTEND=1`.

## Production deployment procedure

1. Add `PANAM_PRODUCTION_FRONTEND=1` to the Production Vercel project environment variables.
2. Confirm `NEXT_PUBLIC_PANAM_CLOUD_AUTH` is unset or exactly `false` in Production.
3. Confirm `NEXT_PUBLIC_GOOGLE_CLIENT_ID` is unset in Production.
4. Deploy from the accepted feature checkpoint with `vercel deploy --prod`.
5. Verify `panam-build=production` appears in the served HTML metadata.
6. Verify unauthenticated access is denied (SSO / Vercel Authentication protection remains on).
7. Remove `PANAM_PRODUCTION_FRONTEND` from Production so future builds remain blocked by default.
8. Do not remove the deployed frontend.

## Production rollback

Use Vercel instant rollback to restore the previous production deployment. Removing
`PANAM_PRODUCTION_FRONTEND` alone blocks future builds but does not roll back a deployed release.

## Outstanding limitations (DEP4)

- An automation bypass secret (`scope: automation-bypass`) was added to the production project
  during DEP4-FIN verification via `vercel curl` and has not been revoked. SSO authentication
  (`all_except_custom_domains`) remains enabled, so unauthenticated access is denied. Revoke the
  bypass secret through the Vercel project settings dashboard.
- Gate 2 (existing authenticated workspace compatibility across the frontend upgrade) was not
  exercised; only local-workspace E2E acceptance ran. Authenticated workspace accessibility after
  the production frontend upgrade is unverified.
- Hosted interactive acceptance against the deployed production URL was not performed.

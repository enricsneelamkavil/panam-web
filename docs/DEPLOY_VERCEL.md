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

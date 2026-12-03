# Deploy Panam Web on Vercel

Panam Web currently deploys as a **statically exported local-first app**: no Vercel backend, Supabase, synchronization, or additional modules have been introduced. Existing IndexedDB data stays in each browser. Optional Google is not required for build or app startup. Continue using the **existing Vercel deployment URL**; **no custom domain**, no product renaming/rebranding. Revised Phase-1 goals for live integrations, real cloud authentication, cloud database, and cross-device synchronization retaining offline functionality do **not** authorize cloud infrastructure; preserve this working static-export deployment until a new architecture is explicitly approved.

## Exact Vercel project configuration

- **Framework Preset:** **`Other`** (`framework: null` in `vercel.json`; do not change to `Next.js`).
- **Root Directory:** repository root (the app is not a monorepo subdirectory)
- **Node.js Version:** **`24.x`** in **Vercel project settings** (project pins `24.15.0` in `.nvmrc`; package also supports `^22.22.2 || ^24.15.0 || >=26.0.0`, but Vercel should use 24.x). **Do not select Node 25.** `packageManager` is `npm@11.18.0`. **Do not reintroduce `nodeVersion` into `vercel.json`.**
- **Install Command:** `npm ci`
- **Build Command:** `npm run build`
- **Output Directory:** `out`
- **`vercel.json`** in repository root supplies framework/build/output/header values; Node selection remains in Vercel project settings, not `nodeVersion`. No `next start` on Vercel for this `output: "export"` app; Vercel serves `out` static assets.
- **Environment variables:** **none required**. Optional public `NEXT_PUBLIC_GOOGLE_CLIENT_ID=...` only if using existing Google features. Set for **Production / Preview / Development** as appropriate. It is a **public OAuth client ID**, not a secret. **No `NEXT_PUBLIC_*SECRET*`, `NEXT_PUBLIC_*TOKEN*`, `NEXT_PUBLIC_*KEY*`, `NEXT_PUBLIC_*PASSWORD*`, `NEXT_PUBLIC_*PASS*`, `GOOGLE_CLIENT_SECRET`, `UPSTOX_API_SECRET`, `UPSTOX_ACCESS_TOKEN`, `api_key`, `api_secret`, or `refresh_token` in Vercel env, browser bundle, Git, backups, or chat.** `.env`, `.env.local`, `.env.*.local` are gitignored; only `.env.example` is kept. `NEXT_PUBLIC_GOOGLE_CLIENT_ID` changes are inlined at **build time**; redeploy after changing it.
- Build must preserve runtime/hydration fix `97dc2ee`, optional-integration/PWA readiness fix `b1bc1ea`, `output:"export"`, `trailingSlash`, `unoptimized` images, and `npm run build` post-build `node scripts/generate-sw-precache.mjs`. No `sw-precache` skipping.

## What is deployed

`out/` includes **all existing Next routes**, static app shell, `manifest.webmanifest`, icons, `sw.js`, generated `sw-precache.json`, `offline.html`, `public/` assets, **PDF.js `pdf.worker.min.mjs`**, and **Tesseract `/ocr/` worker + WASM/core + existing language fetching** as currently implemented. OCR/PDF are lazy and excluded from app-shell precache. Production service worker runs on HTTPS (`window.isSecureContext`); development service worker is production-only. `Cache-Control` no-cache for `sw.js` / `sw-precache.json`; `Service-Worker-Allowed: /`. No `next dev` service worker in production. No cached financial data, OAuth tokens, secrets, or API responses. **Offline after first successful load**, local IndexedDB CRUD/reports/backups remain available; network-only optional Google/PDF-asset features are not promised offline; no background sync/push. **IndexedDB is not cleared** on deploy/reload. Local backup V1/V2 compatibility unchanged.

## Domain

Continue using the **existing Vercel deployment URL**; **do not add a custom domain** or rename the product. Keep the public site origin exactly as deployed (HTTPS, no trailing path); use that exact origin for any existing Google OAuth values. Panam has no `next.config.ts` `assetPrefix`; serve app from **root `/`**, not a subpath. Static `/sw.js`, `/_next`, `/ocr`, `/pdf.worker.min.mjs`, `manifest.webmanifest`, `/icons`, `/offline.html` must resolve at origin root.

## Google OAuth authorized origins (existing optional integrations; no new auth)

In **Google Cloud Console → APIs & Services → Credentials → Web OAuth client**:

- **Authorized JavaScript origins:** add exact origins: the existing `https://<project>.vercel.app` deployment URL, any Vercel preview origin you intend to use, and local `http://localhost:3000`. No custom domain. No `/*`, no trailing slash/path. **Preview URLs are not automatically authorized**; add the exact preview origin or avoid Google on previews.
- **Authorized redirect URIs:** Panam's existing browser GIS token model does not require a Panam backend redirect; add only actual redirect URIs used by current Google integrations, never invent one. No client secret in Vercel/browser. Restricted Gmail scopes may require Google verification/owner approval as documented in `docs/GOOGLE_INTEGRATION_SETUP.md`.
- `NEXT_PUBLIC_GOOGLE_CLIENT_ID` is optional; missing configuration shows graceful disconnected state and does not block local Panam. `autoEmailFetchEnabled` without authorization records no silent success. No Upstox secret in browser.

See `docs/GOOGLE_INTEGRATION_SETUP.md`, preserve `docs/14-known-issues.md`, `docs/11-web-product-acceptance-checklist.md`, D-07/D-18/D-22/D-23/D-27/D-30/D-34. FP-15 remains the revised Phase-1 final verification/production-hardening stage; it does not imply completion. No original iOS.

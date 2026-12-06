# B1 backend setup

B1 adds a Neon Function with cookie-based Google and guest sign-in, recovery, private object download authorization, and same-account Gmail consent and token refresh. The static cloud-auth build uses the existing login and profile routes. PostgreSQL has versioned ledger, identity, operational and RLS migrations. B1 exposes no ledger upload, synchronization or email fetching endpoint.

The isolated Free Neon project used for verification is `panam-b1-synthetic` (`snowy-water-81475825`, Singapore). Its test database is `panam_b1_dev`. The existing Panam deployment and browser data are outside this environment.

## Prepare Neon

1. In the Neon Console, select **panam-b1-synthetic** and its isolated default branch. Verify the database in **Connect** is `panam_b1_dev`. For a fresh rehearsal, create a separate Free project in Singapore with an empty `panam_b1_*` database. Leave Managed Better Auth and Data API disabled.
2. Use Node 24.15.0 and run `npm ci`. In a private shell set `PANAM_B1_DATABASE=panam_b1_dev`, `DATABASE_URL_UNPOOLED` to the direct operator URL, and `B1_POOLED_OPERATOR_URL` to the pooled operator URL for the same database. Retrieve those URLs from **Connect** with pooling off/on. Apply migrations and create the three scoped login roles only on a fresh B1 database. The project above already has both. In the shared checkout, the scoped credentials are in the ignored file `backend/.env.b1.roles`.

   ```sh
   node backend/migrate.mjs
   node backend/create-runtime-roles.mjs backend/.env.b1.roles
   ```

   The role script writes its credentials to an ignored, mode-0600 file. The migration runner records versions and checksums and re-running it verifies the migration history. The Function uses only the three runtime roles. The app can read authorized object metadata, auth can manage identity/session records, and the vault can access owner-scoped grants and ciphertext.

## Configure Google and the Vercel preview

1. Choose a stable HTTPS Vercel **preview** alias. Keep the existing production Vercel URL and configuration in place while validating B1. In Google Cloud **APIs & Services → Library**, enable Gmail API. In **Google Auth Platform → Branding**, set Panam and owner contact details. In **Audience**, use External/Testing for the owner pilot and add the test Google account. In **Data Access**, declare `openid`, `email`, `profile` and `https://www.googleapis.com/auth/gmail.readonly`. Test grants with Gmail access can expire after seven days. [Google web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
2. In **Google Auth Platform → Clients → Create client**, select **Web application**. Add both redirect URIs using the exact preview origin. These are server callbacks. The client secret goes only to the Function.

   ```text
   https://<stable-preview-alias>.vercel.app/api/auth/callback/google
   https://<stable-preview-alias>.vercel.app/api/integrations/google/callback
   ```

3. Start with [the server environment template](../backend/.env.example). Put the three role URLs, separate random auth/recovery/vault keys, client ID and secret in an ignored `backend/.env.b1`. Use `node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))'` privately to generate each key separately. Replace the isolated probe's synthetic Google values and origin at deployment. Run from the repository root with the isolated project ID.

   ```sh
   neon deploy --config backend/neon.ts --env backend/.env.b1 --no-env-pull --project-id <isolated-project-id>
   ```

   The config creates or uses the **private** `panam-private` bucket. Verify it under the branch's **Object storage** tab. The deploy output gives the Function URL. Use its origin in the Vercel rewrite generator. [Neon Function deploy](https://neon.com/docs/compute/functions/deploy) · [Neon private buckets](https://neon.com/docs/storage/buckets)
4. For the Preview, package the static export with an explicit Vercel Build Output routing manifest. The API route runs before page redirects and static-file lookup. Keep the production `vercel.json` in place. Use a clean directory for the prebuilt artifact. It needs the static files, routing manifest and Vercel project link. [Vercel Build Output routing](https://vercel.com/docs/build-output-api/configuration) · [Vercel preview deploy](https://vercel.com/docs/cli/deploy)

   ```sh
   NEXT_PUBLIC_PANAM_CLOUD_AUTH=true npm run build
   preview_dir=$(mktemp -d)
   mkdir -p "$preview_dir/.vercel/output/static"
   cp -R out/. "$preview_dir/.vercel/output/static/"
   node backend/vercel-config.mjs https://<assigned-neon-function-host> \
     > "$preview_dir/.vercel/output/config.json"
   npx vercel link --project panam --scope <vercel-team-slug> --cwd "$preview_dir"
   npx vercel deploy --prebuilt --environment preview --scope <vercel-team-slug> --cwd "$preview_dir"
   ```

5. In a browser signed in to Vercel with access to the protected Preview, confirm `/api/health` works and signed-out `/api/session` returns 401. Confirm guest sign-in creates a Secure, HttpOnly, host-only SameSite=Lax cookie on the Vercel origin. The login should survive reload and logout should revoke server access. Exercise **Profile → Create recovery code** in two fresh browser contexts, using synthetic data only. Link Google from the guest profile, sign in again with the linked Google identity and confirm the same owner/workspace. Try a Google identity already present on the test project to confirm the link is refused. From the linked profile, try a different Google account for Gmail, then authorize the signed-in account and use **Check Gmail access**. Verify callback paths with the deployment's trailing-slash behavior, that mutating requests reject another Origin, and that no provider credentials appear in responses.

## Environment

| Name | Scope |
| --- | --- |
| `NEXT_PUBLIC_PANAM_CLOUD_AUTH` | Public build flag. Enable on the B1 preview. The default static deploy keeps legacy sign-in. |
| `APP_ORIGIN`, `BETTER_AUTH_URL` | Exact preview HTTPS origin without a trailing slash. Public value used by server configuration. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google client ID public by nature, loaded only by the server. Client secret server-only. |
| `PANAM_DATABASE_URL`, `AUTH_DATABASE_URL`, `VAULT_DATABASE_URL` | Server-only pooled URLs for `panam_b1_app`, `panam_b1_auth`, `panam_b1_vault`. The Function ignores Neon's injected operator-capable database URL. |
| `BETTER_AUTH_SECRET`, `GUEST_RECOVERY_HMAC_KEY` | Separate server-only secrets. Generate independently. |
| `VAULT_KEYS_JSON`, `VAULT_ACTIVE_KEY_ID` | Server-only key map and its active key ID. Each encoded key is 32 random bytes in base64url. An example shape is `{"b1-v1":"<base64url-key>"}`, with active ID `b1-v1`. Keep old versions for decrypting earlier ciphertext. |
| `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `PANAM_PRIVATE_BUCKET` | Function-only storage configuration. Neon injects endpoint and region. Use `panam-private` as the bucket name. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Server-only storage credentials injected for the branch. |
| `DATABASE_URL_UNPOOLED`, `B1_POOLED_OPERATOR_URL`, `PANAM_B1_DATABASE` | Operator shell only. Use for migrations and one-time role creation. Keep operator URLs outside Function and Vercel env. |

B1 prompts before attaching the legacy IndexedDB workspace to the first authenticated owner on that browser. The binding lives in a separate local metadata database. Different owners use separate local database names. Logout closes the workspace without deleting its records. Local JSON restore stays available. The B1 preview pauses on-open jobs. An already-open workspace can continue offline, while a new browser load needs online session validation. The preview pause and access check do not implement offline enrollment or sync.

Guest linking uses a signed Google code exchange tied to the current guest session and upgrades the existing auth identity in place. It revokes guest sessions and the recovery code in the same transaction as the link. Signing in again with Google opens the same Panam owner. Gmail consent uses a separate purpose-bound exchange under that owner, independently of login. The server encrypts its refresh token and returns only grant status during the check.

## Verification status

- The scoped schema migrations ran on local PostgreSQL 17 and on the isolated Neon database. The Neon pooled role checks and live Function HTTPS checks covered health, guest sign-in, cookie attributes, protected session access, foreign Origin rejection, blocked provider-token routes and logout. An owner-authorized presigned download returned the synthetic PNG while unsigned and cross-owner requests were denied.
- Chromium served the static export through a temporary local proxy to the live Neon Function. Guest login, logout, recovery and account switching preserved the original IndexedDB workspace and kept the second owner in a separate database. TypeScript, focused lint, onboarding and v1/v2 backup tests passed. The static export built with webpack and generated the precache manifest. Turbopack could not bind its build-worker port in this environment.
- Focused local tests use real PostgreSQL with separate nonprivileged roles. Google responses are synthetic, including a signed OIDC callback for the upgraded account. The tests cover guest recovery and replay rejection, Google linking and collisions, same-account Gmail grants, token refresh handling, row isolation, transaction-local context and ledger rollback.
- On the protected [Vercel preview](https://panam-m58dbl3kx-fundesigns-projects.vercel.app), the owner verified the Neon health response, real Google sign-in, and guest-to-Google linking. The synthetic cash account retained its ₹123.45 balance across linking and reload. Signing out returned to Panam sign-in and blocked the Accounts route.
- The owner granted Gmail read-only access with the same Google account and confirmed that **Check Gmail access** returned **Gmail access is active**. This exercised a live server-side refresh. The first restricted-scope request was blocked by Google’s tester gate. Live consent succeeded after checking the test audience. Rejection of a different Gmail subject is covered by the simulated provider test.
- On the same preview, the linked owner retrieved the private synthetic image through its presigned URL. A separate authenticated guest received 404 for the same object and could not see the linked owner’s local test account. A separate live Neon test confirmed row isolation under a scoped fixture role and rolled back the synthetic ledger write.

The OAuth client remains in External/Testing. Gmail refresh tokens issued in this mode can expire after seven days. Production OAuth verification and deployment are separate from this preview check. Only synthetic data was used, and Gmail messages were never fetched. [Google OAuth token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)

The implementation and remaining milestone gates are documented in [the backend plan](backend-implementation-plan.md).


## B2.2 synthetic sync rehearsal

Use the existing synthetic-only project `panam-b1-synthetic` and branch `br-icy-star-biwr5ffz`. Confirm the direct operator URL targets `panam_b1_dev` before running schema migrations. Keep operator and private bucket credentials in ignored files and use the scoped runtime role URLs from B1. Run these commands with the pinned Node version and synthetic fixtures.

```sh
PANAM_B1_DATABASE=panam_b1_dev node --env-file=backend/.env.b22-isolated backend/migrate.mjs
PANAM_B22_LIVE_TEST=true PANAM_B21_LIVE_TEST=true \
  node --env-file=backend/.env.b1 --env-file=backend/.env.b22-isolated \
  node_modules/vitest/vitest.mjs run --config backend/vitest.config.ts \
  backend/sync.test.ts backend/workspace.test.ts
```

The focused suite uses authenticated HTTP requests, real PostgreSQL and private artwork, and isolated simulated IndexedDB devices. It checks queue rollback, interrupted pull, lost acknowledgement and retry after reopening, duplicate IDs, account switching, signed-out access, linked card payments, artwork changes, deletion, stale edits, and equality of workspace records and financial summaries. Browser lifecycle and proxy behavior still need a preview rehearsal before production. The current deployed preview continues to use the B1 backend.


## B2.3 verification and protected preview

Run with the existing synthetic Neon environment and the pinned Node version. Apply migration 007 to the isolated database and use the cloud-enabled static export.

```sh
PANAM_B1_DATABASE=panam_b1_dev node --env-file=backend/.env.b22-isolated backend/migrate.mjs
NEXT_PUBLIC_PANAM_CLOUD_AUTH=true node_modules/.bin/next build --webpack
node scripts/generate-sw-precache.mjs
PANAM_B23_LIVE_TEST=true PANAM_B22_LIVE_TEST=true PANAM_B21_LIVE_TEST=true \
  node --env-file=backend/.env.b1 --env-file=backend/.env.b22-isolated \
  node_modules/vitest/vitest.mjs run --config backend/vitest.config.ts \
  backend/staged-migration.test.ts backend/sync.test.ts backend/workspace.test.ts
PANAM_B23_BROWSER_TEST=true \
  node --env-file=backend/.env.b1 --env-file=backend/.env.b22-isolated \
  node_modules/vitest/vitest.mjs run --config backend/vitest.config.ts backend/browser-sync.test.ts
```

The migration test stops after the first acknowledged chunk, verifies a duplicate and incomplete publication, then resumes and checks the full read-back. The artwork test uses synthetic object keys and injects an old listing timestamp to exercise cleanup eligibility without waiting a day. Reads and deletes use the isolated private bucket. The Chromium test serves the export locally with real API authentication and two independent browser contexts. The offline reload test keeps the static shell reachable and fails API requests.

To sweep one synthetic owner, use an authenticated same-origin POST to `/api/workspace/migration/cleanup/initial` and `/api/workspace/migration/cleanup/sync` with `X-Panam-Workspace-Owner` set to the owner ID returned by `/api/session`. Repeat each request with its returned `next` value as the URL-encoded `cursor` query parameter until `next` is null. The response reports expired drafts and deleted blobs. The owner lock and reference checks apply to each page.

### Owner setup for hosted verification

The existing B1 deployment URL is tied to its deployment. Confirm a new stable, Vercel-protected alias for B2. The proposed origin is `https://panam-b2-preview-fundesigns-projects.vercel.app`. If the alias differs, use the actual origin consistently.

1. In Vercel **Panam → Settings → Deployment Protection**, ensure the B2 preview requires authentication and both test profiles have access.
2. In Google Cloud **Google Auth Platform → Clients**, select the isolated Panam web client. Under **Authorized redirect URIs**, add the two exact B2 redirect URLs below. Retain both existing B1 redirects and leave production settings alone.
3. In **Google Auth Platform → Audience**, confirm the synthetic verification Google accounts are listed as test users. Confirm the protected preview alias and completion of these steps without sending any credentials.

```text
https://panam-b2-preview-fundesigns-projects.vercel.app/api/auth/callback/google
https://panam-b2-preview-fundesigns-projects.vercel.app/api/integrations/google/callback
```

Use the same origin for both Function origin settings. Deploy a separate Neon Function with slug `panamb2` on the isolated branch and deploy the static artifact to a Vercel preview target. Keep the B1 Function, B1 deployment and production origin in place. In independent authenticated profiles, exercise the full B2 cross-device checklist. Check Google sign-in and Gmail consent with **Check Gmail access**. Use synthetic financial records and skip Gmail fetches.

### Hosted B2.3 acceptance evidence

The hosted data checks ran against commit `94c91fc` on Vercel deployment `dpl_5HnTK8JLpd2CPgehWbeLxwShNgA4`. The same protected alias now points to preview deployment `dpl_J4VNGRhvckDiep6hRJMmWWYoLYqT` with the offline fix. Both use the isolated `panamb2` Neon Function. Synthetic automation used fresh guest workspaces.

| Check | Observed result |
| --- | --- |
| Protection and Neon routing | An authorized probe reached Neon through the alias. The unauthenticated request returned a Vercel sign-in redirect. The temporary verification credential was revoked. |
| Large migration and browser hydration | Passed for 4,504,284 bytes. An incomplete upload could not publish. Resume reused chunk zero, publication was idempotent, and the downloaded digest matched. Chromium installed 18 synthetic import candidates and the bank balance was 100,000 paise in IndexedDB. |
| Cross-user HTTP isolation | Passed for a second guest. Its workspace read returned 404 and a sync pull addressed to the first owner returned 409. |
| Cold offline launch | Passed on the updated protected Chromium preview. The old 2,589-entry manifest left the worker installing during the probe. The new 166-entry manifest activated and cached Today and Accounts. Chromium shut down with one pending synthetic edit, then restarted with network access disabled before navigation. The installed app start URL opened, the Accounts edit and outbox entry survived, and the session API was unreachable. Reconnect acknowledged the command. A second offline cold launch after sign-out left the workspace locked. |
| Google sign-in, guest linking, Gmail consent and refresh | Passed in the owner’s hosted browser check. The synthetic guest account and balance survived linking and Google sign-in. The owner reported the expected Check Gmail access result, which exercises server-side refresh without fetching mail. |
| Same-workspace sync and conflict review | Passed in independent hosted Chromium contexts with the same synthetic guest session. An offline edit survived reload while the shell was reachable, a competing edit from the other context committed, and explicit reapply converged after reconnection. The 100,000-paise balance and 18 import candidates were unchanged. The owner also passed independent Google sign-in, hosted cloud publication, and Profile B hydration with matching synthetic account and balance. |
| Hosted create and delete | Passed. Profile A created a synthetic account, profile B pulled and deleted it, and profile A pulled the deletion. |
| Hosted linked payment and financial integrity | Passed for the synthetic bill payment. The journal kept the payment, source transaction and account updates in a single revision. The bank and card converged to ₹900 and ₹200 respectively. Chromium matched the cloud transaction and payment counts and had exactly one payment. This verifies the fixture’s totals and links. |
| Hosted settings and artwork | Passed for a synced amount-visibility setting and synthetic PNG account logo. The second browser’s IndexedDB matched both values. Browser upload controls and the cross-owner private object URL were outside this probe. |

#### Manual browser checklist

1. Use **Profile A**, an independent browser profile with preview access and a Google test account that has never signed in to B2. Start with **Continue as guest**, choose **Use this device’s workspace** if prompted, and create a bank account named **B23 Test Bank** with an opening balance of ₹1,000. In **Profile**, choose **Link Google**, then sign back in with the linked Google identity. Verify the guest bank account remains.
2. In **Profile**, choose **Connect Gmail** and authorize the same Google account. Select **Check Gmail access** and record the result. **Gmail access is active** means the server obtained an access token through its refresh path. Leave **Fetch Everything** unused.
3. In **Backup and restore → Cloud workspace**, choose **Preview migration**, **Upload synthetic workspace**, and **Open cloud copy**. In a separate **Profile B**, sign into Vercel and independently sign into Panam with the same Google test account. Choose **Open cloud copy** in **Backup and restore** and verify that the bank balance is ₹1,000.
4. Create **B23 Scratch** in A with a zero balance. In B, choose **Sync now** and revisit Accounts. Rename the account there and verify the rename in A after syncing. Delete the scratch account in A and verify it stays absent in B after sync and reload.
5. Open Accounts in A and let it settle. Disconnect A using Chrome DevTools **Network → Offline**, rename **B23 Test Bank** to **B23 Offline Bank**, and reload while still offline. Record whether the app opens and the edit survives. While A is offline, rename the original bank in B to **B23 Cloud Bank** and sync it. Reconnect A, choose **Sync now → Review**, compare both names, select **Reapply local change**, then **Apply choices and sync**. Confirm both profiles converge on **B23 Offline Bank**.
6. In A, create **B23 Test Card** with ₹300 of opening debt, then record a ₹100 card bill payment from **B23 Offline Bank** with no fee or extra amount. Sync both profiles. Confirm the card shows ₹200 owed, the bank shows ₹900, and the payment appears once. Run **Data Health** in each profile and record the reference and event checks. Set an account logo using a synthetic image and toggle **Hide amounts on Overview**. After syncing, verify the logo and setting in B, then restore visible amounts.
7. In a fresh **Profile C**, sign into the protected preview with a separate Panam guest identity. Verify it cannot open A's cloud copy and shows none of A's synthetic records. Separately, in A open DevTools **Application → Service Workers** and confirm an activated worker. In **Application → Cache Storage**, verify the app cache contains the Accounts shell. Close the app tab and try opening the workspace in a new offline tab. Record the actual page or error, then reconnect before continuing.

Record each outcome and exact error text as applicable. Keep passwords, cookies, token values and recovery codes private. For a full cold-launch repeat, disconnect the browser before relaunch, reuse the same browser profile, and start at `/today/`. Confirm a pending edit remains in Accounts, reconnect and wait for acknowledgment, then repeat the cold launch after sign-out to verify the workspace stays locked.

**Hosted B2.3 checklist passed for the exercised synthetic scenarios.** The isolated post-publication rollback rehearsal below closes the remaining B2 synthetic acceptance gate.

### B2 post-publication rollback rehearsal

Run the [focused rollback test](../backend/rollback.test.ts) with Node 24.15.0 and the existing isolated Neon and private bucket settings. The test checks the exact synthetic database endpoint and branch. It creates two fresh guest owners and uses the real authenticated API handler locally. It does not change the shared preview deployment or operate on an existing owner.

```sh
PANAM_B2_ROLLBACK_TEST=true \
  node --env-file=backend/.env.b1 --env-file=backend/.env.b22-isolated \
  node_modules/vitest/vitest.mjs run --config backend/vitest.config.ts backend/rollback.test.ts
```

1. Capture and seal the strict v2 export and full portable checkpoint before publication. The full copy retains supporting records that the v2 export omits. Publish through the staged API and verify read-back at revision zero. Keep the original local database separate.
2. Commit a settings change, then commit a synthetic card payment and simulate losing its acknowledgement. Create a second card payment offline and reopen the source cache. Confirm the source server has revision two and the source device still has two queued entries.
3. Freeze the source with its existing per-owner PostgreSQL lock. Check that the captured cloud revision matches the locked revision and that another connection cannot take that owner’s write lock. Save the cloud snapshot, journal and full pending queue separately from the pre-migration backup. Match the first queued request against the server receipt and payload hash. Confirm the second request has no receipt. Keep the source clients from writing for the duration of the rehearsal.
4. Restore the original backup into a separate local cache and publish the verified pre-migration checkpoint to the empty recovery owner. Check that its publication uses a different epoch. Replay the committed journal revisions in order. Explicitly approve the unsent payment after all its preimages match the recovered data. The first payment is already present from the journal.
5. Retry the approved command and the initial publication and compare receipts. Confirm a modified stale snapshot is rejected by the source and that retrying the original publication leaves its newer revision intact. Compare canonical records, financial summaries, outbox entries, artwork and both owners’ access checks.

**Observed result.** The recovered cloud and cache matched the device’s preserved state. The synthetic bank had ₹850, and the card had ₹150 owed. There were exactly two payments and two linked transactions. Settings and private artwork matched, and the orphan, amount and event-drift scans were clean. The original owner and device queue remained intact, both pre-migration backups matched their original contents, and the recovery owner was denied access to the source workspace, sync route and artwork. The backup and evidence files were encrypted with an ephemeral rehearsal key outside Neon and removed after verification.

**Acceptance.** B2 synthetic acceptance is satisfied. This rehearsal restores into a separate owner in the existing isolated environment. A live owner rollback, epoch promotion, long-term archive custody and production recovery objectives remain outside the rehearsal.


## B3 Financial Imports verification

Use Node 24.15.0 and the existing synthetic Neon settings. Verify that the unpooled URL points to the isolated `panam_b1_dev` database on branch `br-icy-star-biwr5ffz`. Apply migration 008 there and run the focused API test locally. The test uses fresh synthetic Panam identities, non-owner runtime database roles and mocked Google HTTP responses. It rejects database URLs outside the verified synthetic branch.

```sh
PANAM_B1_DATABASE=panam_b1_dev node --env-file=backend/.env.b22-isolated backend/migrate.mjs
PANAM_B3_TEST=true node --env-file=backend/.env.b1 --env-file=backend/.env.b22-isolated \
  node_modules/vitest/vitest.mjs run --config backend/vitest.config.ts backend/financial-imports.test.ts
NEXT_PUBLIC_PANAM_CLOUD_AUTH=true node_modules/.bin/next build --webpack
node scripts/generate-sw-precache.mjs
NEXT_PUBLIC_PANAM_CLOUD_AUTH=true node_modules/.bin/playwright test e2e/financial-imports.spec.ts --project=chromium
```

The API test uses separate signed session cookies and separate API instances. It exercises mismatched Google identity and denied scope, shared rule versions and owned mappings, the exact sender and subject checks, date windows, page-token expiry, interrupted attachment reads, overlapping rules and repeat fetches, a competing fetch step, rate-limit delays, refresh revocation and reauthorization, private PDF byte integrity, cross-user denial, history counts and unchanged ledger records. The Chromium test exercises rule creation, recovery from an interrupted fetch, import history, staged message text and navigation to the existing local review screen.

The synthetic tests require no Google Cloud Console changes or live authorization. Any later live rehearsal requires explicit owner approval and a dedicated synthetic Google mailbox. Once approved, use the isolated OAuth web client, enable Gmail API in its project, allow `https://www.googleapis.com/auth/gmail.readonly`, and add the dedicated mailbox under **Google Auth Platform → Audience → Test users**. Set the isolated origin’s exact **Authorized redirect URIs** to `<APP_ORIGIN>/api/auth/callback/google` and `<APP_ORIGIN>/api/integrations/google/callback`. Sign into that same mailbox in Panam, connect Gmail from **Financial Imports**, and use a rule and date range specific to the approved synthetic messages.


## B3.1 protected preview and live rehearsal

The existing [protected preview](https://panam-b2-preview-fundesigns-projects.vercel.app/email/) was initially assigned to Vercel preview deployment `dpl_Ba8KoWGkK9M4ToALHqrkAjA5b65v`. It uses the existing `panamb2` Function on isolated Neon branch `br-icy-star-biwr5ffz` and the existing OAuth origin and web client. Vercel reported Authentication protection on the deployment, and the stable alias redirected unsigned API requests to Vercel sign-in. The build output maps `/api/*` to the isolated Function, whose direct smoke test passed health and private cache headers, guest session and B2 workspace status, stable Google callback generation, disallowed-origin rejection, and guest denial on Financial Imports. An authenticated request through the alias remains for the owner’s browser check. No protection bypass credential was created.

The deployed Function must use `PANAM_GMAIL_VERIFICATION=locked` outside an explicitly approved rehearsal. To authorize a rehearsal, set the value to the approved dedicated mailbox address followed by a vertical bar and one India date in `YYYY-MM-DD` format, using [the existing preview Function config](../backend/neon-preview.ts) and the same isolated credentials, database and origin. A scoped run accepts only that authenticated mailbox, its exact sender address, the allowlisted subjects and a window inside that date. The search sends the sender, quoted subject and epoch date bounds to Gmail. Before fetching message content, Panam checks the exact sender, exact subject and received timestamp on the candidate. Relock the preview after verification. [Gmail search operators](https://support.google.com/mail/answer/7190?hl=en) · [Gmail API search and date semantics](https://developers.google.com/workspace/gmail/api/guides/filtering)

### Exact synthetic messages and rules

Send from the dedicated synthetic mailbox to itself on the approved India date. Create a separate message for each row. Use the supplied PDF as-is so the downloaded bytes can be compared with the fixture. It is a 612-byte, one-page, unencrypted PDF containing only test text. [panam-b31-q7k4m2.pdf](../e2e/fixtures/panam-b31-q7k4m2.pdf)

| Send | Subject | Exact body | Attachment |
| --- | --- | --- | --- |
| Before initial fetch | Panam B31 Q7K4M2 Transaction | Synthetic fixture Q7K4M2. Simulated INR 12.34 debit at Example Test Shop. No real transaction. | None |
| Before initial fetch | Panam B31 Q7K4M2 Statement | Synthetic fixture Q7K4M2. The attached PDF contains test text only. | Fixture PDF |
| Before initial fetch | Panam B31 Q7K4M2 Investment | Synthetic fixture Q7K4M2. Simulated holding of 2 units of EXAMPLE. No real holding. | None |
| Before initial fetch | Panam B31 Q7K4M2 Statement Control | Synthetic fixture Q7K4M2. This control must be excluded. | None |
| After initial fetch | Panam B31 Q7K4M2 Transaction | Synthetic fixture Q7K4M2. Incremental check for a simulated INR 5.67 credit. No real transaction. | None |

In **Financial Imports**, set Sender email to the same dedicated mailbox in every rule. Paste each of the first three full subjects into **Subject contains** as written. Enable transaction, statement and demat/investment rules for their respective subjects and a second identical statement rule for overlap. Leave mappings blank and disable every other rule. Set both initial date fields to the approved day.

### Prepared owner browser procedure (historical; do not resume now)

The following procedure was prepared for the one-day synthetic rehearsal and is retained as historical setup context. The approved date window has ended and the preview fetch guard is locked. Do not resume Fetch Everything, send the incremental fixture, or perform further live Gmail checks until the owner explicitly approves a B4 verification window.

1. Sign into Vercel in independent browser profiles A and B and sign into Panam with the same dedicated synthetic Google account in each. In A, visit `/api/health` on the protected alias and confirm the Panam JSON response. Connect Gmail from **Financial Imports** using that same identity. From **Profile**, select **Check Gmail access** and confirm **Gmail access is active**, which exercises server-side refresh without listing mail.
2. Capture the synthetic workspace’s account balances, transaction counts and sync revision before fetching. Create the four rules in A. In B, open **Financial Imports** and confirm the same rules.
3. The planned initial-fetch expectation was four rules checked, three matching messages and three newly staged messages, with one statement and two rule associations. The actual run is recorded below: two messages staged and the statement fixture excluded by exact subject matching. The owner has deferred any further live fetch until B4.
4. Download the PDF from history. Run `shasum -a 256 panam-b31-q7k4m2.pdf` on the downloaded copy and compare with `6f510d16a2e81eafcbe8d555a556837849eeb8a00ee02469278aa2f84e04bb10`. Check file access from a second synthetic Google identity and from a signed-out session. A different Google workspace should see no first-owner rules, history, body or PDF.
5. Incremental and repeated fetch steps were not performed. They are deferred to B4 acceptance after explicit owner approval.
6. Open both legacy Gmail routes in the cloud build and check that they expose local file/text review and a link to Financial Imports. Confirm no direct Gmail fetch or legacy on-open Gmail request occurs. No manual review submission is needed. Relock the Function when finished.

### Status and retention

**B3 status: implemented and owner-accepted with deferred verification; not fully verified.** The protected preview used the existing isolated Neon branch and OAuth configuration. The owner authorized the dedicated synthetic mailbox `enricsneelamkavil@gmail.com` and the India date `2026-12-05`; access was constrained to that sender, the approved exact subjects and that date. The owner confirmed Gmail access and an initial Fetch Everything completed. The run evaluated all four enabled rules (one transaction, two overlapping statement rules and one investment rule), completed without a remaining page, staged Transaction and Investment once, excluded the Statement Control, and left the financial ledger unchanged. The Statement fixture was not staged because the received candidate subject did not exactly equal the approved fixture subject; it did not proceed to attachment discovery or storage. The live Gmail diagnostic checked candidate metadata only and left nonmatching content unread. The existing staged messages and rules were preserved. The preview Function has now been relocked with `PANAM_GMAIL_VERIFICATION=locked`.

The owner accepted current B3 functionality and deferred further live verification until B4, when real financial statements may be used only after explicit approval. The following remain unverified on live Gmail and are B4 acceptance items: statement PDF discovery/download and SHA-256 integrity; private owner-only attachment retrieval and cross-user denial; incremental checkpoint behavior; repeated and overlapping-rule live deduplication; and rules/staged imports/history across independent authenticated browser profiles. The completed initial run is evidence of a successful initial fetch for the two matched messages only. No incremental test was started. Synthetic mocked-Gmail tests cover their isolated equivalents. The fixture PDF checksum `6f510d16a2e81eafcbe8d555a556837849eeb8a00ee02469278aa2f84e04bb10` is only a local fixture baseline, not evidence of a live download.

B3 retains matched source metadata, bounded text, supported PDF bytes, rule associations, run history and dedupe identifiers in owner-scoped Neon staging, outside the financial ledger. Removing a saved rule does not remove its historical associations or staged messages. There is no automatic purge for this isolated preview; staged synthetic records remain there. Confirm retention and purge policy before any use with real mail.

### 5 December 2026 initial fetch investigation

The owner reported sending the four fixtures, confirming Gmail access and receiving Panam JSON through the protected alias. The isolated database showed one active Google identity with a connected same-subject read-only Gmail grant. It had one enabled transaction rule with the approved sender and a subject outside the fixture allowlist. There were no fetch runs, task checkpoints, staged messages or attachments. The start endpoint validates enabled rules before inserting a run or calling Gmail. For this rule configuration it returns HTTP 403 with “Enable only the approved synthetic sender and exact fixture subjects.” The filtered Function log lookup did not provide a request-level status.

The approved India date corresponds to 4 December at 18:30 UTC through 5 December at 18:30 UTC. The rejection occurred before pagination or staging. The existing scope and code remain in use. The owner was asked to disable the mismatched rule without deleting it, save the four exact fixture rules, and repeat the initial fetch. Live acceptance remains pending.


### Follow-up on the empty import history

The isolated owner had four enabled rules and the previous rule was disabled. The transaction and two statement rules matched the approved fixture pairs. The investment rule held the statement subject. Both subjects are allowlisted, so this would omit the investment fixture without explaining the start rejection. The grant was connected and the approved window was still active during the reported attempts.

Vercel request records confirmed HTTP 403 from the forwarded fetch-start endpoint at 21:00 and 21:01 IST. They do not include response bodies. Neon showed no run or staged records. The previous frontend rendered the error above the fetch controls under Google account. The updated frontend displays start and resume errors in the fetch panel and explains missing or reversed dates before submission. The local Chromium test covers a visible HTTP 403, date validation and interrupted-run recovery.

The stable alias now points to protected preview deployment `dpl_ZwbRG6qKAtmy97bjqGwNe3ZipeL7` with the same Neon API rewrite. Unsigned traffic still redirects to Vercel sign-in. The owner was asked to correct the investment subject and capture the inline response on the next attempt. The specific server rejection and live acceptance remain pending.

### Statement fixture investigation

The initial run completed at 21:47 IST. All four rule tasks finished, including the two enabled statement rules with the exact approved sender and subject. Transaction and Investment each staged once. The run had two associations, two staged messages, zero attachments and zero ledger transactions.

A diagnostic repeated the approved statement query over the original run window. Gmail returned two candidates. One was the synthetic Statement Control and the other did not match the exact approved subject. Their metadata was checked and their content was left unread. Both candidates were excluded, which explains why the run could complete without a statement. The run did not reach PDF discovery, download or private staging for either candidate. Live PDF integrity and owner-only retrieval remain unverified. The staged messages and rules were preserved. No incremental rehearsal was started.

## B4.1 transaction email review verification

Use already-staged synthetic bank and card messages. Keep `PANAM_GMAIL_VERIFICATION=locked` and leave hosted environments and live Gmail untouched. The focused integration test creates synthetic users and stages fixture rows directly in a disposable local PostgreSQL database. It exercises the authenticated Financial Imports and sync APIs with separate sessions and two IndexedDB replicas.

On pinned Node 24.15.0, initialize a disposable PostgreSQL cluster bound to loopback. Create the empty `panam_b1_b41` database and run the checked-in [migration runner](../backend/migrate.mjs) with `PANAM_B1_DATABASE=panam_b1_b41` and a direct local `DATABASE_URL_UNPOOLED`. Create the three local logins `panam_b1_app`, `panam_b1_auth` and `panam_b1_vault` in their corresponding `panam_app`, `panam_auth` and `panam_vault` roles. An isolated trust-auth cluster in a local disposable directory allows the test to connect as those three logins without real credentials.

```sh
node_modules/.bin/vitest run src/domain/import/emailTransaction.test.ts src/domain/import/transactionParser.test.ts src/domain/import/refundMatcher.test.ts src/data/repositories/transaction-integrity.test.ts
PANAM_B41_TEST_URL=postgresql://127.0.0.1:55491/panam_b1_b41 node_modules/.bin/vitest run --config backend/vitest.config.ts backend/transaction-email-review.test.ts backend/sync.test.ts backend/gmail-verification.test.ts
npm run typecheck
NEXT_PUBLIC_PANAM_CLOUD_AUTH=true npm run build
NEXT_PUBLIC_PANAM_CLOUD_AUTH=true node_modules/.bin/playwright test e2e/financial-imports.spec.ts --project=chromium
```

Local results were 41 focused parser and transaction checks, four backend checks, and two Chromium smoke tests. The legacy B2 test gated on a hosted Neon branch was skipped. TypeScript and targeted ESLint passed. The local PostgreSQL migration passed through schema 009. The tests covered bank debits and credits, card purchases and refunds, UPI, exact foreign decimals, ambiguous account numbers, malformed data, manual correction, near and confirmed duplicates, review idempotency and concurrency, owner isolation, and matching ledger events and balances on two devices.

Turbopack's worker-port bind was denied on this machine. The cloud static export passed with `NEXT_PUBLIC_PANAM_CLOUD_AUTH=true node_modules/.bin/next build --webpack` and `node scripts/generate-sw-precache.mjs`. A loopback Node static server served that export to a single Playwright worker after the default Python server stalled during asset loading. The browser tests used mocked APIs, while the authenticated backend test exercised real local PostgreSQL and IndexedDB sync.

The owner’s B3 live rehearsal remains deferred. A future approved B4 acceptance window must verify statement PDF retrieval and SHA-256 integrity, owner-only and cross-user attachment behavior, incremental checkpoints, repeat and overlapping-rule deduplication, and visibility of rules, sources and history in independent authenticated browser profiles. See [B3 status and retention](#status-and-retention).

## B4.2a statement backend verification

Keep Gmail fetching locked and do not use real statement data. `backend/statement-parsing.test.ts` builds text-based unencrypted and R2-encrypted PDF fixtures in memory. `backend/statement-imports.test.ts` uses a synthetic PostgreSQL-client harness to exercise owner-bound AES-GCM, successful unlock and password reuse, replacement/deletion, the five-attempt bound, shared attachment retention, interrupted deletion rollback/retry, idempotent source removal and cross-owner rejection. These service tests do not contact Gmail, S3, hosted databases or real owner data.

On pinned Node 24.15.0, run the focused checks and TypeScript/lint gates:

```sh
node_modules/.bin/vitest run --config backend/vitest.config.ts backend/statement-parsing.test.ts backend/statement-imports.test.ts
npm run typecheck
node_modules/.bin/eslint backend/index.ts backend/statement-imports.ts backend/pdf-text.ts backend/statement-imports.test.ts backend/statement-parsing.test.ts backend/transaction-email-review.ts src/domain/import/statementDocument.ts src/domain/import/statementParser.ts src/domain/import/statementReconciler.ts
NEXT_PUBLIC_PANAM_CLOUD_AUTH=true node_modules/.bin/next build --webpack
node scripts/generate-sw-precache.mjs
```

The SQL migration was applied and rechecked using the isolated loopback `panam_b1_b41` test database. This checkpoint produced two focused files/nine passing tests, clean TypeScript and targeted ESLint, and a successful 64-route static export. The default Turbopack build was blocked by the sandbox worker-port restriction; the webpack static-export build succeeded. These checks do not replace B3 hosted/live verification, B4.2b UI acceptance, real Postgres approval/concurrency acceptance or statement-format coverage beyond the stated parser boundary.

## B4.2b statement review UI verification

Statement review is added to the cloud Financial Imports screen (`/email`, `StatementReviews`); it reuses B4.2a. Keep Gmail fetching locked and use only synthetic PDFs/statements. No backend change is made; no live Gmail, no real financial statements.

On pinned Node 24.15.0, run focused checks, TypeScript, targeted ESLint and the static export, plus the focused UI tests and synthetic desktop/mobile Playwright smoke:

```sh
node_modules/.bin/vitest run src/components/email/statement-reviews.test.tsx src/domain/import/statementParser.test.ts src/domain/import/statementReconciler.test.ts
npm run typecheck
node_modules/.bin/eslint src/components/email/statement-reviews.tsx src/components/email/statement-reviews.test.tsx src/lib/statement-review.ts src/components/email/financial-imports.tsx e2e/statement-reviews.spec.ts
NEXT_PUBLIC_PANAM_CLOUD_AUTH=true node_modules/.bin/next build --webpack
node scripts/generate-sw-precache.mjs
NEXT_PUBLIC_PANAM_CLOUD_AUTH=true node_modules/.bin/playwright test e2e/statement-reviews.spec.ts
```

Focused UI tests cover loading, empty, actionable error, statement-card fields, unknown-as-Unknown, incomplete extraction, saved-password section without rendering passwords, source-deletion confirmation preserving approved ledger transactions, blocking incomplete lines, and per-line backend approval failures. The Playwright smoke runs on Chromium (desktop) and mobile Safari (iPhone 13) with a synthetic statement fixture, checking layout (no horizontal overflow), unknown fields, individual + bulk approval, saved-passwords section, and source-removal confirmation. Backend B4.2a synthetic tests remain authoritative for approval safeguards, encryption and source deletion. A saved-password listing endpoint is not provided by B4.2a (reported blocker; backend not rewritten). These checks do not replace B4.2a backend tests, B3 hosted/live verification, real-Postgres acceptance or statement-format coverage.

## B4.2b.1 saved-password management verification

Narrowly scoped; no schema change, no encryption change, no backend rewrite of B4.2a safeguards, no live Gmail, no real statements.

On pinned Node 24.15.0:

```sh
node_modules/.bin/vitest run --config backend/vitest.config.ts backend/statement-imports.test.ts backend/statement-parsing.test.ts
node_modules/.bin/vitest run src/components/email/statement-reviews.test.tsx
npm run typecheck
node_modules/.bin/eslint backend/statement-imports.ts backend/index.ts backend/statement-imports.test.ts src/components/email/statement-reviews.tsx src/components/email/statement-reviews.test.tsx src/lib/statement-review.ts
```

`GET /api/financial-imports/statements/passwords` (authenticated, owner-scoped, `X-Panam-Workspace-Owner`) returns `{ credentials: [...] }`. `POST /api/financial-imports/statements/passwords` `save` returns `{ saved: true, credential }`; `delete` returns `{ deleted: true }`. No plaintext password, ciphertext, `key_id`, nonce/tag, or unlock token is returned. Focused tests cover metadata listing, creation, replacement, deletion, cross-user denial and absence of sensitive material; UI test verifies retrieval after a fresh session. `docs/14-known-issues.md` updated.

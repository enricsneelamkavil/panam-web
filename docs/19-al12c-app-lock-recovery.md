# 19 — AL1.2c same-owner app-lock recovery

AL1.2c supports a forgotten readable or unreadable passphrase on an installed cloud cache or
an original local database when its device binding and namespace already associate it with the
signed-in financial owner.
The database must have an enabled, owner-bound enrollment, exactly one matching app-lock
credential and a usable stored AES-GCM master key.

## Identity and authorization

- Recovery requires an existing enabled owner mapping, a non-guest Better Auth identity with
  verified email, and one Google account with the independently recorded `openid` grant.
  Better Auth records the grant when creating a direct Google account. Normal sign-in leaves
  the account scope unchanged. The separate guest-link writer has recorded `google_linked`
  in its PostgreSQL transaction since its introduction. Any guest identity audit history or
  missing independent grant evidence makes the owner ineligible. This preserves CL9 linking
  and account recovery while denying app-lock recovery for linked guests.
- A locked workspace explicitly starts the recovery purpose of the existing Google OAuth flow.
  The server checks the expected owner and stores a ten-minute attempt bound to the Google subject,
  active session and a browser challenge. The challenge hashes a random tab-local nonce, owner,
  exact database name and credential snapshot. Google authorization uses PKCE, nonce and server-side
  ID-token verification. A fresh code exchange can use an existing Google session.
- A matching callback creates a five-minute proof. Each owner has at most one attempt or proof.
  A new start replaces it. The authenticated, rate-limited consume request atomically deletes
  the verified proof after rechecking the subject, owner, session and browser binding. Sign-out
  deletes the session's attempts and proofs. An owner or session switch makes the original proof
  unusable from the new session. The app also discards pending local state on observed sign-out or
  owner changes. Cookies, browser Google identity, GIS claims and legacy WebAuthn supply no proof.

## Local transaction and interruption

The app checks the original device binding or installed cache marker and snapshots the credential
and enrollment before Google authorization. It checks the target again after confirmation, then
uses one IndexedDB write transaction to compare the snapshot and read the existing master key.
The transaction replaces ciphertext on the same credential ID and advances the enrollment revision.
Financial records and integer-paise amounts, relationships, unrelated secrets, the key, workspace
bindings, commands, conflicts and sync revisions are outside those writes.

The UI stays locked during recovery and requires a separate successful verification of the new
passphrase. A lost response or aborted write requires a fresh Google attempt. A reload after a
committed write still requires unlocking with the new passphrase. The browser sends neither the
passphrase nor provider tokens to the recovery endpoints. Tab storage holds only flow state.

## AL1.4b migration and release

Strict readiness is active in the ordinary local and cloud candidate builds. The Vercel build
command and Next.js configuration enforce the deployment hold. AL1.4c and separate integration
approval are required before release. [Owner decisions AD01–AD06](08-decisions.md#al14b-owner-approved-app-lock-decisions)

| Device-local evidence | Candidate behavior |
| --- | --- |
| Newly created database with an unenrolled marker | Opens normally and can enroll a passphrase without Google. |
| Enabled marker with one matching readable passphrase | Requires that passphrase or a current verified device enrollment. |
| Disabled marker with one matching readable passphrase | Stays disabled. Keeps the credential and key. |
| One readable unmarked legacy passphrase | Accepts the existing passphrase, then records a device-local enrollment for the existing scope. Keeps the same credential ID, ciphertext and key. This works with or without a cloud owner. |
| Unmarked database with no passphrase | Blocks access because earlier enrollment cannot be established. Legacy WebAuthn alone cannot unlock it. |
| Missing enrolled credential, duplicates, contradictory markers or mismatched owner | Blocks access and preserves the records. The legacy setting and portable backups provide no enrollment or recovery evidence. |
| Missing key with ciphertext or invalid stored key | Blocks access and preserves the ciphertext and any existing key. |
| Temporary storage or browser crypto failure | Blocks access and offers retry. |

Eligible direct Google owners can recover a forgotten passphrase or an unreadable credential with
a verified owner-bound enabled enrollment, the matching credential envelope and a usable key.
The session response reports eligibility based on the same identity check used by recovery
start and consume. Guests and guest-linked owners share a stable financial owner ID over CL9
linking. They retain supported passphrase and device unlock but are ineligible for app-lock
recovery. Recovery also excludes unbound originals, ambiguous provenance or enrollment, missing
credentials, missing or invalid keys, and loss of access to the independent Google identity.

Before any separately approved update of the personal installation, verify the current passphrase
in the existing installation. Retain the original browser profile, site data and authenticators.
If already unlocked, keep an independent portable financial backup and reconcile it before the
upgrade. A portable backup cannot establish enrollment or recreate device-local keys, credentials,
or pending sync state. An unknown or unreadable credential state should be resolved before any
personal installation upgrade. AL1.4b verification uses synthetic data only.

Enrollment and credentials stay on the device and are excluded from publication, synchronization,
and portable backups. App lock protects local UI access under D-06. Direct IndexedDB access can
still read the ledger. [Verified device authentication](20-al13-device-authentication.md)

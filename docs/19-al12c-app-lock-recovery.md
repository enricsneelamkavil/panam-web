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

## Release limits

`NEXT_PUBLIC_PANAM_AL1_READINESS` stays opt-in for local verification. Recovery requires an online
session and usable key, and does not cover guests, guest-linked or provenance-ambiguous identities,
unbound originals, ambiguous legacy enrollment, missing credentials or missing/invalid keys.
See [AL1.3 device authentication](20-al13-device-authentication.md) for verified local WebAuthn.
App lock protects local UI access as defined in D-06.
IndexedDB ledger contents remain readable to someone with direct access to the browser profile.

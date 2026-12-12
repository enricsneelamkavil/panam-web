# 20 — AL1.3 verified device authentication

WebAuthn is a second local app-lock method in the strict readiness gate. The user must first have a
usable local passphrase. Enrollment, replacement and removal each require a fresh successful
verification of that passphrase. A local-only installation can enroll and unlock without Google.

The device enrollment stays in the workspace's IndexedDB metadata. It records the exact database,
financial owner binding when present, passphrase enrollment revision and credential snapshot, WebAuthn credential ID, public key,
random user handle, origin, relying-party ID, sign count, and backup eligibility and state. The
authenticator holds the private key. Publication, synchronization and portable backups exclude the
device enrollment. Synced lock settings never supply enrollment evidence.

The single new direct dependency, `@simplewebauthn/server@14.2.0`, verifies both ceremonies
with browser Web Crypto. Native browser APIs start the ceremonies. This keeps signature,
COSE, CBOR and authenticator-data parsing in a maintained verifier and avoids a separate client
library. Panam requests no attestation and accepts only the corresponding none format.
Its CBOR dependency is pinned to 0.2.11 because 0.2.13 assumes `SharedArrayBuffer` exists.
The static app can verify responses in ordinary secure browser contexts without cross-origin isolation.
The verifier uses no remote metadata service. Panam creates a fresh, single-use 60-second
challenge, requires a top-level secure context, and verifies the intended credential and owner.
Both user presence and user verification are required. Verification may use a device PIN or
another authenticator mechanism. Single-device credentials can report a zero counter. When they
report a nonzero counter its successful value must advance. Backup-eligible credentials can move
between authenticator copies, so Panam relies on the signed challenge and stable backup eligibility
for these credentials and records their reported backup state.

Before accepting a result, the app rechecks cloud authorization and atomically compares the
credential and enrollment snapshots. Sign-out, owner changes, expiry, or interruption reject the
pending result. Authentication works offline only for a cache the CL7/CL8 gate already authorizes.
Passphrase unlock remains available. Recovery stays governed by the separate
[AL1.2c contract](19-al12c-app-lock-recovery.md).

The retired implementation never stored a verified registration. Existing legacy credentials
remain on the authenticator and cannot unlock Panam. A user with a readable passphrase can unlock
and enroll a verified credential. Claiming a previously unbound original invalidates its local-only
device enrollment. The passphrase still works, and the user can explicitly enroll again in the
owner-bound scope. CL9 guests keep their financial owner ID when linking Google, so the existing
owner-bound local enrollment remains usable after linking. [Migration and recovery limits](19-al12c-app-lock-recovery.md#al14b-migration-and-release)

Playwright uses a Chromium virtual authenticator for browser ceremony tests. Mobile WebKit
exercises the passphrase and recovery paths. AL1.4c should verify the resolved verifier and CBOR
versions, review applicable advisories and pinned-parser compatibility, and verify registration
and authentication from the production static bundle without `SharedArrayBuffer` or cross-origin
isolation. Physical authenticator checks should cover the device verification methods under
release consideration. The verifier and CBOR pin stay unchanged pending that verification.

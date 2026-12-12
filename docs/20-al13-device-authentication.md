# 20 — AL1.3 owner-bound device authentication

AL1.3 adds WebAuthn as a second local app-lock method in the opt-in readiness gate. An
established owner must first set a usable local passphrase. Enrollment, replacement and removal
each require a fresh successful verification of that passphrase.

The device enrollment stays in the workspace's IndexedDB metadata. It records the exact database,
owner, passphrase enrollment revision and credential snapshot, WebAuthn credential ID, public key,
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

The old implementation never stored an owner-bound registration. Existing legacy credentials
remain on the authenticator and cannot be adopted as evidence by the opt-in gate. An owner with a
readable passphrase can unlock, then enroll a new device credential. Legacy-only access and the
combined rollout policy remain unresolved. Strict readiness stays opt-in and app lock remains a
local UI protection boundary under D-06.

Playwright uses a Chromium virtual authenticator for browser ceremony tests. Mobile WebKit
exercises the passphrase and recovery paths. Physical authenticators and real-device verification
methods require separate testing.

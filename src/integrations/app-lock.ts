/** Optional WebAuthn UI gate + encrypted local passphrase; NOT data encryption. */
import { secretsService } from "@/data/secrets/aes";

import type { RepoContext } from "@/data/repositories/run";
const REF = "app-lock";
export function webAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    !!navigator.credentials &&
    !!window.PublicKeyCredential
  );
}
export async function registerWebAuthn(): Promise<void> {
  if (!webAuthnSupported())
    throw new Error("WebAuthn platform authenticator unavailable; use local passphrase.");
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: "Panam Web", id: window.location.hostname },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: "local",
        displayName: "Local Panam",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "preferred",
      },
      timeout: 60000,
      attestation: "none",
    },
  });
  if (!credential) throw new Error("WebAuthn registration cancelled.");
}
export async function unlockWithWebAuthn(): Promise<void> {
  if (!webAuthnSupported()) throw new Error("WebAuthn unavailable; use local passphrase.");
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: window.location.hostname,
      userVerification: "required",
      allowCredentials: [],
      timeout: 60000,
    },
  });
  if (!assertion) throw new Error("Authentication cancelled.");
}
export async function setAppLockPassphrase(ctx: RepoContext, passphrase: string): Promise<void> {
  if (passphrase.length < 6) throw new Error("Passphrase must be at least six characters.");
  const result = await secretsService(ctx).set({
    kind: "appLock",
    refId: REF,
    plaintext: passphrase,
  });
  if (!result.ok) throw new Error("Could not save the passphrase.");
}
export async function hasAppLockPassphrase(ctx: RepoContext): Promise<boolean> {
  return (await secretsService(ctx).listByKind("appLock")).some((s) => s.refId === REF);
}
export async function clearAppLockPassphrase(ctx: RepoContext): Promise<void> {
  const records = await secretsService(ctx).listByKind("appLock");
  for (const record of records.filter((s) => s.refId === REF))
    await secretsService(ctx).remove(record.id);
}
export async function unlockWithPassphrase(ctx: RepoContext, passphrase: string): Promise<void> {
  const records = await secretsService(ctx).listByKind("appLock");
  const record = records.find((s) => s.refId === REF);
  if (!record) throw new Error("No local passphrase; use WebAuthn or set one.");
  const secret = await secretsService(ctx).get(record.id);
  if (!secret.ok || secret.value !== passphrase) throw new Error("Incorrect passphrase.");
}

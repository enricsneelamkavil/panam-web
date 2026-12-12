import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { decodeAttestationObject } from "@simplewebauthn/server/helpers";

export function deviceAuthenticationSupported() {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    window.top === window &&
    typeof PublicKeyCredential !== "undefined" &&
    !!navigator.credentials
  );
}

function encode(bytes: ArrayBuffer | Uint8Array) {
  const view = ArrayBuffer.isView(bytes) ? bytes : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...view))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function decode(value: string) {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
    char.charCodeAt(0),
  );
}

const lifetime = 60_000;

function ceremony(signal: AbortSignal) {
  if (!deviceAuthenticationSupported())
    throw new Error("Device authentication is unavailable. Use your passphrase.");
  signal.throwIfAborted();
  const origin = location.origin;
  const rpId = location.hostname;
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const expected = encode(challenge);
  const started = performance.now();
  const expiresAt = Date.now() + lifetime;
  let consumed = false;
  function check() {
    signal.throwIfAborted();
    if (Date.now() >= expiresAt || performance.now() - started >= lifetime)
      throw new Error("Device authentication expired. Try again.");
  }
  return {
    origin,
    rpId,
    challenge,
    check,
    expectedChallenge(value: string) {
      check();
      if (consumed) return false;
      consumed = true;
      return value === expected;
    },
  };
}

function requireCredential(result: Credential | null) {
  if (!(result instanceof PublicKeyCredential) || result.type !== "public-key")
    throw new Error("Device authentication was not completed.");
  const rawId = encode(result.rawId);
  if (result.id !== rawId) throw new Error("The device returned an invalid credential.");
  return {
    credential: result,
    fields: { id: rawId, rawId, type: "public-key" as const, clientExtensionResults: {} },
  };
}

export async function registerDevice(signal: AbortSignal) {
  const flow = ceremony(signal);
  const userId = crypto.getRandomValues(new Uint8Array(32));
  try {
    const { credential, fields } = requireCredential(
      await navigator.credentials.create({
        signal,
        publicKey: {
          challenge: flow.challenge,
          rp: { id: flow.rpId, name: "Panam" },
          user: { id: userId, name: "Panam app lock", displayName: "Panam app lock" },
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          timeout: lifetime,
          authenticatorSelection: {
            authenticatorAttachment: "platform",
            residentKey: "discouraged",
            userVerification: "required",
          },
          attestation: "none",
        },
      }),
    );
    flow.check();
    const attestation = credential.response;
    if (
      !(attestation instanceof AuthenticatorAttestationResponse) ||
      decodeAttestationObject(new Uint8Array(attestation.attestationObject)).get("fmt") !== "none"
    )
      throw new Error();
    const result = await verifyRegistrationResponse({
      response: {
        ...fields,
        response: {
          clientDataJSON: encode(attestation.clientDataJSON),
          attestationObject: encode(attestation.attestationObject),
        },
      },
      expectedChallenge: flow.expectedChallenge,
      expectedOrigin: flow.origin,
      expectedRPID: flow.rpId,
      expectedType: "webauthn.create",
      supportedAlgorithmIDs: [-7, -257],
      requireUserPresence: true,
      requireUserVerification: true,
    });
    flow.check();
    if (!result.verified || !result.registrationInfo) throw new Error();
    const { credential: key, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
    if (key.id !== fields.id) throw new Error();
    return {
      credentialId: key.id,
      publicKey: encode(key.publicKey),
      userHandle: encode(userId),
      origin: flow.origin,
      rpId: flow.rpId,
      counter: key.counter,
      backupEligible: credentialDeviceType === "multiDevice",
      backedUp: credentialBackedUp,
    };
  } catch {
    flow.check();
    throw new Error("Could not register this device. Try again.");
  }
}

type DeviceKey = Awaited<ReturnType<typeof registerDevice>>;

export async function authenticateDevice(device: DeviceKey, signal: AbortSignal) {
  const flow = ceremony(signal);
  if (device.origin !== flow.origin || device.rpId !== flow.rpId)
    throw new Error("The enrolled device belongs to a different origin.");
  try {
    const { credential, fields } = requireCredential(
      await navigator.credentials.get({
        signal,
        publicKey: {
          challenge: flow.challenge,
          rpId: flow.rpId,
          allowCredentials: [{ type: "public-key", id: decode(device.credentialId) }],
          userVerification: "required",
          timeout: lifetime,
        },
      }),
    );
    flow.check();
    const assertion = credential.response;
    if (
      !(assertion instanceof AuthenticatorAssertionResponse) ||
      fields.id !== device.credentialId ||
      (assertion.userHandle !== null && encode(assertion.userHandle) !== device.userHandle)
    )
      throw new Error();
    const result = await verifyAuthenticationResponse({
      response: {
        ...fields,
        response: {
          clientDataJSON: encode(assertion.clientDataJSON),
          authenticatorData: encode(assertion.authenticatorData),
          signature: encode(assertion.signature),
        },
      },
      credential: {
        id: device.credentialId,
        publicKey: decode(device.publicKey),
        // Synced authenticator copies do not share a reliable monotonic counter.
        counter: device.backupEligible ? 0 : device.counter,
      },
      expectedChallenge: flow.expectedChallenge,
      expectedOrigin: flow.origin,
      expectedRPID: flow.rpId,
      expectedType: "webauthn.get",
      requireUserVerification: true,
    });
    flow.check();
    const { credentialDeviceType, credentialBackedUp, newCounter } = result.authenticationInfo;
    if (!result.verified || (credentialDeviceType === "multiDevice") !== device.backupEligible)
      throw new Error();
    return { counter: newCounter, backedUp: credentialBackedUp };
  } catch {
    flow.check();
    throw new Error("Device authentication failed. Use your passphrase or try again.");
  }
}

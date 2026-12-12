import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authenticateDevice, registerDevice } from "./device-authentication";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = pair.publicKey.export({ format: "jwk" });
const keyCose = isoCBOR.encode(
  new Map<number, number | Uint8Array>([
    [1, 3],
    [3, -257],
    [-1, Uint8Array.from(Buffer.from(jwk.n!, "base64url"))],
    [-2, Uint8Array.from(Buffer.from(jwk.e!, "base64url"))],
  ]),
);
const credential = Buffer.from("panam-synthetic-credential");
const user = Buffer.from("panam-synthetic-user");
const controller = () => new AbortController().signal;

function buffer(bytes: Uint8Array) {
  return Uint8Array.from(bytes).buffer;
}

function originData(challenge: BufferSource, type: string, origin = location.origin) {
  return Buffer.from(
    JSON.stringify({
      type,
      origin,
      challenge: Buffer.from(challenge as ArrayBuffer).toString("base64url"),
    }),
  );
}

function authData(rpId: string, flags: number, counter: number) {
  const data = Buffer.alloc(37);
  createHash("sha256").update(rpId).digest().copy(data);
  data[32] = flags;
  data.writeUInt32BE(counter, 33);
  return data;
}

class FixtureAttestation {
  constructor(
    readonly clientDataJSON: ArrayBuffer,
    readonly attestationObject: ArrayBuffer,
  ) {}
}

class FixtureAssertion {
  constructor(
    readonly clientDataJSON: ArrayBuffer,
    readonly authenticatorData: ArrayBuffer,
    readonly signature: ArrayBuffer,
    readonly userHandle: ArrayBuffer | null,
  ) {}
}

class FixtureCredential {
  readonly id: string;
  readonly rawId: ArrayBuffer;
  readonly type = "public-key";
  constructor(
    readonly response: FixtureAttestation | FixtureAssertion,
    id = credential,
  ) {
    this.id = id.toString("base64url");
    this.rawId = buffer(id);
  }
}

const get = vi.fn<(request: CredentialRequestOptions) => Promise<FixtureCredential | null>>();
const create = vi.fn<(request: CredentialCreationOptions) => Promise<FixtureCredential | null>>();

function enrolled(overrides: Partial<Parameters<typeof authenticateDevice>[0]> = {}) {
  return {
    credentialId: credential.toString("base64url"),
    publicKey: Buffer.from(keyCose).toString("base64url"),
    userHandle: user.toString("base64url"),
    origin: location.origin,
    rpId: location.hostname,
    counter: 0,
    backupEligible: false,
    backedUp: false,
    ...overrides,
  };
}

function assertion(
  options: CredentialRequestOptions,
  {
    origin = location.origin,
    rpId = location.hostname,
    flags = 5,
    counter = 1,
    type = "webauthn.get",
    badSignature = false,
    id = credential,
    handle = user,
  } = {},
) {
  const client = originData(options.publicKey!.challenge, type, origin);
  const auth = authData(rpId, flags, counter);
  const signature = sign(
    "sha256",
    Buffer.concat([auth, createHash("sha256").update(client).digest()]),
    pair.privateKey,
  );
  if (badSignature) signature.fill(0);
  return new FixtureCredential(
    new FixtureAssertion(buffer(client), buffer(auth), buffer(signature), buffer(handle)),
    id,
  );
}

describe("local WebAuthn verification with synthetic signed responses", () => {
  beforeEach(() => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("PublicKeyCredential", FixtureCredential);
    vi.stubGlobal("AuthenticatorAttestationResponse", FixtureAttestation);
    vi.stubGlobal("AuthenticatorAssertionResponse", FixtureAssertion);
    Object.defineProperty(navigator, "credentials", { configurable: true, value: { get, create } });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "credentials");
    vi.unstubAllGlobals();
  });

  it("verifies registration and saves the attested credential key and counter", async () => {
    create.mockImplementationOnce(async ({ publicKey }) => {
      expect(publicKey?.authenticatorSelection?.userVerification).toBe("required");
      const data = Buffer.concat([
        authData(location.hostname, 0x45, 0),
        Buffer.alloc(16),
        Buffer.from([0, credential.length]),
        credential,
        keyCose,
      ]);
      const attestation = isoCBOR.encode(
        new Map<string, string | Map<never, never> | Uint8Array>([
          ["fmt", "none"],
          ["attStmt", new Map<never, never>()],
          ["authData", Uint8Array.from(data)],
        ]),
      );
      return new FixtureCredential(
        new FixtureAttestation(
          buffer(originData(publicKey!.challenge, "webauthn.create")),
          buffer(attestation),
        ),
      );
    });
    await expect(registerDevice(controller())).resolves.toMatchObject({
      credentialId: enrolled().credentialId,
      publicKey: enrolled().publicKey,
      counter: 0,
      backupEligible: false,
      backedUp: false,
    });
  });

  it("verifies an enrolled credential's signature and disallows challenge replay", async () => {
    let signed: FixtureCredential;
    get
      .mockImplementationOnce(async (options) => {
        expect(options.publicKey?.userVerification).toBe("required");
        expect(
          options.publicKey?.allowCredentials?.map(({ id }) =>
            Buffer.from(id as ArrayBuffer).toString(),
          ),
        ).toEqual([credential.toString()]);
        signed = assertion(options);
        return signed;
      })
      .mockImplementationOnce(async () => signed);
    await expect(authenticateDevice(enrolled(), controller())).resolves.toEqual({
      counter: 1,
      backedUp: false,
    });
    await expect(authenticateDevice(enrolled(), controller())).rejects.toThrow(
      "Device authentication failed",
    );
  });

  it.each([
    ["invalid signature", { badSignature: true }],
    ["wrong origin", { origin: "https://other.example" }],
    ["wrong RP hash", { rpId: "other.example" }],
    ["wrong ceremony", { type: "webauthn.create" }],
    ["missing user presence", { flags: 4 }],
    ["missing user verification", { flags: 1 }],
    ["different credential", { id: Buffer.from("other-synthetic-id") }],
    ["different user handle", { handle: Buffer.from("other-synthetic-user") }],
    ["backup eligibility changed", { flags: 13 }],
    ["backup state without eligibility", { flags: 21 }],
  ] as const)("rejects a signed response with %s", async (_label, options) => {
    get.mockImplementationOnce(async (request) => assertion(request, options));
    await expect(authenticateDevice(enrolled(), controller())).rejects.toThrow(
      "Device authentication failed",
    );
  });

  it("accepts zero counters and tracks signed backup state while rejecting single-device rollback", async () => {
    get.mockImplementationOnce(async (request) => assertion(request, { counter: 0 }));
    await expect(authenticateDevice(enrolled(), controller())).resolves.toEqual({
      counter: 0,
      backedUp: false,
    });
    get.mockImplementationOnce(async (request) => assertion(request, { counter: 1 }));
    await expect(authenticateDevice(enrolled({ counter: 1 }), controller())).rejects.toThrow(
      "Device authentication failed",
    );
    get.mockImplementationOnce(async (request) => assertion(request, { counter: 0, flags: 29 }));
    await expect(
      authenticateDevice(enrolled({ counter: 40, backupEligible: true }), controller()),
    ).resolves.toEqual({ counter: 0, backedUp: true });
  });

  it("expires pending challenges and rejects cancellation and unsupported contexts", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    get.mockImplementationOnce(async (request) => {
      vi.mocked(Date.now).mockReturnValue(now + 60_000);
      return assertion(request);
    });
    await expect(authenticateDevice(enrolled(), controller())).rejects.toThrow("expired");
    vi.mocked(Date.now).mockReturnValue(now);
    get.mockResolvedValueOnce(null);
    await expect(authenticateDevice(enrolled(), controller())).rejects.toThrow(
      "Device authentication failed",
    );
    vi.stubGlobal("isSecureContext", false);
    await expect(authenticateDevice(enrolled(), controller())).rejects.toThrow("unavailable");
  });
});

/**
 * Identifier helper (`09` §2: `lib/ids`).
 *
 * IDs are opaque UUID v4 strings. `crypto.randomUUID` requires a secure
 * context, so a `getRandomValues` fallback keeps local HTTP hosting usable.
 */

const HEX = "0123456789abcdef";

/** Formats 16 random bytes as an RFC 4122 version 4 UUID. */
export function uuidV4FromBytes(bytes: Uint8Array): string {
  if (bytes.length !== 16) throw new RangeError("Expected 16 bytes");

  const view = Uint8Array.from(bytes);
  view[6] = ((view[6] ?? 0) & 0x0f) | 0x40;
  view[8] = ((view[8] ?? 0) & 0x3f) | 0x80;

  let out = "";
  for (let i = 0; i < view.length; i += 1) {
    const byte = view[i] ?? 0;
    if (i === 4 || i === 6 || i === 8 || i === 10) out += "-";
    out += HEX[byte >> 4];
    out += HEX[byte & 0x0f];
  }
  return out;
}

function randomBytes(): Uint8Array {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytes;
}

export function newId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return uuidV4FromBytes(randomBytes());
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isId(value: string): boolean {
  return UUID_V4.test(value);
}

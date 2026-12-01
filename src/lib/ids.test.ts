import { describe, expect, it } from "vitest";

import { isId, newId, uuidV4FromBytes } from "./ids";

describe("newId", () => {
  it("produces unique version 4 identifiers", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newId()));

    expect(ids.size).toBe(200);
    for (const id of ids) expect(isId(id)).toBe(true);
  });
});

describe("uuidV4FromBytes", () => {
  it("sets the version and variant bits deterministically", () => {
    const id = uuidV4FromBytes(new Uint8Array(16));
    expect(id).toBe("00000000-0000-4000-8000-000000000000");
    expect(isId(id)).toBe(true);
  });

  it("rejects buffers of the wrong length", () => {
    expect(() => uuidV4FromBytes(new Uint8Array(15))).toThrow(RangeError);
  });
});

describe("isId", () => {
  it("accepts v4 UUIDs and rejects other strings", () => {
    expect(isId("3f2504e0-4f89-41d3-9a0c-0305e82c3301")).toBe(true);
    expect(isId("not-an-id")).toBe(false);
    expect(isId("")).toBe(false);
  });
});

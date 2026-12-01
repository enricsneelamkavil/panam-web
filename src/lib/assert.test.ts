import { describe, expect, it } from "vitest";

import { assertNever, invariant, InvariantError } from "./assert";

describe("invariant", () => {
  it("passes through truthy conditions", () => {
    expect(() => invariant(true, "ok")).not.toThrow();
  });

  it("throws a typed error for a violated invariant", () => {
    expect(() => invariant(false, "accounts must be distinct")).toThrow(InvariantError);
  });
});

describe("assertNever", () => {
  it("throws when an unexpected variant is reached", () => {
    expect(() => assertNever("unexpected" as never)).toThrow(InvariantError);
  });
});

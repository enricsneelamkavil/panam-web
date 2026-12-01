import { describe, expect, it } from "vitest";

import { err, isErr, isOk, mapResult, ok, toAppError, unwrapOr, validationError } from "./result";

describe("Result", () => {
  it("narrows ok and err values", () => {
    const success = ok(42);
    const failure = err({ kind: "domain", code: "x", message: "nope" });

    expect(isOk(success)).toBe(true);
    expect(isErr(success)).toBe(false);
    expect(isErr(failure)).toBe(true);
    expect(isOk(failure)).toBe(false);
  });

  it("maps only successful values", () => {
    expect(mapResult(ok(2), (value) => value * 3)).toEqual({ ok: true, value: 6 });

    const failure = err({ kind: "storage", code: "quota", message: "Full" });
    expect(mapResult(failure, (value: number) => value * 3)).toBe(failure);
  });

  it("falls back when unwrapping an error", () => {
    expect(unwrapOr(ok(7), 0)).toBe(7);
    expect(unwrapOr(err({ kind: "not-found", code: "gone", message: "Gone" }), 0)).toBe(0);
  });

  it("attaches a field only when one is supplied", () => {
    expect(validationError("amount.required", "Enter an amount")).toEqual({
      kind: "validation",
      code: "amount.required",
      message: "Enter an amount",
    });
    expect(validationError("amount.required", "Enter an amount", "amount")).toHaveProperty(
      "field",
      "amount",
    );
  });

  it("normalises unknown throws without retaining the original value", () => {
    const fallback = { kind: "import" as const, code: "import.failed", message: "Import failed" };

    expect(toAppError(new Error("boom"), fallback)).toEqual(fallback);
    expect(toAppError({ kind: "validation", code: "bad", message: "Bad input" }, fallback)).toEqual(
      { kind: "import", code: "bad", message: "Bad input" },
    );
    expect(toAppError("some string", fallback)).toEqual(fallback);
  });
});

/**
 * Assertion helpers (`09` §2: `lib/assert`).
 *
 * These are for programmer invariants, not user input. User input is validated
 * and returned as a `Result` (`./result.ts`), never thrown.
 */

export class InvariantError extends Error {
  override readonly name = "InvariantError";

  constructor(message: string) {
    super(message);
  }
}

export function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InvariantError(message);
}

/** Exhaustiveness guard for discriminated unions. */
export function assertNever(value: never, message = "Unexpected variant"): never {
  throw new InvariantError(`${message}: ${JSON.stringify(value)}`);
}

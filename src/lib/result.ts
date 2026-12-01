/**
 * Result and error primitives (`09` §16).
 *
 * Commands never throw across a layer boundary and never return bare strings;
 * they return `Result<T, AppError>`. `AppError.message` is user-facing and must
 * be safe to render: no amounts, notes, tokens, or account numbers.
 */

export type ErrorKind =
  "validation" | "domain" | "not-found" | "storage" | "integration" | "import";

export type AppError = {
  kind: ErrorKind;
  /** Stable machine code, e.g. `amount.not-positive`. */
  code: string;
  /** Safe to display. Never contains financial data. */
  message: string;
  /** Field path for inline validation errors. */
  field?: string;
};

export type Ok<T> = { readonly ok: true; readonly value: T };
export type Err<E = AppError> = { readonly ok: false; readonly error: E };
export type Result<T, E = AppError> = Ok<T> | Err<E>;

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

export function err<E = AppError>(error: E): Err<E> {
  return { ok: false, error };
}

export function isOk<T, E>(result: Result<T, E>): result is Ok<T> {
  return result.ok;
}

export function isErr<T, E>(result: Result<T, E>): result is Err<E> {
  return !result.ok;
}

export function mapResult<T, U, E>(result: Result<T, E>, fn: (value: T) => U): Result<U, E> {
  return result.ok ? ok(fn(result.value)) : result;
}

export function unwrapOr<T, E>(result: Result<T, E>, fallback: T): T {
  return result.ok ? result.value : fallback;
}

/** Convenience constructor for validation failures. */
export function validationError(code: string, message: string, field?: string): AppError {
  const base: AppError = { kind: "validation", code, message };
  return field === undefined ? base : { ...base, field };
}

/**
 * Normalises a caught `unknown` into an `AppError`. The original value is not
 * retained: it may contain record data, and Phase 0 forbids persisting or
 * logging financial content.
 */
export function toAppError(
  thrown: unknown,
  fallback: { kind: ErrorKind; code: string; message: string },
): AppError {
  if (
    typeof thrown === "object" &&
    thrown !== null &&
    "kind" in thrown &&
    "code" in thrown &&
    "message" in thrown
  ) {
    const candidate = thrown as Partial<AppError>;
    if (typeof candidate.code === "string" && typeof candidate.message === "string") {
      return { kind: fallback.kind, code: candidate.code, message: candidate.message };
    }
  }

  return { kind: fallback.kind, code: fallback.code, message: fallback.message };
}

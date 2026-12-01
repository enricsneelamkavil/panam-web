/**
 * Local-only logger (D-23).
 *
 * Guarantees:
 * - never sends anything over the network;
 * - accepts only primitives as context, so an entity, a transaction amount, or
 *   a note cannot be passed by accident;
 * - stays quiet in production except for errors.
 */

export type LogContext = Record<string, string | number | boolean | null | undefined>;

type Level = "debug" | "info" | "warn" | "error";

const isProduction = process.env.NODE_ENV === "production";

function emit(level: Level, message: string, context?: LogContext): void {
  if (isProduction && level !== "error") return;

  const label = `[panam:${level}] ${message}`;
  const sink = level === "error" ? console.error : level === "warn" ? console.warn : console.info;

  if (context === undefined) {
    sink(label);
    return;
  }
  sink(label, context);
}

export const logger = {
  debug: (message: string, context?: LogContext) => emit("debug", message, context),
  info: (message: string, context?: LogContext) => emit("info", message, context),
  warn: (message: string, context?: LogContext) => emit("warn", message, context),
  error: (message: string, context?: LogContext) => emit("error", message, context),
};

/**
 * Route reference parsing (`09` §4.2, D-29).
 *
 * Detail pages are static. Their entity selector arrives as a query parameter,
 * so it must be validated before any storage lookup happens. This module is
 * pure: it never reads the DOM, storage, or a router.
 */

import { isId } from "./ids";

export type ReferenceKind = "uuid" | "text";

export type ReferenceField = {
  readonly key: string;
  /** UUID for entity IDs; text for merchant/UPI names. */
  readonly kind: ReferenceKind;
  /** User-facing name used in the missing/invalid panels. */
  readonly label: string;
};

export type ReferenceValues = Readonly<Record<string, string>>;

export type RouteReference =
  | { readonly status: "ok"; readonly values: ReferenceValues }
  | { readonly status: "missing"; readonly labels: readonly string[] }
  | { readonly status: "invalid"; readonly label: string };

const TEXT_MAX_LENGTH = 200;

function readParam(params: URLSearchParams, key: string): string {
  return (params.get(key) ?? "").trim();
}

/**
 * Validates the expected query parameters and ignores everything else.
 * A value is missing when absent/blank, invalid when it fails its field rule.
 */
export function parseRouteReference(
  search: string,
  fields: readonly ReferenceField[],
): RouteReference {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  const params = new URLSearchParams(raw);
  const missing: string[] = [];
  const values: Record<string, string> = {};

  for (const field of fields) {
    const value = readParam(params, field.key);
    if (value.length === 0) {
      missing.push(field.label);
      continue;
    }
    if (field.kind === "uuid" && !isId(value)) {
      return { status: "invalid", label: field.label };
    }
    if (field.kind === "text" && value.length > TEXT_MAX_LENGTH) {
      return { status: "invalid", label: field.label };
    }
    values[field.key] = value;
  }

  if (missing.length > 0) return { status: "missing", labels: missing };
  return { status: "ok", values };
}

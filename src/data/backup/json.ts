/**
 * Deterministic backup JSON — `09` §14.2.
 *
 * Both export formats encode with object keys sorted recursively, mirroring
 * iOS `JSONEncoder(.sortedKeys)`, so identical state always produces
 * byte-identical output (the golden round-trip test compares bytes).
 * Array order is preserved: it carries the row order read from IndexedDB.
 *
 * `undefined` object properties are dropped, matching `JSON.stringify`
 * semantics — that is how optional fields become *absent* keys, which is
 * what both codecs expect (`null` is only ever read, never written).
 */

export function sortedStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const entry = source[key];
      if (entry === undefined) continue;
      sorted[key] = sortValue(entry);
    }
    return sorted;
  }
  return value;
}

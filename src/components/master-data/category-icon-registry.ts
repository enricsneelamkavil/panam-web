import type { IconSvgElement } from "@hugeicons/react";
// The full icon library is read programmatically from the installed package.
// Nothing here manually enumerates icons: every valid exported icon is exposed.
import * as Hugeicons from "@hugeicons/core-free-icons";

export type CategoryIconGroup =
  | "Food"
  | "Shopping"
  | "Transport"
  | "Travel"
  | "Finance"
  | "Health"
  | "Entertainment"
  | "Home"
  | "Education"
  | "Work"
  | "Utilities"
  | "General"
  | "All Icons";

/** Label of the unrestricted view that shows every available icon. */
export const ALL_ICONS_GROUP: CategoryIconGroup = "All Icons";

export type CategoryIconOption = {
  /** Stable identifier persisted on categories. `hugeicons:<export name>`. */
  id: string;
  /** Canonical export name from `@hugeicons/core-free-icons`. */
  name: string;
  /** Human-readable label derived from the export name. */
  label: string;
  group: CategoryIconGroup;
  /** Other export names / spellings that render the same icon; searchable. */
  aliases: readonly string[];
  /** Normalized haystack used for full-collection search. */
  searchText: string;
  icon: IconSvgElement;
};

export const HUGEICONS_PREFIX = "hugeicons:";

/**
 * Legacy identifiers that predate full-catalogue generation but must keep
 * resolving. `hugeicons:Bank01Icon` historically rendered `BankIcon`.
 */
const LEGACY_HUGEICON_ALIASES: Readonly<Record<string, string>> = {
  Bank01Icon: "BankIcon",
};

const ICON_SUFFIX = "Icon";
const FREE_ICONS_SUFFIX = "FreeIcons";

/** Runtime-validate an unknown package export as a renderable `IconSvgElement`. */
export function isValidIconSvgElement(value: unknown): value is IconSvgElement {
  if (!Array.isArray(value) || value.length === 0) return false;
  for (const element of value) {
    if (!Array.isArray(element) || element.length < 2) return false;
    const [tag, attributes] = element as readonly unknown[];
    if (typeof tag !== "string" || tag.length === 0) return false;
    if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes))
      return false;
    for (const attribute of Object.values(attributes as Record<string, unknown>)) {
      if (typeof attribute !== "string" && typeof attribute !== "number") return false;
    }
  }
  return true;
}

/** Lowercase, space-separated, alphanumeric normalization for search. */
export function normalizeIconSearch(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Squash normalized text to a compact form (`coffee01`) for loose matching. */
function compactSearch(value: string): string {
  return normalizeIconSearch(value).replace(/ /g, "");
}

/** `Coffee01Icon` -> `Coffee 01`, `ArrowDownAZIcon` -> `Arrow Down AZ`. */
export function humanizeIconName(name: string): string {
  const base = name.endsWith(ICON_SUFFIX) ? name.slice(0, -ICON_SUFFIX.length) : name;
  const spaced = normalizeIconSearch(base);
  if (!spaced) return name;
  // Split the original with identical boundaries but preserving case, so
  // acronym runs (2+ capitals like AZ, TV, PDF) can be recovered.
  const originalWords = base
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/);
  return spaced
    .split(" ")
    .map((word, index) => {
      const source = originalWords[index] ?? "";
      if (/^[A-Z]{2,}$/.test(source)) return source; // acronym: AZ, TV, PDF
      if (word.length === 0) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function canonicalRank(name: string): number {
  const endsWithIcon = name.endsWith(ICON_SUFFIX) && !name.endsWith(FREE_ICONS_SUFFIX);
  const notFreeIcons = !name.endsWith(FREE_ICONS_SUFFIX);
  // Prefer `XxxIcon`, then anything not `FreeIcons`, then lexicographic order.
  return (endsWithIcon ? 0 : 2) + (notFreeIcons ? 0 : 1);
}

function pickCanonicalName(names: readonly string[]): string {
  return [...names].sort((a, b) => {
    const rank = canonicalRank(a) - canonicalRank(b);
    if (rank !== 0) return rank;
    return a < b ? -1 : a > b ? 1 : 0;
  })[0]!;
}

function buildCatalogue(): {
  options: readonly CategoryIconOption[];
  registry: Record<string, IconSvgElement>;
} {
  const exported = Object.entries(Hugeicons as Record<string, unknown>);

  // Registry keyed by every valid export name (aliases included) so any
  // persisted `hugeicons:*` identifier keeps resolving; unknown names fall
  // back to a circle at render time.
  const registry: Record<string, IconSvgElement> = {};
  // Group export names that point at the exact same icon object.
  const identityGroups = new Map<IconSvgElement, string[]>();

  for (const [name, value] of exported) {
    if (!isValidIconSvgElement(value)) continue;
    registry[`${HUGEICONS_PREFIX}${name}`] = value;
    const names = identityGroups.get(value) ?? [];
    names.push(name);
    identityGroups.set(value, names);
  }

  const options: CategoryIconOption[] = [];
  for (const [icon, names] of identityGroups) {
    const canonical = pickCanonicalName(names);
    const label = humanizeIconName(canonical);
    const aliases = [...new Set(names.filter((name) => name !== canonical))].sort();
    const humanAliases = [...new Set(names.map(humanizeIconName))].filter((term) => term !== label);
    const searchText = [
      label,
      canonical,
      `${HUGEICONS_PREFIX}${canonical}`,
      ...aliases,
      ...humanAliases,
      normalizeIconSearch(label),
      compactSearch(label),
      normalizeIconSearch(canonical),
      compactSearch(canonical),
    ]
      .join(" ")
      .toLowerCase();
    options.push({
      id: `${HUGEICONS_PREFIX}${canonical}`,
      name: canonical,
      label,
      group: ALL_ICONS_GROUP,
      aliases,
      searchText,
      icon,
    });
  }

  options.sort((a, b) => a.label.localeCompare(b.label) || a.name.localeCompare(b.name));

  // Legacy identifiers keep resolving even though they are not catalogue ids.
  for (const [legacyName, targetName] of Object.entries(LEGACY_HUGEICON_ALIASES)) {
    const target = registry[`${HUGEICONS_PREFIX}${targetName}`];
    const key = `${HUGEICONS_PREFIX}${legacyName}`;
    if (target && !registry[key]) registry[key] = target;
  }

  return { options, registry };
}

const { options: generatedOptions, registry: generatedRegistry } = buildCatalogue();

/** Every valid icon exported by `@hugeicons/core-free-icons`, generated at runtime. */
export const CATEGORY_ICON_OPTIONS: readonly CategoryIconOption[] = generatedOptions;

/** Total number of unique available icons in the generated catalogue. */
export const TOTAL_ICON_COUNT: number = generatedOptions.length;

/** `hugeicons:*` -> icon data; keys include aliases; legacy ids preserved. */
export const HUGEICONS_REGISTRY: Record<string, IconSvgElement> = generatedRegistry;

const grouped = new Map<CategoryIconGroup, CategoryIconOption[]>();
for (const option of generatedOptions) {
  const items = grouped.get(option.group) ?? [];
  items.push(option);
  grouped.set(option.group, items);
}

export const CATEGORY_ICON_GROUPS: readonly {
  group: CategoryIconGroup;
  icons: readonly CategoryIconOption[];
}[] = [
  { group: ALL_ICONS_GROUP, icons: generatedOptions },
  ...[...grouped.entries()]
    .filter(([group]) => group !== ALL_ICONS_GROUP)
    .map(([group, icons]) => ({ group, icons })),
];

/** Unrestricted view containing every generated icon. */
export const ALL_ICONS: readonly CategoryIconOption[] = generatedOptions;

/**
 * Full-collection search across human-readable names, canonical names,
 * `hugeicons:*` ids, aliases and spaced/compact variants.
 */
export function searchIcons(
  query: string,
  icons: readonly CategoryIconOption[] = generatedOptions,
): CategoryIconOption[] {
  const needle = normalizeIconSearch(query);
  if (!needle) return [...icons];
  const compact = needle.replace(/ /g, "");
  // Also match queries like `hugeicons:Coffee01` or `Coffee01Icon`.
  const stripped = needle.replace(/^hugeicons /, "").replace(/ icon$/, "");
  const strippedCompact = stripped.replace(/ /g, "");
  return icons.filter((icon) => {
    if (icon.searchText.includes(needle) || icon.searchText.includes(compact)) return true;
    if (icon.searchText.includes(stripped) || icon.searchText.includes(strippedCompact))
      return true;
    return false;
  });
}

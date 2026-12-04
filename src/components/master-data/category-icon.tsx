"use client";

import { Circle } from "lucide-react";
import { DynamicIcon, iconNames, type IconName } from "lucide-react/dynamic";
import { HugeiconsIcon } from "@hugeicons/react";
import { CircleIcon as HugeCircleIcon } from "@hugeicons/core-free-icons";
import { HUGEICONS_PREFIX, HUGEICONS_REGISTRY } from "./category-icon-registry";

const LUCIDE_ICON_NAMES = new Set<string>(iconNames);
// Imported backups may retain SF Symbol identifiers. Translate only at render time.
const symbolAliases: Readonly<Record<string, IconName>> = {
  "fork.knife": "utensils",
  "cup.and.saucer": "coffee",
  creditcard: "credit-card",
  "chart.line.uptrend.xyaxis": "trending-up",
  fuelpump: "fuel",
  bolt: "zap",
  "person.2": "users",
  "cross.case": "briefcase-medical",
  tshirt: "shirt",
  airplane: "plane",
  "arrow.left.arrow.right": "arrow-left-right",
  "dollarsign.circle": "circle-dollar-sign",
};
const CATEGORY_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--primary)",
  "var(--muted-foreground)",
  "var(--foreground)",
] as const;

export function categoryColor(colorIndex: number | undefined): string {
  if (typeof colorIndex !== "number" || !Number.isFinite(colorIndex))
    return CATEGORY_COLORS[0] ?? "var(--chart-1)";
  const index = Math.max(0, Math.trunc(colorIndex)) % CATEGORY_COLORS.length;
  return CATEGORY_COLORS[index] ?? CATEGORY_COLORS[0] ?? "var(--chart-1)";
}

export function CategoryIcon({
  name,
  className = "size-4",
  colorIndex,
  color,
}: {
  name: string;
  className?: string;
  colorIndex?: number;
  color?: string;
}) {
  const iconName = typeof name === "string" && name.trim() ? name.trim() : "Circle";
  const iconClassName = className || "size-4";
  const style = {
    color: color ?? (colorIndex === undefined ? undefined : categoryColor(colorIndex)),
  };

  if (iconName.startsWith(HUGEICONS_PREFIX)) {
    const key = iconName.slice(HUGEICONS_PREFIX.length);
    return (
      <HugeiconsIcon
        icon={HUGEICONS_REGISTRY[iconName] ?? HugeCircleIcon}
        size={16}
        color="currentColor"
        className={iconClassName}
        style={style}
        aria-hidden="true"
        data-icon={key}
      />
    );
  }

  const storedName = iconName.startsWith("lucide:") ? iconName.slice("lucide:".length) : iconName;
  const normalized = storedName.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  const unfilled = normalized.replace(/\.fill$/, "");
  const lucideName = LUCIDE_ICON_NAMES.has(normalized)
    ? normalized
    : (symbolAliases[unfilled] ?? unfilled);
  if (!LUCIDE_ICON_NAMES.has(lucideName)) {
    return <Circle className={iconClassName} style={style} aria-hidden="true" />;
  }

  return (
    <DynamicIcon
      name={lucideName as IconName}
      className={iconClassName}
      style={style}
      aria-hidden="true"
      fallback={FallbackCircle}
    />
  );

  function FallbackCircle() {
    return <Circle className={iconClassName} style={style} aria-hidden="true" />;
  }
}

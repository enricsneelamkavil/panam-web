"use client";

import { Circle, icons, type LucideIcon } from "lucide-react";

const registry = icons as Record<string, LucideIcon>;

export function CategoryIcon({ name, className }: { name: string; className?: string }) {
  const Icon: LucideIcon = registry[name] ?? Circle;
  return <Icon className={className ?? "size-4"} aria-hidden="true" />;
}

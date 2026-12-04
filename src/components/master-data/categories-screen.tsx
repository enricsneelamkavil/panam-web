"use client";

import { PageHeader } from "../ui/finance";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Category } from "@/domain/models/entities";
import { CATEGORY_ICONS } from "@/domain/services/category-seeding";
import { categoriesRepository, type CategoryUsage } from "@/data/repositories/categories";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useRepoContext } from "@/state/use-repo-context";
import { CategoryIcon } from "./category-icon";

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function CategoriesScreen() {
  const ctx = useRepoContext();
  const [categories, setCategories] = useState<Category[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("Circle");
  const [groupName, setGroupName] = useState("");
  const [iconQuery, setIconQuery] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [usage, setUsage] = useState<Record<string, CategoryUsage>>({});
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      try {
        const list = await categoriesRepository(ctx!).list();
        const usageEntries = await Promise.all(
          list.map(async (c) => [c.id, await categoriesRepository(ctx!).usage(c.id)] as const),
        );
        if (cancelled) return;
        setCategories(list);
        setUsage(Object.fromEntries(usageEntries));
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("error");
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [ctx, reloadKey]);

  const grouped = useMemo(() => {
    const map = new Map<string, Category[]>();
    for (const c of categories) {
      const key = c.groupName?.trim() || "Ungrouped";
      map.set(key, [...(map.get(key) ?? []), c]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [categories]);

  const filteredIcons = useMemo(
    () => CATEGORY_ICONS.filter((i) => i.toLowerCase().includes(iconQuery.toLowerCase())),
    [iconQuery],
  );

  async function createCategory() {
    if (!ctx) return;
    if (name.trim().length === 0) {
      setError("Category name is required.");
      return;
    }
    setError(null);
    try {
      await runUnitOfWork(ctx, (uow) =>
        uow.categories.create({
          name: name.trim(),
          icon,
          isPreset: false,
          colorIndex: categories.length,
          ...(groupName.trim() ? { groupName: groupName.trim() } : {}),
        }),
      );
      setName("");
      setGroupName("");
      setReloadKey((k) => k + 1);
    } catch {
      setError("Category could not be saved.");
    }
  }

  async function removeCategory(id: string) {
    if (!ctx) return;
    try {
      await runUnitOfWork(ctx, (uow) => uow.categories.remove(id));
      setConfirmDelete(null);
      setReloadKey((k) => k + 1);
    } catch {
      setError("Category could not be deleted.");
    }
  }

  return (
    <section className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeader title="Categories" context="Workspace settings" />

      <details className="report-fold">
        <summary>Add category</summary>
        <div className="mt-3 space-y-3">
          <input
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Category name"
          />
          <input
            className={inputClass}
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="Group (optional)"
          />
          <input
            className={inputClass}
            value={iconQuery}
            onChange={(e) => setIconQuery(e.target.value)}
            placeholder="Search icons"
            aria-label="Search icons"
          />
          <div className="grid max-h-40 grid-cols-8 gap-1 overflow-auto">
            {filteredIcons.map((i) => (
              <button
                key={i}
                type="button"
                title={i}
                aria-label={i}
                aria-pressed={icon === i}
                className={`rounded border p-1 ${icon === i ? "bg-accent" : ""}`}
                onClick={() => setIcon(i)}
              >
                <CategoryIcon name={i} />
              </button>
            ))}
          </div>
          <Button type="button" onClick={() => void createCategory()}>
            Add category
          </Button>
        </div>
      </details>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {status === "loading" ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {status === "error" ? (
        <p role="alert" className="text-sm text-destructive">
          Categories could not be loaded.
        </p>
      ) : null}
      {status === "ready" && categories.length === 0 ? (
        <p className="text-sm text-muted-foreground">No categories yet.</p>
      ) : null}

      {grouped.map(([group, items]) => (
        <section key={group} aria-label={group}>
          <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted-foreground uppercase">
            {group}
          </h2>
          <ul className="divide-y rounded-lg border bg-card">
            {items.map((c) => {
              const u = usage[c.id];
              const inUse = u
                ? u.transactions + u.recurringPayments + u.cardPayments + u.events
                : 0;
              return (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <Link
                    href={`/settings/categories/detail/?id=${encodeURIComponent(c.id)}`}
                    className="flex min-w-0 items-center gap-2 hover:underline"
                  >
                    <CategoryIcon name={c.icon} />
                    <span className="truncate font-medium">{c.name}</span>
                    {c.isPreset ? (
                      <span className="text-xs text-muted-foreground">preset</span>
                    ) : null}
                  </Link>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      {inUse} use{inUse === 1 ? "" : "s"}
                    </span>
                    {confirmDelete === c.id ? (
                      <>
                        <span className="text-xs">
                          Remove this category from {inUse} references?
                        </span>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => void removeCategory(c.id)}
                        >
                          Confirm
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setConfirmDelete(null)}>
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => setConfirmDelete(c.id)}>
                        Delete
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </section>
  );
}

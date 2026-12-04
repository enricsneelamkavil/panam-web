"use client";

import { Ellipsis, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { ChipPopover } from "@/components/ui/filter-chip";
import { DataState, PageHeader } from "@/components/ui/finance";
import { categoriesRepository } from "@/data/repositories/categories";
import type { Category } from "@/domain/models/entities";
import { useRepoContext } from "@/state/use-repo-context";

import { CategoryDeleteDialog, CategoryEditor } from "./category-dialogs";
import { CategoryIcon } from "./category-icon";

export function CategoriesScreen() {
  const ctx = useRepoContext();
  const [categories, setCategories] = useState<Category[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [dialog, setDialog] = useState<
    { action: "add" } | { action: "edit" | "delete"; category: Category } | null
  >(null);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    void categoriesRepository(ctx)
      .list()
      .then(
        (items) => {
          if (cancelled) return;
          setCategories(items);
          setStatus("ready");
        },
        () => {
          if (!cancelled) setStatus("error");
        },
      );
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  const grouped = new Map<string, Category[]>();
  for (const category of categories) {
    const group = category.groupName?.trim() || "Ungrouped";
    const items = grouped.get(group) ?? [];
    items.push(category);
    grouped.set(group, items);
  }

  return (
    <section className="w-full max-w-5xl space-y-6">
      <PageHeader title="Categories" context="Workspace settings">
        <Button disabled={status !== "ready"} onClick={() => setDialog({ action: "add" })}>
          <Plus aria-hidden="true" /> Add category
        </Button>
      </PageHeader>
      {status === "loading" && <DataState message="Loading categories…" />}
      {status === "error" && <DataState error message="Categories could not be loaded." />}
      {status === "ready" && !categories.length && <DataState message="No categories yet." />}

      {[...grouped.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([group, items]) => (
          <section key={group} aria-label={group}>
            <h2 className="mb-2 text-sm font-semibold text-muted-foreground">{group}</h2>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((category) => (
                <li
                  key={category.id}
                  className="flex min-w-0 items-center rounded-lg border bg-card hover:bg-muted/60"
                >
                  <Link
                    href={`/settings/categories/detail/?id=${encodeURIComponent(category.id)}`}
                    className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-l-lg px-3 py-2"
                  >
                    <CategoryIcon
                      name={category.icon}
                      colorIndex={category.colorIndex}
                      className="size-5 shrink-0"
                    />
                    <span className="min-w-0 text-sm font-medium break-words">{category.name}</span>
                  </Link>
                  <div className="mr-1 shrink-0">
                    <ChipPopover
                      iconOnly
                      label={`Actions for ${category.name}`}
                      triggerContent={<Ellipsis className="size-4" aria-hidden="true" />}
                    >
                      {(close) => (
                        <>
                          <Button
                            type="button"
                            variant="ghost"
                            className="w-full justify-start"
                            onClick={() => {
                              close();
                              setDialog({ action: "edit", category });
                            }}
                          >
                            Edit
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            className="w-full justify-start text-destructive"
                            onClick={() => {
                              close();
                              setDialog({ action: "delete", category });
                            }}
                          >
                            Delete
                          </Button>
                        </>
                      )}
                    </ChipPopover>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}

      {dialog && dialog.action !== "delete" && (
        <CategoryEditor
          {...(dialog.action === "edit" ? { category: dialog.category } : {})}
          categories={categories}
          onClose={() => setDialog(null)}
          onSaved={(saved) => {
            setCategories((items) =>
              dialog.action === "add"
                ? [...items, saved]
                : items.map((item) => (item.id === saved.id ? saved : item)),
            );
            setDialog(null);
          }}
        />
      )}
      {dialog?.action === "delete" && (
        <CategoryDeleteDialog
          category={dialog.category}
          onClose={() => setDialog(null)}
          onDeleted={() => {
            setCategories((items) => items.filter((item) => item.id !== dialog.category.id));
            setDialog(null);
          }}
        />
      )}
    </section>
  );
}

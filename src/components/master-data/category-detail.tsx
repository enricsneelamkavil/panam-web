"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import { FlowScreen } from "@/components/transactions/flow-screen";
import { Button } from "@/components/ui/button";
import { DataState, FinancialMetric } from "@/components/ui/finance";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import { categoriesRepository } from "@/data/repositories/categories";
import type { Category } from "@/domain/models/entities";
import { flowTotals } from "@/domain/services/aggregation";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";

import { CategoryDeleteDialog, CategoryEditor } from "./category-dialogs";
import { CategoryIcon } from "./category-icon";

const FIELDS = [{ key: "id", kind: "uuid", label: "category ID" }] as const;

export function CategoryDetail() {
  return (
    <Suspense fallback={<DataState message="Loading category…" />}>
      <CategoryReference />
    </Suspense>
  );
}

function CategoryReference() {
  const reference = parseRouteReference(useSearchParams().toString(), FIELDS);
  if (reference.status === "missing") return <DataState error message="Missing category ID." />;
  if (reference.status === "invalid" || !reference.values.id)
    return <DataState error message="Invalid category ID." />;
  return <CategoryWorkspace key={reference.values.id} id={reference.values.id} />;
}

function CategoryWorkspace({ id }: { id: string }) {
  const ctx = useRepoContext();
  const router = useRouter();
  const displayAmount = useDisplayAmount();
  const [categories, setCategories] = useState<Category[]>();
  const [error, setError] = useState(false);
  const [action, setAction] = useState<"edit" | "delete" | null>(null);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    void categoriesRepository(ctx)
      .list()
      .then(
        (items) => {
          if (!cancelled) setCategories(items);
        },
        () => {
          if (!cancelled) setError(true);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  if (error) return <DataState error message="Category could not be loaded." />;
  if (!categories) return <DataState message="Loading category…" />;
  const category = categories.find((item) => item.id === id);
  if (!category) return <DataState error message="Category not found." />;

  return (
    <>
      <FlowScreen
        categoryScope={category}
        renderHeader={(transactions) => (
          <header className="space-y-5 rounded-lg border bg-card p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-md bg-muted">
                  <CategoryIcon
                    name={category.icon}
                    colorIndex={category.colorIndex}
                    className="size-6"
                  />
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-medium break-words text-muted-foreground">
                    {category.groupName?.trim() || "Ungrouped"}
                  </p>
                  <h1 className="text-2xl font-semibold break-words">{category.name}</h1>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setAction("edit")}>
                  Edit
                </Button>
                <Button
                  variant="outline"
                  className="text-destructive"
                  onClick={() => setAction("delete")}
                >
                  Delete
                </Button>
              </div>
            </div>
            {transactions && (
              <dl className="flex flex-wrap gap-x-8 gap-y-3">
                <FinancialMetric
                  label="Net spending · all time"
                  value={displayAmount(flowTotals(transactions).netExpenseMinor)}
                />
                <FinancialMetric label="Transactions" value={String(transactions.length)} />
              </dl>
            )}
          </header>
        )}
      />
      {action === "edit" && (
        <CategoryEditor
          category={category}
          categories={categories}
          onClose={() => setAction(null)}
          onSaved={(saved) => {
            setCategories((items) => items?.map((item) => (item.id === saved.id ? saved : item)));
            setAction(null);
          }}
        />
      )}
      {action === "delete" && (
        <CategoryDeleteDialog
          category={category}
          onClose={() => setAction(null)}
          onDeleted={() => router.push("/settings/categories/")}
        />
      )}
    </>
  );
}

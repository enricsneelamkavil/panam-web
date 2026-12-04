"use client";

import { PageHeader } from "../ui/finance";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Category } from "@/domain/models/entities";
import { CATEGORY_ICONS } from "@/domain/services/category-seeding";
import { categoriesRepository, type CategoryUsage } from "@/data/repositories/categories";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { CategoryIcon } from "./category-icon";

const FIELDS = [{ key: "id", kind: "uuid", label: "category ID" }] as const;
const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function CategoryDetail() {
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const ctx = useRepoContext();
  const router = useRouter();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;

  const [category, setCategory] = useState<Category | null>(null);
  const [usage, setUsage] = useState<CategoryUsage | null>(null);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("Circle");
  const [groupName, setGroupName] = useState("");
  const [colorIndex, setColorIndex] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const repo = categoriesRepository(ctx!);
      const found = await repo.get(id!);
      if (cancelled) return;
      if (!found) {
        setStatus("not-found");
        return;
      }
      const u = await repo.usage(id!);
      if (cancelled) return;
      setCategory(found);
      setName(found.name);
      setIcon(found.icon);
      setGroupName(found.groupName ?? "");
      setColorIndex(found.colorIndex);
      setUsage(u);
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, id]);

  if (reference.status === "missing") return <p>Missing category ID.</p>;
  if (reference.status === "invalid") return <p>Invalid category ID.</p>;
  if (status === "not-found") return <p>Category not found.</p>;
  if (status === "error") return <p>Category could not be loaded.</p>;
  if (!category || !id) return <p>Loading…</p>;

  const inUse = usage
    ? usage.transactions + usage.recurringPayments + usage.cardPayments + usage.events
    : 0;

  async function save() {
    if (!ctx || !id) return;
    await runUnitOfWork(ctx, (uow) =>
      uow.categories.update(id, {
        name: name.trim(),
        icon,
        colorIndex,
        ...(groupName.trim() ? { groupName: groupName.trim() } : { groupName: "" }),
      }),
    );
    router.push("/settings/categories/");
  }

  async function remove() {
    if (!ctx || !id) return;
    await runUnitOfWork(ctx, (uow) => uow.categories.remove(id));
    router.push("/settings/categories/");
  }

  return (
    <section className="mx-auto w-full max-w-2xl space-y-4">
      <PageHeader title="Edit category" context="Workspace settings">
        <CategoryIcon name={icon} className="size-6" />
      </PageHeader>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Name</span>
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Group</span>
        <input
          className={inputClass}
          value={groupName}
          onChange={(e) => setGroupName(e.target.value)}
        />
      </label>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Color index</span>
        <input
          type="number"
          className={inputClass}
          value={colorIndex}
          onChange={(e) => setColorIndex(Number(e.target.value) || 0)}
        />
      </label>
      <div className="grid max-h-40 grid-cols-8 gap-1 overflow-auto">
        {CATEGORY_ICONS.map((i) => (
          <button
            key={i}
            type="button"
            title={i}
            aria-label={i}
            className={`rounded border p-1 ${icon === i ? "bg-accent" : ""}`}
            onClick={() => setIcon(i)}
          >
            <CategoryIcon name={i} />
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <Button onClick={() => void save()}>Save</Button>
        <Button asChild variant="outline">
          <Link href="/settings/categories/">Cancel</Link>
        </Button>
      </div>
      <div className="rounded border p-3 text-sm">
        <p>
          In use: {inUse} (transactions {usage?.transactions ?? 0}, recurring{" "}
          {usage?.recurringPayments ?? 0}, card {usage?.cardPayments ?? 0}, events{" "}
          {usage?.events ?? 0}).
        </p>
        <p className="text-muted-foreground">Deleting nullifies references; no silent loss.</p>
        {confirmDelete ? (
          <div className="mt-2 flex gap-2">
            <Button variant="destructive" onClick={() => void remove()}>
              Confirm delete
            </Button>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button className="mt-2" variant="destructive" onClick={() => setConfirmDelete(true)}>
            Delete
          </Button>
        )}
      </div>
    </section>
  );
}

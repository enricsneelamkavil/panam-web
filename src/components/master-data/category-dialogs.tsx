"use client";

import { useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { ContextPanel } from "@/components/ui/context-panel";
import { controlClass } from "@/components/ui/finance";
import { categoriesRepository, type CategoryUsage } from "@/data/repositories/categories";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import type { Category } from "@/domain/models/entities";
import { useRepoContext } from "@/state/use-repo-context";

import { CategoryIconPicker } from "./category-icon-picker";

export function CategoryEditor({
  category,
  categories,
  onClose,
  onSaved,
}: {
  category?: Category;
  categories: Category[];
  onClose: () => void;
  onSaved: (category: Category) => void;
}) {
  const ctx = useRepoContext();
  const [name, setName] = useState(category?.name ?? "");
  const [icon, setIcon] = useState(category?.icon ?? "Circle");
  const [group, setGroup] = useState(category?.groupName ?? "");
  const [colorIndex, setColorIndex] = useState(category?.colorIndex ?? categories.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const groupOptionsId = useId();
  const groups = [
    ...new Set(
      categories.map((item) => item.groupName?.trim()).filter((value): value is string => !!value),
    ),
  ].sort((a, b) => a.localeCompare(b));

  async function save() {
    if (!ctx || busy) return;
    if (!name.trim()) {
      setError("Category name is required.");
      return;
    }
    setBusy(true);
    setError("");
    const fields = { name: name.trim(), icon, colorIndex };
    const groupName = group.trim();
    try {
      const saved = await runUnitOfWork(ctx, (uow) =>
        category
          ? uow.categories.update(category.id, { ...fields, groupName })
          : uow.categories.create({
              ...fields,
              isPreset: false,
              ...(groupName ? { groupName } : {}),
            }),
      );
      if (!saved) {
        setError("Category no longer exists.");
        return;
      }
      onSaved(saved);
    } catch {
      setError("Category could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ContextPanel
      title={category ? "Edit category" : "Add category"}
      onClose={() => !busy && onClose()}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="grid gap-1 text-sm font-medium">
          Name
          <input
            className={controlClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Group
          <input
            className={controlClass}
            list={groupOptionsId}
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            placeholder="Choose or type a group"
          />
        </label>
        <datalist id={groupOptionsId}>
          {groups.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
        <label className="grid gap-1 text-sm font-medium">
          Color index
          <input
            type="number"
            className={controlClass}
            value={colorIndex}
            onChange={(e) => setColorIndex(Number(e.target.value) || 0)}
          />
        </label>
        <CategoryIconPicker value={icon} onChange={setIcon} colorIndex={colorIndex} />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ctx || busy}>
            {category ? "Save changes" : "Add category"}
          </Button>
        </div>
      </form>
    </ContextPanel>
  );
}

export function CategoryDeleteDialog({
  category,
  onClose,
  onDeleted,
}: {
  category: Category;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const ctx = useRepoContext();
  const [usage, setUsage] = useState<CategoryUsage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inUse =
    usage && usage.transactions + usage.recurringPayments + usage.cardPayments + usage.events;

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    void categoriesRepository(ctx)
      .usage(category.id)
      .then(
        (counts) => {
          if (!cancelled) setUsage(counts);
        },
        () => {
          if (!cancelled) setError("Category usage could not be checked.");
        },
      );
    return () => {
      cancelled = true;
    };
  }, [ctx, category.id]);

  async function confirm() {
    if (!ctx || !usage || busy) return;
    setBusy(true);
    setError("");
    try {
      await runUnitOfWork(ctx, (uow) => uow.categories.remove(category.id));
      onDeleted();
    } catch {
      setError("Category could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ContextPanel title="Delete category" onClose={() => !busy && onClose()}>
      <div className="space-y-4 text-sm">
        <p>Delete {category.name}?</p>
        {!usage && !error && <p>Checking category references…</p>}
        {usage && (
          <p>This removes the category from {inUse} references. The linked records are kept.</p>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void confirm()} disabled={!usage || busy}>
            Confirm delete
          </Button>
        </div>
      </div>
    </ContextPanel>
  );
}

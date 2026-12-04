"use client";

import { Search } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CategoryIcon } from "./category-icon";
import { CATEGORY_ICON_GROUPS, type CategoryIconOption } from "./category-icon-registry";

const NORMALIZE = (value: string) => value.trim().toLocaleLowerCase();

export function CategoryIconPicker({
  value,
  onChange,
  colorIndex = 0,
  label = "Icon",
}: {
  value: string;
  onChange: (value: string) => void;
  colorIndex?: number;
  label?: string;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  const groups = useMemo(() => {
    const needle = NORMALIZE(query);
    return CATEGORY_ICON_GROUPS.map(({ group, icons }) => ({
      group,
      icons: icons.filter((icon) => {
        if (!needle) return true;
        return [icon.label, icon.id, icon.group, ...icon.aliases].some((term) => NORMALIZE(term).includes(needle));
      }),
    })).filter(({ icons }) => icons.length > 0);
  }, [query]);

  const visible = useMemo(() => groups.flatMap(({ icons }) => icons), [groups]);
  const safeActiveIndex = Math.min(activeIndex, Math.max(visible.length - 1, 0));
  const activeId = visible[safeActiveIndex]?.id;

  function focusIcon(index: number) {
    const next = Math.max(0, Math.min(index, visible.length - 1));
    setActiveIndex(next);
    const id = visible[next]?.id;
    if (id) buttons.current.get(id)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      focusIcon(index + 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      focusIcon(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusIcon(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusIcon(visible.length - 1);
    }
  }

  return (
    <section className="space-y-3" aria-label={label}>
      <div className="flex items-center gap-3 rounded-lg border bg-card p-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-md border bg-background text-primary">
          <CategoryIcon name={value || "Circle"} className="size-5" colorIndex={colorIndex} />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">Live preview</p>
          <p className="truncate text-sm font-medium" aria-live="polite">Selected icon</p>
        </div>
      </div>

      <label className="relative block">
        <span className="sr-only">Search icons</span>
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          className="w-full rounded-md border bg-background py-2 pr-3 pl-9 text-sm"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          placeholder="Search icons and aliases"
          aria-label="Search icons"
        />
      </label>

      <div className="max-h-64 overflow-y-auto rounded-md border bg-background p-1" role="group" aria-label="Icon library">
        {groups.length === 0 ? <p className="p-3 text-sm text-muted-foreground">No icons found.</p> : null}
        {groups.map(({ group, icons }) => (
          <section key={group} className="pb-2" aria-label={group}>
            <h4 className="sticky top-0 z-10 bg-background px-2 py-1 text-xs font-semibold text-muted-foreground">{group}</h4>
            <div className="grid grid-cols-5 gap-1 sm:grid-cols-8">
              {icons.map((icon: CategoryIconOption) => {
                const index = visible.indexOf(icon);
                const selected = value === icon.id;
                return (
                  <button
                    key={icon.id}
                    ref={(node) => {
                      if (node) buttons.current.set(icon.id, node);
                      else buttons.current.delete(icon.id);
                    }}
                    type="button"
                    className={`grid size-9 place-items-center rounded-md border text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring ${
                      selected ? "border-primary bg-accent text-primary ring-2 ring-ring" : "border-transparent"
                    }`}
                    aria-label={`${icon.label}, ${icon.group}`}
                    aria-pressed={selected}
                    title={icon.label}
                    tabIndex={activeId === icon.id ? 0 : -1}
                    onClick={() => {
                      onChange(icon.id);
                      setActiveIndex(index);
                    }}
                    onKeyDown={(event) => onKeyDown(event, index)}
                  >
                    <CategoryIcon name={icon.id} className="size-4" />
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </section>
  );
}

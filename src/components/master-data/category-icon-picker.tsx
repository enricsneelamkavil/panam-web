"use client";

import { Search } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CategoryIcon } from "./category-icon";
import {
  ALL_ICONS_GROUP,
  CATEGORY_ICON_GROUPS,
  HUGEICONS_REGISTRY,
  TOTAL_ICON_COUNT,
  searchIcons,
  type CategoryIconOption,
} from "./category-icon-registry";

const NORMALIZE = (value: string) => value.trim().toLocaleLowerCase();

/** View value for the unrestricted "All Icons" view. */
const ALL_ICONS_VIEW = "all";
/** Render results progressively in chunks rather than mounting thousands at once. */
const PAGE_SIZE = 240;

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
  const [view, setView] = useState<string>(ALL_ICONS_VIEW);
  const [renderedCount, setRenderedCount] = useState(PAGE_SIZE);
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  const groups = useMemo(() => CATEGORY_ICON_GROUPS.filter(({ group }) => group !== ALL_ICONS_GROUP), []);
  const activeGroup = view === ALL_ICONS_VIEW ? null : (groups.find(({ group }) => group === view)?.group ?? null);

  // Full-collection search; then restrict to the selected view.
  const matches = useMemo(() => {
    const searched = searchIcons(NORMALIZE(query));
    if (!activeGroup) return searched;
    return searched.filter((icon) => icon.group === activeGroup);
  }, [query, activeGroup]);

  // Only mount a progressive slice of results.
  const rendered = useMemo(() => matches.slice(0, renderedCount), [matches, renderedCount]);
  const renderedGroups = useMemo(() => {
    if (activeGroup) return [{ group: activeGroup, icons: rendered }];
    return groupByOrder(rendered);
  }, [rendered, activeGroup]);

  const visible = rendered;
  const safeActiveIndex = Math.min(activeIndex, Math.max(visible.length - 1, 0));
  const activeId = visible[safeActiveIndex]?.id;
  const hasMore = renderedCount < matches.length;

  function resetProgress() {
    setRenderedCount(PAGE_SIZE);
    setActiveIndex(0);
  }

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
            resetProgress();
          }}
          placeholder="Search icons and aliases"
          aria-label="Search icons"
        />
      </label>

      <div className="flex items-center justify-between gap-3">
        <label className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
          <span className="sr-only">Icon view</span>
          <select
            className="max-w-[12rem] rounded-md border bg-background px-2 py-1.5 text-xs"
            value={view}
            aria-label="Icon view"
            onChange={(event) => {
              setView(event.target.value);
              resetProgress();
            }}
          >
            <option value={ALL_ICONS_VIEW}>{ALL_ICONS_GROUP}</option>
            {groups.map(({ group }) => (
              <option key={group} value={group}>
                {group}
              </option>
            ))}
          </select>
        </label>
        <p className="shrink-0 text-xs text-muted-foreground" aria-live="polite">
          {matches.length} of {TOTAL_ICON_COUNT} icons
        </p>
      </div>

      <div className="max-h-64 overflow-y-auto rounded-md border bg-background p-1" role="group" aria-label="Icon library">
        {renderedGroups.length === 0 ? <p className="p-3 text-sm text-muted-foreground">No icons found.</p> : null}
        {renderedGroups.map(({ group, icons }) => (
          <section key={group} className="pb-2" aria-label={group}>
            <h4 className="sticky top-0 z-10 bg-background px-2 py-1 text-xs font-semibold text-muted-foreground">{group}</h4>
            <div className="grid grid-cols-5 gap-1 sm:grid-cols-8">
              {icons.map((icon: CategoryIconOption) => {
                const index = visible.indexOf(icon);
                const selected = HUGEICONS_REGISTRY[value] === icon.icon;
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
        {hasMore ? (
          <button
            type="button"
            className="m-1 w-[calc(100%-0.5rem)] rounded-md border bg-background px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setRenderedCount((count) => count + PAGE_SIZE)}
          >
            Show more icons ({matches.length - rendered.length} remaining)
          </button>
        ) : null}
      </div>
    </section>
  );
}

function groupByOrder(icons: readonly CategoryIconOption[]): { group: string; icons: CategoryIconOption[] }[] {
  const grouped = new Map<string, CategoryIconOption[]>();
  for (const icon of icons) {
    const items = grouped.get(icon.group) ?? [];
    items.push(icon);
    grouped.set(icon.group, items);
  }
  return [...grouped.entries()].map(([group, groupIcons]) => ({ group, icons: groupIcons }));
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ChipPopover } from "@/components/ui/filter-chip";
import { controlClass } from "@/components/ui/finance";

import { CategoryIcon } from "./category-icon";
import { HUGEICONS_REGISTRY, normalizeIconSearch, searchIcons } from "./category-icon-registry";

const PAGE_SIZE = 60;

export function CategoryIconPicker({
  value,
  onChange,
  colorIndex,
}: {
  value: string;
  onChange: (value: string) => void;
  colorIndex: number;
}) {
  return (
    <ChipPopover
      inline
      label="Category icon"
      triggerContent={
        <>
          <CategoryIcon name={value} colorIndex={colorIndex} />
          <span>Choose icon</span>
        </>
      }
    >
      {(close) => (
        <IconOptions
          value={value}
          onSelect={(id) => {
            onChange(id);
            close();
          }}
        />
      )}
    </ChipPopover>
  );
}

function IconOptions({ value, onSelect }: { value: string; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const input = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => (normalizeIconSearch(query) ? searchIcons(query) : []), [query]);

  useEffect(() => {
    input.current?.focus();
  }, []);

  return (
    <>
      <div className="sticky top-0 bg-card p-1">
        <input
          ref={input}
          type="search"
          aria-label="Search icons"
          className={`${controlClass} w-full`}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setLimit(PAGE_SIZE);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          placeholder="Search icons"
        />
      </div>
      <div className="px-1">
        {query.trim() && !matches.length && (
          <p className="p-2 text-sm text-muted-foreground">No icons found.</p>
        )}
        {matches.slice(0, limit).map((icon) => (
          <button
            key={icon.id}
            type="button"
            aria-pressed={HUGEICONS_REGISTRY[value] === icon.icon}
            className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-accent"
            onClick={() => onSelect(icon.id)}
          >
            <CategoryIcon name={icon.id} />
            {icon.label}
          </button>
        ))}
        {matches.length > limit && (
          <Button type="button" variant="ghost" onClick={() => setLimit(limit + PAGE_SIZE)}>
            Show more
          </Button>
        )}
      </div>
    </>
  );
}

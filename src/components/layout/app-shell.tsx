"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Settings } from "lucide-react";

import { cn } from "@/lib/utils";
import { Wordmark } from "./wordmark";
import { ThemeToggle } from "./theme-toggle";
import { addNavItem, isActivePath, primaryNav, secondaryNav, type NavItem } from "./nav";

function NavLink({
  item,
  pathname,
  compact = false,
}: {
  item: NavItem;
  pathname: string;
  compact?: boolean;
}) {
  const active = isActivePath(pathname, item.href);
  const Icon = item.icon;

  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      title={compact ? item.label : undefined}
      className={cn(
        "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
        compact && "justify-center px-2",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className={cn(compact && "sr-only")}>{item.label}</span>
    </Link>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const allItems = [...primaryNav, ...secondaryNav];
  const current =
    allItems
      .filter((item) => isActivePath(pathname, item.href))
      .sort((a, b) => b.href.length - a.href.length)[0] ?? null;

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[5rem_minmax(0,1fr)] lg:grid-cols-[16rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only rounded-md bg-background px-3 py-2 focus-visible:not-sr-only focus-visible:absolute focus-visible:top-3 focus-visible:left-3 focus-visible:z-50 focus-visible:ring-2 focus-visible:ring-ring"
      >
        Skip to content
      </a>

      <aside className="hidden border-r border-sidebar-border bg-sidebar md:sticky md:top-0 md:flex md:h-dvh md:flex-col md:items-center md:gap-6 md:py-5 lg:items-stretch lg:px-4">
        <div className="lg:px-2">
          <span className="lg:hidden">
            <Wordmark compact />
          </span>
          <span className="hidden lg:inline-flex">
            <Wordmark />
          </span>
        </div>

        <nav aria-label="Primary" className="flex w-full flex-col gap-1 lg:px-0">
          {primaryNav.map((item) => (
            <NavLink key={item.href} item={item} pathname={pathname} compact />
          ))}
          <div className="lg:hidden">
            <NavLink item={addNavItem} pathname={pathname} compact />
          </div>
        </nav>

        <nav aria-label="More" className="hidden w-full flex-col gap-1 lg:flex">
          <p className="px-3 pt-2 pb-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            More
          </p>
          {secondaryNav.map((item) => (
            <NavLink key={item.href} item={item} pathname={pathname} />
          ))}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b bg-background/85 px-4 backdrop-blur md:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <span className="lg:hidden">
              <Wordmark compact />
            </span>
            <h2 className="truncate text-sm font-medium">{current?.label ?? "Panam"}</h2>
          </div>
          <div className="flex items-center gap-1">
            <Link
              href="/settings"
              aria-label="Settings"
              title="Settings"
              className="grid size-9 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <Settings className="size-4" aria-hidden="true" />
            </Link>
            <ThemeToggle />
          </div>
        </header>

        <main
          id="main"
          className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-24 md:px-6 md:pb-10 lg:px-8"
        >
          {children}
        </main>
      </div>

      <nav
        aria-label="Primary"
        className="safe-bottom fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t bg-background/95 backdrop-blur md:hidden"
      >
        {[primaryNav[0], primaryNav[1], null, primaryNav[2], primaryNav[3]].map((item) => {
          if (!item) {
            const active = isActivePath(pathname, addNavItem.href);
            const Icon = addNavItem.icon;
            return (
              <Link
                key="add"
                href={addNavItem.href}
                aria-label="Add transaction"
                aria-current={active ? "page" : undefined}
                className="flex items-center justify-center py-2"
              >
                <span
                  className={cn(
                    "grid size-11 place-items-center rounded-full bg-teal-700 text-white shadow-sm transition-transform active:scale-95",
                    active && "ring-2 ring-ring ring-offset-2",
                  )}
                >
                  <Icon className="size-5" aria-hidden="true" />
                </span>
              </Link>
            );
          }

          const active = isActivePath(pathname, item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex flex-col items-center gap-1 py-2 text-[11px] font-medium",
                active ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <Icon className="size-5" aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

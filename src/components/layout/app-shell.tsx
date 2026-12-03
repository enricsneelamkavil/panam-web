"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Settings } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useAppInit } from "@/state/app-init";
import { usePWA } from "@/state/service-worker";
import { Wordmark } from "./wordmark";
import { AppLockController,AppLockOverlay } from "@/components/layout/app-lock";
import { ThemeToggle } from "./theme-toggle";
import { addNavItem, isActivePath, primaryNav, secondaryNav, type NavItem } from "./nav";
import { Button } from "@/components/ui/button";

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
        compact && "justify-center px-2 lg:justify-start lg:px-3",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className={cn(compact && "sr-only lg:not-sr-only")}>{item.label}</span>
    </Link>
  );
}

function InitState({
  title,
  message,
  busy = false,
}: {
  title: string;
  message: string;
  busy?: boolean;
}) {
  return (
    <section
      className="mx-auto max-w-md space-y-3 py-12 text-center"
      role={busy ? "status" : "alert"}
      aria-busy={busy}
      aria-live="polite"
    >
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted-foreground">{message}</p>
    </section>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const appInit = useAppInit();
  const pwa = usePWA();
  const items = [...primaryNav, ...secondaryNav, addNavItem];
  const current =
    items
      .filter((item) => isActivePath(pathname, item.href))
      .sort((a, b) => b.href.length - a.href.length)[0] ?? null;

  const onboardingRedirect =
    appInit.status === "ready" && !appInit.onboardingCompleted && !appInit.restoring;

  useEffect(() => {
    if (onboardingRedirect) {
      router.replace("/login/");
    }
  }, [onboardingRedirect, router]);

  let content: ReactNode;
  if (appInit.restoring) {
    content = (
      <InitState
        title="Restoring backup…"
        message="Your app is temporarily paused while local data is restored."
        busy
      />
    );
  } else if (appInit.status === "loading") {
    content = (
      <InitState title="Opening Panam…" message="Loading your local profile and settings." busy />
    );
  } else if (appInit.status === "error") {
    content = (
      <section className="mx-auto max-w-md space-y-4 py-12 text-center" role="alert">
        <h1 className="text-xl font-semibold tracking-tight">Could not open local data</h1>
        <p className="text-sm text-muted-foreground">
          {appInit.errorMessage ?? "Local storage could not be opened."} Your local data has not
          been changed.
        </p>
        <Button type="button" onClick={appInit.reload}>
          Try again
        </Button>
      </section>
    );
  } else if (onboardingRedirect) {
    content = (
      <InitState title="Opening onboarding…" message="Please continue with a local profile." busy />
    );
  } else {
    content = children;
  }

      <AppLockController />
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[5rem_minmax(0,1fr)] lg:grid-cols-[16rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only rounded-md bg-background px-3 py-2 text-sm focus-visible:not-sr-only focus-visible:absolute focus-visible:top-3 focus-visible:left-3 focus-visible:z-50 focus-visible:ring-2 focus-visible:ring-ring"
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
          aria-busy={appInit.status === "loading" || appInit.restoring}
        >
          {pwa.offline ? (
            <p
              className="mb-4 rounded-md border bg-muted p-3 text-sm"
              role="status"
              aria-live="polite"
            >
              Offline. Local data remains available; network-only actions are paused.
            </p>
          ) : null}
          {pwa.updateAvailable ? (
            <div
              className="mb-4 flex flex-wrap items-center gap-3 rounded-md border bg-muted p-3 text-sm"
              role="status"
            >
              <span>A new version is available.</span>
              <Button type="button" size="sm" onClick={pwa.reloadForUpdate}>
                Reload to update
              </Button>
            </div>
          ) : null}
          <AppLockOverlay>{content}</AppLockOverlay>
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
              aria-label={item.label}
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

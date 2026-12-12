"use client";

import { CloudSyncStatus } from "./cloud-sync-status";
import { CloudMigrationOffer } from "@/components/backup/cloud-workspace-panel";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Menu, Plus, PanelsTopLeft } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { ContextPanel } from "@/components/ui/context-panel";
import { TransactionForm } from "@/components/transactions/transaction-form";
import { TransactionWorkspace } from "@/components/transactions/transaction-workspace";
import { cn } from "@/lib/utils";
import { cloudAccessLock, cloudAuthEnabled } from "@/lib/cloud-session";
import { appLockReadinessEnabled } from "@/lib/app-lock-mode";
import { useAppInit } from "@/state/app-init";
import { useCloudSession } from "@/state/cloud-workspace";
import { isDownloadedWorkspace } from "@/data/repositories/cloud-workspace";
import { usePWA } from "@/state/service-worker";
import { Wordmark } from "./wordmark";
import { AppLockController, AppLockOverlay } from "@/components/layout/app-lock";
import { AppLockReadinessGate } from "./app-lock-readiness";
import { AppBreadcrumbs } from "@/components/layout/breadcrumbs";
import { ThemeToggle } from "./theme-toggle";
import {
  addNavItem,
  isActivePath,
  primaryNav,
  manageNav,
  settingsNav,
  relatedNav,
  type NavItem,
} from "./nav";
import { Button } from "@/components/ui/button";
import { ProfileMenu } from "@/components/profile/profile-menu";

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
      title={item.label}
      className={cn(
        "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        compact &&
          "mx-auto h-9 w-9 justify-center gap-0 px-0 py-0 lg:mx-auto lg:h-9 lg:w-9 lg:justify-center lg:px-0 lg:py-0",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className={cn(compact && "sr-only lg:not-sr-only", compact && "lg:sr-only")}>
        {item.label}
      </span>
    </Link>
  );
}

function SidebarSeparator() {
  return <div role="separator" className="mx-3 h-px shrink-0 bg-sidebar-border" />;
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
      className="space-y-3 py-12 text-center"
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
  const app = useAppInit();
  const session = useCloudSession();
  if (!appLockReadinessEnabled) return <WorkspaceShell>{children}</WorkspaceShell>;
  if (app.status !== "ready" || app.restoring || (!cloudAuthEnabled && !app.onboardingCompleted))
    return <WorkspaceShell startupOnly>{children}</WorkspaceShell>;
  if (!app.repoContext) return <p role="status">Opening Panam…</p>;
  return (
    <AppLockReadinessGate
      ctx={app.repoContext}
      scope={{ databaseName: app.repoContext.db.name, ownerId: session?.ownerId ?? null }}
      recoveryOwner={session && !session.guest ? session.ownerId : undefined}
      deviceSession={session ?? undefined}
      allowOfflineDevice={!!session && isDownloadedWorkspace(app.repoContext, session.ownerId)}
      minutes={app.settings?.autoLockMinutes ?? 5}
      checkAccess={() => {
        if (session && (cloudAccessLock() || (session.expiresAt ?? Infinity) <= Date.now()))
          throw new Error("Verify your session before opening the workspace.");
      }}
      blockedActions={
        session && (
          <div className="justify-self-end">
            <ProfileMenu />
          </div>
        )
      }
    >
      {() => <WorkspaceShell>{children}</WorkspaceShell>}
    </AppLockReadinessGate>
  );
}

function WorkspaceShell({
  children,
  startupOnly = false,
}: {
  children: ReactNode;
  startupOnly?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const appInit = useAppInit();
  const cloudSession = useCloudSession();
  const currentWorkspace =
    cloudSession && appInit.repoContext
      ? isDownloadedWorkspace(appInit.repoContext, cloudSession.ownerId)
        ? "Cloud workspace"
        : "Original local workspace"
      : null;
  const pwa = usePWA();
  const [panel, setPanel] = useState<"add" | "more" | null>(null);
  const [revision, setRevision] = useState(0);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSidebarCollapsed(window.localStorage.getItem("panam:sidebar-collapsed") === "1");
    } catch {
      /* local preference only */
    }
  }, []);
  const toggleSidebar = () =>
    setSidebarCollapsed((v) => {
      const next = !v;
      try {
        window.localStorage.setItem("panam:sidebar-collapsed", next ? "1" : "0");
      } catch {
        /* noop */
      }
      return next;
    });
  const openEntry = () => setPanel("add");
  const groups = [
    ["Workspace", primaryNav],
    ["Manage", manageNav],
    ["Settings", settingsNav],
    ["More destinations", relatedNav],
  ] as const;
  const items = [...primaryNav, ...manageNav, ...settingsNav, ...relatedNav, addNavItem];
  const current =
    items
      .filter((item) => isActivePath(pathname, item.href))
      .sort((a, b) => b.href.length - a.href.length)[0] ?? null;

  const onboardingRedirect =
    !cloudAuthEnabled &&
    appInit.status === "ready" &&
    !appInit.onboardingCompleted &&
    !appInit.restoring;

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
      <section className="space-y-4 py-12 text-center" role="alert">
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

  if (startupOnly) return <main className="mx-auto max-w-lg px-6">{content}</main>;
  const LegacyOverlay = appLockReadinessEnabled ? WorkspaceContent : AppLockOverlay;
  return (
    <div
      className={cn(
        "min-h-dvh md:grid",
        sidebarCollapsed
          ? "md:grid-cols-[5rem_minmax(0,1fr)] lg:grid-cols-[5rem_minmax(0,1fr)]"
          : "md:grid-cols-[5rem_minmax(0,1fr)] lg:grid-cols-[14rem_minmax(0,1fr)]",
      )}
    >
      {!appLockReadinessEnabled && <AppLockController />}
      <a
        href="#main"
        className="sr-only rounded-md bg-background px-3 py-2 text-sm focus-visible:not-sr-only focus-visible:absolute focus-visible:top-3 focus-visible:left-3 focus-visible:z-50 focus-visible:ring-2 focus-visible:ring-ring"
      >
        Skip to content
      </a>

      <aside className="hidden border-r border-sidebar-border bg-sidebar md:sticky md:top-0 md:flex md:h-dvh md:flex-col md:items-center md:gap-6 md:py-5 lg:items-stretch lg:px-4">
        <div className="lg:px-2">
          <Wordmark
            collapsible
            collapsed={sidebarCollapsed}
            onToggle={toggleSidebar}
            compact={sidebarCollapsed}
          />
        </div>

        <Button
          aria-label="Add transaction"
          title="Add transaction"
          onClick={openEntry}
          className={cn(
            sidebarCollapsed &&
              "mx-auto h-9 w-9 rounded-lg px-0 py-0 lg:mx-auto lg:h-9 lg:w-9 lg:justify-center lg:rounded-lg lg:px-0 lg:py-0",
          )}
        >
          <Plus className="size-4 shrink-0" aria-hidden="true" />
          <span className={cn("hidden lg:inline", sidebarCollapsed && "lg:hidden")}>
            Add transaction
          </span>
        </Button>
        <div className="w-full space-y-5 overflow-y-auto">
          {groups.slice(0, 3).map(([label, links], index) => (
            <nav key={label} aria-label={label} className="space-y-0.5">
              {sidebarCollapsed ? (
                index === 0 ? null : (
                  <SidebarSeparator />
                )
              ) : (
                <p className="hidden px-3 pb-1 text-xs font-medium text-muted-foreground lg:block">
                  {label}
                </p>
              )}
              {links.map((item) => (
                <NavLink
                  key={item.href}
                  item={item}
                  pathname={pathname}
                  compact={sidebarCollapsed}
                />
              ))}
            </nav>
          ))}
          {sidebarCollapsed ? <SidebarSeparator /> : null}
          <button
            type="button"
            className={cn(
              "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              sidebarCollapsed
                ? "mx-auto h-9 w-9 justify-center gap-0 px-0 py-0 lg:mx-auto lg:h-9 lg:w-9 lg:justify-center lg:px-0 lg:py-0"
                : "justify-center lg:justify-start",
            )}
            onClick={() => setPanel("more")}
            aria-label="More destinations"
            title="More destinations"
          >
            <Menu className="size-4 shrink-0" aria-hidden="true" />
            <span className={cn("hidden lg:inline", sidebarCollapsed && "lg:hidden")}>
              More destinations
            </span>
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b bg-background/85 px-4 backdrop-blur md:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <span className="lg:hidden">
              <Wordmark compact />
            </span>
            <PanelsTopLeft size={15} className="hidden text-muted-foreground lg:block" />
            <h2 className="truncate text-sm font-medium">{current?.label ?? "Panam"}</h2>
          </div>
          <div className="flex items-center gap-1">
            <CloudSyncStatus />
            <ThemeToggle />
            <ProfileMenu />
          </div>
        </header>

        <main
          id="main"
          className="w-full flex-1 px-4 pt-6 pb-24 md:px-6 md:pb-10 lg:px-8"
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
          <LegacyOverlay>
            <AppBreadcrumbs />
            {currentWorkspace && (
              <p className="mb-2 text-xs text-muted-foreground">
                Viewing {currentWorkspace.toLowerCase()}
              </p>
            )}
            {cloudAuthEnabled && (
              <CloudMigrationOffer show={pathname.replace(/\/$/, "") !== "/backup"} />
            )}
            <TransactionWorkspace.Provider value={{ revision, openEntry }}>
              {content}
            </TransactionWorkspace.Provider>
            {appInit.status === "ready" &&
            !onboardingRedirect &&
            !appInit.restoring &&
            panel === "add" ? (
              <ContextPanel title="Add transaction" onClose={() => setPanel(null)}>
                <TransactionForm
                  mode="create"
                  onCancel={() => setPanel(null)}
                  onSaved={() => {
                    setPanel(null);
                    setRevision((v) => v + 1);
                    if (!["/today", "/flow", "/flow/search"].includes(pathname.replace(/\/$/, "")))
                      router.push("/flow/");
                  }}
                />
                <Link
                  href="/flow/new/"
                  className="mt-4 inline-block text-sm text-primary underline"
                  onClick={() => setPanel(null)}
                >
                  Full entry & import tools
                </Link>
              </ContextPanel>
            ) : null}
            {panel === "more" ? (
              <ContextPanel title="Destinations" onClose={() => setPanel(null)}>
                <div className="grid gap-5 sm:grid-cols-2">
                  {groups.map(([label, links]) => (
                    <nav key={label} aria-label={label}>
                      <h3 className="px-3 text-xs font-medium text-muted-foreground">{label}</h3>
                      <div onClick={() => setPanel(null)}>
                        {links.map((item) => (
                          <NavLink key={item.href} item={item} pathname={pathname} />
                        ))}
                      </div>
                    </nav>
                  ))}
                </div>
              </ContextPanel>
            ) : null}
          </LegacyOverlay>
        </main>
      </div>

      <nav
        aria-label="Primary"
        className="safe-bottom fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t bg-background/95 backdrop-blur md:hidden"
      >
        {[
          primaryNav[0],
          primaryNav[1],
          null,
          primaryNav[2],
          { href: "#more", label: "More", icon: Menu },
        ].map((item) => {
          if (!item) {
            const Icon = addNavItem.icon;
            return (
              <button
                key="add"
                onClick={openEntry}
                aria-label="Add transaction"
                className="grid place-items-center"
              >
                <span className="grid size-10 place-items-center rounded-lg bg-primary text-primary-foreground">
                  <Icon size={20} />
                </span>
              </button>
            );
          }
          if (item.href === "#more")
            return (
              <button
                key="more"
                onClick={() => setPanel("more")}
                className="flex flex-col items-center gap-1 py-2 text-[11px]"
              >
                <Menu size={20} />
                More
              </button>
            );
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

function WorkspaceContent({ children }: { children: ReactNode }) {
  return children;
}

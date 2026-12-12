import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  appInit: {
    status: "loading" as "loading" | "ready" | "error",
    errorMessage: null as string | null,
    settings: null,
    firstLaunch: false,
    onboardingCompleted: true,
    restoring: false,
    setRestoring: vi.fn(),
    completeRestoration: vi.fn(),
    reload: vi.fn(),
    logout: vi.fn(),
    completeOnboarding: vi.fn(),
    repoContext: { db: { name: "panam" } },
  },
  replace: vi.fn(),
  pwa: { offline: false, updateAvailable: false, reloadForUpdate: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/today/",
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
}));

vi.mock("@/lib/cloud-session", () => ({
  get cloudAuthEnabled() {
    return false;
  },
}));

vi.mock("@/state/app-init", () => ({ useAppInit: () => mocks.appInit }));
vi.mock("@/state/service-worker", () => ({ usePWA: () => mocks.pwa }));
vi.mock("./cloud-sync-status", () => ({ CloudSyncStatus: () => null }));
vi.mock("./theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/components/profile/profile-menu", () => ({ ProfileMenu: () => null }));
vi.mock("@/components/layout/breadcrumbs", () => ({ AppBreadcrumbs: () => null }));
vi.mock("@/components/layout/app-lock-readiness", () => ({
  AppLockReadinessGate: ({ children }: { children: (grant: null) => React.ReactNode }) =>
    children(null),
}));

import { AppShell } from "./app-shell";

beforeEach(() => {
  mocks.appInit.status = "loading";
  mocks.appInit.errorMessage = null;
  mocks.appInit.restoring = false;
});

describe("AppShell readiness gate", () => {
  it("shows loading instead of financial zeroes or empty states until local data is ready", () => {
    const { rerender } = render(
      <AppShell>
        <h1>Overview</h1>
        <p>Available balance ₹0</p>
        <p>No accounts yet</p>
      </AppShell>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Opening Panam…");
    expect(screen.getByRole("main")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("heading", { level: 1, name: "Overview" })).toBeNull();
    expect(screen.queryByText("Available balance ₹0")).toBeNull();
    expect(screen.queryByText("No accounts yet")).toBeNull();

    mocks.appInit.status = "ready";
    rerender(
      <AppShell>
        <h1>Overview</h1>
        <p>Available balance ₹0</p>
        <p>No accounts yet</p>
      </AppShell>,
    );

    expect(screen.getByRole("main")).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });
});

import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "00000000-0000-0000-0000-000000000001";

const mocks = vi.hoisted(() => ({
  cloudAuthEnabled: true,
  readCloudSession: vi.fn(),
  offlineCloudSession: vi.fn(),
  rememberCloudSession: vi.fn(),
  legacyWorkspaceOwner: vi.fn(),
  downloadedWorkspaceSelected: vi.fn(),
  hasDownloadedWorkspace: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
}));

vi.mock("@/data/repositories/cloud-workspace", () => ({
  cloudWorkspaceName: (ownerId: string) => `panam-cloud-${ownerId}`,
  hasDownloadedWorkspace: mocks.hasDownloadedWorkspace,
}));

vi.mock("@/data/repositories/local-workspace", () => ({
  legacyWorkspaceOwner: mocks.legacyWorkspaceOwner,
  downloadedWorkspaceSelected: mocks.downloadedWorkspaceSelected,
}));

vi.mock("@/lib/cloud-session", () => ({
  get cloudAuthEnabled() {
    return mocks.cloudAuthEnabled;
  },
  cloudSignOutEvent: "panam.cloud.signed-out",
  offlineCloudSession: mocks.offlineCloudSession,
  readCloudSession: mocks.readCloudSession,
  rememberCloudSession: mocks.rememberCloudSession,
}));

vi.mock("@/state/app-init", () => ({
  AppInitProvider: ({
    databaseName,
    children,
  }: {
    databaseName?: string;
    children: React.ReactNode;
  }) => (
    <div data-testid="active-database" data-database={databaseName}>
      {children}
    </div>
  ),
}));

import { WorkspaceGate } from "./cloud-workspace";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value: online });
}

beforeEach(() => {
  mocks.cloudAuthEnabled = true;
  mocks.readCloudSession.mockReset();
  mocks.offlineCloudSession.mockReset().mockReturnValue(null);
  mocks.rememberCloudSession.mockReset();
  mocks.legacyWorkspaceOwner.mockReset().mockResolvedValue(null);
  mocks.downloadedWorkspaceSelected.mockReset().mockResolvedValue(true);
  mocks.hasDownloadedWorkspace.mockReset().mockResolvedValue(true);
  mocks.replace.mockReset();
  setOnline(true);
});

afterEach(() => {
  window.localStorage.clear();
});

describe("WorkspaceGate startup access", () => {
  it("does not expose workspace data until the delayed session and owner workspace resolve", async () => {
    const session = deferred<{ ownerId: string; guest: boolean } | null>();
    mocks.readCloudSession.mockReturnValue(session.promise);
    mocks.legacyWorkspaceOwner.mockResolvedValue(OWNER);

    render(
      <WorkspaceGate>
        <p>Financial workspace data</p>
      </WorkspaceGate>,
    );

    expect(screen.getByRole("status").textContent).toBe("Checking your session…");
    expect(screen.queryByText("Financial workspace data")).toBeNull();

    session.resolve({ ownerId: OWNER, guest: true });
    expect(await screen.findByTestId("active-database")).toHaveAttribute(
      "data-database",
      `panam-cloud-${OWNER}`,
    );
    expect(screen.getByText("Financial workspace data")).toBeInTheDocument();
  });

  it("blocks a cached cloud workspace after sign-out while offline, including after remount", async () => {
    mocks.readCloudSession.mockResolvedValue({ ownerId: OWNER, guest: true });
    const view = render(
      <WorkspaceGate>
        <p>Financial workspace data</p>
      </WorkspaceGate>,
    );
    await screen.findByText("Financial workspace data");

    setOnline(false);
    window.dispatchEvent(new StorageEvent("storage", { key: "panam.cloud.signed-out" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Connect"));
    expect(screen.queryByText("Financial workspace data")).toBeNull();
    expect(mocks.rememberCloudSession).toHaveBeenCalledWith(null);

    view.unmount();
    mocks.offlineCloudSession.mockReturnValue(null);
    render(
      <WorkspaceGate>
        <p>Financial workspace data</p>
      </WorkspaceGate>,
    );
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Connect"));
    expect(screen.queryByText("Financial workspace data")).toBeNull();
  });
});

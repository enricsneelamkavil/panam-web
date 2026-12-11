import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "00000000-0000-0000-0000-000000000001";

const mocks = vi.hoisted(() => ({
  cloudAuthEnabled: true,
  readCloudSession: vi.fn(),
  offlineCloudSession: vi.fn(),
  rememberCloudSession: vi.fn(),
  legacyWorkspaceOwner: vi.fn(),
  downloadedWorkspaceSelection: vi.fn(),
  selectHydratedWorkspace: vi.fn(),
  localWorkspaceIsEmpty: vi.fn(),
  downloadAndHydrateWorkspace: vi.fn(),
  bootstrapEmptyWorkspace: vi.fn(),
  verifyWorkspaceSession: vi.fn(),
  hasDownloadedWorkspace: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => {
  const router = { replace: mocks.replace };
  return { useRouter: () => router };
});

vi.mock("@/data/repositories/cloud-workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/data/repositories/cloud-workspace")>()),
  hasDownloadedWorkspace: mocks.hasDownloadedWorkspace,
  localWorkspaceIsEmpty: mocks.localWorkspaceIsEmpty,
  downloadAndHydrateWorkspace: mocks.downloadAndHydrateWorkspace,
  bootstrapEmptyWorkspace: mocks.bootstrapEmptyWorkspace,
  verifyWorkspaceSession: mocks.verifyWorkspaceSession,
  selectHydratedWorkspace: mocks.selectHydratedWorkspace,
}));

vi.mock("@/data/repositories/local-workspace", () => ({
  legacyWorkspaceOwner: mocks.legacyWorkspaceOwner,
  downloadedWorkspaceSelection: mocks.downloadedWorkspaceSelection,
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

import { cloudSessionInvalidEvent, WorkspaceGate } from "./cloud-workspace";
import type { WorkspaceAccess } from "@/data/repositories/cloud-workspace";

const OTHER = "00000000-0000-4000-8000-000000000002";
const session = { ownerId: OWNER, guest: true };
const ledger = "Financial workspace data";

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
  mocks.legacyWorkspaceOwner.mockReset().mockResolvedValue(undefined);
  mocks.downloadedWorkspaceSelection.mockReset().mockResolvedValue(true);
  mocks.localWorkspaceIsEmpty.mockReset().mockResolvedValue(true);
  mocks.downloadAndHydrateWorkspace.mockReset().mockResolvedValue("installed");
  mocks.bootstrapEmptyWorkspace.mockReset().mockResolvedValue("installed");
  mocks.verifyWorkspaceSession.mockReset().mockResolvedValue(undefined);
  mocks.selectHydratedWorkspace.mockReset().mockResolvedValue(true);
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

function renderWorkspace() {
  return render(
    <WorkspaceGate>
      <p>{ledger}</p>
    </WorkspaceGate>,
  );
}

describe("automatic workspace hydration", () => {
  beforeEach(() => {
    mocks.readCloudSession.mockResolvedValue(session);
    mocks.downloadedWorkspaceSelection.mockResolvedValue(undefined);
    mocks.hasDownloadedWorkspace.mockResolvedValue(false);
  });

  it("installs and selects a returning user's workspace before mounting the ledger", async () => {
    const download = deferred<"installed">();
    const selection = deferred<boolean>();
    mocks.downloadAndHydrateWorkspace.mockReturnValue(download.promise);
    mocks.selectHydratedWorkspace.mockReturnValue(selection.promise);
    renderWorkspace();

    await waitFor(() =>
      expect(mocks.downloadAndHydrateWorkspace).toHaveBeenCalledWith(
        OWNER,
        expect.anything(),
        expect.anything(),
      ),
    );
    expect(screen.queryByText(ledger)).toBeNull();
    download.resolve("installed");
    await waitFor(() => expect(mocks.selectHydratedWorkspace).toHaveBeenCalledOnce());
    expect(screen.queryByText(ledger)).toBeNull();
    selection.resolve(true);
    expect(await screen.findByText(ledger)).toBeVisible();
    expect(mocks.bootstrapEmptyWorkspace).not.toHaveBeenCalled();
  });

  it("reuses a selected owner cache without inspecting local data or downloading", async () => {
    mocks.downloadedWorkspaceSelection.mockResolvedValue(true);
    mocks.hasDownloadedWorkspace.mockResolvedValue(true);
    renderWorkspace();
    expect(await screen.findByText(ledger)).toBeVisible();
    expect(mocks.hasDownloadedWorkspace).toHaveBeenCalledWith(OWNER);
    expect(mocks.localWorkspaceIsEmpty).not.toHaveBeenCalled();
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
  });

  it("reuses a committed but unselected cache after local eligibility is confirmed", async () => {
    mocks.hasDownloadedWorkspace.mockResolvedValue(true);
    renderWorkspace();
    expect(await screen.findByText(ledger)).toBeVisible();
    expect(mocks.selectHydratedWorkspace).toHaveBeenCalledOnce();
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
  });

  it("repairs a stale cloud selection by bootstrapping after confirmed absence", async () => {
    mocks.downloadedWorkspaceSelection.mockResolvedValue(true);
    mocks.downloadAndHydrateWorkspace.mockResolvedValue("missing");
    renderWorkspace();
    expect(await screen.findByText(ledger)).toBeVisible();
    expect(mocks.bootstrapEmptyWorkspace).toHaveBeenCalledWith(
      OWNER,
      { name: "panam", selection: true, legacyOwner: undefined },
      expect.anything(),
    );
  });

  it("preserves an explicit return to the original workspace", async () => {
    mocks.downloadedWorkspaceSelection.mockResolvedValue(false);
    mocks.legacyWorkspaceOwner.mockResolvedValue(OWNER);
    renderWorkspace();
    expect(await screen.findByTestId("active-database")).toHaveAttribute("data-database", "panam");
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
  });

  it("uses the existing explicit claim for unbound local financial records", async () => {
    mocks.localWorkspaceIsEmpty.mockResolvedValue(false);
    renderWorkspace();
    expect(
      await screen.findByRole("button", { name: "Use this device’s workspace" }),
    ).toBeVisible();
    expect(screen.queryByText(ledger)).toBeNull();
    expect(mocks.legacyWorkspaceOwner.mock.calls).toEqual([[]]);
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
    expect(mocks.selectHydratedWorkspace).not.toHaveBeenCalled();
  });

  it("inspects only the current owner's candidate when another owner has the legacy binding", async () => {
    mocks.legacyWorkspaceOwner.mockResolvedValue(OTHER);
    mocks.localWorkspaceIsEmpty.mockResolvedValue(false);
    renderWorkspace();
    expect(await screen.findByTestId("active-database")).toHaveAttribute(
      "data-database",
      `panam-owner-${OWNER}`,
    );
    expect(mocks.localWorkspaceIsEmpty).toHaveBeenCalledExactlyOnceWith(`panam-owner-${OWNER}`);
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
  });

  it("leaves a hydrated cloud copy unselected when records arrive locally during the download", async () => {
    mocks.selectHydratedWorkspace.mockResolvedValue(false);
    renderWorkspace();
    expect(
      await screen.findByRole("button", { name: "Use this device’s workspace" }),
    ).toBeVisible();
    expect(screen.queryByText(ledger)).toBeNull();
    expect(mocks.rememberCloudSession).toHaveBeenLastCalledWith(null);
  });

  it("keeps interrupted downloads gated and retries without bootstrapping", async () => {
    mocks.downloadAndHydrateWorkspace.mockRejectedValueOnce(
      new TypeError("Connection interrupted"),
    );
    renderWorkspace();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText(ledger)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(ledger)).toBeVisible();
    expect(mocks.downloadAndHydrateWorkspace).toHaveBeenCalledTimes(2);
    expect(mocks.bootstrapEmptyWorkspace).not.toHaveBeenCalled();
  });

  it.each(["logout", "account switch", "unmount", "expiry"] as const)(
    "invalidates the in-flight workspace on %s",
    async (cause) => {
      const expire = cause === "expiry";
      const initial = { ...session, expiresAt: Date.now() + (expire ? 250 : 60_000) };
      mocks.readCloudSession
        .mockResolvedValueOnce(initial)
        .mockResolvedValue(cause === "account switch" ? { ownerId: OTHER, guest: true } : null);
      const download = deferred<"installed">();
      mocks.downloadAndHydrateWorkspace.mockReturnValueOnce(download.promise);
      const view = renderWorkspace();
      await waitFor(() => expect(mocks.downloadAndHydrateWorkspace).toHaveBeenCalledOnce());
      const access = mocks.downloadAndHydrateWorkspace.mock.calls[0]![1] as WorkspaceAccess;

      if (cause === "logout") {
        act(() =>
          window.dispatchEvent(new StorageEvent("storage", { key: "panam.cloud.signed-out" })),
        );
      } else if (cause === "account switch") {
        act(() => window.dispatchEvent(new Event(cloudSessionInvalidEvent)));
      } else if (cause === "unmount") {
        view.unmount();
      }
      await waitFor(() => expect(access.signal.aborted).toBe(true));
      expect(screen.queryByText(ledger)).toBeNull();
      await act(async () => download.resolve("installed"));
      expect(mocks.selectHydratedWorkspace).not.toHaveBeenCalledWith(
        OWNER,
        expect.anything(),
        expect.anything(),
      );
      if (cause === "account switch") {
        expect(await screen.findByTestId("active-database")).toHaveAttribute(
          "data-database",
          `panam-cloud-${OTHER}`,
        );
      } else {
        expect(screen.queryByText(ledger)).toBeNull();
      }
    },
  );

  it("opens only an already installed and selected cache during authorized offline startup", async () => {
    setOnline(false);
    mocks.offlineCloudSession.mockReturnValue({ ...session, expiresAt: Date.now() + 60_000 });
    mocks.downloadedWorkspaceSelection.mockResolvedValue(true);
    mocks.hasDownloadedWorkspace.mockResolvedValue(true);
    renderWorkspace();
    expect(await screen.findByText(ledger)).toBeVisible();
    expect(mocks.readCloudSession).not.toHaveBeenCalled();
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
  });

  it("blocks expired offline authorization even when the installed cache exists", async () => {
    setOnline(false);
    mocks.offlineCloudSession.mockReturnValue(null);
    mocks.downloadedWorkspaceSelection.mockResolvedValue(true);
    mocks.hasDownloadedWorkspace.mockResolvedValue(true);
    renderWorkspace();
    expect(await screen.findByRole("alert")).toHaveTextContent("Connect");
    expect(screen.queryByText(ledger)).toBeNull();
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
  });
});

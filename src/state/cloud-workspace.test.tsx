import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "00000000-0000-4000-8000-000000000001";

const mocks = vi.hoisted(() => ({
  cloudAuthEnabled: true,
  readCloudSession: vi.fn(),
  appInit: { status: "ready", errorMessage: null as string | null, reload: vi.fn() },
  legacyWorkspaceOwner: vi.fn(),
  downloadedWorkspaceSelection: vi.fn(),
  selectHydratedWorkspace: vi.fn(),
  localWorkspaceIsEmpty: vi.fn(),
  downloadAndHydrateWorkspace: vi.fn(),
  bootstrapEmptyWorkspace: vi.fn(),
  verifyWorkspaceSession: vi.fn(),
  hasDownloadedWorkspace: vi.fn(),
  replace: vi.fn(),
  reviewWorkspaceConflict: vi.fn(),
  selectReviewedWorkspace: vi.fn(),
  exportReviewedOriginal: vi.fn(),
}));

vi.mock("@/components/layout/app-lock-readiness", () => ({
  AppLockReadinessGate: ({ children }: { children: (grant: null) => React.ReactNode }) =>
    children(null),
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

vi.mock("@/data/repositories/workspace-conflict", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/data/repositories/workspace-conflict")>()),
  reviewWorkspaceConflict: mocks.reviewWorkspaceConflict,
  selectReviewedWorkspace: mocks.selectReviewedWorkspace,
  exportReviewedOriginal: mocks.exportReviewedOriginal,
}));

vi.mock("@/lib/cloud-session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cloud-session")>();
  return {
    ...actual,
    get cloudAuthEnabled() {
      return mocks.cloudAuthEnabled;
    },
    rememberCloudSession: vi.fn(actual.rememberCloudSession),
  };
});

vi.mock("@/state/app-init", () => ({
  useAppInit: () => mocks.appInit,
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

import {
  cloudSignOutPending,
  offlineCloudSession,
  rememberCloudSession,
  retryCloudSignOut,
  signOutCloudSession,
} from "@/lib/cloud-session";
import {
  cloudSessionInvalidEvent,
  LocalAppProvider,
  useCloudSession,
  WorkspaceGate,
} from "./cloud-workspace";
import type { WorkspaceAccess } from "@/data/repositories/cloud-workspace";
import { workspaceReport } from "@/data/cloud/workspace";
import { defaultSettings } from "@/domain/models/supporting";
import type { WorkspaceConflictReview } from "@/data/repositories/workspace-conflict";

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
  vi.stubGlobal("fetch", async () => {
    const session = await mocks.readCloudSession();
    return session ? Response.json(session) : new Response(null, { status: 401 });
  });
  mocks.appInit.status = "ready";
  mocks.appInit.errorMessage = null;
  mocks.legacyWorkspaceOwner.mockReset().mockResolvedValue(undefined);
  mocks.downloadedWorkspaceSelection.mockReset().mockResolvedValue(true);
  mocks.localWorkspaceIsEmpty.mockReset().mockResolvedValue(true);
  mocks.downloadAndHydrateWorkspace.mockReset().mockResolvedValue("installed");
  mocks.bootstrapEmptyWorkspace.mockReset().mockResolvedValue("installed");
  mocks.verifyWorkspaceSession.mockReset().mockResolvedValue(undefined);
  mocks.selectHydratedWorkspace.mockReset().mockResolvedValue(true);
  mocks.hasDownloadedWorkspace.mockReset().mockResolvedValue(true);
  mocks.replace.mockReset();
  mocks.reviewWorkspaceConflict.mockReset().mockResolvedValue(null);
  mocks.selectReviewedWorkspace.mockReset().mockResolvedValue(undefined);
  mocks.exportReviewedOriginal.mockReset().mockResolvedValue("{}");
  setOnline(true);
});

afterEach(() => {
  rememberCloudSession(null);
  window.localStorage.clear();
  vi.unstubAllGlobals();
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
    expect(rememberCloudSession).toHaveBeenCalledWith(null);

    view.unmount();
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
    expect(rememberCloudSession).toHaveBeenLastCalledWith(null);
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
        setOnline(false);
        act(() => void signOutCloudSession());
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
    rememberCloudSession({ ...session, expiresAt: Date.now() + 60_000 });
    mocks.downloadedWorkspaceSelection.mockResolvedValue(true);
    mocks.hasDownloadedWorkspace.mockResolvedValue(true);
    renderWorkspace();
    expect(await screen.findByText(ledger)).toBeVisible();
    expect(mocks.readCloudSession).not.toHaveBeenCalled();
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
  });

  it("blocks expired offline authorization even when the installed cache exists", async () => {
    setOnline(false);
    rememberCloudSession({ ...session, expiresAt: Date.now() + 60_000 });
    window.localStorage.setItem(
      "panam.cloud.offline-owner",
      JSON.stringify({ ...session, expiresAt: Date.now() - 1 }),
    );
    mocks.downloadedWorkspaceSelection.mockResolvedValue(true);
    mocks.hasDownloadedWorkspace.mockResolvedValue(true);
    renderWorkspace();
    expect(await screen.findByRole("alert")).toHaveTextContent("Connect");
    expect(screen.queryByText(ledger)).toBeNull();
    expect(mocks.downloadAndHydrateWorkspace).not.toHaveBeenCalled();
  });
});

describe("login-first application gating", () => {
  it.each([
    { event: "focus", nextOwner: OTHER },
    { event: "online", nextOwner: null },
  ])(
    "discards delayed authorization across $event and checks the live session",
    async ({ event, nextOwner }) => {
      const ownerA = { ...session, expiresAt: Date.now() + 60_000 };
      const liveSession = nextOwner ? { ...ownerA, ownerId: nextOwner } : null;
      const stale = deferred<typeof ownerA>();
      const current = deferred<typeof liveSession>();
      const mounted = vi.fn();
      function FinancialContent() {
        const ownerId = useCloudSession()?.ownerId;
        useEffect(() => mounted(ownerId), [ownerId]);
        return <p>{ledger}</p>;
      }
      rememberCloudSession(ownerA);
      mocks.readCloudSession
        .mockReturnValueOnce(stale.promise)
        .mockReturnValueOnce(current.promise)
        .mockResolvedValue(liveSession);
      render(
        <WorkspaceGate>
          <FinancialContent />
        </WorkspaceGate>,
      );
      expect(mocks.readCloudSession).toHaveBeenCalledOnce();

      await act(async () => {
        for (let count = 0; count < 3; count++) window.dispatchEvent(new Event(event));
        stale.resolve(ownerA);
      });
      expect(mounted).not.toHaveBeenCalled();
      expect(screen.queryByText(ledger)).toBeNull();
      expect(mocks.readCloudSession).toHaveBeenCalledTimes(2);

      await act(async () => current.resolve(liveSession));
      if (nextOwner) {
        expect(await screen.findByTestId("active-database")).toHaveAttribute(
          "data-database",
          `panam-cloud-${nextOwner}`,
        );
        expect(mounted).toHaveBeenCalledExactlyOnceWith(nextOwner);
        expect(offlineCloudSession()?.ownerId).toBe(nextOwner);
      } else {
        expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
        expect(mounted).not.toHaveBeenCalled();
        expect(offlineCloudSession()).toBeNull();
      }
      expect(mocks.readCloudSession).toHaveBeenCalledTimes(nextOwner ? 3 : 2);
    },
  );

  it.each([{ ...session, ownerId: OTHER }, null])(
    "checks for a different or rejected session before opening an installed cache (%j)",
    async (replacement) => {
      const initial = { ...session, expiresAt: Date.now() + 60_000 };
      const verification = deferred<typeof replacement>();
      rememberCloudSession(initial);
      mocks.readCloudSession
        .mockResolvedValueOnce(initial)
        .mockReturnValueOnce(verification.promise);
      renderWorkspace();
      await waitFor(() => expect(mocks.readCloudSession).toHaveBeenCalledTimes(2));
      expect(screen.queryByText(ledger)).toBeNull();

      await act(async () => verification.resolve(replacement));
      expect(screen.queryByTestId("active-database")).toBeNull();
      expect(offlineCloudSession()).toBeNull();
      if (replacement) {
        expect(screen.getByRole("alert")).toBeVisible();
        mocks.readCloudSession.mockResolvedValue(replacement);
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(await screen.findByTestId("active-database")).toHaveAttribute(
          "data-database",
          `panam-cloud-${OTHER}`,
        );
      } else {
        expect(screen.getByRole("link", { name: "Sign in" })).toBeVisible();
      }
    },
  );

  it("keeps the authorized cache mounted and coalesces a burst of revalidation events", async () => {
    const pending = deferred<typeof session>();
    mocks.readCloudSession.mockResolvedValue(session);
    renderWorkspace();
    const database = await screen.findByTestId("active-database");
    expect(mocks.readCloudSession).toHaveBeenCalledTimes(2);
    mocks.readCloudSession.mockReturnValueOnce(pending.promise);

    await act(async () => {
      for (let count = 0; count < 3; count++) {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("online"));
      }
      pending.resolve(session);
    });
    expect(mocks.readCloudSession).toHaveBeenCalledTimes(4);
    expect(screen.getByTestId("active-database")).toBe(database);
  });

  it("falls back to the existing offline authorization if the pre-mount check loses its connection", async () => {
    const cached = { ...session, expiresAt: Date.now() + 60_000 };
    rememberCloudSession(cached);
    mocks.readCloudSession
      .mockResolvedValueOnce({ ...cached, expiresAt: cached.expiresAt + 60_000 })
      .mockRejectedValueOnce(new TypeError("Connection interrupted"));
    renderWorkspace();
    expect(await screen.findByText(ledger)).toBeVisible();
    expect(offlineCloudSession()).toEqual(cached);
  });

  it("clears a rejected marker even when the queued check has to run offline", async () => {
    const cached = { ...session, expiresAt: Date.now() + 60_000 };
    const pending = deferred<null>();
    rememberCloudSession(cached);
    mocks.readCloudSession.mockReturnValueOnce(pending.promise);
    renderWorkspace();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      setOnline(false);
      pending.resolve(null);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Connect");
    expect(screen.queryByText(ledger)).toBeNull();
    expect(offlineCloudSession()).toBeNull();
    expect(mocks.readCloudSession).toHaveBeenCalledOnce();
  });

  it.each([null, { ...session, expiresAt: 0 }])(
    "requires sign-in before reading device data for a missing or expired online session",
    async (session) => {
      mocks.readCloudSession.mockResolvedValue(session);
      renderWorkspace();
      expect(await screen.findByRole("link", { name: "Sign in" })).toHaveAttribute(
        "href",
        expect.stringMatching(/^\/login\/?$/),
      );
      expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/login/");
      expect(mocks.legacyWorkspaceOwner).not.toHaveBeenCalled();
      expect(screen.queryByText(ledger)).toBeNull();
    },
  );

  it("keeps network/service errors retryable without redirecting to sign-in", async () => {
    mocks.readCloudSession
      .mockRejectedValueOnce(new Error("Service unavailable"))
      .mockResolvedValue(session);
    renderWorkspace();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify your session");
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(screen.queryByText(ledger)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(ledger)).toBeVisible();
  });

  it("mounts the app only after the authorized database is ready and offers a storage retry", async () => {
    mocks.readCloudSession.mockResolvedValue(session);
    mocks.appInit.status = "loading";
    const view = renderWorkspace();
    expect(await screen.findByText("Opening your workspace…")).toBeVisible();
    expect(screen.queryByText(ledger)).toBeNull();

    mocks.appInit.status = "error";
    view.rerender(
      <WorkspaceGate>
        <p>{ledger}</p>
      </WorkspaceGate>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Local storage could not be opened");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.appInit.reload).toHaveBeenCalledOnce();
    expect(screen.queryByText(ledger)).toBeNull();

    mocks.appInit.status = "ready";
    view.rerender(
      <WorkspaceGate>
        <p>{ledger}</p>
      </WorkspaceGate>,
    );
    expect(screen.getByText(ledger)).toBeVisible();
  });

  it("invalidates a stale session response before server sign-out settles", async () => {
    const pending = deferred<Response>();
    const signOut = deferred<Response>();
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => pending.promise)
      .mockImplementationOnce(() => signOut.promise);
    vi.stubGlobal("fetch", transport);
    vi.stubGlobal("crypto", { randomUUID: () => "synthetic-sign-out-event" });
    renderWorkspace();
    let confirmation: Promise<void> | undefined;
    await act(async () => {
      confirmation = signOutCloudSession();
      pending.resolve(Response.json(session));
    });
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
    expect(mocks.legacyWorkspaceOwner).not.toHaveBeenCalled();
    expect(screen.queryByText(ledger)).toBeNull();
    expect(cloudSignOutPending()).toBe(true);
    await act(async () => {
      signOut.resolve(new Response(null, { status: 204 }));
      await confirmation;
    });
    expect(cloudSignOutPending()).toBe(false);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("drops the protected view before back-forward cache restoration and rechecks authorization", async () => {
    mocks.readCloudSession.mockResolvedValue(session);
    renderWorkspace();
    expect(await screen.findByText(ledger)).toBeVisible();
    mocks.readCloudSession.mockResolvedValue(null);

    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    expect(screen.queryByText(ledger)).toBeNull();
    act(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
    expect(screen.queryByText(ledger)).toBeNull();
  });

  it("preserves the local-only provider without calling cloud authorization", () => {
    mocks.cloudAuthEnabled = false;
    render(
      <LocalAppProvider>
        <WorkspaceGate>
          <p>{ledger}</p>
        </WorkspaceGate>
      </LocalAppProvider>,
    );
    expect(screen.getByTestId("active-database")).toContainElement(screen.getByText(ledger));
    expect(mocks.readCloudSession).not.toHaveBeenCalled();
  });
});

describe("offline authorization marker", () => {
  const markerKey = "panam.cloud.offline-owner";

  it("rejects both new and stored authorization at the exact expiry boundary", async () => {
    const cached = { ...session, expiresAt: Date.now() + 60_000 };
    rememberCloudSession(cached);
    expect(offlineCloudSession()).toEqual(cached);

    const time = vi.spyOn(Date, "now").mockReturnValue(cached.expiresAt);
    try {
      expect(offlineCloudSession()).toBeNull();
      rememberCloudSession(cached);
      expect(localStorage.getItem(markerKey)).toBeNull();
      expect(document.cookie).not.toContain("panam_offline_owner=");
      mocks.readCloudSession.mockResolvedValue(cached);
      renderWorkspace();
      expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
      expect(mocks.legacyWorkspaceOwner).not.toHaveBeenCalled();
    } finally {
      time.mockRestore();
    }
  });

  it.each(["missing marker", "missing cookie", "different cookie owner"])(
    "rejects cached authorization with %s",
    (condition) => {
      const cached = { ...session, expiresAt: Date.now() + 60_000 };
      rememberCloudSession(cached);
      expect(offlineCloudSession()).toEqual(cached);
      if (condition === "missing marker") localStorage.removeItem(markerKey);
      if (condition === "missing cookie")
        document.cookie = "panam_offline_owner=; Max-Age=0; Path=/";
      if (condition === "different cookie owner")
        document.cookie = `panam_offline_owner=${OTHER}; Path=/`;
      expect(offlineCloudSession()).toBeNull();
    },
  );

  it("clears both copies of cached authorization after successful sign-out", async () => {
    rememberCloudSession({ ...session, expiresAt: Date.now() + 60_000 });
    expect(offlineCloudSession()).not.toBeNull();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await signOutCloudSession();
    expect(offlineCloudSession()).toBeNull();
    expect(localStorage.getItem(markerKey)).toBeNull();
    expect(document.cookie).not.toContain("panam_offline_owner=");
  });

  it("ignores pre-CL8 sign-out broadcast IDs written before subsequent sign-in", () => {
    localStorage.setItem("panam.cloud.signed-out", "00000000-0000-4000-8000-000000000003");
    const previous = { ...session, expiresAt: Date.now() + 60_000 };
    rememberCloudSession(previous);
    expect(offlineCloudSession()).toEqual(previous);
  });

  it("stays locked through an offline sign-out and a failed server revocation retry", async () => {
    const expiresAt = Date.now() + 60_000;
    const previous = { ...session, expiresAt };
    rememberCloudSession(previous);
    const transport = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", transport);
    setOnline(false);
    await signOutCloudSession();
    expect(transport).not.toHaveBeenCalled();
    expect(cloudSignOutPending()).toBe(true);
    rememberCloudSession(previous);
    expect(offlineCloudSession()).toBeNull();

    setOnline(true);
    renderWorkspace();
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
    expect(transport).not.toHaveBeenCalled();
    await retryCloudSignOut();
    expect(cloudSignOutPending()).toBe(true);
    expect(screen.queryByText(ledger)).toBeNull();
    await retryCloudSignOut();
    expect(cloudSignOutPending()).toBe(false);
    expect(screen.queryByText(ledger)).toBeNull();
  });
});

describe("workspace coexistence gate", () => {
  const report = workspaceReport({
    version: 1,
    backup: {
      accounts: [],
      creditLimitGroups: [],
      categories: [],
      transactions: [],
      investments: [],
      investmentOccurrences: [],
      recurringPayments: [],
      recurringOccurrences: [],
      people: [],
      lendingEntries: [],
      splitAllocations: [],
      creditCardEMIs: [],
      emiInstallments: [],
      cardPayments: [],
      loans: [],
      loanInstallments: [],
      settings: defaultSettings(0),
    },
    importBatches: [],
    importCandidates: [],
    jobRuns: [],
    syncLog: [],
  });
  const review: WorkspaceConflictReview = {
    ownerId: OWNER,
    local: {
      name: "panam",
      legacyOwner: OWNER,
      selection: undefined,
      body: "local snapshot",
      report,
    },
    cloud: { id: OTHER, digest: "a".repeat(64), checkpoint: { epoch: OTHER, revision: 1 }, report },
  };

  beforeEach(() => {
    mocks.readCloudSession.mockResolvedValue(session);
    mocks.legacyWorkspaceOwner.mockResolvedValue(OWNER);
    mocks.downloadedWorkspaceSelection.mockResolvedValue(undefined);
    mocks.hasDownloadedWorkspace.mockResolvedValue(false);
    mocks.localWorkspaceIsEmpty.mockResolvedValue(false);
    mocks.reviewWorkspaceConflict.mockResolvedValue(review);
  });

  it("keeps both ledgers gated through review, cancellation and explicit cloud selection", async () => {
    renderWorkspace();
    const choice = await screen.findByRole("heading", { name: "Choose a workspace" });
    expect(choice).toBeVisible();
    expect(screen.queryByText(ledger)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByRole("heading", { name: "Workspace choice canceled" });
    expect(screen.queryByText(ledger)).toBeNull();
    expect(mocks.selectReviewedWorkspace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Review workspaces" }));
    const selection = deferred<void>();
    mocks.selectReviewedWorkspace.mockReturnValue(selection.promise);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with cloud workspace" }));
    expect(mocks.selectReviewedWorkspace).toHaveBeenCalledWith(review, true, expect.anything());
    expect(screen.queryByText(ledger)).toBeNull();
    selection.resolve();
    expect(await screen.findByTestId("active-database")).toHaveAttribute(
      "data-database",
      `panam-cloud-${OWNER}`,
    );
    expect(mocks.bootstrapEmptyWorkspace).not.toHaveBeenCalled();
  });

  it("keeps remote lookup failure separate from the claim and migration paths", async () => {
    mocks.reviewWorkspaceConflict.mockRejectedValueOnce(new TypeError("Network failed"));
    renderWorkspace();
    await screen.findByRole("alert");
    expect(screen.queryByText(ledger)).toBeNull();
    expect(screen.queryByRole("button", { name: "Use this device’s workspace" })).toBeNull();
    expect(mocks.bootstrapEmptyWorkspace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Choose a workspace" })).toBeVisible();
  });

  it.each(["logout", "expiry", "account switch"] as const)(
    "discards a pending conflict selection on %s",
    async (cause) => {
      const expiresAt = Date.now() + (cause === "expiry" ? 400 : 60_000);
      mocks.readCloudSession.mockResolvedValueOnce({ ...session, expiresAt });
      const selection = deferred<void>();
      mocks.selectReviewedWorkspace.mockReturnValue(selection.promise);
      renderWorkspace();
      fireEvent.click(await screen.findByRole("button", { name: "Continue with cloud workspace" }));
      const access = mocks.selectReviewedWorkspace.mock.calls[0]![2] as WorkspaceAccess;
      if (cause === "account switch") {
        mocks.readCloudSession.mockResolvedValue({ ownerId: OTHER, guest: true });
        mocks.hasDownloadedWorkspace.mockResolvedValue(true);
        mocks.downloadedWorkspaceSelection.mockResolvedValue(true);
        act(() => window.dispatchEvent(new Event("focus")));
      } else {
        mocks.readCloudSession.mockResolvedValue(null);
        if (cause === "logout")
          act(() => window.dispatchEvent(new Event(cloudSessionInvalidEvent)));
      }

      await waitFor(() => expect(access.signal.aborted).toBe(true));
      await act(async () => selection.resolve());
      expect(screen.queryByRole("heading", { name: "Choose a workspace" })).toBeNull();
      if (cause === "account switch") {
        expect(await screen.findByTestId("active-database")).toHaveAttribute(
          "data-database",
          `panam-cloud-${OTHER}`,
        );
      } else {
        expect(screen.queryByText(ledger)).toBeNull();
        expect(mocks.replace).toHaveBeenCalledWith("/login/");
      }
    },
  );
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "@/data/repositories/run";
import type { RepoContext } from "@/data/repositories/run";
import { LegacyIosMigrationPanel } from "./legacy-ios-migration-panel";

// All vi.hoisted declarations must precede any vi.mock call.
const mocks = vi.hoisted(() => ({ context: null as RepoContext | null }));
const mockAppInit = vi.hoisted(() => ({
  restoring: false,
  setRestoring: vi.fn(),
  completeRestoration: vi.fn(),
}));
const mockDiscover = vi.hoisted(() => vi.fn());
const mockDownload = vi.hoisted(() => vi.fn());
const mockGetValidToken = vi.hoisted(() => vi.fn());
const mockRestore = vi.hoisted(() => vi.fn());
const MockGoogleConnectionError = vi.hoisted(() =>
  class extends Error {
    constructor(public kind: string, message: string) {
      super(message);
      this.name = "GoogleConnectionError";
    }
  },
);

vi.mock("@/state/use-repo-context", () => ({ useRepoContext: () => mocks.context }));
vi.mock("@/state/app-init", () => ({ useAppInit: () => mockAppInit }));
vi.mock("@/components/google/google-connection-panel", () => ({
  GoogleConnectionPanel: () => null,
  GOOGLE_DRIVE_SCOPE: "fixture-drive-scope",
}));
vi.mock("@/integrations/google-api", () => ({
  discoverMobileDriveBackups: mockDiscover,
  downloadDriveBackup: mockDownload,
}));
vi.mock("@/integrations/google", () => ({
  getValidGoogleToken: mockGetValidToken,
  GoogleConnectionError: MockGoogleConnectionError,
}));
vi.mock("@/data/repositories/backup", () => ({
  backupRepository: vi.fn(() => ({
    restore: mockRestore,
  })),
}));

const minimalV1 = {
  version: 1,
  exportedAt: "2026-01-01T00:00:00Z",
  accounts: [],
  categories: [],
  transactions: [],
  people: [],
  recurringPayments: [],
  recurringOccurrences: [],
  investments: [],
  investmentOccurrences: [],
  lendingEntries: [],
  creditCardEMIs: [],
  emiInstallments: [],
  cardPayments: [],
  splitAllocations: [],
  loans: [],
  loanInstallments: [],
};

beforeEach(() => {
  mocks.context = null;
  mockAppInit.restoring = false;
  mockAppInit.setRestoring.mockClear();
  mockAppInit.completeRestoration.mockClear();
  mockDiscover.mockClear();
  mockDownload.mockClear();
  mockGetValidToken.mockClear();
  mockRestore.mockClear();
});

afterEach(() => {
  mocks.context = null;
});

it("renders the legacy iOS migration entry in an eligible workspace", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    mockGetValidToken.mockResolvedValue({
      accessToken: "token",
      scope: "openid email profile https://www.googleapis.com/auth/drive.appdata",
    } as never);
    mockDiscover.mockResolvedValue([]);

    render(<LegacyIosMigrationPanel />);

    expect(
      screen.getByRole("heading", { name: /Import from legacy iOS app/i }),
    ).toBeInTheDocument();
    // Read-only discovery entry; no upload, no schedule, no history UI.
    expect(screen.queryByRole("button", { name: /upload/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /schedule/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /history/i })).not.toBeInTheDocument();
  });
});

it("requires an authorized Google connection before discovering Drive", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    mockGetValidToken.mockRejectedValue(
      new MockGoogleConnectionError("not-connected", "Google is not connected."),
    );
    mockDiscover.mockResolvedValue([]);

    render(<LegacyIosMigrationPanel />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Connect Google Drive first" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect Google Drive first" }));
    await waitFor(() => expect(mockDiscover).not.toHaveBeenCalled());
    // Discovery is gated on a successful Drive token; no upload entry point exists.
    expect(screen.queryByRole("button", { name: /upload/i })).not.toBeInTheDocument();
  });
});

it("performs read-only legacy discovery and lists found backups", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    mockGetValidToken.mockResolvedValue({} as never);
    mockDiscover.mockResolvedValue([
      { id: "file-1", name: "panam_backup.json", mimeType: "application/json", modifiedTime: "2026-01-01" },
    ]);

    render(<LegacyIosMigrationPanel />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Discover legacy iOS backup" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Discover legacy iOS backup" }));
    await waitFor(() => expect(mockDiscover).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "panam_backup.json" })).toBeInTheDocument(),
    );
    // No upload function is imported or exposed by this panel.
    expect(screen.queryByRole("button", { name: /upload/i })).not.toBeInTheDocument();
  });
});

it("validates the legacy backup before any restore and requires explicit confirmation", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    mockGetValidToken.mockResolvedValue({} as never);
    mockDownload.mockResolvedValue(JSON.stringify(minimalV1));
    mockRestore.mockResolvedValue({ ok: true } as never);

    render(<LegacyIosMigrationPanel />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Discover legacy iOS backup" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Discover legacy iOS backup" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "panam_backup.json" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "panam_backup.json" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Restore legacy iOS backup" })).toBeInTheDocument(),
    );

    // Restore button is disabled until explicitly confirmed.
    const restoreButton = screen.getByRole("button", { name: "Restore legacy iOS backup" });
    expect(restoreButton).toBeDisabled();

    fireEvent.click(screen.getByLabelText(/I confirm replacement/));
    expect(restoreButton).not.toBeDisabled();

    fireEvent.click(restoreButton);
    await waitFor(() => expect(mockRestore).toHaveBeenCalledTimes(1));
    expect(mockRestore).toHaveBeenCalledWith(JSON.stringify(minimalV1));
    expect(mockAppInit.completeRestoration).toHaveBeenCalledTimes(1);
  });
});

it("rejects an invalid legacy backup before any writes and does not restore", async () => {
  await withTestDatabase(async (db) => {
    mocks.context = createRepoContext(db);
    mockGetValidToken.mockResolvedValue({} as never);
    mockDownload.mockResolvedValue("{not valid json");

    render(<LegacyIosMigrationPanel />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Discover legacy iOS backup" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Discover legacy iOS backup" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "panam_backup.json" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "panam_backup.json" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/rejected before any writes/),
    );
    expect(mockRestore).not.toHaveBeenCalled();
  });
});

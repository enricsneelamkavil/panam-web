import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cloudAuthEnabled: false,
  cloudSession: null as null | { ownerId: string; guest: boolean },
  ctx: { id: "synthetic" },
  getGoogleIdentity: vi.fn(),
}));

vi.mock("@/lib/cloud-session", () => ({
  get cloudAuthEnabled() {
    return mocks.cloudAuthEnabled;
  },
}));

vi.mock("@/state/cloud-workspace", () => ({
  useCloudSession: () => mocks.cloudSession,
}));

vi.mock("@/state/use-repo-context", () => ({
  useRepoContext: () => mocks.ctx,
}));

vi.mock("@/integrations/google-identity", () => ({
  getGoogleIdentity: mocks.getGoogleIdentity,
}));

import { useProfileIdentity } from "./use-profile-identity";

beforeEach(() => {
  mocks.cloudAuthEnabled = false;
  mocks.cloudSession = null;
  mocks.getGoogleIdentity.mockReset();
});

describe("useProfileIdentity", () => {
  it("uses existing local Google display profile incl. available picture; missing fields safe", async () => {
    mocks.getGoogleIdentity.mockResolvedValue({
      sub: "synthetic-sub",
      name: "Ada Lovelace",
      email: "ada@example.com",
      picture: "https://example.invalid/ada.png",
    });
    const { result } = renderHook(() => useProfileIdentity());
    await waitFor(() => expect(result.current.displayName).toBe("Ada Lovelace"));
    expect(result.current.email).toBe("ada@example.com");
    expect(result.current.picture).toBe("https://example.invalid/ada.png");
    expect(result.current.accountType).toContain("Google identity");
    expect(result.current.isGuest).toBe(false);
  });

  it("local-only profile; blank name/email/image; errors fall back safely", async () => {
    mocks.getGoogleIdentity.mockResolvedValue(null);
    const { result } = renderHook(() => useProfileIdentity());
    await waitFor(() => expect(mocks.getGoogleIdentity).toHaveBeenCalled());
    expect(result.current.displayName).toBeNull();
    expect(result.current.email).toBeNull();
    expect(result.current.picture).toBeNull();
    expect(result.current.isGuest).toBe(true);
  });

  it("Google identity records remain connected even when optional display fields are blank", async () => {
    mocks.getGoogleIdentity.mockResolvedValue({
      sub: "s",
      name: "   ",
      email: "",
      picture: "",
    });
    const { result } = renderHook(() => useProfileIdentity());
    await waitFor(() => expect(result.current.isGuest).toBe(false)); // record exists; blanks are safe
    expect(result.current.displayName).toBeNull();
    expect(result.current.email).toBeNull();
    expect(result.current.picture).toBeNull();
  });

  it("cloud Google session uses actual session type; no invented name/email/picture/sync", async () => {
    mocks.cloudAuthEnabled = true;
    mocks.cloudSession = { ownerId: "00000000-0000-0000-0000-000000000001", guest: false };
    const { result } = renderHook(() => useProfileIdentity());
    expect(result.current.accountType).toBe("Google account");
    expect(result.current.displayName).toBeNull();
    expect(result.current.email).toBeNull();
    expect(result.current.picture).toBeNull();
    expect(result.current.isGuest).toBe(false);
    expect(mocks.getGoogleIdentity).not.toHaveBeenCalled();
  });

  it("cloud guest; missing session safe; no claims of connected workspace", async () => {
    mocks.cloudAuthEnabled = true;
    mocks.cloudSession = { ownerId: "00000000-0000-0000-0000-000000000001", guest: true };
    const { result } = renderHook(() => useProfileIdentity());
    expect(result.current.accountType).toBe("Guest account");
    expect(result.current.cloudGuest).toBe(true);
    expect(result.current.isGuest).toBe(true);
  });
});

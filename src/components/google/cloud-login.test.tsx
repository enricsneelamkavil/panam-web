import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  action: vi.fn(),
  search: new URLSearchParams(),
}));

vi.mock("next/navigation", () => {
  const router = { replace: mocks.replace };
  return { useRouter: () => router, useSearchParams: () => mocks.search };
});

vi.mock("@/lib/cloud-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cloud-session")>()),
  cloudAction: mocks.action,
}));

vi.mock("@/components/layout/theme-toggle", () => ({ ThemeToggle: () => null }));

import { CloudLogin } from "./cloud-login";

const signedOut = () => new Response(null, { status: 401 });
const session = { ownerId: "00000000-0000-4000-8000-000000000001", guest: false };

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
}

beforeEach(() => {
  mocks.action.mockReset();
  mocks.search.delete("auth");
  setOnline(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  setOnline(true);
});

describe("CloudLogin entry", () => {
  it("waits for authorization before showing Google first and guest second", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    render(<CloudLogin />);
    expect(screen.getByRole("status")).toHaveTextContent("Checking your session");
    expect(screen.queryByRole("button", { name: "Sign in with Google" })).toBeNull();

    resolve(signedOut());
    const google = await screen.findByRole("button", { name: "Sign in with Google" });
    const guest = screen.getByRole("button", { name: "Continue as guest" });
    expect(google.compareDocumentPosition(guest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    mocks.action.mockResolvedValue({});
    fireEvent.click(google);
    expect(mocks.action).toHaveBeenCalledExactlyOnceWith("/api/auth/sign-in/social");
    expect(await screen.findByRole("alert")).toHaveTextContent("Google could not start");
    expect(screen.queryByRole("button", { name: "Continue without an account" })).toBeNull();
  });

  it("starts the guest session and lets the protected entry authorize it without a sign-in flash", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(signedOut()));
    mocks.action.mockResolvedValue({});
    render(<CloudLogin />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue as guest" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/today/"));
    expect(mocks.action).toHaveBeenCalledExactlyOnceWith("/api/auth/sign-in/anonymous");
    expect(screen.getByRole("status")).toHaveTextContent("Opening Panam");
    expect(screen.queryByRole("button", { name: "Sign in with Google" })).toBeNull();
  });

  it("opens the protected route for a valid returning session without rendering sign-in controls", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(session)));
    render(<CloudLogin />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/today/"));
    expect(screen.queryByRole("heading", { name: "Welcome to Panam" })).toBeNull();
    expect(mocks.action).not.toHaveBeenCalled();
  });

  it("shows login for an expired response instead of routing back and forth", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...session, expiresAt: 1 })));
    render(<CloudLogin />);
    expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("requires a connection for first launch and resumes the authorization check on reconnect", async () => {
    const fetch = vi.fn().mockResolvedValue(signedOut());
    vi.stubGlobal("fetch", fetch);
    setOnline(false);
    render(<CloudLogin />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connect to the internet to sign in",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Continue as guest" })).toBeNull();

    setOnline(true);
    fireEvent(window, new Event("online"));
    expect(await screen.findByRole("button", { name: "Continue as guest" })).toBeVisible();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("distinguishes session service failure from a failed sign-in attempt", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValue(signedOut());
    vi.stubGlobal("fetch", fetch);
    mocks.action.mockRejectedValue(new Error("Guest sign-in failed."));
    render(<CloudLogin />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The sign-in service is unavailable",
    );
    expect(screen.queryByRole("button", { name: "Continue as guest" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue as guest" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Guest sign-in failed");
    expect(screen.getByRole("button", { name: "Continue as guest" })).toBeEnabled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});

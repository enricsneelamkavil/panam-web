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
  mocks.replace.mockReset();
  mocks.search.delete("auth");
  setOnline(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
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
    expect(await screen.findByRole("alert")).toHaveTextContent("Google could not start");
    expect(mocks.action.mock.calls).toEqual([["/api/auth/sign-out"], ["/api/auth/sign-in/social"]]);
    expect(screen.queryByRole("button", { name: "Continue without an account" })).toBeNull();
  });

  it("verifies a new guest session before letting the protected entry open", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(signedOut())
        .mockResolvedValueOnce(Response.json({ ...session, guest: true })),
    );
    mocks.action.mockResolvedValue({});
    render(<CloudLogin />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue as guest" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/today/"));
    expect(mocks.action.mock.calls).toEqual([
      ["/api/auth/sign-out"],
      ["/api/auth/sign-in/anonymous"],
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Opening Panam");
    expect(screen.queryByRole("button", { name: "Sign in with Google" })).toBeNull();
  });

  it("preserves the lock when guest sign-in returns 204 without a valid session", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(signedOut));
    mocks.action.mockResolvedValue({});
    render(<CloudLogin />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue as guest" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not verify the guest session",
    );
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(localStorage.getItem("panam.cloud.signed-out")).toMatch(/^locked:/);
  });

  it("keeps a temporary recovery guest locked if authentication is interrupted", async () => {
    let finish!: (value: object) => void;
    const fetch = vi.fn().mockImplementation(signedOut);
    vi.stubGlobal("fetch", fetch);
    mocks.action.mockResolvedValueOnce({}).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<CloudLogin />);
    fireEvent.click(await screen.findByRole("button", { name: "Recover a guest account" }));
    fireEvent.change(screen.getByLabelText("Recovery code"), {
      target: { value: "synthetic-code" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Recover account" }));
    await waitFor(() => expect(mocks.action).toHaveBeenCalledTimes(2));
    view.unmount();
    finish({});
    render(<CloudLogin />);
    expect(await screen.findByRole("button", { name: "Recover a guest account" })).toBeVisible();
    expect(fetch).toHaveBeenCalledOnce();
    expect(mocks.action).toHaveBeenCalledTimes(2);
    expect(mocks.replace).not.toHaveBeenCalled();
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

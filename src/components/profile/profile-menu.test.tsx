import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logout: vi.fn(),
  signOutCloudSession: vi.fn(),
  replace: vi.fn(),
  cloudAuthEnabled: false,
  identity: {
    displayName: null as string | null,
    email: null as string | null,
    picture: null as string | null,
    accountType: "Local-only profile",
    isGuest: true,
    cloudAuth: false,
    cloudSessionPresent: false,
    cloudGuest: false,
    googleProfileConnected: false,
  },
}));

vi.mock("@/lib/cloud-session", () => ({
  get cloudAuthEnabled() {
    return mocks.cloudAuthEnabled;
  },
  signOutCloudSession: mocks.signOutCloudSession,
}));

vi.mock("@/state/app-init", () => ({
  useAppInit: () => ({ logout: mocks.logout }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
}));

vi.mock("./use-profile-identity", () => ({
  useProfileIdentity: () => mocks.identity,
}));

import { ProfileMenu } from "./profile-menu";

function baseIdentity() {
  return {
    displayName: null,
    email: null,
    picture: null,
    accountType: "Local-only profile",
    isGuest: true,
    cloudAuth: false,
    cloudSessionPresent: false,
    cloudGuest: false,
    googleProfileConnected: false,
  };
}

function openMenu(triggerName = "Open profile menu") {
  const trigger = screen.getByRole("button", { name: triggerName });
  fireEvent.click(trigger);
  return trigger;
}

beforeEach(() => {
  mocks.cloudAuthEnabled = false;
  Object.assign(mocks.identity, baseIdentity());
  mocks.logout.mockReset();
  mocks.signOutCloudSession.mockReset();
  mocks.replace.mockReset();
});

describe("ProfileMenu", () => {
  it("renders avatar trigger; opens compact dropdown; required destinations + account action", () => {
    render(<ProfileMenu />);
    const trigger = screen.getByRole("button", { name: "Open profile menu" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu", { name: "Profile" })).toBeInTheDocument();

    expect(screen.getByRole("menuitem", { name: "My profile" })).toHaveAttribute(
      "href",
      "/profile",
    );
    expect(screen.getByRole("menuitem", { name: "Connections" })).toHaveAttribute(
      "href",
      "/settings#connections",
    );
    expect(screen.getByRole("menuitem", { name: "Backup & data" })).toHaveAttribute(
      "href",
      "/backup",
    );
    expect(screen.getByRole("menuitem", { name: "Settings" })).toHaveAttribute("href", "/settings");
    expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
  });

  it("shows existing identity; email when available; guest identity; connection options", () => {
    Object.assign(mocks.identity, {
      displayName: "Ada Lovelace",
      email: "ada@example.com",
      picture: "https://example.invalid/ada.png",
      accountType: "Guest account",
      isGuest: true,
      cloudGuest: true,
      cloudAuth: true,
    });
    mocks.cloudAuthEnabled = true;
    render(<ProfileMenu />);
    openMenu("Open profile menu for Ada Lovelace");
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByText("Guest account")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Connect Google" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Guest recovery" })).toBeInTheDocument();
  });

  it("closes on action selected", () => {
    render(<ProfileMenu />);
    openMenu();
    const settings = screen.getByRole("menuitem", { name: "Settings" });
    settings.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(settings);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Escape, outside click and keyboard navigation", async () => {
    render(
      <div>
        <ProfileMenu />
        <button type="button">Outside</button>
      </div>,
    );
    const trigger = screen.getByRole("button", { name: "Open profile menu" });

    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const items = screen.getAllByRole("menuitem");
    await waitFor(() => expect(items[0]).toHaveFocus());
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(items[1]!, { key: "ArrowUp" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0]!, { key: "End" });
    expect(items[items.length - 1]).toHaveFocus();
    fireEvent.keyDown(items[items.length - 1]!, { key: "Home" });
    expect(items[0]).toHaveFocus();

    fireEvent.keyDown(items[0]!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("reuses existing local sign-out; closes on success", async () => {
    mocks.logout.mockResolvedValue({ ok: true, value: undefined });
    render(<ProfileMenu />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login/"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(mocks.signOutCloudSession).not.toHaveBeenCalled();
  });

  it("delegates cloud logout to the session gate without waiting for server sign-out", () => {
    mocks.cloudAuthEnabled = true;
    mocks.signOutCloudSession.mockReturnValue(new Promise(() => {}));
    render(<ProfileMenu />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(mocks.signOutCloudSession).toHaveBeenCalledOnce();
    expect(mocks.logout).not.toHaveBeenCalled();
  });

  it("keeps menu + honest error when sign-out fails; no false signed-out claim", async () => {
    mocks.logout.mockResolvedValue({ ok: false, error: { message: "x" } });
    render(<ProfileMenu />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Could not sign out"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});

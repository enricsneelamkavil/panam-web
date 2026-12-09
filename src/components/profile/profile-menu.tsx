"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { LogOut, UserRound } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cloudAction, cloudAuthEnabled } from "@/lib/cloud-session";
import { useAppInit } from "@/state/app-init";

import { ProfileAvatar } from "./profile-avatar";
import { useProfileIdentity } from "./use-profile-identity";

type MenuAction = { href: string; label: string; icon: typeof UserRound };

const PROFILE_HREF = "/profile/";

const NAVIGATION_ACTIONS: readonly MenuAction[] = [
  { href: PROFILE_HREF, label: "My profile", icon: UserRound },
  { href: "/settings/#connections", label: "Connections", icon: UserRound },
  { href: "/backup/", label: "Backup & data", icon: UserRound },
  { href: "/settings/", label: "Settings", icon: UserRound },
];

const menuItemClass =
  "flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

function MenuIcon({ icon: Icon }: { icon: typeof UserRound }): ReactNode {
  return <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
}

export function ProfileMenu() {
  const identity = useProfileIdentity();
  const app = useAppInit();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  function menuItems(): HTMLElement[] {
    return Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>("a[href], button:not([disabled])") ?? [],
    );
  }

  function dismiss(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }

  // Outside click closes without stealing focus from the clicked target.
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  // Keyboard users start inside the compact menu; focus returns on Escape/actions.
  useEffect(() => {
    if (!open) return;
    menuItems()[0]?.focus();
  }, [open]);

  function focusItem(index: number) {
    const items = menuItems();
    if (items.length === 0) return;
    const wrapped = ((index % items.length) + items.length) % items.length;
    items[wrapped]?.focus();
  }

  function currentItemIndex(): number {
    const items = menuItems();
    return items.indexOf(document.activeElement as HTMLElement);
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(currentItemIndex() + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(currentItemIndex() - 1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      focusItem(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      focusItem(menuItems().length - 1);
    }
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      dismiss(true);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) setOpen(true);
      // Focus placement after opening is handled; arrow inside moves relative.
      window.requestAnimationFrame(() => {
        focusItem(event.key === "ArrowDown" ? 0 : menuItems().length - 1);
      });
    }
  }

  async function signOut() {
    setBusy(true);
    setError("");
    try {
      if (cloudAuthEnabled) {
        await cloudAction("/api/auth/sign-out");
        dismiss(true);
        window.location.replace("/login/");
      } else {
        const result = await app.logout();
        if (!result.ok) throw new Error(result.error.message);
        dismiss(true);
        router.replace("/login/");
      }
    } catch {
      setError("Could not sign out. Your local data was not changed.");
    } finally {
      setBusy(false);
    }
  }

  const heading = identity.displayName ?? (identity.isGuest ? "Guest account" : "Panam user");
  const accountConnectionHref = `${PROFILE_HREF}#account-connection`;
  const showConnectGoogle = identity.isGuest;
  const showGuestRecovery = cloudAuthEnabled && identity.cloudGuest;

  return (
    <div ref={rootRef} className="relative shrink-0" data-slot="profile-menu">
      <button
        ref={triggerRef}
        type="button"
        aria-label={
          identity.displayName
            ? `Open profile menu for ${identity.displayName}`
            : "Open profile menu"
        }
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="profile-menu"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={onTriggerKeyDown}
        className="inline-flex size-9 items-center justify-center rounded-full p-0 transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
      >
        <ProfileAvatar
          name={identity.displayName}
          email={identity.email}
          imageUrl={identity.picture}
        />
      </button>

      {open ? (
        <div
          ref={menuRef}
          id="profile-menu"
          role="menu"
          aria-label="Profile"
          onKeyDown={onMenuKeyDown}
          className="absolute right-0 z-50 mt-2 max-h-[calc(100dvh-5rem)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          <div className="flex items-center gap-3 px-3 py-2">
            <ProfileAvatar
              name={identity.displayName}
              email={identity.email}
              imageUrl={identity.picture}
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{heading}</p>
              {identity.email ? (
                <p className="truncate text-xs text-muted-foreground">{identity.email}</p>
              ) : null}
              <p className="truncate text-xs text-muted-foreground">{identity.accountType}</p>
            </div>
          </div>

          <div className="my-1 h-px bg-border" role="separator" />

          {NAVIGATION_ACTIONS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              role="menuitem"
              className={menuItemClass}
              onClick={() => dismiss(true)}
            >
              <MenuIcon icon={item.icon} />
              <span className="truncate">{item.label}</span>
            </Link>
          ))}

          {identity.isGuest ? (
            <>
              <div className="my-1 h-px bg-border" role="separator" />
              {showConnectGoogle ? (
                <Link
                  href={accountConnectionHref}
                  role="menuitem"
                  className={menuItemClass}
                  onClick={() => dismiss(true)}
                >
                  <MenuIcon icon={UserRound} />
                  Connect Google
                </Link>
              ) : null}
              {showGuestRecovery ? (
                <Link
                  href={accountConnectionHref}
                  role="menuitem"
                  className={menuItemClass}
                  onClick={() => dismiss(true)}
                >
                  <MenuIcon icon={UserRound} />
                  Guest recovery
                </Link>
              ) : null}
            </>
          ) : null}

          <div className="my-1 h-px bg-border" role="separator" />

          <button
            type="button"
            role="menuitem"
            className={`${menuItemClass} text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive`}
            disabled={busy}
            onClick={() => void signOut()}
          >
            <LogOut className="size-4 shrink-0" aria-hidden="true" />
            {busy ? "Signing out…" : "Sign out"}
          </button>

          {error ? (
            <p role="alert" className="px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

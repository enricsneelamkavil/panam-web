"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useLockStore } from "@/state/use-lock-store";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";
import {
  clearAppLockPassphrase,
  hasAppLockPassphrase,
  registerWebAuthn,
  setAppLockPassphrase,
  unlockWithPassphrase,
  unlockWithWebAuthn,
  webAuthnSupported,
} from "@/integrations/app-lock";

export function AppLockController() {
  const app = useAppInit();
  const ctx = useRepoContext();
  const lock = useLockStore((s) => s.lock);
  const appLockReady = useLockStore((s) => s.appLockReady);
  const setAppLockReady = useLockStore((s) => s.setAppLockReady);
  const enabled =
    app.status === "ready" &&
    app.onboardingCompleted &&
    !app.restoring &&
    !!app.settings?.biometricLockEnabled &&
    appLockReady;
  const minutes = app.settings?.autoLockMinutes ?? 5;
  useEffect(() => {
    if (!ctx || app.status !== "ready" || !app.settings?.biometricLockEnabled) return;
    let cancelled = false;
    void hasAppLockPassphrase(ctx)
      .then((value) => {
        if (!cancelled) setAppLockReady(value);
      })
      .catch(() => {
        if (!cancelled) setAppLockReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ctx, app.status, app.settings?.biometricLockEnabled, setAppLockReady]);
  useEffect(() => {
    if (!enabled) return;
    let lastActivity = Date.now();
    const idle = () => {
      if (Date.now() - lastActivity >= minutes * 60_000) lock();
    };
    const activity = () => {
      lastActivity = Date.now();
    };
    const hidden = () => {
      if (document.visibilityState === "hidden" || document.hidden) lock();
    };
    const blur = () => lock();
    if (minutes !== 0) {
      document.addEventListener("visibilitychange", hidden);
      window.addEventListener("blur", blur);
      for (const event of ["pointerdown", "keydown", "touchstart", "mousemove"])
        window.addEventListener(event, activity, { passive: true });
    }
    document.addEventListener("visibilitychange", hidden);
    const timer = minutes === 0 ? undefined : window.setInterval(idle, 1000);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", blur);
      for (const event of ["pointerdown", "keydown", "touchstart", "mousemove"])
        window.removeEventListener(event, activity);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [enabled, minutes, lock]);

  return null;
}

export function appLockActive(
  app: ReturnType<typeof useAppInit>,
  locked: boolean,
  appLockReady = true,
): boolean {
  return (
    app.status === "ready" &&
    app.onboardingCompleted &&
    !app.restoring &&
    !!app.settings?.biometricLockEnabled &&
    appLockReady &&
    locked
  );
}

export function AppLockOverlay({ children }: { children: ReactNode }) {
  const app = useAppInit();
  const ctx = useRepoContext();
  const locked = useLockStore((s) => s.locked);
  const unlock = useLockStore((s) => s.unlock);
  const appLockReady = useLockStore((s) => s.appLockReady);
  const active = appLockActive(app, locked, appLockReady);
  const [message, setMessage] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [hasPass, setHasPass] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [webAuthnUnlocking, setWebAuthnUnlocking] = useState(false);
  const passphraseRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!active || !ctx) return;
    void hasAppLockPassphrase(ctx)
      .then(setHasPass)
      .catch(() => setHasPass(false));
  }, [active, ctx]);
  async function webAuthn() {
    if (webAuthnUnlocking) return;
    setWebAuthnUnlocking(true);
    try {
      await unlockWithWebAuthn();
      unlock();
      setMessage(null);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Authentication failed.");
      requestAnimationFrame(() => passphraseRef.current?.focus());
    } finally {
      setWebAuthnUnlocking(false);
    }
  }
  async function passphraseUnlock() {
    if (!ctx || unlocking) return;
    setUnlocking(true);
    try {
      await unlockWithPassphrase(ctx, passphrase);
      unlock();
      setPassphrase("");
      setMessage(null);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Authentication failed.");
      requestAnimationFrame(() => passphraseRef.current?.focus());
    } finally {
      setUnlocking(false);
    }
  }
  return (
    <>
      <div
        className={active ? "pointer-events-none blur-sm select-none" : "contents"}
        inert={active || undefined}
        aria-hidden={active || undefined}
      >
        {children}
      </div>
      {active ? (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-background/95 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lock-title"
        >
          <section className="w-full space-y-3 rounded-lg border bg-card p-7">
            <h1 id="lock-title" className="text-xl font-semibold">
              Panam is locked
            </h1>
            <p className="text-sm text-muted-foreground">Unlock to return to your workspace.</p>
            <Button
              disabled={!webAuthnSupported() || webAuthnUnlocking}
              onClick={() => void webAuthn()}
            >
              {webAuthnUnlocking ? "Waiting for device…" : "Unlock with platform authenticator"}
            </Button>
            <input
              className="w-full rounded border px-2 py-1 text-sm"
              ref={passphraseRef}
              type="password"
              autoComplete="current-password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && hasPass && passphrase && !unlocking)
                  void passphraseUnlock();
              }}
              placeholder="Local passphrase"
              aria-label="App lock passphrase"
            />
            <Button
              variant="outline"
              disabled={!ctx || !hasPass || !passphrase || unlocking}
              onClick={() => void passphraseUnlock()}
            >
              {unlocking ? "Unlocking…" : "Unlock with passphrase"}
            </Button>
            {!webAuthnSupported() && !hasPass ? (
              <p className="text-xs">
                WebAuthn unavailable + no passphrase; enable app lock only after registering a
                passphrase/authenticator in Settings.
              </p>
            ) : null}
            {message ? (
              <p role="alert" className="text-sm">
                {message}
              </p>
            ) : null}
          </section>
        </div>
      ) : null}
    </>
  );
}

export function AppLockSettings() {
  const ctx = useRepoContext();
  const [passphrase, setPassphrase] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [savingPass, setSavingPass] = useState(false);
  const [registering, setRegistering] = useState(false);
  async function setPass() {
    if (!ctx || savingPass) return;
    setSavingPass(true);
    setMessage(null);
    try {
      await setAppLockPassphrase(ctx, passphrase);
      setPassphrase("");
      useLockStore.getState().setAppLockReady(true);
      setMessage("Passphrase saved on this device.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setSavingPass(false);
    }
  }
  async function register() {
    if (registering) return;
    setRegistering(true);
    try {
      await registerWebAuthn();
      setMessage("WebAuthn platform authenticator registered; ready to use on this device.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not register.");
    } finally {
      setRegistering(false);
    }
  }
  async function clearPass() {
    if (!ctx) return;
    try {
      await clearAppLockPassphrase(ctx);
    } catch {
      setMessage("Could not remove the passphrase.");
      return;
    }
    useLockStore.getState().setAppLockReady(false);
    setMessage("Passphrase removed. Your financial records are unchanged.");
  }
  return (
    <section className="flex flex-wrap items-center gap-3 border-t pt-4 text-sm">
      <h2 className="w-full font-semibold">Unlock methods</h2>
      <p className="text-xs">
        Set up a local passphrase before enabling the lock. You can also register a supported device
        authenticator.
      </p>
      <Button
        size="sm"
        variant="outline"
        disabled={!webAuthnSupported() || !ctx}
        onClick={() => void register()}
      >
        {registering ? "Waiting for device…" : "Register platform authenticator"}
      </Button>
      <input
        className="my-2 w-full rounded border px-2 py-1"
        type="password"
        value={passphrase}
        onChange={(e) => setPassphrase(e.target.value)}
        aria-label="New local passphrase"
        placeholder="New local passphrase"
        autoComplete="new-password"
      />
      <Button
        size="sm"
        variant="outline"
        disabled={!ctx || savingPass || passphrase.length < 6}
        onClick={() => void setPass()}
      >
        {savingPass ? "Saving…" : "Save encrypted passphrase"}
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive"
        disabled={!ctx}
        onClick={() => void clearPass()}
      >
        Remove passphrase
      </Button>
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}

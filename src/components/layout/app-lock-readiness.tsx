"use client";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import {
  appLockGrantMatches,
  enrollLocalAppLock,
  manageAppLockDevice,
  setLocalAppLockEnabled,
  supportsAppLockDevice,
  supportsAppLockRecovery,
  verifyAppLockDevice,
  verifyLocalAppLock,
  withAppLockDatabase,
  type AppLockGrant,
  type AppLockDeviceAccess,
  type AppLockReadiness,
  type AppLockScope,
} from "@/data/repositories/app-lock";
import type { RepoContext } from "@/data/repositories/run";
import { deviceAuthenticationSupported } from "@/integrations/device-authentication";
import {
  cloudSessionInvalidEvent,
  cloudSignOutEvent,
  verifyCloudDeviceSession,
  type CloudSession,
} from "@/lib/cloud-session";
import { useAppLockReadiness } from "@/state/use-app-lock-readiness";
import { AppLockRecovery } from "./app-lock-recovery";

type GateProps = {
  scope: AppLockScope;
  ctx?: RepoContext;
  minutes?: number;
  checkAccess?: () => void;
  recoveryOwner?: string | undefined;
  deviceSession?: CloudSession | undefined;
  allowOfflineDevice?: boolean;
  blockedActions?: ReactNode;
  children: (grant: AppLockGrant | null) => ReactNode;
};

type SettingsContext = {
  readiness: AppLockReadiness;
  enroll: (passphrase: string) => Promise<void>;
  setEnabled: (enabled: boolean, passphrase: string | null) => Promise<void>;
  manageDevice?: (passphrase: string, action: "register" | "remove") => Promise<void>;
  recoveryEligible: boolean;
};

const LocalProtectionContext = createContext<SettingsContext | null>(null);
const activityEvents = ["pointerdown", "keydown", "touchstart", "mousemove"];
export const appLockIdleMinutes = [0, 1, 5, 15, 30] as const;

export function AppLockReadinessGate(props: GateProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <ProtectionCheck
      key={JSON.stringify([
        props.scope.databaseName,
        props.scope.ownerId,
        props.deviceSession?.expiresAt,
        props.deviceSession?.guest,
        props.recoveryOwner,
        attempt,
      ])}
      {...props}
      retry={() => setAttempt((value) => value + 1)}
    />
  );
}

function ProtectionCheck({
  scope,
  ctx,
  minutes: requestedMinutes = 5,
  checkAccess,
  recoveryOwner,
  deviceSession,
  allowOfflineDevice = false,
  blockedActions,
  children,
  retry,
}: GateProps & { retry: () => void }) {
  const minutes = appLockIdleMinutes.find((value) => value === requestedMinutes) ?? 5;
  const { readiness, recoveryCandidate } = useAppLockReadiness(scope, ctx);
  const [grant, setGrant] = useState<AppLockGrant | null>(null);
  const lifetime = useRef<AbortController>(null);
  const deviceOperation = useRef<AbortController>(null);
  const epoch = useRef(0);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  const configured = readiness.status === "configured";
  useEffect(() => {
    if (!configured) return;
    let lastActivity = Date.now();
    const lock = () => {
      epoch.current += 1;
      deviceOperation.current?.abort();
      setGrant(null);
    };
    const hidden = () => {
      if (document.hidden) lock();
    };
    const activity = () => {
      lastActivity = Date.now();
    };
    const blur = () => {
      // Native device prompts may take focus while this document stays visible.
      if (!deviceOperation.current) lock();
    };
    document.addEventListener("visibilitychange", hidden);
    if (minutes !== 0) {
      window.addEventListener("blur", blur);
      for (const event of activityEvents)
        window.addEventListener(event, activity, { passive: true });
    }
    const timer =
      minutes === 0
        ? undefined
        : window.setInterval(() => {
            if (Date.now() - lastActivity >= minutes * 60_000) lock();
          }, 1000);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", blur);
      for (const event of activityEvents) window.removeEventListener(event, activity);
      window.clearInterval(timer);
    };
  }, [configured, minutes]);

  async function run<T>(
    action: (repo: RepoContext, check: () => void, signal: AbortSignal) => Promise<T>,
  ) {
    const current = lifetime.current;
    const startEpoch = epoch.current;
    const check = () => {
      if (!current || current.signal.aborted || startEpoch !== epoch.current)
        throw new Error("The workspace is locked. Try again.");
      checkAccess?.();
    };
    if (!current) throw new Error("The workspace is locked. Try again.");
    check();
    const result = ctx
      ? await action(ctx, check, current.signal)
      : await withAppLockDatabase(scope.databaseName, (repo) =>
          action(repo, check, current.signal),
        );
    check();
    return result;
  }

  const canManageDevice =
    supportsAppLockDevice(scope) &&
    (scope.ownerId === null || deviceSession?.ownerId === scope.ownerId);
  const recoveryEligible = recoveryOwner !== undefined && recoveryOwner === scope.ownerId;

  async function runDevice<T>(
    action: (repo: RepoContext, access: AppLockDeviceAccess) => Promise<T>,
  ) {
    if (!canManageDevice || deviceOperation.current)
      throw new Error("Verify your workspace before using device authentication.");
    const operation = new AbortController();
    deviceOperation.current = operation;
    const abort = () => operation.abort(new Error("Device authentication was interrupted."));
    const timeout = window.setTimeout(abort, 70_000);
    const storage = (event: StorageEvent) => {
      if (event.key === cloudSignOutEvent) abort();
    };
    window.addEventListener("pagehide", abort);
    window.addEventListener(cloudSessionInvalidEvent, abort);
    window.addEventListener("storage", storage);
    try {
      const result = await run(async (repo, check, gateSignal) => {
        gateSignal.addEventListener("abort", abort);
        try {
          return await action(repo, {
            signal: operation.signal,
            check() {
              operation.signal.throwIfAborted();
              check();
            },
            async verifySession() {
              if (deviceSession)
                await verifyCloudDeviceSession(deviceSession, allowOfflineDevice, operation.signal);
              operation.signal.throwIfAborted();
              check();
            },
          });
        } finally {
          gateSignal.removeEventListener("abort", abort);
        }
      });
      operation.signal.throwIfAborted();
      return result;
    } finally {
      window.clearTimeout(timeout);
      window.removeEventListener("pagehide", abort);
      window.removeEventListener(cloudSessionInvalidEvent, abort);
      window.removeEventListener("storage", storage);
      deviceOperation.current = null;
    }
  }

  const match = appLockGrantMatches(grant, readiness);
  if (readiness.status === "unconfigured" || match) {
    return (
      <LocalProtectionContext.Provider
        value={{
          readiness,
          recoveryEligible,
          enroll: (passphrase) =>
            run((repo, check) => enrollLocalAppLock(repo, scope, passphrase, check)),
          setEnabled: (enabled, passphrase) =>
            run((repo, check) => setLocalAppLockEnabled(repo, scope, enabled, passphrase, check)),
          ...(canManageDevice
            ? {
                manageDevice: (passphrase, action) =>
                  runDevice((repo, access) =>
                    manageAppLockDevice(repo, scope, passphrase, action, access),
                  ),
              }
            : {}),
        }}
      >
        {children(match ? grant : null)}
      </LocalProtectionContext.Provider>
    );
  }

  const prompt =
    readiness.status === "checking" ? (
      <p role="status">Checking local protection…</p>
    ) : readiness.status === "configured" ? (
      <PassphrasePrompt
        legacy={readiness.revision === null}
        canRecover={recoveryEligible && recoveryCandidate}
        unlock={async (passphrase) => {
          const next = await run((repo, check) =>
            verifyLocalAppLock(repo, scope, passphrase, check),
          );
          setGrant(next);
        }}
        unlockDevice={
          canManageDevice && readiness.deviceRevision && deviceAuthenticationSupported()
            ? async () => {
                const next = await runDevice((repo, access) =>
                  verifyAppLockDevice(repo, scope, access),
                );
                setGrant(next);
              }
            : undefined
        }
      />
    ) : (
      <>
        <h1 className="text-xl font-semibold">Workspace is locked</h1>
        <p role="alert">{blockedMessage(readiness)}</p>
        {readiness.status === "failure" && (
          <div>
            <Button onClick={retry}>Try again</Button>
          </div>
        )}
      </>
    );

  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-lg content-center gap-4 px-6 py-8">
      {recoveryEligible && recoveryCandidate && supportsAppLockRecovery(scope) ? (
        <AppLockRecovery
          scope={scope}
          run={run}
          lock={() => {
            epoch.current += 1;
            deviceOperation.current?.abort();
            setGrant(null);
          }}
        >
          {prompt}
        </AppLockRecovery>
      ) : (
        prompt
      )}
      {blockedActions}
    </main>
  );
}

function blockedMessage(
  readiness: Extract<
    AppLockReadiness,
    { status: "ambiguous" | "damaged" | "key-unavailable" | "failure" }
  >,
) {
  switch (readiness.status) {
    case "ambiguous":
      return readiness.cause === "unmarked"
        ? "Panam cannot verify whether this workspace was protected. Legacy device authentication cannot unlock it. Keep this browser profile and its data."
        : "The saved enrollment contains conflicting information. Keep this browser profile and its data.";
    case "damaged":
      return readiness.cause === "missing-credential"
        ? "The enrolled passphrase record is missing. Keep this browser profile and its data."
        : "The saved passphrase record is damaged. Keep this browser profile and its data.";
    case "key-unavailable":
      return readiness.cause === "missing"
        ? "The encryption key is missing. Panam kept the encrypted records. Keep this browser profile and its data."
        : "The stored encryption key is invalid. Panam kept it and the encrypted records. Keep this browser profile and its data.";
    case "failure":
      return readiness.cause === "storage"
        ? "Panam could not read local storage. Check that this browser allows site storage, then try again."
        : "Panam could not use browser encryption. Open Panam in a secure browser context, then try again.";
  }
}

function PassphrasePrompt({
  legacy,
  canRecover,
  unlock,
  unlockDevice,
}: {
  legacy: boolean;
  canRecover: boolean;
  unlock: (passphrase: string) => Promise<void>;
  unlockDevice: (() => Promise<void>) | undefined;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [pending, setPending] = useState<"passphrase" | "device" | null>(null);
  const [message, setMessage] = useState("");

  async function attempt(method: "passphrase" | "device", action: () => Promise<void>) {
    if (pending) return;
    setPending(method);
    setMessage("");
    try {
      await action();
      setPassphrase("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not unlock.");
    } finally {
      setPending(null);
    }
  }

  return (
    <form
      className="space-y-3 rounded-lg border bg-card p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (passphrase) void attempt("passphrase", () => unlock(passphrase));
      }}
    >
      <h1 className="text-xl font-semibold">Panam is locked</h1>
      {legacy && (
        <p className="text-sm text-muted-foreground">
          Use your existing passphrase. If you previously used device authentication, set it up
          again in Settings after unlocking.
        </p>
      )}
      {unlockDevice && (
        <Button
          type="button"
          variant="outline"
          disabled={!!pending}
          onClick={() => void attempt("device", unlockDevice)}
        >
          {pending === "device" ? "Waiting for device…" : "Unlock with device authentication"}
        </Button>
      )}
      <input
        className="w-full rounded border px-2 py-1 text-sm"
        type="password"
        autoComplete="current-password"
        value={passphrase}
        onChange={(event) => setPassphrase(event.target.value)}
        aria-label="App lock passphrase"
        placeholder="Local passphrase"
      />
      <Button disabled={!!pending || !passphrase}>
        {pending === "passphrase" ? "Unlocking…" : "Unlock with passphrase"}
      </Button>
      {message && <p role="alert">{message}</p>}
      {!canRecover && (
        <p className="text-sm text-muted-foreground">
          Forgotten-passphrase recovery is unavailable for this enrollment.
        </p>
      )}
    </form>
  );
}

export function LocalAppLockSettings({ preferred }: { preferred: boolean }) {
  const protection = useContext(LocalProtectionContext);
  const [passphrase, setPassphrase] = useState("");
  const [confirmingDisable, setConfirmingDisable] = useState(false);
  const [disablePassphrase, setDisablePassphrase] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  if (!protection) return null;
  const { readiness, manageDevice, recoveryEligible } = protection;
  const enabled = readiness.status === "configured";
  const canEnroll = readiness.status === "unconfigured" && !readiness.disabled;

  async function change(action: () => Promise<void>) {
    setPending(true);
    setMessage("");
    try {
      await action();
      setPassphrase("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update local protection.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="flex flex-wrap items-center gap-3 border-t pt-4 text-sm">
      <h2 className="w-full font-semibold">Application lock on this device</h2>
      {preferred !== enabled && (
        <p className="w-full text-muted-foreground">
          {preferred
            ? "Your workspace prefers app lock. Enable it here to protect this device."
            : "Your workspace prefers app lock off. This device remains protected until you confirm."}
        </p>
      )}
      {canEnroll ? (
        <>
          <p className="w-full text-muted-foreground">
            {recoveryEligible
              ? "Keep your passphrase somewhere safe. Google recovery requires a verified enrollment and the existing encryption key."
              : "Keep your passphrase somewhere safe. Forgotten-passphrase recovery is unavailable for this workspace, including local-only, guest, and guest-linked accounts."}
          </p>
          <input
            className="w-full rounded border px-2 py-1"
            type="password"
            autoComplete="new-password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            aria-label="New local passphrase"
            placeholder="New local passphrase"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={pending || passphrase.length < 6}
            onClick={() => void change(() => protection.enroll(passphrase))}
          >
            Set passphrase and enable lock
          </Button>
        </>
      ) : enabled && confirmingDisable ? (
        <form
          className="flex w-full flex-wrap items-center gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && disablePassphrase)
              void change(async () => {
                try {
                  await protection.setEnabled(false, disablePassphrase);
                  setConfirmingDisable(false);
                } finally {
                  setDisablePassphrase("");
                }
              });
          }}
        >
          <input
            className="w-full rounded border px-2 py-1"
            type="password"
            autoComplete="current-password"
            aria-label="Passphrase to disable app lock"
            value={disablePassphrase}
            onChange={(event) => setDisablePassphrase(event.target.value)}
          />
          <Button size="sm" disabled={pending || !disablePassphrase}>
            Confirm disable on this device
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setDisablePassphrase("");
              setConfirmingDisable(false);
              setMessage("");
            }}
          >
            Cancel
          </Button>
        </form>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            if (enabled) setConfirmingDisable(true);
            else void change(() => protection.setEnabled(true, null));
          }}
        >
          {enabled ? "Disable local application lock" : "Enable local application lock"}
        </Button>
      )}
      {manageDevice && readiness.status === "configured" && (
        <div className="flex w-full flex-wrap items-center gap-3">
          <input
            className="w-full rounded border px-2 py-1"
            type="password"
            autoComplete="current-password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            aria-label="Current passphrase for device authentication"
            placeholder="Current local passphrase"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={pending || !passphrase || !deviceAuthenticationSupported()}
            onClick={() => void change(() => manageDevice(passphrase, "register"))}
          >
            {readiness.hasDeviceEnrollment
              ? "Replace device authentication"
              : "Set up device authentication"}
          </Button>
          {readiness.hasDeviceEnrollment && (
            <Button
              size="sm"
              variant="outline"
              disabled={pending || !passphrase}
              onClick={() => void change(() => manageDevice(passphrase, "remove"))}
            >
              Remove device authentication
            </Button>
          )}
        </div>
      )}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}

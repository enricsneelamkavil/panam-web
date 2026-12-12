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
  setLocalAppLockEnabled,
  supportsAppLockRecovery,
  verifyLocalAppLock,
  withAppLockDatabase,
  type AppLockGrant,
  type AppLockReadiness,
  type AppLockScope,
} from "@/data/repositories/app-lock";
import type { RepoContext } from "@/data/repositories/run";
import { useAppLockReadiness } from "@/state/use-app-lock-readiness";
import { AppLockRecovery } from "./app-lock-recovery";

type GateProps = {
  scope: AppLockScope;
  ctx?: RepoContext;
  minutes?: number;
  checkAccess?: () => void;
  recoveryOwner?: string | undefined;
  blockedActions?: ReactNode;
  children: (grant: AppLockGrant | null) => ReactNode;
};

type SettingsContext = {
  readiness: AppLockReadiness;
  enroll: (passphrase: string) => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
};

const LocalProtectionContext = createContext<SettingsContext | null>(null);
const activityEvents = ["pointerdown", "keydown", "touchstart", "mousemove"];

export function AppLockReadinessGate(props: GateProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <ProtectionCheck
      key={JSON.stringify([props.scope.databaseName, props.scope.ownerId, attempt])}
      {...props}
      retry={() => setAttempt((value) => value + 1)}
    />
  );
}

function ProtectionCheck({
  scope,
  ctx,
  minutes = 5,
  checkAccess,
  recoveryOwner,
  blockedActions,
  children,
  retry,
}: GateProps & { retry: () => void }) {
  const readiness = useAppLockReadiness(scope, ctx);
  const [grant, setGrant] = useState<AppLockGrant | null>(null);
  const lifetime = useRef<AbortController>(null);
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
      setGrant(null);
    };
    const hidden = () => {
      if (document.hidden) lock();
    };
    const activity = () => {
      lastActivity = Date.now();
    };
    document.addEventListener("visibilitychange", hidden);
    if (minutes !== 0) {
      window.addEventListener("blur", lock);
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
      window.removeEventListener("blur", lock);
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

  const match = appLockGrantMatches(grant, readiness);
  if (readiness.status === "unconfigured" || match) {
    return (
      <LocalProtectionContext.Provider
        value={{
          readiness,
          enroll: (passphrase) =>
            run((repo, check) => enrollLocalAppLock(repo, scope, passphrase, check)),
          setEnabled: (enabled) =>
            run((repo, check) => setLocalAppLockEnabled(repo, scope, enabled, grant, check)),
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
        unlock={async (passphrase) => {
          const next = await run((repo, check) =>
            verifyLocalAppLock(repo, scope, passphrase, check),
          );
          setGrant(next);
        }}
      />
    ) : (
      <>
        <h1 className="text-xl font-semibold">Workspace is locked</h1>
        <p role="alert">
          {readiness.status === "damaged"
            ? "This workspace’s local protection is damaged."
            : readiness.status === "ambiguous"
              ? "This workspace’s previous local enrollment could not be verified."
              : readiness.cause === "storage"
                ? "Local protection could not be checked because storage is unavailable."
                : "Local protection could not be checked because encryption is unavailable."}
        </p>
        <div>
          <Button onClick={retry}>Try again</Button>
        </div>
      </>
    );

  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-lg content-center gap-4 px-6 py-8">
      {recoveryOwner === scope.ownerId &&
      supportsAppLockRecovery(scope) &&
      (readiness.status === "configured" || readiness.status === "damaged") ? (
        <AppLockRecovery
          scope={scope}
          run={run}
          lock={() => {
            epoch.current += 1;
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

function PassphrasePrompt({ unlock }: { unlock: (passphrase: string) => Promise<void> }) {
  const [passphrase, setPassphrase] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form
      className="space-y-3 rounded-lg border bg-card p-7"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending || !passphrase) return;
        setPending(true);
        setMessage("");
        try {
          await unlock(passphrase);
          setPassphrase("");
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "Could not unlock.");
        } finally {
          setPending(false);
        }
      }}
    >
      <h1 className="text-xl font-semibold">Panam is locked</h1>
      <input
        className="w-full rounded border px-2 py-1 text-sm"
        type="password"
        autoComplete="current-password"
        value={passphrase}
        onChange={(event) => setPassphrase(event.target.value)}
        aria-label="App lock passphrase"
        placeholder="Local passphrase"
      />
      <Button disabled={pending || !passphrase}>
        {pending ? "Unlocking…" : "Unlock with passphrase"}
      </Button>
      {message && <p role="alert">{message}</p>}
    </form>
  );
}

export function LocalAppLockSettings() {
  const protection = useContext(LocalProtectionContext);
  const [passphrase, setPassphrase] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  if (!protection) return null;
  const { readiness } = protection;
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
      {canEnroll ? (
        <>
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
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => void change(() => protection.setEnabled(!enabled))}
        >
          {enabled ? "Disable local application lock" : "Enable local application lock"}
        </Button>
      )}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}

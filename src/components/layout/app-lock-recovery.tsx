"use client";

import { useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { sha256 } from "@/data/cloud/migration";
import {
  readAppLockRecoverySnapshot,
  recoverLocalAppLock,
  type AppLockScope,
} from "@/data/repositories/app-lock";
import type { RepoContext } from "@/data/repositories/run";
import {
  appLockRecoveryRequest,
  clearAppLockRecovery,
  readAppLockRecovery,
  saveAppLockRecovery,
} from "@/lib/app-lock-recovery";
import { cloudSessionInvalidEvent, cloudSignOutEvent } from "@/lib/cloud-session";

type RecoveryAction<T> = (ctx: RepoContext, check: () => void, signal: AbortSignal) => Promise<T>;

export function AppLockRecovery({
  scope,
  run,
  lock,
  children,
}: {
  scope: AppLockScope & { ownerId: string };
  run: <T>(action: RecoveryAction<T>) => Promise<T>;
  lock: () => void;
  children: ReactNode;
}) {
  const [returned] = useState(() => {
    const attempt = readAppLockRecovery();
    return attempt?.ownerId === scope.ownerId && attempt.databaseName === scope.databaseName
      ? new URLSearchParams(location.search).get("app-lock-recovery")
      : null;
  });
  const [attempt, setAttempt] = useState(() =>
    returned === "verified" ? readAppLockRecovery() : null,
  );
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const [passphrase, setPassphrase] = useState("");
  const [message, setMessage] = useState(
    returned === "failed" ? "Google verification failed. Start recovery again." : "",
  );

  async function execute<T>(action: RecoveryAction<T>) {
    if (running.current) return;
    running.current = true;
    lock();
    setPending(true);
    setMessage("");
    try {
      return await run(async (ctx, check, lifetime) => {
        const controller = new AbortController();
        const abort = () => controller.abort(new Error("Recovery was interrupted. Start again."));
        const onStorage = (event: StorageEvent) => {
          if (event.key === cloudSignOutEvent) abort();
        };
        const events = ["offline", "pagehide", cloudSessionInvalidEvent];
        const timer = window.setTimeout(abort, 10_000);
        for (const event of events) window.addEventListener(event, abort);
        window.addEventListener("storage", onStorage);
        lifetime.addEventListener("abort", abort);
        try {
          return await action(ctx, check, controller.signal);
        } finally {
          clearTimeout(timer);
          for (const event of events) window.removeEventListener(event, abort);
          window.removeEventListener("storage", onStorage);
          lifetime.removeEventListener("abort", abort);
        }
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Recovery failed. Start again.");
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  async function start() {
    await execute(async (ctx, check, signal) => {
      clearAppLockRecovery();
      const next = {
        ...scope,
        snapshot: await readAppLockRecoverySnapshot(ctx, scope),
        nonce: await sha256(crypto.getRandomValues(new Uint8Array(32))),
      };
      check();
      const url = await appLockRecoveryRequest("start", next, signal);
      signal.throwIfAborted();
      check();
      if (!url) throw new Error("Google verification could not be started.");
      saveAppLockRecovery(next);
      location.assign(url);
    });
  }

  function cancel() {
    clearAppLockRecovery();
    setAttempt(null);
    setPassphrase("");
  }

  async function replace() {
    if (!attempt || running.current) return;
    await execute(async (ctx, check, signal) => {
      try {
        await recoverLocalAppLock(ctx, scope, attempt, passphrase, { check, signal });
        setMessage("Passphrase replaced. Unlock with the new passphrase.");
      } finally {
        cancel();
      }
    });
  }

  return (
    <>
      {attempt ? (
        <form
          className="space-y-3 rounded-lg border bg-card p-7"
          onSubmit={(event) => {
            event.preventDefault();
            if (passphrase.length >= 6) void replace();
          }}
        >
          <h1 className="text-xl font-semibold">Replace app lock passphrase</h1>
          <input
            className="w-full rounded border px-2 py-1 text-sm"
            type="password"
            autoComplete="new-password"
            aria-label="New recovery passphrase"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
          />
          <Button disabled={pending || passphrase.length < 6}>Save new passphrase</Button>
          <Button type="button" variant="ghost" disabled={pending} onClick={cancel}>
            Cancel recovery
          </Button>
        </form>
      ) : (
        <>
          {!pending && children}
          <div>
            <Button variant="outline" disabled={pending} onClick={() => void start()}>
              {pending ? "Opening Google…" : "Recover app lock with Google"}
            </Button>
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}

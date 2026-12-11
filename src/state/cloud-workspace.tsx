"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import {
  bootstrapEmptyWorkspace,
  cloudWorkspaceName,
  downloadAndHydrateWorkspace,
  hasDownloadedWorkspace,
  localWorkspaceIsEmpty,
  selectHydratedWorkspace,
  verifyWorkspaceSession,
  WorkspaceSessionChanged,
} from "@/data/repositories/cloud-workspace";
import {
  legacyWorkspaceOwner,
  downloadedWorkspaceSelection,
} from "@/data/repositories/local-workspace";
import {
  cloudAuthEnabled,
  cloudSessionInvalidEvent,
  cloudSignOutEvent,
  readCloudAuthorization,
  rememberCloudSession,
  type CloudSession,
} from "@/lib/cloud-session";
import { AppInitProvider, useAppInit } from "@/state/app-init";

export { cloudSessionInvalidEvent } from "@/lib/cloud-session";

const CloudSessionContext = createContext<CloudSession | null>(null);
export const useCloudSession = () => useContext(CloudSessionContext);

export function LocalAppProvider({ children }: { children: ReactNode }) {
  return cloudAuthEnabled ? children : <AppInitProvider>{children}</AppInitProvider>;
}

type Workspace = { session: CloudSession; databaseName: string | null };
type GateState =
  | { status: "checking" | "preparing" | "sign-in" }
  | { status: "error"; message: string }
  | { status: "authorized"; workspace: Workspace };

const offlineAccessMessage = "Connect to the internet to verify your session.";

function WorkspaceReady({ children }: { children: ReactNode }) {
  const { status, errorMessage, reload } = useAppInit();
  if (status === "ready") return children;
  return (
    <main className="grid min-h-dvh content-center gap-4 px-6">
      {status === "loading" ? (
        <p role="status">Opening your workspace…</p>
      ) : (
        <>
          <h1 className="text-xl font-semibold">Could not open your workspace</h1>
          <p role="alert">{errorMessage ?? "Local storage could not be opened."}</p>
          <Button onClick={reload}>Try again</Button>
        </>
      )}
    </main>
  );
}

function CloudWorkspace({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [gate, setGate] = useState<GateState>({ status: "checking" });
  const [attempt, setAttempt] = useState(0);
  const [claiming, setClaiming] = useState(false);

  const authorization = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    let active = false;
    let revalidate = false;
    let expiry: number | undefined;
    let openedOwner: string | undefined;

    function requireSignIn() {
      rememberCloudSession(null);
      setGate({ status: "sign-in" });
      router.replace("/login/");
    }

    function denyOfflineAccess() {
      setGate({ status: "error", message: offlineAccessMessage });
    }

    async function validate() {
      if (cancelled || active) return;
      active = true;
      authorization.current?.abort();
      const controller = new AbortController();
      authorization.current = controller;
      const { signal } = controller;
      let session: CloudSession | null = null;
      const check = () => {
        signal.throwIfAborted();
        if (session?.expiresAt !== undefined && session.expiresAt <= Date.now())
          throw new WorkspaceSessionChanged(true);
      };
      const access = { signal, check };

      try {
        const result = await readCloudAuthorization(signal);
        session = result.session;
        check();
        if (result.status === "signed-out") {
          requireSignIn();
          return;
        }
        if (!session) {
          denyOfflineAccess();
          return;
        }

        const checked = result.status === "online";
        const { ownerId, expiresAt } = session;
        if (openedOwner !== ownerId) setGate({ status: "preparing" });
        window.clearTimeout(expiry);
        if (expiresAt !== undefined) {
          expiry = window.setTimeout(
            invalidate,
            Math.min(2_147_483_647, Math.max(0, expiresAt - Date.now())),
          );
        }

        const [owner, selection] = await Promise.all([
          legacyWorkspaceOwner(),
          downloadedWorkspaceSelection(ownerId),
        ]);
        check();
        const installed = selection !== false && (await hasDownloadedWorkspace(ownerId));
        check();
        let useCloud = selection === true && installed;
        const localName = owner === ownerId ? "panam" : owner ? `panam-owner-${ownerId}` : null;

        if (!checked && !useCloud) {
          rememberCloudSession(null);
          denyOfflineAccess();
          return;
        }

        if (checked && !useCloud && selection !== false) {
          const candidate = { name: localName ?? "panam", legacyOwner: owner, selection };
          const empty = await localWorkspaceIsEmpty(candidate.name);
          check();
          if (empty) {
            setGate({ status: "preparing" });
            let cloudReady = installed;
            if (!installed) {
              const result = await downloadAndHydrateWorkspace(ownerId, access, candidate);
              check();
              if (result === "missing") {
                cloudReady =
                  (await bootstrapEmptyWorkspace(ownerId, candidate, access)) === "installed";
              } else {
                cloudReady = result === "installed";
              }
            }
            check();
            if (cloudReady) {
              await verifyWorkspaceSession(ownerId, access);
              useCloud = await selectHydratedWorkspace(ownerId, candidate, access);
              check();
            }
          }
        }

        if (checked) rememberCloudSession(useCloud ? session : null);
        openedOwner = ownerId;
        setGate({
          status: "authorized",
          workspace: { session, databaseName: useCloud ? cloudWorkspaceName(ownerId) : localName },
        });
      } catch (error) {
        if (!signal.aborted) {
          if (error instanceof WorkspaceSessionChanged) {
            rememberCloudSession(null);
            if (error.signedOut) {
              if (navigator.onLine) requireSignIn();
              else denyOfflineAccess();
              return;
            }
          }
          setGate({
            status: "error",
            message: session
              ? "Could not open your workspace. Try again."
              : "Could not verify your session. Try again.",
          });
        }
      } finally {
        active = false;
        if (!cancelled && revalidate) {
          revalidate = false;
          void validate();
        }
      }
    }
    function restartValidation() {
      if (active) revalidate = true;
      else void validate();
    }
    function invalidate() {
      authorization.current?.abort();
      rememberCloudSession(null);
      openedOwner = undefined;
      setGate({ status: "checking" });
      restartValidation();
    }
    function onPageHide(event: PageTransitionEvent) {
      authorization.current?.abort();
      window.clearTimeout(expiry);
      revalidate = false;
      if (event.persisted) {
        openedOwner = undefined;
        // A restored page must reauthorize before its previous workspace can be shown.
        flushSync(() => setGate({ status: "checking" }));
      }
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) restartValidation();
    }
    function onSignOut(event: StorageEvent) {
      if (event.key === cloudSignOutEvent) invalidate();
    }
    void validate();
    window.addEventListener("focus", validate);
    window.addEventListener("online", validate);
    window.addEventListener("storage", onSignOut);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener(cloudSessionInvalidEvent, invalidate);
    return () => {
      cancelled = true;
      authorization.current?.abort();
      window.clearTimeout(expiry);
      window.removeEventListener("focus", validate);
      window.removeEventListener("online", validate);
      window.removeEventListener("storage", onSignOut);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener(cloudSessionInvalidEvent, invalidate);
    };
  }, [attempt, router]);

  async function claim(workspace: Workspace) {
    const signal = authorization.current?.signal;
    if (!signal || signal.aborted) return;
    setClaiming(true);
    try {
      const { session } = workspace;
      const check = () => {
        signal.throwIfAborted();
        if (session.expiresAt !== undefined && session.expiresAt <= Date.now())
          throw new WorkspaceSessionChanged(true);
      };
      await verifyWorkspaceSession(session.ownerId, { signal, check });
      const owner = await legacyWorkspaceOwner(session.ownerId, check);
      check();
      setGate({
        status: "authorized",
        workspace: {
          session,
          databaseName: owner === session.ownerId ? "panam" : `panam-owner-${session.ownerId}`,
        },
      });
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof WorkspaceSessionChanged)
          window.dispatchEvent(new Event(cloudSessionInvalidEvent));
        else setGate({ status: "error", message: "The workspace could not be opened." });
      }
    } finally {
      setClaiming(false);
    }
  }

  const workspace = gate.status === "authorized" ? gate.workspace : null;
  if (workspace?.databaseName) {
    return (
      <CloudSessionContext.Provider value={workspace.session}>
        <AppInitProvider
          key={workspace.databaseName}
          databaseName={workspace.databaseName}
          pauseOnOpenJobs
          preserveCategorySnapshot={
            workspace.databaseName === cloudWorkspaceName(workspace.session.ownerId)
          }
        >
          <WorkspaceReady>{children}</WorkspaceReady>
        </AppInitProvider>
      </CloudSessionContext.Provider>
    );
  }
  return (
    <main className="grid min-h-dvh content-center gap-4 px-6">
      {gate.status === "error" ? (
        <>
          <p role="alert">{gate.message}</p>
          <Button
            onClick={() => {
              setGate({ status: "checking" });
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </Button>
        </>
      ) : gate.status === "sign-in" ? (
        <>
          <p role="status">Sign in to open your workspace.</p>
          <Button asChild>
            <Link href="/login/" prefetch={false}>
              Sign in
            </Link>
          </Button>
        </>
      ) : workspace ? (
        <>
          <h1 className="text-xl font-semibold">Open your local workspace</h1>
          <p className="text-sm text-muted-foreground">
            Link this browser’s existing workspace to your signed-in identity. Financial records
            stay on this device.
          </p>
          <Button disabled={claiming} onClick={() => void claim(workspace)}>
            Use this device’s workspace
          </Button>
        </>
      ) : (
        <p role="status">
          {gate.status === "preparing" ? "Preparing your workspace…" : "Checking your session…"}
        </p>
      )}
    </main>
  );
}

export function WorkspaceGate({ children }: { children: ReactNode }) {
  return cloudAuthEnabled ? <CloudWorkspace>{children}</CloudWorkspace> : children;
}

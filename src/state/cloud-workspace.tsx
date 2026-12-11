"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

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
  cloudSignOutEvent,
  offlineCloudSession,
  readCloudSession,
  rememberCloudSession,
  type CloudSession,
} from "@/lib/cloud-session";
import { AppInitProvider } from "@/state/app-init";

export const cloudSessionInvalidEvent = "panam-cloud-session-invalid";

const CloudSessionContext = createContext<CloudSession | null>(null);
export const useCloudSession = () => useContext(CloudSessionContext);

export function LocalAppProvider({ children }: { children: ReactNode }) {
  return cloudAuthEnabled ? children : <AppInitProvider>{children}</AppInitProvider>;
}

type Workspace = { session: CloudSession; databaseName: string | null };

function CloudWorkspace({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [claiming, setClaiming] = useState(false);

  const [preparing, setPreparing] = useState(false);
  const authorization = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    let active = false;
    let revalidate = false;
    let expiry: number | undefined;
    let openedOwner: string | undefined;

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
        setError("");
        let checked = false;
        session = navigator.onLine
          ? await readCloudSession()
              .then((value) => {
                checked = true;
                return value;
              })
              .catch((error: unknown) => {
                if (error instanceof TypeError) return offlineCloudSession();
                throw error;
              })
          : offlineCloudSession();
        check();
        if (!session) {
          setWorkspace(null);
          if (checked) {
            rememberCloudSession(null);
            router.replace("/login/");
          } else {
            setError("Connect to the internet to verify your session.");
          }
          return;
        }

        const { ownerId, expiresAt } = session;
        if (openedOwner !== ownerId) setWorkspace(null);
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
          setWorkspace(null);
          setError("Connect to the internet to verify your session.");
          return;
        }

        if (checked && !useCloud && selection !== false) {
          const candidate = { name: localName ?? "panam", legacyOwner: owner, selection };
          const empty = await localWorkspaceIsEmpty(candidate.name);
          check();
          if (empty) {
            setPreparing(true);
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
        setWorkspace({ session, databaseName: useCloud ? cloudWorkspaceName(ownerId) : localName });
      } catch (error) {
        if (!signal.aborted) {
          setWorkspace(null);
          if (error instanceof WorkspaceSessionChanged) {
            rememberCloudSession(null);
            if (error.signedOut) {
              router.replace("/login/");
              return;
            }
          }
          setError("Could not verify your session or open the workspace. Try again.");
        }
      } finally {
        active = false;
        if (!cancelled) {
          setPreparing(false);
          if (revalidate) {
            revalidate = false;
            void validate();
          }
        }
      }
    }
    function invalidate() {
      authorization.current?.abort();
      rememberCloudSession(null);
      setWorkspace(null);
      if (active) revalidate = true;
      else void validate();
    }
    function onSignOut(event: StorageEvent) {
      if (event.key === cloudSignOutEvent) invalidate();
    }
    void validate();
    window.addEventListener("focus", validate);
    window.addEventListener("online", validate);
    window.addEventListener("storage", onSignOut);
    window.addEventListener(cloudSessionInvalidEvent, invalidate);
    return () => {
      cancelled = true;
      authorization.current?.abort();
      window.clearTimeout(expiry);
      window.removeEventListener("focus", validate);
      window.removeEventListener("online", validate);
      window.removeEventListener("storage", onSignOut);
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
      setWorkspace({
        session,
        databaseName: owner === session.ownerId ? "panam" : `panam-owner-${session.ownerId}`,
      });
    } catch {
      if (!signal.aborted) setError("The workspace could not be opened.");
    } finally {
      setClaiming(false);
    }
  }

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
          {children}
        </AppInitProvider>
      </CloudSessionContext.Provider>
    );
  }
  return (
    <main className="grid min-h-dvh content-center gap-4 px-6">
      {error ? (
        <>
          <p role="alert">{error}</p>
          <Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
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
        <p role="status">{preparing ? "Preparing your workspace…" : "Checking your session…"}</p>
      )}
    </main>
  );
}

export function WorkspaceGate({ children }: { children: ReactNode }) {
  return cloudAuthEnabled ? <CloudWorkspace>{children}</CloudWorkspace> : children;
}

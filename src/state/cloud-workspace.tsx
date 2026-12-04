"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { cloudWorkspaceName } from "@/data/repositories/cloud-workspace";
import {
  legacyWorkspaceOwner,
  downloadedWorkspaceSelected,
} from "@/data/repositories/local-workspace";
import { cloudAuthEnabled, readCloudSession, type CloudSession } from "@/lib/cloud-session";
import { AppInitProvider } from "@/state/app-init";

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

  useEffect(() => {
    let cancelled = false;
    let validation = 0;
    async function validate() {
      const request = ++validation;
      try {
        const session = await readCloudSession();
        if (cancelled || request !== validation) return;
        if (!session) {
          setWorkspace(null);
          router.replace("/login/");
          return;
        }
        const [owner, useCloud] = await Promise.all([
          legacyWorkspaceOwner(),
          downloadedWorkspaceSelected(session.ownerId),
        ]);
        if (cancelled || request !== validation) return;
        setError("");
        setWorkspace({
          session,
          databaseName: useCloud
            ? cloudWorkspaceName(session.ownerId)
            : owner === session.ownerId
              ? "panam"
              : owner
                ? `panam-owner-${session.ownerId}`
                : null,
        });
      } catch {
        if (!cancelled && request === validation)
          setError("Could not verify your session or open the workspace. Try again.");
      }
    }
    void validate();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) void validate();
    }, 60_000);
    window.addEventListener("focus", validate);
    window.addEventListener("online", validate);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", validate);
      window.removeEventListener("online", validate);
    };
  }, [attempt, router]);

  async function claim(workspace: Workspace) {
    setClaiming(true);
    try {
      const { session } = workspace;
      const owner = await legacyWorkspaceOwner(session.ownerId);
      setWorkspace({
        session,
        databaseName: owner === session.ownerId ? "panam" : `panam-owner-${session.ownerId}`,
      });
    } catch {
      setError("The workspace could not be opened.");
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
    <main className="mx-auto grid min-h-dvh max-w-md content-center gap-4 px-6">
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
        <p role="status">Checking your session…</p>
      )}
    </main>
  );
}

export function WorkspaceGate({ children }: { children: ReactNode }) {
  return cloudAuthEnabled ? <CloudWorkspace>{children}</CloudWorkspace> : children;
}

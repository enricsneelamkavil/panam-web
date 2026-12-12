"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { downloadBackupFile } from "@/components/backup/backup-download";
import { WorkspaceConflict } from "@/components/backup/workspace-conflict";
import { AppLockReadinessGate } from "@/components/layout/app-lock-readiness";
import type { AppLockGrant } from "@/data/repositories/app-lock";
import {
  bootstrapEmptyWorkspace,
  cloudWorkspaceName,
  downloadAndHydrateWorkspace,
  hasDownloadedWorkspace,
  localWorkspaceIsEmpty,
  localWorkspaceName,
  selectHydratedWorkspace,
  verifyWorkspaceSession,
  WorkspaceSessionChanged,
  type LocalWorkspaceCandidate,
} from "@/data/repositories/cloud-workspace";
import {
  legacyWorkspaceOwner,
  downloadedWorkspaceSelection,
} from "@/data/repositories/local-workspace";
import {
  exportReviewedOriginal,
  originalReviewLockScope,
  reviewWorkspaceConflict,
  selectReviewedWorkspace,
  WorkspaceReviewStale,
  type WorkspaceConflictReview,
} from "@/data/repositories/workspace-conflict";
import {
  cloudAccessLock,
  cloudAuthEnabled,
  cloudSessionInvalidEvent,
  cloudSignOutEvent,
  readCloudAuthorization,
  rememberCloudSession,
  type CloudSession,
} from "@/lib/cloud-session";
import { appLockReadinessEnabled } from "@/lib/app-lock-mode";
import { clearAppLockRecovery, readAppLockRecovery } from "@/lib/app-lock-recovery";
import { AppInitProvider, useAppInit } from "@/state/app-init";

export { cloudSessionInvalidEvent } from "@/lib/cloud-session";

const CloudSessionContext = createContext<CloudSession | null>(null);
export const useCloudSession = () => useContext(CloudSessionContext);
const ReviewCloudWorkspaceContext = createContext<(() => void) | null>(null);
export const useReviewCloudWorkspace = () => useContext(ReviewCloudWorkspaceContext);

export function LocalAppProvider({ children }: { children: ReactNode }) {
  return cloudAuthEnabled ? children : <AppInitProvider>{children}</AppInitProvider>;
}

type Workspace = { session: CloudSession; databaseName: string | null };
type GateState =
  | { status: "checking" | "preparing" | "sign-in" | "review-paused" }
  | {
      status: "review";
      session: CloudSession;
      review: WorkspaceConflictReview;
      signal: AbortSignal;
    }
  | { status: "error"; message: string; canCancelReview?: boolean }
  | { status: "authorized"; workspace: Workspace };

const offlineAccessMessage = "Connect to the internet to verify your session.";

function checkWorkspaceAccess(signal: AbortSignal, expiresAt?: number) {
  signal.throwIfAborted();
  if (cloudAccessLock() || (expiresAt !== undefined && expiresAt <= Date.now()))
    throw new WorkspaceSessionChanged(true);
}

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
  const [reviewPending, setReviewPending] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewStale, setReviewStale] = useState(false);

  const manualReviewOwner = useRef<string | null>(null);
  const resumedOriginalOwner = useRef<string | null>(null);
  const pausedReviewOwner = useRef<string | null>(null);
  const reviewOperation = useRef<AbortSignal | null>(null);

  const authorization = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    let active = false;
    let revalidate = false;
    let expiry: number | undefined;
    let openedWorkspace: { ownerId: string; useCloud: boolean } | undefined;

    function requireSignIn() {
      manualReviewOwner.current = null;
      resumedOriginalOwner.current = null;
      pausedReviewOwner.current = null;
      setGate({ status: "sign-in" });
      router.replace("/login/");
    }

    function denyOfflineAccess() {
      openedWorkspace = undefined;
      setGate({
        status: "error",
        message: offlineAccessMessage,
        canCancelReview: !!manualReviewOwner.current,
      });
    }

    function watchExpiry(expiresAt?: number) {
      window.clearTimeout(expiry);
      if (expiresAt !== undefined) {
        expiry = window.setTimeout(
          invalidate,
          Math.min(2_147_483_647, Math.max(0, expiresAt - Date.now())),
        );
      }
    }

    async function validate() {
      if (cancelled || active) return;
      active = true;
      setGate((state) => (state.status === "review" ? { status: "checking" } : state));
      authorization.current?.abort();
      const controller = new AbortController();
      authorization.current = controller;
      const { signal } = controller;
      let session: CloudSession | null = null;
      const check = () => checkWorkspaceAccess(signal, session?.expiresAt);
      const access = { signal, check };

      try {
        const result = await readCloudAuthorization(signal);
        session = result.session;
        check();
        const recovery = appLockReadinessEnabled ? readAppLockRecovery() : null;
        if (recovery && (session?.ownerId !== recovery.ownerId || session.guest))
          clearAppLockRecovery();
        if (result.status === "signed-out") throw new WorkspaceSessionChanged(true);
        if (revalidate) return;
        if (!session) {
          denyOfflineAccess();
          return;
        }

        let checked = result.status === "online";
        const { ownerId, expiresAt } = session;
        if (openedWorkspace?.ownerId !== ownerId) {
          openedWorkspace = undefined;
          setGate({ status: "preparing" });
        }
        watchExpiry(expiresAt);

        if (manualReviewOwner.current !== ownerId) manualReviewOwner.current = null;
        if (resumedOriginalOwner.current !== ownerId) resumedOriginalOwner.current = null;
        if (pausedReviewOwner.current !== ownerId) pausedReviewOwner.current = null;
        if (pausedReviewOwner.current === ownerId && checked) {
          setGate({ status: "review-paused" });
          return;
        }

        const [owner, selection] = await Promise.all([
          legacyWorkspaceOwner(),
          downloadedWorkspaceSelection(ownerId),
        ]);
        check();
        const installed = selection !== false && (await hasDownloadedWorkspace(ownerId));
        check();
        if (revalidate) return;
        const selectedCache = selection === true && installed;
        let useCloud = selectedCache;
        const localName = owner ? localWorkspaceName(ownerId, owner) : null;
        const candidate = {
          name: localWorkspaceName(ownerId, owner),
          legacyOwner: owner,
          selection,
        };
        const manualReview = manualReviewOwner.current === ownerId;

        if (!checked && (!useCloud || manualReview)) {
          rememberCloudSession(null);
          denyOfflineAccess();
          return;
        }

        async function openReview(candidate: LocalWorkspaceCandidate) {
          if (!session) return false;
          openedWorkspace = undefined;
          setGate({ status: "preparing" });
          const review = await reviewWorkspaceConflict(ownerId, candidate, access);
          check();
          if (revalidate) return true;
          if (!review) return false;
          setReviewError(null);
          setReviewStale(false);
          setGate({ status: "review", session, review, signal });
          return true;
        }

        if (manualReview && useCloud) throw new WorkspaceReviewStale();
        const resumeOriginal = resumedOriginalOwner.current === ownerId && localName !== null;
        if (checked && !useCloud && (manualReview || (selection !== false && !resumeOriginal))) {
          const empty = !manualReview && (await localWorkspaceIsEmpty(candidate.name));
          check();
          if (!empty) {
            if (await openReview(candidate)) return;
            check();
            if (manualReview) throw new WorkspaceReviewStale();
          }
          if (empty && selection !== false) {
            const candidate = {
              name: localWorkspaceName(ownerId, owner),
              legacyOwner: owner,
              selection,
            };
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
            // Records can arrive while CL3 is preparing a workspace on another connection.
            if (!useCloud && !(await localWorkspaceIsEmpty(candidate.name))) {
              check();
              if (await openReview(candidate)) return;
            }
          }
        }

        if (revalidate) return;
        // Recheck before opening a selected cache. Keep the normal offline fallback
        // if the connection was lost while reading IndexedDB.
        if (checked && selectedCache && !openedWorkspace?.useCloud) {
          const current = await readCloudAuthorization(signal);
          check();
          if (current.status === "signed-out") throw new WorkspaceSessionChanged(true);
          if (current.session && current.session.ownerId !== ownerId)
            throw new WorkspaceSessionChanged(false);
          if (revalidate) return;
          if (!current.session) {
            denyOfflineAccess();
            return;
          }
          session = current.session;
          checked = current.status === "online";
          watchExpiry(session.expiresAt);
        }
        check();
        if (checked) rememberCloudSession(useCloud ? session : null);
        openedWorkspace = { ownerId, useCloud };
        setGate({
          status: "authorized",
          workspace: { session, databaseName: useCloud ? cloudWorkspaceName(ownerId) : localName },
        });
      } catch (error) {
        if (!signal.aborted) {
          if (error instanceof WorkspaceSessionChanged) {
            rememberCloudSession(null);
            openedWorkspace = undefined;
            if (revalidate) {
              setGate({ status: "checking" });
              return;
            }
            if (error.signedOut) {
              if (navigator.onLine) requireSignIn();
              else denyOfflineAccess();
              return;
            }
          }
          if (revalidate) return;
          openedWorkspace = undefined;
          setGate({
            status: "error",
            canCancelReview: !!manualReviewOwner.current,
            message: session
              ? "Could not open your workspace or verify cloud workspace availability. Try again."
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
      if (appLockReadinessEnabled) clearAppLockRecovery();
      rememberCloudSession(null);
      openedWorkspace = undefined;
      if (cloudAccessLock()) flushSync(() => setGate({ status: "checking" }));
      else setGate({ status: "checking" });
      restartValidation();
    }
    function onPageHide(event: PageTransitionEvent) {
      authorization.current?.abort();
      window.clearTimeout(expiry);
      revalidate = false;
      if (event.persisted) {
        openedWorkspace = undefined;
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
    window.addEventListener("focus", restartValidation);
    window.addEventListener("online", restartValidation);
    window.addEventListener("storage", onSignOut);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener(cloudSessionInvalidEvent, invalidate);
    return () => {
      cancelled = true;
      authorization.current?.abort();
      window.clearTimeout(expiry);
      window.removeEventListener("focus", restartValidation);
      window.removeEventListener("online", restartValidation);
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
      const check = () => checkWorkspaceAccess(signal, session.expiresAt);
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

  function restartGate() {
    authorization.current?.abort();
    setGate({ status: "checking" });
    setAttempt((value) => value + 1);
  }

  function cancelReview(ownerId?: string) {
    if (manualReviewOwner.current) {
      // Leaving a review from Backup restores the already open original for this session.
      resumedOriginalOwner.current = manualReviewOwner.current;
    } else if (ownerId) {
      pausedReviewOwner.current = ownerId;
    }
    manualReviewOwner.current = null;
    restartGate();
  }

  async function handleReview(
    session: CloudSession,
    review: WorkspaceConflictReview,
    signal: AbortSignal,
    selection?: boolean,
    grant?: AppLockGrant | null,
  ) {
    if (
      authorization.current?.signal !== signal ||
      signal.aborted ||
      reviewOperation.current === signal
    )
      return;
    reviewOperation.current = signal;
    const check = () => checkWorkspaceAccess(signal, session.expiresAt);
    const access = { signal, check };

    setReviewPending(
      selection === undefined ? "Preparing the original backup…" : "Checking both workspaces…",
    );
    setReviewError(null);
    try {
      if (selection === undefined) {
        const json = await exportReviewedOriginal(review, access, grant);
        check();
        grant?.check();
        downloadBackupFile(json, `panam-original-v2-${new Date().toISOString().slice(0, 10)}.json`);
        return;
      }

      await selectReviewedWorkspace(review, selection, access);
      check();
      manualReviewOwner.current = null;
      resumedOriginalOwner.current = null;
      rememberCloudSession(selection ? session : null);
      setGate({
        status: "authorized",
        workspace: {
          session,
          databaseName: selection ? cloudWorkspaceName(session.ownerId) : review.local.name,
        },
      });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof WorkspaceSessionChanged) {
        window.dispatchEvent(new Event(cloudSessionInvalidEvent));
      } else {
        const stale = error instanceof WorkspaceReviewStale;
        setReviewStale(stale);
        setReviewError(
          stale ? error.message : "Could not verify the workspace operation. Try again.",
        );
      }
    } finally {
      if (reviewOperation.current === signal) {
        reviewOperation.current = null;
        setReviewPending(null);
      }
    }
  }

  if (gate.status === "review") {
    const { session, review, signal } = gate;
    const showReview = (grant?: AppLockGrant | null) => (
      <WorkspaceConflict
        review={review}
        pending={reviewPending}
        error={reviewError}
        stale={reviewStale}
        onSelect={(useCloud) => void handleReview(session, review, signal, useCloud)}
        onExport={() => void handleReview(session, review, signal, undefined, grant)}
        onCancel={() => cancelReview(session.ownerId)}
        onRefresh={restartGate}
      />
    );
    if (!appLockReadinessEnabled) return showReview();
    const checkAccess = () => checkWorkspaceAccess(signal, session.expiresAt);
    const cancel = (
      <div>
        <Button variant="ghost" onClick={() => cancelReview(session.ownerId)}>
          Cancel
        </Button>
      </div>
    );
    return (
      <AppLockReadinessGate
        scope={originalReviewLockScope(review)}
        recoveryOwner={session.guest ? undefined : session.ownerId}
        deviceSession={session}
        checkAccess={checkAccess}
        blockedActions={cancel}
      >
        {(grant) => (
          <AppLockReadinessGate
            scope={{ databaseName: cloudWorkspaceName(session.ownerId), ownerId: session.ownerId }}
            recoveryOwner={session.guest ? undefined : session.ownerId}
            deviceSession={session}
            checkAccess={checkAccess}
            blockedActions={cancel}
          >
            {() => showReview(grant)}
          </AppLockReadinessGate>
        )}
      </AppLockReadinessGate>
    );
  }

  const workspace = gate.status === "authorized" ? gate.workspace : null;
  if (workspace?.databaseName) {
    return (
      <CloudSessionContext.Provider value={workspace.session}>
        <ReviewCloudWorkspaceContext.Provider
          value={() => {
            manualReviewOwner.current = workspace.session.ownerId;
            resumedOriginalOwner.current = null;
            restartGate();
          }}
        >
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
        </ReviewCloudWorkspaceContext.Provider>
      </CloudSessionContext.Provider>
    );
  }
  return (
    <main className="grid min-h-dvh content-center gap-4 px-6">
      {gate.status === "error" ? (
        <>
          <p role="alert">{gate.message}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={restartGate}>Try again</Button>
            {gate.canCancelReview && (
              <Button variant="outline" onClick={() => cancelReview()}>
                Cancel
              </Button>
            )}
          </div>
        </>
      ) : gate.status === "review-paused" ? (
        <>
          <h1 className="text-xl font-semibold">Workspace choice canceled</h1>
          <p role="status">Both workspaces were kept. Review them again when you’re ready.</p>
          <div>
            <Button
              onClick={() => {
                pausedReviewOwner.current = null;
                restartGate();
              }}
            >
              Review workspaces
            </Button>
          </div>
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

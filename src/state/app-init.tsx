"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useLiveQuery } from "dexie-react-hooks";

import type { Settings } from "@/domain/models/supporting";
import { closeDatabase, openDatabase, type OpenedDatabase } from "@/data/db/open";
import { isCloudDatabase } from "@/data/repositories/sync-outbox";
import { settingsRepository } from "@/data/repositories/settings";
import type { RepoContext } from "@/data/repositories/run";
import { runUnitOfWork, unitOfWorkFor } from "@/data/repositories/unit-of-work";
import { seedPresetCategories } from "@/data/repositories/category-seeding";
import { processOnOpenAutopay } from "@/data/repositories/autopay-scheduler";
import { processOnOpenIntegrations } from "@/data/repositories/on-open-integrations";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";

export type AppInitStatus = "loading" | "ready" | "error";

export type AppInit = {
  readonly status: AppInitStatus;
  readonly errorMessage: string | null;
  readonly settings: Settings | null;
  readonly firstLaunch: boolean;
  readonly onboardingCompleted: boolean;
  /** Existing restore architecture coordination. */
  readonly restoring: boolean;
  readonly setRestoring: (restoring: boolean) => void;
  /** Clear restoring, reload data, and skip one post-restore autopay run. */
  readonly completeRestoration: () => void;
  readonly reload: () => void;
  /** Logout/return to local onboarding gate; never deletes local data or clears secrets. */
  readonly logout: () => Promise<Result<void>>;
  readonly completeOnboarding: () => Promise<Result<void>>;
  /** Shared repository context once `status === "ready"`; `null` before/after. */
  readonly repoContext: RepoContext | null;
};

export type AppInitProviderProps = {
  readonly children: React.ReactNode;
  /** Optional for tests; production uses `openDatabase`. */
  readonly openDatabaseFn?: typeof openDatabase;
  readonly databaseName?: string;
  readonly deviceId?: string;
  readonly pauseOnOpenJobs?: boolean;
  readonly preserveCategorySnapshot?: boolean;
};

const AppInitContext = createContext<AppInit | null>(null);

function safeStorageError(code: string, message: string): AppError {
  return { kind: "storage", code, message };
}

export function AppInitProvider({
  children,
  openDatabaseFn,
  databaseName,
  deviceId = "web",
  pauseOnOpenJobs = false,
  preserveCategorySnapshot = false,
}: AppInitProviderProps) {
  const [status, setStatus] = useState<AppInitStatus>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [firstLaunch, setFirstLaunch] = useState(false);
  const [onboardingCompleted, setOnboardingCompleted] = useState(false);
  const [restoring, setRestoringState] = useState(false);
  const [repoContext, setRepoContext] = useState<RepoContext | null>(null);
  const [attempt, setAttempt] = useState(0);
  const cloudSettings = useLiveQuery(
    () =>
      repoContext && isCloudDatabase(repoContext.db)
        ? settingsRepository(repoContext).get()
        : Promise.resolve(undefined),
    [repoContext],
  );
  const currentSettings = cloudSettings ?? settings;

  const repoContextRef = useRef<RepoContext | null>(null);
  const restoringRef = useRef(false);
  const skipNextAutopayRef = useRef(false);

  const setRestoring = useCallback((value: boolean) => {
    restoringRef.current = value;
    setRestoringState(value);
  }, []);

  const completeRestoration = useCallback(() => {
    skipNextAutopayRef.current = true;
    restoringRef.current = false;
    setRestoringState(false);
    setAttempt((value) => value + 1);
  }, []);

  const reload = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let openedDb: OpenedDatabase["db"] | null = null;

    async function initialize() {
      setStatus("loading");
      setErrorMessage(null);

      const opened = await (openDatabaseFn ?? openDatabase)(
        databaseName ? { name: databaseName } : {},
      );

      if (!opened.ok) {
        if (!cancelled) {
          setStatus("error");
          setErrorMessage(opened.error.message);
        }
        return;
      }

      if (cancelled) {
        closeDatabase(opened.value.db);
        return;
      }

      openedDb = opened.value.db;
      const uow = unitOfWorkFor(opened.value.db, { deviceId });
      repoContextRef.current = uow.ctx;
      setRepoContext(uow.ctx);

      try {
        // FP-MD-004: seed original 21 presets once when count=0; never overwrite.
        if (!preserveCategorySnapshot) await seedPresetCategories(uow.ctx);

        const runOnOpenIntegrations =
          !pauseOnOpenJobs && !skipNextAutopayRef.current && !restoringRef.current;
        // FP-6 on-open autopay; no closed-tab/service-worker cron.
        // FP-12: skip one post-restore boot so restored paid occurrences cannot autopay twice.
        if (skipNextAutopayRef.current) {
          skipNextAutopayRef.current = false;
        } else if (runOnOpenIntegrations) {
          try {
            await processOnOpenAutopay(uow.ctx);
          } catch {
            /* autopay must not block app boot; no silent financial claim */
          }
        }

        const persisted = await uow.settings.get();
        const completed = persisted.onboardingCompleted === true;

        if (cancelled) {
          closeDatabase(opened.value.db);
          return;
        }

        setSettings(persisted);
        setFirstLaunch(opened.value.migration.previousVersion === null);
        setOnboardingCompleted(completed);
        setStatus("ready");
        // Optional Google/external work is detached after local readiness; no silent success.
        if (runOnOpenIntegrations && !cancelled)
          void processOnOpenIntegrations(uow.ctx).catch(() => {
            /* no app crash; no silent success */
          });
      } catch {
        if (!cancelled) {
          setStatus("error");
          setErrorMessage("Local storage could not be opened.");
        }
      }
    }

    void initialize();

    return () => {
      cancelled = true;
      if (openedDb) closeDatabase(openedDb);
      repoContextRef.current = null;
      setRepoContext(null);
    };
  }, [attempt, databaseName, deviceId, pauseOnOpenJobs, openDatabaseFn, preserveCategorySnapshot]);

  const logout = useCallback(async (): Promise<Result<void>> => {
    const ctx = repoContextRef.current;
    if (!ctx) return err(safeStorageError("app.not-initialized", "Local storage is not ready."));
    try {
      const next = await runUnitOfWork(ctx, (uow) =>
        uow.settings.update({ onboardingCompleted: false }),
      );
      setSettings(next);
      setOnboardingCompleted(false);
      return ok(undefined);
    } catch (thrown) {
      return err(
        toAppError(thrown, {
          kind: "storage",
          code: "app.logout-failed",
          message: "Could not return to onboarding; local data unchanged.",
        }),
      );
    }
  }, []);

  const completeOnboarding = useCallback(async (): Promise<Result<void>> => {
    const ctx = repoContextRef.current;
    if (!ctx) {
      return err(safeStorageError("app.not-initialized", "Local storage is not ready. Try again."));
    }

    try {
      const next = await runUnitOfWork(ctx, (uow) =>
        uow.settings.update({ onboardingCompleted: true }),
      );
      setSettings(next);
      setOnboardingCompleted(true);
      return ok(undefined);
    } catch (thrown) {
      const error = toAppError(thrown, {
        kind: "storage",
        code: "storage.unavailable",
        message: "Onboarding could not be saved. Your local data has not been changed.",
      });
      return err(error);
    }
  }, []);

  const value = useMemo<AppInit>(
    () => ({
      status,
      errorMessage,
      settings: currentSettings,
      firstLaunch,
      onboardingCompleted,
      restoring,
      setRestoring,
      completeRestoration,
      reload,
      logout,
      completeOnboarding,
      repoContext,
    }),
    [
      status,
      errorMessage,
      currentSettings,
      firstLaunch,
      onboardingCompleted,
      restoring,
      setRestoring,
      completeRestoration,
      reload,
      logout,
      completeOnboarding,
      repoContext,
    ],
  );

  return <AppInitContext.Provider value={value}>{children}</AppInitContext.Provider>;
}

export function useAppInit(): AppInit {
  const context = useContext(AppInitContext);
  if (!context) throw new Error("useAppInit must be used within AppInitProvider");
  return context;
}

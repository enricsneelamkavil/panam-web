"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type PWA = {
  readonly supported: boolean;
  readonly registered: boolean;
  readonly offline: boolean;
  readonly updateAvailable: boolean;
  readonly reloadForUpdate: () => void;
  readonly retryRegistration: () => void;
};

const PWAContext = createContext<PWA | null>(null);

/** Temporarily disabled during FP-2; implementation preserved. */
const SERVICE_WORKER_REGISTRATION_ENABLED = false;

function swSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    (window.isSecureContext ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1")
  );
}

export function ServiceWorkerProvider({ children }: { children: ReactNode }) {
  const supported = swSupported();
  const [registered, setRegistered] = useState(false);
  // Deterministic SSR/first-client markup; browser online state is applied after mount.
  const [offline, setOffline] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const retryRegistration = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    queueMicrotask(() => setOffline(typeof navigator !== "undefined" ? !navigator.onLine : false));
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    let registration: ServiceWorkerRegistration | null = null;

    async function registerSW() {
      try {
        // FP-1.2 incomplete; temporarily not interfering with functional dev.
        // Registration is disabled (not deleted) until service-worker races are resolved.
        if (!SERVICE_WORKER_REGISTRATION_ENABLED) return;
        registration = await navigator.serviceWorker.register("/sw.js", {
          scope: "/",
          updateViaCache: "none",
        });
        if (cancelled) return;
        setRegistered(true);

        if (registration.waiting) setUpdateAvailable(true);

        registration.addEventListener("updatefound", () => {
          const worker = registration?.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              setUpdateAvailable(true);
            }
          });
        });

        await registration.update();
      } catch {
        if (!cancelled) {
          setRegistered(false);
          setUpdateAvailable(false);
        }
      }
    }

    void registerSW();

    return () => {
      cancelled = true;
    };
  }, [supported, attempt]);

  useEffect(() => {
    if (!supported) return;
    let reloading = false;
    function onControllerChange() {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    }
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    return () =>
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
  }, [supported]);

  const reloadForUpdate = useCallback(() => {
    window.location.reload();
  }, []);

  const value = useMemo<PWA>(
    () => ({ supported, registered, offline, updateAvailable, reloadForUpdate, retryRegistration }),
    [supported, registered, offline, updateAvailable, reloadForUpdate, retryRegistration],
  );

  return <PWAContext.Provider value={value}>{children}</PWAContext.Provider>;
}

export function usePWA(): PWA {
  const context = useContext(PWAContext);
  if (!context) throw new Error("usePWA must be used within ServiceWorkerProvider");
  return context;
}

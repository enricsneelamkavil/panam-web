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

/** FP-1.2 PWA registration enabled after runtime restoration; no background sync/cron. */
const SERVICE_WORKER_REGISTRATION_ENABLED = true;

function swSupported(): boolean {
  return (
    process.env.NODE_ENV === "production" &&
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
    if (!supported) {
      // Development: remove only Panam's own service worker/caches; never touch IndexedDB.
      if (process.env.NODE_ENV !== "production" && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        void navigator.serviceWorker.getRegistrations().then(async (registrations) => {
          await Promise.all(registrations.filter((registration) => {
            const worker = registration.active ?? registration.waiting ?? registration.installing;
            return worker?.scriptURL.endsWith("/sw.js") ?? false;
          }).map((registration) => registration.unregister()));
          if (typeof caches !== "undefined") {
            const keys = await caches.keys(); await Promise.all(keys.filter((key) => key.startsWith("panam-")).map((key) => caches.delete(key)));
          }
        }).catch(() => { /* development cleanup must not block app */ });
      }
      return;
    }
    let cancelled = false;
    let registration: ServiceWorkerRegistration | null = null;

    async function registerSW() {
      try {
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

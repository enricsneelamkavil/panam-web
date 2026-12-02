/**
 * Checkpoint 2D Task 3 — minimal storage-durability capability helper.
 *
 * Reviews/uses `navigator.storage`. **Not production UI; no permissions are
 * requested automatically (never on startup).** Explicit `requestPersistence()`
 * only. **Unsupported APIs handled.** Persistent storage is **not** a guarantee
 * against all data loss. See `docs/09-web-architecture.md` §? and
 * `docs/07-risks-and-issues.md` (G-07/G-29/G-30/L-13). No schema change.
 */

/** Capability detection result. `false` ⇒ API absent (unsupported). */
export type StorageCapabilities = {
  /** `navigator.storage` exists. */
  readonly storageApi: boolean;
  readonly estimateSupported: boolean;
  readonly persistedSupported: boolean;
  readonly persistSupported: boolean;
};

/** `navigator.storage.estimate()`. `supported=false` ⇒ cannot measure. */
export type StorageEstimate =
  | {
      readonly supported: true;
      readonly usageBytes: number | null;
      readonly quotaBytes: number | null;
    }
  | { readonly supported: false };

/** `navigator.storage.persisted()`. `null` ⇒ unsupported. */
export type PersistedResult = { readonly supported: boolean; readonly persisted: boolean | null };

/** Explicit `persist()` request. `supported=false` ⇒ no API. */
export type PersistResult =
  { readonly supported: false } | { readonly supported: true; readonly granted: boolean };

function storageManager(): StorageManager | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { storage?: StorageManager }).storage;
}

/** `navigator.storage.*` support. No side effects; never requests permission. */
export function storageCapabilities(): StorageCapabilities {
  const s = storageManager();
  return {
    storageApi: !!s,
    estimateSupported: typeof s?.estimate === "function",
    persistedSupported: typeof s?.persisted === "function",
    persistSupported: typeof s?.persist === "function",
  };
}

/** `navigator.storage.estimate()`; unsupported ⇒ `{supported:false}`; never throws. */
export async function getStorageEstimate(): Promise<StorageEstimate> {
  const s = storageManager();
  if (typeof s?.estimate !== "function") return { supported: false };
  try {
    const est = await s.estimate();
    return {
      supported: true,
      usageBytes: typeof est.usage === "number" ? est.usage : null,
      quotaBytes: typeof est.quota === "number" ? est.quota : null,
    };
  } catch {
    return { supported: false };
  }
}

/** `navigator.storage.persisted()`; unsupported/`false`⇒`persisted:null`/`false`. */
export async function isStoragePersisted(): Promise<PersistedResult> {
  const s = storageManager();
  if (typeof s?.persisted !== "function") return { supported: false, persisted: null };
  try {
    return { supported: true, persisted: !!(await s.persisted()) };
  } catch {
    return { supported: true, persisted: null };
  }
}

/**
 * **Explicit** `navigator.storage.persist()` request. Never called on startup;
 * caller invokes. unsupported ⇒ `{supported:false}`; `granted` reflects result.
 */
export async function requestPersistentStorage(): Promise<PersistResult> {
  const s = storageManager();
  if (typeof s?.persist !== "function") return { supported: false };
  try {
    return { supported: true, granted: !!(await s.persist()) };
  } catch {
    return { supported: true, granted: false };
  }
}

/**
 * Quota-related error classification (read-only). Dexie/IndexedDB
 * `QuotaExceededError`, `name==='QuotaExceededError'`, `code===22`,
 * `/quota/i`. Other errors `false`. No retry/repair.
 */
export function isQuotaError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") return /\bquota\b/i.test(error);
  if (typeof error !== "object") return false;
  const e = error as { name?: unknown; code?: unknown; message?: unknown };
  if (e.name === "QuotaExceededError") return true;
  if (e.code === 22 || e.code === "QUOTA_EXCEEDED_ERR") return true;
  if (typeof e.message === "string" && /\bquota\b/i.test(e.message)) return true;
  if (e.message === "QuotaExceededError") return true;
  return false;
}

/** Combined capability + current state snapshot (no side effects, no persist). */
export async function storageDurabilitySnapshot(): Promise<
  StorageCapabilities & { estimate: StorageEstimate; persisted: PersistedResult }
> {
  const [estimate, persisted] = await Promise.all([getStorageEstimate(), isStoragePersisted()]);
  return { ...storageCapabilities(), estimate, persisted };
}

/**
 * Checkpoint 2D Task 3 — storage durability capability helper tests.
 * No permissions auto-requested; unsupported handled; quota classified.
 */
import { describe, expect, it, vi } from "vitest";

import {
  getStorageEstimate,
  isQuotaError,
  isStoragePersisted,
  requestPersistentStorage,
  storageCapabilities,
  storageDurabilitySnapshot,
} from "./storage";

describe("isQuotaError", () => {
  it("classifies quota errors; rejects others", () => {
    expect(isQuotaError(new DOMException("...", "QuotaExceededError"))).toBe(true);
    expect(isQuotaError({ name: "QuotaExceededError" })).toBe(true);
    expect(isQuotaError({ code: 22 })).toBe(true);
    expect(isQuotaError({ message: "The quota has been exceeded" })).toBe(true);
    expect(isQuotaError({ name: "TransactionInactiveError" })).toBe(false);
    expect(isQuotaError(new Error("nope"))).toBe(false);
    expect(isQuotaError(undefined)).toBe(false);
    expect(isQuotaError(null)).toBe(false);
    expect(isQuotaError("storage quota exceeded")).toBe(true);
  });
});

describe("navigator.storage capability helper", () => {
  it("unsupported API handled; never throws; no auto-persist", async () => {
    // jsdom may lack navigator.storage; force unsupported
    const nav = globalThis.navigator as Navigator & { storage?: unknown };
    const original = nav.storage;
    Object.defineProperty(nav, "storage", { value: undefined, configurable: true });
    try {
      expect(storageCapabilities().storageApi).toBe(false);
      expect(await getStorageEstimate()).toEqual({ supported: false });
      expect(await isStoragePersisted()).toEqual({ supported: false, persisted: null });
      expect(await requestPersistentStorage()).toEqual({ supported: false });
      expect((await storageDurabilitySnapshot()).storageApi).toBe(false);
    } finally {
      Object.defineProperty(nav, "storage", { value: original, configurable: true });
    }
  });

  it("reads estimate + persisted; explicit persist requested only when called", async () => {
    const nav = globalThis.navigator as Navigator & { storage?: StorageManager };
    const original = nav.storage;
    const persist = vi.fn(async () => true);
    const estimate = vi.fn(async () => ({ usage: 1234, quota: 99999 }));
    const persisted = vi.fn(async () => false);
    Object.defineProperty(nav, "storage", {
      value: { estimate, persisted, persist },
      configurable: true,
    });
    try {
      const caps = storageCapabilities();
      expect(caps).toMatchObject({
        storageApi: true,
        estimateSupported: true,
        persistedSupported: true,
        persistSupported: true,
      });
      expect(await getStorageEstimate()).toEqual({
        supported: true,
        usageBytes: 1234,
        quotaBytes: 99999,
      });
      expect(await isStoragePersisted()).toEqual({ supported: true, persisted: false });
      expect(persist).not.toHaveBeenCalled(); // no auto-request
      expect(await requestPersistentStorage()).toEqual({ supported: true, granted: true });
      expect(persist).toHaveBeenCalledTimes(1); // only when explicitly called
      // estimate error → supported:false, no throw
      estimate.mockRejectedValueOnce(new Error("x"));
      expect(await getStorageEstimate()).toEqual({ supported: false });
    } finally {
      Object.defineProperty(nav, "storage", { value: original, configurable: true });
    }
  });
});

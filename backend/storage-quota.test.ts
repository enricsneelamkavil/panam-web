/**
 * B5.4b per-owner quota. Small configurable test limits; no huge fixtures.
 */
import { expect, it } from "vitest";

import {
  DEFAULT_QUOTA,
  evaluateQuota,
  storageQuotaConfig,
  type StorageQuotaConfig,
} from "./storage-quota";

const small: StorageQuotaConfig = {
  individualPdfBytes: 4 * 1024 * 1024,
  individualArtworkBytes: 400_000,
  sourceDocSoftBytes: 100,
  sourceDocHardBytes: 200,
  artworkSoftBytes: 100,
  artworkHardBytes: 200,
  temporaryHardBytes: 200,
};

it("defaults: provisional B5.4b + existing per-file", () => {
  expect(DEFAULT_QUOTA.individualPdfBytes).toBe(4 * 1024 * 1024);
  expect(DEFAULT_QUOTA.individualArtworkBytes).toBe(400_000);
  expect(DEFAULT_QUOTA.sourceDocSoftBytes).toBe(50 * 1024 * 1024);
  expect(DEFAULT_QUOTA.sourceDocHardBytes).toBe(100 * 1024 * 1024);
  expect(DEFAULT_QUOTA.artworkSoftBytes).toBe(16 * 1024 * 1024);
  expect(DEFAULT_QUOTA.artworkHardBytes).toBe(32 * 1024 * 1024);
  expect(DEFAULT_QUOTA.temporaryHardBytes).toBe(32 * 1024 * 1024);
  // owner-rejected 1 GiB hard NOT used
  expect(DEFAULT_QUOTA.sourceDocHardBytes).not.toBe(1024 * 1024 * 1024);
});

it("configurable env overrides (not per-request bypass)", () => {
  const cfg = storageQuotaConfig({ ...process.env, PANAM_QUOTA_SOURCE_HARD_BYTES: "123" });
  expect(cfg.sourceDocHardBytes).toBe(123);
  expect(storageQuotaConfig({ ...process.env, PANAM_QUOTA_SOURCE_HARD_BYTES: "x" }).sourceDocHardBytes).toBe(100 * 1024 * 1024);
});

it("below-limit ok", () => {
  expect(evaluateQuota("source_document", 50, 40, small).ok).toBe(true);
});

it("exact-limit boundary ok (<= hard); over rejected", () => {
  expect(evaluateQuota("source_document", 100, 100, small).ok).toBe(true); // exactly hard
  expect(evaluateQuota("source_document", 100, 100, small).hardExceeded).toBe(false);
  expect(evaluateQuota("source_document", 150, 100, small).ok).toBe(false);
  expect(evaluateQuota("source_document", 150, 100, small).hardExceeded).toBe(true);
});

it("soft warning without hard rejection", () => {
  const c = evaluateQuota("source_document", 120, 10, small);
  expect(c.softExceeded).toBe(true);
  expect(c.hardExceeded).toBe(false);
  expect(c.ok).toBe(true);
});

it("net incoming; replacement counts only delta; deletion (negative) never hard-blocks", () => {
  // replacement larger counts only +delta over removed
  expect(evaluateQuota("artwork", 150, 50, small).ok).toBe(true); // 150+50=200
  expect(evaluateQuota("artwork", 150, 51, small).ok).toBe(false);
  // source deletion / quota recovery: incoming<=0 not considered storage-increasing
  expect(evaluateQuota("source_document", 500, 0, small).ok).toBe(true);
  expect(evaluateQuota("source_document", 500, -50, small).ok).toBe(true); // not blocked
});

it("category selection", () => {
  expect(evaluateQuota("artwork", 0, 200, small).ok).toBe(true); // artwork hard=200
  expect(evaluateQuota("artwork", 0, 201, small).ok).toBe(false);
  expect(evaluateQuota("temporary", 0, 200, small).ok).toBe(true);
  expect(evaluateQuota("temporary", 0, 201, small).ok).toBe(false);
});

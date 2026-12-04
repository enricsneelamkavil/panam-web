/**
 * Settings row — `09` §5.3, D-22.
 *
 * Exactly one row (`id: "app"`). `localStorage` is never used for settings.
 * `get()` never writes: on a fresh database (row not yet seeded by
 * `openDatabase`) it returns `defaultSettings(now)` so reads are always safe.
 *
 * The v1 backup carries only four newline-joined lists; `applyV1Lists`
 * merges exactly those and leaves every other key at its current/app default
 * (`09` §14.1 default map).
 */

import type { Settings, V1SettingsLists } from "@/domain/models/supporting";
import { defaultSettings } from "@/domain/models/supporting";

import type { RepoContext } from "./run";
import { write } from "./run";

export type SettingsRepository = {
  /** Current row, or app defaults when the row is absent (never writes). */
  get(): Promise<Settings>;
  /** Merge-patches the row, refreshing `updatedAt`. */
  update(patch: Partial<Omit<Settings, "id" | "updatedAt">>): Promise<Settings>;
  /** Full-row replace — used by restore, never by user edits. */
  replace(entity: Settings): Promise<void>;
  /** v1 import: only the four lists from `SettingsBackup`. */
  applyV1Lists(lists: V1SettingsLists): Promise<Settings>;
};

export function settingsRepository(ctx: RepoContext): SettingsRepository {
  const { db } = ctx;

  async function current(): Promise<Settings> {
    const existing = await db.settings.get("app");
    if (!existing) return defaultSettings(ctx.now());
    // Rows created before FP-1.1 may lack `onboardingCompleted`; normalize in-memory.
    return { ...existing, onboardingCompleted: existing.onboardingCompleted ?? false };
  }

  return {
    get: current,

    async update(patch) {
      return write(ctx, async () => {
        const existing = await current();
        const next: Settings = { ...existing, ...patch, updatedAt: ctx.now() };
        await db.settings.put(next);
        return next;
      });
    },

    async replace(entity) {
      await write(ctx, () => db.settings.put(entity));
    },

    async applyV1Lists(lists) {
      return write(ctx, async () => {
        const existing = await current();
        const next: Settings = {
          ...existing,
          gmailSenderTerms: lists.gmailSenderTerms,
          gmailStatementSenderTerms: lists.gmailStatementSenderTerms,
          gmailDematSenderTerms: lists.gmailDematSenderTerms,
          knownUPIApps: lists.knownUPIApps,
          ...(lists.upiLogos && { upiLogos: lists.upiLogos }),
          updatedAt: ctx.now(),
        };
        await db.settings.put(next);
        return next;
      });
    },
  };
}

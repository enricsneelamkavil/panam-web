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
import { applyOwnerSettings, settingsFields } from "../settings-boundary";

import type { RepoContext } from "./run";
import { write } from "./run";

export type SettingsRepository = {
  /** Current row, or app defaults when the row is absent (never writes). */
  get(): Promise<Settings>;
  /** Merge-patches the row, refreshing `updatedAt`. */
  update(patch: Partial<Omit<Settings, "id" | "updatedAt">>): Promise<Settings>;
  /** Install owner preferences while retaining the current device's preferences. */
  applyOwner(entity: Settings): Promise<void>;
  /** v1 import: only the four lists from `SettingsBackup`. */
  applyV1Lists(lists: V1SettingsLists): Promise<Settings>;
};

/** Caller owns the transaction. Incoming sync writes must stay outside the outbox. */
export async function putOwnerSettings({ db, now }: RepoContext, incoming: Settings) {
  const instant = now();
  const local = (await db.settings.get("app")) ?? defaultSettings(instant);
  await db.settings.put(applyOwnerSettings(local, incoming, instant));
}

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
        const next: Settings = { ...existing, updatedAt: ctx.now() };
        for (const field of [
          ...settingsFields.owner,
          ...settingsFields.device,
          ...settingsFields.obsolete,
        ]) {
          if (Object.hasOwn(patch, field) && (field === "upiLogos" || patch[field] !== undefined))
            Object.assign(next, { [field]: patch[field] });
        }
        await db.settings.put(next);
        return next;
      });
    },

    async applyOwner(entity) {
      await write(ctx, () => putOwnerSettings(ctx, entity));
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

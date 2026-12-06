/**
 * Repository write scope — every mutation in `src/data` runs through `write`
 * (`09` §6.4, D-24).
 *
 * `write` opens one Dexie `rw` transaction over *all* stores. Because the
 * scope is identical for every command, a nested call simply joins the
 * enclosing transaction, so a multi-command `UnitOfWork` commits or aborts as
 * one unit. When the callback throws, Dexie aborts the transaction and the
 * error propagates to the caller — never swallowed inside the transaction,
 * because a caught error would still doom the outer transaction while
 * pretending to continue.
 *
 * Reads do not need `write`; Dexie wraps single requests in their own
 * read-only transactions automatically.
 */

import type { BaseEntity, Draft, Instant } from "@/domain/models/entities";
import { newId } from "@/lib/ids";

import { ALL_STORES, type PanamDatabase } from "../db/schema";

import { isCloudDatabase, recordCloudWrite } from "./sync-outbox";

export type Clock = () => Instant;

export type RepoOptions = {
  /** Stable device identity for D-24 sync fields. */
  deviceId?: string;
  /** Injectable clock (tests and import use a fixed instant). */
  now?: Clock;
};

export type RepoContext = {
  db: PanamDatabase;
  deviceId: string;
  now: Clock;
};

export function createRepoContext(db: PanamDatabase, options: RepoOptions = {}): RepoContext {
  return {
    db,
    deviceId: options.deviceId ?? "web",
    now: options.now ?? (() => Date.now()),
  };
}

/**
 * Runs `fn` inside a single `rw` transaction covering every store.
 * Nested invocations join the outer transaction (verified in
 * `unit-of-work.test.ts`).
 */
export function write<T>(ctx: RepoContext, fn: () => Promise<T> | T): Promise<T> {
  return isCloudDatabase(ctx.db)
    ? recordCloudWrite(ctx.db, fn)
    : ctx.db.transaction("rw", [...ALL_STORES], fn);
}

/**
 * Assigns identity/timestamps to an entity draft (D-24 fields).
 * Used by `create`; import/restore write full entities verbatim instead.
 */
export function withIdentity<T extends BaseEntity>(ctx: RepoContext, draft: Draft<T>): T {
  const now = ctx.now();
  return { ...draft, id: newId(), createdAt: now, updatedAt: now, deviceId: ctx.deviceId } as T;
}

/** Touches `updatedAt` on an existing entity inside a write. */
export function touched<T extends BaseEntity>(ctx: RepoContext, entity: T): T {
  return { ...entity, updatedAt: ctx.now() };
}

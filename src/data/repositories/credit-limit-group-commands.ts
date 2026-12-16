/**
 * Credit-limit group lifecycle commands — CC2-A.
 *
 * Group and membership operations are configuration changes, not financial
 * transactions. They never mutate balances, transactions, events, statements,
 * dues, EMIs, card payments, income or expense (CC-P10). They only repoint
 * `Account.creditLimitGroupId` and mutate group metadata.
 *
 * All commands run inside a single Dexie `rw` transaction via `write` (which
 * covers ALL_STORES). Any failure aborts the transaction and rolls back
 * completely. Cloud (authenticated) workspaces are rejected until CC2-B
 * provides a supported sync contract (CC2-A §6).
 *
 * Note: repository write methods (e.g. `uow.accounts.update`) internally call
 * `write`, which nests a second transaction inside an enclosing `write`.
 * fake-indexeddb rejects that nesting with `PrematureCommitError`, so writes
 * here go straight through `ctx.db` inside a single `write` callback.
 */

import type { Account, CreditLimitGroup, UUID } from "@/domain/models/entities";
import { err, ok, toAppError, type AppError, type Result } from "@/lib/result";
import { isCloudDatabase } from "../db/track-writes";

import { touched, type RepoContext } from "./run";
import { write } from "./run";

function cloudUnsupported(): AppError {
  return {
    kind: "storage",
    code: "creditLimitGroup.cloud-unsupported",
    message: "Shared credit-limit groups are not supported on this workspace yet.",
  };
}

function notFound(entity: string): AppError {
  return {
    kind: "not-found",
    code: "creditLimitGroup.not-found",
    message: `${entity} not found.`,
  };
}

function storageUnavailable(message: string): AppError {
  return {
    kind: "storage",
    code: "creditLimitGroup.storage-unavailable",
    message,
  };
}

/** Guard: lifecycle mutations are local-only until CC2-B. */
function assertLocalWorkspace(ctx: RepoContext): AppError | null {
  if (isCloudDatabase(ctx.db)) return cloudUnsupported();
  return null;
}

function assertValidLimit(limit: number): AppError | null {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    return {
      kind: "validation",
      code: "creditLimitGroup.invalid-limit",
      message: "The credit limit must be a non-negative whole number.",
      field: "creditLimitMinor",
    };
  }
  return null;
}

/** Read a credit card account. Returns not-found or not-credit-card errors. */
async function readCard(
  ctx: RepoContext,
  accountId: UUID,
): Promise<{ account: Account | null; error: AppError | null }> {
  const account = await ctx.db.accounts.get(accountId);
  if (!account) return { account: null, error: notFound("Account") };
  if (account.type !== "creditCard") {
    return {
      account: null,
      error: {
        kind: "validation",
        code: "creditLimitGroup.not-credit-card",
        message: "Only credit cards can belong to a shared credit-limit group.",
        field: "accountId",
      },
    };
  }
  return { account, error: null };
}

/** Read a credit-limit group. Returns not-found when absent. */
async function readGroup(
  ctx: RepoContext,
  groupId: UUID,
): Promise<{ group: CreditLimitGroup | null; error: AppError | null }> {
  const group = await ctx.db.creditLimitGroups.get(groupId);
  if (!group) return { group: null, error: notFound("Credit-limit group") };
  return { group, error: null };
}

/** Count members of a group. */
async function countMembers(ctx: RepoContext, groupId: UUID): Promise<number> {
  return ctx.db.accounts.where("creditLimitGroupId").equals(groupId).count();
}

/** Create a group with an explicitly confirmed limit. */
export async function createGroup(
  ctx: RepoContext,
  input: { readonly name: string; readonly creditLimitMinor: number },
): Promise<Result<CreditLimitGroup>> {
  const guard = assertLocalWorkspace(ctx);
  if (guard) return err(guard);

  const limitErr = assertValidLimit(input.creditLimitMinor);
  if (limitErr) return err(limitErr);

  try {
    const group = await write(ctx, async () => {
      const now = ctx.now();
      const entity: CreditLimitGroup = {
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        deviceId: ctx.deviceId,
        name: input.name,
        creditLimitMinor: input.creditLimitMinor,
      };
      await ctx.db.creditLimitGroups.put(entity);
      return entity;
    });
    return ok(group);
  } catch (thrown) {
    return err(toAppError(thrown, storageUnavailable("Could not create the credit-limit group.")));
  }
}

/** Update a group's name and/or authoritative limit. */
export async function updateGroup(
  ctx: RepoContext,
  groupId: UUID,
  patch: { readonly name?: string; readonly creditLimitMinor?: number },
): Promise<Result<CreditLimitGroup>> {
  const guard = assertLocalWorkspace(ctx);
  if (guard) return err(guard);

  if (patch.creditLimitMinor !== undefined) {
    const limitErr = assertValidLimit(patch.creditLimitMinor);
    if (limitErr) return err(limitErr);
  }

  try {
    const group = await write(ctx, async () => {
      const existing = await ctx.db.creditLimitGroups.get(groupId);
      if (!existing) throw notFound("Credit-limit group");
      const next = touched(ctx, {
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.creditLimitMinor !== undefined ? { creditLimitMinor: patch.creditLimitMinor } : {}),
      });
      await ctx.db.creditLimitGroups.put(next);
      return next;
    });
    return ok(group);
  } catch (thrown) {
    return err(toAppError(thrown, storageUnavailable("Could not update the credit-limit group.")));
  }
}

/**
 * Add an eligible credit-card account to a group.
 *
 * The card must not already belong to a group. Its balance and all financial
 * records are preserved — only `creditLimitGroupId` is repointed.
 */
export async function addMember(
  ctx: RepoContext,
  groupId: UUID,
  accountId: UUID,
): Promise<Result<void>> {
  const guard = assertLocalWorkspace(ctx);
  if (guard) return err(guard);

  try {
    await write(ctx, async () => {
      const { error: gErr } = await readGroup(ctx, groupId);
      if (gErr) throw gErr;
      const { account, error: aErr } = await readCard(ctx, accountId);
      if (aErr) throw aErr;
      if (!account) throw notFound("Account");

      // A card may belong to only one group.
      if (account.creditLimitGroupId !== undefined) {
        throw {
          kind: "validation",
          code: "creditLimitGroup.already-member",
          message: "This card already belongs to a credit-limit group.",
          field: "accountId",
        } as AppError;
      }

      // Owner-scoped referential integrity: group and card are in the same
      // workspace (single database), so the reference is inherently local.
      await ctx.db.accounts.put(
        touched(ctx, { ...account, creditLimitGroupId: groupId }),
      );
    });
    return ok(undefined);
  } catch (thrown) {
    return err(toAppError(thrown, storageUnavailable("Could not add the card to the group.")));
  }
}

/**
 * Remove a member from a group.
 *
 * Requires an explicitly confirmed independent limit (`independentLimitMinor`)
 * or an unknown limit (omitted). Never silently reactivates a stale historical
 * independent limit.
 */
export async function removeMember(
  ctx: RepoContext,
  groupId: UUID,
  accountId: UUID,
  options: { readonly independentLimitMinor?: number },
): Promise<Result<void>> {
  const guard = assertLocalWorkspace(ctx);
  if (guard) return err(guard);

  if (options.independentLimitMinor !== undefined) {
    const limitErr = assertValidLimit(options.independentLimitMinor);
    if (limitErr) return err(limitErr);
  }

  try {
    await write(ctx, async () => {
      const { error: gErr } = await readGroup(ctx, groupId);
      if (gErr) throw gErr;
      const { account, error: aErr } = await readCard(ctx, accountId);
      if (aErr) throw aErr;
      if (!account) throw notFound("Account");

      // The card must be a member of this group.
      if (account.creditLimitGroupId !== groupId) {
        throw {
          kind: "validation",
          code: "creditLimitGroup.not-member",
          message: "This card is not a member of the specified group.",
          field: "accountId",
        } as AppError;
      }

      // Never silently reactivate a stale historical independent limit: the
      // caller must explicitly confirm one, or the card becomes independent
      // with an unknown limit.
      const next: Account = { ...account };
      if (options.independentLimitMinor !== undefined) {
        next.creditLimitMinor = options.independentLimitMinor;
      }
      delete next.creditLimitGroupId;
      await ctx.db.accounts.put(touched(ctx, next));

      // Removing the final member removes the empty group atomically.
      const remaining = await countMembers(ctx, groupId);
      if (remaining === 0) {
        await ctx.db.creditLimitGroups.delete(groupId);
      }
    });
    return ok(undefined);
  } catch (thrown) {
    return err(toAppError(thrown, storageUnavailable("Could not remove the card from the group.")));
  }
}

/** Move a member between groups. Preserves all financial records. */
export async function moveMember(
  ctx: RepoContext,
  accountId: UUID,
  fromGroupId: UUID,
  toGroupId: UUID,
): Promise<Result<void>> {
  const guard = assertLocalWorkspace(ctx);
  if (guard) return err(guard);

  if (fromGroupId === toGroupId) {
    return err({
      kind: "validation",
      code: "creditLimitGroup.same-group",
      message: "The source and destination groups must differ.",
      field: "toGroupId",
    });
  }

  try {
    await write(ctx, async () => {
      const { account, error: aErr } = await readCard(ctx, accountId);
      if (aErr) throw aErr;
      if (!account) throw notFound("Account");

      // The card must be a member of the source group.
      if (account.creditLimitGroupId !== fromGroupId) {
        throw {
          kind: "validation",
          code: "creditLimitGroup.not-member",
          message: "This card is not a member of the source group.",
          field: "accountId",
        } as AppError;
      }

      const toGroup = await ctx.db.creditLimitGroups.get(toGroupId);
      if (!toGroup) throw notFound("Credit-limit group");

      const next: Account = { ...account };
      next.creditLimitGroupId = toGroupId;
      await ctx.db.accounts.put(touched(ctx, next));

      // If the source group is now empty, remove it atomically.
      const remaining = await countMembers(ctx, fromGroupId);
      if (remaining === 0) {
        await ctx.db.creditLimitGroups.delete(fromGroupId);
      }
    });
    return ok(undefined);
  } catch (thrown) {
    return err(toAppError(thrown, storageUnavailable("Could not move the card between groups.")));
  }
}

/** Dissolve a group: removes all members and deletes the group. Does not redistribute its limit. */
export async function dissolveGroup(
  ctx: RepoContext,
  groupId: UUID,
): Promise<Result<void>> {
  const guard = assertLocalWorkspace(ctx);
  if (guard) return err(guard);

  try {
    await write(ctx, async () => {
      const group = await ctx.db.creditLimitGroups.get(groupId);
      if (!group) throw notFound("Credit-limit group");

      // Clear every member's group reference; no automatic independent limit is
      // restored (members become independent with unknown limits unless the
      // caller separately confirms one).
      const members = await ctx.db.accounts
        .where("creditLimitGroupId")
        .equals(groupId)
        .toArray();
      for (const member of members) {
        const next: Account = { ...member };
        delete next.creditLimitGroupId;
        await ctx.db.accounts.put(touched(ctx, next));
      }

      await ctx.db.creditLimitGroups.delete(groupId);
    });
    return ok(undefined);
  } catch (thrown) {
    return err(toAppError(thrown, storageUnavailable("Could not dissolve the credit-limit group.")));
  }
}

/**
 * Delete a card account that belongs to a group.
 *
 * The account is removed; if it was the final group member the empty group is
 * removed atomically. All other financial records tied to the account are
 * nullified by `accountsRepository.remove` (transactions kept, references
 * nullified) per `03-data-models.md` §4.
 */
export async function deleteCard(
  ctx: RepoContext,
  accountId: UUID,
): Promise<Result<void>> {
  const guard = assertLocalWorkspace(ctx);
  if (guard) return err(guard);

  try {
    await write(ctx, async () => {
      const account = await ctx.db.accounts.get(accountId);
      if (!account) throw notFound("Account");
      if (account.type !== "creditCard") {
        throw {
          kind: "validation",
          code: "creditLimitGroup.not-credit-card",
          message: "Only credit cards can belong to a shared credit-limit group.",
          field: "accountId",
        } as AppError;
      }

      const groupId = account.creditLimitGroupId;
      await ctx.db.accounts.delete(accountId);

      // If the card was the final member, remove the now-empty group.
      if (groupId !== undefined) {
        const remaining = await countMembers(ctx, groupId);
        if (remaining === 0) {
          await ctx.db.creditLimitGroups.delete(groupId);
        }
      }
    });
    return ok(undefined);
  } catch (thrown) {
    return err(toAppError(thrown, storageUnavailable("Could not delete the card.")));
  }
}

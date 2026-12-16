import type { Account, CreditLimitGroup, UUID } from "@/domain/models/entities";
import { validCreditLimit } from "@/domain/services/card";
import { err, ok, toAppError, validationError, type AppError, type Result } from "@/lib/result";

import { accountsRepository, removeEmptyCreditLimitGroup } from "./accounts";
import { touched, withIdentity, write, type RepoContext } from "./run";
import { initialDigestKey, isCloudDatabase } from "./sync-outbox";

function notFound(entity: string): AppError {
  return { kind: "not-found", code: "creditLimitGroup.not-found", message: `${entity} not found.` };
}

async function configure<T>(ctx: RepoContext, change: () => Promise<T>): Promise<Result<T>> {
  try {
    return ok(
      await write(ctx, async () => {
        if (isCloudDatabase(ctx.db) && !(await ctx.db.meta.get(initialDigestKey)))
          throw validationError(
            "creditLimitGroup.workspace-required",
            "Open the authenticated workspace first.",
          );
        return change();
      }),
    );
  } catch (error) {
    return err(
      toAppError(error, {
        kind: "storage",
        code: "creditLimitGroup.storage-unavailable",
        message: "Could not save the shared credit-limit configuration.",
      }),
    );
  }
}

function assertLimit(limit: number) {
  if (!validCreditLimit(limit))
    throw validationError(
      "creditLimitGroup.invalid-limit",
      "The credit limit must be a non-negative whole number.",
      "creditLimitMinor",
    );
}

async function readCard(ctx: RepoContext, id: UUID) {
  const account = await ctx.db.accounts.get(id);
  if (!account || account.deletedAt !== undefined) throw notFound("Account");
  if (account.type !== "creditCard")
    throw validationError(
      "creditLimitGroup.not-credit-card",
      "Only credit cards can join a group.",
    );
  return account;
}

async function readGroup(ctx: RepoContext, id: UUID) {
  const group = await ctx.db.creditLimitGroups.get(id);
  if (!group || group.deletedAt !== undefined) throw notFound("Credit-limit group");
  return group;
}

function assertIndependent(card: Account) {
  if (card.creditLimitGroupId !== undefined)
    throw validationError(
      "creditLimitGroup.already-member",
      "This card already belongs to a group.",
    );
}

function assertMember(card: Account, groupId: UUID) {
  if (card.creditLimitGroupId !== groupId)
    throw validationError(
      "creditLimitGroup.not-member",
      "This card is not a member of this group.",
    );
}

function join(ctx: RepoContext, card: Account, groupId: UUID) {
  return ctx.db.accounts.put(touched(ctx, { ...card, creditLimitGroupId: groupId }));
}

function leave(ctx: RepoContext, card: Account, limit: number | null) {
  const next = { ...card };
  delete next.creditLimitGroupId;
  if (limit === null) delete next.creditLimitMinor;
  else next.creditLimitMinor = limit;
  return ctx.db.accounts.put(touched(ctx, next));
}

/** Creates a facility and assigns its first members in one local write and sync command. */
export function createGroup(
  ctx: RepoContext,
  input: {
    readonly name: string;
    readonly creditLimitMinor: number;
    readonly memberAccountIds: readonly UUID[];
  },
): Promise<Result<CreditLimitGroup>> {
  return configure(ctx, async () => {
    const { name, creditLimitMinor, memberAccountIds } = input;
    assertLimit(creditLimitMinor);
    if (!memberAccountIds.length || new Set(memberAccountIds).size !== memberAccountIds.length)
      throw validationError(
        "creditLimitGroup.members",
        "Select one or more distinct credit cards.",
      );
    const cards = await Promise.all(memberAccountIds.map((id) => readCard(ctx, id)));
    cards.forEach(assertIndependent);
    const group = withIdentity<CreditLimitGroup>(ctx, { name, creditLimitMinor });
    await ctx.db.creditLimitGroups.add(group);
    for (const card of cards) await join(ctx, card, group.id);
    return group;
  });
}

export function updateGroup(
  ctx: RepoContext,
  groupId: UUID,
  patch: { readonly name?: string; readonly creditLimitMinor?: number },
): Promise<Result<CreditLimitGroup>> {
  return configure(ctx, async () => {
    const current = await readGroup(ctx, groupId);
    const next = touched(ctx, {
      ...current,
      name: patch.name ?? current.name,
      creditLimitMinor: patch.creditLimitMinor ?? current.creditLimitMinor,
    });
    assertLimit(next.creditLimitMinor);
    await ctx.db.creditLimitGroups.put(next);
    return next;
  });
}

export function addMember(ctx: RepoContext, groupId: UUID, accountId: UUID): Promise<Result<void>> {
  return configure(ctx, async () => {
    await readGroup(ctx, groupId);
    const card = await readCard(ctx, accountId);
    assertIndependent(card);
    await join(ctx, card, groupId);
  });
}

/** Pass null to leave the independent limit unknown. */
export function removeMember(
  ctx: RepoContext,
  groupId: UUID,
  accountId: UUID,
  options: { readonly independentLimitMinor: number | null },
): Promise<Result<void>> {
  return configure(ctx, async () => {
    if (options.independentLimitMinor !== null) assertLimit(options.independentLimitMinor);
    await readGroup(ctx, groupId);
    const card = await readCard(ctx, accountId);
    assertMember(card, groupId);
    await leave(ctx, card, options.independentLimitMinor);
    await removeEmptyCreditLimitGroup(ctx, groupId);
  });
}

export function moveMember(
  ctx: RepoContext,
  accountId: UUID,
  fromGroupId: UUID,
  toGroupId: UUID,
): Promise<Result<void>> {
  return configure(ctx, async () => {
    if (fromGroupId === toGroupId)
      throw validationError("creditLimitGroup.same-group", "Choose a different destination group.");
    await readGroup(ctx, fromGroupId);
    await readGroup(ctx, toGroupId);
    const card = await readCard(ctx, accountId);
    assertMember(card, fromGroupId);
    await join(ctx, card, toGroupId);
    await removeEmptyCreditLimitGroup(ctx, fromGroupId);
  });
}

export function dissolveGroup(ctx: RepoContext, groupId: UUID): Promise<Result<void>> {
  return configure(ctx, async () => {
    await readGroup(ctx, groupId);
    const members = await ctx.db.accounts.where("creditLimitGroupId").equals(groupId).toArray();
    for (const card of members) await leave(ctx, card, null);
    await ctx.db.creditLimitGroups.delete(groupId);
  });
}

/** Use the same account deletion and reference cleanup as the Accounts module. */
export function deleteCard(ctx: RepoContext, accountId: UUID): Promise<Result<void>> {
  return configure(ctx, async () => {
    await readCard(ctx, accountId);
    await accountsRepository(ctx).remove(accountId);
  });
}

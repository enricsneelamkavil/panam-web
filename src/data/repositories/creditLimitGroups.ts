import type { Account, CreditLimitGroup, UUID } from "@/domain/models/entities";

import type { RepoContext } from "./run";

export type CreditLimitGroupsRepository = {
  get(id: UUID): Promise<CreditLimitGroup | null>;
  list(): Promise<CreditLimitGroup[]>;
  members(groupId: UUID): Promise<Account[]>;
};

/** Writes use the shared credit-limit lifecycle commands. */
export function creditLimitGroupsRepository({ db }: RepoContext): CreditLimitGroupsRepository {
  return {
    async get(id) {
      return (await db.creditLimitGroups.get(id)) ?? null;
    },
    list: () => db.creditLimitGroups.toArray(),
    members: (groupId) => db.accounts.where("creditLimitGroupId").equals(groupId).toArray(),
  };
}

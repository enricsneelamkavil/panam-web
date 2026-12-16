/**
 * `UnitOfWork` — `10` Phase 2 deliverable, `09` §6.4.
 *
 * Every multi-step write runs inside `runUnitOfWork`, which opens **one**
 * Dexie `rw` transaction over all stores. Repository commands opened from the
 * returned facade use the same context, so their nested `write()` calls join
 * that transaction (verified: Dexie nests identical scopes). The unit commits
 * only when the callback resolves; any throw aborts the transaction and no
 * row survives — including a tab kill mid-import, which IndexedDB handles by
 * aborting the open transaction.
 *
 * Rules for callbacks:
 *
 * - never catch-and-continue inside the callback: a caught error still dooms
 *   the transaction, so failures must propagate to `runUnitOfWork`;
 * - non-IndexedDB async work (encryption, network) belongs *outside* the
 *   callback — an idle transaction auto-commits while it waits.
 */

import type { RepoContext, RepoOptions } from "./run";
import { createRepoContext, write } from "./run";
import {
  accountMappingsRepository,
  paymentMappingsRepository,
  type MappingRepository,
} from "./account-mappings";
import { accountsRepository, type AccountsRepository } from "./accounts";
import { creditLimitGroupsRepository, type CreditLimitGroupsRepository } from "./creditLimitGroups";
import { categoriesRepository, type CategoriesRepository } from "./categories";
import { transactionsRepository, type TransactionsRepository } from "./transactions";
import { peopleRepository, type PeopleRepository } from "./people";
import {
  lendingEntriesRepository,
  splitAllocationsRepository,
  type LendingEntriesRepository,
  type SplitAllocationsRepository,
} from "./lending";
import {
  recurringPaymentsRepository,
  recurringOccurrencesRepository,
  type RecurringPaymentsRepository,
  type RecurringOccurrencesRepository,
} from "./recurring";
import {
  investmentsRepository,
  investmentOccurrencesRepository,
  type InvestmentsRepository,
  type InvestmentOccurrencesRepository,
} from "./investments";
import {
  creditCardEmisRepository,
  emiInstallmentsRepository,
  loansRepository,
  loanInstallmentsRepository,
  type CreditCardEmisRepository,
  type EmiInstallmentsRepository,
  type LoansRepository,
  type LoanInstallmentsRepository,
} from "./loans";
import { cardPaymentsRepository, type CardPaymentsRepository } from "./cardPayments";
import { settingsRepository, type SettingsRepository } from "./settings";
import { rebuildEvents } from "./events";
import type { PanamDatabase } from "../db/schema";

export type UnitOfWork = {
  ctx: RepoContext;
  accounts: AccountsRepository;
  creditLimitGroups: CreditLimitGroupsRepository;
  categories: CategoriesRepository;
  transactions: TransactionsRepository;
  people: PeopleRepository;
  lendingEntries: LendingEntriesRepository;
  splitAllocations: SplitAllocationsRepository;
  recurringPayments: RecurringPaymentsRepository;
  recurringOccurrences: RecurringOccurrencesRepository;
  investments: InvestmentsRepository;
  investmentOccurrences: InvestmentOccurrencesRepository;
  creditCardEMIs: CreditCardEmisRepository;
  emiInstallments: EmiInstallmentsRepository;
  loans: LoansRepository;
  loanInstallments: LoanInstallmentsRepository;
  cardPayments: CardPaymentsRepository;
  settings: SettingsRepository;
  accountMappings: MappingRepository;
  paymentMappings: MappingRepository;
  /** Full projection regeneration (`D-01`), inside the current transaction. */
  rebuildEvents(): Promise<{ inserted: number }>;
};

/** Builds the facade over an existing context (no transaction yet). */
export function createUnitOfWork(ctx: RepoContext): UnitOfWork {
  return {
    ctx,
    accounts: accountsRepository(ctx),
    creditLimitGroups: creditLimitGroupsRepository(ctx),
    categories: categoriesRepository(ctx),
    transactions: transactionsRepository(ctx),
    people: peopleRepository(ctx),
    lendingEntries: lendingEntriesRepository(ctx),
    splitAllocations: splitAllocationsRepository(ctx),
    recurringPayments: recurringPaymentsRepository(ctx),
    recurringOccurrences: recurringOccurrencesRepository(ctx),
    investments: investmentsRepository(ctx),
    investmentOccurrences: investmentOccurrencesRepository(ctx),
    creditCardEMIs: creditCardEmisRepository(ctx),
    emiInstallments: emiInstallmentsRepository(ctx),
    loans: loansRepository(ctx),
    loanInstallments: loanInstallmentsRepository(ctx),
    cardPayments: cardPaymentsRepository(ctx),
    settings: settingsRepository(ctx),
    accountMappings: accountMappingsRepository(ctx),
    paymentMappings: paymentMappingsRepository(ctx),
    rebuildEvents: () => rebuildEvents(ctx),
  };
}

/** Convenience: context + facade for a database and options. */
export function unitOfWorkFor(db: PanamDatabase, options?: RepoOptions): UnitOfWork {
  return createUnitOfWork(createRepoContext(db, options));
}

/**
 * Runs `fn` inside a single all-store transaction and returns its result.
 * Throwing (or a tab kill) rolls the whole unit back.
 */
export async function runUnitOfWork<T>(
  ctx: RepoContext,
  fn: (uow: UnitOfWork) => Promise<T> | T,
): Promise<T> {
  const uow = createUnitOfWork(ctx);
  return write(ctx, () => fn(uow));
}

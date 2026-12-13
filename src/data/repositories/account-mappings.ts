/**
 * Confirmed mapping repository — FI2.6 / FI2.7.
 *
 * Owner-confirmed mappings from masked payment-identity evidence to an existing
 * Panam account. Mappings live on a single settings row, so they ride the
 * existing settings persistence, v2 backup/restore (`applyOwner`), and the
 * cloud settings sync paths. No new Dexie store or backend migration is
 * required for the local baseline.
 *
 * A mapping is created or replaced only through explicit user confirmation. It
 * is never learned from an unconfirmed suggestion, an unsuccessful extraction,
 * an ambiguous match, or a sender default. Full account/card numbers are never
 * stored; masked last-four digits are sufficient.
 *
 * Two settings groups share this implementation without conflating identity
 * domains:
 *
 * - `accountMappings` (FI2.6): statement-source account → Panam account.
 * - `paymentMappings` (FI2.7): transaction payment-method → Panam account.
 *
 * Statement-source identity and transaction payment identity are distinct
 * domains, so they are stored under separate settings keys even though the
 * repository logic and the `AccountMapping` shape are shared.
 */

import type { Account, AccountType, Instant, UUID } from "@/domain/models/entities";
import type { AccountMapping, AccountMappingSource } from "@/domain/models/supporting";
import { err, ok, type AppError, type Result, validationError } from "@/lib/result";
import { newId } from "@/lib/ids";

import type { RepoContext } from "./run";
import { accountsRepository } from "./accounts";
import { settingsRepository } from "./settings";

/** Accounts a statement or payment may be mapped to. */
type MappableAccountType = Extract<AccountType, "bank" | "creditCard">;

/** Error codes surfaced to the UI. Safe to display; never contains financial data. */
const codes = {
  insufficientEvidence: "mapping.insufficient-evidence",
  targetNotFound: "mapping.target-not-found",
  targetIncompatible: "mapping.target-incompatible",
  conflictingMapping: "mapping.conflicting-mapping",
  mappingNotFound: "mapping.not-found",
} as const;

/** Normalises a source field into a stable, comparable form. */
function normalise(value: string | null): string {
  return (value ?? "").trim().toLowerCase();
}

/** Valid masked last-four digits: exactly four digits and nothing else. Never a full number. */
function validLastFour(digits: string | null): digits is string {
  return typeof digits === "string" && /^\d{4}$/.test(digits);
}

/**
 * Stable source-key from masked evidence only. Never a full account or card
 * number. Callers must establish `hasEvidence` before deriving a key; a source
 * without reliable masked evidence has no stable, reusable identity.
 */
export function sourceKey(source: AccountMappingSource): string {
  return `${normalise(source.institution)}|${source.accountType}|${source.lastFourDigits ?? ""}`;
}

/**
 * Reliable evidence sufficient to remember or persistently reuse a mapping.
 *
 * Weak evidence -- institution only, last-four only, sender only, or display
 * name only -- may support a suggestion but must never create a reusable
 * mapping or silently identify a financial account. Masked digits are not
 * globally unique; the key is scoped to this owner's settings row.
 */
export function hasEvidence(source: AccountMappingSource): boolean {
  return Boolean(source.institution?.trim()) && validLastFour(source.lastFourDigits);
}

function mappingError(code: (typeof codes)[keyof typeof codes], message: string): AppError {
  return validationError(code, message);
}

function makeMapping(
  source: AccountMappingSource,
  targetAccountId: UUID,
  confirmedAt: Instant,
): AccountMapping {
  return {
    id: newId(),
    sourceKey: sourceKey(source),
    institution: normalise(source.institution) ?? "",
    accountType: source.accountType,
    lastFourDigits: source.lastFourDigits ?? null,
    targetAccountId,
    confirmedAt,
  };
}

export type MappingRepository = {
  list(): Promise<AccountMapping[]>;
  get(id: UUID): Promise<AccountMapping | null>;
  findBySource(sourceKey: string): Promise<AccountMapping | null>;
  /** Candidate remembered mappings for a source (institution + masked last four). */
  findCandidates(institution: string | null, lastFourDigits: string | null): Promise<AccountMapping[]>;
  /**
   * Explicitly confirm a new mapping. Fails when evidence is insufficient, the
   * target is missing or incompatible, or an existing confirmed mapping for the
   * same source points to a different target (conflict — requires explicit
   * correction, never silent overwrite).
   */
  confirm(
    source: AccountMappingSource,
    targetAccountId: UUID,
    confirmedAt: Instant,
  ): Promise<Result<AccountMapping, AppError>>;
  /**
   * Explicitly correct an existing mapping (user actively chose a different
   * account). Overwrites any mapping for the same source after validating the
   * target.
   */
  correct(
    source: AccountMappingSource,
    targetAccountId: UUID,
    confirmedAt: Instant,
  ): Promise<Result<AccountMapping, AppError>>;
  remove(id: UUID): Promise<boolean>;
  /** Target exists, is not deleted, and matches the mapping's account type. */
  validateTarget(
    targetAccountId: UUID,
    accountType: MappableAccountType,
  ): Promise<Result<Account, AppError>>;
};

/** Builds a mapping repository over a given settings key (`accountMappings` or `paymentMappings`). */
export function makeMappingsRepository(settingsKey: "accountMappings" | "paymentMappings", ctx: RepoContext): MappingRepository {
  const settings = settingsRepository(ctx);
  const accounts = accountsRepository(ctx);

  async function currentMappings(): Promise<AccountMapping[]> {
    return (await settings.get())[settingsKey];
  }

  async function persist(next: AccountMapping[]): Promise<void> {
    await settings.update({ [settingsKey]: next });
  }

  return {
    async list() {
      return currentMappings();
    },

    async get(id) {
      const mappings = await currentMappings();
      return mappings.find((m) => m.id === id) ?? null;
    },

    async findBySource(key) {
      const mappings = await currentMappings();
      return mappings.find((m) => m.sourceKey === key) ?? null;
    },
    /**
     * Candidate remembered mappings for a source. Matched by normalised
     * institution and masked last-four digits. Institution alone is weak
     * evidence and yields no candidates; a remembered mapping is only suggested
     * when both reliable evidence components are present. The caller resolves
     * ambiguity when more than one candidate is compatible; a single candidate
     * is a remembered suggestion, not an authorization.
     */
    async findCandidates(institution: string | null, lastFourDigits: string | null) {
      const mappings = await currentMappings();
      const key = normalise(institution);
      if (!key) return [];
      if (!validLastFour(lastFourDigits)) return [];
      return mappings.filter(
        (m) => m.institution === key && m.lastFourDigits === lastFourDigits,
      );
    },

    async validateTarget(targetAccountId, accountType) {
      const target = await accounts.get(targetAccountId);
      if (!target || target.deletedAt != null) {
        return err(mappingError(codes.targetNotFound, "Choose a financial account in this workspace."));
      }
      if (target.type !== accountType) {
        return err(
          mappingError(codes.targetIncompatible, "The selected account is not compatible with this statement."),
        );
      }
      return ok(target);
    },

    async confirm(source, targetAccountId, confirmedAt) {
      if (!hasEvidence(source)) {
        return err(mappingError(codes.insufficientEvidence, "The statement does not carry enough account evidence to remember."));
      }
      const target = await this.validateTarget(targetAccountId, source.accountType);
      if (!target.ok) return target;

      const existing = await this.findBySource(sourceKey(source));
      if (existing) {
        if (existing.targetAccountId === targetAccountId) return ok(existing);
        return err(
          mappingError(codes.conflictingMapping, "A different account is already remembered for this source. Confirm the change explicitly."),
        );
      }
      const next = makeMapping(source, targetAccountId, confirmedAt);
      await persist([...(await currentMappings()), next]);
      return ok(next);
    },

    async correct(source, targetAccountId, confirmedAt) {
      if (!hasEvidence(source)) {
        return err(mappingError(codes.insufficientEvidence, "The statement does not carry enough account evidence to remember."));
      }
      const target = await this.validateTarget(targetAccountId, source.accountType);
      if (!target.ok) return target;
      const updated = makeMapping(source, targetAccountId, confirmedAt);
      const next = (await currentMappings()).map((m) =>
        m.sourceKey === updated.sourceKey ? updated : m,
      );
      await persist(next);
      return ok(updated);
    },

    async remove(id) {
      const mappings = await currentMappings();
      const before = mappings.length;
      const next = mappings.filter((m) => m.id !== id);
      if (next.length === before) return false;
      await persist(next);
      return true;
    },
  };
}

/** Owner-confirmed statement source-account → Panam account mappings (FI2.6). */
export function accountMappingsRepository(ctx: RepoContext): MappingRepository {
  return makeMappingsRepository("accountMappings", ctx);
}

/** Owner-confirmed payment-method → Panam account mappings (FI2.7). */
export function paymentMappingsRepository(ctx: RepoContext): MappingRepository {
  return makeMappingsRepository("paymentMappings", ctx);
}

/**
 * Compatible account shape used by the safe account-selection contract. Only the
 * available identity evidence (account type + masked last-four digits) plus the
 * stable id is needed to judge whether a remembered target is unique.
 */
export type MappableAccountRef = {
  id: UUID;
  type: MappableAccountType;
  lastFourDigits?: string | undefined;
};

/**
 * Whether the target of a remembered mapping is distinguishable from every
 * other compatible account using available identity evidence (account type +
 * masked last-four digits).
 *
 * A remembered mapping alone is never sufficient for automatic selection:
 * masked digits are not globally unique, and `findCandidates` reports only
 * remembered mappings, not every account that could match the statement
 * evidence. The target is unambiguous only when no other account of the same
 * compatible type shares the same masked last-four digits.
 */
export function targetIsUnambiguous(
  mapping: AccountMapping,
  accounts: readonly MappableAccountRef[],
): boolean {
  if (!mapping.lastFourDigits) return false;
  return !accounts.some(
    (a) =>
      a.id !== mapping.targetAccountId &&
      a.type === mapping.accountType &&
      a.lastFourDigits === mapping.lastFourDigits,
  );
}

import { z } from "zod";
import { normalizeInvestmentDecimal } from "@/domain/investment-decimal";
import type {
  Account,
  Investment,
  InvestmentTransfer,
  InvestmentTransferEvidence,
} from "@/domain/models/entities";
import { compatibleTransferHoldings } from "@/domain/services/investment-disposals";
import { err, ok, validationError } from "@/lib/result";
import { sortedStringify } from "./backup/json";
import {
  investmentChargeSchema,
  investmentDecimalSchema,
  investmentEvidenceDateSchema,
  investmentPaiseSchema,
} from "./investment-acquisition";

const id = z.string().refine((value) => value.trim().length > 0);
const quantity = investmentDecimalSchema.refine((value) => value !== "0");
const transferInput = z.strictObject({
  id,
  sourceId: id,
  destinationId: id,
  transferredOn: investmentEvidenceDateSchema,
  sourceEvidence: z.string().min(1).exactOptional(),
  quantity,
  destinationStartsEmpty: z.literal(true).exactOptional(),
});

export const investmentTransfersSchema = z
  .array(
    transferInput.extend({
      sourceDisposalCount: z.number().int().nonnegative(),
      destinationDisposalCount: z.number().int().nonnegative(),
      allocations: z
        .array(
          z.strictObject({
            lotId: id,
            acquiredOn: investmentEvidenceDateSchema,
            quantity,
            grossAmountMinor: investmentPaiseSchema.exactOptional(),
            directCharges: z
              .strictObject({
                complete: z.boolean(),
                items: z.array(investmentChargeSchema),
              })
              .exactOptional(),
          }),
        )
        .min(1),
    }),
  )
  .min(1);

export function normalizeTransferEvidence(input: InvestmentTransferEvidence) {
  const units = normalizeInvestmentDecimal(input.quantity);
  if (!units.ok) return units;
  const evidence = transferInput.safeParse({ ...input, quantity: units.value });
  return evidence.success
    ? ok(evidence.data)
    : err(
        validationError(
          "investment.transfer-evidence",
          "Enter a valid transfer date and positive units.",
        ),
      );
}

export function preservesTransferEvidence(before: Investment, after: Investment | null): boolean {
  if (!before.transfers?.length) return true;
  if (
    !after ||
    after.deletedAt !== undefined ||
    before.accountId !== after.accountId ||
    before.isin !== after.isin ||
    before.instrumentType !== after.instrumentType
  )
    return false;

  const originalLots = new Map(before.acquisition?.lots.map((lot) => [lot.id, lot]));
  const nextLots = new Map(after.acquisition?.lots.map((lot) => [lot.id, lot]));
  return before.transfers.every(
    (transfer, index) =>
      sortedStringify(transfer) === sortedStringify(after.transfers?.[index]) &&
      (transfer.sourceId !== before.id ||
        transfer.allocations.every(
          ({ lotId }) =>
            sortedStringify(originalLots.get(lotId)) === sortedStringify(nextLots.get(lotId)),
        )),
  );
}

/** Validate the two copies and ensure the holding histories admit a shared operation order. */
export function investmentTransferLinksError(
  holdings: readonly Investment[],
  accounts: readonly Pick<Account, "id" | "deletedAt">[],
): string | undefined {
  const byId = new Map(holdings.map((holding) => [holding.id, holding]));
  const accountIds = new Set(
    accounts.filter(({ deletedAt }) => deletedAt === undefined).map(({ id }) => id),
  );
  const operations = new Map<
    string,
    {
      evidence: InvestmentTransfer;
      participants: Set<string>;
      next: string[];
      preceding: number;
    }
  >();
  for (const holding of holdings) {
    let previous: string | undefined;
    for (const transfer of holding.transfers ?? []) {
      const { id, sourceId, destinationId } = transfer;
      const source = byId.get(sourceId);
      const destination = byId.get(destinationId);
      if (
        !source ||
        !destination ||
        !compatibleTransferHoldings(source, destination) ||
        (holding.id !== sourceId && holding.id !== destinationId) ||
        (holding.accountId && !accountIds.has(holding.accountId))
      )
        return "A transfer requires two compatible holdings and available linked accounts in this workspace.";

      let operation = operations.get(id);
      if (!operation) {
        operation = { evidence: transfer, participants: new Set(), next: [], preceding: 0 };
        operations.set(id, operation);
      }
      if (
        operation.participants.has(holding.id) ||
        sortedStringify(operation.evidence) !== sortedStringify(transfer)
      )
        return "A transfer ID must have matching, unique evidence on both holdings.";
      operation.participants.add(holding.id);
      if (previous !== undefined) {
        operations.get(previous)!.next.push(id);
        operation.preceding++;
      }
      previous = id;
    }
  }
  const ready: string[] = [];
  for (const [id, operation] of operations) {
    if (operation.participants.size !== 2)
      return "A transfer must be recorded on both its source and destination.";
    if (operation.preceding === 0) ready.push(id);
  }
  for (let index = 0; index < ready.length; index++) {
    for (const next of operations.get(ready[index]!)!.next) {
      if (--operations.get(next)!.preceding === 0) ready.push(next);
    }
  }
  if (ready.length !== operations.size)
    return "Confirmed transfer histories have incompatible operation ordering.";
}

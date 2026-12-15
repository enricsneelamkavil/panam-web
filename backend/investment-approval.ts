import { createHmac, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { sortedStringify } from "../src/data/backup/json";
import { payloadSchema } from "../src/data/backup/v2";
import { changeSchema, type Change } from "../src/data/cloud/sync";
import {
  prepareInvestmentPurchase,
  appendInvestmentPurchase,
} from "../src/data/investment-purchase-evidence";
import { compatibleDematPurchaseDebit } from "../src/data/investment-purchase-links";
import { normalizeTransferEvidence } from "../src/data/investment-transfers";
import { normalizeDisposalEvidence } from "../src/data/repositories/investment-disposals";
import {
  appendReinvestmentAcquisition,
  attachExistingDistributionPayment,
  normalizeDistributionEvidence,
} from "../src/data/investment-distributions";
import { investmentEvidenceDateSchema } from "../src/data/investment-acquisition";
import { normalizeInvestmentDecimal } from "../src/domain/investment-decimal";
import { parseRupees } from "../src/domain/money";
import type { Investment, Transaction } from "../src/domain/models/entities";
import { toLocalDate } from "../src/domain/dates";
import type { InvestmentCandidate } from "../src/domain/import/investmentDocument";
import {
  extractInvestmentDocument,
  hasExplicitInvestmentOperation,
  dematReinvestmentDate,
  dematTradeGross,
  dematDividendAmounts,
} from "../src/domain/import/investmentDocument";
import {
  previewInvestmentDisposal,
  previewInvestmentTransfer,
} from "../src/domain/services/investment-disposals";
import { previewInvestmentDistribution } from "../src/domain/services/investment-distributions";
import { normalizeIsin } from "../src/domain/import/securityIdentity";
import { investmentCandidateSchema, type InvestmentApproval } from "../src/lib/investment-review";
import type { Result } from "../src/lib/result";
import { HttpError } from "./auth";
import { decode } from "./workspace";

function invalid(message: string): never {
  throw new HttpError(422, message);
}

function validated<T>(result: Result<T>): T {
  if (!result.ok) invalid(result.error.message);
  return result.value;
}

// Cover the financial facts, classification and source location. Matching and
// user confirmations are separate from what the server read in the PDF.
function signature(
  owner: string,
  importId: string,
  source: InvestmentCandidate | ReturnType<typeof investmentCandidateSchema.parse>,
  key: string,
) {
  const {
    kind,
    transactionKind,
    date,
    isin,
    securityName,
    assetType,
    accountMasked,
    quantity,
    unitPriceDecimal,
    amountMinor,
    cashFlowMinor,
    sourceLine,
    sourceText,
    possibleDuplicate,
    quantityDiscrepancy,
  } = source;
  const signingKey = createHmac("sha256", Buffer.from(key, "base64url"))
    .update("panam-investment-source-proof-v1")
    .digest();
  return createHmac("sha256", signingKey)
    .update(
      sortedStringify([
        "panam-investment-line",
        owner,
        importId,
        kind,
        transactionKind,
        date,
        isin,
        securityName,
        assetType,
        accountMasked,
        quantity,
        unitPriceDecimal,
        amountMinor,
        cashFlowMinor,
        sourceLine,
        sourceText,
        possibleDuplicate,
        quantityDiscrepancy,
      ]),
    )
    .digest("hex");
}

export function investmentSourceProofs(owner: string, importId: string, text: string, key: string) {
  const { candidates, currency } = extractInvestmentDocument(text);
  const inrStatement =
    currency === "INR" &&
    !/\b(?:currency|denominated in)\s*[:=]?\s*(?:USD|EUR|GBP|AUD|CAD|JPY|CHF|HKD|SGD|AED)\b/i.test(
      text,
    );
  return Object.fromEntries(
    candidates
      .filter(
        ({ kind, transactionKind }) =>
          (kind === "investment-transaction" || kind === "cash-flow-event") &&
          (transactionKind === "transfer" || inrStatement),
      )
      .map((candidate) => [candidate.sourceLine, signature(owner, importId, candidate, key)]),
  );
}

async function ownerHolding(client: PoolClient, owner: string, id: string): Promise<Investment> {
  const {
    rows: [row],
  } = await client.query<{ data: Record<string, unknown> }>(
    "SELECT to_jsonb(i) AS data FROM panam.investments i WHERE owner_id=$1 AND id=$2 AND deleted_at_ms IS NULL",
    [owner, id],
  );
  const parsed = row && payloadSchema.shape.investments.element.safeParse(decode(row.data));
  if (!parsed?.success) invalid("Choose an existing investment in this workspace.");
  return parsed.data as Investment;
}

async function ownerCashPayment(
  client: PoolClient,
  owner: string,
  id: string,
): Promise<Transaction> {
  const {
    rows: [row],
  } = await client.query<{ data: Record<string, unknown> }>(
    `SELECT to_jsonb(t) AS data FROM panam.transactions t JOIN panam.accounts a
       ON a.owner_id=t.owner_id AND a.id=t.account_id
     WHERE t.owner_id=$1 AND t.id=$2 AND t.deleted_at_ms IS NULL AND a.deleted_at_ms IS NULL
       AND a.type IN ('bank','cash','wallet') AND NOT t.has_additional_payment_methods`,
    [owner, id],
  );
  const parsed =
    row &&
    payloadSchema.shape.transactions.element.safeParse(
      decode(row.data, ["has_additional_payment_methods"]),
    );
  if (!parsed?.success) invalid("Choose an existing payment in an available cash account.");
  return parsed.data as Transaction;
}

function holdingChange(holding: Investment) {
  const parsed = payloadSchema.shape.investments.element.safeParse({
    ...holding,
    updatedAt: Date.now(),
  });
  if (!parsed.success)
    invalid("The confirmed operation conflicts with the holding's financial history.");
  return changeSchema.parse({ store: "investments", id: holding.id, row: parsed.data });
}

export async function prepareInvestmentOperation({
  client,
  owner,
  importId,
  lineId,
  extracted,
  approval,
  investmentId,
  keys,
}: {
  client: PoolClient;
  owner: string;
  importId: string;
  lineId: string;
  extracted: unknown;
  approval: InvestmentApproval;
  investmentId: string;
  keys: Record<string, string>;
}) {
  const parsed = investmentCandidateSchema.safeParse(extracted);
  if (!parsed.success) invalid("Unlock the source again to verify this financial line.");
  const source = parsed.data;
  if (/\b(?:USD|EUR|GBP|AUD|CAD|JPY|CHF|HKD|SGD|AED)\b|[$€£¥]/i.test(source.sourceText))
    invalid("Financial approval supports INR evidence only.");
  if (
    !source.sourceProof ||
    !/^[a-f0-9]{64}$/.test(source.sourceProof) ||
    !Object.values(keys).some((key) =>
      timingSafeEqual(
        Buffer.from(source.sourceProof!, "hex"),
        Buffer.from(signature(owner, importId, source, key), "hex"),
      ),
    )
  )
    invalid("This candidate could not be verified against the unlocked PDF.");
  const unitMovement =
    approval.kind === "purchase" || approval.kind === "sale" || approval.kind === "transfer";
  if (
    source.kind !== (unitMovement ? "investment-transaction" : "cash-flow-event") ||
    source.transactionKind !== approval.kind ||
    !hasExplicitInvestmentOperation(source)
  )
    invalid("The confirmed operation must match the source line.");
  if (source.possibleDuplicate || source.quantityDiscrepancy)
    invalid("Review the duplicate or conflicting quantity before posting this line.");
  if (
    !source.date ||
    !investmentEvidenceDateSchema.safeParse(source.date).success ||
    source.date > toLocalDate(Date.now())
  )
    invalid("This operation requires a valid transaction date on or before today.");

  const investment = await ownerHolding(client, owner, investmentId);
  if (
    (source.isin &&
      investment.isin &&
      normalizeIsin(source.isin) !== normalizeIsin(investment.isin)) ||
    (source.assetType &&
      investment.instrumentType !== "other" &&
      source.assetType !== investment.instrumentType)
  )
    invalid("The source security does not match the selected holding.");

  const sourceEvidence = `demat:${importId}:${lineId}`;
  if (approval.kind === "transfer") {
    const sourceIsin = source.isin && normalizeIsin(source.isin);
    if (
      !sourceIsin ||
      !investment.isin ||
      sourceIsin !== normalizeIsin(investment.isin) ||
      !source.quantity
    )
      invalid("An outgoing transfer must state the security ISIN and exact units.");
    const destination = await ownerHolding(client, owner, approval.destinationId);
    if (
      !investment.accountId ||
      !destination.accountId ||
      investment.accountId === destination.accountId
    )
      invalid("Select holdings in two distinct, available investment accounts.");
    const evidence = validated(
      normalizeTransferEvidence({
        id: lineId,
        sourceId: investmentId,
        destinationId: destination.id,
        transferredOn: source.date,
        quantity: source.quantity.value,
        sourceEvidence,
      }),
    );
    const plan = validated(previewInvestmentTransfer(investment, destination, evidence));
    return {
      changes: [holdingChange(plan.sourceAfter), holdingChange(plan.destinationAfter)],
      transactionId: undefined,
    };
  }
  let updated: Investment = investment;
  let transactionId: string | undefined;
  let transactionChange: Change | undefined;
  if (approval.kind === "purchase" || approval.kind === "sale") {
    const quantity = source.quantity?.value;
    const unitPriceDecimal = source.unitPriceDecimal?.value;
    if (!quantity || !unitPriceDecimal || !/[1-9]/.test(unitPriceDecimal))
      invalid("The source must state exact units and a positive unit price.");
    // The generic extractor also matches "purchase price" and bare "amount".
    // Only a distinctly labeled gross is safe to reconcile against units x price.
    const grossAmountMinor = dematTradeGross(source.sourceText);
    const gross =
      grossAmountMinor === undefined
        ? undefined
        : validated(parseRupees(grossAmountMinor, { allowZero: true }));
    const evidence = {
      id: lineId,
      quantity,
      unitPriceDecimal,
      sourceEvidence,
      ...(gross === undefined ? {} : { grossAmountMinor: gross }),
      ...(approval.confirmedGrossAmountMinor === undefined
        ? {}
        : {
            confirmedGrossAmountMinor: approval.confirmedGrossAmountMinor,
          }),
    };
    if (approval.kind === "purchase") {
      transactionId = approval.existingTransactionId;
      const { lot, costMinor } = validated(
        prepareInvestmentPurchase({
          ...evidence,
          acquiredOn: source.date,
          directCharges: approval.directCharges,
          payment: transactionId ? { kind: "linked", transactionId } : { kind: "historical" },
        }),
      );
      if (transactionId) {
        const payment = await ownerCashPayment(client, owner, transactionId);
        if (costMinor === undefined || !compatibleDematPurchaseDebit(payment, costMinor, source.date))
          invalid("Choose an eligible booked debit with the exact purchase cost and date.");
      }
      const acquisition = validated(appendInvestmentPurchase(investment, lot, costMinor));
      updated = { ...investment, acquisition };
    } else {
      const sale = validated(
        normalizeDisposalEvidence({
          ...evidence,
          investmentId,
          disposedOn: source.date,
          directCharges: approval.directCharges,
          proceeds: { kind: "historical" },
        }),
      );
      const disposal = validated(previewInvestmentDisposal(investment, sale));
      updated = { ...investment, disposals: [...(investment.disposals ?? []), disposal] };
    }
  } else {
    const {
      grossAmountMinor,
      netAmountMinor,
      withheldAmountMinor,
      reinvestedOn,
      existingTransactionId,
    } = approval;
    if (reinvestedOn && existingTransactionId)
      invalid("Direct reinvestment cannot also claim a booked cash movement.");
    const amount = (source.cashFlowMinor ?? source.amountMinor)?.minor;
    const reported = dematDividendAmounts(approval.kind === "dividend" ? source.sourceText : "");
    const matches = (label: string | undefined, confirmed: number | undefined) =>
      label === undefined || validated(parseRupees(label, { allowZero: true })) === confirmed;
    if (!matches(reported.gross, grossAmountMinor) || !matches(reported.net, netAmountMinor))
      invalid("The confirmed gross and net must match their respective amounts in the source.");
    if (
      reported.gross === undefined &&
      reported.net === undefined &&
      (amount === undefined || (amount !== grossAmountMinor && amount !== netAmountMinor))
    )
      invalid("The confirmed gross or net must match the stated distribution, fee or tax amount.");
    const withholds = /\b(?:tds|withhold\w*|withheld)\b/i.test(source.sourceText);
    if (withholds && (approval.kind !== "dividend" || withheldAmountMinor === undefined))
      invalid("Confirm actual withholding on its originating dividend.");
    if (!matches(reported.withholding, withheldAmountMinor))
      invalid("The confirmed withholding must match the source.");
    const reinvested = /\breinvest\w*\b/i.test(source.sourceText);
    if (reinvested !== (reinvestedOn !== undefined))
      invalid("Direct reinvestment requires its own explicit source and acquisition confirmation.");
    const reportedAcquisitionDate = dematReinvestmentDate(source.sourceText);
    if (
      reinvestedOn &&
      (approval.kind !== "dividend" ||
        reinvestedOn !== reportedAcquisitionDate ||
        reinvestedOn < source.date ||
        reinvestedOn > toLocalDate(Date.now()) ||
        !source.quantity ||
        !source.unitPriceDecimal)
    )
      invalid(
        "Confirm the acquisition date and exact units and price stated for this reinvestment.",
      );
    const reinvestment = reinvestedOn
      ? {
          lotId: lineId,
          acquiredOn: reinvestedOn,
          quantity: validated(normalizeInvestmentDecimal(source.quantity!.value)),
          unitPriceDecimal: validated(normalizeInvestmentDecimal(source.unitPriceDecimal!.value)),
          costMinor: netAmountMinor,
        }
      : undefined;
    if (reinvestment?.unitPriceDecimal === "0")
      invalid("Reinvestment requires a positive unit price.");
    transactionId = existingTransactionId;
    const payment = transactionId
      ? await ownerCashPayment(client, owner, transactionId)
      : undefined;
    if (payment) {
      const claimed = await client.query(
        `SELECT 1 FROM panam.investments WHERE owner_id=$1 AND linked_transaction_id=$2
         UNION ALL
         SELECT 1 FROM panam.investment_occurrences WHERE owner_id=$1 AND linked_transaction_id=$2
         LIMIT 1`,
        [owner, payment.id],
      );
      if (claimed.rowCount) invalid("This booked transaction already belongs to an investment contribution.");
    }
    const distribution = validated(
      previewInvestmentDistribution(
        investment,
        validated(
          normalizeDistributionEvidence({
            id: lineId,
            investmentId,
            sourceEvidence,
            occurredOn: source.date,
            kind:
              approval.kind === "dividend"
                ? "cashDividend"
                : approval.kind === "charge"
                  ? "fee"
                  : "tax",
            grossAmountMinor,
            netAmountMinor,
            ...(withheldAmountMinor === undefined ? {} : { withheldAmountMinor }),
            proceeds: payment
              ? { kind: "linked", accountId: payment.accountId!, transactionId: payment.id }
              : { kind: "historical" },
            ...(reinvestment === undefined ? {} : { reinvestment }),
          }),
        ),
      ),
    );
    if (payment) {
      const linked = validated(attachExistingDistributionPayment(payment, distribution));
      transactionChange = changeSchema.parse({
        store: "transactions",
        id: payment.id,
        row: { ...linked, updatedAt: Date.now() },
      });
    }
    updated = { ...investment, distributions: [...(investment.distributions ?? []), distribution] };
    if (reinvestment)
      updated = {
        ...updated,
        acquisition: validated(appendReinvestmentAcquisition(investment, distribution)),
      };
  }
  const changes = [holdingChange(updated)];
  if (transactionChange) changes.push(transactionChange);
  return { changes, transactionId };
}

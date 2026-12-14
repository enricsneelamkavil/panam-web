/**
 * M8 — demat / investment-import approval routed through existing M1-M7 commands.
 *
 * Builds the workspace-command change set for a confirmed investment candidate
 * (purchase / sale / dividend / charge / tax / transfer) and lets the existing
 * `commitWorkspaceCommand` + `assertPurchaseCommand` / `assertDisposalCommand`
 * / `assertDistributionCommand` / `assertTransferCommand` validators authorise
 * and persist it atomically under the workspace lock.
 *
 * No parallel accounting engine: the change sets mirror the M1-M7 commands
 * (`recordInvestmentPurchase`, `recordInvestmentDisposal`,
 * `recordInvestmentDistribution`, `recordTransfer`). Missing or conflicting
 * evidence is rejected with a 422 so the line stays reviewable and unposted.
 */
import type { PoolClient } from "pg";
import type {
  Account,
  Investment,
  InvestmentDistribution,
  InvestmentLot,
  Transaction,
} from "../src/domain/models/entities";
import { applyTransaction } from "../src/domain/services/balance";
import { acquisitionCostMinor } from "../src/domain/services/investment-lots";
import { previewInvestmentDisposal } from "../src/domain/services/investment-disposals";
import { previewInvestmentDistribution } from "../src/domain/services/investment-distributions";
import { previewInvestmentTransfer } from "../src/domain/services/investment-disposals";
import {
  acquisitionGrossMinor,
  normalizeInvestmentDecimal,
} from "../src/domain/investment-decimal";
import { investmentAcquisitionSchema, investmentLotSchema } from "../src/data/investment-acquisition";
import { investmentDisposalsSchema } from "../src/data/investment-disposals";
import { investmentDistributionsSchema } from "../src/data/investment-distributions";
import { validateInvestmentDisposals } from "../src/domain/services/investment-disposals";
import { replayDistributions } from "../src/domain/services/investment-distributions";
import { startOfLocalDayInstant } from "../src/domain/dates";
import { newId } from "../src/lib/ids";
import { payloadSchema } from "../src/data/backup/v2";
import type { Change } from "../src/data/cloud/sync";
import { commitWorkspaceCommand } from "./sync";
import { changeSchema } from "../src/data/cloud/sync";
import { lockWorkspace, receipt, workspaceCheckpoint, digest } from "./workspace";
import { HttpError } from "./auth";

type ConfirmedCandidate = Record<string, unknown>;
type ChangeRow = Record<string, unknown>;

function pickMoney(v: unknown): number | null {
  if (v && typeof v === "object" && "minor" in v && typeof (v as { minor: unknown }).minor === "number")
    return (v as { minor: number }).minor;
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  return null;
}
function pickDecimal(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}
function pickDate(v: unknown): string | null {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}
function fail(message: string): never {
  throw new HttpError(422, message);
}

async function loadInvestment(
  client: PoolClient,
  owner: string,
  investmentId: string,
): Promise<Investment> {
  const row = (
    await client.query<{ row: Record<string, unknown> }>(
      `SELECT to_jsonb(i) AS row FROM panam.investments i WHERE i.id=$1 AND i.deleted_at_ms IS NULL AND i.owner_id=$2`,
      [investmentId, owner],
    )
  ).rows[0];
  if (!row) fail("Investment not found.");
  const parsed = payloadSchema.shape.investments.element.safeParse(decodeRow(row.row) as ChangeRow);
  if (!parsed.success) fail("Choose an existing investment.");
  return parsed.data as unknown as Investment;
}

async function loadAccount(client: PoolClient, owner: string, accountId: string): Promise<Account> {
  const row = (
    await client.query<{ row: Record<string, unknown> }>(
      `SELECT to_jsonb(a) AS row FROM panam.accounts a WHERE a.id=$1 AND a.owner_id=$2`,
      [accountId, owner],
    )
  ).rows[0];
  if (!row) fail("Choose an available account.");
  const parsed = payloadSchema.shape.accounts.element.safeParse(decodeRow(row.row) as ChangeRow);
  if (!parsed.success) fail("Choose an available account.");
  return parsed.data as unknown as Account;
}

function decodeRow(row: Record<string, unknown>): ChangeRow {
  const out: ChangeRow = {};
  for (const [key, value] of Object.entries(row)) {
    const camel = key.replace(/_ms$/, "").replace(/_([a-z])/g, (_, l) => l.toUpperCase());
    out[camel] = value === null ? undefined : value;
  }
  return out;
}

function requireLocalDate(value: unknown, field: string): string {
  const d = pickDate(value);
  if (!d) fail(`Enter a valid ${field}.`);
  return d;
}
function requirePositiveDecimal(value: unknown, field: string): string {
  const d = pickDecimal(value);
  if (!d) fail(`Enter ${field}.`);
  const parsed = normalizeInvestmentDecimal(d);
  if (!parsed.ok || parsed.value === "0") fail(`Enter positive ${field}.`);
  return parsed.value;
}
function requirePaise(value: unknown, field: string): number {
  const m = pickMoney(value);
  if (m === null || !Number.isSafeInteger(m) || m <= 0) fail(`Enter a positive whole ${field}.`);
  return m;
}

/** Build purchase change set (mirrors recordInvestmentPurchase). */
async function buildPurchaseChanges(
  client: PoolClient,
  owner: string,
  cand: ConfirmedCandidate,
  holding: Investment,
): Promise<{ changes: Change[]; investmentId: string }> {
  const quantity = requirePositiveDecimal(cand.quantity, "units");
  const unitPrice = requirePositiveDecimal(cand.unitPriceDecimal, "unit price");
  const acquiredOn = requireLocalDate(cand.date, "acquisition date");
  const lot: InvestmentLot = {
    id: newId(),
    acquiredOn,
    quantity,
    unitPriceDecimal: unitPrice,
    purchase: (cand.purchase as NonNullable<InvestmentLot["purchase"]> ?? { kind: "historical" }),
    ...(pickMoney(cand.grossAmountMinor) !== undefined
      ? { grossAmountMinor: pickMoney(cand.grossAmountMinor)! }
      : {}),
    ...(pickMoney(cand.confirmedGrossAmountMinor) !== undefined
      ? { confirmedGrossAmountMinor: pickMoney(cand.confirmedGrossAmountMinor)! }
      : {}),
    ...(cand.directCharges
      ? { directCharges: cand.directCharges as NonNullable<InvestmentLot["directCharges"]> }
      : {}),
  };
  if (!investmentLotSchema.safeParse(lot).success) fail("Enter valid units, price and charges.");
  const cost = acquisitionCostMinor(lot);
  if (!cost.ok) fail(cost.error.message ?? "Invalid acquisition cost.");
  const purchase = lot.purchase as NonNullable<InvestmentLot["purchase"]>;
  if ((purchase.kind === "funded" || purchase.kind === "linked") && (!cost.value || cost.value <= 0))
    fail("A funded or linked purchase requires a positive total cost and complete charges.");

  const acquisition = {
    lots: [...(holding.acquisition?.lots ?? []), lot],
    quantityComplete: holding.acquisition?.quantityComplete ?? false,
    costComplete: holding.acquisition?.costComplete === true && cost.value !== undefined,
  };
  investmentAcquisitionSchema.parse(acquisition);

  const changes: Change[] = [
    changeSchema.parse({
      store: "investments",
      id: holding.id,
      row: { ...holding, acquisition, updatedAt: Date.now() },
    }),
  ];

  if (purchase.kind === "funded") {
    const accountId = (purchase as unknown as { accountId: string }).accountId;
    if (!accountId) fail("Choose a funding account.");
    const account = await loadAccount(client, owner, accountId);
    const costMinor = cost.value!;
    const fundedAccount = applyTransaction(account, costMinor, "expense");
    const now = Date.now();
    const transaction: ChangeRow = {
      id: lot.id,
      createdAt: now,
      updatedAt: now,
      deviceId: owner,
      amountMinor: costMinor,
      accountId,
      localDate: acquiredOn,
      occurredAt: startOfLocalDayInstant(acquiredOn),
      note: holding.name,
      type: "expense",
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
      investmentPurchase: { investmentId: holding.id, lotId: lot.id },
    };
    changes.push(changeSchema.parse({ store: "transactions", id: lot.id, row: transaction }));
    changes.push(changeSchema.parse({ store: "accounts", id: accountId, row: { ...fundedAccount } }));
  }
  return { changes, investmentId: holding.id };
}

/** Build sale / disposal change set (mirrors recordInvestmentDisposal). */
async function buildDisposalChanges(
  client: PoolClient,
  owner: string,
  cand: ConfirmedCandidate,
  holding: Investment,
): Promise<{ changes: Change[]; investmentId: string }> {
  const disposedOn = requireLocalDate(cand.date, "sale date");
  const quantity = requirePositiveDecimal(cand.quantity, "units");
  const unitPrice = pickDecimal(cand.unitPriceDecimal);
  const gross = pickMoney(cand.grossAmountMinor);
  const confirmedGross = pickMoney(cand.confirmedGrossAmountMinor);
  const evidence = {
    id: newId(),
    investmentId: holding.id,
    disposedOn,
    quantity,
    ...(unitPrice ? { unitPriceDecimal: unitPrice } : {}),
    ...(gross !== undefined ? { grossAmountMinor: gross } : {}),
    ...(confirmedGross !== undefined ? { confirmedGrossAmountMinor: confirmedGross } : {}),
    directCharges: cand.directCharges ?? [],
    proceeds: cand.proceeds as NonNullable<Investment["distributions"]>[number]["proceeds"],
  } as unknown as NonNullable<Investment["disposals"]>[number];
  const preview = previewInvestmentDisposal({ ...holding }, evidence);
  if (!preview.ok) fail(preview.error.message ?? "Invalid sale evidence.");
  const disposal = preview.value;

  const disposals = [...(holding.disposals ?? []), disposal];
  investmentDisposalsSchema.parse(disposals);
  const validated = { ...holding, disposals };
  if (!validateInvestmentDisposals(validated as Investment).ok)
    fail("Confirmed disposal allocations do not match FIFO evidence.");

  const changes: Change[] = [
    changeSchema.parse({
      store: "investments",
      id: holding.id,
      row: { ...validated, updatedAt: Date.now() },
    }),
  ];

  if (disposal.proceeds.kind !== "historical") {
    const { accountId, transactionId } = disposal.proceeds;
    if (!accountId) fail("Choose a proceeds account.");
    const account = await loadAccount(client, owner, accountId);
    const proceedsAccount = applyTransaction(account, disposal.netProceedsMinor, "income");
    const now = Date.now();
    const transaction: ChangeRow = {
      id: transactionId ?? disposal.id,
      createdAt: now,
      updatedAt: now,
      deviceId: owner,
      amountMinor: disposal.netProceedsMinor,
      accountId,
      localDate: disposedOn,
      occurredAt: startOfLocalDayInstant(disposedOn),
      note: holding.name,
      type: "income",
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
      investmentDisposal: { investmentId: holding.id, disposalId: disposal.id },
    };
    changes.push(changeSchema.parse({ store: "transactions", id: transaction.id as string, row: transaction }));
    changes.push(changeSchema.parse({ store: "accounts", id: accountId, row: { ...proceedsAccount } }));
  }
  return { changes, investmentId: holding.id };
}

/** Build distribution change set (mirrors recordInvestmentDistribution). */
async function buildDistributionChanges(
  client: PoolClient,
  owner: string,
  cand: ConfirmedCandidate,
  holding: Investment,
): Promise<{ changes: Change[]; investmentId: string }> {
  const occurredOn = requireLocalDate(cand.date, "distribution date");
  const kind =
    cand.transactionKind === "dividend" ? "cashDividend"
    : cand.transactionKind === "fee" ? "fee"
    : "tax";
  const gross = requirePaise(cand.grossAmountMinor, "gross amount");
  const net = requirePaise(cand.netAmountMinor, "net amount");
  const withheld = pickMoney(cand.withheldAmountMinor);
  const proceeds = cand.proceeds as NonNullable<InvestmentDistribution["proceeds"]>;
  const reinvestment = cand.reinvestment as NonNullable<InvestmentDistribution["reinvestment"]> | undefined;

  const evidence = {
    id: newId(),
    investmentId: holding.id,
    occurredOn,
    kind,
    grossAmountMinor: gross,
    ...(withheld !== undefined ? { withheldAmountMinor: withheld } : {}),
    netAmountMinor: net,
    proceeds,
    ...(reinvestment ? { reinvestment } : {}),
  } as unknown as InvestmentDistribution;
  const preview = previewInvestmentDistribution(holding, evidence);
  if (!preview.ok) fail(preview.error.message ?? "Invalid distribution evidence.");
  const distribution = preview.value;

  const distributions = [...(holding.distributions ?? []), distribution];
  investmentDistributionsSchema.parse(distributions);
  if (!replayDistributions({ ...holding, distributions } as Investment).ok)
    fail("Distribution evidence conflicts with confirmed history.");

  let acquisition = holding.acquisition;
  if (reinvestment) {
    const reinvestCost = requirePaise(reinvestment.costMinor, "reinvestment cost");
    const calculated = acquisitionGrossMinor(reinvestment.quantity, reinvestment.unitPriceDecimal);
    if (!calculated.ok) fail("Invalid reinvestment units or price.");
    const lot: InvestmentLot = {
      id: reinvestment.lotId,
      acquiredOn: reinvestment.acquiredOn,
      quantity: reinvestment.quantity,
      unitPriceDecimal: reinvestment.unitPriceDecimal,
      purchase: { kind: "historical" },
      reinvestmentFrom: distribution.id,
      directCharges: { complete: true, items: [] },
      ...(calculated.value === reinvestCost
        ? { grossAmountMinor: reinvestCost }
        : { grossAmountMinor: reinvestCost, confirmedGrossAmountMinor: reinvestCost }),
    };
    if (!investmentLotSchema.safeParse(lot).success) fail("Invalid reinvestment lot.");
    acquisition = {
      lots: [...(holding.acquisition?.lots ?? []), lot],
      quantityComplete: holding.acquisition?.quantityComplete ?? false,
      costComplete: holding.acquisition?.costComplete === true,
    };
    investmentAcquisitionSchema.parse(acquisition);
  }
  const changes: Change[] = [
    changeSchema.parse({
      store: "investments",
      id: holding.id,
      row: { ...holding, ...(acquisition ? { acquisition } : {}), distributions, updatedAt: Date.now() },
    }),
  ];

  if (proceeds.kind !== "historical") {
    const accountId = proceeds.accountId;
    if (!accountId) fail("Choose a distribution account.");
    const account = await loadAccount(client, owner, accountId);
    const type: Transaction["type"] = kind === "cashDividend" ? "income" : "expense";
    const distAccount = applyTransaction(account, net, type);
    const now = Date.now();
    const transaction: ChangeRow = {
      id: proceeds.transactionId ?? distribution.id,
      createdAt: now,
      updatedAt: now,
      deviceId: owner,
      amountMinor: net,
      accountId,
      localDate: occurredOn,
      occurredAt: startOfLocalDayInstant(occurredOn),
      note: holding.name,
      type,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
      investmentDistribution: { investmentId: holding.id, distributionId: distribution.id },
    };
    changes.push(changeSchema.parse({ store: "transactions", id: transaction.id as string, row: transaction }));
    changes.push(changeSchema.parse({ store: "accounts", id: accountId, row: { ...distAccount } }));
  }
  return { changes, investmentId: holding.id };
}

/** Build transfer change set (mirrors recordTransfer). */
async function buildTransferChanges(
  client: PoolClient,
  owner: string,
  cand: ConfirmedCandidate,
  holding: Investment,
): Promise<{ changes: Change[]; investmentId: string }> {
  const sourceId = holding.id;
  const destinationId = pickDecimal(cand.destinationId);
  if (!destinationId) fail("Choose a destination holding.");
  if (destinationId === sourceId) fail("Choose a distinct destination holding.");
  const transferredOn = requireLocalDate(cand.transferredOn ?? cand.date, "transfer date");
  const quantity = requirePositiveDecimal(cand.quantity, "units");
  const evidence = {
    id: newId(),
    sourceId,
    destinationId,
    transferredOn,
    quantity,
    ...(cand.destinationStartsEmpty ? { destinationStartsEmpty: true } : {}),
  } as unknown as NonNullable<Investment["transfers"]>[number];
  const destination = await loadInvestment(client, owner, destinationId);
  const preview = previewInvestmentTransfer(holding, destination, evidence);
  if (!preview.ok) fail(preview.error.message ?? "Invalid transfer evidence.");
  const { sourceAfter, destinationAfter } = preview.value;
  const now = Date.now();
  const changes: Change[] = [
    changeSchema.parse({ store: "investments", id: sourceId, row: { ...sourceAfter, updatedAt: now } }),
    changeSchema.parse({ store: "investments", id: destinationId, row: { ...destinationAfter, updatedAt: now } }),
  ];
  return { changes, investmentId: sourceId };
}

/**
 * Apply a confirmed investment operation atomically. Returns the applied
 * outcome; throws HttpError(422) for insufficient/conflicting evidence so the
 * line stays reviewable and unposted.
 */
export async function applyInvestmentOperation({
  client,
  owner,
  importId,
  lineId,
  cand,
  investmentId,
}: {
  client: PoolClient;
  owner: string;
  importId: string;
  lineId: string;
  cand: ConfirmedCandidate;
  investmentId: string;
}): Promise<{ id: string; status: "applied"; investmentId: string }> {
  await lockWorkspace(client, owner);
  const holding = await loadInvestment(client, owner, investmentId);

  const kind = (cand.kind as string) ?? "";
  const transactionKind = (cand.transactionKind as string) ?? null;

  let result: { changes: Change[]; investmentId: string };
  if (kind === "investment-transaction") {
    if (transactionKind === "purchase") result = await buildPurchaseChanges(client, owner, cand, holding);
    else if (transactionKind === "sale") result = await buildDisposalChanges(client, owner, cand, holding);
    else fail("Only purchase and sale investment transactions can be approved.");
  } else if (kind === "cash-flow-event") {
    if (transactionKind === "dividend" || transactionKind === "fee" || transactionKind === "tax")
      result = await buildDistributionChanges(client, owner, cand, holding);
    else if (transactionKind === "transfer") result = await buildTransferChanges(client, owner, cand, holding);
    else fail("Only dividend, charge, tax and transfer cash-flow events can be approved.");
  } else {
    fail("This candidate kind is not supported for financial approval.");
  }

  const initial = await receipt(client);
  if (!initial) fail("Set up the cloud workspace before applying imports.");
  const checkpoint = await workspaceCheckpoint(client, initial.id);
  const commandId = newId();
  const hash = digest(JSON.stringify([importId, lineId, result.changes]));
  await commitWorkspaceCommand(client, owner, checkpoint, commandId, hash, result.changes, Buffer.byteLength(JSON.stringify(result.changes)));
  await client.query(
    `UPDATE panam.investment_review_lines SET decision='applied',investment_id=$3,confirmed=$4 WHERE import_id=$1 AND id=$2 AND decision IS NULL AND transaction_id IS NULL`,
    [importId, lineId, investmentId, cand],
  );
  return { id: lineId, status: "applied" as const, investmentId };
}

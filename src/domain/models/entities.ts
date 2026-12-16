/**
 * Entity types — `09` §5.1–§5.3, verified field-by-field against the Swift
 * models in `Panam/Models/`.
 *
 * Money is integer paise in fields named `*Minor`. Dates carry an instant plus
 * a `LocalDate` so period queries stay timezone-independent. Optional
 * relationships are flat IDs resolved by repositories (Phase 2).
 */

import type { UnitDecimal } from "../investment-decimal";

export type UUID = string;
export type Paise = number;
export type Instant = number;
export type LocalDate = string;

export type AccountType = "bank" | "cash" | "wallet" | "creditCard";

export type CardNetwork = "visa" | "mastercard" | "rupay" | "amex" | "diners";

export type TransactionType =
  | "income"
  | "expense"
  | "selfTransfer"
  | "refund"
  | "cashWithdrawal"
  | "interest"
  | "dividend"
  | "taxAndFee"
  | "adjustment";

export type PaymentMethod = "cash" | "upi" | "card" | "netBanking" | "wallet" | "other";

export type Cadence = "daily" | "monthly" | "quarterly" | "halfYearly" | "yearly";

export type InstrumentType =
  | "mutualFund"
  | "stock"
  | "epf"
  | "gold"
  | "silver"
  | "chitFund"
  | "recurringDeposit"
  | "platinum"
  | "other";

export type LendingKind = "lent" | "repaymentReceived" | "borrowed" | "repaymentMade";

export type CardPaymentType = "billPayment" | "cashAdvance";

export type EventType =
  | "expense"
  | "income"
  | "creditCardPurchase"
  | "creditCardPayment"
  | "emi"
  | "subscription"
  | "insurancePremium"
  | "investment"
  | "investmentProceeds"
  | "lending"
  | "borrowing"
  | "splitExpense"
  | "transfer"
  | "refund"
  | "cashWithdrawal"
  | "interest"
  | "dividend"
  | "loan"
  | "adjustment"
  | "taxAndFee";

export interface BaseEntity {
  /** Stable identity; equals the iOS `backupID`. */
  id: UUID;
  createdAt: Instant;
  updatedAt: Instant;
  deletedAt?: Instant;
  deviceId: string;
}

/** An entity before the repository assigns identity/timestamps. */
export type Draft<T extends BaseEntity> = Omit<T, keyof BaseEntity>;

export interface Account extends BaseEntity {
  name: string;
  type: AccountType;
  /** Cards: positive means owed. */
  balanceMinor: Paise;
  creditLimitMinor?: Paise;
  statementDay?: number;
  dueDay?: number;
  network?: CardNetwork;
  annualFeeMinor?: Paise;
  feeWaiverSpendTargetMinor?: Paise;
  feeYearStartDate?: LocalDate;
  logoImage?: string;
  cardArtwork?: string;
  lastFourDigits?: string;
  statementFetchDay?: number;
  /** Optional shared credit-limit group this card belongs to. A card is a
   * member of at most one group; the group id on the card is the single
   * source of truth for membership (CC-P01, CC-P14). Undefined = independent. */
  creditLimitGroupId?: UUID;
}

export interface CreditLimitGroup extends BaseEntity {
  /** Human-readable group name chosen by the user. */
  name: string;
  /** Authoritative credit limit for the whole facility, in paise. Exactly one
   * limit per group; member cards do not contribute duplicate limits. */
  creditLimitMinor: Paise;
}

export interface Category extends BaseEntity {
  name: string;
  /** Lucide icon name. */
  icon: string;
  isPreset: boolean;
  groupName?: string;
  /** -1 until assigned. */
  colorIndex: number;
}

export type FinancialImportEvidence =
  | { readonly kind: "gmail-alert"; readonly sourceId: UUID }
  | {
      readonly kind: "gmail-statement" | "manual-statement";
      readonly sourceId: UUID;
      readonly rowId: UUID;
    };

export interface Transaction extends BaseEntity {
  /** The full bill, even when split. */
  amountMinor: Paise;
  occurredAt: Instant;
  localDate: LocalDate;
  note: string;
  type: TransactionType;
  merchantName?: string;
  accountId?: UUID;
  /** Destination for transfer-like transactions. */
  toAccountId?: UUID;
  categoryId?: UUID;
  paymentMethod?: PaymentMethod;
  paymentMethodsRaw?: string;
  additionalPaymentMethods?: AdditionalPaymentMethod[];
  upiApp?: string;
  /** Set when someone else paid: no account moves, but it is still your spend. */
  paidByPersonId?: UUID;
  isSplit: boolean;
  myPortionMinor?: Paise;
  isLendingRepayment: boolean;
  isCardPaymentSettlement: boolean;
  refundedTransactionId?: UUID;
  /** Portable references to approved source evidence. Review history is stored separately. */
  financialImportEvidence?: FinancialImportEvidence[];
  /** Present on a new debit posted by a confirmed investment purchase. */
  investmentPurchase?: { readonly investmentId: UUID; readonly lotId: UUID };
  /** Reciprocal provenance for a confirmed disposal credit. */
  investmentDisposal?: { readonly investmentId: UUID; readonly disposalId: UUID };
  /** Reciprocal provenance for a confirmed distribution credit or debit. */
  investmentDistribution?: { readonly investmentId: UUID; readonly distributionId: UUID };
}

export interface AdditionalPaymentMethod {
  method: PaymentMethod;
  detail: string;
  amountMinor?: Paise;
  upiApp: string;
  accountId?: UUID;
}

export interface Person extends BaseEntity {
  name: string;
}

export interface LendingEntry extends BaseEntity {
  amountMinor: Paise;
  occurredAt: Instant;
  localDate: LocalDate;
  note: string;
  kind: LendingKind;
  personId?: UUID;
  /** The account movement created for this entry. */
  linkedTransactionId?: UUID;
  /** Set when auto-created from a split. */
  sourceTransactionId?: UUID;
}

export interface SplitAllocation extends BaseEntity {
  amountMinor: Paise;
  personId?: UUID;
  transactionId?: UUID;
  lendingEntryId?: UUID;
}

export interface RecurringPayment extends BaseEntity {
  name: string;
  expectedAmountMinor: Paise;
  cadence: Cadence;
  startDate: LocalDate;
  categoryId?: UUID;
  accountId?: UUID;
  isSubscription: boolean;
  /** Only meaningful when `isSubscription`. */
  isNecessary?: boolean;
  isActive: boolean;
  autopayEnabled: boolean;
  isIncome: boolean;
  cancelledDate?: LocalDate;
  isPaused: boolean;
  pausedDate?: LocalDate;
  personId?: UUID;
}

export interface RecurringOccurrence extends BaseEntity {
  parentId?: UUID;
  dueDate: LocalDate;
  expectedAmountMinor: Paise;
  actualAmountMinor?: Paise;
  isPaid: boolean;
  paidDate?: LocalDate;
  isBounced: boolean;
  bouncedDate?: LocalDate;
  linkedTransactionId?: UUID;
}

/**
 * Update patch that permits explicit clearing: a key present with `undefined`
 * clears the stored property (merge-based updates overwrite with undefined;
 * IndexedDB/JSON serialization then drop the key entirely). A key absent from
 * the patch leaves the stored value unchanged. This distinguishes
 * omitted/unchanged, explicit replacement, and explicit clearing.
 */
export type EntityPatch<T extends BaseEntity> = { [K in keyof T]?: T[K] | undefined };

/** Confirmed acquisition facts within one investment holding. */
export interface InvestmentLot {
  readonly id: UUID;
  readonly acquiredOn: LocalDate;
  readonly quantity?: UnitDecimal;
  readonly unitPriceDecimal?: UnitDecimal;
  /** Source-reported gross before charges, if supplied. */
  readonly grossAmountMinor?: Paise;
  /** Explicit selection of the reported or calculated gross when they differ. */
  readonly confirmedGrossAmountMinor?: Paise;
  /** Original evidence supplied with the purchase, when available. */
  readonly sourceEvidence?: string;
  /** Stable id of the distribution that funded this lot (dividend reinvestment). */
  readonly reinvestmentFrom?: UUID;
  readonly purchase?:
    | { readonly kind: "historical" }
    | { readonly kind: "funded" | "linked"; readonly transactionId: UUID };
  readonly directCharges?: {
    readonly complete: boolean;
    readonly items: readonly {
      readonly description: string;
      readonly amountMinor: Paise;
    }[];
  };
}

export interface InvestmentAcquisition {
  readonly lots: readonly InvestmentLot[];
  /** Attestation that native acquisitions are complete. Incoming transfers are derived separately. */
  readonly quantityComplete: boolean;
  /** Attestation that native acquisition costs are confirmed, including charges. */
  readonly costComplete: boolean;
}

export interface DisposalAllocation {
  readonly lotId: UUID;
  readonly quantity: UnitDecimal;
  readonly costMinor?: Paise;
}

export interface DisposalEvidence {
  readonly id: UUID;
  readonly investmentId: UUID;
  readonly disposedOn: LocalDate;
  readonly sourceEvidence?: string;
  readonly quantity: UnitDecimal;
  readonly unitPriceDecimal?: UnitDecimal;
  readonly grossAmountMinor?: Paise;
  readonly confirmedGrossAmountMinor?: Paise;
  readonly directCharges: NonNullable<InvestmentLot["directCharges"]>["items"];
  readonly proceeds:
    | { readonly kind: "historical" }
    | {
        readonly kind: "funded" | "linked";
        readonly accountId: UUID;
        readonly transactionId: UUID;
      };
}

export type DistributionKind = "cashDividend" | "fee" | "tax";

export interface DistributionProceeds {
  readonly kind: "historical" | "funded" | "linked";
  readonly accountId?: UUID;
  readonly transactionId?: UUID;
}

export interface InvestmentDistribution {
  readonly id: UUID;
  readonly investmentId: UUID;
  readonly occurredOn: LocalDate;
  readonly sourceEvidence?: string;
  readonly kind: DistributionKind;
  /** Dividend gross before withholding; fee/tax charge amount. */
  readonly grossAmountMinor: Paise;
  /** Actual tax withheld at source (cash dividend only). Never a separate account debit. */
  readonly withheldAmountMinor?: Paise;
  /** Dividend net receipt credited to account; fee/tax amount debited. */
  readonly netAmountMinor: Paise;
  readonly proceeds: DistributionProceeds;
  /** Dividend reinvestment: lot acquired directly from the distribution net. */
  readonly reinvestment?: {
    readonly lotId: UUID;
    readonly acquiredOn: LocalDate;
    readonly quantity: UnitDecimal;
    readonly unitPriceDecimal: UnitDecimal;
    readonly costMinor: Paise;
  };
}

export interface InvestmentDisposal extends DisposalEvidence {
  readonly calculatedGrossMinor?: Paise;
  readonly authoritativeGrossMinor: Paise;
  readonly netProceedsMinor: Paise;
  readonly allocations: readonly DisposalAllocation[];
  readonly allocatedCostMinor?: Paise;
  readonly realizedGainMinor?: Paise;
}

export interface InvestmentTransferEvidence {
  readonly id: UUID;
  readonly sourceId: UUID;
  readonly destinationId: UUID;
  readonly transferredOn: LocalDate;
  readonly sourceEvidence?: string;
  readonly quantity: UnitDecimal;
  /** Owner confirms that a destination with no exposure evidence starts with zero units. */
  readonly destinationStartsEmpty?: true;
}

export interface TransferAllocation {
  readonly lotId: UUID;
  readonly acquiredOn: LocalDate;
  readonly quantity: UnitDecimal;
  readonly grossAmountMinor?: Paise;
  readonly directCharges?: NonNullable<InvestmentLot["directCharges"]>;
}

export interface InvestmentTransfer extends InvestmentTransferEvidence {
  /** Disposal prefixes fix the order of unit movements even on the same calendar day. */
  readonly sourceDisposalCount: number;
  readonly destinationDisposalCount: number;
  readonly allocations: readonly TransferAllocation[];
}

export interface Investment extends BaseEntity {
  instrumentType: InstrumentType;
  name: string;
  amountMinor: Paise;
  date: LocalDate;
  note: string;
  accountId?: UUID;
  linkedTransactionId?: UUID;
  isRecurring: boolean;
  isActive: boolean;
  isPaused: boolean;
  pausedDate?: LocalDate;
  cadence?: Cadence;
  autopayEnabled: boolean;
  /** Amount invested before tracking began (recurring only). */
  priorAmountMinor: Paise;
  /** Derived current value: latest eligible confirmed valuation (MD08). Legacy
   *  holdings may carry a value without a reliable date; that snapshot is
   *  preserved and is not treated as historical evidence. */
  currentValueMinor?: Paise;
  /** Valuation date behind `currentValueMinor`, when reliably known. */
  lastValuationDate?: LocalDate;
  upstoxHoldingName?: string;
  /** Optional reliable security identifier (ISIN). Not owner-unique. */
  isin?: string;
  /** Optional ticker/exchange symbol. Not globally unique. */
  symbol?: string;
  /** Absent when no acquisition history has been confirmed. */
  acquisition?: InvestmentAcquisition;
  /** Confirmed sales in append order, with frozen FIFO allocations. */
  disposals?: readonly InvestmentDisposal[];
  /** Confirmed incoming and outgoing transfers in append order. */
  transfers?: readonly InvestmentTransfer[];
  /** Confirmed distributions (dividends, fees, taxes) in append order. */
  distributions?: readonly InvestmentDistribution[];
  /** Append-only confirmed valuation evidence. Stable identity per entry; the
   *  latest eligible confirmed entry derives `currentValueMinor` (MD08). */
  valuations?: readonly InvestmentValuation[];
  /** Same-date valuation conflict and its explicit resolution (MD15). Present
   *  only when confirmed evidence disagrees on a single date; `resolved`
   *  records a deliberate manual confirmation. Unambiguous history and legacy
   *  snapshots leave it absent. */
  readonly valuationConflict?: {
    readonly valuationDate: LocalDate;
    readonly resolved: boolean;
    readonly resolvedValuationId?: UUID;
    readonly resolvedMarketValueMinor?: Paise;
    readonly conflictingAmounts: readonly Paise[];
  };
}

/** One confirmed historical market-value observation for a holding.
 *
 *  Append-only evidence: entries are never silently overwritten or merged.
 *  `marketValueMinor` is a nonnegative safe integer in paise; a confirmed zero
 *  is a real, distinct valuation (not "unknown"). `valuationDate` uses the
 *  established LocalDate convention (Asia/Kolkata). Future-dated entries are
 *  evidence but are not eligible to derive the current value until their date.
 */
export interface InvestmentValuation {
  readonly id: UUID;
  /** Provenance reference when reliably available (e.g. demat statement,
   *  manual entry). Absent for legacy snapshots; never fabricated. */
  readonly source?: string;
  readonly valuationDate: LocalDate;
  readonly marketValueMinor: Paise;
  readonly confirmed: boolean;
  readonly createdAt?: Instant;
}

export interface InvestmentOccurrence extends BaseEntity {
  parentId?: UUID;
  dueDate: LocalDate;
  expectedAmountMinor: Paise;
  actualAmountMinor?: Paise;
  isContributed: boolean;
  contributedDate?: LocalDate;
  isBounced: boolean;
  bouncedDate?: LocalDate;
  isPaused: boolean;
  pausedDate?: LocalDate;
  linkedTransactionId?: UUID;
}

export interface CreditCardEMI extends BaseEntity {
  name: string;
  accountId?: UUID;
  principalAmountMinor: Paise;
  monthlyAmountMinor: Paise;
  tenureMonths: number;
  startDate: LocalDate;
  isActive: boolean;
}

export interface EMIInstallment extends BaseEntity {
  parentId?: UUID;
  installmentNumber: number;
  dueDate: LocalDate;
  amountMinor: Paise;
  isPaid: boolean;
  paidDate?: LocalDate;
  linkedTransactionId?: UUID;
}

export interface Loan extends BaseEntity {
  name: string;
  principalAmountMinor: Paise;
  /** Informational only; the app does not amortize (`05` §9). */
  interestRate?: number;
  emiAmountMinor: Paise;
  tenureMonths: number;
  startDate: LocalDate;
  accountId?: UUID;
  isActive: boolean;
}

export interface LoanInstallment extends BaseEntity {
  parentId?: UUID;
  installmentNumber: number;
  dueDate: LocalDate;
  amountMinor: Paise;
  isPaid: boolean;
  paidDate?: LocalDate;
  linkedTransactionId?: UUID;
}

export interface CardPayment extends BaseEntity {
  type: CardPaymentType;
  amountMinor: Paise;
  feeAmountMinor?: Paise;
  /** Bill Payment only: the part that is new cost, not debt settlement. */
  extraUnloggedAmountMinor: Paise;
  extraAmountCategoryId?: UUID;
  date: LocalDate;
  note: string;
  cardId?: UUID;
  sourceAccountId?: UUID;
  cardTransactionId?: UUID;
  sourceTransactionId?: UUID;
  feeTransactionId?: UUID;
}

export interface MoneyEvent extends BaseEntity {
  type: EventType;
  amountMinor: Paise;
  occurredAt: Instant;
  localDate: LocalDate;
  note: string;
  accountId?: UUID;
  toAccountId?: UUID;
  categoryId?: UUID;
  merchant?: string;
  personId?: UUID;
  paymentMethod?: PaymentMethod;
  upiApp?: string;
  isSplit: boolean;
  myPortionMinor?: Paise;
  sourceType:
    "transaction" | "recurring" | "investment" | "emi" | "loan" | "cardPayment" | "lending";
  sourceId: UUID;
  /** Lowercase search tokens (multiEntry index). */
  tokens: string[];
}

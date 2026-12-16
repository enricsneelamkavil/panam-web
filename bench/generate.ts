/**
 * Checkpoint 2C — deterministic synthetic financial dataset generator.
 *
 * Reproducible: same `seed` + `size` ⇒ identical output. No real personal
 * financial data. Valid relationships; integer-paise amounts (`Paise`).
 * Not a production feature; used only by `npm run bench`.
 */
import type {
  Account,
  Category,
  CreditCardEMI,
  EMIInstallment,
  Investment,
  InvestmentOccurrence,
  Loan,
  LoanInstallment,
  RecurringOccurrence,
  RecurringPayment,
  Transaction,
  TransactionType,
} from "../src/domain/models/entities";
import type { BackupEntities } from "../src/data/backup/v2";

export const SIZES = [1_000, 10_000, 50_000, 100_000] as const;
export type DatasetSize = (typeof SIZES)[number];

/** mulberry32 — deterministic PRNG (no `Math.random`). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE_MS = Date.UTC(2024, 0, 1); // 2024-01-01T00:00Z; dates within range
const KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function localDate(ms: number): string {
  // Asia/Kolkata local calendar date (UTC+5:30), no DST
  return new Date(ms + KOLKATA_OFFSET_MS).toISOString().slice(0, 10);
}

function paise(rng: () => number, min: number, max: number): number {
  return Math.floor(min + rng() * (max - min)); // integer paise
}

const CATEGORIES: ReadonlyArray<{ id: string; name: string; groupName?: string }> = [
  ["cat-food", "Food", "Daily"],
  ["cat-groceries", "Groceries", "Daily"],
  ["cat-transport", "Transport", "Daily"],
  ["cat-fuel", "Fuel", "Daily"],
  ["cat-rent", "Rent", "Housing"],
  ["cat-utilities", "Utilities", "Housing"],
  ["cat-shopping", "Shopping", "Lifestyle"],
  ["cat-entertainment", "Entertainment", "Lifestyle"],
  ["cat-health", "Health", "Health"],
  ["cat-insurance", "Insurance", "Financial"],
  ["cat-investment", "Investment", "Financial"],
  ["cat-salary", "Salary", "Income"],
  ["cat-interest", "Interest", "Income"],
  ["cat-dividend", "Dividend", "Income"],
  ["cat-refund", "Refund", "Income"],
  ["cat-transfer", "Transfer", "Transfer"],
  ["cat-emi", "EMI", "Financial"],
  ["cat-loan", "Loan", "Financial"],
  ["cat-tax", "Tax & Fee", "Financial"],
  ["cat-other", "Other", "Other"],
].map(([id, name, groupName]) => ({
  id: id!,
  name: name!,
  ...(groupName !== undefined ? { groupName } : {}),
}));

/** `type` distribution; `adjustment` ~2% (signed); `selfTransfer`/`cashWithdrawal` transfers. */
function pickType(rng: () => number): TransactionType {
  const r = rng();
  if (r < 0.58) return "expense";
  if (r < 0.72) return "income";
  if (r < 0.8) return "selfTransfer";
  if (r < 0.83) return "cashWithdrawal";
  if (r < 0.88) return "refund";
  if (r < 0.92) return "interest";
  if (r < 0.95) return "dividend";
  if (r < 0.97) return "taxAndFee";
  if (r < 0.99) return "adjustment";
  return "expense";
}

export type GeneratedDataset = { entities: BackupEntities; size: number };

export function generateDataset(size: number, seed = 0xc0ffee): GeneratedDataset {
  const rng = mulberry32(seed ^ size);
  const NOW = BASE_MS + 400 * 24 * 60 * 60 * 1000;

  const accounts: Account[] = [
    {
      id: "acc-bank",
      name: "HDFC Bank",
      type: "bank",
      balanceMinor: 5_000_000,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    },
    {
      id: "acc-savings",
      name: "Savings",
      type: "bank",
      balanceMinor: 20_000_000,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    },
    {
      id: "acc-cash",
      name: "Cash",
      type: "cash",
      balanceMinor: 50_000,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    },
    {
      id: "acc-wallet",
      name: "Wallet",
      type: "wallet",
      balanceMinor: 30_000,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    },
  ];
  for (let i = 0; i < 3; i++) {
    accounts.push({
      id: `acc-card-${i}`,
      name: `Credit Card ${i}`,
      type: "creditCard",
      balanceMinor: paise(rng, 0, 500_000),
      creditLimitMinor: 1_000_000 + i * 500_000,
      statementDay: 1 + i * 5,
      dueDay: 15 + i * 5,
      annualFeeMinor: 0,
      network: "visa",
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    });
  }

  const categories: Category[] = CATEGORIES.map((c) => ({
    ...c,
    icon: "circle",
    isPreset: true,
    colorIndex: 0,
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "bench",
  }));

  const bankAccounts = accounts.filter((a) => a.type !== "creditCard").map((a) => a.id);
  const cardAccounts = accounts.filter((a) => a.type === "creditCard").map((a) => a.id);
  const expenseCats = categories
    .filter(
      (c) =>
        !["cat-salary", "cat-interest", "cat-dividend", "cat-refund", "cat-transfer"].includes(
          c.id,
        ),
    )
    .map((c) => c.id);
  const incomeCats = ["cat-salary", "cat-interest", "cat-dividend"];

  const transactions: Transaction[] = [];
  const splitAllocations: BackupEntities["splitAllocations"] = [];
  const people: BackupEntities["people"] = [
    { id: "person-1", name: "Friend", createdAt: NOW, updatedAt: NOW, deviceId: "bench" },
    { id: "person-2", name: "Roommate", createdAt: NOW, updatedAt: NOW, deviceId: "bench" },
  ];

  const dayMs = 24 * 60 * 60 * 1000;
  const span = 365 * 2; // ~2 years

  for (let i = 0; i < size; i++) {
    const type = pickType(rng);
    const dayOffset = Math.floor(rng() * span);
    const occurredAt = BASE_MS + dayOffset * dayMs + Math.floor(rng() * dayMs);
    const date = localDate(occurredAt);
    const id = `tx-${String(i).padStart(7, "0")}`;
    const isTransfer = type === "selfTransfer" || type === "cashWithdrawal";
    const isAdjustment = type === "adjustment";
    const sourceAccount = isTransfer
      ? bankAccounts[Math.floor(rng() * bankAccounts.length)]!
      : type === "expense" || type === "taxAndFee"
        ? rng() < 0.25
          ? cardAccounts[Math.floor(rng() * cardAccounts.length)]!
          : bankAccounts[Math.floor(rng() * bankAccounts.length)]!
        : bankAccounts[Math.floor(rng() * bankAccounts.length)]!;
    const amountMinor = isAdjustment
      ? (rng() < 0.5 ? -1 : 1) * paise(rng, 100, 500_000)
      : paise(rng, 100, 500_000);
    const categoryId =
      type === "expense" || type === "taxAndFee"
        ? expenseCats[Math.floor(rng() * expenseCats.length)]!
        : type === "income" || type === "interest" || type === "dividend"
          ? incomeCats[Math.floor(rng() * incomeCats.length)]!
          : type === "refund"
            ? "cat-refund"
            : undefined;

    const isSplit = type === "expense" && rng() < 0.08;
    let myPortionMinor: number | undefined;
    if (isSplit) {
      const share = paise(rng, 100, Math.max(101, Math.floor(amountMinor / 2)));
      myPortionMinor = amountMinor - share;
      splitAllocations.push({
        id: `sa-${id}`,
        amountMinor: share,
        personId: people[Math.floor(rng() * people.length)]!.id,
        transactionId: id,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "bench",
      });
    }

    transactions.push({
      id,
      amountMinor,
      occurredAt,
      localDate: date,
      note: `Synthetic ${type} ${i}`,
      type,
      ...(sourceAccount ? { accountId: sourceAccount } : {}),
      ...(isTransfer
        ? { toAccountId: bankAccounts.find((a) => a !== sourceAccount) ?? bankAccounts[0]! }
        : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(rng() < 0.05 ? { paidByPersonId: people[Math.floor(rng() * people.length)]!.id } : {}),
      ...(type === "refund" && transactions.length > 0
        ? { refundedTransactionId: transactions[Math.floor(rng() * transactions.length)]!.id }
        : {}),
      ...(rng() < 0.03
        ? {
            paymentMethod: (["cash", "upi", "card", "netBanking", "wallet", "other"] as const)[
              Math.floor(rng() * 6)
            ],
          }
        : {}),
      ...(rng() < 0.02 ? { merchantName: `Merchant ${Math.floor(rng() * 50)}` } : {}),
      isSplit,
      ...(myPortionMinor !== undefined ? { myPortionMinor } : {}),
      isLendingRepayment: rng() < 0.03,
      isCardPaymentSettlement: false,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    });
  }

  // recurring payments + occurrences
  const recurringPayments: RecurringPayment[] = [];
  const recurringOccurrences: RecurringOccurrence[] = [];
  const recurCount = Math.max(10, Math.floor(size / 200));
  for (let i = 0; i < recurCount; i++) {
    const pid = `rp-${i}`;
    recurringPayments.push({
      id: pid,
      name: `Recurring ${i}`,
      expectedAmountMinor: paise(rng, 100_000, 500_000),
      cadence: (["daily", "monthly", "quarterly", "halfYearly", "yearly"] as const)[
        Math.floor(rng() * 5)
      ]!,
      startDate: "2024-01-01",
      isSubscription: rng() < 0.5,
      isNecessary: rng() < 0.5,
      isActive: true,
      autopayEnabled: rng() < 0.3,
      isIncome: rng() < 0.2,
      isPaused: rng() < 0.1,
      accountId: bankAccounts[i % bankAccounts.length]!,
      ...(expenseCats[i % expenseCats.length]
        ? { categoryId: expenseCats[i % expenseCats.length]! }
        : {}),
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    });
    for (let m = 0; m < 24; m++) {
      const paid = rng() < 0.7;
      recurringOccurrences.push({
        id: `ro-${i}-${m}`,
        parentId: pid,
        dueDate: `2024-${String((m % 12) + 1).padStart(2, "0")}-01`,
        expectedAmountMinor: recurringPayments[i]!.expectedAmountMinor,
        isPaid: paid,
        isBounced: !paid && rng() < 0.05,
        ...(paid
          ? {
              paidDate: `2024-${String((m % 12) + 1).padStart(2, "0")}-03`,
              actualAmountMinor: recurringPayments[i]!.expectedAmountMinor,
            }
          : {}),
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "bench",
      });
    }
  }

  // investments + occurrences
  const investments: Investment[] = [];
  const investmentOccurrences: InvestmentOccurrence[] = [];
  const invCount = Math.max(5, Math.floor(size / 500));
  for (let i = 0; i < invCount; i++) {
    const iid = `inv-${i}`;
    investments.push({
      id: iid,
      instrumentType: (["mutualFund", "stock", "epf", "gold", "recurringDeposit"] as const)[
        Math.floor(rng() * 5)
      ]!,
      name: `Investment ${i}`,
      amountMinor: paise(rng, 100_000, 1_000_000),
      date: "2024-01-01",
      note: "",
      accountId: bankAccounts[i % bankAccounts.length]!,
      isRecurring: rng() < 0.5,
      isActive: true,
      isPaused: false,
      autopayEnabled: false,
      priorAmountMinor: 0,
      currentValueMinor: paise(rng, 100_000, 2_000_000),
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    });
    for (let m = 0; m < 12; m++) {
      investmentOccurrences.push({
        id: `io-${i}-${m}`,
        parentId: iid,
        dueDate: `2024-${String(m + 1).padStart(2, "0")}-01`,
        expectedAmountMinor: 10_000,
        isContributed: rng() < 0.7,
        isBounced: false,
        isPaused: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "bench",
      });
    }
  }

  // credit-card EMIs + installments
  const creditCardEMIs: CreditCardEMI[] = [];
  const emiInstallments: EMIInstallment[] = [];
  for (let i = 0; i < Math.max(2, Math.floor(size / 2000)); i++) {
    const eid = `emi-${i}`;
    const tenure = 12;
    creditCardEMIs.push({
      id: eid,
      name: `Card EMI ${i}`,
      accountId: cardAccounts[i % Math.max(1, cardAccounts.length)]!,
      principalAmountMinor: paise(rng, 100_000, 1_000_000),
      monthlyAmountMinor: 10_000,
      tenureMonths: tenure,
      startDate: "2024-01-01",
      isActive: true,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    });
    for (let m = 1; m <= tenure; m++)
      emiInstallments.push({
        id: `ei-${i}-${m}`,
        parentId: eid,
        installmentNumber: m,
        dueDate: `2024-${String(m).padStart(2, "0")}-01`,
        amountMinor: 10_000,
        isPaid: rng() < 0.5,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "bench",
      });
  }

  // loans + installments
  const loans: Loan[] = [];
  const loanInstallments: LoanInstallment[] = [];
  for (let i = 0; i < Math.max(1, Math.floor(size / 5000)); i++) {
    const lid = `loan-${i}`;
    const tenure = 60;
    loans.push({
      id: lid,
      name: `Loan ${i}`,
      principalAmountMinor: paise(rng, 1_000_000, 10_000_000),
      emiAmountMinor: 20_000,
      tenureMonths: tenure,
      startDate: "2024-01-01",
      accountId: bankAccounts[i % bankAccounts.length]!,
      isActive: true,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "bench",
    });
    for (let m = 1; m <= tenure; m++)
      loanInstallments.push({
        id: `li-${i}-${m}`,
        parentId: lid,
        installmentNumber: m,
        dueDate: `2024-${String((m % 12) + 1).padStart(2, "0")}-01`,
        amountMinor: 20_000,
        isPaid: rng() < 0.3,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "bench",
      });
  }

  const entities: BackupEntities = {
    accounts,
    creditLimitGroups: [],
    categories,
    transactions,
    people,
    recurringPayments,
    recurringOccurrences,
    investments,
    investmentOccurrences,
    creditCardEMIs,
    emiInstallments,
    loans,
    loanInstallments,
    lendingEntries: [],
    splitAllocations,
    cardPayments: [],
  };
  return { entities, size };
}

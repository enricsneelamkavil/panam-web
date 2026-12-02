/**
 * Credit-card EMIs, EMI installments, loans and loan installments —
 * `03` §4 rows 6–7, `09` §6.4/§8.1.
 *
 * Deleting a `CreditCardEMI`/`Loan` cascade-deletes its installments and
 * their events. Paid installments project an event; the projected date is
 * `paidDate ?? dueDate` (domain projector). The EMI principal never moves a
 * balance by itself (`05` §6) — only the payment transactions do, and those
 * are independent rows.
 */

import type {
  CreditCardEMI,
  Draft,
  EMIInstallment,
  Loan,
  LoanInstallment,
  UUID,
} from "@/domain/models/entities";
import { projectEmiInstallment, projectLoanInstallment } from "@/domain/events/projector";

import type { RepoContext } from "./run";
import { touched, withIdentity, write } from "./run";
import { removeEventsFor, syncEvent } from "./events";

async function syncEmiEvent(ctx: RepoContext, installment: EMIInstallment): Promise<void> {
  const { db } = ctx;
  if (!installment.isPaid || !installment.parentId) {
    await removeEventsFor(ctx, [installment.id]);
    return;
  }
  const parent = await db.creditCardEMIs.get(installment.parentId);
  if (!parent) {
    await removeEventsFor(ctx, [installment.id]);
    return;
  }
  await syncEvent(ctx, projectEmiInstallment(parent, installment));
}

async function syncLoanEvent(ctx: RepoContext, installment: LoanInstallment): Promise<void> {
  const { db } = ctx;
  if (!installment.isPaid || !installment.parentId) {
    await removeEventsFor(ctx, [installment.id]);
    return;
  }
  const parent = await db.loans.get(installment.parentId);
  if (!parent) {
    await removeEventsFor(ctx, [installment.id]);
    return;
  }
  await syncEvent(ctx, projectLoanInstallment(parent, installment));
}

export type CreditCardEmisRepository = {
  get(id: UUID): Promise<CreditCardEMI | null>;
  list(): Promise<CreditCardEMI[]>;
  create(draft: Draft<CreditCardEMI>): Promise<CreditCardEMI>;
  put(entity: CreditCardEMI): Promise<void>;
  update(id: UUID, patch: Partial<CreditCardEMI>): Promise<CreditCardEMI | null>;
  remove(id: UUID): Promise<{ deleted: boolean; installmentsRemoved: number }>;
};

export function creditCardEmisRepository(ctx: RepoContext): CreditCardEmisRepository {
  const { db } = ctx;

  return {
    async get(id) {
      return (await db.creditCardEMIs.get(id)) ?? null;
    },

    async list() {
      return db.creditCardEMIs.toArray();
    },

    async create(draft) {
      const emi = withIdentity<CreditCardEMI>(ctx, draft);
      await write(ctx, () => db.creditCardEMIs.put(emi));
      return emi;
    },

    async put(entity) {
      await write(ctx, () => db.creditCardEMIs.put(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.creditCardEMIs.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await db.creditCardEMIs.put(next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const emi = await db.creditCardEMIs.get(id);
        if (!emi) return { deleted: false, installmentsRemoved: 0 };

        const installments = await db.emiInstallments.where("parentId").equals(id).toArray();
        if (installments.length > 0) {
          await removeEventsFor(
            ctx,
            installments.map((installment) => installment.id),
          );
          await db.emiInstallments.where("parentId").equals(id).delete();
        }

        await db.creditCardEMIs.delete(id);
        return { deleted: true, installmentsRemoved: installments.length };
      });
    },
  };
}

export type EmiInstallmentsRepository = {
  get(id: UUID): Promise<EMIInstallment | null>;
  listByParent(parentId: UUID): Promise<EMIInstallment[]>;
  create(draft: Draft<EMIInstallment>): Promise<EMIInstallment>;
  put(entity: EMIInstallment): Promise<void>;
  update(id: UUID, patch: Partial<EMIInstallment>): Promise<EMIInstallment | null>;
  remove(id: UUID): Promise<boolean>;
};

export function emiInstallmentsRepository(ctx: RepoContext): EmiInstallmentsRepository {
  const { db } = ctx;

  // reject a new write that would introduce an invalid payment relationship
  async function assertValidPaymentRefs(row: EMIInstallment): Promise<void> {
    if (row.parentId && !(await db.creditCardEMIs.get(row.parentId))) {
      throw new Error("EMI installment references a missing parent EMI");
    }
    if (row.linkedTransactionId && !(await db.transactions.get(row.linkedTransactionId))) {
      throw new Error("EMI installment references a missing linked transaction");
    }
  }

  return {
    async get(id) {
      return (await db.emiInstallments.get(id)) ?? null;
    },

    async listByParent(parentId) {
      return db.emiInstallments.where("parentId").equals(parentId).toArray();
    },

    async create(draft) {
      const installment = withIdentity<EMIInstallment>(ctx, draft);
      await write(ctx, async () => {
        await assertValidPaymentRefs(installment);
        await db.emiInstallments.put(installment);
        await syncEmiEvent(ctx, installment);
      });
      return installment;
    },

    async put(entity) {
      await write(ctx, () => db.emiInstallments.put(entity)); // restore/legacy path; not validated
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.emiInstallments.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await assertValidPaymentRefs(next);
        await db.emiInstallments.put(next);
        await syncEmiEvent(ctx, next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const installment = await db.emiInstallments.get(id);
        if (!installment) return false;
        await removeEventsFor(ctx, [id]);
        await db.emiInstallments.delete(id);
        return true;
      });
    },
  };
}

export type LoansRepository = {
  get(id: UUID): Promise<Loan | null>;
  list(): Promise<Loan[]>;
  create(draft: Draft<Loan>): Promise<Loan>;
  put(entity: Loan): Promise<void>;
  update(id: UUID, patch: Partial<Loan>): Promise<Loan | null>;
  remove(id: UUID): Promise<{ deleted: boolean; installmentsRemoved: number }>;
};

export function loansRepository(ctx: RepoContext): LoansRepository {
  const { db } = ctx;

  return {
    async get(id) {
      return (await db.loans.get(id)) ?? null;
    },

    async list() {
      return db.loans.toArray();
    },

    async create(draft) {
      const loan = withIdentity<Loan>(ctx, draft);
      await write(ctx, () => db.loans.put(loan));
      return loan;
    },

    async put(entity) {
      await write(ctx, () => db.loans.put(entity));
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.loans.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await db.loans.put(next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const loan = await db.loans.get(id);
        if (!loan) return { deleted: false, installmentsRemoved: 0 };

        const installments = await db.loanInstallments.where("parentId").equals(id).toArray();
        if (installments.length > 0) {
          await removeEventsFor(
            ctx,
            installments.map((installment) => installment.id),
          );
          await db.loanInstallments.where("parentId").equals(id).delete();
        }

        await db.loans.delete(id);
        return { deleted: true, installmentsRemoved: installments.length };
      });
    },
  };
}

export type LoanInstallmentsRepository = {
  get(id: UUID): Promise<LoanInstallment | null>;
  listByParent(parentId: UUID): Promise<LoanInstallment[]>;
  create(draft: Draft<LoanInstallment>): Promise<LoanInstallment>;
  put(entity: LoanInstallment): Promise<void>;
  update(id: UUID, patch: Partial<LoanInstallment>): Promise<LoanInstallment | null>;
  remove(id: UUID): Promise<boolean>;
};

export function loanInstallmentsRepository(ctx: RepoContext): LoanInstallmentsRepository {
  const { db } = ctx;

  // reject a new write that would introduce an invalid payment relationship
  async function assertValidPaymentRefs(row: LoanInstallment): Promise<void> {
    if (row.parentId && !(await db.loans.get(row.parentId))) {
      throw new Error("loan installment references a missing parent loan");
    }
    if (row.linkedTransactionId && !(await db.transactions.get(row.linkedTransactionId))) {
      throw new Error("loan installment references a missing linked transaction");
    }
  }

  return {
    async get(id) {
      return (await db.loanInstallments.get(id)) ?? null;
    },

    async listByParent(parentId) {
      return db.loanInstallments.where("parentId").equals(parentId).toArray();
    },

    async create(draft) {
      const installment = withIdentity<LoanInstallment>(ctx, draft);
      await write(ctx, async () => {
        await assertValidPaymentRefs(installment);
        await db.loanInstallments.put(installment);
        await syncLoanEvent(ctx, installment);
      });
      return installment;
    },

    async put(entity) {
      await write(ctx, () => db.loanInstallments.put(entity)); // restore/legacy path; not validated
    },

    async update(id, patch) {
      return write(ctx, async () => {
        const existing = await db.loanInstallments.get(id);
        if (!existing) return null;
        const next = touched(ctx, { ...existing, ...patch, id });
        await assertValidPaymentRefs(next);
        await db.loanInstallments.put(next);
        await syncLoanEvent(ctx, next);
        return next;
      });
    },

    async remove(id) {
      return write(ctx, async () => {
        const installment = await db.loanInstallments.get(id);
        if (!installment) return false;
        await removeEventsFor(ctx, [id]);
        await db.loanInstallments.delete(id);
        return true;
      });
    },
  };
}

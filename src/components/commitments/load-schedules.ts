import {
  recurringPaymentsRepository,
  recurringOccurrencesRepository,
} from "@/data/repositories/recurring";
import {
  creditCardEmisRepository,
  emiInstallmentsRepository,
  loansRepository,
  loanInstallmentsRepository,
} from "@/data/repositories/loans";
import {
  investmentsRepository,
  investmentOccurrencesRepository,
} from "@/data/repositories/investments";
import type { RepoContext } from "@/data/repositories/run";
import type { DuesInput } from "@/domain/services/dues";
export async function loadSchedules(ctx: RepoContext): Promise<DuesInput> {
  const rp = await recurringPaymentsRepository(ctx).list();
  const ro = (
    await Promise.all(rp.map((p) => recurringOccurrencesRepository(ctx).listByParent(p.id)))
  ).flat();
  const emis = await creditCardEmisRepository(ctx).list();
  const ei = (
    await Promise.all(emis.map((e) => emiInstallmentsRepository(ctx).listByParent(e.id)))
  ).flat();
  const loans = await loansRepository(ctx).list();
  const li = (
    await Promise.all(loans.map((l) => loanInstallmentsRepository(ctx).listByParent(l.id)))
  ).flat();
  const inv = await investmentsRepository(ctx).list();
  const io = (
    await Promise.all(inv.map((i) => investmentOccurrencesRepository(ctx).listByParent(i.id)))
  ).flat();
  const input: DuesInput = {
    recurringOccurrences: ro,
    recurringPayments: rp,
    investmentOccurrences: io,
    investments: inv,
    emiInstallments: ei,
    emis,
    loanInstallments: li,
    loans,
  };
  return input;
}

import type { Metadata } from "next";
import { TransactionDetail } from "@/components/transactions/transaction-detail";
export const metadata: Metadata = { title: "Transaction detail" };
export default function Page() {
  return <TransactionDetail />;
}

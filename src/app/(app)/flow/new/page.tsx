import type { Metadata } from "next";
import { TransactionForm } from "@/components/transactions/transaction-form";
export const metadata: Metadata = { title: "Add transaction" };
export default function Page() { return <TransactionForm mode="create" />; }

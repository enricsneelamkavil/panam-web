import type { Metadata } from "next";
import { CardPaymentForm } from "@/components/cards/card-payment";
export const metadata: Metadata = { title: "Record card payment" };
export default function Page() {
  return <CardPaymentForm />;
}

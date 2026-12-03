import type { Metadata } from "next";

import { AccountNew } from "@/components/accounts/account-new";

export const metadata: Metadata = { title: "Add account" };

export default function Page() {
  return <AccountNew />;
}

import Link from "next/link";
import type { Metadata } from "next";
export const metadata: Metadata = { title: "Financial Imports" };
export default function Page() {
  return (
    <Link
      href="/email/"
      className="block p-4 hover:bg-muted underline"
      title="Open the unified Financial Imports (Sources + Review)"
    >
      Financial Imports — open Sources &amp; Review →
    </Link>
  );
}

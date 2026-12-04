"use client";
import { useSearchParams } from "next/navigation";
import { LendingEntryForm } from "./lending-entry-form";
export function LendingEntryNew() {
  const search = useSearchParams();
  const personId = search.get("personId") ?? undefined;
  return <LendingEntryForm mode="create" {...(personId ? { personId } : {})} />;
}

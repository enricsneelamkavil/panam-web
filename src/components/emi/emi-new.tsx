"use client";
import { useSearchParams } from "next/navigation";
import { EmiForm } from "./emi-form";
export function EmiNew() {
  const search = useSearchParams();
  const cardId = search.get("id") ?? undefined;
  return <EmiForm mode="create" {...(cardId ? { cardId } : {})} />;
}

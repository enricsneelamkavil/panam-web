"use client";
import { useAppInit } from "@/state/app-init";
import { formatPaise } from "@/domain/money";
export function useDisplayAmount() {
  const { settings } = useAppInit();
  return settings?.amountsHidden ? () => "••••" : formatPaise;
}

"use client";

import type { RepoContext } from "@/data/repositories/run";

import { useAppInit } from "./app-init";

/** Shared repository context once app initialization is ready. */
export function useRepoContext(): RepoContext | null {
  return useAppInit().repoContext;
}

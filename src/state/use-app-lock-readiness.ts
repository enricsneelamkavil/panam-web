"use client";

import { useLiveQuery } from "dexie-react-hooks";

import {
  readAppLockPrompt,
  withAppLockDatabase,
  type AppLockReadiness,
  type AppLockScope,
} from "@/data/repositories/app-lock";
import type { RepoContext } from "@/data/repositories/run";

export function useAppLockReadiness({ databaseName, ownerId }: AppLockScope, ctx?: RepoContext) {
  type Prompt = { readiness: AppLockReadiness; recoveryCandidate: boolean };
  return useLiveQuery<Prompt, Prompt>(
    () => {
      const scope = { databaseName, ownerId };
      return ctx
        ? readAppLockPrompt(ctx, scope)
        : withAppLockDatabase(databaseName, (repo) => readAppLockPrompt(repo, scope));
    },
    [ctx, databaseName, ownerId],
    { readiness: { status: "checking" }, recoveryCandidate: false },
  );
}

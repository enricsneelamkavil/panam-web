"use client";

import { useLiveQuery } from "dexie-react-hooks";

import {
  readAppLockReadiness,
  withAppLockDatabase,
  type AppLockReadiness,
  type AppLockScope,
} from "@/data/repositories/app-lock";
import type { RepoContext } from "@/data/repositories/run";

export function useAppLockReadiness({ databaseName, ownerId }: AppLockScope, ctx?: RepoContext) {
  return useLiveQuery<AppLockReadiness, AppLockReadiness>(
    () => {
      const scope = { databaseName, ownerId };
      return ctx
        ? readAppLockReadiness(ctx, scope)
        : withAppLockDatabase(databaseName, (repo) => readAppLockReadiness(repo, scope));
    },
    [ctx, databaseName, ownerId],
    { status: "checking" },
  );
}

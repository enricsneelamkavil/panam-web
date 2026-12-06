/** Read-only MoneyEvent projection access; no raw Dexie in UI. */
import type { MoneyEvent } from "@/domain/models/entities";

import type { RepoContext } from "./run";

export type EventsRepository = {
  list(): Promise<MoneyEvent[]>;
  searchTokens(token: string): Promise<MoneyEvent[]>;
};

export function eventsRepository(ctx: RepoContext): EventsRepository {
  return {
    async list() {
      return ctx.db.events.toArray();
    },
    async searchTokens(token: string) {
      const q = token.trim().toLowerCase();
      if (q === "") return ctx.db.events.toArray();
      const all = await ctx.db.events.toArray();
      return all.filter(
        (e) =>
          e.tokens.some((t) => t.toLowerCase().includes(q)) ||
          e.note.toLowerCase().includes(q) ||
          (e.merchant ?? "").toLowerCase().includes(q),
      );
    },
  };
}

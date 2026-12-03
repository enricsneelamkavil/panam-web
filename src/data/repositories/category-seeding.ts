/**
 * FP-MD-004: seed the original 21 presets once when `categories` count is 0.
 * Never overwrites or duplicates; no novel defaults.
 */
import { presetCategoryDrafts } from "@/domain/services/category-seeding";

import { categoriesRepository } from "./categories";
import type { RepoContext } from "./run";
import { write } from "./run";

export async function seedPresetCategories(ctx: RepoContext): Promise<number> {
  return write(ctx, async () => {
    const count = await ctx.db.categories.count();
    const drafts = presetCategoryDrafts(count);
    if (drafts.length === 0) return 0;
    const repo = categoriesRepository(ctx);
    for (const draft of drafts) {
      await repo.create(draft);
    }
    return drafts.length;
  });
}

import { describe, expect, it } from "vitest";
import { CATEGORY_PRESETS, CATEGORY_PRESET_COUNT, presetCategoryDrafts } from "./category-seeding";

describe("category seeding FP-MD-004", () => {
  it("original 21 presets once when count=0; no overwrite", () => {
    expect(CATEGORY_PRESET_COUNT).toBe(21);
    expect(CATEGORY_PRESETS.length).toBe(21);
    expect(CATEGORY_PRESETS.map((c) => c.name)).toEqual([
      "Meal",
      "Snacks",
      "Cafe Hop",
      "Utility Bill",
      "Insurance",
      "Investment",
      "Fuel",
      "Family",
      "Vehicle",
      "Donation",
      "Gadgets",
      "Dress",
      "Gym",
      "Medical",
      "Self Transfer",
      "Lent Money",
      "Accessories",
      "Movie",
      "Subscription",
      "Travel",
      "Credit Card Bill",
    ]);
    const drafts = presetCategoryDrafts(0);
    expect(drafts.length).toBe(21);
    expect(drafts[0]?.isPreset).toBe(true);
    expect(drafts[0]?.colorIndex).toBe(0);
    expect(presetCategoryDrafts(1)).toEqual([]);
  });
});

import type { Category, Draft } from "../models/entities";

/** Exact original 21 presets (`docs/archive/03-data-models.md` §3.3). No extra categories. */
export const CATEGORY_PRESETS: readonly { name: string; icon: string }[] = [
  { name: "Meal", icon: "Utensils" },
  { name: "Snacks", icon: "Apple" },
  { name: "Cafe Hop", icon: "Coffee" },
  { name: "Utility Bill", icon: "Zap" },
  { name: "Insurance", icon: "Shield" },
  { name: "Investment", icon: "TrendingUp" },
  { name: "Fuel", icon: "Fuel" },
  { name: "Family", icon: "Users" },
  { name: "Vehicle", icon: "Car" },
  { name: "Donation", icon: "Heart" },
  { name: "Gadgets", icon: "Smartphone" },
  { name: "Dress", icon: "Shirt" },
  { name: "Gym", icon: "Dumbbell" },
  { name: "Medical", icon: "Cross" },
  { name: "Self Transfer", icon: "ArrowLeftRight" },
  { name: "Lent Money", icon: "HandCoins" },
  { name: "Accessories", icon: "Sparkles" },
  { name: "Movie", icon: "Clapperboard" },
  { name: "Subscription", icon: "Repeat" },
  { name: "Travel", icon: "Plane" },
  { name: "Credit Card Bill", icon: "CreditCard" },
];

export const CATEGORY_PRESET_COUNT = 21;

export function presetCategoryDrafts(existingCount: number): Draft<Category>[] {
  if (existingCount > 0) return [];
  return CATEGORY_PRESETS.map((p, index) => ({
    name: p.name,
    icon: p.icon,
    isPreset: true,
    colorIndex: index,
  }));
}

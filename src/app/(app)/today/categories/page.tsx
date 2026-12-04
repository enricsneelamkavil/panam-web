import type { Metadata } from "next";
import { CategoriesScreen } from "@/components/today/categories-screen";
export const metadata: Metadata = { title: "Category breakdown" };
export default function Page() {
  return <CategoriesScreen />;
}

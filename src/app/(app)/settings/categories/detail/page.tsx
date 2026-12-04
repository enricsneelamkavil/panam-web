import type { Metadata } from "next";
import { CategoryDetail } from "@/components/master-data/category-detail";
export const metadata: Metadata = { title: "Edit category" };
export default function Page() {
  return <CategoryDetail />;
}

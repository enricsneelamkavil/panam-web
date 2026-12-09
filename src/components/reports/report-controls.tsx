import { ContentTabs } from "@/components/ui/content-tabs";

export function ReportViews<T extends string>({
  views,
  selected,
  onSelect,
}: {
  views: readonly T[];
  selected: T;
  onSelect: (value: T) => void;
}) {
  return (
    <ContentTabs
      ariaLabel="Report views"
      items={views.map((view) => ({ value: view, label: view }))}
      value={selected}
      onSelect={onSelect}
    />
  );
}
export function monthLabel(key: string) {
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${key.slice(0, 7)}-01T00:00:00Z`));
}

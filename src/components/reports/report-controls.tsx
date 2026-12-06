import { Button } from "@/components/ui/button";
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
    <div aria-label="Report views" className="flex flex-wrap gap-1 border-b pb-2">
      {views.map((view) => (
        <Button
          size="sm"
          key={view}
          aria-pressed={view === selected}
          variant={view === selected ? "secondary" : "outline"}
          onClick={() => onSelect(view)}
        >
          {view}
        </Button>
      ))}
    </div>
  );
}
export function monthLabel(key: string) {
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${key.slice(0, 7)}-01T00:00:00Z`));
}

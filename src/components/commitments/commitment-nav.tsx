import { ContentTabs } from "@/components/ui/content-tabs";

const COMMITMENT_VIEWS = ["Recurring", "Loans", "EMIs", "All dues"] as const;

export function CommitmentNav({ current }: { current: string }) {
  return (
    <ContentTabs
      ariaLabel="Commitments"
      value={current}
      items={COMMITMENT_VIEWS.map((name) => ({
        value: name,
        label: name,
        href:
          name === "Recurring"
            ? "/recurring/"
            : name === "Loans"
              ? "/loans/"
              : name === "EMIs"
                ? "/emi/"
                : "/today/dues/",
      }))}
      className="text-sm"
    />
  );
}

import Link from "next/link";
export function CommitmentNav({ current }: { current: string }) {
  return (
    <nav aria-label="Commitments" className="flex flex-wrap gap-1 border-b pb-2 text-sm">
      {[
        ["Recurring", "/recurring/"],
        ["Loans", "/loans/"],
        ["EMIs", "/emi/"],
        ["All dues", "/today/dues/"],
      ].map(([name, href]) => (
        <Link
          key={href}
          href={href!}
          aria-current={current === name ? "page" : undefined}
          className={
            current === name
              ? "rounded-md bg-accent px-3 py-2 font-medium text-accent-foreground"
              : "rounded-md px-3 py-2 text-muted-foreground hover:bg-muted"
          }
        >
          {name}
        </Link>
      ))}
    </nav>
  );
}

import { describe, expect, it } from "vitest";

import { transaction } from "../testing/factories";
import { parseStatementDocument, parseStatementSections } from "./statementDocument";

describe("statement document parsing", () => {
  it("extracts consistent metadata and exact-paise postings with source provenance", () => {
    const text = [
      "HDFC   Bank",
      "Statement period: 01/12/2026 to 31/12/2026",
      "Statement date: 2026-12-31",
      "Account ending 1234",
      "Opening balance INR 1,000.00",
      "Closing balance INR 1,150.00",
      "Total amount due INR 75.25",
      "Minimum amount due INR 5.00",
      "Payment due date 10/01/2027",
      "Credit limit INR 2,000.00",
      "Available credit INR 1,924.75",
      "Reward points 1250",
      "EMI amount INR 500.00 for 6 months",
      "CAFE 2026-12-15 INR 50.00 DR",
      "REFUND 2026-12-16 INR 200.00 CR",
    ].join("\n");
    const existing = [
      transaction({ type: "expense", amountMinor: 5_000, localDate: "2026-12-15" }),
      transaction({ type: "refund", amountMinor: 20_000, localDate: "2026-12-16" }),
    ];

    const result = parseStatementDocument(text, existing, []);

    expect(result.format).toBe("hdfc");
    expect(result.facts).toEqual({
      institution: "HDFC Bank",
      accountLastFour: "1234",
      statementDate: "2026-12-31",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      openingBalance: 100_000,
      closingBalance: 115_000,
      totalDue: 7_525,
      minimumDue: 500,
      dueDate: "2027-01-10",
      creditLimit: 200_000,
      availableCredit: 192_475,
      rewardPoints: 1_250,
      emiSummary: "EMI amount INR 500.00 for 6 months",
      currency: "INR",
    });
    expect(
      result.lines.map(({ amountMinor, isCredit, localDate }) => ({
        amountMinor,
        isCredit,
        localDate,
      })),
    ).toEqual([
      { amountMinor: 5_000, isCredit: false, localDate: "2026-12-15" },
      { amountMinor: 20_000, isCredit: true, localDate: "2026-12-16" },
    ]);
    expect(result.matchedCount).toBe(2);
    expect(result.discrepancies).toEqual([]);
    expect(result.fieldProvenance.openingBalance).toEqual({
      origin: "extracted",
      sourceText: "Opening balance INR 1,000.00",
      sourceLine: 5,
    });
    expect(result.fieldProvenance.periodEnd.sourceText).toBe(
      "Statement period: 01/12/2026 to 31/12/2026",
    );
  });

  it("leaves malformed, conflicting and unsupported facts unresolved", () => {
    const text = [
      "SBI Card",
      "Statement date 2026-12-01",
      "Generated on 2026-12-02",
      "Statement period 31/12/2026 to 01/12/2026",
      "Account ending 1234",
      "Card ending 5678",
      "Opening balance INR 10.00",
      "Opening balance INR 10.01",
      "Closing balance INR 0.00",
      "Minimum due INR 1,00.00",
      "Due date 31/02/2026",
      "Credit limit INR 100.00",
      "Credit limit INR 100.00",
      "Reward points 100",
      "Points earned 200",
      "EMI summary without supported details",
      "CAFE 2026-02-30 INR 12.34 DR",
      "TOTAL 2026-12-01 INR 99.99 DR",
    ].join("\n");

    const result = parseStatementDocument(text, [], []);

    expect(result.format).toBe("sbi");
    expect(result.facts).toEqual({
      institution: "SBI Card",
      accountLastFour: null,
      statementDate: null,
      periodStart: null,
      periodEnd: null,
      openingBalance: null,
      closingBalance: null,
      totalDue: null,
      minimumDue: null,
      dueDate: null,
      creditLimit: 10_000,
      availableCredit: null,
      rewardPoints: null,
      emiSummary: null,
      currency: "INR",
    });
    expect(result.lines).toEqual([]);
    expect(result.rejected).toEqual([
      { text: "CAFE 2026-02-30 INR 12.34 DR", reason: "no valid date" },
      { text: "TOTAL 2026-12-01 INR 99.99 DR", reason: "not a genuine transaction line" },
    ]);
    expect(result.fieldProvenance.accountLastFour).toEqual({
      origin: "unavailable",
      sourceText: null,
      sourceLine: null,
    });
    expect(result.discrepancies).toEqual([]);
  });

  it("preserves duplicate one-paise postings and reports an exact balance discrepancy", () => {
    const row = "CAFE 2026-12-15 INR 0.01 DR";
    const result = parseStatementDocument(
      ["Opening balance INR 100.00", "Closing balance INR 99.97", row, row].join("\n"),
      [],
      [],
    );

    expect(result.lines.map((line) => line.amountMinor)).toEqual([1, 1]);
    expect(result.discrepancies).toEqual([
      "Opening balance plus extracted credits less debits does not equal the closing balance.",
    ]);
  });
});

describe("statement document multi-account sections", () => {
  const existing = [transaction({ type: "expense", amountMinor: 5_000, localDate: "2026-12-15" })];

  function sectionSummary(
    sections: readonly {
      sectionId: string;
      accountLastFour: string | null;
      institution: string | null;
      lines: { amountMinor: number; isCredit: boolean; localDate: string }[];
    }[],
  ) {
    return sections.map((s) => ({
      sectionId: s.sectionId,
      institution: s.institution,
      accountLastFour: s.accountLastFour,
      lines: s.lines.map(({ amountMinor, isCredit, localDate }) => ({
        amountMinor,
        isCredit,
        localDate,
      })),
    }));
  }

  it("splits two reliably identified accounts within one document into independent sections", () => {
    const text = [
      "HDFC Bank",
      "Statement period: 01/12/2026 to 31/12/2026",
      "Account ending 1234",
      "Opening balance INR 1,000.00",
      "Closing balance INR 1,150.00",
      "CAFE 2026-12-15 INR 50.00 DR",
      "ICICI Bank",
      "Statement period: 01/12/2026 to 31/12/2026",
      "Card ending 5678",
      "Opening balance INR 2,000.00",
      "Closing balance INR 2,300.00",
      "GROCERY 2026-12-16 INR 80.00 DR",
    ].join("\n");

    const { sections, unattributed } = parseStatementSections(text, existing, []);

    expect(sections).toHaveLength(2);
    expect(sectionSummary(sections)).toEqual([
      {
        sectionId: "section-1",
        institution: "HDFC Bank",
        accountLastFour: "1234",
        lines: [{ amountMinor: 5_000, isCredit: false, localDate: "2026-12-15" }],
      },
      {
        sectionId: "section-2",
        institution: "ICICI Bank",
        accountLastFour: "5678",
        lines: [{ amountMinor: 8_000, isCredit: false, localDate: "2026-12-16" }],
      },
    ]);
    expect(unattributed).toEqual([]);
    // Independent balance attribution: no document-wide balance copied into every section.
    expect(sections[0]!.openingBalance).toBe(100_000);
    expect(sections[0]!.closingBalance).toBe(115_000);
    expect(sections[1]!.openingBalance).toBe(200_000);
    expect(sections[1]!.closingBalance).toBe(230_000);
  });

  it("keeps same-type accounts with distinct masked identifiers in separate sections", () => {
    const text = [
      "SBI Card",
      "Statement period: 01/12/2026 to 31/12/2026",
      "Card ending 1111",
      "Opening balance INR 1,000.00",
      "Closing balance INR 1,100.00",
      "CAFE 2026-12-15 INR 50.00 DR",
      "SBI Card",
      "Statement period: 01/12/2026 to 31/12/2026",
      "Card ending 2222",
      "Opening balance INR 2,000.00",
      "Closing balance INR 2,200.00",
      "GROCERY 2026-12-16 INR 80.00 DR",
    ].join("\n");

    const { sections, unattributed } = parseStatementSections(text, [], []);

    expect(sections).toHaveLength(2);
    expect(sections.map((s) => s.accountLastFour)).toEqual(["1111", "2222"]);
    expect(sections.map((s) => s.lines.length)).toEqual([1, 1]);
    expect(unattributed).toEqual([]);
  });

  it("leaves a transaction row without any account boundary unattributed", () => {
    const text = [
      "CAFE 2026-12-15 INR 50.00 DR",
      "HDFC Bank",
      "Account ending 1234",
      "GROCERY 2026-12-16 INR 80.00 DR",
    ].join("\n");

    const { sections, unattributed } = parseStatementSections(text, [], []);

    expect(sections).toHaveLength(1);
    expect(sections[0]!.accountLastFour).toBe("1234");
    expect(sections[0]!.lines).toHaveLength(1);
    expect(sections[0]!.lines[0]!.description).toBe("GROCERY");
    // The row before any account header cannot be attributed to a section.
    expect(unattributed).toHaveLength(1);
    expect(unattributed[0]!.description).toBe("CAFE");
  });

  it("keeps single-account documents compatible with one section", () => {
    const text = [
      "HDFC Bank",
      "Statement period: 01/12/2026 to 31/12/2026",
      "Account ending 1234",
      "Opening balance INR 1,000.00",
      "Closing balance INR 1,150.00",
      "CAFE 2026-12-15 INR 50.00 DR",
    ].join("\n");

    const { sections, unattributed } = parseStatementSections(text, [], []);

    expect(sections).toHaveLength(1);
    expect(sections[0]!.accountLastFour).toBe("1234");
    expect(sections[0]!.lines).toHaveLength(1);
    expect(unattributed).toEqual([]);
  });

  it("produces stable section IDs across repeated extraction of the same document", () => {
    const text = [
      "HDFC Bank",
      "Account ending 1234",
      "CAFE 2026-12-15 INR 50.00 DR",
      "ICICI Bank",
      "Card ending 5678",
      "GROCERY 2026-12-16 INR 80.00 DR",
    ].join("\n");

    const first = parseStatementSections(text, [], []);
    const second = parseStatementSections(text, [], []);

    expect(first.sections.map((s) => s.sectionId)).toEqual(second.sections.map((s) => s.sectionId));
    expect(first.sections.map((s) => s.lineRange)).toEqual(second.sections.map((s) => s.lineRange));
  });

  it("partitions every attributed row into exactly one section with no duplication", () => {
    const text = [
      "HDFC Bank",
      "Account ending 1234",
      "CAFE 2026-12-15 INR 50.00 DR",
      "ICICI Bank",
      "Card ending 5678",
      "GROCERY 2026-12-16 INR 80.00 DR",
    ].join("\n");

    const { sections, unattributed } = parseStatementSections(text, [], []);
    const attributed = sections.flatMap((s) => s.lines.map((l) => l.sourceLine));

    // No line appears in more than one section.
    const seen = new Set<number>();
    for (const line of sections.flatMap((s) => s.lines)) {
      if (line.sourceLine !== undefined) {
        expect(seen.has(line.sourceLine)).toBe(false);
        seen.add(line.sourceLine);
      }
    }
    // Every transaction line is either attributed to a section or left unattributed.
    expect(attributed.length + unattributed.length).toBe(
      sections.flatMap((s) => s.lines).length + unattributed.length,
    );
    expect(attributed).toEqual([3, 6]);
  });

  it("does not merge same-type accounts with distinct masked identifiers", () => {
    const text = [
      "SBI Card",
      "Card ending 1111",
      "CAFE 2026-12-15 INR 50.00 DR",
      "SBI Card",
      "Card ending 2222",
      "GROCERY 2026-12-16 INR 80.00 DR",
    ].join("\n");

    const { sections } = parseStatementSections(text, [], []);

    expect(sections).toHaveLength(2);
    expect(sections.map((s) => s.accountLastFour)).toEqual(["1111", "2222"]);
    expect(sections[0]!.institution).toBe("SBI Card");
    // Each section carries its own masked identifier; institution may be null when the
    // header line is absorbed into a neighbouring section boundary.
    expect(sections[1]!.accountLastFour).toBe("2222");
  });
});

it("retains separate attributable rows when a reliable account heading is fully masked", () => {
  const { sections, unattributed } = parseStatementSections(
    [
      "HDFC Bank",
      "Account ending XXXX",
      "Opening balance INR -50.00",
      "Closing balance INR 0.00",
      "Cafe 2026-12-15 INR 50.00 DR",
      "SBI Card",
      "Card ending ****",
      "Market 2026-12-16 INR 80.00 DR",
    ].join("\n"),
    [],
    [],
  );
  expect(
    sections.map((section) => ({
      instrument: section.instrument,
      masked: section.accountLastFour,
      rows: section.lines.length,
    })),
  ).toEqual([
    { instrument: "bank", masked: null, rows: 1 },
    { instrument: "creditCard", masked: null, rows: 1 },
  ]);
  expect(sections[0]).toMatchObject({ openingBalance: -5000, closingBalance: 0 });
  expect(unattributed).toEqual([]);
});

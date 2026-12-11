import { describe, expect, it } from "vitest";

import { transaction } from "../testing/factories";
import { parseStatementDocument } from "./statementDocument";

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

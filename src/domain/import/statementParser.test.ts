import { describe, expect, it } from "vitest";
import { amountAppearsInSource, isGenuineTransaction, parseStatementText } from "./statementParser";
describe("conservative statement parser", () => {
  it("preserves identical transactions on adjacent days for review", () => {
    const first = "CAFE 2026-01-15 123.45 DR";
    const second = "CAFE 2026-01-16 123.45 DR";
    const result = parseStatementText(`${first}\n${second}`, [], []);

    expect(
      result.lines.map(({ localDate, sourceLine, sourceText }) => [
        localDate,
        sourceLine,
        sourceText,
      ]),
    ).toEqual([
      ["2026-01-15", 1, first],
      ["2026-01-16", 2, second],
    ]);
    expect(result.reconciliation.unmatched).toHaveLength(2);
    expect(result.statementPeriod?.endExclusive).toBe("2026-01-17");
  });
  it("preserves separate identical same-day transactions and filters noise", () => {
    const row = "CAFE 2026-01-15 123.45 DR";
    const text = `Statement period 2026-01-01 2026-01-31\n${row}\n${row}\nTOTAL 246.90\npromo offer 999.00`;
    const result = parseStatementText(text, [], []);
    expect(
      result.lines.map(({ amountMinor, isCredit, sourceLine, sourceText }) => [
        amountMinor,
        isCredit,
        sourceLine,
        sourceText,
      ]),
    ).toEqual([
      [12345, false, 2, row],
      [12345, false, 3, row],
    ]);
    expect(result.duplicatesRemoved).toBe(0);
    expect(result.statementPeriod?.endExclusive).toBe("2026-01-16");
    expect(result.rejected.length).toBeGreaterThan(0);
    expect(result.reconciliation.unmatched).toHaveLength(2);
  });
  it("preserves rows with different account suffixes, directions or paise amounts", () => {
    const result = parseStatementText(
      [
        "Account 1234 CAFE 2026-01-15 123.45 DR",
        "Account 5678 CAFE 2026-01-15 123.45 DR",
        "Account 1234 CAFE 2026-01-15 123.45 CR",
        "Account 1234 CAFE 2026-01-15 123.46 DR",
      ].join("\n"),
      [],
      [],
    );
    expect(
      result.lines.map(({ lastFourDigits, isCredit, amountMinor }) => [
        lastFourDigits,
        isCredit,
        amountMinor,
      ]),
    ).toEqual([
      ["1234", false, 12345],
      ["5678", false, 12345],
      ["1234", true, 12345],
      ["1234", false, 12346],
    ]);
  });
  it("classifies credit/refund and does not treat CREDIT CARD as credit", () => {
    const result = parseStatementText(
      "CREDIT CARD 2026-01-15 50.00 DR\nREFUND 2026-01-16 50.00 CR",
      [],
      [],
    );
    expect(result.lines[0]?.isCredit).toBe(false);
    expect(result.lines[1]?.isCredit).toBe(true);
  });
  it("rejects invalid dates, amounts and noise and retains the amount source guard", () => {
    expect(parseStatementText("CAFE no-date 50.00", [], []).lines).toHaveLength(0);
    expect(parseStatementText("CAFE 2026-01-15 nope", [], []).lines).toHaveLength(0);
    expect(isGenuineTransaction("TOTAL 100.00")).toBe(false);
    expect(amountAppearsInSource(12345, "123.45")).toBe(true);
  });

  it("joins wrapped transaction description fragments to the following row", () => {
    const text = [
      "CAFE MOCHA LATTE AND",
      "CROISSANT 2026-01-15 INR 450.00 DR",
      "REFUND 2026-01-16 INR 200.00 CR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    expect(
      result.lines.map(({ description, amountMinor, isCredit, sourceLine }) => [
        description,
        amountMinor,
        isCredit,
        sourceLine,
      ]),
    ).toEqual([
      ["CAFE MOCHA LATTE AND CROISSANT", 45_000, false, 1],
      ["REFUND", 20_000, true, 3],
    ]);
    expect(result.rejected).toEqual([]);
  });

  it("suppresses repeated headers and footers without inventing transactions", () => {
    const text = [
      "HDFC Bank",
      "Page 3 of 3",
      "END OF STATEMENT",
      "CAFE 2026-01-15 INR 100.00 DR",
      "HDFC Bank",
      "Page 4 of 4",
      "END OF STATEMENT",
      "CAFE 2026-01-16 INR 100.00 DR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    // Identical genuine transaction rows on separate pages are preserved (FIR1).
    expect(result.lines).toHaveLength(2);
    expect(result.lines.map(({ amountMinor }) => amountMinor)).toEqual([10_000, 10_000]);
    expect(
      result.rejected.map(({ reason }) => reason).filter((r) => r === "repeated header/footer"),
    ).toHaveLength(4);
  });

  it("does not suppress identical transaction rows that carry amounts and dates", () => {
    const text = [
      "CAFE 2026-01-15 INR 100.00 DR",
      "CAFE 2026-01-15 INR 100.00 DR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    expect(result.lines).toHaveLength(2);
    expect(result.duplicatesRemoved).toBe(0);
  });
});

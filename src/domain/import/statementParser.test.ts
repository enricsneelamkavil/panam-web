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

  it("FI2.17: does not mistake a transaction-date year for an account last-four", () => {
    const result = parseStatementText(
      "CAFE 2026-01-15 INR 100.00 DR\nCAFE 2026-01-16 INR 200.00 DR",
      [],
      [],
    );
    expect(result.lines.map((line) => line.lastFourDigits)).toEqual([undefined, undefined]);
    expect(result.lines.map((line) => line.amountMinor)).toEqual([10_000, 20_000]);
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

  it("suppresses repeated page headers and footers without inventing transactions", () => {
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
    // Page/header-footers and noise markers are rejected, not transaction evidence.
    expect(
      result.rejected.map(({ reason }) => reason).filter((r) => r === "page header/footer"),
    ).toHaveLength(4);
    expect(result.rejected).toHaveLength(6);
  });

  it("preserves repeated legitimate wrapped-description fragments across transactions", () => {
    const text = [
      "CAFE MOCHA LATTE AND",
      "CROISSANT 2026-01-15 INR 450.00 DR",
      "CAFE MOCHA LATTE AND",
      "CROISSANT 2026-01-16 INR 450.00 DR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    expect(result.lines).toHaveLength(2);
    expect(
      result.lines.map(({ description, amountMinor }) => [description, amountMinor]),
    ).toEqual([
      ["CAFE MOCHA LATTE AND CROISSANT", 45_000],
      ["CAFE MOCHA LATTE AND CROISSANT", 45_000],
    ]);
    expect(result.rejected).toEqual([]);
  });

  it("does not discard repeated account identifiers solely because they repeat", () => {
    const text = [
      "Account 1234",
      "CAFE 2026-01-15 INR 100.00 DR",
      "Account 1234",
      "CAFE 2026-01-16 INR 100.00 DR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    // Both genuine transaction rows are preserved; repetition alone never discards them.
    expect(result.lines).toHaveLength(2);
    expect(result.lines.map(({ amountMinor }) => amountMinor)).toEqual([10_000, 10_000]);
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

  it("does not attach a page header or footer as a wrapped description fragment", () => {
    const text = [
      "HDFC Bank",
      "Page 1 of 2",
      "CAFE MOCHA LATTE AND",
      "CROISSANT 2026-01-15 INR 450.00 DR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]?.description).toBe("CAFE MOCHA LATTE AND CROISSANT");
    // Header/footer lines are rejected and never become description fragments.
    expect(result.rejected).toHaveLength(2);
    expect(
      result.rejected.map(({ reason }) => reason).filter((r) => r === "page header/footer"),
    ).toHaveLength(1);
  });

  it("keeps wrapped fragments within an account section and stops at a balance line", () => {
    const text = [
      "Account 1234",
      "Opening balance 1000.00",
      "CAFE MOCHA LATTE AND",
      "CROISSANT 2026-01-15 INR 450.00 DR",
      "Closing balance 550.00",
      "Account 5678",
      "CAFE 2026-01-16 INR 200.00 DR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    expect(result.lines).toHaveLength(2);
    expect(result.lines.map(({ description }) => description)).toEqual([
      "CAFE MOCHA LATTE AND CROISSANT",
      "CAFE",
    ]);
    // Account section and balance lines are rejected as boundaries; they must not become
    // wrapped description fragments.
    expect(result.rejected.length).toBeGreaterThanOrEqual(2);
  });

  it("FI2.17-FIN: ISO transaction date year never becomes an account identifier", () => {
    const result = parseStatementText("CAFE 2026-01-15 INR 100.00 DR", [], []);
    expect(result.lines[0]?.lastFourDigits).toBeUndefined();
  });

  it("FI2.17-FIN: other supported date formats never surrender their year as an account id", () => {
    const dmy = parseStatementText("CAFE 15/01/2026 INR 100.00 DR", [], []);
    expect(dmy.lines[0]?.lastFourDigits).toBeUndefined();
    const month = parseStatementText("CAFE 15 Jan 2026 INR 100.00 DR", [], []);
    expect(month.lines[0]?.lastFourDigits).toBeUndefined();
  });

  it("FI2.17-FIN: account context ending in a year-like value is still captured", () => {
    const byAccount = parseStatementText("Account 2026 CAFE 2026-01-15 INR 100.00 DR", [], []);
    expect(byAccount.lines[0]?.lastFourDigits).toBe("2026");
    const ending = parseStatementText("Card ending in 2025 CAFE 2026-01-15 INR 100.00 DR", [], []);
    expect(ending.lines[0]?.lastFourDigits).toBe("2025");
    const acct = parseStatementText("A/C 9988 CAFE 2026-01-15 INR 100.00 DR", [], []);
    expect(acct.lines[0]?.lastFourDigits).toBe("9988");
  });

  it("FI2.17-FIN: masked bank and card identifiers are captured in account context", () => {
    const maskedBank = parseStatementText("Account **** 1234 CAFE 2026-01-15 INR 100.00 DR", [], []);
    expect(maskedBank.lines[0]?.lastFourDigits).toBe("1234");
    const maskedCard = parseStatementText("Credit Card **** 5678 CAFE 2026-01-15 INR 100.00 DR", [], []);
    expect(maskedCard.lines[0]?.lastFourDigits).toBe("5678");
  });

  it("FI2.17-FIN: statement period years and reference numbers do not become account ids", () => {
    const period = parseStatementText(
      "Statement Period 01/12/2025 to 31/12/2026\nCAFE 2026-01-15 INR 100.00 DR",
      [],
      [],
    );
    expect(period.lines[0]?.lastFourDigits).toBeUndefined();
    const ref = parseStatementText("Ref 20260115 CAFE 2026-01-15 INR 100.00 DR", [], []);
    expect(ref.lines[0]?.lastFourDigits).toBeUndefined();
  });

  it("FI2.17-FIN: missing account identifier leaves lastFourDigits undefined", () => {
    const result = parseStatementText("CAFE 2026-01-15 INR 100.00 DR\nCAFE 2026-01-16 INR 200.00 DR", [], []);
    expect(result.lines.map((l) => l.lastFourDigits)).toEqual([undefined, undefined]);
  });

  it("FI2.17-FIN: account context on each transaction line attributes its own last four", () => {
    const text = [
      "Account 1111 CAFE 2026-01-15 INR 100.00 DR",
      "Account 2222 CAFE 2026-01-16 INR 200.00 DR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    expect(result.lines.map((l) => l.lastFourDigits)).toEqual(["1111", "2222"]);
  });

  it("FI2.17-FIN: different accounts sharing the same last four keep distinct rows", () => {
    const text = [
      "Account 1234 CAFE 2026-01-15 INR 100.00 DR",
      "Account 1234 CAFE 2026-01-16 INR 100.00 DR",
    ].join("\n");
    const result = parseStatementText(text, [], []);
    expect(result.lines.map((l) => l.lastFourDigits)).toEqual(["1234", "1234"]);
    expect(result.lines.map((l) => l.amountMinor)).toEqual([10_000, 10_000]);
  });
});

import { describe, expect, it } from "vitest";
import {
  amountAppearsInSource,
  isGenuineTransaction,
  isLikelyDuplicate,
  parseStatementText,
} from "./statementParser";
describe("conservative statement parser", () => {
  it("extracts valid line, reconciles, filters noise, dedupes without fabrication", () => {
    const text =
      "Statement period 2026-01-01 2026-01-31\nCAFE 2026-01-15 123.45 DR\nCAFE 2026-01-15 123.45 DR\nTOTAL 123.45\npromo offer 999.00";
    const result = parseStatementText(text, [], []);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]?.amountMinor).toBe(12345);
    expect(result.lines[0]?.isCredit).toBe(false);
    expect(result.duplicatesRemoved).toBeGreaterThan(0);
    expect(result.statementPeriod?.endExclusive).toBe("2026-01-16");
    expect(result.rejected.length).toBeGreaterThan(0);
    expect(result.reconciliation.unmatched).toHaveLength(1);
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
  it("rejects invalid date/amount/noise; amount source guard; duplicate", () => {
    expect(parseStatementText("CAFE no-date 50.00", [], []).lines).toHaveLength(0);
    expect(parseStatementText("CAFE 2026-01-15 nope", [], []).lines).toHaveLength(0);
    expect(isGenuineTransaction("TOTAL 100.00")).toBe(false);
    expect(amountAppearsInSource(12345, "123.45")).toBe(true);
    expect(
      isLikelyDuplicate(
        { amountMinor: 1, isCredit: false, localDate: "2026-01-01", description: "x" },
        { amountMinor: 1, isCredit: false, localDate: "2026-01-01", description: "x" },
      ),
    ).toBe(true);
  });
});

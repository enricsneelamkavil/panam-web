import { describe, expect, it } from "vitest";
import { extractDematHoldings } from "./dematParser";
describe("demat parser", () => {
  it("extracts only named positive valuation, no invested principal", () => {
    const h = extractDematHoldings(
      "HOLDINGS\nAcme 2026-01-15 1234.56\nInvested 100.00\nTOTAL 9999.99",
      [],
    );
    expect(h).toHaveLength(1);
    expect(h[0]?.name).toBe("Acme");
    expect(h[0]?.currentValueMinor).toBe(123456);
    expect(h[0]?.match.explicitConfirmationRequired).toBe(true);
    expect(h[0]?.sourceExcerpt).not.toContain("Invested 100");
  });
});

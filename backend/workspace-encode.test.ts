import { describe, expect, it } from "vitest";

import { decode, encode } from "./workspace";

describe("backend workspace encode/decode — M1 security identity", () => {
  const investmentRow = {
    id: "inv-1",
    owner_id: "owner-1",
    created_at_ms: 1_772_000_000_000,
    updated_at_ms: 1_772_000_000_000,
    deleted_at_ms: null,
    device_id: "dev",
    revision: 0,
    instrument_type: "stock",
    name: "Reliance",
    amount_minor: 100_000,
    date: "2026-01-01",
    note: "",
    account_id: null,
    linked_transaction_id: null,
    is_recurring: false,
    is_active: true,
    is_paused: false,
    paused_date: null,
    cadence: null,
    autopay_enabled: false,
    prior_amount_minor: 0,
    current_value_minor: null,
    last_valuation_date: null,
    upstox_holding_name: null,
    isin: "INE002A01018",
    symbol: "RELIANCE",
  };

  it("round-trips isin/symbol through encode → decode", () => {
    const encoded = encode(investmentRow);
    expect(encoded.isin).toBe("INE002A01018");
    expect(encoded.symbol).toBe("RELIANCE");
    // camelCase money fields become snake_case.
    expect(encoded.amount_minor).toBe(100_000);
    expect(encoded.created_at_ms).toBe(1_772_000_000_000);

    const decoded = decode(encoded);
    expect(decoded.isin).toBe("INE002A01018");
    expect(decoded.symbol).toBe("RELIANCE");
    expect(decoded.amountMinor).toBe(100_000);
    expect(decoded.createdAt).toBe(1_772_000_000_000);
    expect(decoded.instrumentType).toBe("stock");
  });

  it("drops null isin/symbol on decode (legacy row without identifiers)", () => {
    const legacy = { ...investmentRow, id: "inv-legacy", isin: null, symbol: null };
    const encoded = encode(legacy);
    expect(encoded.isin).toBeNull();
    expect(encoded.symbol).toBeNull();

    const decoded = decode(encoded, ["isin", "symbol"]);
    expect(decoded.isin).toBeUndefined();
    expect(decoded.symbol).toBeUndefined();
  });
});

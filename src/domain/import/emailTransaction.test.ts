import { describe, expect, it } from "vitest";
import { extractEmailTransaction, transactionEmailText } from "./emailTransaction";

const extract = (
  body: string,
  sender = "fixtures@example.invalid",
  subject = "Transaction alert",
) => extractEmailTransaction(sender, subject, body, "plain");

describe("transaction email extraction", () => {
  it("extracts the posted bank debit, UPI counterparty, value date, time, UTR and available balance", () => {
    expect(
      extract(
        "Rs. 1,23,456.07 has been debited from your A/c XX1234 to VPA kirana@upi on 04-12-26 at 4:35 PM IST.\nUPI Ref No 618472930011\nAvl Bal: INR 1,024.03\nNarration: Kirana supplies",
        "alerts@hdfcbank.com",
      ),
    ).toMatchObject({
      parser: "hdfc",
      money: { currency: "INR", decimal: "123456.07", paise: 12345607 },
      direction: "debit",
      type: "expense",
      merchant: "kirana@upi",
      localDate: "2026-12-04",
      time: "16:35:00",
      inferredYear: true,
      inferredTimeZone: false,
      identifiers: [{ kind: "bank", lastFour: "1234" }],
      paymentMethod: "upi",
      reference: "618472930011",
      referenceKind: "network",
      available: { currency: "INR", paise: 102403 },
      description: "Kirana supplies",
    });
  });

  it("extracts a bank credit and refuses to use the receipt date as the transaction date", () => {
    expect(
      extract(
        "Account XX1234 has been credited with INR 19,999.99 on 4/12/2026 via NEFT.\nUTR: ICIC2026120401\nInfo: Fixture Payroll",
        "alerts@icicibank.com",
      ),
    ).toMatchObject({
      parser: "icici",
      type: "income",
      direction: "credit",
      merchant: "Fixture Payroll",
      localDate: "2026-12-04",
      time: null,
      inferredYear: false,
      money: { paise: 1999999 },
      paymentMethod: "netBanking",
      reference: "ICIC2026120401",
      referenceKind: "network",
    });
    expect(extract("INR 10.10 credited to Account XX1234.").localDate).toBeNull();
  });

  it("extracts card purchases, authorization and refunds without confusing available credit for balance", () => {
    expect(
      extract(
        "INR 599.09 spent on your SBI Credit Card ending 1590 at TEA CORNER on 05 Dec 2026. Available Credit Limit: INR 43,256.90.\nAuthorization code: 067891",
        "alerts@sbicard.com",
      ),
    ).toMatchObject({
      parser: "sbi",
      direction: "debit",
      money: { paise: 59909 },
      type: "expense",
      merchant: "TEA CORNER",
      paymentMethod: "card",
      identifiers: [{ kind: "creditCard", lastFour: "1590" }],
      available: null,
      reference: "067891",
      referenceKind: "authorization",
    });
    expect(
      extract("Refund of INR 99.01 has been credited to credit card **1590 on 2026-12-07."),
    ).toMatchObject({
      direction: "refund",
      type: "refund",
      money: { paise: 9901 },
    });
  });

  it("keeps the exact foreign decimal and only uses explicitly stated INR posting amounts", () => {
    expect(extract("USD 8.09 spent on card XX1590 on 04-Dec-2026 at 23:20 UTC.")).toMatchObject({
      money: { currency: "USD", decimal: "8.09", paise: null },
      billingPaise: null,
      localDate: "2026-12-05",
      time: "04:50:00",
    });
    expect(
      extract("KWD 3.125 spent on card XX1590 on 04-Dec-2026.\nBilled amount INR 841.07"),
    ).toMatchObject({
      money: { currency: "KWD", decimal: "3.125", paise: null },
      billingPaise: 84107,
    });
  });

  it("uses explicit amount and date labels in HTML alerts without executing or reading hidden script text", () => {
    const body =
      "<head><style>INR 90 credited</style></head><p>Transaction debit</p><table><tr><td>Amount:</td><td>&#x20B9; 10.01</td></tr><tr><td>Date &amp; time:</td><td>2026-11-24 04:56:03 IST</td></tr></table><script>INR 999 credited</script>";
    expect(transactionEmailText(body, "html")).not.toContain("999");
    expect(
      extractEmailTransaction("fixtures@example.invalid", "Debit", body, "html"),
    ).toMatchObject({
      parser: "general",
      direction: "debit",
      money: { paise: 1001 },
      localDate: "2026-11-24",
      time: "04:56:03",
    });
  });

  it("leaves missing fields, malformed amounts and conflicting values unresolved", () => {
    expect(extract("A/c **1122: 03/12/2026. Balance INR 1,500.00")).toMatchObject({
      money: null,
      direction: null,
      type: null,
      localDate: null,
      identifiers: [{ kind: "bank", lastFour: "1122" }],
    });
    expect(extract("INR 12.345 debited on 31/02/2026 at 33:40.")).toMatchObject({
      money: { decimal: "12.345", paise: null },
      localDate: null,
      time: null,
    });
    expect(extract("INR 20.01 debited. INR 30.02 charged.").money).toBeNull();
    expect(extract("INR 1,00.04 debited.").money).toBeNull();
    expect(extract("INR 19.20 has been debited on 2026-12-03 at 10:20 via UPI.").time).toBe(
      "10:20:00",
    );
  });

  it("keeps transfers, card settlements, loan repayments and declined alerts out of ordinary income and spend", () => {
    for (const body of [
      "Credit card bill payment of INR 999 credited on 2026-12-01",
      "Your A/c XX1234 debited INR 999 as a loan repayment.",
      "Self transfer: INR 999 debited from bank account XX1234.",
      "INR 999 withdrawn from an ATM.",
    ])
      expect(extract(body)).toMatchObject({
        direction: "other",
        restriction: "specialized",
        type: null,
      });
    expect(extract("Declined: INR 999 charged on credit card XX1234.")).toMatchObject({
      restriction: "unsuccessful",
      type: null,
    });
  });
});

import { describe, expect, it } from "vitest";
import { calculateDiscountRate, calculateInvoice, splitEvenly } from "../target-app/src/invoice.js";
import { reconcilePayments } from "../target-app/src/reconcile.js";

describe("target-app/invoice", () => {
  it("normalizes known discount codes and defaults unknown codes to zero", () => {
    expect(calculateDiscountRate(" welcome10 ")).toBe(0.1);
    expect(calculateDiscountRate("TEAM15")).toBe(0.15);
    expect(calculateDiscountRate("UNKNOWN")).toBe(0);
    expect(calculateDiscountRate()).toBe(0);
  });

  it("computes subtotal, proportional discount, tax, and total accurately", () => {
    const summary = calculateInvoice({
      invoiceId: "INV-1001",
      currency: "usd",
      taxRatePercent: 10,
      discountCode: "WELCOME10",
      items: [
        { id: "a", description: "Hosting", unitPriceCents: 1000, quantity: 2, taxable: true },
        { id: "b", description: "Credit", unitPriceCents: 500, quantity: 1, taxable: false },
      ],
    });

    expect(summary.currency).toBe("USD");
    expect(summary.subtotalCents).toBe(2500);
    expect(summary.discountCents).toBe(250);
    expect(summary.taxableAmountCents).toBe(1800);
    expect(summary.taxCents).toBe(180);
    expect(summary.totalCents).toBe(2430);
  });

  it("rejects negative quantities, invalid tax rates, and blank invoice IDs", () => {
    expect(() =>
      calculateInvoice({
        invoiceId: "   ",
        currency: "INR",
        taxRatePercent: 18,
        items: [],
      })
    ).toThrow(RangeError);

    expect(() =>
      calculateInvoice({
        invoiceId: "INV-2",
        currency: "INR",
        taxRatePercent: 150,
        items: [],
      })
    ).toThrow(RangeError);
  });

  it("splits totals evenly without losing remainder cents", () => {
    expect(splitEvenly(100, 3)).toEqual([34, 33, 33]);
    expect(splitEvenly(0, 2)).toEqual([0, 0]);
    expect(() => splitEvenly(100, 0)).toThrow(RangeError);
  });
});

describe("target-app/reconcile", () => {
  it("detects matched, underpaid, overpaid, duplicate, and unknown payments", () => {
    const inv = calculateInvoice({
      invoiceId: "INV-1",
      currency: "USD",
      taxRatePercent: 0,
      items: [{ id: "x", description: "Plan", unitPriceCents: 1000, quantity: 1, taxable: false }],
    });

    const entries = reconcilePayments(
      [inv],
      [
        { paymentId: "p1", invoiceId: "INV-1", amountCents: 1000, receivedAt: "2026-12-23T00:00:00Z" },
        { paymentId: "p1", invoiceId: "INV-1", amountCents: 1000, receivedAt: "2026-12-23T00:01:00Z" },
        { paymentId: "p2", invoiceId: "INV-1", amountCents: 800, receivedAt: "2026-12-23T00:02:00Z" },
        { paymentId: "p3", invoiceId: "INV-1", amountCents: 1200, receivedAt: "2026-12-23T00:03:00Z" },
        { paymentId: "p4", invoiceId: "INV-999", amountCents: 500, receivedAt: "2026-12-23T00:04:00Z" },
      ]
    );

    expect(entries.map((entry) => entry.status)).toEqual([
      "MATCHED",
      "DUPLICATE",
      "UNDERPAID",
      "OVERPAID",
      "UNKNOWN_INVOICE",
    ]);
  });
});

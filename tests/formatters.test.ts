import { describe, expect, it } from "vitest";
import { formatCurrency, formatPercent } from "../target-app/src/formatters.js";

describe("target-app/formatters", () => {
  it("formats currency amounts cleanly and rejects invalid inputs", () => {
    expect(formatCurrency(1250, "usd")).toBe("$12.50");
    expect(formatCurrency(0, "EUR")).toBe("€0.00");
    expect(() => formatCurrency(Number.NaN, "USD")).toThrow(RangeError);
    expect(() => formatCurrency(100, "US")).toThrow(RangeError);
  });

  it("formats finite percentages cleanly", () => {
    expect(formatPercent(92.345, 1)).toBe("92.3%");
    expect(() => formatPercent(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

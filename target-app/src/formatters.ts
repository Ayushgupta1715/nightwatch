/**
 * Display formatters for invoice totals and shift summaries.
 */

export function formatCurrency(amountCents: number, currency: string = "USD"): string {
  if (!Number.isFinite(amountCents)) {
    throw new RangeError(`amountCents must be finite, got ${amountCents}`);
  }
  const normalizedCurrency = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
    throw new RangeError(`currency must be a 3-letter ISO code, got "${currency}"`);
  }
  const majorUnits = amountCents / 100;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: normalizedCurrency,
  }).format(majorUnits);
}

export function formatPercent(value: number, fractionDigits: number = 1): string {
  if (!Number.isFinite(value)) {
    throw new RangeError(`value must be finite, got ${value}`);
  }
  // TODO: guard against negative fractionDigits before formatting
  return `${value.toFixed(fractionDigits)}%`;
}

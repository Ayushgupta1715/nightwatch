/**
 * Invoice & Expense Engine — realistic target codebase maintained by NightWatch.
 * Handles currency rounding, tax calculation, tiered discounts, and split settlements.
 */

export interface LineItem {
  readonly id: string;
  readonly description: string;
  readonly unitPriceCents: number;
  readonly quantity: number;
  readonly taxable: boolean;
}

export interface InvoiceInput {
  readonly invoiceId: string;
  readonly currency: string;
  readonly items: readonly LineItem[];
  readonly taxRatePercent: number;
  readonly discountCode?: string;
}

export interface InvoiceSummary {
  readonly invoiceId: string;
  readonly currency: string;
  readonly subtotalCents: number;
  readonly discountCents: number;
  readonly taxableAmountCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
}

const DISCOUNT_RATES: Readonly<Record<string, number>> = {
  WELCOME10: 0.1,
  ANNUAL20: 0.2,
  TEAM15: 0.15,
};

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer, got ${value}`);
  }
}

export function calculateDiscountRate(code?: string): number {
  if (!code) {
    return 0;
  }
  const normalized = code.trim().toUpperCase();
  return DISCOUNT_RATES[normalized] ?? 0;
}

export function calculateInvoice(input: InvoiceInput): InvoiceSummary {
  if (!input.invoiceId.trim()) {
    throw new RangeError("invoiceId must not be empty");
  }
  if (input.taxRatePercent < 0 || input.taxRatePercent > 100) {
    throw new RangeError(`taxRatePercent must be between 0 and 100, got ${input.taxRatePercent}`);
  }

  let subtotalCents = 0;
  let taxableSubtotalCents = 0;

  for (const item of input.items) {
    assertNonNegativeInteger(item.unitPriceCents, `unitPriceCents for ${item.id}`);
    assertNonNegativeInteger(item.quantity, `quantity for ${item.id}`);
    const lineTotal = item.unitPriceCents * item.quantity;
    subtotalCents += lineTotal;
    if (item.taxable) {
      taxableSubtotalCents += lineTotal;
    }
  }

  const discountRate = calculateDiscountRate(input.discountCode);
  const discountCents = Math.round(subtotalCents * discountRate);
  const taxableRatio = subtotalCents === 0 ? 0 : taxableSubtotalCents / subtotalCents;
  const taxableDiscountCents = Math.round(discountCents * taxableRatio);
  const taxableAmountCents = Math.max(0, taxableSubtotalCents - taxableDiscountCents);
  const taxCents = Math.round(taxableAmountCents * (input.taxRatePercent / 100));
  const totalCents = Math.max(0, subtotalCents - discountCents + taxCents);

  return {
    invoiceId: input.invoiceId,
    currency: input.currency.toUpperCase(),
    subtotalCents,
    discountCents,
    taxableAmountCents,
    taxCents,
    totalCents,
  };
}

export function splitEvenly(totalCents: number, participants: number): number[] {
  assertNonNegativeInteger(totalCents, "totalCents");
  if (!Number.isSafeInteger(participants) || participants <= 0) {
    throw new RangeError(`participants must be a positive integer, got ${participants}`);
  }
  const baseShare = Math.floor(totalCents / participants);
  const remainder = totalCents % participants;
  return Array.from({ length: participants }, (_, index) =>
    index < remainder ? baseShare + 1 : baseShare
  );
}

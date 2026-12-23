/**
 * Ledger reconciliation helper — matches payment events against invoices
 * and flags duplicate or mismatched settlements.
 */

import type { InvoiceSummary } from "./invoice.js";

export interface PaymentEvent {
  readonly paymentId: string;
  readonly invoiceId: string;
  readonly amountCents: number;
  readonly receivedAt: string;
}

export type ReconciliationStatus = "MATCHED" | "UNDERPAID" | "OVERPAID" | "DUPLICATE" | "UNKNOWN_INVOICE";

export interface ReconciliationEntry {
  readonly paymentId: string;
  readonly invoiceId: string;
  readonly status: ReconciliationStatus;
  readonly deltaCents: number;
}

export function reconcilePayments(
  invoices: readonly InvoiceSummary[],
  payments: readonly PaymentEvent[]
): ReconciliationEntry[] {
  const invoiceMap = new Map<string, InvoiceSummary>();
  for (const invoice of invoices) {
    invoiceMap.set(invoice.invoiceId, invoice);
  }

  const seenPayments = new Set<string>();
  const results: ReconciliationEntry[] = [];

  for (const payment of payments) {
    if (seenPayments.has(payment.paymentId)) {
      results.push({
        paymentId: payment.paymentId,
        invoiceId: payment.invoiceId,
        status: "DUPLICATE",
        deltaCents: 0,
      });
      continue;
    }
    seenPayments.add(payment.paymentId);

    const invoice = invoiceMap.get(payment.invoiceId);
    if (!invoice) {
      results.push({
        paymentId: payment.paymentId,
        invoiceId: payment.invoiceId,
        status: "UNKNOWN_INVOICE",
        deltaCents: payment.amountCents,
      });
      continue;
    }

    const deltaCents = payment.amountCents - invoice.totalCents;
    let status: ReconciliationStatus = "MATCHED";
    if (deltaCents < 0) {
      status = "UNDERPAID";
    } else if (deltaCents > 0) {
      status = "OVERPAID";
    }

    results.push({
      paymentId: payment.paymentId,
      invoiceId: payment.invoiceId,
      status,
      deltaCents,
    });
  }

  return results;
}

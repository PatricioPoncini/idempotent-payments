export type PaymentStatus = "succeeded" | "refunded" | "failed";

export interface Payment {
  id: string;
  accountId: string;
  amountCents: number;
  description: string;
  status: PaymentStatus;
  processorRef: string;
  idempotencyKey: string | null;
  createdAt: Date;
}

export type LedgerEntryType = "debit" | "credit";

export interface LedgerEntry {
  id: string;
  accountId: string;
  paymentId: string;
  type: LedgerEntryType;
  amountCents: number;
}

export function isRefundable(payment: Payment): boolean {
  return payment.status === "succeeded";
}

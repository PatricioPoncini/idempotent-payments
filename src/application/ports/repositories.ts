import type { Account } from "../../domain/account.js";
import type { LedgerEntry, Payment, PaymentStatus } from "../../domain/payment.js";

export interface AccountRepository {
  list(): Promise<Account[]>;
  findForUpdate(id: string): Promise<Account | undefined>;
  adjustBalance(id: string, deltaCents: number): Promise<void>;
}

export interface PaymentRepository {
  insert(payment: Payment): Promise<void>;
  findById(id: string): Promise<Payment | undefined>;
  findForUpdate(id: string): Promise<Payment | undefined>;
  updateStatus(id: string, status: PaymentStatus): Promise<Payment>;
  listRecent(limit: number): Promise<Payment[]>;
  count(): Promise<number>;
}

export interface LedgerRepository {
  append(entry: LedgerEntry): Promise<void>;
}

export interface Repositories {
  accounts: AccountRepository;
  payments: PaymentRepository;
  ledger: LedgerRepository;
}

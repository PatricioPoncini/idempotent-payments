import type {
  AccountRepository,
  LedgerRepository,
  PaymentRepository,
  Repositories,
} from "../../application/ports/repositories.js";
import type { Account } from "../../domain/account.js";
import type { LedgerEntry, Payment, PaymentStatus } from "../../domain/payment.js";
import type { Db } from "./client.js";

interface AccountRow {
  id: string;
  name: string;
  balance_cents: number;
}

interface PaymentRow {
  id: string;
  account_id: string;
  amount_cents: number;
  description: string;
  status: PaymentStatus;
  processor_ref: string;
  idempotency_key: string | null;
  created_at: Date;
}

const toAccount = (r: AccountRow): Account => ({ id: r.id, name: r.name, balanceCents: r.balance_cents });

const toPayment = (r: PaymentRow): Payment => ({
  id: r.id,
  accountId: r.account_id,
  amountCents: r.amount_cents,
  description: r.description,
  status: r.status,
  processorRef: r.processor_ref,
  idempotencyKey: r.idempotency_key,
  createdAt: r.created_at,
});

export class PostgresAccountRepository implements AccountRepository {
  constructor(private readonly db: Db) {}

  async list(): Promise<Account[]> {
    return (await this.db<AccountRow[]>`SELECT id, name, balance_cents FROM accounts ORDER BY id`).map(toAccount);
  }

  async findForUpdate(id: string): Promise<Account | undefined> {
    const [row] = await this.db<AccountRow[]>`SELECT id, name, balance_cents FROM accounts WHERE id = ${id} FOR UPDATE`;
    return row && toAccount(row);
  }

  async adjustBalance(id: string, deltaCents: number): Promise<void> {
    await this.db`UPDATE accounts SET balance_cents = balance_cents + ${deltaCents} WHERE id = ${id}`;
  }
}

export class PostgresPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Db) {}

  async insert(p: Payment): Promise<void> {
    await this.db`
      INSERT INTO payments (id, account_id, amount_cents, description, status, processor_ref, idempotency_key, created_at)
      VALUES (${p.id}, ${p.accountId}, ${p.amountCents}, ${p.description}, ${p.status}, ${p.processorRef}, ${p.idempotencyKey}, ${p.createdAt})`;
  }

  async findById(id: string): Promise<Payment | undefined> {
    const [row] = await this.db<PaymentRow[]>`SELECT * FROM payments WHERE id = ${id}`;
    return row && toPayment(row);
  }

  async findForUpdate(id: string): Promise<Payment | undefined> {
    const [row] = await this.db<PaymentRow[]>`SELECT * FROM payments WHERE id = ${id} FOR UPDATE`;
    return row && toPayment(row);
  }

  async updateStatus(id: string, status: PaymentStatus): Promise<Payment> {
    const [row] = await this.db<PaymentRow[]>`UPDATE payments SET status = ${status} WHERE id = ${id} RETURNING *`;
    return toPayment(row!);
  }

  async listRecent(limit: number): Promise<Payment[]> {
    return (await this.db<PaymentRow[]>`SELECT * FROM payments ORDER BY created_at DESC LIMIT ${limit}`).map(toPayment);
  }

  async count(): Promise<number> {
    const [row] = await this.db<{ n: number }[]>`SELECT count(*)::int AS n FROM payments`;
    return row?.n ?? 0;
  }
}

export class PostgresLedgerRepository implements LedgerRepository {
  constructor(private readonly db: Db) {}

  async append(e: LedgerEntry): Promise<void> {
    await this.db`
      INSERT INTO ledger_entries (id, account_id, payment_id, type, amount_cents)
      VALUES (${e.id}, ${e.accountId}, ${e.paymentId}, ${e.type}, ${e.amountCents})`;
  }
}

export function createRepositories(db: Db): Repositories {
  return {
    accounts: new PostgresAccountRepository(db),
    payments: new PostgresPaymentRepository(db),
    ledger: new PostgresLedgerRepository(db),
  };
}

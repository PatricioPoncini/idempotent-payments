import type { ChargeRequest, ChargeResult, PaymentGateway } from "../../src/application/ports/payment-gateway.js";
import type { Repositories } from "../../src/application/ports/repositories.js";
import type { UnitOfWork } from "../../src/application/ports/unit-of-work.js";
import type { Account } from "../../src/domain/account.js";
import type { LedgerEntry, Payment, PaymentStatus } from "../../src/domain/payment.js";

export class InMemoryDatabase {
  accounts = new Map<string, Account>();
  payments = new Map<string, Payment>();
  ledger: LedgerEntry[] = [];

  repositories(): Repositories {
    return {
      accounts: {
        list: async () => [...this.accounts.values()],
        findForUpdate: async (id) => this.accounts.get(id) && { ...this.accounts.get(id)! },
        adjustBalance: async (id, delta) => {
          const account = this.accounts.get(id)!;
          this.accounts.set(id, { ...account, balanceCents: account.balanceCents + delta });
        },
      },
      payments: {
        insert: async (p) => void this.payments.set(p.id, { ...p }),
        findById: async (id) => this.payments.get(id),
        findForUpdate: async (id) => this.payments.get(id),
        updateStatus: async (id, status: PaymentStatus) => {
          const updated = { ...this.payments.get(id)!, status };
          this.payments.set(id, updated);
          return updated;
        },
        listRecent: async (limit) => [...this.payments.values()].slice(-limit).reverse(),
        count: async () => this.payments.size,
      },
      ledger: { append: async (entry) => void this.ledger.push(entry) },
    };
  }
}

export class InMemoryUnitOfWork implements UnitOfWork {
  constructor(private readonly db: InMemoryDatabase) {}

  async run<T>(work: (repositories: Repositories) => Promise<T>): Promise<T> {
    const snapshot = {
      accounts: new Map(this.db.accounts),
      payments: new Map(this.db.payments),
      ledger: [...this.db.ledger],
    };
    try {
      return await work(this.db.repositories());
    } catch (err) {
      Object.assign(this.db, snapshot);
      throw err;
    }
  }
}

export class FakeGateway implements PaymentGateway {
  requests: ChargeRequest[] = [];
  failWith: Error | undefined;

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    this.requests.push(request);
    if (this.failWith) throw this.failWith;
    return { processorRef: `ch_${this.requests.length}`, charged: true };
  }
}

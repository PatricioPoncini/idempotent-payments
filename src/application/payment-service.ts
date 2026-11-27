import { randomUUID } from "node:crypto";
import { canAfford } from "../domain/account.js";
import { AccountNotFoundError, InsufficientFundsError, PaymentNotFoundError, PaymentNotRefundableError } from "../domain/errors.js";
import { isRefundable, type Payment } from "../domain/payment.js";
import type { PaymentGateway } from "./ports/payment-gateway.js";
import type { Repositories } from "./ports/repositories.js";
import type { UnitOfWork } from "./ports/unit-of-work.js";

export interface CreatePaymentCommand {
  accountId: string;
  amountCents: number;
  description: string;
  reference: string;
  idempotencyKey: string | null;
}

export interface PaymentServiceDeps {
  gateway: PaymentGateway;
  reader: Repositories;
  newId?: () => string;
  now?: () => Date;
}

export class PaymentService {
  private readonly newId: () => string;
  private readonly now: () => Date;

  constructor(private readonly deps: PaymentServiceDeps) {
    this.newId = deps.newId ?? randomUUID;
    this.now = deps.now ?? (() => new Date());
  }

  create(command: CreatePaymentCommand, uow: UnitOfWork): Promise<Payment> {
    return uow.run(async ({ accounts, payments, ledger }) => {
      const account = await accounts.findForUpdate(command.accountId);
      if (!account) throw new AccountNotFoundError(command.accountId);
      if (!canAfford(account, command.amountCents)) throw new InsufficientFundsError();

      const charge = await this.deps.gateway.charge({ reference: command.reference, amountCents: command.amountCents });

      const payment: Payment = {
        id: this.newId(),
        accountId: account.id,
        amountCents: command.amountCents,
        description: command.description,
        status: "succeeded",
        processorRef: charge.processorRef,
        idempotencyKey: command.idempotencyKey,
        createdAt: this.now(),
      };
      await accounts.adjustBalance(account.id, -command.amountCents);
      await payments.insert(payment);
      await ledger.append({
        id: this.newId(),
        accountId: account.id,
        paymentId: payment.id,
        type: "debit",
        amountCents: payment.amountCents,
      });
      return payment;
    });
  }

  refund(paymentId: string, uow: UnitOfWork): Promise<Payment> {
    return uow.run(async ({ accounts, payments, ledger }) => {
      const payment = await payments.findForUpdate(paymentId);
      if (!payment) throw new PaymentNotFoundError(paymentId);
      if (!isRefundable(payment)) throw new PaymentNotRefundableError(payment.status);

      await accounts.adjustBalance(payment.accountId, payment.amountCents);
      const refunded = await payments.updateStatus(payment.id, "refunded");
      await ledger.append({
        id: this.newId(),
        accountId: payment.accountId,
        paymentId: payment.id,
        type: "credit",
        amountCents: payment.amountCents,
      });
      return refunded;
    });
  }

  list(limit = 100): Promise<Payment[]> {
    return this.deps.reader.payments.listRecent(limit);
  }

  async get(paymentId: string): Promise<Payment> {
    const payment = await this.deps.reader.payments.findById(paymentId);
    if (!payment) throw new PaymentNotFoundError(paymentId);
    return payment;
  }
}

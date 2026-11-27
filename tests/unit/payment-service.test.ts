import { beforeEach, describe, expect, it } from "vitest";
import { PaymentService } from "../../src/application/payment-service.js";
import { PaymentGatewayError } from "../../src/application/ports/payment-gateway.js";
import {
  AccountNotFoundError,
  InsufficientFundsError,
  PaymentNotFoundError,
  PaymentNotRefundableError,
} from "../../src/domain/errors.js";
import { FakeGateway, InMemoryDatabase, InMemoryUnitOfWork } from "../support/in-memory.js";

describe("PaymentService", () => {
  let db: InMemoryDatabase;
  let uow: InMemoryUnitOfWork;
  let gateway: FakeGateway;
  let service: PaymentService;
  let ids: number;

  const command = { accountId: "acc_1", amountCents: 2500, description: "Ticket", reference: "demo:key-1", idempotencyKey: "key-1" };

  beforeEach(() => {
    db = new InMemoryDatabase();
    db.accounts.set("acc_1", { id: "acc_1", name: "Alice", balanceCents: 10_000 });
    uow = new InMemoryUnitOfWork(db);
    gateway = new FakeGateway();
    ids = 0;
    service = new PaymentService({ gateway, reader: db.repositories(), newId: () => `id-${++ids}` });
  });

  it("charges the gateway with the reference, debits the account and writes one ledger entry", async () => {
    const payment = await service.create(command, uow);

    expect(gateway.requests).toEqual([{ reference: "demo:key-1", amountCents: 2500 }]);
    expect(payment).toMatchObject({ accountId: "acc_1", amountCents: 2500, status: "succeeded", processorRef: "ch_1", idempotencyKey: "key-1" });
    expect(db.accounts.get("acc_1")!.balanceCents).toBe(7500);
    expect(db.ledger).toEqual([{ id: "id-2", accountId: "acc_1", paymentId: payment.id, type: "debit", amountCents: 2500 }]);
  });

  it("rejects an unknown account before calling the gateway", async () => {
    await expect(service.create({ ...command, accountId: "nope" }, uow)).rejects.toBeInstanceOf(AccountNotFoundError);
    expect(gateway.requests).toHaveLength(0);
  });

  it("rejects insufficient funds before calling the gateway", async () => {
    await expect(service.create({ ...command, amountCents: 50_000 }, uow)).rejects.toBeInstanceOf(InsufficientFundsError);
    expect(gateway.requests).toHaveLength(0);
    expect(db.payments.size).toBe(0);
  });

  it("leaves no trace when the gateway fails", async () => {
    gateway.failWith = new PaymentGatewayError("declined");
    await expect(service.create(command, uow)).rejects.toBeInstanceOf(PaymentGatewayError);
    expect(db.accounts.get("acc_1")!.balanceCents).toBe(10_000);
    expect(db.payments.size).toBe(0);
    expect(db.ledger).toHaveLength(0);
  });

  it("refunds a succeeded payment exactly once", async () => {
    const payment = await service.create(command, uow);
    const refunded = await service.refund(payment.id, uow);

    expect(refunded.status).toBe("refunded");
    expect(db.accounts.get("acc_1")!.balanceCents).toBe(10_000);
    expect(db.ledger.map((e) => e.type)).toEqual(["debit", "credit"]);
    await expect(service.refund(payment.id, uow)).rejects.toBeInstanceOf(PaymentNotRefundableError);
  });

  it("reports a missing payment", async () => {
    await expect(service.get("missing")).rejects.toBeInstanceOf(PaymentNotFoundError);
    await expect(service.refund("missing", uow)).rejects.toBeInstanceOf(PaymentNotFoundError);
  });
});

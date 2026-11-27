import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newKey, PAYMENT, sleep, startHarness, type Harness } from "../support/helpers.js";

describe.each(["redis", "postgres"] as const)("payments with the %s store", (store) => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({}, { store });
  });
  afterAll(() => h.close());
  beforeEach(() => h.reset());

  it("1. a new request creates 1 payment, 1 debit and 1 processor call", async () => {
    const key = newKey();
    const res = await h.pay(PAYMENT, { "Idempotency-Key": key });
    expect(res.status).toBe(201);
    expect(res.headers.get("Idempotency-Key")).toBe(key);
    expect(res.headers.get("Idempotent-Replayed")).toBeNull();
    const stats = await h.stats();
    expect(stats.processorCalls).toBe(1);
    expect(stats.paymentsCount).toBe(1);
    expect(await h.debits()).toBe(1);
    expect(await h.balance("acc_alice")).toBe(100_000 - 2500);
  });

  it("2. a sequential retry replays the same response with 1 processor call", async () => {
    const key = newKey();
    const first = await h.pay(PAYMENT, { "Idempotency-Key": key });
    const firstBody = await first.text();
    const retry = await h.pay(
      { description: PAYMENT.description, amountCents: PAYMENT.amountCents, accountId: PAYMENT.accountId },
      { "Idempotency-Key": key },
    );
    expect(retry.status).toBe(201);
    expect(retry.headers.get("Idempotent-Replayed")).toBe("true");
    expect(retry.headers.get("Idempotency-Key")).toBe(key);
    expect(await retry.text()).toBe(firstBody);
    expect((await h.stats()).processorCalls).toBe(1);
    expect(await h.debits()).toBe(1);
  });

  it("3. 50 concurrent requests with the same key charge exactly once", async () => {
    h.setRuntime({ processorLatencyMs: 200 });
    const key = newKey("burst");
    const responses = await Promise.all(Array.from({ length: 50 }, () => h.pay(PAYMENT, { "Idempotency-Key": key })));
    const statuses = responses.map((r) => r.status);
    const fresh = responses.filter((r) => r.status === 201 && r.headers.get("Idempotent-Replayed") !== "true");

    expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
    expect(fresh).toHaveLength(1);
    const stats = await h.stats();
    expect(stats.processorCalls).toBe(1);
    expect(stats.paymentsCount).toBe(1);
    expect(await h.debits()).toBe(1);
  });

  it("4. the same key with a different body is a 422 without side effects", async () => {
    const key = newKey();
    await h.pay(PAYMENT, { "Idempotency-Key": key });
    const res = await h.pay({ ...PAYMENT, amountCents: 9999 }, { "Idempotency-Key": key });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("idempotency_key_reused_with_different_payload");
    expect((await h.stats()).processorCalls).toBe(1);
    expect(await h.debits()).toBe(1);
  });

  it("5. a missing header is a 400, an invalid one too", async () => {
    const missing = await h.pay(PAYMENT);
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.code).toBe("idempotency_key_missing");

    for (const bad of ["", "has spaces", "x".repeat(256), "ñ"]) {
      const res = await h.pay(PAYMENT, { "Idempotency-Key": bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect((await res.json()).error.code).toBe("idempotency_key_invalid");
    }
    expect((await h.stats()).processorCalls).toBe(0);
  });

  it("6. a 5xx is not stored: the retry runs again", async () => {
    const key = newKey();
    h.setRuntime({ faultMode: "processor_error" });
    const failed = await h.pay(PAYMENT, { "Idempotency-Key": key });
    expect(failed.status).toBe(502);
    expect(await h.debits()).toBe(0);

    h.setRuntime({ faultMode: "none" });
    const retry = await h.pay(PAYMENT, { "Idempotency-Key": key });
    expect(retry.status).toBe(201);
    expect(retry.headers.get("Idempotent-Replayed")).toBeNull();
    const stats = await h.stats();
    expect(stats.processorCalls).toBe(2);
    expect(stats.processorCharges).toBe(1);
    expect(await h.debits()).toBe(1);
  });

  it("7. a deterministic 4xx (insufficient funds) is stored and replayed", async () => {
    const key = newKey();
    const tooMuch = { ...PAYMENT, amountCents: 150_000 };
    const first = await h.pay(tooMuch, { "Idempotency-Key": key });
    expect(first.status).toBe(422);
    expect((await first.json()).error.code).toBe("insufficient_funds");

    await h.deps.sql`UPDATE accounts SET balance_cents = 500000 WHERE id = 'acc_alice'`;
    const retry = await h.pay(tooMuch, { "Idempotency-Key": key });
    expect(retry.status).toBe(422);
    expect(retry.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await h.stats()).processorCalls).toBe(0);
  });

  it("12. two clients with the same key do not collide", async () => {
    const key = newKey("shared");
    const a = await h.pay(PAYMENT, { "Idempotency-Key": key, "X-Client-Id": "shop-a" });
    const b = await h.pay(PAYMENT, { "Idempotency-Key": key, "X-Client-Id": "shop-b" });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.headers.get("Idempotent-Replayed")).toBeNull();
    expect((await h.stats()).processorCharges).toBe(2);
    const againA = await h.pay(PAYMENT, { "Idempotency-Key": key, "X-Client-Id": "shop-a" });
    expect(await againA.json()).toEqual(await a.json());
  });

  it("refunds are idempotent too, scoped by route pattern + concrete id", async () => {
    const paid = (await (await h.pay(PAYMENT, { "Idempotency-Key": newKey() })).json()) as { payment: { id: string } };
    const key = newKey("refund");
    const refund = (id: string) =>
      fetch(`${h.url}/payments/${id}/refund`, { method: "POST", headers: { "Idempotency-Key": key } });

    const first = await refund(paid.payment.id);
    expect(first.status).toBe(200);
    const again = await refund(paid.payment.id);
    expect(again.status).toBe(200);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await h.balance("acc_alice")).toBe(100_000);

    const other = (await (await h.pay(PAYMENT, { "Idempotency-Key": newKey() })).json()) as { payment: { id: string } };
    expect((await refund(other.payment.id)).status).toBe(422);
  });

  describe("8. TTL", () => {
    let short: Harness;
    beforeAll(async () => {
      short = await startHarness({ ttlMs: 1_000 }, { store });
    });
    afterAll(() => short.close());

    it("after the TTL expires the same key is treated as new", async () => {
      const key = newKey("ttl");
      expect((await short.pay(PAYMENT, { "Idempotency-Key": key })).status).toBe(201);
      const within = await short.pay(PAYMENT, { "Idempotency-Key": key });
      expect(within.headers.get("Idempotent-Replayed")).toBe("true");

      await sleep(1_300);
      const after = await short.pay(PAYMENT, { "Idempotency-Key": key });
      expect(after.status).toBe(201);
      expect(after.headers.get("Idempotent-Replayed")).toBeNull();
      expect((await short.stats()).processorCalls).toBe(2);
    });
  });
});

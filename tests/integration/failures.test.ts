import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newKey, PAYMENT, sleep, startHarness, type Harness } from "../support/helpers.js";

describe("9. lock expired while the handler is still running (redis)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ lockTtlMs: 1_000 }, { store: "redis" });
  });
  afterAll(() => h.close());

  it("a second request is not blocked forever, and the slow first one does not overwrite it", async () => {
    const key = newKey("slow");
    h.setRuntime({ processorLatencyMs: 1_500 });
    const slowA = h.pay(PAYMENT, { "Idempotency-Key": key });

    await sleep(1_150);
    h.setRuntime({ processorLatencyMs: 20 });
    const b = await h.pay(PAYMENT, { "Idempotency-Key": key });
    const a = await slowA;

    expect(b.status).toBe(201);
    expect(b.headers.get("Idempotent-Replayed")).toBeNull();
    expect(a.status).toBe(201);
    const bBody = await b.json();
    const aBody = await a.json();
    expect(aBody.payment.id).not.toBe(bBody.payment.id);

    const c = await h.pay(PAYMENT, { "Idempotency-Key": key });
    expect(c.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await c.json()).payment.id).toBe(bBody.payment.id);

    expect((await h.stats()).processorCharges).toBe(2);
  });
});

describe("in-flight policy", () => {
  it("reject (default): the duplicate gets 409 with Retry-After", async () => {
    const h = await startHarness({ onInFlight: "reject" }, { store: "redis", processorLatencyMs: 300 });
    const key = newKey();
    const first = h.pay(PAYMENT, { "Idempotency-Key": key });
    await sleep(50);
    const dup = await h.pay(PAYMENT, { "Idempotency-Key": key });
    expect(dup.status).toBe(409);
    expect((await dup.json()).error.code).toBe("request_in_progress");
    expect(Number(dup.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect((await first).status).toBe(201);
    await h.close();
  });

  it("wait: the duplicate waits and gets the replay", async () => {
    const h = await startHarness({ onInFlight: "wait" }, { store: "redis", processorLatencyMs: 300 });
    const key = newKey();
    const all = await Promise.all(Array.from({ length: 20 }, () => h.pay(PAYMENT, { "Idempotency-Key": key })));
    expect(all.every((r) => r.status === 201)).toBe(true);
    expect(all.filter((r) => r.headers.get("Idempotent-Replayed") === "true")).toHaveLength(19);
    expect((await h.stats()).processorCalls).toBe(1);
    await h.close();
  });
});

describe("10. the store is down (redis_down)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("fail-closed answers 503 and does not charge", async () => {
    const h = await startHarness({ failMode: "closed" }, { store: "redis", faultMode: "redis_down" });
    const res = await h.pay(PAYMENT, { "Idempotency-Key": newKey() });
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("store_unavailable");
    expect((await h.stats()).processorCalls).toBe(0);
    await h.close();
  });

  it("fail-open runs WITHOUT protection: retries charge again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = await startHarness({ failMode: "open" }, { store: "redis", faultMode: "redis_down" });
    const key = newKey();
    expect((await h.pay(PAYMENT, { "Idempotency-Key": key })).status).toBe(201);
    expect((await h.pay(PAYMENT, { "Idempotency-Key": key })).status).toBe(201);
    expect((await h.stats()).processorCharges).toBe(2);
    expect(await h.debits()).toBe(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("WITHOUT protection"));
    await h.close();
  });

  it("a real outage (Redis unreachable) behaves the same as the simulated one", async () => {
    const h = await startHarness({ failMode: "closed" }, { store: "redis" });
    h.deps.redis.disconnect();
    const res = await h.pay(PAYMENT, { "Idempotency-Key": newKey() });
    expect(res.status).toBe(503);
    const health = await fetch(`${h.url}/health`);
    expect(health.status).toBe(503);
    expect((await health.json()).redis).toBe("down");
    await h.close();
  });
});

describe("11. crash between the effect and storing the result", () => {
  const LOCK_TTL = 800;

  async function crashThenRetry(store: "redis" | "postgres", processorIdempotent: boolean) {
    const h = await startHarness({ lockTtlMs: LOCK_TTL }, { store, processorIdempotent });
    const key = newKey(`crash-${store}`);
    h.setRuntime({ faultMode: "crash_after_effect" });
    const crashed = await h.pay(PAYMENT, { "Idempotency-Key": key }).then(
      (r) => r.status,
      () => "connection_reset" as const,
    );
    h.setRuntime({ faultMode: "none" });

    const immediate = await h.pay(PAYMENT, { "Idempotency-Key": key });
    const immediateStatus = immediate.status;
    await sleep(LOCK_TTL + 200);
    const later = await h.pay(PAYMENT, { "Idempotency-Key": key });

    const result = {
      crashed,
      immediateStatus,
      laterStatus: later.status,
      laterReplayed: later.headers.get("Idempotent-Replayed") === "true",
      processorCharges: (await h.stats()).processorCharges,
      debits: await h.debits(),
      balance: await h.balance("acc_alice"),
    };
    await h.close();
    return result;
  }

  it("redis: the lock survives the crash, and once it expires the retry charges again", async () => {
    const r = await crashThenRetry("redis", false);
    expect(r.crashed).toBe("connection_reset");
    expect(r.immediateStatus).toBe(409);
    expect(r.laterStatus).toBe(201);
    expect(r.laterReplayed).toBe(false);
    expect(r.processorCharges).toBe(2);
    expect(r.debits).toBe(2);
    expect(r.balance).toBe(100_000 - 2 * 2500);
  });

  it("postgres: the crash rolls everything back; the ledger stays at one debit", async () => {
    const r = await crashThenRetry("postgres", false);
    expect(r.crashed).toBe("connection_reset");
    expect(r.immediateStatus).toBe(201);
    expect(r.debits).toBe(1);
    expect(r.balance).toBe(100_000 - 2500);
    expect(r.processorCharges).toBe(2);
  });

  it("postgres + idempotent processor: one debit and one real charge", async () => {
    const r = await crashThenRetry("postgres", true);
    expect(r.immediateStatus).toBe(201);
    expect(r.debits).toBe(1);
    expect(r.processorCharges).toBe(1);
  });

  it("redis + idempotent processor: one real charge, but our ledger says two", async () => {
    const r = await crashThenRetry("redis", true);
    expect(r.processorCharges).toBe(1);
    expect(r.debits).toBe(2);
  });
});

describe("idempotency disabled (the problem the demo starts with)", () => {
  it("every retry with the same key charges again", async () => {
    const h = await startHarness({}, { idempotencyEnabled: false, processorLatencyMs: 50 });
    const key = newKey();
    await Promise.all(Array.from({ length: 5 }, () => h.pay(PAYMENT, { "Idempotency-Key": key })));
    const stats = await h.stats();
    expect(stats.processorCharges).toBe(5);
    expect(stats.uniqueKeysSeen).toBe(1);
    expect(await h.debits()).toBe(5);
    await h.close();
  });
});

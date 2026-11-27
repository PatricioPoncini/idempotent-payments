import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "../../src/idempotency/stores/memory.js";
import { RedisStore } from "../../src/idempotency/stores/redis.js";
import type { IdempotencyStore, StoredResponse } from "../../src/idempotency/ports.js";
import { sleep, TEST_REDIS_URL } from "../support/helpers.js";

const redis = new Redis(TEST_REDIS_URL);
afterAll(() => redis.quit());

const resA: StoredResponse = { status: 201, body: '{"who":"A"}', contentType: "application/json" };
const resB: StoredResponse = { status: 201, body: '{"who":"B"}', contentType: "application/json" };

describe.each([
  ["memory", () => new MemoryStore()],
  ["redis", () => new RedisStore(redis)],
] as const)("%s store", (_name, make) => {
  let store: IdempotencyStore;
  beforeEach(async () => {
    store = make();
    if (store instanceof RedisStore) await store.clear("idem:test:");
  });

  it("acquires, reports in-flight, then replays", async () => {
    const first = await store.begin("idem:test:1", "fp", 5_000);
    expect(first.kind).toBe("acquired");
    expect((await store.begin("idem:test:1", "fp", 5_000)).kind).toBe("in_flight");
    expect((await store.begin("idem:test:1", "other", 5_000)).kind).toBe("mismatch");
    await store.complete("idem:test:1", (first as { token: string }).token, resA, 5_000);
    expect(await store.begin("idem:test:1", "fp", 5_000)).toEqual({ kind: "replay", response: resA });
  });

  it("release lets the next attempt run again", async () => {
    const first = await store.begin("idem:test:2", "fp", 5_000);
    await store.release("idem:test:2", (first as { token: string }).token);
    expect((await store.begin("idem:test:2", "fp", 5_000)).kind).toBe("acquired");
  });

  it("a stale owner cannot complete or release over the new owner", async () => {
    const a = (await store.begin("idem:test:3", "fp", 150)) as { kind: "acquired"; token: string };
    await sleep(200);
    const b = (await store.begin("idem:test:3", "fp", 5_000)) as { kind: "acquired"; token: string };
    expect(b.kind).toBe("acquired");

    await store.release("idem:test:3", a.token);
    await store.complete("idem:test:3", a.token, resA, 5_000);
    expect((await store.begin("idem:test:3", "fp", 5_000)).kind).toBe("in_flight");

    await store.complete("idem:test:3", b.token, resB, 5_000);
    expect(await store.begin("idem:test:3", "fp", 5_000)).toEqual({ kind: "replay", response: resB });
  });

  it("the completed TTL is independent from the lock TTL", async () => {
    const a = (await store.begin("idem:test:4", "fp", 100)) as { token: string };
    await store.complete("idem:test:4", a.token, resA, 2_000);
    await sleep(250);
    expect((await store.begin("idem:test:4", "fp", 100)).kind).toBe("replay");
  });
});

import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { logger } from "../../shared/logger.js";
import { StoreUnavailableError } from "../errors.js";
import type { BeginResult, IdempotencyStore, StoredResponse } from "../ports.js";

interface Record {
  status: "in_progress" | "completed";
  fingerprint: string;
  token: string;
  response?: StoredResponse;
}

const COMPLETE_LUA = `
local current = redis.call('GET', KEYS[1])
if not current then return 0 end
local record = cjson.decode(current)
if record.token ~= ARGV[1] then return 0 end
record.status = 'completed'
record.response = cjson.decode(ARGV[2])
redis.call('SET', KEYS[1], cjson.encode(record), 'PX', ARGV[3])
return 1`;

const RELEASE_LUA = `
local current = redis.call('GET', KEYS[1])
if not current then return 0 end
if cjson.decode(current).token ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
return 1`;

export class RedisStore implements IdempotencyStore {
  readonly name = "redis";

  constructor(
    private readonly redis: Redis,
    private readonly isDown: () => boolean = () => false,
  ) {}

  private async run<T>(op: () => Promise<T>): Promise<T> {
    if (this.isDown()) throw new StoreUnavailableError(new Error("redis_down fault is active"));
    try {
      return await op();
    } catch (err) {
      throw new StoreUnavailableError(err);
    }
  }

  begin(scopeKey: string, fp: string, lockTtlMs: number): Promise<BeginResult> {
    return this.run(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const token = randomUUID();
        const record: Record = { status: "in_progress", fingerprint: fp, token };
        const ok = await this.redis.set(scopeKey, JSON.stringify(record), "PX", Math.ceil(lockTtlMs), "NX");
        if (ok === "OK") return { kind: "acquired", token };

        const [raw, pttl] = await Promise.all([this.redis.get(scopeKey), this.redis.pttl(scopeKey)]);
        if (raw === null) continue;
        const existing = JSON.parse(raw) as Record;
        if (existing.fingerprint !== fp) return { kind: "mismatch" };
        if (existing.status === "in_progress") return { kind: "in_flight", retryAfterMs: Math.max(pttl, 0) };
        return { kind: "replay", response: existing.response! };
      }
      throw new Error("could not read idempotency record after 3 attempts");
    });
  }

  complete(scopeKey: string, token: string, res: StoredResponse, ttlMs: number): Promise<void> {
    return this.run(async () => {
      const stored = await this.redis.eval(COMPLETE_LUA, 1, scopeKey, token, JSON.stringify(res), Math.ceil(ttlMs));
      if (stored !== 1) {
        logger.warn(`lock for ${scopeKey} expired before this request finished, result not stored`);
      }
    });
  }

  release(scopeKey: string, token: string): Promise<void> {
    return this.run(async () => {
      await this.redis.eval(RELEASE_LUA, 1, scopeKey, token);
    });
  }

  async abandon(): Promise<void> {
  }

  async clear(prefix = "idem:"): Promise<void> {
    let cursor = "0";
    do {
      const [next, keys] = await this.redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500);
      if (keys.length) await this.redis.del(...keys);
      cursor = next;
    } while (cursor !== "0");
  }
}
